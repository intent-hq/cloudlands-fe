/**
 * Large workspace videos through the real `workspace-file://` handler, socket
 * client and Chromium media stack, against a separate daemon process
 * (intent-hq/intent#12029). Run: `pnpm test:playwright:manual:video-torture`.
 */
import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { electronTest as test } from './electron-app-close';
import { buildTortureMp4, TORTURE_SECONDS } from './fixtures/video-torture/mp4';

const VIDEO_MB = Number(process.env.VIDEO_TORTURE_MB ?? 100);
// macOS delivers Unix-socket data in 8 KiB pieces; Linux coalesces up to 64 KiB.
const PACKET_BYTES = Number(process.env.VIDEO_TORTURE_PACKET_BYTES ?? 8192);
const MAX_BLOCK_MS = 250;
const MAX_RPC_MS = 500;
/** A seek slower than this counts as hung and reports `painted: -1`. */
const SEEK_TIMEOUT_MS = 20_000;

type Metrics = {
  maxBlockMs: number;
  maxRpcMs: number;
  rpcCount: number;
  peakRssMb: number;
  bulkMb: number;
  bulkReads: number;
  largestReadKb: number;
  bulkOnMainConnection: number;
};

let directory: string;
let pageServer: Server;
let pageUrl: string;
let daemon: ChildProcess;
let socketPath: string;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  directory = await mkdtemp(join(tmpdir(), 'video-torture-'));
  socketPath = join(directory, 'd.sock');
  // The bundled socket client loads `ws` at runtime.
  await symlink(resolve('node_modules'), join(directory, 'node_modules'), 'junction');
  const entry = join(directory, 'entry.ts');
  await writeFile(
    entry,
    `export { setupWorkspaceFileProtocolHandler } from ${JSON.stringify(resolve('src/main/protocol-handlers.ts'))};
     export { JsonRpcClient } from ${JSON.stringify(resolve('src/features/backend/main/json-rpc-client.ts'))};`,
  );
  await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'video-torture-stubs',
        enforce: 'pre',
        resolveId(id) {
          if (id.endsWith('shared/logger')) return '\0torture-logger';
          if (id === '../features/backend/main/backend.ipc') return '\0torture-backend';
          if (id === '../features/system/main/system.ipc') return '\0torture-windows';
        },
        load(id) {
          if (id === '\0torture-logger')
            return `export class Logger { info() {} debug() {} warn() {} error() {} }
              export const logger = new Logger();`;
          if (id === '\0torture-backend')
            return `export const getBackendClient = () => globalThis.torture.client;
              export const getBackendClientForConnection = getBackendClient;
              export const getLiveBackendIds = () => ['local'];`;
          if (id === '\0torture-windows')
            return `export const getRendererKeysForWorkspace = () => [1];
              export const getBackendIdForRendererKey = () => 'local';`;
        },
      },
    ],
    resolve: { alias: { $shared: resolve('src/shared') } },
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      outDir: directory,
      emptyOutDir: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'app.cjs', inlineDynamicImports: true },
      },
    },
  });
  pageServer = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><body style="margin:0;background:#111"></body>');
  });
  await new Promise<void>((done) => pageServer.listen(0, 'localhost', done));
  pageUrl = `http://localhost:${(pageServer.address() as AddressInfo).port}/`;
  daemon = spawn(
    process.execPath,
    [resolve('test/fixtures/video-torture/daemon.mjs'), socketPath, directory],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise<void>((done) => daemon.stdout!.once('data', () => done()));
});

test.afterAll(async () => {
  daemon?.kill();
  pageServer?.close();
  await rm(directory, { recursive: true, force: true });
});

let app: ElectronApplication;
let page: Page;

test.beforeEach(async ({ launchElectron }) => {
  test.setTimeout(240_000);
  const env = Object.fromEntries(
    ['PATH', 'TMPDIR', 'DISPLAY', 'XAUTHORITY', 'SYSTEMROOT', 'LD_LIBRARY_PATH'].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]!]] : [],
    ),
  );
  app = await launchElectron({
    args: [
      resolve('test/fixtures/video-torture/main.cjs'),
      await mkdtemp(join(directory, 'profile-')),
      join(directory, 'app.cjs'),
      socketPath,
      String(PACKET_BYTES),
      pageUrl,
    ],
    env: { ...env, NODE_ENV: 'development', DEV_PORT: new URL(pageUrl).port },
  });
  page = await app.firstWindow();
  await page.waitForLoadState();
});

