/**
 * Intent apps (Labs): the wire shapes of `docs/protocol/methods/apps.md`
 * (§5.60, capability `server.capabilities.intentApps: 1`) and the state that
 * main pushes to renderers. Main owns the library and the app windows; the
 * renderer only shows this state and sends user requests.
 *
 * This file has no imports so main, preload-free tests and the renderer can load it.
 */

/** `^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$` (3–64 chars), from the manifest rules. */
const INTENT_APP_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$/;

export function isIntentAppId(value: unknown): value is string {
  return typeof value === 'string' && INTENT_APP_ID_PATTERN.test(value);
}

export type IntentAppFeature =
  | 'notifications'
  | 'models'
  | 'workspaceRead'
  | 'globalShortcuts'
  | 'alwaysOnTop'
  // M3 (`intentAppsPrivileged: 1`), level 2:
  | 'clipboardWrite'
  | 'openExternal'
  | 'tray'
  // M3, level 3:
  | 'network'
  | 'exec'
  | 'fsRead'
  | 'fsWrite'
  | 'clipboardRead'
  | 'secrets';

/** Every feature and the lowest level that may list it (contract table "Features"). */
export const INTENT_APP_FEATURE_LEVEL: Readonly<Record<IntentAppFeature, 2 | 3>> = {
  notifications: 2,
  models: 2,
  workspaceRead: 2,
  globalShortcuts: 2,
  alwaysOnTop: 2,
  clipboardWrite: 2,
  openExternal: 2,
  tray: 2,
  network: 3,
  exec: 3,
  fsRead: 3,
  fsWrite: 3,
  clipboardRead: 3,
  secrets: 3,
};

export const INTENT_APP_FEATURES: readonly IntentAppFeature[] = Object.keys(
  INTENT_APP_FEATURE_LEVEL,
) as IntentAppFeature[];

/** Whether a grant (`level`, `features`) holds `feature` (the level must reach the feature's level). */
export function grantHasFeature(
  grant: { level: number | null; features: readonly string[] },
  feature: string,
): boolean {
  const needed = (INTENT_APP_FEATURE_LEVEL as Record<string, number | undefined>)[feature];
  return needed !== undefined && (grant.level ?? 0) >= needed && grant.features.includes(feature);
}

/** `"$USER_PICK"`: the user picks the folder in the native picker (fs scope lists). */
export const INTENT_APP_USER_PICK = '$USER_PICK';

/** `permissions.scopes` (M3, "Permission scopes"); also the shape of `grantedScopes`. */
export interface IntentAppScopes {
  network?: { origins: string[]; methods?: string[]; allowPrivateNet?: boolean };
  exec?: { commands: string[]; allowShell?: boolean; cwdMode?: IntentAppCwdMode };
  fs?: { read?: string[]; write?: string[] };
  secrets?: {
    names: string[];
    bindings?: Record<string, { origins: string[]; commands: string[] }>;
  };
  openExternal?: { schemes: string[] };
}

export type IntentAppCwdMode = 'temp' | 'approved-dirs' | 'any';

/** `executionPolicy` (M3, "Approving scopes"). */
export interface IntentAppExecutionPolicy {
  exec: 'auto' | 'prompt-each-time';
}

export type IntentAppRiskFlag =
  | 'network-any-origin'
  | 'network-private'
  | 'exec-any-command'
  | 'exec-shell'
  | 'exec-cwd-any'
  | 'fs-write-broad'
  | 'fs-sensitive';

/** `App.risk` (M3, "Risk tiers"): computed by the daemon from the requested permissions. */
interface IntentAppRisk {
  tier: 'standard' | 'scoped' | 'critical';
  flags: IntentAppRiskFlag[];
}

/** `AppPermissionRequest` (M3, "App permission prompts"): the §8 request plus `appId`. */
export interface IntentAppPermissionRequest {
  requestId: string;
  appId: string;
  sessionId: string;
  title: string;
  description: string | null;
  options: Array<{
    id: string;
    label: string;
    description: string | null;
    destructive: boolean;
    kind: string;
  }>;
  agentName: string | null;
  riskLevel: string | null;
  timestamp: number;
}

