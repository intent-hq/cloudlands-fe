import { BrowserWindow, session } from 'electron';
import { BROWSER_PANEL_PARTITION } from '../shared/constants';
import { browserPanelPageOwner } from './browser-panel-pages';
import { IPC_CHANNELS } from '../shared/ipc-registry';
import { isMachineViewOf } from './window-backend';
import { isIntentAppChromeContents, isIntentAppContents } from './intent-app-windows';
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';

const trustedBrowserBridgeBrand = Symbol('trusted-browser-bridge-ipc-context');

export interface TrustedBrowserBridgeIpcContext {
  readonly kind: 'trusted-browser-bridge';
  readonly [trustedBrowserBridgeBrand]: true;
}

type PrivilegedIpcContext = IpcMainInvokeEvent | TrustedBrowserBridgeIpcContext;

export class IpcAuthorizationError extends Error {
  constructor(
    public readonly channel: string,
    public readonly reason: string,
  ) {
    super(`Unauthorized IPC invocation on ${channel}: ${reason}`);
    this.name = 'IpcAuthorizationError';
  }
}

export function createTrustedBrowserBridgeIpcContext(): TrustedBrowserBridgeIpcContext {
  return Object.freeze({
    kind: 'trusted-browser-bridge',
    [trustedBrowserBridgeBrand]: true as const,
  });
}

function isTrustedBrowserBridgeIpcContext(
  context: unknown,
): context is TrustedBrowserBridgeIpcContext {
  return (
    typeof context === 'object' &&
    context !== null &&
    trustedBrowserBridgeBrand in context &&
    (context as TrustedBrowserBridgeIpcContext)[trustedBrowserBridgeBrand] === true
  );
}

