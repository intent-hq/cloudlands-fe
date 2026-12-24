import './electron-dock-shortcut-settings.fixture';
import './electron-dock-shortcut-context.fixture';
// Native diagnostic windows share this display-backed Electron verification lane.
import './electron-browser-lifetime-dev-console.fixture';
import './electron-browser-lifetime-dev-console-ui.fixture';
import './electron-browser-capture.fixture';
import './electron-browser-input.fixture';
import './electron-browser-dialogs-and-focus.fixture';
import './electron-browser-screenshot.fixture';
import './electron-browser-view-parking.fixture';
import './electron-inline-html-preview.fixture';
import './electron-browser-lifetime-media.fixture';
import './electron-machine-rail-drag-region.fixture';
import './electron-invite-window.fixture';
import './electron-machine-rail-ui.fixture';
/** Real Electron guest identity evidence; never launches Intent or a daemon. */
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/postcss';
import autoprefixer from 'autoprefixer';
import { build, createServer, type ViteDevServer } from 'vite';
import { settleDepsOptimizer, viteHarnessCacheDir } from './vite-harness-cache.mjs';

let server: ViteDevServer;
let guestServer: Server;
let guestUrl: string;
let baseUrl: string;
let cdpBundle: string;
let bundleDir: string;
let heldNavigationResponses: Array<() => void> | undefined;
const fixture = resolve('test/fixtures/browser-lifetime');
/**
 * Budget for the explicit-close / archive polls. Each guestSnapshot round bounds
 * its per-guest probes to 2 s (see guestSnapshot) and probes the up-to-four
 * guests in parallel, so one round of a guest mid-destruction costs ~2-4 s;
 * 20 s guarantees at least five rounds on top of the default 5 s that already
 * covered the observed destruction latency when no probe hung.
 */
const GUEST_TEARDOWN_TIMEOUT_MS = 20_000;
/** A page offering two WebMCP tools; `add_item` changes the DOM so a call is observable. */
const WEBMCP_ADD_ITEM_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
};
const WEBMCP_PAGE = `<!doctype html><title>WebMCP fixture</title><ul id="items"></ul><script>
  window.documentMarker = crypto.randomUUID();
  document.modelContext.registerTool({
    name: 'add_item',
    description: 'Add a to-do item',
    inputSchema: ${JSON.stringify(WEBMCP_ADD_ITEM_SCHEMA)},
    execute: async ({ text }) => {
      const item = document.createElement('li');
      item.textContent = text;
      document.querySelector('#items').append(item);
      return { content: [{ type: 'text', text: 'Added ' + text }] };
    },
  });
  document.modelContext.registerTool({
    name: 'always_fails',
    description: 'Throws',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => { throw new Error('fixture tool failure'); },
  });
</script>`;
test.beforeAll(async () => {
  // Owns the cold-start cost (bundle + dependency pre-bundle) for every test.
  test.setTimeout(90_000);
  bundleDir = await mkdtemp(join(tmpdir(), 'intent-browser-lifetime-code-'));
  cdpBundle = join(bundleDir, 'cdp.cjs');
  const entry = join(bundleDir, 'entry.ts');
  await writeFile(
    entry,
    [
      `export { embeddedBrowserCdp } from ${JSON.stringify(resolve('src/features/browser/main/embedded-browser-cdp-service.ts'))};`,
      `export { executeActions } from ${JSON.stringify(resolve('src/features/browser/main/browser-action-executor.ts'))};`,
      `export { WEBVIEW_BLINK_FEATURES } from ${JSON.stringify(resolve('src/shared/constants.ts'))};`,
    ].join('\n'),
  );
  await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'isolate-cdp-external-services',
        enforce: 'pre',
        resolveId(id) {
          if (id === '../../../shared/logger') return '\0fixture-logger';
          if (id === '../../system/main/system.ipc') return '\0fixture-window-routing';
          if (id === './browser-capture-service') return '\0fixture-capture';
          if (id === '../../backend/main/backend.ipc') return '\0fixture-backend';
          if (id === '../../backend/main/tunnel-manager') return '\0fixture-tunnel';
        },
        load(id) {
          if (id === '\0fixture-logger')
            return 'export class Logger { info() {} debug() {} warn() {} error() {} }';
          if (id === '\0fixture-window-routing')
            return `import { BrowserWindow } from 'electron';
              export function sendToWorkspaceWindows(workspaceId, channel, payload) {
                if (channel === 'browser:list-tabs-request') {
                  globalThis.lifetimeEvidence.tabListRequests.push({ workspaceId, payload });
                }
                const windows = BrowserWindow.getAllWindows();
                for (const window of windows) window.webContents.send(channel, payload);
                return { windowCount: windows.length, browserClientsNotified: false, delivered: windows.length > 0 };
              }
              export function getWindowIdForWorkspace(workspaceId) {
                return workspaceId === globalThis.lifetimeActiveWorkspaceId ? BrowserWindow.getAllWindows()[0]?.id : undefined;
              }
              export function getWindowIdsForWorkspace() { return BrowserWindow.getAllWindows().map(w => w.id); }
              export function getRendererWebContentsForWorkspace() { return BrowserWindow.getAllWindows().map(w => w.webContents); }`;
          if (id === '\0fixture-capture') return 'export const browserCapture = {};';
          if (id === '\0fixture-backend')
            return 'export function getBackendClient() { throw new Error("No daemon in isolated fixture"); }';
          if (id === '\0fixture-tunnel')
            return 'export class TunnelForbiddenError extends Error {}\nexport class TunnelNotSharedError extends Error {}';
        },
      },
    ],
    // This isolated main-process build bypasses the application Vite config.
    // Its production dependencies (including token redaction) use $shared.
    resolve: { alias: { $shared: resolve('src/shared') } },
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      outDir: bundleDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'cdp.cjs' },
      },
    },
  });
  guestServer = createHttpServer((req, res) => {
    if (req.url?.startsWith('/webmcp?')) {
      res.setHeader('Content-Type', 'text/html');
      res.end(WEBMCP_PAGE);
      return;
    }
    const respond = () => {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        '<!doctype html><title>QA fixture</title><input id="draft"><button id="increment">Increment</button><script>window.documentMarker = crypto.randomUUID(); window.inMemoryCount = 0; document.querySelector("#increment").onclick = () => window.inMemoryCount++;</script>',
      );
    };
    if (
      heldNavigationResponses &&
      (req.url?.startsWith('/second?') || req.url?.startsWith('/cancelled?'))
    ) {
      heldNavigationResponses.push(respond);
    } else {
      respond();
    }
  });
  await new Promise<void>((done) => guestServer.listen(0, '127.0.0.1', done));
  const address = guestServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture listener');
  guestUrl = `http://127.0.0.1:${address.port}`;
  server = await createServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: viteHarnessCacheDir('electron-browser-lifetime', {
      override: join(bundleDir, 'vite-cache'),
    }),
    optimizeDeps: {
      // Crawl only the page this harness serves. The default crawls every HTML
      // file under the package (the whole app) in the background, which overlaps
      // the first test and the afterAll close on a cold cache.
      entries: ['test/fixtures/browser-lifetime/index.html'],
      include: ['bits-ui', 'svelte', 'flatstr', 'redux-saga', 'typed-redux-saga'],
    },
    plugins: [svelte({ configFile: resolve('svelte.config.js') })],
    css: { postcss: { plugins: [tailwindcss, autoprefixer] } },
    resolve: {
      alias: [
        {
          find: /^\.\/PanelContentRenderer\.svelte$/,
          replacement: join(fixture, 'BrowserContent.svelte'),
        },
        {
          find: /^\.\/Panel(TabBar|EmptyState)\.svelte$/,
          replacement: join(fixture, 'Empty.svelte'),
        },
        ...['lib', 'store', 'features', 'shared'].map((name) => ({
          find: `$${name}`,
          replacement: resolve(`src/${name}`),
        })),
        { find: '$app', replacement: resolve('playwright/app-stubs') },
        {
          find: /^@fortawesome\/(?:fontawesome-common-types|fontawesome-svg-core|free-brands-svg-icons|free-regular-svg-icons|free-solid-svg-icons)$/,
          replacement: resolve('src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: /^svelte-fa$/,
          replacement: resolve('src/lib/components/shared/icons/fa-proxy.ts'),
        },
      ],
    },
    server: {
      host: '127.0.0.1',
      port: 0,
      watch: { ignored: ['**/*'] },
      fs: {
        allow: await Promise.all([
          realpath(process.cwd()),
          realpath(resolve('node_modules')),
          realpath(resolve('src/shared/paraglide')),
          realpath(bundleDir),
        ]),
      },
    },
  });
  console.log('Electron harness cache:', server.config.cacheDir);
  await server.listen();
  // Finish the cold-cache scan and pre-bundle here, not inside the first test.
  await settleDepsOptimizer(server);
  baseUrl = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
  try {
    await server?.close();
  } finally {
    try {
      if (guestServer) await new Promise<void>((done) => guestServer.close(() => done()));
    } finally {
      if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
    }
  }
});

