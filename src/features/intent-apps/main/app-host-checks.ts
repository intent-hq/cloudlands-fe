/**
 * Host-local checks of the M3 app bridge (`docs/protocol/methods/apps.md` →
 * "Privileged capabilities (M3)", "The app bridge"). OS UI actions (clipboard,
 * open external, tray, file pickers) never reach the daemon, so the host checks
 * them here against the session's level, features and scopes. A feature miss is
 * `forbidden`, a scope miss is `scope-denied`, a bad argument `invalid-params`.
 *
 * No Electron imports, so tests drive every rule.
 */
import {
  grantHasFeature,
  INTENT_APP_USER_PICK,
  type IntentAppScopes,
} from '../../../shared/intent-apps/intent-apps-types';

/** A refusal the host makes itself, with a bridge error code. */
export class BridgeCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'BridgeCallError';
  }
}

interface Grant {
  level: number;
  features: readonly string[];
}

export function requireFeature(grant: Grant, feature: string): void {
  if (!grantHasFeature(grant, feature)) {
    throw new BridgeCallError('forbidden', `feature ${feature} not approved`);
  }
}

const MAX_URL_CHARS = 2048;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * The contract's "https URL" rule (Validation rules).
 * @internal Exported for tests.
 */
export function isHttpsUrl(value: string): boolean {
  if (value.length > MAX_URL_CHARS || !PRINTABLE_ASCII.test(value)) return false;
  if (!value.startsWith('https://') || value.includes('\\')) return false;
  if (value.charAt('https://'.length) === '/' || value.length === 'https://'.length) return false;
  try {
    return new URL(value).hostname.length > 0;
  } catch {
    return false;
  }
}

/** A `mailto:` URL: at most 2048 printable ASCII chars. */
function isMailtoUrl(value: string): boolean {
  return (
    value.length <= MAX_URL_CHARS &&
    value.length > 'mailto:'.length &&
    PRINTABLE_ASCII.test(value) &&
    value.startsWith('mailto:')
  );
}

/** The granted `openExternal` schemes; the default is `["https"]`. */
function grantedSchemes(granted: IntentAppScopes | null | undefined): string[] {
  const schemes = granted?.openExternal?.schemes;
  return Array.isArray(schemes) && schemes.length > 0 ? [...schemes] : ['https'];
}

/**
 * `intent.os.openExternal(url)`: the `openExternal` feature, a scheme in the
 * granted schemes, and the URL rule of that scheme. Returns the URL to open.
 */
export function checkOpenExternal(
  grant: Grant,
  granted: IntentAppScopes | null | undefined,
  url: unknown,
): string {
  requireFeature(grant, 'openExternal');
  if (typeof url !== 'string' || url.length === 0) {
    throw new BridgeCallError('invalid-params', 'url must be a non-empty string');
  }
  const schemes = grantedSchemes(granted);
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url)?.[1] ?? '';
  // Only the lowercase forms are valid (the https URL rule starts with the lowercase prefix).
  if (!schemes.includes(scheme)) {
    throw new BridgeCallError('scope-denied', `The scheme of this URL is not granted`);
  }
  const valid = scheme === 'https' ? isHttpsUrl(url) : scheme === 'mailto' && isMailtoUrl(url);
  if (!valid) throw new BridgeCallError('invalid-params', `Not a valid ${scheme} URL`);
  return url;
}

/**
 * A link the app window tries to open itself (`window.open`, a target link, a
 * navigation away from `intent-app://<appId>/`; apps.md → "Links"). With
 * `intentAppsPrivileged: 1` it needs the same `openExternal` feature, scheme,
 * URL and rate rules as `intent.os.openExternal`, at every level. On a daemon
 * without it the pre-M3 behavior stays, limited to `https` URLs. Returns the URL
 * to open, or null.
 */
export function authorizeAppLink(
  grant: Grant,
  granted: IntentAppScopes | null | undefined,
  url: string,
  limit: RollingLimit,
  privileged: boolean,
): string | null {
  if (!privileged) return isHttpsUrl(url) ? url : null;
  try {
    const checked = checkOpenExternal(grant, granted, url);
    return limit.take() === null ? checked : null;
  } catch {
    return null;
  }
}

