/**
 * Intent apps (Labs) in main: the Labs switch, the app library of each
 * machine, the renderer requests, the open entry and the Intent OS state file.
 * `app-host.ts` owns the app windows.
 *
 * The library is daemon-global and owner-only (`docs/protocol/methods/apps.md`),
 * so each machine has its own. A window shows, installs into and opens from the
 * library of the machine it is connected to: every renderer request goes to the
 * daemon of the sender's machine (`getBackendIdForWebContents`), and each
 * machine has its own app host, so its app windows attach to that daemon (UDS
 * for this computer, WSS with the owner token for a remote machine). Main
 * starts to follow a machine's library when one of its renderers first reads
 * the state, and re-reads `app.list` on `app:installed`, `app:removed` and
 * `app:approval-changed` and on every reconnect of that machine, then pushes
 * the whole state to that machine's renderers (`intent-apps:changed`).
 *
 * The machine's `labs.intentApps` setting follows the Labs switch, so its
 * daemon gives agents the intent-app skill only while the switch is on. With
 * the switch on, a refresh turns the setting on at first contact, after each
 * reconnect and when the switch turns on, which keeps users who enabled
 * Intent apps before the setting existed enrolled. Only turning the switch
 * off turns the setting off, retried after reconnects until it lands: a
 * desktop app that never enabled Labs must not unenroll a daemon that another
 * desktop app enabled. Every write runs inside the machine's single-flight
 * refresh, so a later switch change always wins.
 *
 * The open entry (`intent --open-app <id>`, `intent://app/<id>`) names no
 * machine: `open-app-target.ts` picks one. The Intent OS state file lists this
 * computer's apps only.
 *
 * M3 (`intentAppsPrivileged: 1`): main also follows `app:permission-request`,
 * `app:permission-resolved`, `app:secret-requested` and `app:secrets-changed`,
 * hands them to the machine's app host (prompts and secret inputs show in
 * host-owned chrome on the app window), and reads `app.pendingPermissions`
 * again after each reconnect. The install review sends the granted scopes,
 * the execution policy and the risk acknowledgement with `app.approve`.
 */
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { app as electronApp, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import { isIntentOs } from '../../../shared/intent-os';
import {
  INTENT_APP_FEATURES,
  INTENT_APPS_OFF_STATE,
  isIntentAppId,
  type IntentApp,
  type IntentAppAuditPage,
  type IntentAppPermissionRequest,
  type IntentAppsActionError,
  type IntentAppsActionResult,
  type IntentAppsState,
} from '../../../shared/intent-apps/intent-apps-types';
import { LOCAL_CONNECTION_ID } from '../../../shared/types/connections';
import { Logger } from '../../../shared/logger';
import { getAppWindows } from '../../../main/offscreen-window';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { getLocalPref, setLocalPref } from '../../../main/local-prefs';
import { showOpenDialog } from '../../../main/file-dialogs';
import { getBackendIdForWebContents, getRendererWebContents } from '../../../main/window-backend';
import { getFocusedWindowBackendId } from '../../../main/window';
import { createBackendSocket } from '../../backend/main/backend-connection';
import {
  requestRouted,
  TRANSFER_REQUEST_TIMEOUT_MS,
} from '../../backend/main/transfer-connections';
import {
  getBackendClientForId,
  onAnyBackendNotification,
  onAnyBackendReconnected,
} from '../../backend/main/backend.ipc';
import * as connectionsStore from '../../backend/main/desktop-connections-store';
import type { JsonRpcNotification } from '../../backend/main/json-rpc-client';
import { IntentAppHost, LOCAL_APP_HOST_MACHINE, type AppHostAdmin } from './app-host';
import { AppsStateFileWriter, intentStateDir } from './apps-state-file';
import { pickOpenAppTarget } from './open-app-target';
import { readAppPackage } from './app-package';
import {
  discardAppPackage,
  installUploadedPackage,
  uploadAppPackage,
  type PackageRequest,
} from './app-package-install';

const logger = new Logger('IntentApps');
const CHANNELS = IPC_CHANNELS.INTENT_APPS;
const LIBRARY_EVENTS = ['app:installed', 'app:removed', 'app:approval-changed'] as const;
/** M3 events: only on a daemon with `intentAppsPrivileged: 1`. */
const PRIVILEGED_EVENTS = [
  'app:permission-request',
  'app:permission-resolved',
  'app:secret-requested',
  'app:secrets-changed',
] as const;
const APP_EVENTS: readonly string[] = [...LIBRARY_EVENTS, ...PRIVILEGED_EVENTS];

/** The Intent OS helper (intent-hq/intent-os): focuses an open app's window, else opens it. */
const INTENT_OS_APPS_HELPER = '/usr/lib/intent-os/apps';

/** The daemon's copy of the Labs switch: its agents get the intent-app skill only while it is on. */
const LAB_SETTING = 'labs.intentApps';

/** The library of one machine, as main follows it. */
interface Machine {
  backendId: string;
  host: IntentAppHost;
  state: IntentAppsState;
  /** `app.list` answered at least once with the Labs switch on. */
  loaded: boolean;
  subscriptionId: string | null;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
  /** The saved connection's name, for app window titles (remote machines). */
  label: string | null;
  iconCache: Map<string, string | null>;
  /** Package uploads this desktop app began on the machine and has not ended. */
  uploads: Set<string>;
  /** The machine reconnected: read the open app prompts again (M3). */
  promptSnapshotDue: boolean;
  /** The `labs.intentApps` value the machine's daemon holds, or null until read. */
  labSetting: boolean | null;
  /** The user turned the switch off and the daemon has not taken `false` yet. */
  disablePending: boolean;
}

let labEnabled = false;
let labLoaded: Promise<void> | null = null;
const machines = new Map<string, Machine>();
let stateFile: AppsStateFileWriter | null = null;
/** Open requests that came before the host was ready (cold start, early second instance). */
const pendingOpens: string[] = [];
let started = false;

const AppIdSchema = z.object({ appId: z.string().refine(isIntentAppId) });
const SetLabSchema = z.object({ enabled: z.boolean() });
const EmptySchema = z.object({}).optional();
const UploadSchema = z.object({ uploadId: z.string().min(1) });
const StringList = z.array(z.string().min(1)).max(64);
/** `grantedScopes` in the manifest shape (the daemon checks each value against the request). */
const GrantedScopesSchema = z
  .object({
    network: z
      .object({
        origins: StringList,
        methods: StringList.optional(),
        allowPrivateNet: z.boolean().optional(),
      })
      .strict()
      .optional(),
    exec: z
      .object({
        commands: StringList,
        allowShell: z.boolean().optional(),
        cwdMode: z.enum(['temp', 'approved-dirs', 'any']).optional(),
      })
      .strict()
      .optional(),
    fs: z.object({ read: StringList.optional(), write: StringList.optional() }).strict().optional(),
    secrets: z
      .object({
        names: StringList,
        bindings: z
          .record(z.string(), z.object({ origins: StringList, commands: StringList }).strict())
          .optional(),
      })
      .strict()
      .optional(),
    openExternal: z.object({ schemes: StringList }).strict().optional(),
  })
  .strict();
const ApproveSchema = z
  .object({
    appId: z.string().refine(isIntentAppId),
    bundleHash: z.string().min(1),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    features: z.array(z.enum(INTENT_APP_FEATURES as [string, ...string[]])),
    grantedScopes: GrantedScopesSchema.optional(),
    executionPolicy: z
      .object({ exec: z.enum(['auto', 'prompt-each-time']) })
      .strict()
      .optional(),
    riskAcknowledged: z.boolean().optional(),
    // A dry run: the daemon checks the proposed grant and answers its risk; nothing is stored.
    dryRun: z.boolean().optional(),
  })
  .strict();
/** `previewGrant` of a package dry run: a proposed grant with the `app.approve` rules. */
const PreviewGrantSchema = z
  .object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    features: z.array(z.enum(INTENT_APP_FEATURES as [string, ...string[]])),
    grantedScopes: GrantedScopesSchema.optional(),
    executionPolicy: z
      .object({ exec: z.enum(['auto', 'prompt-each-time']) })
      .strict()
      .optional(),
  })
  .strict();