export function isTrustedRendererUrl(
  value: string,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === 'app:') {
      return url.hostname === 'workspaces' && !url.port && !url.username && !url.password;
    }

    if (environment.NODE_ENV !== 'development' || url.protocol !== 'http:') return false;
    const expectedPort = environment.DEV_PORT || '5190';
    return (
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1') &&
      url.port === expectedPort &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** Throws unless `sender` is an app renderer: an app window's contents or its machine view. */
function assertAppRenderer(sender: WebContents, channel: string): void {
  if (sender.session !== session.defaultSession) {
    throw new IpcAuthorizationError(channel, 'unexpected session');
  }
  const owner = BrowserWindow.fromWebContents(sender);
  if (
    !owner ||
    owner.isDestroyed() ||
    (owner.webContents !== sender && !isMachineViewOf(owner, sender))
  ) {
    throw new IpcAuthorizationError(channel, 'sender is not an app window');
  }
}

function assertAuthorizedIpcContext(context: PrivilegedIpcContext, channel: string): void {
  if (isTrustedBrowserBridgeIpcContext(context)) return;

  const event = context as IpcMainInvokeEvent;
  const sender = event?.sender;
  const senderFrame = event?.senderFrame;
  if (!sender || sender.isDestroyed() || sender.getType() !== 'window') {
    throw new IpcAuthorizationError(channel, 'unexpected sender');
  }
  if (!senderFrame || senderFrame !== sender.mainFrame) {
    throw new IpcAuthorizationError(channel, 'subframe invocation');
  }
  assertAppRenderer(sender, channel);
  if (!isTrustedRendererUrl(senderFrame.url)) {
    throw new IpcAuthorizationError(channel, 'unexpected renderer URL');
  }
}

/**
 * Channels that web pages in the browser panel (`<webview>` guests and
 * main-owned pages) may invoke (through the passkey frame preload). Closed list: every other channel admits app
 * renderers only. The handlers still check the frame origin and RP ID.
 * @internal Exported for the authorization tests.
 */
export const BROWSER_PANEL_GUEST_IPC_CHANNELS: ReadonlySet<string> = new Set([
  IPC_CHANNELS.PASSKEYS.PAGE_CREATE,
  IPC_CHANNELS.PASSKEYS.PAGE_GET,
  IPC_CHANNELS.PASSKEYS.PAGE_CANCEL,
  IPC_CHANNELS.PASSKEYS.PAGE_CAPABILITIES,
]);

function assertBrowserPanelGuestIpcContext(context: unknown, channel: string): void {
  if (isTrustedBrowserBridgeIpcContext(context)) {
    throw new IpcAuthorizationError(channel, 'browser bridge cannot act as a web page');
  }
  const event = context as IpcMainInvokeEvent;
  const sender = event?.sender;
  const senderFrame = event?.senderFrame;
  const type = sender && !sender.isDestroyed() ? sender.getType() : null;
  // A `<webview>` guest, or a main-owned page (a WebContentsView reports
  // 'window'); browserPanelPageOwner admits only pages BrowserViewService made.
  if (type !== 'webview' && type !== 'window') {
    throw new IpcAuthorizationError(channel, 'unexpected sender');
  }
  if (sender.session !== session.fromPartition(BROWSER_PANEL_PARTITION)) {
    throw new IpcAuthorizationError(channel, 'unexpected session');
  }
  if (!senderFrame || senderFrame.isDestroyed()) {
    throw new IpcAuthorizationError(channel, 'frame is gone');
  }
  // The owner comes from main's records (webview host, BrowserViewService), never from the page.
  const host = browserPanelPageOwner(sender)?.host;
  if (!host || host.isDestroyed() || host.getType() !== 'window') {
    throw new IpcAuthorizationError(channel, 'page has no app host');
  }
  assertAppRenderer(host, channel);
  if (!isTrustedRendererUrl(host.getURL())) {
    throw new IpcAuthorizationError(channel, 'unexpected host URL');
  }
}

/**
 * Channels that Intent app windows (Labs) may invoke, through their own preload
 * (`src/preload/intent-app.ts`). Closed list: an app window can invoke no other
 * channel, and no Intent renderer or web page can invoke these. The handler
 * still checks that the frame is the window's own `intent-app://<appId>/` page.
 * @internal Exported for the authorization tests.
 */
export const INTENT_APP_WINDOW_IPC_CHANNELS: ReadonlySet<string> = new Set([
  IPC_CHANNELS.INTENT_APP.INVOKE,
]);

function assertIntentAppWindowIpcContext(context: unknown, channel: string): void {
  if (isTrustedBrowserBridgeIpcContext(context)) {
    throw new IpcAuthorizationError(channel, 'browser bridge cannot act as an app window');
  }
  const event = context as IpcMainInvokeEvent;
  const sender = event?.sender;
  const senderFrame = event?.senderFrame;
  if (!sender || sender.isDestroyed() || sender.getType() !== 'window') {
    throw new IpcAuthorizationError(channel, 'unexpected sender');
  }
  if (!isIntentAppContents(sender) || sender.session === session.defaultSession) {
    throw new IpcAuthorizationError(channel, 'sender is not an Intent app window');
  }
  if (!senderFrame || senderFrame !== sender.mainFrame) {
    throw new IpcAuthorizationError(channel, 'subframe invocation');
  }
  let protocol = '';
  try {
    protocol = new URL(senderFrame.url).protocol;
  } catch {
    // An unparsable URL is refused below.
  }
  if (protocol !== 'intent-app:') {
    throw new IpcAuthorizationError(channel, 'unexpected app URL');
  }
}

/**
 * Channels that the host-owned chrome of a level 3 app window may invoke
 * (`src/preload/intent-app-chrome.ts`): the permission pill, Revoke & Close,
 * exec prompts and secret inputs. Closed list: no app contents and no Intent
 * renderer can invoke them.
 * @internal Exported for the authorization tests.
 */
export const INTENT_APP_CHROME_IPC_CHANNELS: ReadonlySet<string> = new Set([
  IPC_CHANNELS.INTENT_APP.CHROME_INVOKE,
]);

function assertIntentAppChromeIpcContext(context: unknown, channel: string): void {
  if (isTrustedBrowserBridgeIpcContext(context)) {
    throw new IpcAuthorizationError(channel, 'browser bridge cannot act as app window chrome');
  }
  const event = context as IpcMainInvokeEvent;
  const sender = event?.sender;
  const senderFrame = event?.senderFrame;
  if (!sender || sender.isDestroyed() || sender.getType() !== 'window') {
    throw new IpcAuthorizationError(channel, 'unexpected sender');
  }
  if (!isIntentAppChromeContents(sender) || sender.session === session.defaultSession) {
    throw new IpcAuthorizationError(channel, 'sender is not Intent app window chrome');
  }
  if (!senderFrame || senderFrame !== sender.mainFrame) {
    throw new IpcAuthorizationError(channel, 'subframe invocation');
  }
  if (!senderFrame.url.startsWith('data:text/html')) {
    throw new IpcAuthorizationError(channel, 'unexpected chrome URL');
  }
}

/**
 * A handler for an {@link INTENT_APP_CHROME_IPC_CHANNELS} channel: app window chrome only.
 * @internal Exported for the authorization tests.
 */
export function createIntentAppChromeIpcHandler<T extends (...args: any[]) => any>(
  channel: string,
  handler: T,
): T {
  return (async (context: IpcMainInvokeEvent, ...args: unknown[]) => {
    assertIntentAppChromeIpcContext(context, channel);
    return handler(context, ...args);
  }) as T;
}

/**
 * A handler for an {@link INTENT_APP_WINDOW_IPC_CHANNELS} channel: Intent app windows only.
 * @internal Exported for the authorization tests.
 */
export function createIntentAppWindowIpcHandler<T extends (...args: any[]) => any>(
  channel: string,
  handler: T,
): T {
  return (async (context: IpcMainInvokeEvent, ...args: unknown[]) => {
    assertIntentAppWindowIpcContext(context, channel);
    return handler(context, ...args);
  }) as T;
}

export function createAuthorizedIpcHandler<T extends (...args: any[]) => any>(
  channel: string,
  handler: T,
): T {
  return (async (context: PrivilegedIpcContext, ...args: unknown[]) => {
    assertAuthorizedIpcContext(context, channel);
    return handler(context, ...args);
  }) as T;
}

/**
 * A handler for a {@link BROWSER_PANEL_GUEST_IPC_CHANNELS} channel: browser-panel pages only
 * (`<webview>` guests and main-owned pages owned by a trusted app renderer).
 * @internal Exported for the authorization tests.
 */
export function createBrowserPanelGuestIpcHandler<T extends (...args: any[]) => any>(
  channel: string,
  handler: T,
): T {
  return (async (context: IpcMainInvokeEvent, ...args: unknown[]) => {
    assertBrowserPanelGuestIpcContext(context, channel);
    return handler(context, ...args);
  }) as T;
}

/**
 * Makes every `ipcMain.handle` registration authorized: browser-panel guest
 * channels get the guest guard, Intent app window channels the app-window
 * guard, all others the app-renderer guard. `onRegister` receives handlers the
 * HTTP IPC bridge may call (guest and app-window channels are excluded: a web
 * page or app request has no meaning there).
 */
export function installIpcHandleAuthorization(
  ipcMain: IpcMain,
  onRegister: (channel: string, handler: ((...args: any[]) => any) | null) => void = () => {},
): void {
  const originalHandle = ipcMain.handle.bind(ipcMain);
  Object.defineProperty(ipcMain, 'handle', {
    value(channel: string, handler: (...args: any[]) => any) {
      const guest = BROWSER_PANEL_GUEST_IPC_CHANNELS.has(channel);
      const appWindow = INTENT_APP_WINDOW_IPC_CHANNELS.has(channel);
      const appChrome = INTENT_APP_CHROME_IPC_CHANNELS.has(channel);
      const authorized = guest
        ? createBrowserPanelGuestIpcHandler(channel, handler)
        : appWindow
          ? createIntentAppWindowIpcHandler(channel, handler)
          : appChrome
            ? createIntentAppChromeIpcHandler(channel, handler)
            : createAuthorizedIpcHandler(channel, handler);
      onRegister(channel, guest || appWindow || appChrome ? null : authorized);
      return originalHandle(channel, authorized);
    },
    writable: false,
    configurable: true,
  });
}