/**
 * Which link rule applies to a window (apps.md "Links"). Fails closed: only a
 * successful probe that shows no `intentAppsPrivileged` gives the pre-M3 rule; a
 * failed probe, a host without the probe and a level 3 session keep the M3 rule.
 */
export async function linkRulesArePrivileged(
  level: number,
  probe: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (level === 3 || !probe) return true;
  try {
    return (await probe()) !== false;
  } catch {
    return true;
  }
}

/** `intent.clipboard.writeText` takes at most 1 MiB of text. */
const MAX_CLIPBOARD_TEXT_BYTES = 1024 * 1024;

export function checkClipboardText(text: unknown): string {
  if (typeof text !== 'string') {
    throw new BridgeCallError('invalid-params', 'text must be a string');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_CLIPBOARD_TEXT_BYTES) {
    throw new BridgeCallError('invalid-params', 'text is larger than 1 MiB');
  }
  return text;
}

/**
 * `intent.fs.pickDirectory` / `pickFiles`: the feature of `access`, and a
 * `$USER_PICK` entry in the manifest's list of that access. The check happens
 * before the picker shows, so an app without the entry never gets a picker.
 */
export function checkPickAccess(
  grant: Grant,
  requested: IntentAppScopes | null | undefined,
  access: 'read' | 'write',
): void {
  requireFeature(grant, access === 'read' ? 'fsRead' : 'fsWrite');
  const list = requested?.fs?.[access];
  if (!Array.isArray(list) || !list.includes(INTENT_APP_USER_PICK)) {
    throw new BridgeCallError(
      'scope-denied',
      `The app did not ask to let the user pick a folder for ${access} access`,
    );
  }
}

/** `access` of `pickDirectory`: `"read"` (default) or `"write"`. */
export function pickAccess(opts: unknown): 'read' | 'write' {
  const access = (opts as { access?: unknown } | null | undefined)?.access;
  if (access === undefined || access === 'read') return 'read';
  if (access === 'write') return 'write';
  throw new BridgeCallError('invalid-params', 'access must be "read" or "write"');
}

/** A picker `title`, when the app gave one (at most 128 chars, else ignored). */
export function pickTitle(opts: unknown): string | undefined {
  const title = (opts as { title?: unknown } | null | undefined)?.title;
  return typeof title === 'string' && title.length > 0 && [...title].length <= 128
    ? title
    : undefined;
}

/** `pickFiles` grants at most this many files per call. */
export const MAX_PICKED_FILES = 64;

// ---------------------------------------------------------------- tray

interface TrayMenuItem {
  id: string;
  label: string;
  type: 'normal' | 'checkbox' | 'separator';
  enabled: boolean;
  checked: boolean;
}

export interface TraySpec {
  icon: string | null;
  title: string | null;
  tooltip: string | null;
  menu: TrayMenuItem[];
}

const TRAY_KEYS = new Set(['icon', 'title', 'tooltip', 'menu']);
const TRAY_ITEM_KEYS = new Set(['id', 'label', 'type', 'enabled', 'checked']);
const MAX_TRAY_ITEMS = 32;

const chars = (value: string) => [...value].length;

/**
 * A bundle path (App format): relative, `/` separators, no `..`, at most 512 bytes.
 * @internal Exported for tests.
 */