async function launch(owned: boolean, blank?: { tabId: string; hidden: boolean }) {
  const env = Object.fromEntries(
    ['PATH', 'TMPDIR', 'DISPLAY', 'XAUTHORITY', 'SYSTEMROOT'].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]!]] : [],
    ),
  );
  let profile: string | undefined;
  let app: ElectronApplication | undefined;
  try {
    profile = await mkdtemp(join(tmpdir(), 'intent-browser-lifetime-'));
    app = await electron.launch({
      args: [
        join(fixture, 'main.cjs'),
        profile,
        `${baseUrl}test/fixtures/browser-lifetime/index.html?owned=${owned}&guest=${encodeURIComponent(guestUrl)}${blank ? `&blankTab=${blank.tabId}&hiddenBlank=${blank.hidden}` : ''}`,
        cdpBundle,
      ],
      // Host-injected tracing wraps BrowserWindow and breaks native window lookup.
      env: { ...env, DD_TRACE_ENABLED: 'false' },
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => console.error('Fixture renderer:', error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') console.error(message.text());
    });
    await page.waitForFunction(() => 'lifetimeFixture' in window);
    return { app, page, profile };
  } catch (error) {
    try {
      if (app) await app.close();
    } finally {
      if (profile) await rm(profile, { recursive: true, force: true });
    }
    throw error;
  }
}

// The snapshot spreads untyped evidence, so its rows are `any`; name what assertions read.
type LiveGuest = { id: number; url: string; muted: boolean; viewport: any; state: any };

async function guestSnapshot(app: ElectronApplication) {
  return app.evaluate(async ({ webContents }) => {
    const evidence = (globalThis as any).lifetimeEvidence;
    // executeJavaScript on a guest that is mid-destruction never settles, which
    // hung the explicit-close poll's predicate until its budget expired even
    // though the guest was already gone; bound every probe.
    const probe = (wc: { executeJavaScript(code: string): Promise<unknown> }, script: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        wc.executeJavaScript(script),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 2000);
        }),
      ])
        .catch(() => null)
        .finally(() => clearTimeout(timer));
    };
    const live = await Promise.all(
      webContents
        .getAllWebContents()
        .filter((wc) => wc.getType() === 'webview' && !wc.isDestroyed())
        .map(async (wc) => ({
          id: wc.id,
          url: wc.getURL(),
          muted: wc.isAudioMuted(),
          viewport: await probe(
            wc,
            '({ width: innerWidth, height: innerHeight, visualWidth: visualViewport?.width, visualHeight: visualViewport?.height, devicePixelRatio })',
          ),
          state: await probe(
            wc,
            '({ marker: window.documentMarker, draft: document.querySelector("#draft")?.value, count: window.inMemoryCount })',
          ),
        })),
    );
    const cdp = (globalThis as any).lifetimeCdp;
    const registered = cdp.listTabs();
    const addressed = await Promise.all(
      ['A-1', 'B-1'].map(async (tabId) => ({
        tabId,
        state: await cdp
          .evaluate(
            tabId,
            '({ marker: window.documentMarker, draft: document.querySelector("#draft")?.value, count: window.inMemoryCount })',
            { deadline: Date.now() + 2000 },
          )
          .catch((error: Error) => ({ error: error.message })),
      })),
    );
    return { ...evidence, live, registered, addressed };
  });
}

