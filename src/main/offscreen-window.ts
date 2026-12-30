import { BrowserWindow, type BrowserWindow as BrowserWindowType } from 'electron';
import {
  isBackgroundBrowserHostWindow,
  isCreatingBackgroundBrowserHost,
} from './background-browser-host';
import { isCreatingPrintWindow, isPrintWindow } from './print-window';

/**
 * Automated render windows never participate in app focus, input ownership, or hang dialogs.
 * @internal
 */
export function isOffscreenWindow(window: BrowserWindowType): boolean {
  return !window.isDestroyed?.() && window.webContents?.isOffscreen?.() === true;
}

/**
 * Whether `window` is an internal non-app helper window (offscreen render,
 * hidden background browser host, or hidden print window).
 *
 * Pass `{ duringCreation: true }` from `app.on('browser-window-created')`
 * listeners: Electron fires that event synchronously inside
 * `new BrowserWindow(...)` before callers can mark the new instance.
 */
export function isNonAppWindow(
  window: BrowserWindowType,
  options?: { duringCreation?: boolean },
): boolean {
  return (
    isOffscreenWindow(window) ||
    isBackgroundBrowserHostWindow(window) ||
    isPrintWindow(window) ||
    (options?.duringCreation === true &&
      (isCreatingBackgroundBrowserHost() || isCreatingPrintWindow()))
  );
}

export function getAppWindows(): BrowserWindowType[] {
  return BrowserWindow.getAllWindows().filter((window) => !isNonAppWindow(window));
}