/** `app:secret-requested` data (M3, "Secrets"). */
export interface IntentAppSecretRequest {
  appId: string;
  requestId: string;
  name: string;
  reason: string | null;
}

/** `AppAuditEntry` (M3, "Audit log"), newest first. */
export interface IntentAppAuditEntry {
  id: string;
  appId: string;
  at: string;
  sessionId: string | null;
  action: string;
  outcome: 'ok' | 'denied' | 'error';
  code: string | null;
  summary: string;
  durationMs: number | null;
}

export interface IntentAppAuditPage {
  entries: IntentAppAuditEntry[];
  nextCursor: string | null;
}

interface IntentAppWindowSpec {
  width: number;
  height: number;
  minWidth: number | null;
  minHeight: number | null;
  resizable: boolean;
  alwaysOnTop: boolean;
}

type IntentAppApprovalStatus = 'pending' | 'approved' | 'revoked';

interface IntentAppApproval {
  status: IntentAppApprovalStatus;
  level: 1 | 2 | 3 | null;
  features: string[];
  bundleHash: string | null;
  approvedAt: string | null;
  /** M3: absent from a daemon without `intentAppsPrivileged`. */
  grantedScopes?: IntentAppScopes | null;
  executionPolicy?: IntentAppExecutionPolicy | null;
}

/**
 * Publisher data from the manifest. Reserved in M1: the daemon checks only its
 * shape and never verifies it, so the UI must never show it as confirmed.
 */
interface IntentAppPublisher {
  name: string;
  url: string | null;
  keyId: string | null;
  verified: boolean;
}

/** The bundle's `intent-app.sig`, stored but not verified in M1 (`status: "unverified"`). */
interface IntentAppSignature {
  sigVersion: number;
  algorithm: string;
  keyId: string;
  bundleHash: string;
  signature: string;
  status: 'unverified' | 'valid' | 'invalid' | 'untrusted-key';
  verified: boolean;
}

/** `App` from app.list / app.get / app.install. Every key is always present. */
export interface IntentApp {
  id: string;
  name: string;
  version: string;
  description: string | null;
  icon: string | null;
  entry: string;
  bundleHash: string;
  fileCount: number;
  sizeBytes: number;
  permissions: { level: 1 | 2 | 3; features: string[]; scopes?: IntentAppScopes };
  /** M3: `{ "standard", [] }` (or absent) without `intentAppsPrivileged`. */
  risk?: IntentAppRisk;
  window: IntentAppWindowSpec;
  approval: IntentAppApproval;
  /**
   * M3: granted secret names, whether a value is provided and whether it is kept
   * in the OS credential store of the daemon host (`persisted`, else in memory
   * until the daemon restarts); never a value.
   */
  secrets?: Array<{
    name: string;
    provided: boolean;
    persisted?: boolean;
    /** A pending `app.secrets.request` of the app, or null. */
    requestId?: string | null;
  }>;
  source: { workspaceId: string; path: string } | null;
  publisher: IntentAppPublisher | null;
  updateUrl: string | null;
  signature: IntentAppSignature | null;
  installedAt: string;
  updatedAt: string;
  open: boolean;
}

/** `AppSession` from app.session.open (with `token`) and app.session.attach (without). */
export interface IntentAppSession {
  sessionId: string;
  token?: string;
  appId: string;
  bundleHash: string;
  level: 1 | 2 | 3;
  features: string[];
  /** M3: as `App.approval.grantedScopes`. */
  grantedScopes?: IntentAppScopes | null;
  executionPolicy?: IntentAppExecutionPolicy | null;
  entry: string;
  window: IntentAppWindowSpec;
}

export interface IntentAppInstallResult {
  app: IntentApp;
  replaced: boolean;
  approvalReset: boolean;
  dryRun: boolean;
  /** M3: the risk of `previewGrant` (a dry run with a proposed grant only). */
  risk?: IntentAppRisk;
}