/**
 * A package install (spec 12): `path` (a `.intentapp` / `.zip` file or a
 * folder on this computer) uploads it to the sender's machine and checks or
 * installs it; `uploadId` checks again or installs a package uploaded before.
 */
const InstallSchema = z
  .object({
    path: z.string().min(1).optional(),
    uploadId: z.string().min(1).optional(),
    replace: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    previewGrant: PreviewGrantSchema.optional(),
  })
  .refine((params) => (params.path === undefined) !== (params.uploadId === undefined));
const PickFolderSchema = z.object({ title: z.string().max(128).optional() }).optional();
const AuditListSchema = z.object({
  appId: z.string().refine(isIntentAppId),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** Partition key of a remote machine: short, stable and free of the connection id's characters. */
function machineKey(backendId: string): string {
  return createHash('sha256').update(backendId).digest('hex').slice(0, 16);
}

function admin(backendId: string): AppHostAdmin {
  return {
    // `app.readBundle` is a bulk transfer: on a remote transport it rides its own connection.
    request: (method, params, timeoutMs) =>
      requestRouted(
        getBackendClientForId(backendId),
        method,
        params,
        timeoutMs
          ? { timeoutMs }
          : method === 'app.readBundle'
            ? { timeoutMs: TRANSFER_REQUEST_TIMEOUT_MS }
            : undefined,
        backendId,
      ),
    ready: async () => {
      await getBackendClientForId(backendId).readHelloSnapshot();
    },
    // The same transport and credentials as the machine's administrator connection.
    createSocket: () => createBackendSocket(getBackendClientForId(backendId).getConfig()),
    privileged: async () =>
      capabilities(await getBackendClientForId(backendId).readHelloSnapshot())
        ?.intentAppsPrivileged === 1,
    hostBlockedPaths: async () => {
      // Only this computer's daemon shares our file system.
      if (backendId !== LOCAL_CONNECTION_ID) return null;
      const hello = await getBackendClientForId(backendId).readHelloSnapshot();
      if (capabilities(hello)?.intentAppsPrivileged !== 1) return null;
      return hostStatePaths();
    },
  };
}

/** This desktop app's state folders that hold tokens (at most 8, absolute). */
function hostStatePaths(): string[] {
  const paths = new Set<string>();
  for (const name of ['userData', 'sessionData'] as const) {
    try {
      const value = electronApp.getPath(name);
      if (value && path.isAbsolute(value)) paths.add(value);
    } catch {
      // Not set on this platform.
    }
  }
  return [...paths].slice(0, 8);
}

function machineFor(backendId: string): Machine {
  const existing = machines.get(backendId);
  if (existing) return existing;
  const local = backendId === LOCAL_CONNECTION_ID;
  const machine: Machine = {
    backendId,
    host: null as unknown as IntentAppHost,
    state: { ...INTENT_APPS_OFF_STATE },
    loaded: false,
    subscriptionId: null,
    refreshing: null,
    refreshAgain: false,
    label: null,
    iconCache: new Map(),
    uploads: new Set(),
    promptSnapshotDue: false,
    labSetting: null,
    disablePending: false,
  };
  machine.host = new IntentAppHost(
    admin(backendId),
    () => setState(machine, { ...machine.state, openAppIds: machine.host.openAppIds() }),
    undefined,
    local
      ? LOCAL_APP_HOST_MACHINE
      : { key: machineKey(backendId), label: () => machine.label ?? backendId },
    (appId, message) => {
      setState(machine, { ...machine.state, revokeFailure: { appId, message } });
      void refresh(machine);
    },
  );
  machine.host.registerIpc();
  machines.set(backendId, machine);
  return machine;
}

/** The machine of the sender's window (this computer for an unbound window). */
function senderMachine(event: IpcMainInvokeEvent): Machine {
  return machineFor(getBackendIdForWebContents(event.sender));
}

function toActionError(error: unknown): IntentAppsActionError {
  const data = (error as { data?: { code?: unknown } } | null)?.data;
  const rpcCode = (error as { rpcCode?: unknown } | null)?.rpcCode;
  const code =
    typeof data?.code === 'string'
      ? data.code
      : rpcCode === -32003
        ? 'forbidden'
        : rpcCode === -32601
          ? 'not-supported'
          : 'internal';
  const uploadId = (error as { uploadId?: unknown } | null)?.uploadId;
  return {
    code,
    message: error instanceof Error ? error.message : String(error),
    ...(typeof uploadId === 'string' ? { uploadId } : {}),
  };
}

async function action<T>(run: () => Promise<T>): Promise<IntentAppsActionResult<T>> {
  try {
    const result = await run();
    return { ok: true, result } as IntentAppsActionResult<T>;
  } catch (error) {
    return { ok: false, error: toActionError(error) };
  }
}

/** Push a machine's state to the renderers connected to that machine. */
function broadcast(machine: Machine): void {
  for (const window of getAppWindows()) {
    if (window.isDestroyed()) continue;
    for (const renderer of getRendererWebContents(window)) {
      if (renderer.isDestroyed()) continue;
      if (getBackendIdForWebContents(renderer) !== machine.backendId) continue;
      renderer.send(CHANNELS.CHANGED, machine.state);
    }
  }
}

function setState(machine: Machine, next: IntentAppsState): void {
  // Pushes and state-file writes only on a real change: with the Labs switch
  // off every refresh yields the same off state, so nothing happens.
  if (JSON.stringify(next) === JSON.stringify(machine.state)) return;
  machine.state = next;
  broadcast(machine);
  if (!stateFile || machine.backendId !== LOCAL_CONNECTION_ID) return;
  const write = labEnabled && next.supported ? stateFile.write(next.apps) : stateFile.clear();
  write.catch((error: Error) =>
    logger.warn('Could not write the Intent OS apps state file', { error: error.message }),
  );
}

function capabilities(hello: unknown): Record<string, unknown> | undefined {
  return (hello as { server?: { capabilities?: Record<string, unknown> } } | null)?.server
    ?.capabilities;
}

function isSupported(hello: unknown): boolean {
  return capabilities(hello)?.intentApps === 1;
}

async function readLabel(machine: Machine): Promise<void> {
  if (machine.backendId === LOCAL_CONNECTION_ID) return;
  try {
    const record = (await connectionsStore.list()).find((entry) => entry.id === machine.backendId);
    if (record?.label) machine.label = record.label;
  } catch {
    // The title falls back to the connection id.
  }
}

/** Write `enabled` to the machine's `labs.intentApps` when the daemon's copy differs. */
async function syncLabSetting(machine: Machine, enabled: boolean): Promise<boolean> {
  if (machine.labSetting === enabled) return true;
  try {
    const client = getBackendClientForId(machine.backendId);
    const current = await client.request<{ value?: unknown }>('settings.get', {
      path: LAB_SETTING,
    });
    if (current?.value !== enabled) {
      await client.request('settings.update', {
        changes: [{ path: LAB_SETTING, value: enabled }],
      });
    }
    machine.labSetting = enabled;
    return true;
  } catch (error) {
    logger.debug('Could not sync the Intent apps Labs setting', {
      backendId: machine.backendId,
      error: error instanceof Error ? error.message : String(error),
    });
    // An older or node-mode daemon has no such setting, and a guest cannot
    // write it: nothing to retry. Any other failure retries after a reconnect.
    const rpcCode = (error as { rpcCode?: unknown } | null)?.rpcCode;
    return rpcCode === -32602 || rpcCode === -32003;
  }
}

async function refreshNow(machine: Machine): Promise<void> {
  if (labEnabled) await syncLabSetting(machine, true);
  else if (machine.disablePending && (await syncLabSetting(machine, false)))
    machine.disablePending = false;
  const openAppIds = machine.host.openAppIds();
  if (!labEnabled) {
    machine.loaded = false;
    setState(machine, { ...INTENT_APPS_OFF_STATE, openAppIds });
    return;
  }
  try {
    const client = getBackendClientForId(machine.backendId);
    const hello = await client.readHelloSnapshot();
    if (!isSupported(hello)) {
      machine.loaded = false;
      setState(machine, { ...INTENT_APPS_OFF_STATE, labEnabled: true, openAppIds });
      return;
    }
    await readLabel(machine);
    if (!machine.subscriptionId) {
      const privileged = capabilities(hello)?.intentAppsPrivileged === 1;
      const result = await client.request<{ subscriptionId?: string }>('events.subscribe', {
        eventTypes: privileged ? [...APP_EVENTS] : [...LIBRARY_EVENTS],
      });
      machine.subscriptionId = result?.subscriptionId ?? null;
    }
    const { apps } = await client.request<{ apps: IntentApp[] }>('app.list', {});
    machine.loaded = true;
    const privileged = capabilities(hello)?.intentAppsPrivileged === 1;
    if (privileged) machine.host.reconcileSecretRequests(apps);
    if (machine.promptSnapshotDue) {
      machine.promptSnapshotDue = false;
      if (privileged && machine.host.openAppIds().length > 0) void readPendingPermissions(machine);
    }
    setState(machine, {
      labEnabled: true,
      supported: true,
      packages: capabilities(hello)?.intentAppPackages === 1,
      privileged,
      homeDir: machine.backendId === LOCAL_CONNECTION_ID ? os.homedir() : null,
      apps,
      openAppIds,
      error: null,
      // A revoke failure stays until that app is no longer approved.
      revokeFailure:
        machine.state.revokeFailure &&
        apps.some(
          (app) =>
            app.id === machine.state.revokeFailure?.appId && app.approval.status === 'approved',
        )
          ? machine.state.revokeFailure
          : null,
    });
  } catch (error) {
    if ((error as { rpcCode?: unknown } | null)?.rpcCode === -32003) {
      // A guest or host member connection: the library is owner-only, so there is none here.
      machine.loaded = false;
      setState(machine, { ...INTENT_APPS_OFF_STATE, labEnabled: true, openAppIds });
      return;
    }
    setState(machine, {
      ...machine.state,
      labEnabled: true,
      openAppIds,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Single-flight and coalesced per machine: a refresh during a refresh runs once more after it. */
function refresh(machine: Machine): Promise<void> {
  if (machine.refreshing) {
    machine.refreshAgain = true;
    return machine.refreshing;
  }
  machine.refreshing = (async () => {
    try {
      do {
        machine.refreshAgain = false;
        await refreshNow(machine);
      } while (machine.refreshAgain);
    } finally {
      machine.refreshing = null;
    }
  })();
  return machine.refreshing;
}

function refreshAll(): Promise<void> {
  return Promise.all([...machines.values()].map((machine) => refresh(machine))).then(() => {});
}

/** The open prompts after a reconnect (`app.pendingPermissions`): the snapshot replaces them. */
async function readPendingPermissions(machine: Machine): Promise<void> {
  try {
    const { requests } = await getBackendClientForId(machine.backendId).request<{
      requests: IntentAppPermissionRequest[];
    }>('app.pendingPermissions', {});
    machine.host.setPendingPermissions(Array.isArray(requests) ? requests : []);
  } catch (error) {
    logger.debug('Could not read the open app prompts', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** An M3 event for the machine's app windows (prompts, secret inputs, secrets-changed). */
function onPrivilegedEvent(machine: Machine, type: string, data: Record<string, unknown>): void {
  const appId = data.appId;
  if (!isIntentAppId(appId)) return;
  if (type === 'app:permission-request') {
    if (typeof data.requestId !== 'string' || !Array.isArray(data.options)) return;
    machine.host.onPermissionRequest(data as unknown as IntentAppPermissionRequest);
  } else if (type === 'app:permission-resolved') {
    if (typeof data.requestId === 'string')
      machine.host.onPermissionResolved(appId, data.requestId);
  } else if (type === 'app:secret-requested') {
    if (typeof data.requestId !== 'string' || typeof data.name !== 'string') return;
    machine.host.onSecretRequested({
      appId,
      requestId: data.requestId,
      name: data.name,
      reason: typeof data.reason === 'string' ? data.reason : null,
    });
  } else if (type === 'app:secrets-changed') {
    const names = Array.isArray(data.names)
      ? data.names.filter((name): name is string => typeof name === 'string')
      : [];
    machine.host.onSecretsChanged(appId, names);
    // `App.secrets` holds the provided state.
    void refresh(machine);
  }
}

function onNotification(backendId: string, notification: JsonRpcNotification): void {
  if (notification.method !== 'events.event') return;
  const machine = machines.get(backendId);
  if (!machine) return;
  const params = notification.params as {
    subscriptionId?: unknown;
    event?: { type?: unknown; data?: { appId?: unknown } };
  } | null;
  const type = params?.event?.type;
  if (typeof type !== 'string' || !APP_EVENTS.includes(type)) return;
  if (machine.subscriptionId && params?.subscriptionId !== machine.subscriptionId) return;
  if ((PRIVILEGED_EVENTS as readonly string[]).includes(type)) {
    const data = params?.event?.data;
    if (data && typeof data === 'object') {
      onPrivilegedEvent(machine, type, data as Record<string, unknown>);
    }
    return;
  }
  const appId = params?.event?.data?.appId;
  if (type === 'app:removed' && typeof appId === 'string') {
    void machine.host.clearAppStorage(appId);
  }
  void refresh(machine);
}

async function loadLab(): Promise<void> {
  try {
    labEnabled = (await getLocalPref<unknown>('intentAppsLabEnabled')) === true;
  } catch {
    labEnabled = false;
  }
}

function requireLab(): void {
  if (!labEnabled)
    throw Object.assign(new Error('Intent apps are off in Labs'), { data: { code: 'lab-off' } });
}

/**
 * Open from the open entry (`--open-app`, `intent://app/<id>`): on the machine
 * that `pickOpenAppTarget` picks. Before the host is ready, the request waits for it.
 */
export function requestOpenApp(appId: string): void {
  if (!isIntentAppId(appId)) return;
  if (!started || !labLoaded) {
    pendingOpens.push(appId);
    return;
  }
  void labLoaded.then(async () => {
    if (!labEnabled) {
      logger.info('Ignored an open-app request: Intent apps are off in Labs', { appId });
      return;
    }
    const target = pickOpenAppTarget(
      appId,
      [...machines.values()]
        .filter((machine) => machine.loaded)
        .map((machine) => ({
          backendId: machine.backendId,
          appIds: machine.state.apps.map((app) => app.id),
        })),
      getFocusedWindowBackendId(),
    );
    // Not in any library main has read: this computer's daemon answers (app-not-found).
    const backendId = target.kind === 'machine' ? target.backendId : LOCAL_CONNECTION_ID;
    if (target.kind === 'ambiguous') {
      logger.info('Ignored an open-app request: more than one machine has the app', {
        appId,
        machines: target.backendIds,
      });
      return;
    }
    try {
      await machineFor(backendId).host.openApp(appId);
    } catch (error) {
      logger.warn('Could not open an app', { appId, backendId, error: toActionError(error) });
    }
  });
}

/**
 * The library's Open: on Intent OS the helper opens this computer's apps, so an
 * open app's sway workspace gets focus the same way the top bar does it; else
 * the machine's host.
 */
async function openFromRenderer(machine: Machine, appId: string): Promise<void> {
  requireLab();
  if (
    machine.backendId === LOCAL_CONNECTION_ID &&
    isIntentOs() &&
    existsSync(INTENT_OS_APPS_HELPER)
  ) {
    const child = spawn(INTENT_OS_APPS_HELPER, ['open', appId], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', (error) => {
      logger.warn('The Intent OS apps helper failed; opening directly', { error: error.message });
      void machine.host.openApp(appId).catch(() => {});
    });
    child.unref();
    return;
  }
  await machine.host.openApp(appId);
}

async function readIcon(machine: Machine, appId: string): Promise<string | null> {
  const app = machine.state.apps.find((candidate) => candidate.id === appId);
  if (!app?.icon) return null;
  const key = `${appId}@${app.bundleHash}`;
  if (machine.iconCache.has(key)) return machine.iconCache.get(key) ?? null;
  try {
    const file = await machine.host.readBundle(appId, app.icon, app.bundleHash);
    const url = file.mimeType.startsWith('image/')
      ? `data:${file.mimeType};base64,${file.contentBase64}`
      : null;
    machine.iconCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * The native picker for a package: a `.intentapp` or `.zip` file, or a folder.
 * Only the macOS picker can choose files and folders at once, so elsewhere
 * the user picks the folder's `intent-app.json`, which stands for its folder.
 */
async function pickPackage(owner: BrowserWindow | null): Promise<{ path: string } | null> {
  const mac = process.platform === 'darwin';
  const result = await showOpenDialog(owner, {
    properties: mac ? ['openFile', 'openDirectory'] : ['openFile'],
    filters: [{ name: 'Intent app', extensions: ['intentapp', 'zip', 'json'] }], // i18n-ignore (file type name in the native picker)
  });
  const picked = result.canceled ? null : result.filePaths[0];
  if (!picked) return null;
  return { path: /(^|[\\/])intent-app\.json$/i.test(picked) ? path.dirname(picked) : picked };
}

/**
 * The native folder picker for a `$USER_PICK` entry of the install review. It
 * picks a folder on this computer, so it is for this computer's library only;
 * the daemon canonicalizes and checks the path at `app.approve`.
 */
async function pickFolder(
  owner: BrowserWindow | null,
  title: string | undefined,
): Promise<{ path: string } | null> {
  const result = await showOpenDialog(owner, {
    properties: ['openDirectory', 'createDirectory'],
    ...(title ? { title } : {}),
  });
  const picked = result.canceled ? null : result.filePaths[0];
  return picked ? { path: picked } : null;
}

/** Package upload requests: chunks of a remote machine ride its transfer connection. */
function packageRequest(machine: Machine): PackageRequest {
  return <T>(method: string, params: Record<string, unknown>) =>
    requestRouted<T>(
      getBackendClientForId(machine.backendId),
      method,
      params,
      method === 'app.install'
        ? { timeoutMs: 120_000 }
        : { timeoutMs: TRANSFER_REQUEST_TIMEOUT_MS },
      machine.backendId,
    );
}

/** A library request of the sender's machine; refreshes that library after a change. */
function libraryRequest<T>(
  event: IpcMainInvokeEvent,
  method: string,
  params: Record<string, unknown>,
  changesLibrary = true,
): Promise<IntentAppsActionResult<T>> {
  return action(async () => {
    requireLab();
    const machine = senderMachine(event);
    const result = await getBackendClientForId(machine.backendId).request<T>(method, params);
    if (changesLibrary) void refresh(machine);
    return result;
  });
}

export function setupIntentAppsIPC(): void {
  if (started) return;
  started = true;
  labLoaded = loadLab();
  const local = machineFor(LOCAL_CONNECTION_ID);
  if (isIntentOs()) {
    stateFile = new AppsStateFileWriter(intentStateDir(), async (app) => {
      if (!app.icon) return null;
      const file = await local.host.readBundle(app.id, app.icon, app.bundleHash);
      return Buffer.from(file.contentBase64, 'base64');
    });
  }

  ipcMain.handle(
    CHANNELS.GET_STATE,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        await labLoaded;
        const machine = senderMachine(event);
        // The first read of a machine starts to follow its library.
        if (labEnabled && !machine.loaded && !machine.state.labEnabled) await refresh(machine);
        else if (labEnabled ? machine.labSetting !== true : machine.disablePending)
          void refresh(machine);
        return machine.state;
      },
      CHANNELS.GET_STATE,
    ),
  );
  ipcMain.handle(
    CHANNELS.REFRESH,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        await labLoaded;
        const machine = senderMachine(event);
        await refresh(machine);
        return machine.state;
      },
      CHANNELS.REFRESH,
    ),
  );
  ipcMain.handle(
    CHANNELS.SET_LAB,
    createValidatedHandler(
      SetLabSchema,
      async (event, { enabled }) => {
        await labLoaded;
        await setLocalPref('intentAppsLabEnabled', enabled);
        labEnabled = enabled;
        logger.info('Intent apps (Labs) changed', { enabled });
        for (const machine of machines.values()) {
          // Read the daemon again: another desktop app may have changed it.
          machine.labSetting = null;
          machine.disablePending = !enabled;
          if (!enabled) machine.host.closeAll('closed');
        }
        const machine = senderMachine(event);
        await refreshAll();
        return machine.state;
      },
      CHANNELS.SET_LAB,
    ),
  );
  ipcMain.handle(
    CHANNELS.PICK_PACKAGE,
    createValidatedHandler(
      EmptySchema,
      async (event) => pickPackage(BrowserWindow.fromWebContents(event.sender)),
      CHANNELS.PICK_PACKAGE,
    ),
  );
  ipcMain.handle(
    CHANNELS.INSTALL,
    createValidatedHandler(
      InstallSchema,
      async (event, params) =>
        action(async () => {
          requireLab();
          const machine = senderMachine(event);
          if (!machine.state.packages) {
            throw Object.assign(new Error('This machine cannot install app packages'), {
              data: { code: 'not-supported' },
            });
          }
          const request = packageRequest(machine);
          let uploadId = params.uploadId;
          if (uploadId === undefined && params.path !== undefined) {
            uploadId = await uploadAppPackage(request, await readAppPackage(params.path));
            machine.uploads.add(uploadId);
          } else if (uploadId === undefined || !machine.uploads.has(uploadId)) {
            throw Object.assign(new Error('Unknown package upload'), {
              data: { code: 'upload-invalid' },
            });
          }
          try {
            const result = await installUploadedPackage(request, uploadId, params);
            if (!params.dryRun) {
              machine.uploads.delete(uploadId);
              void refresh(machine);
            }
            return { ...result, uploadId };
          } catch (error) {
            // A failed check keeps the upload: the renderer checks again or discards it.
            throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
              uploadId,
            });
          }
        }),
      CHANNELS.INSTALL,
    ),
  );
  ipcMain.handle(
    CHANNELS.DISCARD_PACKAGE,
    createValidatedHandler(
      UploadSchema,
      async (event, { uploadId }) => {
        const machine = senderMachine(event);
        if (!machine.uploads.delete(uploadId)) return { ok: true };
        await discardAppPackage(packageRequest(machine), uploadId);
        return { ok: true };
      },
      CHANNELS.DISCARD_PACKAGE,
    ),
  );
  ipcMain.handle(
    CHANNELS.APPROVE,
    createValidatedHandler(
      ApproveSchema,
      async (event, params) =>
        libraryRequest<{ app: IntentApp }>(event, 'app.approve', params, !params.dryRun),
      CHANNELS.APPROVE,
    ),
  );
  ipcMain.handle(
    CHANNELS.PICK_FOLDER,
    createValidatedHandler(
      PickFolderSchema,
      async (event, params) =>
        action(async () => {
          requireLab();
          // A folder of this computer means nothing to another machine's daemon.
          if (senderMachine(event).backendId !== LOCAL_CONNECTION_ID) {
            throw Object.assign(new Error('Folders can be chosen only for this computer'), {
              data: { code: 'not-supported' },
            });
          }
          return pickFolder(BrowserWindow.fromWebContents(event.sender), params?.title);
        }),
      CHANNELS.PICK_FOLDER,
    ),
  );
  ipcMain.handle(
    CHANNELS.AUDIT_LIST,
    createValidatedHandler(
      AuditListSchema,
      async (event, params) =>
        action(async () => {
          requireLab();
          const machine = senderMachine(event);
          return getBackendClientForId(machine.backendId).request<IntentAppAuditPage>(
            'app.audit.list',
            params,
          );
        }),
      CHANNELS.AUDIT_LIST,
    ),
  );
  ipcMain.handle(
    CHANNELS.REVOKE,
    createValidatedHandler(
      AppIdSchema,
      async (event, { appId }) => libraryRequest(event, 'app.revoke', { appId }),
      CHANNELS.REVOKE,
    ),
  );
  ipcMain.handle(
    CHANNELS.UNINSTALL,
    createValidatedHandler(
      AppIdSchema,
      async (event, { appId }) => libraryRequest(event, 'app.uninstall', { appId }),
      CHANNELS.UNINSTALL,
    ),
  );
  ipcMain.handle(
    CHANNELS.OPEN,
    createValidatedHandler(
      AppIdSchema,
      async (event, { appId }) => {
        return action(async () => {
          await labLoaded;
          await openFromRenderer(senderMachine(event), appId);
          return undefined;
        });
      },
      CHANNELS.OPEN,
    ),
  );
  ipcMain.handle(
    CHANNELS.CLOSE,
    createValidatedHandler(
      AppIdSchema,
      async (event, { appId }) =>
        action(async () => {
          await labLoaded;
          requireLab();
          senderMachine(event).host.closeApp(appId);
          return undefined;
        }),
      CHANNELS.CLOSE,
    ),
  );
  ipcMain.handle(
    CHANNELS.ICON,
    createValidatedHandler(
      AppIdSchema,
      async (event, { appId }) => {
        return readIcon(senderMachine(event), appId);
      },
      CHANNELS.ICON,
    ),
  );

  onAnyBackendNotification(onNotification);
  onAnyBackendReconnected((backendId) => {
    const machine = machines.get(backendId);
    if (!machine) return;
    machine.subscriptionId = null;
    // A restarted daemon may hold another copy of the Labs switch.
    machine.labSetting = null;
    // The refresh reads `app.pendingPermissions` again for the open windows.
    machine.promptSnapshotDue = true;
    void refresh(machine);
  });

  void labLoaded.then(async () => {
    // Off on Intent OS: drop apps an earlier session left in the bar's file.
    if (!labEnabled) void stateFile?.clear().catch(() => {});
    await refresh(local);
    for (const appId of pendingOpens.splice(0)) requestOpenApp(appId);
  });
}
