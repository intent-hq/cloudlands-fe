/**
 * The app bridge (`window.intent`, `docs/protocol/methods/apps.md` → "The app
 * bridge"): one IPC call from an app window becomes either a request on the
 * app's own attached connection or a host-local action. The host maps only the
 * names below; any other name is `not-supported`.
 *
 * Daemon calls are checked by the daemon (level allowlist, features and M3
 * scopes); the host does not pre-filter them. Host-local calls (clipboard, open
 * external, tray, file pickers, window, shortcuts) are checked here against the
 * session's level, features and granted scopes (`app-host-checks.ts`).
 *
 * No Electron imports: the window, notification, shortcut and OS effects are
 * injected, so tests drive the whole table.
 */
import type {
  IntentAppExecutionPolicy,
  IntentAppPlatform,
  IntentAppScopes,
  IntentAppSession,
} from '../../../shared/intent-apps/intent-apps-types';
import {
  BridgeCallError,
  checkClipboardText,
  checkOpenExternal,
  checkPickAccess,
  MAX_PICKED_FILES,
  parseTraySpec,
  pickAccess,
  pickTitle,
  rateLimited,
  requireFeature,
  type TraySpec,
} from './app-host-checks';

export const BRIDGE_VERSION = 1;

/** `{ code, message, data? }`: what the app's promise rejects with (`IntentError`). */
interface BridgeError {
  code: string;
  message: string;
  data?: unknown;
}

export type BridgeResponse = { ok: true; result: unknown } | { ok: false; error: BridgeError };

/** A JSON-RPC error answer on the app connection. */
export class AppRpcError extends Error {
  constructor(
    readonly rpcCode: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AppRpcError';
  }
}

/**
 * An error of the administrator connection (its own JSON-RPC error class, with
 * `rpcCode` and `data`) as an AppRpcError; any other error is returned unchanged.
 */
export function toAppRpcError(error: unknown): unknown {
  if (error instanceof AppRpcError) return error;
  const shape = error as { rpcCode?: unknown; message?: unknown; data?: unknown } | null;
  if (typeof shape?.rpcCode !== 'number') return error;
  return new AppRpcError(
    shape.rpcCode,
    typeof shape.message === 'string' ? shape.message : 'Request failed',
    shape.data,
  );
}

/** The app connection closed, or the session ended, before the answer. */
export class AppDisconnectedError extends Error {
  constructor(message = 'The app session is not connected') {
    super(message);
    this.name = 'AppDisconnectedError';
  }
}

export interface AppInfo {
  appId: string;
  name: string;
  version: string;
  bundleHash: string;
  level: 1 | 2 | 3;
  features: string[];
  /** M3: as `AppSession.grantedScopes` (session path grants not included). */
  grantedScopes: IntentAppScopes | null;
  executionPolicy: IntentAppExecutionPolicy | null;
  platform: IntentAppPlatform;
  bridgeVersion: 1;
}

/** The host-local effects of the M3 calls (`intentAppsPrivileged: 1`). */
/** @internal Exported for tests. */
export interface PrivilegedEffects {
  /** The manifest's requested scopes (a `$USER_PICK` entry is only here, never granted). */
  readonly requestedScopes: IntentAppScopes | null;
  /** False on another machine's host: a local path means nothing to that daemon. */
  readonly canPick: boolean;
  /** The native folder picker; null on cancel. */
  pickDirectory(opts: { title?: string; access: 'read' | 'write' }): Promise<string | null>;
  /** The native file picker; null on cancel. */
  pickFiles(opts: { title?: string; multiple: boolean }): Promise<string[] | null>;
  /** `app.session.grantPath` on the administrator connection; resolves the resolved path. */
  grantPath(path: string, access: 'read' | 'write', riskAcknowledged?: boolean): Promise<string>;
  /**
   * A picked path that needs `riskAcknowledged` (fs-sensitive, fs-write-broad): the
   * host-owned critical confirmation naming the path. Resolves true when the user
   * gives the access, false on cancel or when the window ends.
   */
  confirmRiskyGrant(request: {
    path: string;
    access: 'read' | 'write';
    flags: string[];
  }): Promise<boolean>;
  clipboardWriteText(text: string): Promise<void>;
  clipboardReadText(): Promise<string>;
  /** Whether the app window has focus now. */
  isFocused(): boolean;
  /** Null when allowed, else ms until the next `openExternal` is allowed (10 per 60 s). */
  takeOpenExternal(): number | null;
  openExternal(url: string): Promise<void>;
  /** Show (spec) or remove (null) the app's tray item. */
  setTray(spec: TraySpec | null): Promise<void>;
  /** A pending secret request the host shows a masked input for (host-owned UI). */
  showSecretRequest(request: { requestId: string; name: string; reason: string | null }): void;
}