/** Main → renderer: a package install result, with the upload it used (kept after a dry run). */
export interface IntentAppPackageInstallResult extends IntentAppInstallResult {
  uploadId: string;
}

/**
 * Main → renderer: the whole library state of the renderer's machine
 * (`intent-apps:changed`, `intent-apps:get-state`). Each window sees the
 * library of the machine it is connected to.
 */
export interface IntentAppsState {
  /** The Labs switch (main owns it). */
  labEnabled: boolean;
  /** The daemon of the renderer's machine advertises `intentApps: 1`. */
  supported: boolean;
  /** It also advertises `intentAppPackages: 1`: it installs uploaded app packages. */
  packages: boolean;
  /** It also advertises `intentAppsPrivileged: 1`: level 3 apps, scopes and the M3 surfaces. */
  privileged: boolean;
  /**
   * The home directory of the daemon user, for `~` entries of fs scopes: this
   * computer's only (null for another machine, whose home main does not know).
   */
  homeDir: string | null;
  /** Installed apps on the daemon of the renderer's machine, sorted like `app.list`. */
  apps: IntentApp[];
  /** Apps of that machine with a window open in this desktop app. */
  openAppIds: string[];
  /** The last library read failed (display only). */
  error: string | null;
  /** Revoke & Close closed the window but `app.revoke` failed (M3; display only). */
  revokeFailure: { appId: string; message: string } | null;
}

export const INTENT_APPS_OFF_STATE: IntentAppsState = {
  labEnabled: false,
  supported: false,
  packages: false,
  privileged: false,
  homeDir: null,
  apps: [],
  openAppIds: [],
  error: null,
  revokeFailure: null,
};

/** A renderer request that failed: the daemon `data.code` when it had one. */
export interface IntentAppsActionError {
  code: string;
  message: string;
  /** A failed package check: the upload it kept, to check again or discard. */
  uploadId?: string;
}

export type IntentAppsActionResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { result: T }))
  | { ok: false; error: IntentAppsActionError };

/** Platform name that `intent.app.info()` reports. */
export type IntentAppPlatform = 'mac' | 'windows' | 'linux' | 'intent-os';

/**
 * Window title of an app window (spec 3.4; Intent OS finds the window by it).
 * An app of another machine names that machine, so two machines' copies of
 * one app never share a title; Intent OS matches local apps by the exact
 * `Intent App: <name>` title and gives every `Intent App: ` window its own
 * workspace.
 */
export function intentAppWindowTitle(name: string, machineLabel?: string | null): string {
  return machineLabel ? `Intent App: ${name} (${machineLabel})` : `Intent App: ${name}`;
}

/**
 * Session partition of an app (browser storage, IndexedDB). Uninstall clears
 * it. The local machine keeps the contract name `persist:intent-app-<appId>`.
 * An app of another machine gets `persist:intent-app_<machineKey>_<appId>`:
 * `_` is outside the app id alphabet (`[a-z0-9-]`), so no local app id can
 * name a remote partition, and uninstalling a local app never clears the
 * storage of another machine's app.
 */
export function intentAppPartition(appId: string, machineKey?: string | null): string {
  return machineKey ? `persist:intent-app_${machineKey}_${appId}` : `persist:intent-app-${appId}`;
}

/** Whether an app can be opened: approved for the installed hash. */
export function isIntentAppOpenable(app: IntentApp): boolean {
  return app.approval.status === 'approved' && app.approval.bundleHash === app.bundleHash;
}

/** Where a granted secret's value is ("Secret storage"). */
export type IntentAppSecretState = 'saved' | 'memory' | 'missing';

export function intentAppSecretState(entry: {
  provided: boolean;
  persisted?: boolean;
}): IntentAppSecretState {
  if (!entry.provided) return 'missing';
  return entry.persisted === true ? 'saved' : 'memory';
}
