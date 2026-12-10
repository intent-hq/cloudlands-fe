/**
 * The install approval dialog's model (`docs/protocol/methods/apps.md` →
 * "Approving scopes", "Risk tiers", "Install approval dialog (host contract)").
 *
 * The dialog starts from what the app asks for (or the current grant of this
 * bundle) and the user narrows it: a declined feature, origin, method, command,
 * folder, secret name or scheme is left out of `features` / `grantedScopes`. A
 * scoped feature whose scope is narrowed to nothing is left out as a whole (a
 * granted feature needs a non-empty scope; an fs list with `$USER_PICK` may stay
 * empty). The critical flags of the current selection come from the daemon
 * (`app.approve { dryRun: true }`); `selectionFlags` is the host's own estimate,
 * shown at once and joined with the daemon's answer, so the friction is never
 * lower than either. While any flag is present, Approve needs the risk
 * acknowledgement.
 *
 * `~` paths: the granted fs lists carry the manifest's `~/` literals as
 * written; intentd expands them with the daemon user's home. The estimate
 * expands them only to check picked folders against `homeDir` (this computer).
 *
 * No Svelte or store imports, so tests drive it.
 */
import {
  grantHasFeature,
  INTENT_APP_FEATURE_LEVEL,
  INTENT_APP_USER_PICK,
  type IntentApp,
  type IntentAppCwdMode,
  type IntentAppExecutionPolicy,
  type IntentAppRiskFlag,
  type IntentAppScopes,
} from '$shared/intent-apps/intent-apps-types';

/** A `$USER_PICK` entry allows at most this many picked folders per list. */
export const MAX_USER_PICKS = 8;

const CWD_ORDER: readonly IntentAppCwdMode[] = ['temp', 'approved-dirs', 'any'];
const DEFAULT_METHODS = ['GET', 'HEAD'];
const DEFAULT_SCHEMES = ['https'];
/** The level 2 features that need no `intentAppsPrivileged` scope handling. */
const M1_FEATURES = new Set([
  'notifications',
  'models',
  'workspaceRead',
  'globalShortcuts',
  'alwaysOnTop',
]);

/** Sensitive paths, relative to the home directory ("Blocked paths"). */
const SENSITIVE_HOME_PATHS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.docker',
  '.config/gcloud',
  '.netrc',
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  'Library/Keychains',
];

export type FsAccess = 'read' | 'write';

interface FsListSelection {
  /** Literal entries of the manifest list (no `$USER_PICK`), on or off. */
  literals: Record<string, boolean>;
  /** The list has a `$USER_PICK` entry: the user may add folders. */
  userPick: boolean;
  /** Folders the user chose for `$USER_PICK` (absolute). */
  picks: string[];
}

export interface ApprovalSelection {
  features: Record<string, boolean>;
  network: {
    origins: Record<string, boolean>;
    methods: Record<string, boolean>;
    allowPrivateNet: boolean;
  } | null;
  exec: {
    commands: Record<string, boolean>;
    allowShell: boolean;
    cwdMode: IntentAppCwdMode;
  } | null;
  fs: Record<FsAccess, FsListSelection | null>;
  secrets: { names: Record<string, boolean> } | null;
  openExternal: { schemes: Record<string, boolean> } | null;
  /** `executionPolicy.exec === "prompt-each-time"`; null: the default for the selection. */
  askBeforeEachCommand: boolean | null;
  riskAcknowledged: boolean;
}

export interface ApproveParams {
  appId: string;
  bundleHash: string;
  level: 1 | 2 | 3;
  features: string[];
  grantedScopes?: IntentAppScopes;
  executionPolicy?: IntentAppExecutionPolicy;
  riskAcknowledged?: boolean;
}

/** Context the dialog cannot read from the app record. */
export interface ApprovalEnvironment {
  /** Home directory of the daemon user (this computer only), for `~` entries. */
  homeDir: string | null;
}

// ---------------------------------------------------------------- paths

function splitPath(value: string): string[] {
  return value.split(/[\\/]+/).filter(Boolean);
}

function isDriveRoot(value: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(value);
}

/** The absolute form of a manifest fs entry, or null (a `~` entry without a home directory). */
function expandFsEntry(entry: string, homeDir: string | null): string | null {
  if (entry === '~') return homeDir;
  if (entry.startsWith('~/')) {
    if (!homeDir) return null;
    const home = homeDir.replace(/[\\/]+$/, '');
    const rest = entry.slice(2).replace(/[\\/]+$/, '');
    return rest ? `${home}/${rest}` : home;
  }
  return entry;
}