async function ready(app: ElectronApplication, tabId: string) {
  await expect
    .poll(
      async () =>
        (await guestSnapshot(app)).live.filter(
          (guest: LiveGuest) => guest.url.endsWith(`tab=${tabId}`) && guest.state?.marker,
        ).length,
    )
    .toBeGreaterThan(0);
}

async function seed(app: ElectronApplication, tabId?: string) {
  await app.evaluate(async ({ webContents }, selectedTab) => {
    for (const wc of webContents.getAllWebContents().filter((wc) => wc.getType() === 'webview')) {
      if (selectedTab && !wc.getURL().endsWith(`tab=${selectedTab}`)) continue;
      await wc.executeJavaScript(
        'document.querySelector("#draft").value = "unsaved QA draft"; document.querySelector("#increment").click();',
      );
    }
  }, tabId);
}

async function readyPanel(app: ElectronApplication, page: Page, tabId: string) {
  await expect(page.locator(`[data-tab-id="${tabId}"]`)).toHaveAttribute('aria-hidden', 'false');
  await expect
    .poll(async () => {
      const id = await page.locator(`[data-tab-id="${tabId}"] webview`).evaluate((element) => {
        try {
          return (element as any).getWebContentsId();
        } catch {
          return undefined;
        }
      });
      return (await guestSnapshot(app)).live.some(
        (guest: LiveGuest) => guest.id === id && guest.state?.marker && !guest.muted,
      );
    })
    .toBe(true);
}

async function record(app: ElectronApplication, page: Page, label: string) {
  return {
    label,
    ...(await guestSnapshot(app)),
    records: await page.evaluate(() => (window as any).lifetimeFixture.records()),
    urls: await page.evaluate(() => (window as any).lifetimeFixture.urls()),
    elements: await page.evaluate(() =>
      Array.from(document.querySelectorAll('webview')).map((element) => {
        const measure = (node: Element) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            x: rect.x,
            y: rect.y,
            display: style.display,
            opacity: style.opacity,
            inert: node.hasAttribute('inert'),
            hidden: node.getAttribute('aria-hidden'),
          };
        };
        const ancestors = [];
        for (let node: Element | null = element; node; node = node.parentElement) {
          ancestors.push(measure(node));
        }
        return {
          id: (element as any).getWebContentsId(),
          offscreenTab: element.getAttribute('data-offscreen-webview-tab'),
          panelTab: element.closest('[data-tab-id]')?.getAttribute('data-tab-id'),
          surface: element
            .closest('[data-retained-workspace-surface]')
            ?.getAttribute('data-retained-workspace-surface'),
          geometry: measure(element),
          ancestors,
        };
      }),
    ),
  };
}

