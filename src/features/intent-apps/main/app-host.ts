/**
 * The Intent app host (Labs; `docs/protocol/methods/apps.md` → "Roles", "The
 * app bridge", "Window identity and open entry"). Main owns, per open app:
 *
 * - one top-level window, titled `Intent App: <name>`, with its own persistent
 *   session partition `persist:intent-app-<appId>`, sandboxed, context
 *   isolation on, Node integration off, and a preload that exposes only
 *   `window.intent`;
 * - the `intent-app://<appId>/` scheme on that partition, served through
 *   `app.readBundle` pinned to the session's bundle hash;
 * - one app session (`app.session.open` on the administrator connection) and
 *   one attached app connection (`app.session.attach` first), which carries
 *   every daemon call of the bridge.
 *
 * One window per app: a second open focuses it. Closing the window closes the
 * session. When the session ends without the host asking, the host reads the
 * app again and keeps or closes the window (see `session-recovery.ts`).
 *
 * A level 3 window (M3) has host-owned chrome: the window's own web contents
 * shows the permission pill and **Revoke & Close** (`app-chrome-page.ts`), and
 * the app runs in a child view under it. Exec prompts and secret inputs show as
 * a sheet of that chrome, with the app view hidden meanwhile. Main routes the
 * daemon's `app:permission-request`, `app:secret-requested` and
 * `app:secrets-changed` events here (`intent-apps.ipc.ts`).
 *
 * One host per machine: the host of a remote machine talks to that machine's
 * daemon (its administrator connection, and app connections on the same WSS
 * transport), and gives its windows that machine's partition and title (see
 * `AppHostMachine`). All hosts share one `intent-app:invoke` handler, which
 * finds the host of the calling window.
 */
import {
  app as electronApp,
  BrowserWindow,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session as electronSession,
  Tray,
  WebContentsView,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
} from 'electron';
import * as path from 'path';
import type { Duplex } from 'stream';
import { fileURLToPath } from 'url';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import { isIntentOs } from '../../../shared/intent-os';
import {
  grantHasFeature,
  intentAppPartition,
  intentAppWindowTitle,
  type IntentApp,
  type IntentAppPermissionRequest,
  type IntentAppPlatform,
  type IntentAppScopes,
  type IntentAppSecretRequest,
  type IntentAppSession,
} from '../../../shared/intent-apps/intent-apps-types';
import { m } from '../../../shared/paraglide/messages.js';
import { showOpenDialog } from '../../../main/file-dialogs';
import { Logger } from '../../../shared/logger';
import { openExternal } from '../../../main/open-external';
import { markIntentAppWindow, unmarkIntentAppWindow } from '../../../main/intent-app-windows';
import {
  APP_CHROME_STRIP_HEIGHT,
  appChromePageUrl,
  chromeShowsSheet,
  type AppChromeState,
} from './app-chrome-page';
import {
  authorizeAppLink,
  linkRulesArePrivileged,
  BridgeCallError,
  openExternalLimit,
  permissionClasses,
  type RollingLimit,
  type TraySpec,
} from './app-host-checks';
import {
  AppDisconnectedError,
  toAppRpcError,
  BRIDGE_VERSION,
  handleBridgeCall,
  type AppInfo,
  type BridgeContext,
  type BridgeResponse,
} from './app-bridge';
import { AppConnection } from './app-connection';
import {
  createAppSchemeHandler,
  INTENT_APP_SCHEME,
  intentAppEntryUrl,
  type AppSchemeTarget,
  type BundleFile,
} from './app-scheme';
import { decideAfterSessionLoss, isSameGrant, type SessionEndReason } from './session-recovery';

const logger = new Logger('IntentAppHost');
const CHANNELS = IPC_CHANNELS.INTENT_APP;

/** Time the app's `session-ended` listeners get before the window closes. */
const SESSION_ENDED_CLOSE_DELAY_MS = 500;
/** How long the host keeps trying to get the app back after a lost session. */
const RECOVERY_BUDGET_MS = 60_000;
const RECOVERY_RETRY_MS = 1_000;
/** The chrome of level 3 windows: no persistent storage, no network. */
const CHROME_PARTITION = 'intent-app-chrome';
/** `app.secrets.provide` takes a value of 1–8192 UTF-8 bytes without NUL. */
const MAX_SECRET_VALUE_BYTES = 8192;

/** The machine of a host: the local one has no key and no label. */
export interface AppHostMachine {
  /** Partition key of the machine (`intentAppPartition`); null for this computer. */
  key: string | null;
  /** The machine's name for window titles; null for this computer. */
  label(): string | null;
}

export const LOCAL_APP_HOST_MACHINE: AppHostMachine = { key: null, label: () => null };

/** Every host whose windows the shared `intent-app:invoke` handler serves. */
const hosts = new Set<IntentAppHost>();
let ipcRegistered = false;
/** A quit that nothing cancelled is under way: windows close normally (a cancelled close would cancel the quit). */
let quitting = false;

function registerSharedIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.handle(CHANNELS.INVOKE, (event, message) => {
    for (const host of hosts) {
      if (host.ownsSender(event)) return host.handleInvoke(event, message);
    }
    return { ok: false, error: { code: 'forbidden', message: 'Not an app window' } };
  });
  ipcMain.handle(CHANNELS.CHROME_INVOKE, (event, message) => {
    for (const host of hosts) {
      if (host.ownsChromeSender(event)) return host.handleChromeInvoke(event, message);
    }
    return { ok: false };
  });
  // Main's own before-quit handler (registered first) cancels the event while it
  // asks about running agents and shuts down, then quits again. Only a quit that
  // nothing cancelled closes app windows directly; a cancelled one changes nothing.
  electronApp.on('before-quit', (event) => {
    quitting = !event.defaultPrevented;
  });
}

/** What the host needs from the administrator connection. */
export interface AppHostAdmin {
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
  /** Resolves once the administrator connection is up (rejects when it cannot be). */
  ready(): Promise<void>;
  /** A new socket on the same transport as the administrator connection. */
  createSocket(): Duplex;
  /** Whether the daemon advertises `intentAppsPrivileged: 1`. */
  privileged?(): Promise<boolean>;
  /**
   * `hostBlockedPaths` of `app.session.open` (M3): this desktop app's own state
   * folders (profile, tokens) that intentd blocks for the session. Null for a
   * remote daemon or one without `intentAppsPrivileged`.
   */
  hostBlockedPaths?(): Promise<string[] | null>;
}