/** Whether `child` is `parent` or inside it (segment-wise, case-sensitive). */
function isAtOrInside(child: string, parent: string): boolean {
  const a = splitPath(child);
  const b = splitPath(parent);
  if (b.length > a.length) return false;
  if (isDriveRoot(parent) && /^[A-Za-z]:/.test(child)) {
    return a[0]?.toLowerCase() === b[0]?.toLowerCase();
  }
  return b.every((segment, index) => a[index] === segment);
}

/** A raw entry or path that names a sensitive path, or is inside one. */
function isSensitive(path: string, homeDir: string | null): boolean {
  const textual = path.startsWith('~/') ? path.slice(2) : null;
  return SENSITIVE_HOME_PATHS.some((relative) => {
    if (textual !== null && isAtOrInside(textual, relative)) return true;
    return homeDir !== null && isAtOrInside(path, `${homeDir.replace(/[\\/]+$/, '')}/${relative}`);
  });
}

/** A write root that is the home directory, an ancestor of it, or the file system root. */
function isBroadWrite(path: string, homeDir: string | null): boolean {
  if (path === '~' || path === '~/') return true;
  if (splitPath(path).length === 0 || isDriveRoot(path)) return true;
  return homeDir !== null && isAtOrInside(homeDir, path);
}

// ---------------------------------------------------------------- selection

const allOn = (values: readonly string[], on: (value: string) => boolean = () => true) =>
  Object.fromEntries(values.map((value) => [value, on(value)]));

function requested(app: IntentApp): IntentAppScopes {
  return app.permissions.scopes ?? {};
}

/** The current grant applies when the dialog reviews the approved (or revoked) bundle. */
function currentGrant(app: IntentApp): IntentAppScopes | null {
  const { approval } = app;
  if (approval.status === 'pending' || approval.bundleHash !== app.bundleHash) return null;
  return approval.grantedScopes ?? {};
}

function fsListSelection(
  list: readonly string[] | undefined,
  granted: readonly string[] | undefined | null,
  env: ApprovalEnvironment,
): FsListSelection | null {
  if (!list) return null;
  const literals = list.filter((entry) => entry !== INTENT_APP_USER_PICK);
  const userPick = list.includes(INTENT_APP_USER_PICK);
  if (!granted) return { literals: allOn(literals), userPick, picks: [] };
  // The stored grant holds canonical paths: a literal whose path is granted stays on;
  // other granted paths came from the picker.
  const forms = (entry: string) =>
    [entry, expandFsEntry(entry, env.homeDir)].filter((path): path is string => !!path);
  const grantedSet = new Set(granted);
  const literalPaths = new Set(literals.flatMap(forms));
  return {
    literals: allOn(literals, (entry) => forms(entry).some((path) => grantedSet.has(path))),
    userPick,
    picks: userPick
      ? granted.filter((path) => !literalPaths.has(path)).slice(0, MAX_USER_PICKS)
      : [],
  };
}

/** The selection the dialog opens with. */
export function initialSelection(app: IntentApp, env: ApprovalEnvironment): ApprovalSelection {
  const scopes = requested(app);
  const grant = currentGrant(app);
  const reviewing = grant !== null;
  const granted = (feature: string) => !reviewing || app.approval.features.includes(feature);
  const subset = (values: readonly string[], chosen: readonly string[] | undefined) =>
    allOn(values, (value) => !reviewing || !chosen || chosen.includes(value));
  return {
    features: allOn(app.permissions.features, granted),
    network: scopes.network
      ? {
          origins: subset(scopes.network.origins, grant?.network?.origins),
          methods: subset(scopes.network.methods ?? DEFAULT_METHODS, grant?.network?.methods),
          allowPrivateNet:
            scopes.network.allowPrivateNet === true &&
            (!reviewing || grant?.network?.allowPrivateNet === true),
        }
      : null,
    exec: scopes.exec
      ? {
          commands: subset(scopes.exec.commands, grant?.exec?.commands),
          allowShell:
            scopes.exec.allowShell === true && (!reviewing || grant?.exec?.allowShell === true),
          cwdMode: (reviewing && grant?.exec?.cwdMode) || scopes.exec.cwdMode || 'temp',
        }
      : null,
    fs: {
      read: fsListSelection(scopes.fs?.read, reviewing ? (grant?.fs?.read ?? []) : null, env),
      write: fsListSelection(scopes.fs?.write, reviewing ? (grant?.fs?.write ?? []) : null, env),
    },
    secrets: scopes.secrets ? { names: subset(scopes.secrets.names, grant?.secrets?.names) } : null,
    // Without a requested scope the default is ["https"]; the approval sends it explicitly.
    openExternal:
      scopes.openExternal || app.permissions.features.includes('openExternal')
        ? {
            schemes: subset(
              scopes.openExternal?.schemes ?? DEFAULT_SCHEMES,
              grant?.openExternal?.schemes,
            ),
          }
        : null,
    askBeforeEachCommand:
      reviewing && app.approval.executionPolicy
        ? app.approval.executionPolicy.exec === 'prompt-each-time'
        : null,
    riskAcknowledged: false,
  };
}