export function isBundlePath(value: string): boolean {
  if (value.length === 0 || Buffer.byteLength(value, 'utf8') > 512) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function trayError(message: string): BridgeCallError {
  return new BridgeCallError('invalid-params', `Invalid tray spec: ${message}`);
}

/** Validate `intent.tray.set(spec)`; `null` removes the tray item. */
export function parseTraySpec(spec: unknown): TraySpec | null {
  if (spec === null) return null;
  if (typeof spec !== 'object' || Array.isArray(spec)) throw trayError('not an object');
  const record = spec as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!TRAY_KEYS.has(key)) throw trayError(`unknown key ${key}`);
  }
  const { icon, title, tooltip, menu } = record;
  if (icon !== undefined && (typeof icon !== 'string' || !isBundlePath(icon))) {
    throw trayError('icon must be a bundle path');
  }
  if (title !== undefined && (typeof title !== 'string' || chars(title) < 1 || chars(title) > 32)) {
    throw trayError('title must have 1 to 32 characters');
  }
  if (tooltip !== undefined && (typeof tooltip !== 'string' || chars(tooltip) > 128)) {
    throw trayError('tooltip must have at most 128 characters');
  }
  if (icon === undefined && title === undefined) throw trayError('icon or title is required');
  const items: TrayMenuItem[] = [];
  if (menu !== undefined) {
    if (!Array.isArray(menu) || menu.length > MAX_TRAY_ITEMS) {
      throw trayError(`menu must be a list of at most ${MAX_TRAY_ITEMS} items`);
    }
    const ids = new Set<string>();
    for (const raw of menu) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw trayError('bad menu item');
      const item = raw as Record<string, unknown>;
      for (const key of Object.keys(item)) {
        if (!TRAY_ITEM_KEYS.has(key)) throw trayError(`unknown menu item key ${key}`);
      }
      const type = item.type ?? 'normal';
      if (type !== 'normal' && type !== 'checkbox' && type !== 'separator') {
        throw trayError('menu item type must be normal, checkbox or separator');
      }
      if (typeof item.id !== 'string' || chars(item.id) < 1 || chars(item.id) > 64) {
        throw trayError('menu item id must have 1 to 64 characters');
      }
      if (ids.has(item.id)) throw trayError(`duplicate menu item id ${item.id}`);
      ids.add(item.id);
      if (typeof item.label !== 'string' || (type !== 'separator' && item.label.length === 0)) {
        throw trayError('menu item label must be a string');
      }
      if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        throw trayError('enabled must be a boolean');
      }
      if (item.checked !== undefined && typeof item.checked !== 'boolean') {
        throw trayError('checked must be a boolean');
      }
      items.push({
        id: item.id,
        label: item.label,
        type,
        enabled: item.enabled !== false,
        checked: item.checked === true,
      });
    }
  }
  return {
    icon: (icon as string | undefined) ?? null,
    title: (title as string | undefined) ?? null,
    tooltip: (tooltip as string | undefined) ?? null,
    menu: items,
  };
}

// ---------------------------------------------------------------- rate limit

/** A rolling-window limit: at most `limit` calls per `windowMs`. */
export class RollingLimit {
  private readonly stamps: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Take one call; null when allowed, else the ms until the next call is allowed. */
  take(): number | null {
    const now = this.now();
    while (this.stamps.length > 0 && now - this.stamps[0] >= this.windowMs) this.stamps.shift();
    if (this.stamps.length >= this.limit) {
      return Math.max(1, this.stamps[0] + this.windowMs - now);
    }
    this.stamps.push(now);
    return null;
  }
}

/** `intent.os.openExternal`: at most 10 per 60 s per app. */
export function openExternalLimit(now?: () => number): RollingLimit {
  return new RollingLimit(10, 60_000, now);
}

export function rateLimited(retryAfterMs: number): BridgeCallError {
  return new BridgeCallError('rate-limited', 'Too many calls; try again later', { retryAfterMs });
}

// ---------------------------------------------------------------- window chrome

/** The permission classes of the window chrome pill (`NET`, `CLI`, `FS`). */
export function permissionClasses(grant: Grant): Array<'NET' | 'CLI' | 'FS'> {
  const classes: Array<'NET' | 'CLI' | 'FS'> = [];
  if (grantHasFeature(grant, 'network')) classes.push('NET');
  if (grantHasFeature(grant, 'exec')) classes.push('CLI');
  if (grantHasFeature(grant, 'fsRead') || grantHasFeature(grant, 'fsWrite')) classes.push('FS');
  return classes;
}