/** The host-owned chrome of a level 3 window. */
interface AppChrome {
  contents: WebContents;
  view: WebContentsView;
  /** Whether the Revoke & Close confirmation sheet is open. */
  revokeConfirm: boolean;
  /** Open exec prompts of the session, oldest first. */
  prompts: IntentAppPermissionRequest[];
  /** Pending secret requests, oldest first. */
  secrets: Array<{ requestId: string; name: string; reason: string | null }>;
  /** Picked paths waiting for the user's confirmation before the grant, oldest first. */
  confirms: Array<{
    requestId: string;
    path: string;
    access: 'read' | 'write';
    flags: string[];
    resolve(accept: boolean): void;
  }>;
  busy: boolean;
  error: string | null;
  notice: string | null;
  noticeTimer: ReturnType<typeof setTimeout> | null;
}

/** How long the strip shows a notice. */
const CHROME_NOTICE_MS = 8_000;

interface OpenApp {
  appId: string;
  name: string;
  version: string;
  window: BrowserWindow;
  /** The app's web contents: the window's own, or the child view's for level 3. */
  contents: WebContents;
  contentsId: number;
  /** Level 3 only. */
  chrome: AppChrome | null;
  /** The manifest scopes (a `$USER_PICK` entry is only here). */
  requestedScopes: IntentAppScopes | null;
  openExternalLimit: RollingLimit;
  /** The daemon advertised `intentAppsPrivileged: 1` when the window opened. */
  privileged: boolean;
  tray: Tray | null;
  session: IntentAppSession;
  connection: AppConnection | null;
  /** The host is ending this window; a connection close is expected. */
  ending: boolean;
  recovering: boolean;
  shortcuts: Set<string>;
  notifications: Map<string, Notification>;
}

function platformName(): IntentAppPlatform {
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'win32') return 'windows';
  return isIntentOs() ? 'intent-os' : 'linux';
}

function errorCode(error: unknown): string | null {
  const data = (error as { data?: { code?: unknown } } | null)?.data;
  return typeof data?.code === 'string' ? data.code : null;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `--intent-app-level=<n>` and `--intent-app-features=<a,b>` for the app preload. */
function grantArguments(session: Pick<IntentAppSession, 'level' | 'features'>): string[] {
  return [
    `--intent-app-level=${session.level}`,
    `--intent-app-features=${session.features.join(',')}`,
  ];
}

function defaultPreloadPath(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../preload-build/preload/intent-app.js',
  );
}

/** The compiled `src/preload/intent-app-chrome.ts`, next to the app preload. */
function chromePreloadPathFor(appPreloadPath: string): string {
  return path.join(path.dirname(appPreloadPath), 'intent-app-chrome.js');
}

function chromeLabels(): AppChromeState['labels'] {
  return {
    pillLabel: m.intentApps_chrome_pill_ariaLabel(),
    revokeAndClose: m.intentApps_chrome_revokeAndClose_label(),
    revoking: m.intentApps_chrome_revoking_label(),
    revokeConfirmHeading: m.intentApps_chrome_revokeConfirm_heading(),
    revokeConfirmDetail: m.intentApps_chrome_revokeConfirm_detail(),
    promptHeading: m.intentApps_chrome_prompt_heading(),
    secretHeading: m.intentApps_chrome_secret_heading(),
    secretReason: m.intentApps_chrome_secret_reason_label(),
    secretPlaceholder: m.intentApps_chrome_secret_placeholder(),
    secretSubmit: m.intentApps_chrome_secret_submit_label(),
    secretDismiss: m.intentApps_chrome_secret_dismiss_label(),
    confirmHeading: m.intentApps_chrome_confirm_heading(),
    confirmAllow: m.intentApps_chrome_confirm_allow_label(),
    confirmCancel: m.intentApps_chrome_confirm_cancel_label(),
  };
}

/** The user-facing text of a critical flag of a path grant. */
function grantFlagLabel(flag: string): string {
  if (flag === 'fs-sensitive') return m.settings_intentApps_flag_fsSensitive();
  if (flag === 'fs-write-broad') return m.settings_intentApps_flag_fsWriteBroad();
  return flag;
}

let nextConfirmId = 1;

export class IntentAppHost {
  private readonly open = new Map<string, OpenApp>();
  private readonly opening = new Map<string, Promise<void>>();
  private readonly byContents = new Map<number, OpenApp>();
  /** Partitions whose scheme handler and rules are installed. */
  private readonly securedPartitions = new Set<string>();
  /** Bumped by closeAll: an open that started earlier is cancelled at its next step. */
  private generation = 0;

  constructor(
    private readonly admin: AppHostAdmin,
    /** Called when the set of open apps changes. */
    private readonly onOpenChanged: () => void,
    /** The compiled `src/preload/intent-app.ts` (an Electron test passes its own bundle). */
    private readonly preloadPath: string = defaultPreloadPath(),
    /** The machine whose daemon `admin` talks to. */
    private readonly machine: AppHostMachine = LOCAL_APP_HOST_MACHINE,
    /** Revoke & Close could not revoke (the window closed anyway); the library shows it. */
    private readonly onRevokeFailed: (appId: string, message: string) => void = () => {},
  ) {}

  openAppIds(): string[] {
    return [...this.open.keys()].sort();
  }

  isOpen(appId: string): boolean {
    return this.open.has(appId);
  }

  /** Answer `intent-app:invoke` for this host's windows. Call once per host. */
  registerIpc(): void {
    hosts.add(this);
    registerSharedIpc();
  }

  /** Whether the IPC sender is one of this host's app windows. */
  ownsSender(event: IpcMainInvokeEvent): boolean {
    return this.byContents.has(event.sender.id);
  }

  /** Whether the IPC sender is the chrome of one of this host's level 3 windows. */
  ownsChromeSender(event: IpcMainInvokeEvent): boolean {
    return this.chromeEntry(event.sender.id) !== null;
  }

