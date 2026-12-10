/**
 * Intent app windows (Labs): top-level windows that show an agent-built app
 * from the `intent-app://` scheme. They are not Intent windows. They have their
 * own preload (`window.intent` only), their own session partition and their own
 * navigation and popup rules, so:
 *
 * - the global web-contents security hook skips them (the app host owns their
 *   navigation, popups and webview rules);
 * - `getRendererWebContents` never returns them, so no Intent IPC push reaches
 *   an app renderer;
 * - Intent's window lists (Window menu, activation) leave them out.
 *
 * A level 3 app window has two contents: the host-owned chrome (the window's
 * own web contents: permission pill, Revoke & Close, prompts) and the app in a
 * child view. Only the app contents may use the app bridge channel, and only
 * the chrome contents the chrome channel.
 *
 * This module has no imports so every main module can use it.
 */

const appContentsIds = new Set<number>();
const appWindowIds = new Set<number>();
const chromeContentsIds = new Set<number>();

interface WindowLike {
  id: number;
  webContents: { id: number };
}

/**
 * Mark a new app window. Call right after construction, before loadURL.
 * `appContents`: the app's contents when it is not the window's own (level 3).
 */
export function markIntentAppWindow(window: WindowLike, appContents?: { id: number }): void {
  appWindowIds.add(window.id);
  if (appContents) {
    appContentsIds.add(appContents.id);
    chromeContentsIds.add(window.webContents.id);
  } else {
    appContentsIds.add(window.webContents.id);
  }
}

/** Forget a closed app window. */
export function unmarkIntentAppWindow(
  windowId: number,
  contentsId: number,
  chromeContentsId?: number,
): void {
  appWindowIds.delete(windowId);
  appContentsIds.delete(contentsId);
  if (chromeContentsId !== undefined) chromeContentsIds.delete(chromeContentsId);
}

/** The host-owned chrome contents of a level 3 app window. */
export function isIntentAppChromeContents(contents: { id: number }): boolean {
  return chromeContentsIds.has(contents.id);
}

export function isIntentAppWindow(window: { id: number; isDestroyed?(): boolean }): boolean {
  return appWindowIds.has(window.id);
}

export function isIntentAppContents(contents: { id: number }): boolean {
  return appContentsIds.has(contents.id);
}