async function captureOriginal(
  app: ElectronApplication,
  originalId: number,
  testInfo: TestInfo,
  label = 'original-A-addressed-while-B-active',
) {
  const result = await app.evaluate(async ({ webContents }, id) => {
    const cdp = (globalThis as any).lifetimeCdp;
    const original = webContents.fromId(id);
    if (!original) throw new Error(`Original guest ${id} was destroyed`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const direct = await Promise.race([
      original.capturePage(undefined, { stayHidden: true, stayAwake: true }).then((image) => ({
        width: image.getSize().width,
        height: image.getSize().height,
        bytes: image.toPNG().length,
        empty: image.isEmpty(),
        base64: image.toPNG().toString('base64'),
      })),
      new Promise<{ error: string }>((resolve) => {
        timer = setTimeout(() => resolve({ error: 'Original guest capture timed out' }), 3000);
      }),
    ]).finally(() => clearTimeout(timer));
    const addressed = await cdp
      .screenshot('A-1', { deadline: Date.now() + 3000 })
      .catch((error: Error) => ({ error: error.message }));
    return { originalId: id, direct, addressed };
  }, originalId);
  const saved: Record<string, object> = {};
  for (const [kind, image] of Object.entries({
    direct: result.direct,
    addressed: result.addressed,
  })) {
    if ('base64' in image) {
      const imagePath = testInfo.outputPath(`${label}-${kind}.png`);
      await writeFile(imagePath, Buffer.from(image.base64, 'base64'));
      await testInfo.attach(`${label}-${kind}`, { path: imagePath, contentType: 'image/png' });
      const { base64: _base64, ...metadata } = image;
      saved[kind] = metadata;
    } else {
      saved[kind] = image;
    }
  }
  return { originalId, direct: saved.direct, addressed: saved.addressed };
}

function navigationCount(observation: any, tabId: string) {
  return observation.guests
    .flatMap((guest: any) => guest.navigations)
    .filter((url: string) => url.endsWith(`tab=${tabId}`)).length;
}

/** Writes evidence (including one final guest snapshot), then always closes Electron and removes the profile. */
async function teardown(
  app: ElectronApplication,
  page: Page,
  profile: string,
  observations: any[],
  testInfo: TestInfo,
) {
  try {
    if (observations.length === 0) {
      console.log(JSON.stringify(await record(app, page, 'startup failure')));
    }
    observations.push({
      label: 'teardown',
      ...(await guestSnapshot(app).catch((error: Error) => ({ error: error.message }))),
    });
    const evidencePath = testInfo.outputPath('electron-lifetime-evidence.json');
    await writeFile(evidencePath, JSON.stringify({ profile, observations }, null, 2));
    await testInfo.attach('electron-lifetime-evidence', {
      path: evidencePath,
      contentType: 'application/json',
    });
  } finally {
    try {
      await app.close();
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
}

for (const { tabId, hidden, context } of [
  { tabId: 'A-1', hidden: true, context: 'foreground hidden' },
  { tabId: 'B-1', hidden: true, context: 'background hidden' },
  { tabId: 'A-1', hidden: false, context: 'visible panel control' },
]) {
  test(`explicit navigation recovers an owned blank tab: ${context}`, async ({}, testInfo) => {
    test.setTimeout(120_000);
    const { app, page, profile } = await launch(true, { tabId, hidden });
    const observations: any[] = [];
    try {
      await ready(app, 'B-2');
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(
        1,
      );
      await page.evaluate(() => {
        document.body.tabIndex = -1;
        document.body.focus();
      });
      const initial = await record(app, page, 'before blank navigation');
      observations.push(initial);
      expect(initial.urls[tabId]).toBe('about:blank');
      expect(initial.records[tabId[0]].hidden.includes(tabId)).toBe(hidden);
      const focus = await app.evaluate(({ BrowserWindow, webContents }) => ({
        window: BrowserWindow.getFocusedWindow()?.id,
        contents: webContents.getFocusedWebContents()?.id,
      }));
      const url = `${guestUrl}/recovered-blank?tab=${tabId}`;
      const result = await app.evaluate(
        (_electron, { tabId, url }) =>
          (globalThis as any).lifetimeNavigate(tabId, url, 'fixture-agent'),
        { tabId, url },
      );
      observations.push({ label: 'production navigation result', result });
      expect(result).toMatchObject({
        success: true,
        results: [{ action: 'navigate', success: true, result: { tabId, url } }],
      });
      await expect
        .poll(() =>
          app.evaluate(
            (_electron, tabId) =>
              (globalThis as any).lifetimeExecute(
                {
                  actions: [
                    {
                      action: 'evaluate',
                      tabId,
                      expression:
                        '({ url: location.href, marker: window.documentMarker, count: window.inMemoryCount })',
                    },
                  ],
                },
                undefined,
                'fixture-agent',
                tabId[0],
              ),
            tabId,
          ),
        )
        .toMatchObject({
          success: true,
          results: [
            {
              action: 'evaluate',
              success: true,
              result: { url, marker: expect.any(String), count: 0 },
            },
          ],
        });
      await expect
        .poll(() => page.evaluate((tabId) => (window as any).lifetimeFixture.urls()[tabId], tabId))
        .toBe(url);
      const recovered = await record(app, page, 'after blank navigation');
      observations.push(recovered);
      expect(recovered.records).toEqual(initial.records);
      expect(recovered.records[tabId[0]].owners[tabId]).toBe('fixture-agent');
      expect(recovered.records[tabId[0]].hosts[tabId]).toBe('fixture-client');
      const registrations = recovered.registrations.filter((entry: any) => entry.tabId === tabId);
      expect(registrations).toHaveLength(1);
      expect(
        recovered.live.filter((guest: any) => guest.url === url).map((guest: any) => guest.id),
      ).toEqual([registrations[0].webContentsId]);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect(
        await app.evaluate(({ BrowserWindow, webContents }) => ({
          window: BrowserWindow.getFocusedWindow()?.id,
          contents: webContents.getFocusedWebContents()?.id,
        })),
      ).toEqual(focus);
      expect(await page.locator(`[data-offscreen-webview-tab="${tabId}"]`).count()).toBe(
        hidden ? 1 : 0,
      );
      expect(await page.evaluate(() => (window as any).lifetimeFixture.errors())).toEqual([]);
    } finally {
      await teardown(app, page, profile, observations, testInfo);
    }
  });
}

test('background open waits beyond Electron registration for the daemon acknowledgement', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const { app, page, profile } = await launch(true);
  const observations: any[] = [];
  try {
    await readyPanel(app, page, 'A-1');
    await app.evaluate(({ BrowserWindow }, url) => {
      const g = globalThis as any;
      g.registryOpenResult = null;
      g.registryAcknowledgementRequested = false;
      g.registryOpen = g
        .lifetimeExecute(
          { actions: [{ action: 'openTab', url }] },
          (url: string) => {
            BrowserWindow.getAllWindows()[0].webContents.send('browser:open-tab', {
              workspaceId: 'B',
              tabId: 'B-new',
              url,
              ownerAgentId: 'fixture-agent',
              allowDuplicate: true,
              visible: false,
            });
            return { success: true, message: 'Opening tab', tabId: 'B-new' };
          },
          'fixture-agent',
          'B',
          undefined,
          undefined,
          Date.now() + 20_000,
          () => {
            g.registryAcknowledgementRequested = true;
            return new Promise<boolean>((resolve) => {
              g.acknowledgeRegistry = resolve;
            });
          },
        )
        .then((result: unknown) => {
          g.registryOpenResult = result;
          return result;
        });
    }, `${guestUrl}/registration?tab=B-new`);
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).registryAcknowledgementRequested))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-new'))).toBe(
      true,
    );
    expect(await app.evaluate(() => (globalThis as any).registryOpenResult)).toBeNull();
    expect(
      (await page.evaluate(() => (window as any).lifetimeFixture.records())).activeWorkspaceId,
    ).toBe('A');
    observations.push(await record(app, page, 'webview mounted, daemon acknowledgement pending'));
    const result = await app.evaluate(async () => {
      const g = globalThis as any;
      g.acknowledgeRegistry(true);
      return g.registryOpen;
    });
    expect(result).toMatchObject({
      success: true,
      results: [{ success: true, result: { tabId: 'B-new' } }],
    });
    await ready(app, 'B-new');
    expect(
      await app.evaluate(() => (globalThis as any).lifetimeCdp.evaluate('B-new', 'location.href')),
    ).toBe(`${guestUrl}/registration?tab=B-new`);
    await page.evaluate(() => (window as any).lifetimeFixture.close('B-new', true));
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-new')))
      .toBe(false);
  } finally {
    await teardown(app, page, profile, observations, testInfo);
  }
});

test('explicit navigation mounts a cap-evicted background tab without focus changes', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const { app, page, profile } = await launch(false);
  const observations: any[] = [];
  try {
    await readyPanel(app, page, 'A-1');
    await ready(app, 'B-1');
    await ready(app, 'B-2');
    await page.evaluate(() => (window as any).lifetimeFixture.setOffscreenLimit(1));
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-2')))
      .toBe(false);
    observations.push(await record(app, page, 'after cap eviction'));
    const initial = await page.evaluate(() => (window as any).lifetimeFixture.records());
    const url = `${guestUrl}/after-eviction?tab=B-2`;
    const result = await app.evaluate(
      (_electron, url) => (globalThis as any).lifetimeNavigate('B-2', url),
      url,
    );
    expect(result).toMatchObject({
      success: true,
      results: [{ action: 'navigate', success: true, result: { tabId: 'B-2', url } }],
    });
    await expect
      .poll(() => page.evaluate(() => (window as any).lifetimeFixture.urls()['B-2']))
      .toBe(url);
    await expect
      .poll(async () =>
        (await guestSnapshot(app)).live.some((guest: LiveGuest) => guest.url === url),
      )
      .toBe(true);
    expect(await page.evaluate(() => (window as any).lifetimeFixture.records())).toEqual(initial);
    expect(await page.locator('[data-offscreen-webview-tab]').count()).toBe(1);
    observations.push(await record(app, page, 'after explicit navigation'));
  } finally {
    await teardown(app, page, profile, observations, testInfo);
  }
});