  private chromeEntry(contentsId: number): OpenApp | null {
    for (const entry of this.open.values()) {
      if (entry.chrome && entry.chrome.contents.id === contentsId) return entry;
    }
    return null;
  }

  // ---------------------------------------------------------------- M3 events

  /** `app:permission-request`: show the prompt on the app's window. */
  onPermissionRequest(request: IntentAppPermissionRequest): void {
    const entry = this.open.get(request.appId);
    const chrome = entry?.chrome;
    if (!entry || !chrome || entry.ending) return;
    if (request.sessionId && request.sessionId !== entry.session.sessionId) return;
    if (chrome.prompts.some((prompt) => prompt.requestId === request.requestId)) return;
    chrome.prompts.push(request);
    this.updateChrome(entry);
  }

  /** `app:permission-resolved`: the prompt ended (answered here, elsewhere or timed out). */
  onPermissionResolved(appId: string, requestId: string): void {
    const entry = this.open.get(appId);
    const chrome = entry?.chrome;
    if (!entry || !chrome) return;
    const before = chrome.prompts.length;
    chrome.prompts = chrome.prompts.filter((prompt) => prompt.requestId !== requestId);
    if (chrome.prompts.length !== before) this.updateChrome(entry);
  }

  /**
   * The open prompts after a reconnect or an open (`app.pendingPermissions`):
   * the snapshot replaces what the windows show.
   */
  setPendingPermissions(requests: readonly IntentAppPermissionRequest[]): void {
    for (const entry of this.open.values()) {
      const chrome = entry.chrome;
      if (!chrome) continue;
      chrome.prompts = requests.filter(
        (request) =>
          request.appId === entry.appId &&
          (!request.sessionId || request.sessionId === entry.session.sessionId),
      );
      this.updateChrome(entry);
    }
  }

  /** `app:secret-requested`: the masked input on the app's window. */
  onSecretRequested(request: IntentAppSecretRequest): void {
    const entry = this.open.get(request.appId);
    if (entry) this.addSecretRequest(entry, request);
  }

  /**
   * `app:secrets-changed` (a name's provided, persisted or pending request changed):
   * tell the app. Open inputs are checked against `App.secrets` after the library
   * read (`reconcileSecretRequests`), since a new request publishes this event too.
   */
  onSecretsChanged(appId: string, names: readonly string[]): void {
    const entry = this.open.get(appId);
    if (!entry || entry.ending) return;
    if (grantHasFeature(entry.session, 'secrets')) {
      this.send(entry, 'secrets-changed', { names: [...names] });
    }
  }

  /**
   * After a library read: keep a secret input only while `App.secrets` still
   * lists its request as pending (provided elsewhere, dismissed or ended: gone).
   */
  reconcileSecretRequests(apps: readonly IntentApp[]): void {
    for (const entry of this.open.values()) {
      const chrome = entry.chrome;
      if (!chrome || chrome.secrets.length === 0) continue;
      const app = apps.find((candidate) => candidate.id === entry.appId);
      if (!app?.secrets) continue;
      const pending = new Set(
        app.secrets.map((secret) => secret.requestId).filter((id): id is string => !!id),
      );
      const before = chrome.secrets.length;
      chrome.secrets = chrome.secrets.filter((secret) => pending.has(secret.requestId));
      if (chrome.secrets.length !== before) this.updateChrome(entry);
    }
  }

  private addSecretRequest(
    entry: OpenApp,
    request: { requestId: string; name: string; reason: string | null },
  ): void {
    const chrome = entry.chrome;
    if (!chrome || entry.ending) return;
    if (chrome.secrets.some((secret) => secret.requestId === request.requestId)) return;
    chrome.secrets.push({
      requestId: request.requestId,
      name: request.name,
      reason: request.reason ?? null,
    });
    this.updateChrome(entry);
  }

  // ---------------------------------------------------------------- chrome

  private chromeState(entry: OpenApp, chrome: AppChrome): AppChromeState {
    return {
      appName: entry.name,
      classes: permissionClasses(entry.session),
      labels: chromeLabels(),
      revokeConfirm: chrome.revokeConfirm,
      confirm: chrome.confirms[0]
        ? {
            requestId: chrome.confirms[0].requestId,
            path: chrome.confirms[0].path,
            detail:
              chrome.confirms[0].access === 'write'
                ? m.intentApps_chrome_confirm_write()
                : m.intentApps_chrome_confirm_read(),
            flags: chrome.confirms[0].flags.map(grantFlagLabel),
          }
        : null,
      prompt: chrome.prompts[0] ?? null,
      secret:
        !chrome.revokeConfirm && chrome.confirms.length === 0 && chrome.prompts.length === 0
          ? (chrome.secrets[0] ?? null)
          : null,
      busy: chrome.busy,
      error: chrome.error,
      notice: chrome.notice,
    };
  }

  /** Push the chrome state and lay the app view out (hidden while a sheet shows). */
  private updateChrome(entry: OpenApp): void {
    const chrome = entry.chrome;
    if (!chrome || entry.window.isDestroyed()) return;
    const state = this.chromeState(entry, chrome);
    if (!chrome.contents.isDestroyed()) chrome.contents.send(CHANNELS.CHROME_STATE, state);
    this.layoutChrome(entry);
    if (chromeShowsSheet(state) && !chrome.contents.isDestroyed()) chrome.contents.focus();
  }

  private layoutChrome(entry: OpenApp): void {
    const chrome = entry.chrome;
    if (!chrome || entry.window.isDestroyed()) return;
    const [width, height] = entry.window.getContentSize();
    chrome.view.setBounds({
      x: 0,
      y: APP_CHROME_STRIP_HEIGHT,
      width,
      height: Math.max(0, height - APP_CHROME_STRIP_HEIGHT),
    });
    const sheet =
      chrome.revokeConfirm ||
      chrome.confirms.length > 0 ||
      chrome.prompts.length > 0 ||
      chrome.secrets.length > 0;
    chrome.view.setVisible(!sheet);
  }