export interface BridgeContext {
  readonly session: IntentAppSession;
  readonly info: AppInfo;
  /** A request on the app's attached connection. */
  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  showNotification(notification: { title: string; body?: string; tag?: string }): void;
  setAlwaysOnTop(on: boolean): void;
  close(): void;
  /** False when the OS or another app holds the accelerator. Throws on an invalid one. */
  registerShortcut(accelerator: string): boolean;
  unregisterShortcut(accelerator: string): boolean;
  unregisterAllShortcuts(): void;
  /** Accelerators this app holds now. */
  shortcutCount(): number;
  /** Whether this app already holds `accelerator`. */
  ownsShortcut(accelerator: string): boolean;
  privileged: PrivilegedEffects;
}

/** At most this many global shortcuts per app (contract). */
/** @internal Exported for tests. */
export const MAX_SHORTCUTS_PER_APP = 10;

const DEFAULT_COMPLETE_TIMEOUT_MS = 120_000;
/** The daemon's default `app.complete` timeout when web tools may run. */
const WEB_COMPLETE_TIMEOUT_MS = 240_000;
/** Transport slack over the daemon's own `timeoutMs`, so its typed `timeout` error wins. */
const COMPLETE_TIMEOUT_SLACK_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Copy only `keys` that are present (not `undefined`) from `source`. */
function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(source)) return out;
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** Transport slack over a daemon `timeoutMs`, so the daemon's typed answer wins. */
const DAEMON_TIMEOUT_SLACK_MS = 15_000;
/** An exec prompt waits at most 5 minutes for the user before the call runs. */
const EXEC_PROMPT_WAIT_MS = 5 * 60_000;
/** Transport timeout of the fs calls (a read or write moves up to 16 MiB). */
const FS_TIMEOUT_MS = 120_000;

function clampTimeout(value: unknown, fallback: number, min: number, max: number): number {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(Math.max(ms, min), max);
}

const WORKSPACES_LIST_KEYS = ['includeArchived', 'includeRetired', 'cursor', 'limit'] as const;
const NETWORK_FETCH_KEYS = [
  'url',
  'method',
  'headers',
  'bodyText',
  'bodyBase64',
  'secretHeaders',
  'timeoutMs',
  'maxResponseBytes',
] as const;
const EXEC_RUN_KEYS = [
  'command',
  'args',
  'shell',
  'cwd',
  'env',
  'secretEnv',
  'stdin',
  'timeoutMs',
  'maxOutputBytes',
] as const;

/**
 * `app.session.grantPath` for a picked path (Session path grants): first without
 * `riskAcknowledged`; on `risk-not-acknowledged` the user confirms in host-owned
 * UI and the host asks again with it. Null when the user declines.
 */
async function grantPicked(
  ctx: BridgeContext,
  path: string,
  access: 'read' | 'write',
): Promise<string | null> {
  try {
    return await ctx.privileged.grantPath(path, access);
  } catch (error) {
    // Read the structured data of any JSON-RPC error: the administrator connection
    // rejects with its own error class, not AppRpcError.
    const raw = (error as { data?: unknown } | null)?.data;
    const data = isRecord(raw) ? raw : null;
    if (data?.code !== 'risk-not-acknowledged') throw error;
    const flags = Array.isArray(data.flags)
      ? data.flags.filter((flag): flag is string => typeof flag === 'string')
      : [];
    if (!(await ctx.privileged.confirmRiskyGrant({ path, access, flags }))) return null;
    return ctx.privileged.grantPath(path, access, true);
  }
}

function requirePicker(ctx: BridgeContext): void {
  if (!ctx.privileged.canPick) {
    throw new BridgeCallError(
      'not-supported',
      'The file pickers are available only for apps of this computer',
    );
  }
}