/** The `cwd` modes the user may choose: the requested one or a narrower one. */
export function cwdModeChoices(app: IntentApp): IntentAppCwdMode[] {
  const mode = requested(app).exec?.cwdMode ?? 'temp';
  return CWD_ORDER.slice(0, CWD_ORDER.indexOf(mode) + 1);
}

const onKeys = (record: Record<string, boolean>) =>
  Object.keys(record).filter((key) => record[key]);

/** The granted fs entries of a list (literals as written, then picks), deduplicated. */
function grantedFsPaths(list: FsListSelection | null): string[] {
  if (!list) return [];
  return [...new Set([...onKeys(list.literals), ...(list.userPick ? list.picks : [])])];
}

interface Grant {
  features: string[];
  scopes: IntentAppScopes;
}

/** The features and scopes the selection grants (empty scopes drop their feature). */
export function selectedGrant(app: IntentApp, selection: ApprovalSelection): Grant {
  const scopes: IntentAppScopes = {};
  const on = (feature: string) =>
    app.permissions.features.includes(feature) && selection.features[feature] === true;
  const features = new Set(app.permissions.features.filter((feature) => on(feature)));
  const drop = (feature: string) => features.delete(feature);

  if (features.has('network')) {
    const origins = selection.network ? onKeys(selection.network.origins) : [];
    const methods = selection.network ? onKeys(selection.network.methods) : [];
    if (origins.length === 0 || methods.length === 0) drop('network');
    else {
      scopes.network = {
        origins,
        methods,
        ...(selection.network?.allowPrivateNet ? { allowPrivateNet: true } : {}),
      };
    }
  }
  if (features.has('exec')) {
    const commands = selection.exec ? onKeys(selection.exec.commands) : [];
    if (commands.length === 0 || !selection.exec) drop('exec');
    else {
      scopes.exec = {
        commands,
        ...(selection.exec.allowShell ? { allowShell: true } : {}),
        cwdMode: selection.exec.cwdMode,
      };
    }
  }
  // A granted list may be empty only when the request has `$USER_PICK`: the app then
  // reaches only the folders the user picks at run time (session path grants).
  const read = features.has('fsRead') ? grantedFsPaths(selection.fs.read) : [];
  const write = features.has('fsWrite') ? grantedFsPaths(selection.fs.write) : [];
  if (read.length === 0 && !selection.fs.read?.userPick) drop('fsRead');
  if (write.length === 0 && !selection.fs.write?.userPick) drop('fsWrite');
  if (features.has('fsRead') || features.has('fsWrite')) {
    scopes.fs = {
      ...(features.has('fsRead') ? { read } : {}),
      ...(features.has('fsWrite') ? { write } : {}),
    };
  }
  if (features.has('secrets')) {
    const names = selection.secrets ? onKeys(selection.secrets.names) : [];
    // `bindings` is left out: the daemon restricts the requested bindings itself.
    if (names.length === 0) drop('secrets');
    else scopes.secrets = { names };
  }
  if (features.has('openExternal') && selection.openExternal) {
    const schemes = onKeys(selection.openExternal.schemes);
    if (schemes.length === 0) drop('openExternal');
    else scopes.openExternal = { schemes };
  }
  // A level 3 feature in a lower level is never granted (the manifest rule).
  for (const feature of [...features]) {
    const needed = (INTENT_APP_FEATURE_LEVEL as Record<string, number | undefined>)[feature];
    if (needed !== undefined && app.permissions.level < needed) drop(feature);
  }
  // Never a scope for a feature that is not granted ("Approving scopes").
  const scopeFeatures: Record<keyof IntentAppScopes, string[]> = {
    network: ['network'],
    exec: ['exec'],
    fs: ['fsRead', 'fsWrite'],
    secrets: ['secrets'],
    openExternal: ['openExternal'],
  };
  for (const key of Object.keys(scopes) as Array<keyof IntentAppScopes>) {
    if (!scopeFeatures[key].some((feature) => features.has(feature))) delete scopes[key];
  }
  return { features: app.permissions.features.filter((f) => features.has(f)), scopes };
}