for (const hidden of [false, true]) {
  test(`explicit navigation recovers a self-closed offscreen ${hidden ? 'hidden' : 'background'} guest without focus changes`, async ({}, testInfo) => {
    test.setTimeout(120_000);
    const { app, page, profile } = await launch(true);
    const observations: any[] = [];
    try {
      await ready(app, 'B-1');
      if (hidden) await page.evaluate(() => (window as any).lifetimeFixture.close('B-1'));
      observations.push(await record(app, page, 'before guest self-close'));
      const initial = await page.evaluate(() => (window as any).lifetimeFixture.records());
      await app.evaluate(async ({ webContents }) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getURL().endsWith('tab=B-1'));
        if (!guest) throw new Error('Missing B-1 guest');
        await guest.executeJavaScript('setTimeout(() => window.close(), 0); true');
      });
      await expect
        .poll(() => app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-1')))
        .toBe(false);
      const closedGuests = await app.evaluate(
        () => (globalThis as any).lifetimeEvidence.guests.length,
      );
      const passiveList = await app.evaluate(() =>
        (globalThis as any).lifetimeCdp.listAllTabs('B'),
      );
      expect(passiveList.stale).toBe(false);
      expect(passiveList.tabs).toContainEqual(
        expect.objectContaining({ tabId: 'B-1', mounted: false }),
      );
      expect(
        await app.evaluate(() => (globalThis as any).lifetimeEvidence.tabListRequests),
      ).toEqual([
        { workspaceId: 'B', payload: { workspaceId: 'B', requestId: expect.any(String) } },
      ]);
      // Observe the registration event over the same budget used for explicit
      // recovery, rather than sampling once after an arbitrary short sleep.
      expect(
        await app.evaluate(() =>
          (globalThis as any).lifetimeCdp.waitForTabRegistration('B-1', 3000),
        ),
      ).toBe(false);
      expect(await app.evaluate(() => (globalThis as any).lifetimeEvidence.guests.length)).toBe(
        closedGuests,
      );
      const url = `${guestUrl}/recovered?tab=B-1`;
      const result = await app.evaluate(
        (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
        url,
      );
      expect(result).toMatchObject({
        success: true,
        results: [{ action: 'navigate', success: true, result: { tabId: 'B-1', url } }],
      });
      expect(
        await app.evaluate(() => (globalThis as any).lifetimeEvidence.tabListRequests.at(-1)),
      ).toEqual({
        workspaceId: 'B',
        payload: { workspaceId: 'B', requestId: expect.any(String), recoverTabId: 'B-1' },
      });
      const registered = await app.evaluate(() =>
        (globalThis as any).lifetimeCdp.waitForTabRegistration('B-1', 3000),
      );
      expect(registered, 'explicit navigation must replace the dead guest').toBe(true);
      await expect
        .poll(async () =>
          (await guestSnapshot(app)).live.some((guest: LiveGuest) => guest.url === url),
        )
        .toBe(true);
      await expect
        .poll(() => page.evaluate(() => (window as any).lifetimeFixture.urls()['B-1']))
        .toBe(url);
      expect(await page.evaluate(() => (window as any).lifetimeFixture.records())).toEqual(initial);
      expect(await page.evaluate(() => (window as any).lifetimeFixture.errors())).toEqual([]);
      observations.push(await record(app, page, 'after explicit recovery'));
      const recovered = observations.at(-1).live.find((guest: any) => guest.url === url);
      const original = observations[0].live.find((guest: any) => guest.url.endsWith('tab=B-1'));
      expect(recovered.id).not.toBe(original.id);
      const nextUrl = `${guestUrl}/second?tab=B-1`;
      // Hold the response so the persisted-URL notification arrives while
      // getURL still reports the recovered document. It must not initiate a
      // second renderer load, regardless of when native commit events arrive.
      const responses: Array<() => void> = [];
      heldNavigationResponses = responses;
      await page.evaluate(() => (window as any).lifetimeFixture.monitorLoads('B-1'));
      try {
        const nextResult = await app.evaluate(
          (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
          nextUrl,
        );
        expect(nextResult.success).toBe(true);
        await expect
          .poll(() => page.evaluate(() => (window as any).lifetimeFixture.urls()['B-1']))
          .toBe(nextUrl);
        await page.evaluate(() => (window as any).lifetimeFixture.flush());
        const loads = await page.evaluate(() => (window as any).lifetimeFixture.loads());
        observations.push({ label: 'renderer loads before second navigation commits', loads });
        expect(loads).toEqual([]);
      } finally {
        heldNavigationResponses = undefined;
        for (const respond of responses) respond();
      }
      await expect
        .poll(async () =>
          (await guestSnapshot(app)).live.some((guest: LiveGuest) => guest.url === nextUrl),
        )
        .toBe(true);
      await expect
        .poll(() => page.evaluate(() => (window as any).lifetimeFixture.urls()['B-1']))
        .toBe(nextUrl);
      await expect
        .poll(() =>
          app.evaluate(({ webContents }, id) => webContents.fromId(id)?.isLoading(), recovered.id),
        )
        .toBe(false);
      observations.push(await record(app, page, 'after second navigation settles'));
      const settled = observations.at(-1);
      expect(settled.guests).toHaveLength(closedGuests + 1);
      expect(settled.live.find((guest: any) => guest.id === recovered.id)?.url).toBe(nextUrl);
      expect(settled.urls['B-1']).toBe(nextUrl);
      expect(settled.records).toEqual(initial);
      expect(
        settled.guests
          .find((guest: any) => guest.id === recovered.id)
          .navigations.filter((url: string) => url !== 'about:blank'),
      ).toEqual([url, nextUrl]);

      // A deliberate navigation to the current URL is still a real reload.
      const marker = settled.live.find((guest: any) => guest.id === recovered.id)?.state.marker;
      const reload = await app.evaluate(
        (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
        nextUrl,
      );
      expect(reload.success).toBe(true);
      await expect
        .poll(async () => {
          const state = (await guestSnapshot(app)).live.find(
            (guest: LiveGuest) => guest.id === recovered.id,
          )?.state;
          return Boolean(state?.marker && state.marker !== marker);
        })
        .toBe(true);
      observations.push(await record(app, page, 'after deliberate same-URL navigation'));
      expect(
        observations
          .at(-1)
          .guests.find((guest: any) => guest.id === recovered.id)
          .navigations.filter((target: string) => target !== 'about:blank'),
      ).toEqual([url, nextUrl, nextUrl]);

      // Abort an in-flight main navigation, then explicitly retry the same
      // persisted URL. Consuming the earlier echo must not prevent recovery.
      const expectedLoads: string[] = [];
      for (const retryKind of ['navigate', 'replace'] as const) {
        const retryUrl = `${guestUrl}/cancelled?tab=B-1&via=${retryKind}`;
        const cancelledResponses: Array<() => void> = [];
        heldNavigationResponses = cancelledResponses;
        try {
          const attempt = await app.evaluate(
            (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
            retryUrl,
          );
          expect(attempt.success).toBe(true);
          await expect.poll(() => cancelledResponses.length).toBeGreaterThan(0);
          await expect
            .poll(() => page.evaluate(() => (window as any).lifetimeFixture.urls()['B-1']))
            .toBe(retryUrl);
          await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.stop(), recovered.id);
          await expect
            .poll(() =>
              app.evaluate(
                ({ webContents }, id) => webContents.fromId(id)?.isLoading(),
                recovered.id,
              ),
            )
            .toBe(false);
          observations.push(await record(app, page, 'after cancelled navigation'));
        } finally {
          heldNavigationResponses = undefined;
          for (const respond of cancelledResponses) respond();
        }
        if (retryKind === 'navigate') {
          const retry = await app.evaluate(
            (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
            retryUrl,
          );
          expect(retry.success).toBe(true);
        } else {
          // Exercise the real renderer replacement command after main's URL
          // observation was consumed, with the same persisted URL still pending.
          await app.evaluate(({ BrowserWindow }, url) => {
            BrowserWindow.getAllWindows()[0].webContents.send('browser:open-tab', {
              workspaceId: 'B',
              url,
              position: 'replace',
              replaceTabId: 'B-1',
              ownerAgentId: 'fixture-agent',
              visible: false,
            });
          }, retryUrl);
          observations.push(await record(app, page, 'after same-URL replacement command'));
          expectedLoads.push(retryUrl);
          await expect
            .poll(() => page.evaluate(() => (window as any).lifetimeFixture.loads()))
            .toEqual(expectedLoads);
        }
        await expect
          .poll(
            async () =>
              (await guestSnapshot(app)).live.find((guest: LiveGuest) => guest.id === recovered.id)
                ?.url,
          )
          .toBe(retryUrl);
        expect(await page.evaluate(() => (window as any).lifetimeFixture.loads())).toEqual(
          expectedLoads,
        );
      }

      // A store-driven external URL change is still an actual renderer command.
      const externalUrl = `${guestUrl}/external?tab=B-1`;
      await page.evaluate((url) => (window as any).lifetimeFixture.setUrl('B-1', url), externalUrl);
      await expect
        .poll(
          async () =>
            (await guestSnapshot(app)).live.find((guest: LiveGuest) => guest.id === recovered.id)
              ?.url,
        )
        .toBe(externalUrl);
      expect(await page.evaluate(() => (window as any).lifetimeFixture.loads())).toEqual([
        ...expectedLoads,
        externalUrl,
      ]);
      expect(await page.evaluate(() => (window as any).lifetimeFixture.records())).toEqual(initial);
      expect(await app.evaluate(() => (globalThis as any).lifetimeEvidence.guests.length)).toBe(
        closedGuests + 1,
      );
      observations.push(await record(app, page, 'after retry and external navigation'));
      await page.evaluate(() => (window as any).lifetimeFixture.close('B-1', true));
      await expect
        .poll(() => app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-1')))
        .toBe(false);
      const removedLayout = await page.evaluate(() => (window as any).lifetimeFixture.records().B);
      expect(removedLayout.visible).not.toContain('B-1');
      expect(removedLayout.hidden).not.toContain('B-1');
      expect(removedLayout.owners).not.toHaveProperty('B-1');
      const removedList = await app.evaluate(() =>
        (globalThis as any).lifetimeCdp.listAllTabs('B'),
      );
      expect(removedList.stale).toBe(false);
      expect(removedList.tabs.map((tab: { tabId: string }) => tab.tabId)).not.toContain('B-1');
      const removedResult = await app.evaluate(
        (_electron, url) => (globalThis as any).lifetimeNavigate('B-1', url),
        nextUrl,
      );
      expect(removedResult).toMatchObject({
        success: false,
        results: [
          {
            action: 'navigate',
            success: false,
            error: expect.stringMatching(/B-1.*not found.*workspace B/),
          },
        ],
      });
      expect(await page.evaluate(() => (window as any).lifetimeFixture.records().B)).toEqual(
        removedLayout,
      );
      expect(await app.evaluate(() => (globalThis as any).lifetimeCdp.isTabMounted('B-1'))).toBe(
        false,
      );
      await page.evaluate(() => (window as any).lifetimeFixture.archive('B'));
      await expect
        .poll(async () =>
          (await guestSnapshot(app)).live.some((guest: LiveGuest) => guest.url.includes('tab=B-')),
        )
        .toBe(false);
      expect(await app.evaluate(() => (globalThis as any).lifetimeEvidence.guests.length)).toBe(
        closedGuests + 1,
      );
    } finally {
      await teardown(app, page, profile, observations, testInfo);
    }
  });
}

for (const owned of [false, true]) {
  for (const rapid of [false, true]) {
    test(`workspace A/B preserves ${owned ? 'agent-owned' : 'user'} guests (${rapid ? 'rapid' : 'ordinary'})`, async ({}, testInfo) => {
      test.setTimeout(120_000);
      const { app, page, profile } = await launch(owned);
      const observations: any[] = [];
      try {
        await readyPanel(app, page, 'A-1');
        await ready(app, 'B-1');
        await ready(app, 'B-2');
        await seed(app);
        observations.push(await record(app, page, 'initial A'));
        const initialA = observations[0].live.find((guest: any) => guest.url.endsWith('tab=A-1'));
        observations[0].capture = await captureOriginal(
          app,
          initialA.id,
          testInfo,
          'visible-A-control',
        );
        expect(observations[0].capture.direct, 'visible A capture control').toMatchObject({
          empty: false,
        });
        await page.evaluate(() => (window as any).lifetimeFixture.switchWorkspace('B'));
        await readyPanel(app, page, 'B-1');
        await seed(app, 'B-1');
        observations.push(await record(app, page, 'first visible B'));
        const initialB = observations[1].live.find((guest: any) => guest.url.endsWith('tab=B-1'));
        const firstCapture = await captureOriginal(app, initialA.id, testInfo);
        observations[1].capture = firstCapture;
        expect
          .soft(firstCapture.direct, 'original A paints while B active')
          .toMatchObject({ empty: false });
        expect
          .soft(firstCapture.addressed, 'production A screenshot while B active')
          .toMatchObject({
            width: expect.any(Number),
            height: expect.any(Number),
          });
        await page.evaluate(() => (window as any).lifetimeFixture.switchWorkspace('A'));
        for (let i = 0; i < 3; i++) {
          if (rapid) {
            await page.evaluate(async () => {
              for (const workspace of ['B', 'A', 'B', 'A']) {
                await (window as any).lifetimeFixture.switchWorkspace(workspace);
              }
            });
          }
          await page.evaluate(() => (window as any).lifetimeFixture.switchWorkspace('B'));
          if (!rapid) await readyPanel(app, page, 'B-1');
          observations.push(await record(app, page, `B ${i}`));
          await page.evaluate(() => (window as any).lifetimeFixture.switchWorkspace('A'));
          await readyPanel(app, page, 'A-1');
          observations.push(await record(app, page, `A ${i}`));
        }
        for (const observation of observations.slice(1)) {
          for (const [tabId, initial, baseline] of [
            ['A-1', initialA, observations[0]],
            ['B-1', initialB, observations[1]],
          ] as const) {
            expect.soft(observation.records[tabId[0]].visible, observation.label).toContain(tabId);
            const guests = observation.live.filter((guest: any) =>
              guest.url.endsWith(`tab=${tabId}`),
            );
            expect
              .soft(
                guests.map((guest: any) => guest.id),
                `${observation.label}: ${tabId} identity`,
              )
              .toEqual([initial.id]);
            for (const guest of guests) {
              expect.soft(guest.state, observation.label).toEqual(initial.state);
              expect
                .soft(guest.muted, `${observation.label}: ${tabId} muted`)
                .toBe(
                  !observation.label.startsWith(tabId[0]) &&
                    observation.label !== `first visible ${tabId[0]}`,
                );
            }
            const element = observation.elements.find((entry: any) => entry.id === initial.id);
            const background =
              !observation.label.startsWith(tabId[0]) &&
              observation.label !== `first visible ${tabId[0]}`;
            expect
              .soft(
                element?.ancestors.some((entry: any) => entry.inert),
                `${observation.label}: ${tabId} inert`,
              )
              .toBe(background);
            expect
              .soft(
                element?.ancestors.some((entry: any) => entry.opacity === '0'),
                `${observation.label}: ${tabId} concealed`,
              )
              .toBe(background);
            expect
              .soft(
                element?.ancestors.some((entry: any) => entry.hidden === 'true'),
                `${observation.label}: ${tabId} aria-hidden`,
              )
              .toBe(background);
            expect
              .soft(
                element?.ancestors.some((entry: any) => entry.display === 'none'),
                `${observation.label}: ${tabId} rendered`,
              )
              .toBe(false);
            expect
              .soft(
                observation.registered.find((entry: any) => entry.tabId === tabId)?.webContentsId,
                `${observation.label}: ${tabId} registered identity`,
              )
              .toBe(initial.id);
            expect
              .soft(
                observation.addressed.find((entry: any) => entry.tabId === tabId).state,
                `${observation.label}: production CDP ${tabId}`,
              )
              .toEqual(initial.state);
            expect
              .soft(
                navigationCount(observation, tabId),
                `${observation.label}: ${tabId} top-level navigations`,
              )
              .toBe(navigationCount(baseline, tabId));
          }
        }
      } finally {
        await teardown(app, page, profile, observations, testInfo);
      }
    });
  }

  test(`cold offscreen-to-visible ${owned ? 'agent-owned' : 'user'} handoff diagnostic (not repaired)`, async ({}, testInfo) => {
    const { app, page, profile } = await launch(owned);
    const observations: any[] = [];
    try {
      await ready(app, 'B-1');
      await ready(app, 'B-2');
      await seed(app, 'B-1');
      observations.push(await record(app, page, 'cold B offscreen'));
      await page.evaluate(() => (window as any).lifetimeFixture.switchWorkspace('B'));
      await readyPanel(app, page, 'B-1');
      observations.push(await record(app, page, 'first visible B'));
      expect(observations[1].records.B.visible).toContain('B-1');
      const before = observations[0].live.find((guest: any) => guest.url.endsWith('tab=B-1'));
      const after = observations[1].live.find((guest: any) => guest.url.endsWith('tab=B-1'));
      testInfo.annotations.push({
        type: 'diagnostic',
        description: JSON.stringify({
          preserved: before.id === after.id && before.state.marker === after.state.marker,
          before,
          after,
        }),
      });
    } finally {
      await teardown(app, page, profile, observations, testInfo);
    }
  });

  test(`panel tabs retain ${owned ? 'agent-owned' : 'user'} guests; explicit cleanup destroys them`, async ({}, testInfo) => {
    test.setTimeout(120_000);
    const { app, page, profile } = await launch(owned);
    const observations: any[] = [];
    try {
      await readyPanel(app, page, 'A-1');
      await ready(app, 'B-1');
      await ready(app, 'B-2');
      await seed(app);
      observations.push(await record(app, page, 'initial'));
      const initial = observations[0].live.find((guest: any) => guest.url.endsWith('tab=A-1'));
      for (let i = 0; i < 3; i++) {
        await page.evaluate(() => (window as any).lifetimeFixture.switchPanelTab('A-2'));
        await readyPanel(app, page, 'A-2');
        observations.push(await record(app, page, `panel background ${i}`));
        expect(observations.at(-1).live.find((guest: any) => guest.id === initial.id)).toEqual({
          ...initial,
          muted: true,
        });
        if (i === 0) {
          const capture = await captureOriginal(app, initial.id, testInfo, 'A1-while-A2-active');
          observations.at(-1).capture = capture;
          expect.soft(capture.direct).toMatchObject({ empty: false });
          expect
            .soft(capture.addressed)
            .toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
        }
        await page.evaluate(() => (window as any).lifetimeFixture.switchPanelTab('A-1'));
        await readyPanel(app, page, 'A-1');
        observations.push(await record(app, page, `panel return ${i}`));
        const returned = observations
          .at(-1)
          .live.filter((guest: any) => guest.url.endsWith('tab=A-1'));
        expect(
          returned.map((guest: any) => guest.id),
          'original panel guest identity',
        ).toEqual([initial.id]);
        expect(returned[0].url, 'original panel URL').toBe(initial.url);
        expect(returned[0].state, 'original panel in-memory state').toEqual(initial.state);
        expect(returned[0].viewport, 'original panel viewport').toEqual(initial.viewport);
        expect(returned[0].muted, 'active panel is unmuted').toBe(false);
        expect(
          observations.at(-1).guests.find((guest: any) => guest.id === initial.id).navigations,
        ).toHaveLength(1);
      }
      await page.evaluate(() => (window as any).lifetimeFixture.close('A-1', true));
      await expect
        .poll(
          async () =>
            (await guestSnapshot(app)).live.some((guest: LiveGuest) =>
              guest.url.endsWith('tab=A-1'),
            ),
          { timeout: GUEST_TEARDOWN_TIMEOUT_MS },
        )
        .toBe(false);
      observations.push(await record(app, page, 'explicit close'));
      expect(observations.at(-1).records.A.visible).not.toContain('A-1');
      await page.evaluate(() => (window as any).lifetimeFixture.archive('A'));
      await expect
        .poll(
          async () =>
            (await guestSnapshot(app)).live.some((guest: LiveGuest) =>
              guest.url.includes('tab=A-'),
            ),
          { timeout: GUEST_TEARDOWN_TIMEOUT_MS },
        )
        .toBe(false);
      observations.push(await record(app, page, 'archive'));
      expect(observations.at(-1).records.A).toBeUndefined();
    } finally {
      await teardown(app, page, profile, observations, testInfo);
    }
  });
}

test('WebMCP tools registered by a page are listed and called through browser actions', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const { app, page, profile } = await launch(true);
  const observations: any[] = [];
  const exec = (actions: object[], agentId = 'fixture-agent') =>
    app.evaluate(
      (_electron, { actions, agentId }) =>
        (globalThis as any).lifetimeExecute({ actions, tabId: 'A-1' }, undefined, agentId, 'A'),
      { actions, agentId },
    );
  try {
    await ready(app, 'A-1');
    const url = `${guestUrl}/webmcp?tab=A-1`;
    const navigation = await app.evaluate(
      (_electron, url) => (globalThis as any).lifetimeNavigate('A-1', url, 'fixture-agent'),
      url,
    );
    expect(navigation).toMatchObject({ success: true });

    let listed: any;
    await expect
      .poll(async () => {
        listed = await exec([{ action: 'listTools' }]);
        return listed.results[0].result?.tools?.map((tool: any) => tool.name);
      })
      .toEqual(['add_item', 'always_fails']);
    observations.push({ label: 'listTools', result: listed });
    expect(listed.results[0].warning).toBeUndefined();
    expect(listed.results[0].result.tools[0]).toMatchObject({
      name: 'add_item',
      description: 'Add a to-do item',
      inputSchema: WEBMCP_ADD_ITEM_SCHEMA,
      origin: new URL(guestUrl).origin,
    });

    const called = await exec([
      { action: 'callTool', name: 'add_item', input: { text: 'Buy milk' } },
      {
        action: 'evaluate',
        expression: '[...document.querySelectorAll("#items li")].map((li) => li.textContent)',
      },
    ]);
    const [added, items] = called.results;
    const [failed] = (await exec([{ action: 'callTool', name: 'always_fails' }])).results;
    const [missing] = (await exec([{ action: 'callTool', name: 'missing_tool' }])).results;
    observations.push({ label: 'callTool', results: [added, items, failed, missing] });
    expect(added).toMatchObject({
      action: 'callTool',
      success: true,
      result: { content: [{ type: 'text', text: 'Added Buy milk' }] },
    });
    expect(items.result).toEqual(['Buy milk']);
    expect(failed).toMatchObject({ action: 'callTool', success: false });
    // Chromium reports a throwing tool as a generic invocation failure, not the page's message.
    expect(failed.error).toContain('always_fails');
    expect(failed.error).toContain('invocation failed');
    expect(missing).toMatchObject({ action: 'callTool', success: false });
    expect(missing.error).toContain('add_item');

    const foreign = await exec(
      [{ action: 'callTool', name: 'add_item', input: { text: 'Not mine' } }],
      'other-agent',
    );
    observations.push({ label: 'foreign callTool', result: foreign });
    expect(foreign.results[0]).toMatchObject({ success: false, errorCode: 'not-owner' });
    expect(
      (
        await exec([
          { action: 'evaluate', expression: 'document.querySelectorAll("#items li").length' },
        ])
      ).results[0].result,
    ).toBe(1);
  } finally {
    await teardown(app, page, profile, observations, testInfo);
  }
});