  /** One `intent-app-chrome:invoke` message. Never throws. */
  async handleChromeInvoke(event: IpcMainInvokeEvent, message: unknown): Promise<{ ok: boolean }> {
    const entry = this.chromeEntry(event.sender.id);
    const chrome = entry?.chrome;
    if (!entry || !chrome || entry.ending) return { ok: false };
    const { action, payload } = (message ?? {}) as { action?: unknown; payload?: unknown };
    const body = (payload ?? {}) as Record<string, unknown>;
    try {
      if (action === 'request-revoke-and-close') {
        if (chrome.busy) return { ok: false };
        chrome.revokeConfirm = true;
        this.updateChrome(entry);
        return { ok: true };
      }
      if (action === 'cancel-revoke-and-close') {
        if (chrome.busy) return { ok: false };
        chrome.revokeConfirm = false;
        this.updateChrome(entry);
        return { ok: true };
      }
      if (action === 'revoke-and-close') {
        if (chrome.busy || !chrome.revokeConfirm) return { ok: false };
        await this.revokeAndClose(entry, chrome);
        return { ok: true };
      }
      if (action === 'respond-permission') {
        return { ok: await this.respondPermission(entry, chrome, body) };
      }
      if (action === 'provide-secret') {
        return { ok: await this.provideSecret(entry, chrome, body) };
      }
      if (action === 'confirm-grant') {
        const pending = chrome.confirms.find((item) => item.requestId === body.requestId);
        if (!pending) return { ok: false };
        chrome.confirms = chrome.confirms.filter((item) => item !== pending);
        pending.resolve(body.accept === true);
        this.updateChrome(entry);
        return { ok: true };
      }
      if (action === 'dismiss-secret') {
        const dismissed = chrome.secrets.find((secret) => secret.requestId === body.requestId);
        if (!dismissed) return { ok: false };
        // End the pending request, so it no longer counts toward the app's cap.
        void this.admin
          .request('app.secrets.dismiss', { appId: entry.appId, requestId: dismissed.requestId })
          .catch(() => undefined);
        chrome.secrets = chrome.secrets.filter((secret) => secret !== dismissed);
        chrome.error = null;
        this.updateChrome(entry);
        return { ok: true };
      }
    } catch (error) {
      logger.warn('App window chrome action failed', {
        appId: entry.appId,
        action: String(action),
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { ok: false };
  }

  /**
   * Revoke & Close: `app.revoke`, then close the window. The window closes even
   * when the revoke fails, so one click always stops the app; the App Library
   * then shows the failure, so the user can revoke again.
   */
  private async revokeAndClose(entry: OpenApp, chrome: AppChrome): Promise<void> {
    chrome.busy = true;
    this.updateChrome(entry);
    try {
      await this.admin.request('app.revoke', { appId: entry.appId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Revoke & Close: app.revoke failed; closing the window anyway', {
        appId: entry.appId,
        error: message,
      });
      this.onRevokeFailed(entry.appId, message);
    }
    this.endWindow(entry, 'revoked', false);
  }

  private async respondPermission(
    entry: OpenApp,
    chrome: AppChrome,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    const prompt = chrome.prompts.find((candidate) => candidate.requestId === body.requestId);
    if (!prompt) return false;
    const optionId = body.optionId;
    if (optionId !== null && !prompt.options.some((option) => option.id === optionId)) {
      return false;
    }
    chrome.busy = true;
    this.updateChrome(entry);
    try {
      await this.admin.request('app.respondPermission', {
        requestId: prompt.requestId,
        outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId },
      });
    } finally {
      // A late answer (`resolved: false`) or a failure: the prompt is over for this window.
      chrome.busy = false;
      chrome.prompts = chrome.prompts.filter((candidate) => candidate !== prompt);
      this.updateChrome(entry);
    }
    return true;
  }

  private showNotice(entry: OpenApp, chrome: AppChrome, notice: string): void {
    if (chrome.noticeTimer) clearTimeout(chrome.noticeTimer);
    chrome.notice = notice;
    chrome.noticeTimer = setTimeout(() => {
      chrome.notice = null;
      chrome.noticeTimer = null;
      this.updateChrome(entry);
    }, CHROME_NOTICE_MS);
  }

  private async provideSecret(
    entry: OpenApp,
    chrome: AppChrome,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    const request = chrome.secrets.find((candidate) => candidate.requestId === body.requestId);
    const value = body.value;
    if (!request || typeof value !== 'string') return false;
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes < 1 || bytes > MAX_SECRET_VALUE_BYTES || value.includes('\0')) {
      chrome.error = m.intentApps_chrome_secret_invalid_error();
      this.updateChrome(entry);
      return false;
    }
    chrome.busy = true;
    chrome.error = null;
    this.updateChrome(entry);
    try {
      const result = await this.admin.request<{ persisted?: unknown }>('app.secrets.provide', {
        appId: entry.appId,
        name: request.name,
        value,
        requestId: request.requestId,
      });
      chrome.secrets = chrome.secrets.filter((candidate) => candidate !== request);
      // Where the value is kept: the OS credential store, or memory until the daemon restarts.
      this.showNotice(
        entry,
        chrome,
        result?.persisted === true
          ? m.intentApps_secret_saved_status({ name: request.name })
          : m.intentApps_secret_memory_status({ name: request.name }),
      );
      return true;
    } catch (error) {
      chrome.error = m.intentApps_chrome_secret_failed_error({
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      chrome.busy = false;
      this.updateChrome(entry);
    }
  }

  /** Open `appId`, or focus its window. Rejects with the daemon error when it cannot open. */
  async openApp(appId: string): Promise<void> {
    const existing = this.open.get(appId);
    if (existing && !existing.window.isDestroyed()) {
      this.focus(existing.window);
      return;
    }
    const pending = this.opening.get(appId);
    if (pending) return pending;
    const run = this.openNew(appId).finally(() => this.opening.delete(appId));
    this.opening.set(appId, run);
    return run;
  }

  /** Close `appId`'s window as a user close would (the launcher's Stop); no-op when it is not open. */
  closeApp(appId: string): void {
    const entry = this.open.get(appId);
    if (entry && !entry.window.isDestroyed()) this.endWindow(entry, 'closed', false);
  }

  /** Close every app window and cancel every open in progress (Labs switch off, quit). */
  closeAll(reason: SessionEndReason = 'closed'): void {
    this.generation += 1;
    for (const entry of [...this.open.values()]) this.endWindow(entry, reason, false);
  }

  /** An `app:removed` event: clear the app's browser storage. */
  async clearAppStorage(appId: string): Promise<void> {
    try {
      await electronSession
        .fromPartition(intentAppPartition(appId, this.machine.key))
        .clearStorageData();
    } catch (error) {
      logger.warn('Could not clear the storage of a removed app', { appId, error: String(error) });
    }
  }

  /** A file of the installed bundle (icons for the library and Intent OS). */
  readBundle(appId: string, filePath: string, bundleHash?: string): Promise<BundleFile> {
    return this.admin.request<BundleFile>('app.readBundle', {
      appId,
      path: filePath,
      ...(bundleHash ? { bundleHash } : {}),
    });
  }

  private focus(window: BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  private async openSession(
    appId: string,
  ): Promise<{ session: IntentAppSession; connection: AppConnection }> {
    const hostBlockedPaths = (await this.admin.hostBlockedPaths?.().catch(() => null)) ?? null;
    const opened = await this.admin.request<IntentAppSession>('app.session.open', {
      appId,
      ...(hostBlockedPaths && hostBlockedPaths.length > 0 ? { hostBlockedPaths } : {}),
    });
    const token = opened.token;
    if (typeof token !== 'string' || !token) throw new Error('app.session.open returned no token');
    try {
      const { connection, session } = await AppConnection.attach(
        () => this.admin.createSocket(),
        token,
      );
      return { session, connection };
    } catch (error) {
      await this.admin
        .request('app.session.close', { sessionId: opened.sessionId })
        .catch(() => undefined);
      throw error;
    }
  }

  private async openNew(appId: string): Promise<void> {
    const generation = this.generation;
    const cancelled = () => generation !== this.generation;
    const cancelledError = () => new Error('The app open was cancelled');
    await this.admin.ready();
    if (cancelled()) throw cancelledError();
    const { app } = await this.admin.request<{ app: IntentApp }>('app.get', { appId });
    if (cancelled()) throw cancelledError();
    const { session, connection } = await this.openSession(appId);
    const release = async () => {
      connection.close();
      await this.admin
        .request('app.session.close', { sessionId: session.sessionId })
        .catch(() => {});
    };
    if (cancelled()) {
      await release();
      throw cancelledError();
    }
    if (this.open.has(appId)) {
      // Another open won the race; keep its window.
      connection.close();
      await this.admin
        .request('app.session.close', { sessionId: session.sessionId })
        .catch(() => {});
      const winner = this.open.get(appId);
      if (winner) this.focus(winner.window);
      return;
    }
    const icon = await this.loadIcon(app, session.bundleHash);
    if (cancelled()) {
      await release();
      throw cancelledError();
    }
    const privileged = await linkRulesArePrivileged(session.level, this.admin.privileged);
    if (cancelled()) {
      await release();
      throw cancelledError();
    }
    const { window, contents, chrome } = this.createWindow(app, session, icon);
    const entry: OpenApp = {
      appId,
      name: app.name,
      version: app.version,
      window,
      contents,
      contentsId: contents.id,
      chrome,
      requestedScopes: app.permissions.scopes ?? null,
      openExternalLimit: openExternalLimit(),
      privileged,
      tray: null,
      session,
      connection: null,
      ending: false,
      recovering: false,
      shortcuts: new Set(),
      notifications: new Map(),
    };
    this.open.set(appId, entry);
    this.byContents.set(entry.contentsId, entry);
    this.attachConnection(entry, connection);
    // A user close (or `intent.window.close()`) is reason `closed`: the app hears
    // session-ended first, then endWindow destroys the window after the grace period.
    window.on('close', (event) => {
      if (entry.ending || quitting) return;
      event.preventDefault();
      this.endWindow(entry, 'closed', false);
    });
    window.on('closed', () => this.onWindowClosed(entry));
    if (chrome) {
      window.on('resize', () => this.layoutChrome(entry));
      chrome.contents.on('did-finish-load', () => this.updateChrome(entry));
      this.layoutChrome(entry);
      void window.loadURL(appChromePageUrl()).catch((error: Error) => {
        logger.warn('App window chrome did not load', { appId, error: error.message });
      });
      void this.readPendingPermissions(entry);
    }
    this.onOpenChanged();
    logger.info('Opened app window', { appId, level: session.level, features: session.features });
    await contents.loadURL(intentAppEntryUrl(appId, session.entry)).catch((error: Error) => {
      logger.warn('App entry did not load', { appId, error: error.message });
    });
  }

  /** Prompts that opened before the window (`app.pendingPermissions`). */
  private async readPendingPermissions(entry: OpenApp): Promise<void> {
    try {
      const { requests } = await this.admin.request<{ requests: IntentAppPermissionRequest[] }>(
        'app.pendingPermissions',
        { appId: entry.appId },
      );
      for (const request of requests ?? []) this.onPermissionRequest(request);
    } catch (error) {
      logger.debug('Could not read the open app prompts', {
        appId: entry.appId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadIcon(
    app: IntentApp,
    bundleHash: string,
  ): Promise<Electron.NativeImage | undefined> {
    if (!app.icon || process.platform === 'darwin') return undefined;
    try {
      const file = await this.readBundle(app.id, app.icon, bundleHash);
      const image = nativeImage.createFromBuffer(Buffer.from(file.contentBase64, 'base64'));
      return image.isEmpty() ? undefined : image;
    } catch {
      return undefined;
    }
  }

  private createWindow(
    app: IntentApp,
    session: IntentAppSession,
    icon: Electron.NativeImage | undefined,
  ): { window: BrowserWindow; contents: WebContents; chrome: AppChrome | null } {
    const partition = intentAppPartition(app.id, this.machine.key);
    this.secureSession(app.id, partition);
    const spec = session.window;
    const alwaysOnTop = spec.alwaysOnTop && grantHasFeature(session, 'alwaysOnTop');
    const title = intentAppWindowTitle(app.name, this.machine.label());
    // Level 3: the window's own contents is the host chrome; the app gets a child view.
    const privileged = session.level === 3;
    const stripHeight = privileged ? APP_CHROME_STRIP_HEIGHT : 0;
    const appPreferences: Electron.WebPreferences = {
      partition,
      preload: this.preloadPath,
      // The grant, so the preload can refuse `intent.on(...)` synchronously.
      additionalArguments: grantArguments(session),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      safeDialogs: true,
      navigateOnDragDrop: false,
    };
    if (privileged) this.secureChromeSession();
    const window = new BrowserWindow({
      title,
      width: spec.width,
      height: spec.height + stripHeight,
      ...(spec.minWidth ? { minWidth: spec.minWidth } : {}),
      ...(spec.minHeight ? { minHeight: spec.minHeight + stripHeight } : {}),
      useContentSize: privileged,
      resizable: spec.resizable,
      alwaysOnTop,
      show: true,
      autoHideMenuBar: true,
      ...(icon ? { icon } : {}),
      webPreferences: privileged
        ? {
            partition: CHROME_PARTITION,
            preload: chromePreloadPathFor(this.preloadPath),
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
            spellcheck: false,
            navigateOnDragDrop: false,
          }
        : appPreferences,
    });
    let contents = window.webContents;
    let chrome: AppChrome | null = null;
    if (privileged) {
      const view = new WebContentsView({ webPreferences: appPreferences });
      window.contentView.addChildView(view);
      contents = view.webContents;
      chrome = {
        contents: window.webContents,
        view,
        revokeConfirm: false,
        prompts: [],
        secrets: [],
        confirms: [],
        busy: false,
        error: null,
        notice: null,
        noticeTimer: null,
      };
      // The chrome page never navigates and opens nothing.
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      window.webContents.on('will-redirect', (event) => event.preventDefault());
      window.webContents.on('will-attach-webview', (event) => event.preventDefault());
      markIntentAppWindow(window, contents);
    } else {
      markIntentAppWindow(window);
    }
    if (process.platform !== 'darwin') window.setMenu(null);
    // The title is the window's identity (Intent OS finds the window by it).
    window.on('page-title-updated', (event) => event.preventDefault());
    // Links leave the app only through the openExternal grant (feature, schemes, rate).
    contents.setWindowOpenHandler(({ url }) => {
      this.openAppLink(app.id, url);
      return { action: 'deny' };
    });
    const onNavigate = (event: Electron.Event, url: string) => {
      if (this.isOwnUrl(app.id, url)) return;
      event.preventDefault();
      this.openAppLink(app.id, url);
    };
    contents.on('will-navigate', onNavigate);
    contents.on('will-redirect', onNavigate);
    contents.on('will-attach-webview', (event) => event.preventDefault());
    return { window, contents, chrome };
  }

  /** The chrome partition reaches no network and grants no permission. */
  private secureChromeSession(): void {
    if (this.securedPartitions.has(CHROME_PARTITION)) return;
    const ses: Session = electronSession.fromPartition(CHROME_PARTITION);
    ses.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    );
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    this.securedPartitions.add(CHROME_PARTITION);
  }

  /** Open a link of the app in the browser when its openExternal grant allows it; else drop it. */
  private openAppLink(appId: string, url: string): void {
    const entry = this.open.get(appId);
    if (!entry || entry.ending) return;
    const allowed = authorizeAppLink(
      entry.session,
      entry.session.grantedScopes,
      url,
      entry.openExternalLimit,
      entry.privileged,
    );
    if (!allowed) {
      logger.debug('Dropped an app link without an openExternal grant for it', { appId });
      return;
    }
    openExternal(allowed).catch(() => {});
  }

  private isOwnUrl(appId: string, url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === `${INTENT_APP_SCHEME}:` && parsed.hostname === appId;
    } catch {
      return false;
    }
  }

  /** Install the scheme handler and the partition rules once per partition. */
  private secureSession(appId: string, partition: string): void {
    if (this.securedPartitions.has(partition)) return;
    const ses: Session = electronSession.fromPartition(partition);
    const target = (): AppSchemeTarget | null => {
      const entry = this.open.get(appId);
      return entry
        ? { appId, bundleHash: entry.session.bundleHash, entry: entry.session.entry }
        : null;
    };
    ses.protocol.handle(
      INTENT_APP_SCHEME,
      createAppSchemeHandler(target, (params) =>
        this.admin.request<BundleFile>('app.readBundle', params),
      ),
    );
    // Defense in depth under the CSP: the partition reaches no network.
    ses.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    );
    const allowed = new Set(['clipboard-sanitized-write', 'fullscreen']);
    ses.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(allowed.has(permission)),
    );
    ses.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
    ses.setDevicePermissionHandler(() => false);
    this.securedPartitions.add(partition);
  }

  private attachConnection(entry: OpenApp, connection: AppConnection): void {
    entry.connection = connection;
    connection.onClose(() => {
      if (entry.connection !== connection) return;
      entry.connection = null;
      if (entry.ending || entry.window.isDestroyed()) return;
      void this.recover(entry);
    });
  }

  /** The session ended without the host asking: keep the window or end it. */
  private async recover(entry: OpenApp): Promise<void> {
    if (entry.recovering) return;
    entry.recovering = true;
    const previous = entry.session;
    const deadline = Date.now() + RECOVERY_BUDGET_MS;
    try {
      while (!entry.ending && !entry.window.isDestroyed()) {
        let app: IntentApp | null;
        try {
          await this.admin.ready();
          app = (await this.admin.request<{ app: IntentApp }>('app.get', { appId: entry.appId }))
            .app;
        } catch (error) {
          if (errorCode(error) === 'app-not-found') {
            app = null;
          } else {
            if (Date.now() > deadline) break;
            await delay(RECOVERY_RETRY_MS);
            continue;
          }
        }
        const decision = decideAfterSessionLoss(previous, app);
        if (decision.kind === 'end') {
          logger.info('App session ended', { appId: entry.appId, reason: decision.reason });
          this.endWindow(entry, decision.reason, decision.reopen);
          return;
        }
        try {
          const { session, connection } = await this.openSession(entry.appId);
          if (entry.ending || entry.window.isDestroyed()) {
            connection.close();
            await this.admin
              .request('app.session.close', { sessionId: session.sessionId })
              .catch(() => {});
            return;
          }
          if (!isSameGrant(previous, session)) {
            connection.close();
            await this.admin
              .request('app.session.close', { sessionId: session.sessionId })
              .catch(() => {});
            this.endWindow(entry, 'updated', true);
            return;
          }
          entry.session = session;
          // Prompts and secret requests end with the old session.
          if (entry.chrome) {
            entry.chrome.prompts = [];
            entry.chrome.secrets = [];
            for (const pending of entry.chrome.confirms.splice(0)) pending.resolve(false);
            this.updateChrome(entry);
          }
          this.attachConnection(entry, connection);
          logger.info('App session reopened after a lost connection', { appId: entry.appId });
          return;
        } catch (error) {
          if (Date.now() > deadline) break;
          logger.debug('App session reopen failed; retrying', {
            appId: entry.appId,
            error: error instanceof Error ? error.message : String(error),
          });
          await delay(RECOVERY_RETRY_MS);
        }
      }
      if (!entry.ending && !entry.window.isDestroyed()) {
        this.endWindow(entry, 'disconnected', false);
      }
    } finally {
      entry.recovering = false;
    }
  }

  /** Tell the app, close its window and session. `reopen`: open it again afterwards. */
  private endWindow(entry: OpenApp, reason: SessionEndReason, reopen: boolean): void {
    if (entry.ending) return;
    // From here the bridge refuses every call and the grant is gone, so the app
    // cannot keep shortcuts, always-on-top or a daemon session while it ends.
    entry.ending = true;
    this.releaseHostGrants(entry);
    entry.connection?.close();
    entry.connection = null;
    void this.admin
      .request('app.session.close', { sessionId: entry.session.sessionId })
      .catch(() => undefined);
    this.send(entry, 'session-ended', { reason });
    // destroy(), not close(): an app's beforeunload handler must not keep the window.
    const close = () => {
      if (!entry.window.isDestroyed()) entry.window.destroy();
    };
    setTimeout(close, SESSION_ENDED_CLOSE_DELAY_MS);
    if (reopen) {
      // A closeAll (Labs off) during the grace period cancels the reopen.
      const generation = this.generation;
      entry.window.once('closed', () => {
        if (generation !== this.generation) return;
        void this.openApp(entry.appId).catch((error: Error) =>
          logger.warn('Could not reopen an app with its new grant', {
            appId: entry.appId,
            error: error.message,
          }),
        );
      });
    }
  }

  private onWindowClosed(entry: OpenApp): void {
    entry.ending = true;
    this.byContents.delete(entry.contentsId);
    unmarkIntentAppWindow(entry.window.id, entry.contentsId, entry.chrome?.contents.id);
    if (entry.chrome?.noticeTimer) clearTimeout(entry.chrome.noticeTimer);
    // A child view's contents does not close with the window.
    if (entry.chrome && !entry.contents.isDestroyed()) entry.contents.close();
    if (this.open.get(entry.appId) === entry) this.open.delete(entry.appId);
    this.releaseHostGrants(entry);
    entry.connection?.close();
    entry.connection = null;
    void this.admin
      .request('app.session.close', { sessionId: entry.session.sessionId })
      .catch(() => undefined);
    this.onOpenChanged();
    logger.info('Closed app window', { appId: entry.appId });
  }

  /** Shortcuts, always-on-top and notifications that the host holds for the app. */
  private releaseHostGrants(entry: OpenApp): void {
    for (const accelerator of entry.shortcuts) globalShortcut.unregister(accelerator);
    entry.shortcuts.clear();
    for (const notification of entry.notifications.values()) notification.close();
    entry.notifications.clear();
    entry.tray?.destroy();
    entry.tray = null;
    // An open confirmation of a picked folder ends as a cancel: nothing is granted.
    if (entry.chrome) {
      for (const pending of entry.chrome.confirms.splice(0)) pending.resolve(false);
    }
    if (!entry.window.isDestroyed() && entry.window.isAlwaysOnTop()) {
      entry.window.setAlwaysOnTop(false);
    }
  }

  private send(entry: OpenApp, type: string, data: unknown): void {
    const contents = entry.window.isDestroyed() ? null : entry.contents;
    if (contents && !contents.isDestroyed()) contents.send(CHANNELS.EVENT, { type, data });
  }

  /** The sender must be an app window's own contents and its `intent-app://<appId>/` main frame. */
  private entryForSender(event: IpcMainInvokeEvent): OpenApp | null {
    const entry = this.byContents.get(event.sender.id);
    if (!entry || entry.window.isDestroyed()) return null;
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return null;
    return this.isOwnUrl(entry.appId, frame.url) ? entry : null;
  }

  async handleInvoke(event: IpcMainInvokeEvent, message: unknown): Promise<BridgeResponse> {
    const entry = this.entryForSender(event);
    if (!entry) {
      return { ok: false, error: { code: 'forbidden', message: 'Not an app window' } };
    }
    if (entry.ending) {
      return { ok: false, error: { code: 'disconnected', message: 'The app session ended' } };
    }
    const { call, args } = (message ?? {}) as { call?: unknown; args?: unknown };
    return handleBridgeCall(this.bridgeContext(entry), call, args);
  }

  private bridgeContext(entry: OpenApp): BridgeContext {
    const session = entry.session;
    const info: AppInfo = {
      appId: entry.appId,
      name: entry.name,
      version: entry.version,
      bundleHash: session.bundleHash,
      level: session.level,
      features: [...session.features],
      grantedScopes: session.grantedScopes ?? null,
      executionPolicy: session.executionPolicy ?? null,
      platform: platformName(),
      bridgeVersion: BRIDGE_VERSION,
    };
    return {
      session,
      info,
      request: (method, params, timeoutMs) => {
        const connection = entry.connection;
        if (!connection) return Promise.reject(new AppDisconnectedError());
        return connection.request(method, params, timeoutMs);
      },
      showNotification: (notification) => this.showNotification(entry, notification),
      setAlwaysOnTop: (on) => {
        if (!entry.window.isDestroyed()) entry.window.setAlwaysOnTop(on);
      },
      close: () => this.endWindow(entry, 'closed', false),
      registerShortcut: (accelerator) => {
        if (entry.ending) return false;
        // Never take an accelerator that Intent or another app window holds.
        if (globalShortcut.isRegistered(accelerator)) return false;
        const registered = globalShortcut.register(accelerator, () =>
          this.send(entry, 'shortcut', { accelerator }),
        );
        if (registered) entry.shortcuts.add(accelerator);
        return registered;
      },
      unregisterShortcut: (accelerator) => {
        if (!entry.shortcuts.delete(accelerator)) return false;
        globalShortcut.unregister(accelerator);
        return true;
      },
      unregisterAllShortcuts: () => {
        for (const accelerator of entry.shortcuts) globalShortcut.unregister(accelerator);
        entry.shortcuts.clear();
      },
      shortcutCount: () => entry.shortcuts.size,
      ownsShortcut: (accelerator) => entry.shortcuts.has(accelerator),
      privileged: {
        requestedScopes: entry.requestedScopes,
        // The native pickers choose paths of this computer: only its daemon can grant them.
        canPick: this.machine.key === null,
        pickDirectory: async ({ title: pickerTitle, access }) => {
          const result = await showOpenDialog(this.liveWindow(entry), {
            properties:
              access === 'write' ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
            ...(pickerTitle ? { title: pickerTitle } : {}),
          });
          return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        pickFiles: async ({ title: pickerTitle, multiple }) => {
          const result = await showOpenDialog(this.liveWindow(entry), {
            properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
            ...(pickerTitle ? { title: pickerTitle } : {}),
          });
          return result.canceled ? null : result.filePaths;
        },
        grantPath: async (picked, access, riskAcknowledged) => {
          // A picker answer after the window ended grants nothing.
          if (entry.ending) throw new AppDisconnectedError('The app session ended');
          let granted: { path?: unknown };
          try {
            granted = await this.admin.request<{ path?: unknown }>('app.session.grantPath', {
              sessionId: entry.session.sessionId,
              path: picked,
              access,
              ...(riskAcknowledged ? { riskAcknowledged: true } : {}),
            });
          } catch (error) {
            // The administrator connection rejects with its own error class: give the
            // bridge an AppRpcError, so the app sees the daemon's data.code.
            throw toAppRpcError(error);
          }
          return typeof granted?.path === 'string' ? granted.path : picked;
        },
        confirmRiskyGrant: ({ path: picked, access, flags }) => {
          const chrome = entry.chrome;
          if (!chrome || entry.ending) return Promise.resolve(false);
          return new Promise<boolean>((resolve) => {
            chrome.confirms.push({
              requestId: `grant-${nextConfirmId++}`,
              path: picked,
              access,
              flags,
              resolve,
            });
            this.updateChrome(entry);
          });
        },
        clipboardWriteText: (text) => clipboard.writeText(text),
        clipboardReadText: () => clipboard.readText(),
        isFocused: () =>
          !entry.window.isDestroyed() &&
          entry.window.isFocused() &&
          !entry.contents.isDestroyed() &&
          entry.contents.isFocused(),
        takeOpenExternal: () => entry.openExternalLimit.take(),
        openExternal: (url) => openExternal(url),
        setTray: (spec) => this.setTray(entry, spec),
        showSecretRequest: (request) => this.addSecretRequest(entry, request),
      },
    };
  }

  private liveWindow(entry: OpenApp): BrowserWindow | null {
    return entry.window.isDestroyed() ? null : entry.window;
  }

  /** `intent.tray.set`: one tray item per app; it goes away when the window closes. */
  private async setTray(entry: OpenApp, spec: TraySpec | null): Promise<void> {
    if (spec === null) {
      entry.tray?.destroy();
      entry.tray = null;
      return;
    }
    let image = nativeImage.createEmpty();
    if (spec.icon) {
      try {
        const file = await this.readBundle(entry.appId, spec.icon, entry.session.bundleHash);
        image = nativeImage.createFromBuffer(Buffer.from(file.contentBase64, 'base64'));
      } catch {
        throw new BridgeCallError('invalid-params', 'Invalid tray spec: icon is not in the bundle');
      }
      if (image.isEmpty()) {
        throw new BridgeCallError('invalid-params', 'Invalid tray spec: icon is not a PNG image');
      }
      if (process.platform === 'darwin') image = image.resize({ height: 18 });
    }
    if (entry.ending) return;
    if (!entry.tray || entry.tray.isDestroyed()) {
      entry.tray = new Tray(image);
      entry.tray.on('click', () => this.send(entry, 'tray-action', { itemId: null }));
    } else {
      entry.tray.setImage(image);
    }
    const tray = entry.tray;
    if (process.platform === 'darwin') tray.setTitle(spec.title ?? '');
    tray.setToolTip(spec.tooltip ?? spec.title ?? entry.name);
    tray.setContextMenu(
      spec.menu.length > 0
        ? Menu.buildFromTemplate(
            spec.menu.map((item) =>
              item.type === 'separator'
                ? { type: 'separator' as const }
                : {
                    id: item.id,
                    label: item.label,
                    type: item.type,
                    enabled: item.enabled,
                    ...(item.type === 'checkbox' ? { checked: item.checked } : {}),
                    click: () => this.send(entry, 'tray-action', { itemId: item.id }),
                  },
            ),
          )
        : null,
    );
  }

  private showNotification(
    entry: OpenApp,
    notification: { title: string; body?: string; tag?: string },
  ): void {
    if (!Notification.isSupported()) return;
    const shown = new Notification({
      title: notification.title,
      ...(notification.body ? { body: notification.body } : {}),
      silent: false,
    });
    if (notification.tag) {
      entry.notifications.get(notification.tag)?.close();
      entry.notifications.set(notification.tag, shown);
      shown.on('close', () => {
        if (entry.notifications.get(notification.tag!) === shown) {
          entry.notifications.delete(notification.tag!);
        }
      });
    }
    shown.on('click', () => {
      if (!entry.window.isDestroyed()) this.focus(entry.window);
    });
    shown.show();
  }
}