const videos = new Set<string>();
async function ensureVideo(name: string, moovAtEnd = false): Promise<string> {
  if (!videos.has(name)) {
    const { avcC, frames } = await encodeFrames();
    await writeFile(
      join(directory, name),
      buildTortureMp4({ avcC, frames, totalBytes: VIDEO_MB * 1024 * 1024, moovAtEnd }),
    );
    videos.add(name);
  }
  return `workspace-file://torture/${name}`;
}

/** One H.264 keyframe per second, with the second drawn as six black/white bars. */
async function encodeFrames(): Promise<{ avcC: Buffer; frames: Buffer[] }> {
  const encoded = await page.evaluate(async (seconds) => {
    const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const frames: string[] = [];
    let avcC = '';
    let failure: unknown;
    const encoder = new VideoEncoder({
      output(chunk, metadata) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        frames.push(base64(bytes));
        const description = metadata?.decoderConfig?.description;
        if (description) avcC = base64(new Uint8Array(description as ArrayBuffer));
      },
      error: (error) => (failure = error),
    });
    encoder.configure({ codec: 'avc1.42001f', width: 384, height: 216, avc: { format: 'avc' } });
    const canvas = new OffscreenCanvas(384, 216);
    const context = canvas.getContext('2d')!;
    for (let second = 0; second < seconds; second++) {
      for (let bit = 0; bit < 6; bit++) {
        context.fillStyle = (second >> bit) & 1 ? '#fff' : '#000';
        context.fillRect(bit * 64, 0, 64, 216);
      }
      const frame = new VideoFrame(canvas, { timestamp: second * 1_000_000 });
      encoder.encode(frame, { keyFrame: true });
      frame.close();
    }
    await encoder.flush();
    if (failure) throw failure;
    return { avcC, frames };
  }, TORTURE_SECONDS);
  return {
    avcC: Buffer.from(encoded.avcC, 'base64'),
    frames: encoded.frames.map((frame) => Buffer.from(frame, 'base64')),
  };
}

async function mount(urls: string[]) {
  await page.evaluate(async (sources) => {
    await Promise.all(
      sources.map((source) => {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.muted = true;
        video.preload = 'metadata';
        video.src = source;
        video.style.cssText = 'width:384px;height:216px';
        document.body.append(video);
        return new Promise<void>((done, fail) => {
          video.onloadeddata = () => done();
          video.onerror = () => fail(new Error(`load: ${video.error?.message}`));
        });
      }),
    );
  }, urls);
}

/** Seek and return the second actually painted plus how long the frame took. */
function seek(index: number, second: number): Promise<{ painted: number; ms: number }> {
  return page.evaluate(
    async ([videoIndex, target, timeoutMs]) => {
      const video = document.querySelectorAll('video')[videoIndex]!;
      const started = performance.now();
      const completed = await new Promise<boolean>((done, fail) => {
        setTimeout(() => done(false), timeoutMs);
        video.onseeked = () => done(true);
        video.onerror = () => fail(new Error(`seek: ${video.error?.message}`));
        video.currentTime = target + 0.55;
      });
      const ms = performance.now() - started;
      if (!completed) return { painted: -1, ms };
      const canvas = document.createElement('canvas');
      canvas.width = 384;
      canvas.height = 216;
      const context = canvas.getContext('2d')!;
      context.drawImage(video, 0, 0);
      let painted = 0;
      for (let bit = 0; bit < 6; bit++) {
        if (context.getImageData(bit * 64 + 32, 108, 1, 1).data[0] > 127) painted |= 1 << bit;
      }
      return { painted, ms };
    },
    [index, second, SEEK_TIMEOUT_MS] as const,
  );
}

const resetMetrics = () => app.evaluate(() => (globalThis as any).torture.reset());
const readMetrics = () =>
  app.evaluate(() => (globalThis as any).torture.metrics()) as Promise<Metrics>;

async function report(testInfo: TestInfo, metrics: Metrics, extra: object = {}) {
  const body = JSON.stringify({
    videoMb: VIDEO_MB,
    packetBytes: PACKET_BYTES,
    ...metrics,
    ...extra,
  });
  console.log(`[video-torture] ${testInfo.title}: ${body}`);
  await testInfo.attach('metrics.json', { body, contentType: 'application/json' });
  await testInfo.attach('page.png', { body: await page.screenshot(), contentType: 'image/png' });
}