/** One `app.fs.*` call: `path` first, then the options object picked to `keys`. */
function fsCall(method: string, keys: readonly string[]): Handler {
  return async (ctx, [path, opts]) =>
    ctx.request(method, { path, ...pick(opts, keys) }, FS_TIMEOUT_MS);
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new BridgeCallError('invalid-params', `${name} must be a non-empty string`);
  }
  return value;
}

/** Map any failure to the error the app sees (contract table "Errors seen by the app"). */
/** @internal Exported for tests. */
export function toBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeCallError) {
    return error.data === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, data: error.data };
  }
  if (error instanceof AppDisconnectedError) {
    return { code: 'disconnected', message: error.message };
  }
  if (error instanceof AppRpcError) {
    const data = isRecord(error.data) ? error.data : undefined;
    const rest = data ? Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'code')) : {};
    const withData = (code: string): BridgeError =>
      Object.keys(rest).length > 0
        ? { code, message: error.message, data: rest }
        : { code, message: error.message };
    if (error.rpcCode === -32003) return withData('forbidden');
    if (error.rpcCode === -32601) return { code: 'not-supported', message: error.message };
    const dataCode = typeof data?.code === 'string' && data.code ? data.code : null;
    if (dataCode && (error.rpcCode === -32602 || error.rpcCode === -32603)) {
      return withData(dataCode);
    }
    return { code: 'internal', message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'internal', message };
}

type Handler = (ctx: BridgeContext, args: readonly unknown[]) => Promise<unknown>;