/** The critical flags in the contract's sorted order. */
export const FLAG_ORDER: readonly IntentAppRiskFlag[] = [
  'exec-any-command',
  'exec-cwd-any',
  'exec-shell',
  'fs-sensitive',
  'fs-write-broad',
  'network-any-origin',
  'network-private',
];

/**
 * The host's estimate of the critical flags of the selection ("Risk tiers"):
 * `~` literals by their text, absolute paths against `homeDir` when known. The
 * daemon's dry run adds what the estimate cannot see.
 */
export function selectionFlags(
  app: IntentApp,
  selection: ApprovalSelection,
  env: ApprovalEnvironment,
): IntentAppRiskFlag[] {
  const { scopes } = selectedGrant(app, selection);
  const flags = new Set<IntentAppRiskFlag>();
  if (scopes.network?.origins.includes('*')) flags.add('network-any-origin');
  if (scopes.network?.allowPrivateNet) flags.add('network-private');
  if (scopes.exec?.commands.includes('*')) flags.add('exec-any-command');
  if (scopes.exec?.allowShell) flags.add('exec-shell');
  if (scopes.exec?.cwdMode === 'any') flags.add('exec-cwd-any');
  const read = scopes.fs?.read ?? [];
  const write = scopes.fs?.write ?? [];
  if ([...read, ...write].some((path) => isSensitive(path, env.homeDir))) flags.add('fs-sensitive');
  if (write.some((path) => isBroadWrite(path, env.homeDir))) flags.add('fs-write-broad');
  return FLAG_ORDER.filter((flag) => flags.has(flag));
}

/** "Ask before each command" by default when the exec grant can run anything or a shell. */
function defaultAskBeforeEachCommand(flags: readonly IntentAppRiskFlag[]): boolean {
  return flags.includes('exec-any-command') || flags.includes('exec-shell');
}

export function askBeforeEachCommand(
  selection: ApprovalSelection,
  flags: readonly IntentAppRiskFlag[],
): boolean {
  return selection.askBeforeEachCommand ?? defaultAskBeforeEachCommand(flags);
}

/** Whether Approve is allowed: no critical flag, or the user acknowledged the risk. */
export function canApprove(
  flags: readonly IntentAppRiskFlag[],
  selection: ApprovalSelection,
  forceAcknowledgement = false,
): boolean {
  return (flags.length === 0 && !forceAcknowledgement) || selection.riskAcknowledged;
}

/** The `app.approve` params of the selection, bound to the bundle the user saw. */
export function approveParams(
  app: IntentApp,
  selection: ApprovalSelection,
  env: ApprovalEnvironment,
  privileged: boolean,
): ApproveParams {
  const params: ApproveParams = {
    appId: app.id,
    bundleHash: app.bundleHash,
    level: app.permissions.level,
    features: [],
  };
  if (!privileged) {
    // An M1 daemon: only the level 2 features it knows; no M3 params.
    params.features = app.permissions.features.filter(
      (feature) => selection.features[feature] && M1_FEATURES.has(feature),
    );
    return params;
  }
  const { features, scopes } = selectedGrant(app, selection);
  params.features = features;
  if (Object.keys(scopes).length > 0) params.grantedScopes = scopes;
  const grant = { level: app.permissions.level, features };
  const flags = selectionFlags(app, selection, env);
  if (grantHasFeature(grant, 'exec')) {
    params.executionPolicy = {
      exec: askBeforeEachCommand(selection, flags) ? 'prompt-each-time' : 'auto',
    };
  }
  if (selection.riskAcknowledged) params.riskAcknowledged = true;
  return params;
}

/** The tier of a feature in the dialog. */
export function featureTier(feature: string): 'standard' | 'scoped' | 'critical' {
  if (feature === 'exec') return 'critical';
  if (['network', 'fsRead', 'fsWrite', 'clipboardRead', 'secrets'].includes(feature)) {
    return 'scoped';
  }
  return 'standard';
}

/** Add a picked folder to a list (no duplicates, at most 8). */
export function addPick(
  selection: ApprovalSelection,
  access: FsAccess,
  path: string,
): ApprovalSelection {
  const list = selection.fs[access];
  if (!list?.userPick || list.picks.includes(path) || list.picks.length >= MAX_USER_PICKS) {
    return selection;
  }
  return {
    ...selection,
    fs: { ...selection.fs, [access]: { ...list, picks: [...list.picks, path] } },
  };
}

export function removePick(
  selection: ApprovalSelection,
  access: FsAccess,
  path: string,
): ApprovalSelection {
  const list = selection.fs[access];
  if (!list) return selection;
  return {
    ...selection,
    fs: {
      ...selection.fs,
      [access]: { ...list, picks: list.picks.filter((pick) => pick !== path) },
    },
  };
}