function expectResponsive(metrics: Metrics) {
  expect.soft(metrics.rpcCount, 'control RPCs kept flowing').toBeGreaterThan(0);
  expect.soft(metrics.maxBlockMs, 'main thread block').toBeLessThan(MAX_BLOCK_MS);
  expect.soft(metrics.maxRpcMs, 'control RPC latency').toBeLessThan(MAX_RPC_MS);
  expect.soft(metrics.largestReadKb, 'single read').toBeLessThanOrEqual(512);
  expect.soft(metrics.bulkOnMainConnection, 'bulk reads on the UI connection').toBe(0);
}

const SEEKS = [50, 5, 33, 58, 0, 41, 12, 27];

for (const moovAtEnd of [false, true]) {
  test(`seeks stay responsive and paint the right frame (${moovAtEnd ? 'index at end' : 'fast start'})`, async ({}, testInfo) => {
    const url = await ensureVideo(moovAtEnd ? 'tail.mp4' : 'fast.mp4', moovAtEnd);
    await resetMetrics();
    await mount([url]);
    const results = [];
    for (const second of SEEKS) results.push({ second, ...(await seek(0, second)) });
    const metrics = await readMetrics();
    await report(testInfo, metrics, { seekMs: results.map((result) => Math.round(result.ms)) });
    expect(results.map((result) => result.painted)).toEqual(SEEKS);
    expectResponsive(metrics);
    expect.soft(metrics.bulkMb, 'bytes read').toBeLessThan(VIDEO_MB * 2);
  });
}

test('playback advances and an idle paused video stops reading', async ({}, testInfo) => {
  const url = await ensureVideo('fast.mp4');
  await resetMetrics();
  await mount([url]);
  await page.evaluate(() => document.querySelector('video')!.play());
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 4);
  await page.evaluate(() => document.querySelector('video')!.pause());
  const playing = await readMetrics();
  await page.waitForTimeout(2_000);
  await resetMetrics();
  await page.waitForTimeout(12_000);
  const idle = await readMetrics();
  await report(testInfo, playing, { idleReads: idle.bulkReads });
  expectResponsive(playing);
  expect.soft(idle.bulkReads, 'reads while paused').toBe(0);
});

test('scrubbing storms cancel superseded reads', async ({}, testInfo) => {
  const url = await ensureVideo('fast.mp4');
  await resetMetrics();
  await mount([url]);
  await page.evaluate(async () => {
    const video = document.querySelector('video')!;
    for (let step = 0; step < 120; step++) {
      video.currentTime = (step * 37) % 59;
      await new Promise((done) => setTimeout(done, 16));
    }
  });
  const settled = await seek(0, 44);
  const metrics = await readMetrics();
  await report(testInfo, metrics, { settledMs: Math.round(settled.ms) });
  expect(settled.painted).toBe(44);
  expectResponsive(metrics);
});

test('six videos at once leave the app usable', async ({}, testInfo) => {
  const url = await ensureVideo('fast.mp4');
  await resetMetrics();
  await mount(Array.from({ length: 6 }, (_, index) => `${url}?v=${index}`));
  const painted = await Promise.all(
    SEEKS.slice(0, 6).map(async (second, index) => (await seek(index, second)).painted),
  );
  const metrics = await readMetrics();
  await report(testInfo, metrics);
  expect(painted).toEqual(SEEKS.slice(0, 6));
  expectResponsive(metrics);
});

test('closing a loading video stops its reads and frees the connections', async ({}, testInfo) => {
  const url = await ensureVideo('tail.mp4', true);
  await page.evaluate((source) => {
    for (let index = 0; index < 8; index++) {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.src = `${source}?v=${index}`;
      document.body.append(video);
    }
  }, url);
  await expect.poll(async () => (await readMetrics()).bulkReads).toBeGreaterThan(8);
  await page.evaluate(() => {
    for (const video of document.querySelectorAll('video')) {
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
  });
  await page.waitForTimeout(1_500);
  await resetMetrics();
  await page.waitForTimeout(3_000);
  const metrics = await readMetrics();
  expect.soft(metrics.bulkReads, 'reads after close').toBe(0);
  await mount([url]);
  expect((await seek(0, 21)).painted).toBe(21);
  await report(testInfo, metrics);
});