const HANDLERS: Readonly<Record<string, Handler>> = {
  'app.info': async (ctx) => ({
    ...ctx.info,
    features: [...ctx.info.features],
    grantedScopes: ctx.info.grantedScopes ? structuredClone(ctx.info.grantedScopes) : null,
  }),

  'storage.get': async (ctx, [key]) => {
    const result = (await ctx.request('app.storage.get', { key })) as {
      found?: unknown;
      value?: unknown;
    };
    return result?.found === true ? result.value : undefined;
  },
  'storage.set': async (ctx, [key, value]) => {
    await ctx.request('app.storage.set', { key, value: value === undefined ? null : value });
    return undefined;
  },
  'storage.delete': async (ctx, [key]) => {
    const result = (await ctx.request('app.storage.delete', { key })) as { deleted?: unknown };
    return result?.deleted === true;
  },
  'storage.list': async (ctx, [opts]) =>
    ctx.request('app.storage.list', pick(opts, ['prefix', 'cursor', 'limit'])),

  'notifications.show': async (ctx, [notification]) => {
    const params = pick(notification, ['title', 'body', 'tag']);
    const result = (await ctx.request('app.notify', params)) as { notificationId?: unknown };
    // The daemon validated it; the calling host shows the OS notification.
    ctx.showNotification({
      title: String(params.title ?? ''),
      ...(typeof params.body === 'string' ? { body: params.body } : {}),
      ...(typeof params.tag === 'string' ? { tag: params.tag } : {}),
    });
    return { notificationId: result?.notificationId };
  },

  'models.list': async (ctx) => ctx.request('app.models.list', {}),
  'models.complete': async (ctx, [req]) => {
    const params = pick(req, [
      'prompt',
      'system',
      'provider',
      'model',
      'reasoningEffort',
      'timeoutMs',
      'tools',
    ]);
    // With web tools the daemon may default to a longer timeout; the
    // transport bound must not cut it short.
    const mayUseWeb = Array.isArray(params.tools) && params.tools.includes('web');
    const defaultTimeout = mayUseWeb ? WEB_COMPLETE_TIMEOUT_MS : DEFAULT_COMPLETE_TIMEOUT_MS;
    const daemonTimeout =
      typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
        ? params.timeoutMs
        : defaultTimeout;
    const result = (await ctx.request(
      'app.complete',
      params,
      Math.min(Math.max(daemonTimeout, 1_000), 300_000) + COMPLETE_TIMEOUT_SLACK_MS,
    )) as {
      available?: unknown;
      reason?: unknown;
      text?: unknown;
      provider?: unknown;
      model?: unknown;
      tools?: unknown;
      toolUses?: unknown;
    };
    if (result?.available === false) {
      throw new BridgeCallError(
        'unavailable',
        typeof result.reason === 'string' ? result.reason : 'Model calls are unavailable',
      );
    }
    // `tools` and `toolUses` come back only when the app sent `tools`.
    return {
      text: result?.text,
      provider: result?.provider,
      model: result?.model,
      ...(result?.tools !== undefined ? { tools: result.tools } : {}),
      ...(result?.toolUses !== undefined ? { toolUses: result.toolUses } : {}),
    };
  },

  'workspaces.list': async (ctx, [opts]) =>
    ctx.request('app.workspaces.list', pick(opts, WORKSPACES_LIST_KEYS)),
  'workspaces.get': async (ctx, [workspaceId]) => {
    const result = (await ctx.request('app.workspaces.get', { workspaceId })) as {
      workspace?: unknown;
    };
    return result?.workspace;
  },

  'window.setAlwaysOnTop': async (ctx, [on]) => {
    requireFeature(ctx.session, 'alwaysOnTop');
    if (typeof on !== 'boolean')
      throw new BridgeCallError('invalid-params', 'on must be a boolean');
    ctx.setAlwaysOnTop(on);
    return undefined;
  },
  'window.close': async (ctx) => {
    ctx.close();
    return undefined;
  },

  'shortcuts.register': async (ctx, [accelerator]) => {
    requireFeature(ctx.session, 'globalShortcuts');
    const value = requireString(accelerator, 'accelerator');
    // Registering an accelerator the app already holds resolves (no-op).
    if (ctx.ownsShortcut(value)) return undefined;
    if (ctx.shortcutCount() >= MAX_SHORTCUTS_PER_APP) {
      throw new BridgeCallError(
        'invalid-params',
        `An app can hold at most ${MAX_SHORTCUTS_PER_APP} shortcuts`,
      );
    }
    let registered: boolean;
    try {
      registered = ctx.registerShortcut(value);
    } catch (error) {
      throw new BridgeCallError(
        'invalid-params',
        error instanceof Error ? error.message : 'Invalid accelerator',
      );
    }
    if (!registered) {
      throw new BridgeCallError('shortcut-unavailable', `${value} is not available`);
    }
    return undefined;
  },
  'shortcuts.unregister': async (ctx, [accelerator]) => {
    requireFeature(ctx.session, 'globalShortcuts');
    return ctx.unregisterShortcut(requireString(accelerator, 'accelerator'));
  },
  'shortcuts.unregisterAll': async (ctx) => {
    requireFeature(ctx.session, 'globalShortcuts');
    ctx.unregisterAllShortcuts();
    return undefined;
  },

  // ---- M3: daemon calls (the daemon checks the feature and the granted scope)
  'network.fetch': async (ctx, [req]) => {
    const params = pick(req, NETWORK_FETCH_KEYS);
    const timeout = clampTimeout(params.timeoutMs, 30_000, 1_000, 60_000);
    return ctx.request('app.network.fetch', params, timeout + DAEMON_TIMEOUT_SLACK_MS);
  },
  'exec.run': async (ctx, [req]) => {
    const params = pick(req, EXEC_RUN_KEYS);
    const timeout = clampTimeout(params.timeoutMs, 30_000, 1_000, 120_000);
    // Under prompt-each-time the timeout counts from the spawn, after the user answers.
    const prompt = ctx.session.executionPolicy?.exec === 'prompt-each-time';
    return ctx.request(
      'app.exec.run',
      params,
      timeout + (prompt ? EXEC_PROMPT_WAIT_MS : 0) + DAEMON_TIMEOUT_SLACK_MS,
    );
  },
  'fs.stat': async (ctx, [path]) => ctx.request('app.fs.stat', { path }, FS_TIMEOUT_MS),
  'fs.list': fsCall('app.fs.list', ['cursor', 'limit', 'includeHidden']),
  'fs.read': fsCall('app.fs.read', ['offset', 'length']),
  'fs.write': async (ctx, [path, contentBase64, opts]) =>
    ctx.request(
      'app.fs.write',
      { path, contentBase64, ...pick(opts, ['mode', 'createParents']) },
      FS_TIMEOUT_MS,
    ),
  'fs.mkdir': fsCall('app.fs.mkdir', ['recursive']),
  'fs.delete': fsCall('app.fs.delete', ['recursive']),
  'secrets.list': async (ctx) => ctx.request('app.secrets.list', {}),
  'secrets.request': async (ctx, [name, opts]) => {
    const params: Record<string, unknown> = { name, ...pick(opts, ['reason']) };
    const result = (await ctx.request('app.secrets.request', params)) as {
      provided?: unknown;
      requestId?: unknown;
    };
    // A pending request (new or reused): the user types the value in host-owned UI.
    if (result?.provided !== true && typeof result?.requestId === 'string') {
      ctx.privileged.showSecretRequest({
        requestId: result.requestId,
        name: String(name),
        reason: typeof params.reason === 'string' ? params.reason : null,
      });
    }
    return result;
  },

  // ---- M3: host-local calls (checked here)
  'fs.pickDirectory': async (ctx, [opts]) => {
    const access = pickAccess(opts);
    checkPickAccess(ctx.session, ctx.privileged.requestedScopes, access);
    requirePicker(ctx);
    const picked = await ctx.privileged.pickDirectory({ title: pickTitle(opts), access });
    if (picked === null) return null;
    const granted = await grantPicked(ctx, picked, access);
    return granted === null ? null : { path: granted };
  },
  'fs.pickFiles': async (ctx, [opts]) => {
    checkPickAccess(ctx.session, ctx.privileged.requestedScopes, 'read');
    requirePicker(ctx);
    const multiple = (opts as { multiple?: unknown } | null | undefined)?.multiple === true;
    const picked = await ctx.privileged.pickFiles({ title: pickTitle(opts), multiple });
    if (picked === null || picked.length === 0) return null;
    if (picked.length > MAX_PICKED_FILES) {
      throw new BridgeCallError(
        'invalid-params',
        `At most ${MAX_PICKED_FILES} files can be picked at once`,
      );
    }
    const paths: string[] = [];
    for (const file of picked) {
      const granted = await grantPicked(ctx, file, 'read');
      // A declined confirmation cancels the pick.
      if (granted === null) return null;
      paths.push(granted);
    }
    return { paths };
  },
  'clipboard.writeText': async (ctx, [text]) => {
    requireFeature(ctx.session, 'clipboardWrite');
    await ctx.privileged.clipboardWriteText(checkClipboardText(text));
    return undefined;
  },
  'clipboard.readText': async (ctx) => {
    requireFeature(ctx.session, 'clipboardRead');
    if (!ctx.privileged.isFocused()) {
      throw new BridgeCallError(
        'forbidden',
        'The clipboard can be read only while the app window has focus',
      );
    }
    return ctx.privileged.clipboardReadText();
  },
  'os.openExternal': async (ctx, [url]) => {
    const checked = checkOpenExternal(ctx.session, ctx.session.grantedScopes, url);
    const retryAfterMs = ctx.privileged.takeOpenExternal();
    if (retryAfterMs !== null) throw rateLimited(retryAfterMs);
    await ctx.privileged.openExternal(checked);
    return undefined;
  },
  'tray.set': async (ctx, [spec]) => {
    requireFeature(ctx.session, 'tray');
    await ctx.privileged.setTray(parseTraySpec(spec));
    return undefined;
  },
};

/** The bridge names the host maps (without `intent.`). */
/** @internal Exported for tests. */
export const BRIDGE_CALLS: readonly string[] = Object.freeze(Object.keys(HANDLERS));

/** Answer one `intent-app:invoke` message. Never throws. */
export async function handleBridgeCall(
  ctx: BridgeContext,
  call: unknown,
  args: unknown,
): Promise<BridgeResponse> {
  const handler =
    typeof call === 'string' && Object.prototype.hasOwnProperty.call(HANDLERS, call)
      ? HANDLERS[call]
      : undefined;
  if (!handler) {
    return {
      ok: false,
      error: { code: 'not-supported', message: `intent.${String(call)} is not supported` },
    };
  }
  try {
    const result = await handler(ctx, Array.isArray(args) ? args : []);
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: toBridgeError(error) };
  }
}
