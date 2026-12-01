/**
 * Window bridges with browser behavior richer than a forwarded() fallback.
 *
 * The plain window request channels (`window:set-*`, `window:get-full-screen`,
 * `window:cycle-focus`, `window:close`, `app:get-version`, ...) are marked
 * `forwarded()` in `$shared/ipc-registry`. What remains here: the full-screen
 * toggle, which uses the DOM Fullscreen API without a desktop bridge, and the
 * `window:fullscreen` event relay.
 */
import { expectsElectronPreloadBridge } from '$lib/utils/platform-capabilities';
import { emitMockIpcEvent, registerMockIpcHandler } from '$shared/ipc-mock-router';
import { IPC_CHANNELS } from '$shared/ipc-registry';

/**
 * Register the window full-screen toggle bridge (HUD). Forwards to the real
 * preload bridge when present so the main-process handler in
 * features/system/main/system.ipc.ts runs (`BrowserWindow.setFullScreen`); in
 * browser dev builds it drives the DOM Fullscreen API so the toggle still
 * works. Idempotent.
 */
export function registerWindowFullScreenBridge(): void {
  registerMockIpcHandler(IPC_CHANNELS.WINDOW.SET_FULL_SCREEN, async (payload?: unknown) => {
    const bridge = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (bridge && typeof bridge.invoke === 'function') {
      return bridge.invoke(IPC_CHANNELS.WINDOW.SET_FULL_SCREEN, payload);
    }
    const wantFullScreen = !!(payload as { fullScreen?: boolean } | undefined)?.fullScreen;
    try {
      if (wantFullScreen) {
        await document.documentElement.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
      return { success: true, fullScreen: !!document.fullscreenElement };
    } catch {
      return { success: false, fullScreen: !!document.fullscreenElement };
    }
  });
}

/**
 * Relay full-screen state changes onto the mock-router event channel that
 * `listenSync('window:fullscreen')` consumers subscribe to. In Electron the
 * main process sends `window:fullscreen` on every enter/leave-full-screen
 * (including OS gestures) to the real preload bridge; in browser dev builds
 * the DOM `fullscreenchange` event drives the same channel.
 */
export function registerWindowFullScreenEventRelay(): void {
  if (typeof window === 'undefined') return;
  // A non-preload bridge (browser dev mock, CT fixture bridge) already listens
  // on the mock router, so relaying through it would re-emit forever.
  const bridge = expectsElectronPreloadBridge() ? window.electronAPI : undefined;
  if (bridge && typeof bridge.on === 'function') {
    bridge.on('window:fullscreen', (fullScreen: boolean) => {
      emitMockIpcEvent('window:fullscreen', fullScreen);
    });
  } else if (typeof document !== 'undefined') {
    document.addEventListener('fullscreenchange', () => {
      emitMockIpcEvent('window:fullscreen', !!document.fullscreenElement);
    });
  }
}

registerWindowFullScreenBridge();
registerWindowFullScreenEventRelay();
