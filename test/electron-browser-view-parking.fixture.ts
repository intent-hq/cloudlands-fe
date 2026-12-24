/** Real Electron evidence: parked main-owned browser views never bleed into the app window. */
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

test('parked main-owned browser views stay out of the transparent tab strip while still painting and capturing', async ({}, testInfo) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'intent-browser-view-parking-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const entry = join(root, 'entry.ts');
    await writeFile(
      entry,
      `export { BrowserViewService } from ${JSON.stringify(resolve('src/features/browser/main/browser-view-service.ts'))};
       export { embeddedBrowserCdp } from ${JSON.stringify(resolve('src/features/browser/main/embedded-browser-cdp-service.ts'))};`,
    );
    await build({
      configFile: false,
      logLevel: 'error',
      plugins: [
        {
          name: 'isolate-parking-fixture-services',
          enforce: 'pre',
          resolveId(id) {
            if (id === '../../../shared/logger') return '\0parking-logger';
            if (id === '../../system/main/system.ipc') return '\0parking-window-routing';
          },
          load(id) {
            if (id === '\0parking-logger')
              return 'export class Logger { info() {} debug() {} warn() {} error() {} }';
            if (id === '\0parking-window-routing')
              return `export function sendToWorkspaceWindows() { return { windowCount: 0, browserClientsNotified: false, delivered: false }; }
                export function getWindowIdsForWorkspace() { return []; }
                export function getRendererWebContentsForWorkspace() { return []; }`;
          },
        },
      ],
      resolve: { alias: { $shared: resolve('src/shared') } },
      ssr: { noExternal: true },
      build: {
        ssr: entry,
        outDir: root,
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
          external: ['electron'],
          output: { format: 'cjs', entryFileNames: 'parking.cjs' },
        },
      },
    });

    await writeFile(
      join(root, 'main.cjs'),
      `
      const { app, BaseWindow, BrowserWindow, WebContentsView } = require('electron');
      app.setPath('userData', ${JSON.stringify(join(root, 'profile'))});
      app.setPath('sessionData', ${JSON.stringify(join(root, 'profile'))});
      app.on('window-all-closed', () => {});
      app.whenReady().then(async () => {
        const bundle = require(${JSON.stringify(join(root, 'parking.cjs'))});
        const win = new BrowserWindow({
          x: 0,
          y: 0,
          width: 600,
          height: 400,
          frame: false,
          show: true,
          transparent: true,
          backgroundColor: '#00000000',
          webPreferences: { sandbox: true },
        });
        await win.loadURL(
          'data:text/html,<style>html,body{margin:0;width:100%;height:100%;background:%23112233}</style>',
        );

        const machine = new WebContentsView({ webPreferences: { sandbox: true } });
        machine.setBackgroundColor('#00000000');
        machine.setBounds({ x: 0, y: 0, width: 600, height: 400 });
        win.contentView.addChildView(machine);
        await machine.webContents.loadURL(
          'data:text/html,<style>html,body{margin:0;width:100%;height:100%;background:transparent}.top{height:40px;background:transparent}.body{height:360px;background:%23222222}</style><div class=top></div><div class=body></div>',
        );

        const service = new bundle.BrowserViewService({
          createView: (webPreferences) => new WebContentsView({ webPreferences }),
          createParkingWindow: ({ width, height }) =>
            new BaseWindow({
              width,
              height,
              show: false,
              focusable: false,
              skipTaskbar: true,
              useContentSize: true,
              enableLargerThanScreen: true,
              frame: false,
              hasShadow: false,
              hiddenInMissionControl: true,
            }),
          webPreferences: () => ({ sandbox: true, contextIsolation: true, nodeIntegration: false }),
          secureContents: () => {},
          isNavigationAllowed: () => true,
          machineViewFor: (w, backendId) => (w === win && backendId === 'local' ? machine.webContents : null),
          shownMachine: () => 'local',
          cdp: bundle.embeddedBrowserCdp,
          send: () => {},
        });
        bundle.embeddedBrowserCdp.setMainOwnedBrowserViews(service);
        globalThis.parkingFixture = { win, machine, service, cdp: bundle.embeddedBrowserCdp };
      });
      `,
    );

    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith('DD_') && !['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key),
      ),
    );
    app = await electron.launch({
      args: [join(root, 'main.cjs')],
      env: { ...env, DD_TRACE_ENABLED: 'false' },
    });
    await expect.poll(() => app!.evaluate(() => !!(globalThis as any).parkingFixture)).toBe(true);

    const outcome = await app.evaluate(
      async ({ BaseWindow, BrowserWindow, desktopCapturer, nativeImage, webContents }) => {
        const { win, machine, service, cdp } = (globalThis as any).parkingFixture;
        const pageUrl =
          'data:text/html,<style>html,body{margin:0;width:100%;height:100%;background:%23ff0000}</style>';
        const created = service.create(
          { backendId: 'local', workspaceId: 'ws-1', tabId: 'tab-park' },
          win,
          pageUrl,
        );

        // Wait deterministically for the initial navigation to finish loading.
        const wc = webContents.fromId(created.webContentsId);
        if (wc && (wc.isLoading() || !wc.getURL().startsWith('data:text/html'))) {
          await new Promise<void>((resolveLoad, rejectLoad) => {
            const cleanup = () => {
              wc.removeListener('did-finish-load', onDone);
              wc.removeListener('did-stop-loading', onDone);
              wc.removeListener('did-fail-load', onFail);
            };
            const onDone = () => {
              if (wc.getURL().startsWith('data:text/html')) {
                cleanup();
                resolveLoad();
              }
            };
            const onFail = (_event: unknown, code: number, desc: string) => {
              cleanup();
              rejectLoad(new Error(`parked page failed to load: ${code} ${desc}`));
            };
            wc.on('did-finish-load', onDone);
            wc.on('did-stop-loading', onDone);
            wc.on('did-fail-load', onFail);
            if (!wc.isLoading()) onDone();
          });
        }

        // 1. Immediate screenshot on a detached page parks it, captures cleanly, and unparks.
        const shotStart = Date.now();
        const immediateShot = await cdp.screenshot('tab-park');
        const immediateShotMs = Date.now() - shotStart;
        const immediateImg = nativeImage.createFromBuffer(
          Buffer.from(immediateShot.base64, 'base64'),
        );
        const baseWindowsAfterImmediate = BaseWindow.getAllWindows().length;

        // 2. Hold drawing (simulating agent activity) so the page stays parked.
        const release = service.holdDrawing(created.webContentsId);
        await machine.webContents.executeJavaScript(
          'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
        );

        const placementWhileHeld = service.placementOf('tab-park');
        const isParkedWhileHeld = service.isParked(created.webContentsId);
        const appChildrenCountWhileHeld = win.contentView.children.length;
        const appOnlyHasMachine =
          win.contentView.children.length === 1 && win.contentView.children[0] === machine;
        const browserWindowCountWhileHeld = BrowserWindow.getAllWindows().length;
        const allBaseWindowsWhileHeld = BaseWindow.getAllWindows();
        const baseWindowCountWhileHeld = allBaseWindowsWhileHeld.length;
        const parkingWin = allBaseWindowsWhileHeld.find((w) => w !== win);
        const parkingWinVisible = parkingWin ? parkingWin.isVisible() : true;
        const parkingWinChildCount = parkingWin ? parkingWin.contentView.children.length : 0;

        // Attach a screenshot of the app window as manual review evidence (no pixel assertions).
        let topStripPngBase64 = '';
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1280, height: 800 },
        });
        const screenSource = sources[0];
        if (screenSource) {
          const thumb = screenSource.thumbnail;
          const size = thumb.getSize();
          topStripPngBase64 = thumb
            .crop({
              x: 0,
              y: 0,
              width: Math.min(600, size.width),
              height: Math.min(400, size.height),
            })
            .toPNG()
            .toString('base64');
        }

        // Check rAF ticks while parked.
        const rafTicked = await Promise.race([
          service
            .command('tab-park', {
              type: 'execute-javascript',
              code: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
            })
            .then((res: { value?: unknown }) => res.value === true),
          new Promise((r) => setTimeout(() => r(false), 1500)),
        ]);

        // Check renderer-side capture command while parked.
        const captureResult = await service.command('tab-park', { type: 'capture' });

        // Check emulated mobile viewport screenshot while parked.
        cdp.setTabOwner('tab-park', 'agent-1', undefined, { width: 390, height: 844 });
        const emulatedShot = await cdp.screenshot('tab-park');

        // Transition parked -> shown -> detached keeps same webContents and destroys parking window.
        service.setPlacement('tab-park', { x: 20, y: 80, width: 500, height: 280 }, true);
        const placementWhenShown = service.placementOf('tab-park');
        const baseWindowsWhenShown = BaseWindow.getAllWindows().length;
        service.detach('tab-park');
        release?.();
        const placementAfterRelease = service.placementOf('tab-park');
        const baseWindowsAfterRelease = BaseWindow.getAllWindows().length;
        const wcIdAfter = service.stateOf('tab-park')?.webContentsId;

        service.destroy('tab-park');
        win.destroy();

        return {
          createdWcId: created.webContentsId,
          wcIdAfter,
          immediateShotMs,
          immediateSize: immediateImg.getSize(),
          baseWindowsAfterImmediate,
          placementWhileHeld,
          isParkedWhileHeld,
          appChildrenCountWhileHeld,
          appOnlyHasMachine,
          browserWindowCountWhileHeld,
          baseWindowCountWhileHeld,
          parkingWinVisible,
          parkingWinChildCount,
          topStripPngBase64,
          rafTicked,
          captureHasData:
            typeof captureResult.dataUrl === 'string' &&
            captureResult.dataUrl.startsWith('data:image/png;base64,'),
          emulatedSize: { width: emulatedShot.width, height: emulatedShot.height },
          placementWhenShown,
          baseWindowsWhenShown,
          placementAfterRelease,
          baseWindowsAfterRelease,
        };
      },
    );

    if (outcome.topStripPngBase64) {
      await testInfo.attach('parked-app-window-no-bleed.png', {
        body: Buffer.from(outcome.topStripPngBase64, 'base64'),
        contentType: 'image/png',
      });
    }

    expect(outcome.placementWhileHeld).toBe('parked');
    expect(outcome.isParkedWhileHeld).toBe(true);
    expect(outcome.appChildrenCountWhileHeld).toBe(1);
    expect(outcome.appOnlyHasMachine).toBe(true);
    expect(outcome.browserWindowCountWhileHeld).toBe(1);
    expect(outcome.baseWindowCountWhileHeld).toBe(2);
    expect(outcome.parkingWinVisible).toBe(false);
    expect(outcome.parkingWinChildCount).toBe(1);
    expect(outcome.rafTicked).toBe(true);
    expect(outcome.captureHasData).toBe(true);
    expect(outcome.immediateShotMs).toBeLessThan(3000);
    expect(outcome.immediateSize.width).toBeGreaterThan(0);
    expect(outcome.immediateSize.height).toBeGreaterThan(0);
    expect(outcome.emulatedSize).toEqual({ width: 390, height: 844 });
    expect(outcome.baseWindowsAfterImmediate).toBe(1);
    expect(outcome.placementWhenShown).toBe('shown');
    expect(outcome.baseWindowsWhenShown).toBe(1);
    expect(outcome.placementAfterRelease).toBe('detached');
    expect(outcome.baseWindowsAfterRelease).toBe(1);
    expect(outcome.wcIdAfter).toBe(outcome.createdWcId);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
