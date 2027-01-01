import { createAuthorizedIpcHandler } from '../../../main/ipc-authorization';
import {
  getStrictBackendBindingForWebContents,
  getWindowForWebContents,
} from '../../../main/window-backend';
import type { SharedDraft } from '../../../shared/types/chat-draft-sync';
import { createChatDraftBroker } from '../../../shared/chat-draft-broker';
import { DRAFT_SYNC_METHOD, DRAFT_SYNC_CHANGED } from '../../../shared/types/chat-draft-sync';
import { buildConfigForRecord, ConnectionSecretUnavailableError } from './connection-config';
import { CloudAccessError } from './cloud-tenant-socket';
import {
  cloudTenantRevoked,
  retryCloudTenant,
  listCloudTenantRecords,
  onCloudTenantsChanged,
  resolveCloudTenantDial,
} from './cloud-tenant-registry';
import { collectListPages } from '$shared/paged-list';
import type { BenchWorkspace } from '../../../shared/types/bench';
import type { MachineUsageReading, UsageStatsResult } from '../../../shared/types/usage-stats';
import { rankBenchWorkspaces } from './bench-recency';
import {
  invalidateSharedProviderDiscovery,
  isProviderDiscoveryInvalidatingEvent,
  requestSharedProviderDiscovery,
} from '../../../shared/provider-discovery-cache';
import { collaborationMachineName } from '../../../shared/collaboration-machine-name';
import { assertNormalAppOperation, isIsolatedTestBuild } from '../../../main/isolated-test-profile';
import { mainEvents } from '../../../main/main-events';
import { getAppWindows } from '../../../main/offscreen-window';
import { createNativeReviewFeed } from './native-review-feed';
import { registerNativeReviewHandlers } from './native-review-lifecycle';
/**
 * IPC bridge between the renderer's LiveAppClient and the main-process
 * JSON-RPC client for the intentd daemon.
 *
 * The renderer cannot open a UDS socket, so it reaches the daemon through these
 * channels:
 *   - `backend:request`   → forward a JSON-RPC request, return `{ ok, result }`
 *                           or `{ ok: false, error: { code, message, data } }`.
 *   - `backend:subscribe` → forward `events.subscribe`, return its result.
 *   - `backend:unsubscribe` → forward `events.unsubscribe`.
 *   - `backend:get-status` → current connection status.
 *   - `backend:spawn-sidecar` → spawn the app-managed sidecar on demand (the
 *     user chose the fallback in the daemon-loss UI, #439). Probes the socket
 *     first and never spawns alongside a live daemon; concurrent calls spawn
 *     at most once. Once mode flips to `sidecar` there is no mid-session
 *     auto-switching back — the JsonRpcClient target (socket path) is
 *     unchanged, so we simply stay connected to whatever serves the socket.
 * Daemon JSON-RPC notifications are sent to windows bound to that daemon on
 * `backend:notification`; connection-status changes use `backend:status`. The
 * status payload carries a `reconnected: true` marker on the successful
 * `connected` transition following an earlier drop, so renderer consumers can
 * replay `events.subscribe` calls and refresh coarse state without a relaunch
 * (RESUB-1). Main-process consumers observe the same signal directly via
 * `onBackendReconnected(handler)`.
 */
import { EventEmitter } from 'node:events';
import { app, BrowserWindow, ipcMain } from 'electron';
import { Logger } from '$shared/logger';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { isLoopbackHost } from '$shared/loopback-host';
import { extractLocalIps, extractTcAddress } from './daemon-route-info';
import { classifyStartupReply } from '$shared/daemon-startup';
import { cancelInflightHostExecStreamsForBackendSwitch } from '$shared/main/host-exec-stream';
import {
  AuthRejectedError,
  captureFingerprint,
  normalizeFingerprint as normalizeTransportFingerprint,
  PinMismatchError,
  resolveBackendConfig,
  testWssConnection,
  type BackendConnectionConfig,
  type HostCertMismatch,
} from './backend-connection';
import { detectDaemonMode, reportedDaemonMode } from './daemon-mode';
import { NODE_REFUSED_MARKER } from '$shared/types/pair-link';
import { devConsoleCapture } from '../../dev-console/main/dev-console-service';
import {
  JsonRpcClient,
  type ConnectionStatus,
  type JsonRpcNotification,
  type JsonRpcRetirement,
  type JsonRpcRetirementResult,
} from './json-rpc-client';
import {
  disposeTransferConnectionsForBackend,
  requestOverTransferConnection,
  shouldUseTransferConnection,
} from './transfer-connections';
import { JsonRpcError } from './json-rpc-errors';
import { registerRepositoryRouteHandlers } from './repository-route-lifecycle';
import { createRepositoryResourceFeed } from './repository-resource-feed';
import { createRepositoryCheckoutFeed } from './repository-checkout-feed';
import { registerRepositoryCheckoutHandlers } from './repository-checkout-lifecycle';
import { registerPrMonitorHandlers } from './pr-monitor-lifecycle';
import { REVIEW_MONITOR_HISTORY_METHODS } from '$shared/types/pr-monitor';
import { registerRepositoryResourceHandlers } from './repository-resource-lifecycle';
import { createRepositoryAuthorityFeed } from './repository-authority-feed';
import { createRepositorySelectionFeed } from './repository-selection-feed';
import { registerRepositorySelectionHandlers } from './repository-selection-lifecycle';
import {
  buildMainClientHelloParams,
  getOrCreateClientId,
  persistClientId,
  getClientHostIdentity,
  getLocalMachineName,
  setLocalHostIdentity,
} from './client-identity';
import {
  buildBackendStatusPayload,
  type BackendStatusPayload,
  type BackendStatusSnapshot,
  type BackendStatusSource,
  type BuildBackendStatusOptions,
  type DaemonUpdateMarker,
} from './backend-status-payload';
import { readPinnedVersion } from './intentd-version-pin';
import { updateDaemonToPin } from './exact-daemon-update';
import { getConnectionTunnel, setConnectionTunnel } from './connection-tunnel';
import {
  getLocalDaemonProtocolVersion,
  getSidecarRunLog,
  getSidecarStartupFailure,
  isSidecarStarting,
  onSidecarGaveUp,
  onSidecarStartingChanged,
  onSidecarStartupFailed,
  spawnSidecarOnDemand,
} from './intentd-sidecar';
import {
  getConnectionMode,
  getDaemonVersionInfo,
  getLocalUpdateSupported,
  getOrphanedSidecarInfo,
  setDaemonVersionInfo,
  setLocalUpdateSupported,
  setOrphanedSidecarInfo,
} from './connection-mode';
import { computeDaemonVersionRefresh } from './daemon-version-refresh';
import { daemonHelloBuildKey, extractDaemonHelloBuildInfo } from './daemon-hello-build-info';
import { detectOrphanedSidecar } from './intentd-orphan';
import { defaultKill, restartOrphanedSidecar } from './orphan-recovery';
import * as connectionsStore from './desktop-connections-store';
import * as guestSessionsStore from './guest-sessions-store';
import {
  authenticateInvitedCredential,
  inspectPairCredential,
  inspectPersonalCredential,
  invitedRole,
} from './invited-principal';
import { parsePrincipalSnapshot } from '../../../shared/types/principal';
import { captureCollaborationPolicy } from '../../collaboration-auth/main/collaboration-auth.ipc';
import type {
  GuestSessionsListResult,
  GuestWorkspaceRef,
  LeaveGuestSessionResult,
  LeaveGuestWorkspaceResult,
} from '../../../shared/types/guest-sessions';
import {
  initKeychainSyncLifecycle,
  isKeychainSyncEnabled,
  KEYCHAIN_SYNC_ENABLED_KEY,
  type KeychainSyncLifecycle,
} from './keychain-sync-lifecycle';
import { setLocalPref } from '../../../main/local-prefs';
import { normalizeFingerprint } from '$shared/backend-identity';
import {
  extractSelfPairingInfo,
  getStoredSelfFingerprint,
  isAutoPublishSuppressed,
  setAutoPublishSuppressed,
  setStoredSelfFingerprint,
  type SelfPairingInfo,
} from './self-publish';
import { registerBrowserExecReverseHandler } from '../../browser/main/browser-exec-reverse';
import {
  buildBackendsReport,
  registerBackendRelayHandler,
  sendBackendsReport,
  type LocalBackendFacts,
  type RelayDeps,
} from './assistant-backend-relay';
import { createSavedHostsSync } from './saved-hosts-sync';
import { openBackendWorkspace, readBackendWorkspaceCards } from './assistant-workspace-cards';
import {
  requestDesktopPermissions,
  requestLocalDesktopPermissions,
} from '../../desktop/main/desktop-permissions';
import { registerDesktopExecReverseHandler } from '../../desktop/main/desktop-exec-reverse';
import {
  LOCAL_CONNECTION_ID,
  isCloudConnectionId,
  isDetectedDeviceKind,
  type ConnectionAgentTarget,
  type ConnectionProviderSummary,
  type DaemonMode,
  type ConnectionRecord,
  type DetectedDeviceKind,
} from '../../../shared/types/connections';
import {
  extractEnabledProviderIds,
  extractHostArch,
  extractHostOs,
  extractInstalledProviders,
  onlyEnabledProviders,
} from './machine-host-facts';
import type {
  AddConnectionResult,
  CaptureFingerprintResult,
  ConnectionAuthRejectedEvent,
  ConnectionCertMismatchEvent,
  ConnectionCertWarningsEvent,
  ConnectionHostCertWarning,
  ConnectionProtocolMismatchEvent,
  ConnectionTunnelResult,
  ConnectionsChangedEvent,
  ConnectionsListResult,
  ForgetConnectionResult,
  KeychainSyncStateResult,
  OpenConnectionResult,
  PublishSelfResult,
  RefreshSelfResult,
  RotateConnectionSecretResult,
  SelfPublishedStateResult,
  TestConnectionResult,
  UnpublishSelfResult,
  UpdateConnectionResult,
  UpdateBackendResult,
} from '../../../shared/types/connections';
import { compareProtocolMajor } from './protocol-compat';
import {
  parseProtocolVersion,
  protocolVersionAtLeast,
  type ProtocolVersion,
} from '$shared/protocol-version';
import {
  ConnectionsAddSchema,
  ConnectionsCaptureFingerprintSchema,
  BenchMarkReadSchema,
  BenchRenameSchema,
  BenchSetLabelSchema,
  BenchWorkspacesSchema,
  MachineUsageSchema,
  ConnectionsForgetSchema,
  ConnectionsGetTunnelSchema,
  ConnectionsSetTunnelSchema,
  ConnectionsListSchema,
  GuestSessionsLeaveSchema,
  GuestSessionsLeaveWorkspaceSchema,
  GuestSessionsListSchema,
  ConnectionsOpenSchema,
  ConnectionsRotateSecretSchema,
  ConnectionsPublishSelfSchema,
  ConnectionsRefreshSelfSchema,
  ConnectionsSelfPublishedStateSchema,
  ConnectionsTestSchema,
  ConnectionsSyncGetStateSchema,
  ConnectionsSyncSetEnabledSchema,
  ConnectionsUnpublishSelfSchema,
  ConnectionsUpdateSchema,
  ConnectionsUpdateBackendSchema,
  ConnectionsOpenWorkspaceSchema,
  ConnectionsWorkspaceCardsSchema,
  PresenceReportSchema,
} from '../../../main/ipc-schemas';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { getBackendIdForWebContents, getFocusedWindowBackendId } from '../../../main/window';
import { getRendererWebContents, getShownRendererWebContents } from '../../../main/window-backend';
import { isMachineInUse, windowMachines } from '../../../main/frames';
import { PresenceAggregator } from './presence-aggregator';
import type { PresenceReportResult, PresenceUpdateResult } from '$shared/types/presence';

const logger = new Logger('Backend-IPC');
const BACKEND = IPC_CHANNELS.BACKEND;
const CONNECTIONS = IPC_CHANNELS.CONNECTIONS;
const GUEST_SESSIONS = IPC_CHANNELS.GUEST_SESSIONS;
const PRESENCE = IPC_CHANNELS.PRESENCE;

// Last daemon build identity logged per connection from a `client.hello`
// result (#3649): the handshake re-runs on every (re)connect, so dedupe on
// version+commit per connection id to log each connected daemon's build once
// instead of once per reconnect (a daemon upgrade logs again).
const lastLoggedDaemonBuildKeys = new Map<string, string>();
const connectedDaemonVersions = new Map<string, string>();
// Settings → Machines facts about each connected daemon's host: its platform
// (`host.status` os/arch) and its providers: installed (`host.providerDiscovery`)
// and enabled (`host.executionContext` enabledProviderIds). Keyed by connection
// id, cleared with `connectedDaemonVersions` whenever the connection leaves
// `connected`, and only surfaced on a connected row. `connectedProviders` is
// the surfaced list: installed providers that host has not disabled.
const connectedHostPlatforms = new Map<string, { os: string; arch: string | null }>();
const connectedInstalledProviders = new Map<string, ConnectionProviderSummary[]>();
const connectedEnabledProviderIds = new Map<string, string[]>();
// Per-connection read generation: a newer `host.executionContext` read (a
// reconnect or a `host:execution-context-changed` event) supersedes any
// earlier one still in flight, so a late stale reply never overwrites it.
const enabledProviderReadGenerations = new Map<string, number>();
const connectedProviders = new Map<string, ConnectionProviderSummary[]>();

function clearConnectedHostFacts(connectionId: string): void {
  connectedHostPlatforms.delete(connectionId);
  connectedInstalledProviders.delete(connectionId);
  connectedEnabledProviderIds.delete(connectionId);
  connectedProviders.delete(connectionId);
}

/** Recompute a connection's surfaced providers; true when they changed. */
function refreshConnectedProviders(connectionId: string): boolean {
  const providers = onlyEnabledProviders(
    connectedInstalledProviders.get(connectionId) ?? null,
    connectedEnabledProviderIds.get(connectionId) ?? null,
  );
  const previous = connectedProviders.get(connectionId);
  if (JSON.stringify(previous ?? null) === JSON.stringify(providers)) return false;
  if (providers) connectedProviders.set(connectionId, providers);
  else connectedProviders.delete(connectionId);
  return true;
}

/** Record a host platform capture; true when the surfaced value changed. */
function setConnectedHostPlatform(connectionId: string, result: unknown): boolean {
  const os = extractHostOs(result);
  const arch = os ? extractHostArch(result) : null;
  const previous = connectedHostPlatforms.get(connectionId);
  if ((previous?.os ?? null) === os && (previous?.arch ?? null) === arch) return false;
  if (os) connectedHostPlatforms.set(connectionId, { os, arch });
  else connectedHostPlatforms.delete(connectionId);
  return true;
}
// Each connected daemon's `client.hello` `protocolVersion`, keyed by
// connection id and cleared whenever that connection leaves `connected`, so
// feature gates (e.g. the `/tunnel` CREDIT frame) read the live daemon's
// version rather than a stale one after a reconnect or daemon upgrade. Parsed
// once when the hello answers; an absent or malformed version is not stored.
const connectedProtocolVersions = new Map<string, ProtocolVersion>();
// Whether the local client's hello has answered at least once this session:
// until then the sidecar's startup probe may seed the local version, after
// that the hello result is the only source (a null/absent hello stays null).
let localHelloObserved = false;
let localIdentityGeneration = 0;
let localCollaborationIdentitySupported = false;

/** Identity auth is local even while the requesting renderer uses a shared host. */
export function captureLocalIdentityConnection() {
  const client = getLocalBackendClient();
  const generation = localIdentityGeneration;
  return {
    supported: localCollaborationIdentitySupported,
    gitlabSupported: protocolVersionAtLeast(
      getConnectedDaemonProtocolVersion(LOCAL_CONNECTION_ID),
      10,
      8,
    ),
    current: () =>
      generation === localIdentityGeneration &&
      backendClients.get(LOCAL_CONNECTION_ID) === client &&
      client.getStatus() === 'connected',
    request: <T>(method: string, params: object) => client.request<T>(method, params),
  };
}

/**
 * The `client.hello` `protocolVersion` of the daemon currently connected
 * under `connectionId`, or `null` when unknown — not connected, disconnected
 * since, or the hello carried no version. The connected daemon's hello is the
 * only source for local and remote alike; the sidecar's startup probe
 * ({@link getLocalDaemonProtocolVersion}) only seeds the local id BEFORE the
 * first local hello of the session, never after a hello answered without one.
 */
export function getConnectedDaemonProtocolVersion(connectionId: string): ProtocolVersion | null {
  const captured = connectedProtocolVersions.get(connectionId);
  if (captured) return captured;
  if (connectionId === LOCAL_CONNECTION_ID && !localHelloObserved) {
    return parseProtocolVersion(getLocalDaemonProtocolVersion());
  }
  return null;
}

/**
 * #3649: log the connected daemon's build identity once at INFO so the log
 * file records which daemon build each connection talked to. Shared by every
 * pool member; `connectionId` disambiguates
 * which backend the line refers to and scopes the reconnect dedupe. The
 * BuildInfo category is pinned to INFO in logging-config.ts so the line
 * survives the packaged build's WARN default level.
 */
const buildInfoLogger = new Logger('BuildInfo');

function logDaemonHelloBuild(helloResult: unknown, connectionId: string): void {
  const helloBuild = extractDaemonHelloBuildInfo(helloResult);
  if (!helloBuild) {
    connectedDaemonVersions.delete(connectionId);
    return;
  }
  connectedDaemonVersions.set(connectionId, helloBuild.version);
  const key = daemonHelloBuildKey(helloBuild);
  if (lastLoggedDaemonBuildKeys.get(connectionId) === key) return;
  lastLoggedDaemonBuildKeys.set(connectionId, key);
  // i18n-ignore (developer log message)
  buildInfoLogger.info('Connected to intentd', {
    connectionId,
    version: helloBuild.version,
    buildCommit: helloBuild.buildCommit ?? 'unknown',
  });
}

/**
 * How long a successful `system.requestUpdate` keeps marking a backend's
 * `backend:status` payloads with `daemonUpdateDisconnectedAt` when no
 * reconnect completes the restart (sitter never restarted, socket never
 * dropped).
 */
export const DAEMON_UPDATE_PENDING_TTL_MS = 5 * 60_000;

// Backends with a user-requested daemon update in flight: `Date.now()` of the
// successful `system.requestUpdate`, keyed by backend id. Main is the only
// process that knows this for every window of a backend, so every
// `backend:status` payload for the id carries `daemonUpdateDisconnectedAt`
// once the client dropped and while the entry is fresh — the renderer shows
// an "updating" dialog instead of the connection-loss overlay when the sitter
// restarts the daemon.
const pendingDaemonUpdates = new Map<string, number>();
// Ids whose client reported a non-connected status since the request, with
// the `Date.now()` of that first drop: the next `connected` for such an id
// means the restart completed and the entry is dropped. A `connected` without
// a prior drop is not a completed restart.
const pendingDaemonUpdateDrops = new Map<string, number>();

function clearPendingDaemonUpdate(id: string): void {
  pendingDaemonUpdates.delete(id);
  pendingDaemonUpdateDrops.delete(id);
}

function isDaemonUpdatePending(id: string): boolean {
  const requestedAt = pendingDaemonUpdates.get(id);
  if (requestedAt === undefined) return false;
  if (Date.now() - requestedAt >= DAEMON_UPDATE_PENDING_TTL_MS) {
    clearPendingDaemonUpdate(id);
    return false;
  }
  return true;
}

/**
 * Marker fields to spread into a `backend:status` payload for `id`: empty
 * unless an update is pending AND the client has dropped since the request.
 */
function daemonUpdateMarker(id: string): DaemonUpdateMarker {
  if (!isDaemonUpdatePending(id)) return {};
  const disconnectedAt = pendingDaemonUpdateDrops.get(id);
  return disconnectedAt === undefined ? {} : { daemonUpdateDisconnectedAt: disconnectedAt };
}

/**
 * Track a status transition for a pending update: the first non-connected
 * status records the drop time, and a `connected` after a recorded drop
 * completes the restart and clears the entry (so that connected broadcast and
 * everything after it no longer carry the marker).
 */
function notePendingDaemonUpdateStatus(id: string, status: ConnectionStatus): void {
  if (!isDaemonUpdatePending(id)) return;
  if (status !== 'connected') {
    if (!pendingDaemonUpdateDrops.has(id)) pendingDaemonUpdateDrops.set(id, Date.now());
    return;
  }
  if (pendingDaemonUpdateDrops.has(id)) clearPendingDaemonUpdate(id);
}

/** @internal Test seam: forget every pending daemon update. */
export function __resetPendingDaemonUpdatesForTesting(): void {
  pendingDaemonUpdates.clear();
  pendingDaemonUpdateDrops.clear();
}

/** @internal Test seam: clear the per-connection daemon-build log dedupe. */
export function __resetDaemonBuildLogForTesting(): void {
  lastLoggedDaemonBuildKeys.clear();
  connectedDaemonVersions.clear();
  connectedProtocolVersions.clear();
  connectedHostPlatforms.clear();
  connectedInstalledProviders.clear();
  connectedEnabledProviderIds.clear();
  enabledProviderReadGenerations.clear();
  connectedProviders.clear();
  localHelloObserved = false;
}

/**
 * Capture a REMOTE backend's daemon version from its `client.hello` result
 * (`server.version`) and persist it on the connection record, following the
 * `setHostname` capture pattern. The handshake re-runs on every (re)connect,
 * so a daemon upgrade refreshes the stored value. Fire-and-forget/fail-soft
 * by design — a store write error must never disturb the handshake — and the
 * `connections:changed` broadcast fires only when the stored value actually
 * changed (the store dedupes the common every-reconnect same-version case).
 * Never called for the local entry: the `DaemonVersionInfo` path owns the
 * local daemon's version.
 */
function captureRemoteDaemonVersion(
  helloResult: unknown,
  connectionId: string,
  parent?: PoolOwner,
): void {
  const helloBuild = extractDaemonHelloBuildInfo(helloResult);
  if (!helloBuild) return;
  void poolWork('remote-version', parent, (owner) =>
    connectionsStore
      .setDaemonVersion(connectionId, helloBuild.version)
      .then((changed) => (changed ? broadcastConnectionsChangedOwned(owner) : undefined))
      .catch((error: unknown) => {
        recordPoolError(owner, error);
        logger.warn('Failed to capture remote daemon version', {
          connectionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }),
  );
}
const backendClients = new Map<string, JsonRpcClient>();
const draftBrokers = new WeakMap<
  JsonRpcClient,
  Promise<ReturnType<typeof createChatDraftBroker>>
>();
function retireDraftBroker(client: JsonRpcClient): void {
  const pending = draftBrokers.get(client);
  draftBrokers.delete(client);
  void pending?.then(
    (broker) => broker.dispose(),
    () => {},
  );
}
function draftBroker(backendId: string, client: JsonRpcClient, admit: () => boolean) {
  let pending = draftBrokers.get(client);
  if (!pending) {
    pending = (async () => {
      if (!admit()) throw new Error('draft-document-retired');
      const hello = await client.readHelloSnapshot();
      if (!admit()) throw new Error('draft-document-retired');
      const identity = await client.request('principal.me', {});
      if (!admit()) throw new Error('draft-document-retired');
      const principal = parsePrincipalSnapshot(hello, identity);
      if (!principal) throw new Error('draft-authority-unavailable');
      const provenance = JSON.stringify([backendId, principal.principal.id]);
      return createChatDraftBroker(
        provenance,
        {
          get: (workspaceId, agentId) =>
            client.request<{
              text: string;
              attachments?: SharedDraft['snapshot']['attachments'];
            } | null>('drafts.get', { workspaceId, agentId }),
          set: (workspaceId, agentId, text, attachments) =>
            client.request('drafts.set', { workspaceId, agentId, text, attachments }),
          clear: (workspaceId, agentId) => client.request('drafts.clear', { workspaceId, agentId }),
        },
        (draft) => {
          // One pooled client is one authenticated principal. Only explicitly bound,
          // live documents on that exact backend receive its private draft snapshots.
          flushPendingNotifications(backendId);
          for (const win of BrowserWindow.getAllWindows())
            for (const renderer of getRendererWebContents(win)) {
              const binding = getStrictBackendBindingForWebContents(renderer);
              if (
                !binding ||
                binding.backendId !== backendId ||
                backendClients.get(backendId) !== client
              )
                continue;
              if (!renderer.isDestroyed() && renderer.mainFrame === binding.frame)
                renderer.send(BACKEND.NOTIFICATION, { method: DRAFT_SYNC_CHANGED, params: draft });
            }
        },
        () =>
          backendClients.get(backendId) === client &&
          client.getStatus() === 'connected' &&
          draftBrokers.get(client) === pending,
        (error) =>
          logger.warn('Shared draft persistence failed', {
            error: error instanceof Error ? error.name : 'UnknownError',
          }),
      );
    })();
    draftBrokers.set(client, pending);
    void pending.catch(() => {
      if (draftBrokers.get(client) === pending) draftBrokers.delete(client);
    });
  }
  return pending;
}

const captureRegistrations = new Map<string, () => void>();
const sharedDraftRequest = createAuthorizedIpcHandler(
  BACKEND.REQUEST,
  async (
    event: Electron.IpcMainInvokeEvent,
    payload: { params?: unknown; localMachine?: boolean },
  ) => {
    try {
      const binding = getStrictBackendBindingForWebContents(event.sender);
      if (payload.localMachine === true || !binding || binding.frame !== event.senderFrame)
        throw new Error('draft-bound-route-required');
      const client = backendClients.get(binding.backendId);
      if (!client) throw new Error('draft-authority-unavailable');
      const currentDocument = () =>
        !event.sender.isDestroyed() &&
        getStrictBackendBindingForWebContents(event.sender) === binding &&
        event.senderFrame === binding.frame &&
        event.sender.mainFrame === binding.frame &&
        backendClients.get(binding.backendId) === client;
      const broker = await draftBroker(binding.backendId, client, currentDocument);
      if (!currentDocument()) throw new Error('draft-document-retired');
      const result = await broker.request(payload.params, {
        owner: binding,
        current: currentDocument,
      });
      if (!currentDocument()) throw new Error('draft-document-retired');
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  },
);
const backendClientConnects = new Map<string, Promise<JsonRpcClient>>();
/**
 * Per-id credential generation, bumped whenever the durable credential for
 * an id is replaced underneath the pool (guest re-join / sync replacement).
 * A client construction that read its config under an older generation is
 * stale before it finishes and rebuilds from the fresh record instead of
 * landing a superseded credential in the pool.
 */
const backendCredentialGenerations = new Map<string, number>();
let handlersRegistered = false;
const repositoryFeeds = new WeakMap<
  JsonRpcClient,
  ReturnType<typeof createRepositoryAuthorityFeed>
>();
const resourceFeeds = new WeakMap<JsonRpcClient, ReturnType<typeof createRepositoryResourceFeed>>();
const checkoutFeeds = new WeakMap<JsonRpcClient, ReturnType<typeof createRepositoryCheckoutFeed>>();
let checkoutRoutes: ReturnType<typeof registerRepositoryCheckoutHandlers> | undefined;
let prMonitorRoutes: ReturnType<typeof registerPrMonitorHandlers> | undefined;
let resourceRoutes: ReturnType<typeof registerRepositoryResourceHandlers> | undefined;
const selectionFeeds = new WeakMap<
  JsonRpcClient,
  ReturnType<typeof createRepositorySelectionFeed>
>();
let selectionRoutes: ReturnType<typeof registerRepositorySelectionHandlers> | undefined;
const nativeReviewFeeds = new WeakMap<JsonRpcClient, ReturnType<typeof createNativeReviewFeed>>();
let nativeReviewRoutes: ReturnType<typeof registerNativeReviewHandlers> | undefined;
let repositoryRoutes: ReturnType<typeof registerRepositoryRouteHandlers> | undefined;

type PoolObservation =
  | { phase: 'enrolled'; scope: symbol }
  | { phase: 'member'; scope: symbol; client: JsonRpcClient; generation: number }
  | {
      phase: 'owner-enter';
      scope: symbol;
      owner: object;
      parent?: object;
      kind: string;
      callback: boolean;
    }
  | { phase: 'owner-end'; scope: symbol; owner: object; state: 'fulfilled' | 'rejected' | 'thrown' }
  | {
      phase: 'status';
      scope: symbol;
      client: JsonRpcClient;
      owner?: object;
      site: string;
      promise: Promise<unknown>;
    }
  | {
      phase: 'member-retired';
      scope: symbol;
      client: JsonRpcClient;
      identity: JsonRpcRetirement['identity'];
      result: JsonRpcRetirementResult;
    };

interface PoolOwner {
  scope: PoolLifecycle;
  kind: string;
  parent?: PoolOwner;
  client?: JsonRpcClient;
  producer?: object;
  backendId?: string;
}
interface OriginalWorkFence {
  ready(): boolean;
  subscribeChanged(wake: () => void): () => void;
}
interface PoolRetirementResult {
  scope: symbol;
  ownersJoined: boolean;
  admissionSealed: boolean;
  outcome: JsonRpcRetirementResult['outcome'];
  clients: readonly JsonRpcRetirementResult[];
  excludedOwners: readonly string[];
  failures: readonly { kind: string; error: unknown }[];
}
interface PoolMember {
  id: string;
  ticket?: JsonRpcRetirement;
  finish?: Promise<JsonRpcRetirementResult>;
  retirement?: Promise<PoolRetirementResult>;
  fence?: OriginalWorkFence;
  disconnectJoined?: boolean;
}
interface PoolLifecycle {
  scope: symbol;
  phase: 'active' | 'stopping' | 'sealed' | 'finished';
  owners: Set<PoolOwner>;
  members: Map<JsonRpcClient, PoolMember>;
  retiringIds: Set<string>;
  listeners: Set<() => void>;
  failures: Array<{ kind: string; error: unknown }>;
  exclusions: Set<string>;
  generation: number;
  observer?: (event: PoolObservation) => void;
  observationFailures: number;
  fence?: OriginalWorkFence;
  retirement?: Promise<PoolRetirementResult>;
}
let poolLifecycle: PoolLifecycle | undefined;
let poolOwnershipStarted = false;

function poolChanged(scope = poolLifecycle): void {
  if (!scope) return;
  for (const wake of [...scope.listeners]) {
    try {
      wake();
    } catch (error) {
      scope.failures.push({ kind: 'observer', error });
    }
  }
}

/** Passive main-private evidence; observer failure never changes lifecycle decisions. */
function observePool(scope: PoolLifecycle | undefined, event: PoolObservation): void {
  if (!scope?.observer) return;
  try {
    scope.observer(event);
  } catch {
    scope.observationFailures++;
  }
}

function observeStatus<T>(
  client: JsonRpcClient,
  site: string,
  owner: object | undefined,
  invoke: () => Promise<T>,
): Promise<T> {
  const original = invoke();
  const scope = poolLifecycle;
  if (scope?.observer)
    observePool(scope, {
      phase: 'status',
      scope: scope.scope,
      client,
      owner,
      site,
      promise: original,
    });
  return original;
}

function observeHealth(invoke: (owner?: object) => Promise<void>): Promise<void> {
  const scope = poolLifecycle;
  if (!scope?.observer) return invoke();
  const owner = {};
  observePool(scope, {
    phase: 'owner-enter',
    scope: scope.scope,
    owner,
    kind: 'healthCheck',
    callback: true,
  });
  let original: Promise<void>;
  try {
    original = invoke(owner);
  } catch (error) {
    observePool(scope, { phase: 'owner-end', scope: scope.scope, owner, state: 'thrown' });
    throw error;
  }
  void original.then(
    () => observePool(scope, { phase: 'owner-end', scope: scope.scope, owner, state: 'fulfilled' }),
    () => observePool(scope, { phase: 'owner-end', scope: scope.scope, owner, state: 'rejected' }),
  );
  return original;
}

function observeMemberRetirement(
  scope: PoolLifecycle,
  client: JsonRpcClient,
  ticket: JsonRpcRetirement,
  sealed: ReturnType<JsonRpcRetirement['seal']>,
): Promise<JsonRpcRetirementResult> {
  const original = sealed.finish();
  if (scope.observer)
    void original.then(
      (result) =>
        observePool(scope, {
          phase: 'member-retired',
          scope: scope.scope,
          client,
          identity: ticket.identity,
          result,
        }),
      () => {},
    );
  return original;
}

/** Explicit original parents, never an ambient owner spanning an await. */
function poolWork<T>(
  kind: string,
  parent: PoolOwner | undefined,
  invoke: (owner?: PoolOwner) => T,
  originalCallback?: JsonRpcClient,
  callbackParent?: object,
): T {
  const scope = poolLifecycle;
  if (!scope) return invoke();
  if (
    (parent && (parent.scope !== scope || !scope.owners.has(parent))) ||
    (scope.phase !== 'active' &&
      !parent &&
      !(scope.phase === 'stopping' && originalCallback && scope.members.has(originalCallback)))
  ) {
    const error = new Error('Unowned pool work after retirement began');
    scope.failures.push({ kind: 'late', error });
    if (kind === 'getLocalBackendClient') throw error;
    const rejected = Promise.reject(error);
    void rejected.catch(() => {});
    poolChanged(scope);
    return rejected as T;
  }
  const owner: PoolOwner = { scope, kind, parent };
  if (originalCallback) {
    owner.client = originalCallback;
    owner.producer = originalCallback.beginOriginalProducer(callbackParent);
  }
  scope.owners.add(owner);
  observePool(scope, {
    phase: 'owner-enter',
    scope: scope.scope,
    owner,
    parent,
    kind,
    callback: false,
  });
  const done = (failure?: { error: unknown }, thrown = false) => {
    observePool(scope, {
      phase: 'owner-end',
      scope: scope.scope,
      owner,
      state: failure ? (thrown ? 'thrown' : 'rejected') : 'fulfilled',
    });
    if (failure) scope.failures.push({ kind: 'original', error: failure.error });
    owner.client?.finishOriginalProducer(owner.producer);
    scope.owners.delete(owner);
    poolChanged(scope);
  };
  let value: T;
  try {
    value = invoke(owner);
  } catch (error) {
    done({ error }, true);
    throw error;
  }
  if (value instanceof Promise)
    void value.then(
      () => done(),
      (error: unknown) => done({ error }),
    );
  else done();
  return value;
}

function recordPoolError(owner: PoolOwner | undefined, error: unknown): void {
  owner?.scope.failures.push({ kind: 'original', error });
}

function poolAuxiliary(kind: string): void {
  const scope = poolLifecycle;
  if (!scope) return;
  scope.exclusions.add(kind);
  if (scope.phase === 'sealed' || scope.phase === 'finished') {
    const error = new Error('Auxiliary pool work after admission sealed');
    scope.failures.push({ kind: 'auxiliary', error });
    poolChanged(scope);
    throw error;
  }
  poolChanged(scope);
}

function poolClient(owner: PoolOwner | undefined, client: JsonRpcClient): JsonRpcClient {
  if (owner) {
    if (owner.client && owner.client !== client) {
      owner.scope.failures.push({
        kind: 'foreign-client',
        error: new Error('Original pool client changed'),
      });
      throw new Error('Original pool client changed');
    }
    if (!owner.client) {
      const ancestor = owner.parent;
      owner.producer = client.beginOriginalProducer(
        ancestor?.client === client ? ancestor.producer : undefined,
      );
    }
    owner.client = client;
  }
  return client;
}

function poolRequest<T = unknown>(
  owner: PoolOwner | undefined,
  client: JsonRpcClient,
  ...args: [method: string, params?: unknown, options?: { timeoutMs?: number }]
): Promise<T> {
  poolClient(owner, client);
  return Reflect.apply(
    client.request,
    client,
    owner?.producer ? [args[0], args[1], args[2], owner.producer] : args,
  ) as Promise<T>;
}

function finishPoolMember(
  scope: PoolLifecycle,
  client: JsonRpcClient,
  member: PoolMember,
  sealed: ReturnType<JsonRpcRetirement['seal']>,
): Promise<JsonRpcRetirementResult> {
  return (member.finish ??= observeMemberRetirement(scope, client, member.ticket!, sealed));
}

/** Captures one real member; global retirement still owns the independent all-member barrier. */
function retireOriginalMember(
  scope: PoolLifecycle,
  client: JsonRpcClient,
  fence: OriginalWorkFence,
): Promise<PoolRetirementResult> {
  const member = scope.members.get(client);
  const refuse = (message: string): never => {
    const error = new Error(message);
    scope.failures.push({ kind: 'late', error });
    poolChanged(scope);
    throw error;
  };
  if (
    !member ||
    (!member.retirement && (scope.phase !== 'active' || backendClients.get(member.id) !== client))
  )
    // i18n-ignore: private lifecycle invariant, never rendered.
    return refuse('Original member is not admitted');
  if (member.retirement) {
    // i18n-ignore: private lifecycle invariant, never rendered.
    if (member.fence !== fence) refuse('Original member fence changed');
    return member.retirement;
  }
  member.fence = fence;
  member.disconnectJoined = false;
  scope.retiringIds.add(member.id);
  let resolve!: (result: PoolRetirementResult) => void;
  let reject!: (error: unknown) => void;
  member.retirement = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  member.ticket = client.beginMemberRetirement();
  const ticket = member.ticket;
  let prepared = false,
    checking = false,
    finishing = false;
  const unsubscribers: Array<() => void> = [];
  const leave = () => {
    scope.listeners.delete(wake);
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
  const belongs = (owner: PoolOwner): boolean =>
    owner.client === client ||
    owner.backendId === member.id ||
    !!(owner.parent && belongs(owner.parent));
  const wake = () => {
    if (!prepared || checking || finishing) return;
    checking = true;
    try {
      if (
        [...scope.owners].some(belongs) ||
        !fence.ready() ||
        !member.disconnectJoined ||
        !ticket.isDrained()
      )
        return;
      for (const kind of ticket.excludedOwners()) scope.exclusions.add(kind);
      if (scope.exclusions.size) throw new Error('Original member has unjoined auxiliary owners');
      // A global stop takes over sealing; never close this member ahead of its all-member barrier.
      if (scope.phase !== 'active' && !member.finish) return;
      if (backendClients.get(member.id) === client) {
        flushPendingNotifications(member.id);
        backendClients.delete(member.id);
      }
      const original = member.finish ?? finishPoolMember(scope, client, member, ticket.seal());
      finishing = true;
      void original.then(
        (result) => {
          leave();
          const failures = [...scope.failures, ...ticket.failures()];
          const outcome =
            result.outcome !== 'clean'
              ? result.outcome
              : failures.some((f) => f.kind !== 'original')
                ? 'ownership-fault'
                : failures.length
                  ? 'original-failure'
                  : 'clean';
          if (outcome === 'clean' && scope.phase === 'active') scope.retiringIds.delete(member.id);
          resolve(
            Object.freeze({
              scope: scope.scope,
              ownersJoined: true,
              admissionSealed: true,
              outcome,
              clients: [result],
              excludedOwners: [...scope.exclusions],
              failures,
            }),
          );
          poolChanged(scope);
        },
        (error) => {
          leave();
          reject(error);
        },
      );
    } catch (error) {
      leave();
      scope.failures.push({ kind: 'retirement', error });
      reject(error);
    } finally {
      checking = false;
    }
  };
  try {
    repositoryRoutes?.retireBackend(member.id);
    resourceRoutes?.retireBackend(member.id);
    prMonitorRoutes?.retireBackend(member.id);
    checkoutRoutes?.retireBackend(member.id);
    selectionRoutes?.retireBackend(member.id);
    nativeReviewRoutes?.retireBackend(member.id);
    // Original disconnect side effects run once while the transport and admitted releases remain alive.
    invitedConnectionGuards.delete(member.id);
    if (member.id === LOCAL_CONNECTION_ID) {
      localIdentityGeneration++;
      localCollaborationIdentitySupported = false;
    }
    connectedDaemonVersions.delete(member.id);
    connectedProtocolVersions.delete(member.id);
    clearConnectedHostFacts(member.id);
    clearPendingDaemonUpdate(member.id);
    clearBackendFailureState(member.id);
    disposeTransferConnectionsForBackend(member.id);
    const cancelled = cancelInflightHostExecStreamsForBackendSwitch(client);
    void cancelled.then(
      () => {
        member.disconnectJoined = true;
        wake();
        poolChanged(scope);
      },
      (error: unknown) => {
        scope.failures.push({ kind: 'original', error });
        member.disconnectJoined = true;
        wake();
        poolChanged(scope);
      },
    );
    mainEvents.emit('backend-client-disconnected', client);
    repositoryFeeds.get(client)?.dispose();
    resourceFeeds.get(client)?.dispose();
    checkoutFeeds.get(client)?.dispose();
    selectionFeeds.get(client)?.dispose();
    nativeReviewFeeds.get(client)?.dispose();
    scope.listeners.add(wake);
    unsubscribers.push(ticket.subscribeChanged(wake), fence.subscribeChanged(wake));
    prepared = true;
    wake();
  } catch (error) {
    leave();
    scope.failures.push({ kind: 'retirement', error });
    reject(error);
  }
  return member.retirement;
}

/** Enroll before handlers or allocation. This joins only the declared main pool owners. */
export function enrollBackendClientLifecycle(observer?: (event: PoolObservation) => void) {
  if (
    poolLifecycle ||
    poolOwnershipStarted ||
    handlersRegistered ||
    backendClients.size ||
    backendClientConnects.size
  )
    throw new Error('Pool lifecycle requires an unowned empty pool');
  const scope: PoolLifecycle = {
    scope: Symbol('backend-pool'),
    phase: 'active',
    owners: new Set(),
    members: new Map(),
    retiringIds: new Set(),
    listeners: new Set(),
    failures: [],
    exclusions: new Set(),
    generation: 0,
    observer,
    observationFailures: 0,
  };
  poolLifecycle = scope;
  observePool(scope, { phase: 'enrolled', scope: scope.scope });
  return Object.freeze({
    scope: scope.scope,
    observationFailures: () => scope.observationFailures,
    admissionOpen: () => scope.phase === 'active',
    retireMember: (client: JsonRpcClient, fence: OriginalWorkFence) =>
      retireOriginalMember(scope, client, fence),
    retire(fence: OriginalWorkFence): Promise<PoolRetirementResult> {
      if (scope.retirement) {
        if (scope.fence !== fence) throw new Error('Original retirement fence changed');
        return scope.retirement;
      }
      scope.fence = fence;
      let resolve!: (value: PoolRetirementResult) => void;
      let reject!: (error: unknown) => void;
      scope.retirement = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      scope.phase = 'stopping';
      const unsubscribers: Array<() => void> = [];
      let checking = false;
      let prepared = false;
      const wake = () => {
        if (!prepared || checking || scope.phase !== 'stopping') return;
        checking = true;
        try {
          for (const [client, member] of scope.members) {
            if (!member.ticket) {
              member.ticket = client.beginRetirement();
              unsubscribers.push(member.ticket.subscribeChanged(wake));
            }
          }
          if (
            scope.owners.size ||
            !fence.ready() ||
            [...scope.members.values()].some(
              (m) => m.disconnectJoined === false || (m.fence && !m.fence.ready()),
            ) ||
            [...scope.members.values()].some((m) => !m.ticket!.isDrained())
          )
            return;
          for (const member of scope.members.values())
            for (const kind of member.ticket!.excludedOwners()) scope.exclusions.add(kind);
          if (scope.exclusions.size)
            throw new Error('Unjoined auxiliary pool owners: ' + [...scope.exclusions].join(','));
          // No await, dispatch or teardown between the final fence and ALL admission seals.
          scope.phase = 'sealed';
          const sealed = [...scope.members].map(([client, m]) => ({
            client,
            ticket: m.ticket!,
            sealed: m.ticket!.seal(),
          }));
          for (const [client, member] of scope.members) {
            if (backendClients.get(member.id) === client) {
              flushPendingNotifications(member.id);
              backendClients.delete(member.id);
            }
            connectedProtocolVersions.delete(member.id);
            clearBackendFailureState(member.id);
          }
          void Promise.all(
            sealed.map(({ client, sealed }) =>
              finishPoolMember(scope, client, scope.members.get(client)!, sealed),
            ),
          ).then((clients) => {
            poolChanged(scope);
            scope.phase = 'finished';
            poolChanged(scope);
            for (const unsubscribe of unsubscribers) unsubscribe();
            scope.listeners.delete(wake);
            const failed = clients.find((client) => client.outcome !== 'clean');
            const finalClientFailures = [...scope.members.values()].flatMap((m) =>
              m.ticket!.failures(),
            );
            const forced = finalClientFailures.some((f) => f.kind === 'forced');
            const ownershipFault =
              scope.exclusions.size > 0 ||
              scope.failures.some((f) => f.kind !== 'original') ||
              finalClientFailures.some((f) => ['late', 'unknown', 'close'].includes(f.kind));
            resolve(
              Object.freeze({
                scope: scope.scope,
                ownersJoined: scope.exclusions.size === 0,
                admissionSealed: true,
                outcome: forced
                  ? 'forced'
                  : ownershipFault
                    ? 'ownership-fault'
                    : scope.failures.length
                      ? 'original-failure'
                      : (failed?.outcome ?? 'clean'),
                clients,
                excludedOwners: [...scope.exclusions],
                failures: [...scope.failures, ...finalClientFailures],
              }),
            );
          }, reject);
        } catch (error) {
          scope.failures.push({ kind: 'retirement', error });
          for (const unsubscribe of unsubscribers) unsubscribe();
          scope.listeners.delete(wake);
          reject(error);
        } finally {
          checking = false;
        }
      };
      // Stop autonomous client work synchronously before route disposal can issue releases.
      for (const [client, member] of scope.members) {
        member.ticket = client.beginRetirement();
        unsubscribers.push(member.ticket.subscribeChanged(wake));
        if (member.fence) unsubscribers.push(member.fence.subscribeChanged(wake));
      }
      try {
        keychainSyncLifecycle?.dispose();
        if (process.platform === 'darwin') poolAuxiliary('keychain-engine');
        repositoryRoutes?.dispose();
        resourceRoutes?.dispose();
        prMonitorRoutes?.dispose();
        checkoutRoutes?.dispose();
        selectionRoutes?.dispose();
        nativeReviewRoutes?.dispose();
        for (const client of scope.members.keys()) {
          repositoryFeeds.get(client)?.dispose();
          resourceFeeds.get(client)?.dispose();
          checkoutFeeds.get(client)?.dispose();
          selectionFeeds.get(client)?.dispose();
          nativeReviewFeeds.get(client)?.dispose();
        }
        scope.listeners.add(wake);
        unsubscribers.push(fence.subscribeChanged(wake));
        prepared = true;
        wake();
      } catch (error) {
        scope.failures.push({ kind: 'retirement', error });
        reject(error);
      }
      return scope.retirement;
    },
  });
}

/**
 * Lazily-read intentd.version pin, injected into every transport payload so
 * the renderer can compare the connected daemon's version against the pin in
 * any connection mode. Cached: the pin file cannot change while running.
 */
let pinnedVersionCache: string | null | undefined;
function getPinnedVersion(): string | null {
  if (pinnedVersionCache === undefined) {
    pinnedVersionCache = readPinnedVersion({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
    });
  }
  return pinnedVersionCache;
}

/**
 * Stable/persistent reconnect forwarder (T8). Main-process services
 * (terminal registry, notification.service,
 * app-settings, ACP terminal) attach their reconnect/resubscribe handlers via
 * {@link onBackendReconnected} exactly ONCE at registration time. Historically
 * those handlers were attached directly to the live JsonRpcClient instance — so
 * after a client swap (e.g. an active re-pair via `connections:add`) disposed
 * that client and built a new one, the handlers were stranded on the dead
 * client and never re-attached, and a later daemon reconnect would silently
 * fail to replay their subscriptions.
 *
 * The forwarder is a single long-lived emitter that outlives every client swap.
 * Each freshly constructed client's `reconnected` event is piped into it, and
 * a client rebuild emits one `reconnected` through it right after building
 * the new client so registered services re-subscribe against the new target
 * (a fresh client's FIRST connect is a plain `connected`, not a `reconnected`,
 * so without this nudge the swap would not trigger a resubscribe).
 */
const backendReconnectForwarder = new EventEmitter();
// One listener per main-process service; the default cap of 10 is comfortable
// today but raise the ceiling so adding services never trips a false leak warn.
backendReconnectForwarder.setMaxListeners(50);

/**
 * Stable/persistent notification forwarder (T9). Same rationale as
 * {@link backendReconnectForwarder}, applied to the daemon `notification`
 * stream: long-lived main-process services (terminal registry,
 * notification.service, app-settings, ACP terminal)
 * attach their notification listener exactly ONCE via
 * {@link onBackendNotification}. Historically each attached directly to the
 * live JsonRpcClient instance, so after a client swap disposed that
 * client the listener was stranded on the dead client — every daemon
 * `events.event` on the new client (terminal output/exit, script state/output,
 * `agent:idle`, `settings:changed`) was silently dropped for the rest of the
 * session. The forwarder outlives every client swap; each freshly built
 * client's `notification` event is piped into it.
 */
const backendNotificationForwarder = new EventEmitter();
backendNotificationForwarder.setMaxListeners(50);

/**
 * Stable/persistent status forwarder (T9). Mirrors
 * {@link backendNotificationForwarder} for the `status` stream that the
 * app-settings / notification.service `armStatusRetry` connect-retry hooks
 * need: a `status` listener attached to the live client would be stranded by a
 * client swap, so it registers here instead and observes the new client's
 * transitions.
 */
const backendStatusForwarder = new EventEmitter();
backendStatusForwarder.setMaxListeners(50);

// Keep the renderer's per-connection connectivity view (`connectedIds` on the
// connections list payload) current: any client's connected/disconnected
// transition re-broadcasts `connections:changed`. Both the primary and every
// pool member pipe `status` through this stable forwarder, so one listener
// covers all clients across swaps. 'connecting' is skipped — connectivity has
// not changed yet at that point (still disconnected).
backendStatusForwarder.on('status', (_id: string, status: ConnectionStatus) => {
  if (poolLifecycle && poolLifecycle.phase !== 'active') return;
  if (status === 'connecting') return;
  void broadcastConnectionsChanged().catch(() => {});
});

/**
 * One-shot guards so a pinned-cert mismatch surfaces a single failure event per
 * client — the reconnect loop re-raises {@link PinMismatchError} on every retry
 * against an unchanged cert, but the renderer only needs one blocking modal.
 * Keyed by connection id so each pooled backend (and the primary) tracks its
 * own guard; an id's entry is cleared whenever a fresh client for that id is
 * constructed (see {@link clearBackendFailureState}).
 */
const certMismatchNotifiedIds = new Set<string>();

/**
 * One-shot guards so a WSS auth rejection (HTTP 401/403) surfaces a single
 * failure event per client — the reconnect loop re-raises
 * {@link AuthRejectedError} on every retry against an unchanged token, but the
 * renderer only needs one notice. Keyed by connection id (parallels
 * {@link certMismatchNotifiedIds}).
 */
const authRejectedNotifiedIds = new Set<string>();

/**
 * The LOCAL intentd's `protocolVersion`, learned from the `client.hello`
 * handshake against the local pooled client. Used as the baseline for the
 * protocol-compatibility check for every remote backend (T15). `null` until
 * the first local handshake resolves.
 *
 * This is only ONE of two baseline sources: it is populated by the disposable
 * local pooled client, so a remote handshake landing before the local hello
 * resolves would find it `null`. The stable fallback is the sidecar manager's
 * startup handshake probe ({@link getLocalDaemonProtocolVersion}), which
 * survives client disposal — see {@link resolveLocalProtocolBaseline}
 * (cloudlands-fe#823).
 */
let localProtocolVersion: string | null = null;

/**
 * One-shot guards so a remote's protocol mismatch surfaces a single non-blocking
 * warning per client — the reconnect loop re-runs `client.hello` on every
 * retry, but the renderer only needs one notice. Keyed by connection id; an
 * id's entry is cleared whenever a fresh client for that id is constructed
 * (parallels {@link certMismatchNotifiedIds}).
 */
const protocolMismatchNotifiedIds = new Set<string>();

/**
 * Sticky protocol-mismatch per backend connection id (no entry when that
 * backend matches local or is local). Persisted here in main and replayed on
 * {@link listConnections} so a renderer that registered its
 * `connections:protocol-mismatch` listener AFTER the one-shot broadcast fired
 * still surfaces the advisory modal + menu warning (cloudlands-fe#823).
 *
 * A window can be created after its backend's handshake already fired —
 * a fast remote can broadcast the mismatch before the new renderer subscribes,
 * so the one-shot event alone is lossy. This latched copy closes that race.
 * An id's entry is cleared whenever a fresh client for that id is constructed
 * (see {@link clearBackendFailureState}) — the next `client.hello` re-detects
 * a mismatch for a mismatching remote and latches nothing for a matching/local
 * backend.
 */
const protocolMismatchById = new Map<string, ConnectionProtocolMismatchEvent>();

/**
 * Sticky auth-rejection per backend connection id (no entry when that
 * backend's auth is good or it is local). Persisted here in main and replayed
 * on {@link listConnections} so a renderer/window created or reloaded AFTER the
 * one-shot `connections:auth-rejected` broadcast fired (including the boot
 * path) still surfaces the actionable "authentication rejected" state —
 * exactly the {@link protocolMismatchById} pattern. An id's entry is cleared
 * whenever a fresh client for that id is constructed (a re-pair
 * builds a new client whose own connect re-detects any rejection).
 */
const authRejectedById = new Map<string, ConnectionAuthRejectedEvent>();

/**
 * Sticky cert-mismatch per backend connection id (no entry when that backend's
 * pinned cert matches or it is local). Persisted here in main and replayed on
 * {@link listConnections} so a renderer/window created AFTER the one-shot
 * `connections:cert-mismatch` broadcast fired still surfaces the blocking
 * trust warning — exactly the {@link authRejectedById} pattern. Critical for
 * the boot-wide restore: pooled clients start before any of their windows
 * exist, so a changed cert detected then would otherwise never be seen. An
 * id's entry is cleared whenever a fresh client for that id is constructed
 * (a re-pair builds a new client whose own connect re-detects a
 * still-changed cert).
 */
const certMismatchById = new Map<string, ConnectionCertMismatchEvent>();

/**
 * Sticky NON-FATAL per-host cert warnings per backend connection id, keyed by
 * host inside (latest fingerprint per host, accumulated across reconnect
 * attempts). The multi-host connection race (#1746) can succeed through one
 * candidate host while another presents a mismatching pinned cert — each such
 * observation is recorded here and broadcast as `connections:cert-warnings`,
 * and the aggregate is replayed on {@link listConnections} so a renderer
 * created after the broadcast still surfaces it (the {@link certMismatchById}
 * pattern, but informative rather than blocking). An id's entry is cleared
 * whenever a fresh client for that id is constructed (see
 * {@link clearBackendFailureState}).
 */
const certWarningsById = new Map<string, Map<string, ConnectionHostCertWarning>>();

/**
 * Handle for the keychain-sync lifecycle (T3), set once in
 * {@link registerBackendHandlers}. The T4 settings IPC reads its last-known
 * availability status and requests an immediate reconcile on enable.
 */
let keychainSyncLifecycle: KeychainSyncLifecycle | null = null;

/**
 * Window seam for backend open/forget flows. Injectable so orchestration unit
 * tests never pull in the Electron window module.
 */
interface BackendWindowHooks {
  openInWindow?(
    backendId: string,
    window: Electron.BrowserWindow,
    workspaceId?: string,
    mayOpen?: () => boolean,
  ): boolean | Promise<boolean>;
  showWorkspace?(backendId: string, workspaceId: string): void | Promise<void>;
  showAgent?(backendId: string, agent: ConnectionAgentTarget): void | Promise<void>;
  showHostsSettings?(backendId: string): void | Promise<void>;
  openOrFocus?(backendId: string): void | Promise<void>;
  openBench?(
    backendId: string,
    workspaceId: string,
    source?: Electron.WebContents,
  ): void | Promise<void>;
  ensureLocalWindowBeforeClose?(backendId: string): void | Promise<void>;
  closeForBackend?(backendId: string): void | Promise<void>;
  coalesceSelfBackend?(backendId: string): void | Promise<void>;
}
const defaultWindowHooks: BackendWindowHooks = {
  async openInWindow(backendId, window, workspaceId, mayOpen) {
    const { openInvitedMachineInWindow } = await import('../../../main/machine-rail');
    return openInvitedMachineInWindow(window, backendId, workspaceId, mayOpen);
  },
  async showWorkspace(backendId, workspaceId) {
    const { showWorkspaceInBackendWindow } = await import('../../../main/window');
    showWorkspaceInBackendWindow(backendId, workspaceId);
  },
  async showAgent(backendId, agent) {
    const { showAgentInBackendWindow } = await import('../../../main/window');
    showAgentInBackendWindow(backendId, agent);
  },
  async showHostsSettings(backendId) {
    const { showHostsSettingsInBackendWindow } = await import('../../../main/window');
    showHostsSettingsInBackendWindow(backendId);
  },
  async openBench(backendId, workspaceId, source) {
    if (source) {
      const { openBenchWorkspaceInFrame } = await import('../../../main/machine-rail');
      if (source.isDestroyed()) return;
      const parent = getWindowForWebContents(source);
      if (!parent || openBenchWorkspaceInFrame(parent, backendId, workspaceId, source)) return;
    }
    const { openOrFocusBench } = await import('../../../main/window');
    await openOrFocusBench(backendId, workspaceId);
  },
  async openOrFocus(backendId) {
    const mod = (await import('../../../main/window')) as unknown as {
      openOrFocusWindowsForBackend: (id: string) => Promise<void>;
    };
    await mod.openOrFocusWindowsForBackend(backendId);
  },
  async ensureLocalWindowBeforeClose(backendId) {
    const mod = (await import('../../../main/window')) as unknown as {
      ensureLocalWindowBeforeClosingBackend: (id: string) => Promise<void>;
    };
    await mod.ensureLocalWindowBeforeClosingBackend(backendId);
  },
  async closeForBackend(backendId) {
    const mod = (await import('../../../main/window')) as unknown as {
      closeWindowsForBackend: (id: string) => void;
    };
    mod.closeWindowsForBackend(backendId);
    const rail = (await import('../../../main/machine-rail')) as unknown as {
      removeMachineFromAllRails: (id: string) => void;
    };
    rail.removeMachineFromAllRails(backendId);
  },
  async coalesceSelfBackend(backendId) {
    const mod = (await import('../../../main/window')) as unknown as {
      addSelfMachineId: (id: string) => void;
    };
    mod.addSelfMachineId(backendId);
    const rail = (await import('../../../main/machine-rail')) as unknown as {
      coalesceMachineToLocal: (id: string) => void;
    };
    rail.coalesceMachineToLocal(backendId);
  },
};
let windowHooks: BackendWindowHooks = defaultWindowHooks;

/** @internal Test seam: override the window-teardown hooks. */
export function __setBackendWindowHooksForTesting(hooks: BackendWindowHooks | null): void {
  windowHooks = hooks ?? defaultWindowHooks;
}

/**
 * @internal Test seams for the protocol-compat + sticky-mismatch flow (#823).
 * These poke the module-level baseline/mismatch state directly so the
 * sticky-replay behaviors can be exercised without standing up a live
 * JsonRpcClient/transport.
 */
export function __setLocalProtocolVersionForTesting(version: string | null): void {
  localProtocolVersion = version;
}
export function __handleHelloProtocolVersionForTesting(
  protocolVersion: string | null,
  connectionMeta: { id: string; host: string; port: number } | null = null,
): void {
  handleHelloProtocolVersion(protocolVersion, connectionMeta);
}
export function __getProtocolMismatchForTesting(
  id: string,
): ConnectionProtocolMismatchEvent | null {
  return protocolMismatchById.get(id) ?? null;
}
export function __listConnectionsForTesting(
  windowBackendId?: string,
): Promise<ConnectionsListResult> {
  return listConnections(windowBackendId);
}
export function __resetBackendProtocolStateForTesting(): void {
  pendingNotificationBatches.clear();
  localProtocolVersion = null;
  protocolMismatchNotifiedIds.clear();
  protocolMismatchById.clear();
  authRejectedById.clear();
  certMismatchById.clear();
  certWarningsById.clear();
}
/** @internal Test seam: read the latched per-host cert warnings for one backend id. */
export function __getCertWarningsForTesting(id: string): ConnectionCertWarningsEvent | null {
  return getCertWarningsEvent(id);
}
/** @internal Test seam: read the latched auth-rejection for one backend id. */
export function __getAuthRejectedForTesting(id: string): ConnectionAuthRejectedEvent | null {
  return authRejectedById.get(id) ?? null;
}
/** @internal Test seam: poke the latched auth-rejection directly. */
export function __setAuthRejectedForTesting(event: ConnectionAuthRejectedEvent | null): void {
  if (event) authRejectedById.set(event.id, event);
  else authRejectedById.clear();
}

/** Whether the focused window is bound to a remote backend (local when no window). */
export function isRemoteBackendActive(): boolean {
  const hasLiveWindow = getAppWindows().some((window) => !window.isDestroyed());
  return hasLiveWindow ? getFocusedWindowBackendId() !== LOCAL_CONNECTION_ID : false;
}

/**
 * Whether the focused window targets a daemon that is guaranteed to run on
 * THIS host: the window is bound to the local backend AND the resolved
 * transport is UDS (a UDS socket is same-host by construction). False for
 * saved remotes and for the env/dev transports (`INTENTD_WS_URL`,
 * `INTENTD_TCP`, dev loopback WS), which may point at a daemon on another
 * machine — callers gating platform-dependent daemon capabilities (e.g. the
 * win32 stack-sampling menu gate, #1889) must not assume those share the FE's
 * platform.
 */
export function isSameHostBackendActive(): boolean {
  const backendId = getFocusedWindowBackendId();
  if (backendId !== LOCAL_CONNECTION_ID) return false;
  const config =
    backendClients.get(LOCAL_CONNECTION_ID)?.getConfig() ??
    resolveBackendConfig(process.env, { isDev: !app.isPackaged });
  return config.transport === 'uds';
}

/** Liveness heartbeat interval; reconnect-on-close cannot detect half-open sockets. */
const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Drop every latched failure state (cert/auth one-shot guards, sticky protocol
 * mismatch and auth rejection, accumulated per-host cert warnings) for one
 * backend connection id. Called whenever
 * a fresh client for that id is constructed — its own connect + `client.hello`
 * re-detects any still-present failure — and when the id's client is disposed.
 */
function clearBackendFailureState(id: string): void {
  certMismatchNotifiedIds.delete(id);
  authRejectedNotifiedIds.delete(id);
  protocolMismatchNotifiedIds.delete(id);
  protocolMismatchById.delete(id);
  authRejectedById.delete(id);
  certMismatchById.delete(id);
  const hadWarnings = (certWarningsById.get(id)?.size ?? 0) > 0;
  certWarningsById.delete(id);
  // The warning contract promises an empty `warnings` broadcast on clear, so a
  // renderer relying solely on the dedicated channel drops its stale hosts.
  if (hadWarnings) broadcast(CONNECTIONS.CERT_WARNINGS, { id, warnings: [] }, id);
}

/**
 * Build the `connections:cert-warnings` payload for one backend id from the
 * accumulated per-host map, or `null` when nothing has been observed.
 */
function getCertWarningsEvent(id: string): ConnectionCertWarningsEvent | null {
  const byHost = certWarningsById.get(id);
  if (!byHost || byHost.size === 0) return null;
  return { id, warnings: [...byHost.values()] };
}

/**
 * Record one NON-FATAL per-host pin mismatch observed by a pool member's
 * connection race (#1746): accumulate it (latest fingerprint per host) and
 * broadcast the updated aggregate to the backend's windows. Deduped — an
 * unchanged fingerprint for an already-recorded host re-broadcasts nothing
 * (the race re-observes the same mismatch on every reconnect attempt).
 */
function recordCertWarning(
  meta: { id: string; host: string; port: number },
  info: HostCertMismatch,
): void {
  const warning: ConnectionHostCertWarning = {
    host: info.host,
    expectedFingerprint: info.expected,
    actualFingerprint: info.actual,
  };
  let byHost = certWarningsById.get(meta.id);
  if (!byHost) {
    byHost = new Map();
    certWarningsById.set(meta.id, byHost);
  }
  const previous = byHost.get(warning.host);
  if (
    previous &&
    previous.expectedFingerprint === warning.expectedFingerprint &&
    previous.actualFingerprint === warning.actualFingerprint
  ) {
    return;
  }
  byHost.set(warning.host, warning);
  const payload = getCertWarningsEvent(meta.id);
  if (payload) broadcast(CONNECTIONS.CERT_WARNINGS, payload, meta.id);
  logger.warn('Backend pool observed a non-fatal per-host cert mismatch', {
    id: meta.id,
    host: warning.host,
  });
}

/**
 * Compatibility alias for the pooled LOCAL client (see
 * {@link getLocalBackendClient}). Main-process services whose data must come
 * from the local daemon (app settings, workspace paths, config persistence,
 * sidecar surfaces) call this; per-window request routing goes through
 * {@link getBackendClientForIpcEvent} instead.
 */
export function getBackendClient(): JsonRpcClient {
  return getLocalBackendClient();
}

// ============================================================================
// Assistant remote backends: report this app's backends, relay calls
// ============================================================================

let localBackendFacts: LocalBackendFacts | null = null;
let backendsReportTimer: ReturnType<typeof setTimeout> | null = null;
const pendingReportTargets = new Set<JsonRpcClient>();

const assistantRelayDeps: RelayDeps = {
  list: () => connectionsStore.list(),
  localFacts: () => localBackendFacts,
  clientFor: (connectionId) =>
    connectionId === LOCAL_CONNECTION_ID
      ? Promise.resolve(getLocalBackendClient())
      : connectBackendClient(connectionId),
};

async function refreshLocalBackendFacts(): Promise<void> {
  try {
    const status = await getLocalBackendClient().request<{
      fingerprint?: unknown;
      port?: unknown;
      version?: unknown;
    }>('system.status');
    const rawFingerprint = typeof status?.fingerprint === 'string' ? status.fingerprint : '';
    const fingerprint =
      normalizeFingerprint(rawFingerprint) ??
      cachedLiveSelfFingerprint ??
      (await getStoredSelfFingerprint().catch(() => null));
    if (!fingerprint) return;
    const host = getClientHostIdentity();
    localBackendFacts = {
      name: getLocalMachineName() ?? host.hostname,
      host: host.hostname,
      port: typeof status?.port === 'number' ? status.port : 0,
      fingerprint,
      ...(typeof status?.version === 'string' ? { daemonVersion: status.version } : {}),
    };
  } catch {
    // Without its fingerprint the local daemon is simply not reported.
  }
}

/** Debounced `backends.report` to `targets` (every owner client when omitted). */
function scheduleBackendsReport(targets?: JsonRpcClient[]): void {
  ensureBackendsReportSubscriptions();
  const clients =
    targets ??
    [...backendClients.values()].filter((client) => !invitedClientCredentials.has(client));
  for (const client of clients) pendingReportTargets.add(client);
  if (backendsReportTimer) return;
  backendsReportTimer = setTimeout(() => {
    backendsReportTimer = null;
    const targetsNow = [...pendingReportTargets];
    pendingReportTargets.clear();
    void (async () => {
      await refreshLocalBackendFacts();
      const report = buildBackendsReport(
        await connectionsStore.list(),
        (id) => backendClients.get(id)?.getStatus() === 'connected',
        localBackendFacts,
      );
      await Promise.all(targetsNow.map((client) => sendBackendsReport(client, report)));
    })();
  }, 500);
}

let backendsReportSubscribed = false;
const savedHostsSync = createSavedHostsSync({
  store: connectionsStore,
  getLocalClient: () => backendClients.get(LOCAL_CONNECTION_ID),
  broadcastConnectionsChanged: () => broadcastConnectionsChanged(),
  logger: {
    debug: (msg, meta) => logger.debug(msg, meta),
    info: (msg, meta) => logger.info(msg, meta),
    warn: (msg, meta) => logger.warn(msg, meta),
  },
});

/** Re-report on every saved-connection change and backend status change. */
function ensureBackendsReportSubscriptions(): void {
  if (backendsReportSubscribed) return;
  backendsReportSubscribed = true;
  connectionsStore.onConnectionsMutated(() => {
    scheduleBackendsReport();
    savedHostsSync.scheduleMirrorToLocalDaemon();
  });
  backendStatusForwarder.on('status', (id: string, status: string) => {
    scheduleBackendsReport();
    if (id === LOCAL_CONNECTION_ID && status === 'connected') {
      void savedHostsSync.reconcileWithLocalDaemon();
    }
  });
}

/** Return a live pooled client by connection id, without creating one. */
export function getBackendClientForConnection(id: string): JsonRpcClient | undefined {
  return backendClients.get(id);
}

/**
 * Snapshot of every live pooled backend id. Ensures the local client exists
 * first (parity with the `on*` forwarder hooks) so the always-on local
 * backend is always included. For services that partition per-backend state
 * (e.g. the notification service's per-backend `agent:idle` subscriptions)
 * and need to seed it for backends that connected before they started.
 */
export function getLiveBackendIds(): string[] {
  getLocalBackendClient();
  return [...backendClients.keys()];
}

/**
 * Resolve a backend id to its live pooled client — fail-closed. The one
 * exception: the local sidecar id lazily creates its pooled client
 * (startup boot order), matching {@link getBackendClientForIpcEvent}. Any
 * other id without a live pooled client throws instead of silently
 * retargeting another backend.
 */
export function getBackendClientForId(backendId: string): JsonRpcClient {
  const pooledClient = backendClients.get(backendId);
  if (pooledClient) return pooledClient;
  if (backendId === LOCAL_CONNECTION_ID) {
    return getLocalBackendClient();
  }
  throw new Error(`Backend client is not connected: ${backendId}`);
}

/**
 * Local-pinned accessor for services whose data must always come from the
 * local sidecar (app settings, workspace paths, config persistence). Lazily
 * builds the pooled LOCAL client from the env/UDS default on first use —
 * explicit transport overrides (`INTENTD_SOCKET`, `INTENTD_WS_URL`,
 * `INTENTD_TCP`) win either way; see `resolveBackendConfig`.
 */
export function getLocalBackendClient(): JsonRpcClient {
  const existing = backendClients.get(LOCAL_CONNECTION_ID);
  if (existing) return existing;
  return getLocalBackendClientOwned();
}

function getLocalBackendClientOwned(parent?: PoolOwner): JsonRpcClient {
  const existing = backendClients.get(LOCAL_CONNECTION_ID);
  if (existing) return existing;
  return poolWork('getLocalBackendClient', parent, (owner) => getLocalBackendClientOriginal(owner));
}

function getLocalBackendClientOriginal(owner?: PoolOwner): JsonRpcClient {
  poolOwnershipStarted = true;
  const existing = backendClients.get(LOCAL_CONNECTION_ID);
  if (existing) return existing;
  const config = resolveBackendConfig(process.env, { isDev: !app.isPackaged });
  const instance = createAdditionalBackendClient(LOCAL_CONNECTION_ID, config);
  backendClients.set(LOCAL_CONNECTION_ID, instance);
  return poolClient(owner, instance);
}

/**
 * Ask one connected backend's daemon to self-update via
 * `system.requestUpdate`. Remotes install the main-owned bundle pin and this
 * promise settles after version confirmation or failure; adopted local daemons
 * keep the channel-update path. Returns a structured
 * {@link UpdateBackendResult} instead of throwing for daemon-side failures so
 * the renderer can toast a specific message:
 *   - local id in sidecar/unknown mode, or over a non-UDS transport →
 *     'unsupported' (the FE's app updater owns the app-managed sidecar; only
 *     an adopted `external` local daemon over UDS is routed like a remote,
 *     over the pooled local client — the same predicate as
 *     {@link captureLocalUpdateSupported});
 *   - no live pooled client → 'not-connected' (saved-but-disconnected remote,
 *     or a disconnected external local daemon);
 *   - JSON-RPC -32601 → 'unsupported' (daemon too old to know the method);
 *   - any other daemon/transport error → 'failed' with the error message.
 */
const backendUpdateRequests = new Map<string, Promise<UpdateBackendResult>>();

function requestBackendUpdate(id: string): Promise<UpdateBackendResult> {
  return poolWork('backend-update', undefined, (owner) => {
    poolAuxiliary('backend-updater');
    const pending = backendUpdateRequests.get(id);
    if (pending) return pending;
    const request = performBackendUpdateOwned(id, owner).finally(() => {
      backendUpdateRequests.delete(id);
      mainEvents.emit('machine-rail-updating-changed');
    });
    backendUpdateRequests.set(id, request);
    mainEvents.emit('machine-rail-updating-changed');
    return request;
  });
}

function performBackendUpdateOwned(id: string, parent?: PoolOwner): Promise<UpdateBackendResult> {
  return poolWork('performBackendUpdate', parent, (owner) =>
    performBackendUpdateOriginal(id, owner),
  );
}

async function performBackendUpdateOriginal(
  id: string,
  owner?: PoolOwner,
): Promise<UpdateBackendResult> {
  if (isIsolatedTestBuild()) return { ok: false, reason: 'unsupported' };
  if (id === LOCAL_CONNECTION_ID) {
    // Same predicate as captureLocalUpdateSupported: only an adopted
    // `external` daemon over UDS is self-updatable. External mode is also set
    // for env transport overrides (e.g. the INTENTD_WS_URL two-terminal dev
    // flow), where the pooled local client is not UDS — the UI never offers
    // Update there, and a direct IPC call must not route around that.
    const config =
      backendClients.get(LOCAL_CONNECTION_ID)?.getConfig() ??
      resolveBackendConfig(process.env, { isDev: !app.isPackaged });
    if (getConnectionMode() !== 'external' || config.transport !== 'uds') {
      return { ok: false, reason: 'unsupported' };
    }
  }
  const target = backendClients.get(id);
  if (!target || target.getStatus() !== 'connected') {
    return { ok: false, reason: 'not-connected' };
  }
  try {
    if (id !== LOCAL_CONNECTION_ID) {
      try {
        return await updateDaemonToPin(
          target,
          readPinnedVersion({
            isPackaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
          }),
          () => {
            pendingDaemonUpdates.set(id, Date.now());
          },
          () => backendClients.get(id) === target,
        );
      } finally {
        clearPendingDaemonUpdate(id);
      }
    }
    await target.request('system.requestUpdate');
    pendingDaemonUpdates.set(id, Date.now());
    pendingDaemonUpdateDrops.delete(id);
    return { ok: true };
  } catch (error) {
    recordPoolError(owner, error);
    if (error instanceof JsonRpcError && error.rpcCode === -32601) {
      logger.warn('Daemon does not support system.requestUpdate', { id });
      return { ok: false, reason: 'unsupported' };
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('Daemon update request failed', { id, error: message });
    return { ok: false, reason: 'failed', message };
  }
}

/** Resolve a renderer sender to its backend id, with the local fallback. */
export function getBackendIdForIpcSender(sender: Electron.WebContents): string {
  return getBackendIdForWebContents(sender);
}

/** Return the client bound to the focused window (local fallback for no window). */
export function getFocusedBackendClient(): JsonRpcClient {
  const backendId = getFocusedWindowBackendId();
  return backendClients.get(backendId) ?? getLocalBackendClient();
}

/**
 * Connect one pooled backend without disturbing clients for other ids.
 * Concurrent connects for the same id share one construction, and the
 * connection store remains the only place where a remote bearer token is
 * decrypted.
 */
export function connectBackendClient(id: string, tokenOverride?: string): Promise<JsonRpcClient> {
  return connectBackendClientOwned(id, tokenOverride);
}

function connectBackendClientOwned(
  id: string,
  tokenOverride?: string,
  parent?: PoolOwner,
): Promise<JsonRpcClient> {
  return poolWork('connectBackendClient', parent, (owner) =>
    connectBackendClientOriginal(id, tokenOverride, owner),
  );
}

function connectBackendClientOriginal(
  id: string,
  tokenOverride?: string,
  owner?: PoolOwner,
): Promise<JsonRpcClient> {
  poolOwnershipStarted = true;
  if (owner) owner.backendId = id;
  if (poolLifecycle?.retiringIds.has(id))
    return Promise.reject(new Error('Original member is retiring'));
  const existing = backendClients.get(id);
  if (existing) return Promise.resolve(existing);
  const pending = backendClientConnects.get(id);
  if (pending) return pending;

  const connecting = (async () => {
    for (;;) {
      const generation = backendCredentialGenerations.get(id) ?? 0;
      const { config, invitedCredential } = await buildConfigForConnection(id, tokenOverride);
      const raced = backendClients.get(id);
      if (raced) return raced;
      // The credential was replaced while this config was being read: the
      // config is superseded, so read it again rather than pooling it.
      if ((backendCredentialGenerations.get(id) ?? 0) !== generation) continue;
      const instance = createAdditionalBackendClient(id, config, invitedCredential);
      backendClients.set(id, instance);
      return poolClient(owner, instance);
    }
  })().finally(() => {
    backendClientConnects.delete(id);
  });
  backendClientConnects.set(id, connecting);
  return connecting;
}

/** Dispose one pooled backend without disturbing clients for other ids. */
export function disconnectBackendClient(id: string): void {
  const instance = backendClients.get(id);
  if (!instance) return;
  flushPendingNotifications(id);
  repositoryRoutes?.retireBackend(id);
  resourceRoutes?.retireBackend(id);
  prMonitorRoutes?.retireBackend(id);
  checkoutRoutes?.retireBackend(id);
  selectionRoutes?.retireBackend(id);
  nativeReviewRoutes?.retireBackend(id);
  backendClients.delete(id);
  captureRegistrations.get(id)?.();
  captureRegistrations.delete(id);
  invitedConnectionGuards.delete(id);
  if (id === LOCAL_CONNECTION_ID) {
    localIdentityGeneration++;
    localCollaborationIdentitySupported = false;
  }
  connectedDaemonVersions.delete(id);
  connectedProtocolVersions.delete(id);
  clearConnectedHostFacts(id);
  // A user-driven dispose ends any update-caused outage as far as the UI is
  // concerned: the rebuilt client's first status must not carry the marker.
  clearPendingDaemonUpdate(id);
  clearBackendFailureState(id);
  disposeTransferConnectionsForBackend(id);
  void cancelInflightHostExecStreamsForBackendSwitch(instance);
  mainEvents.emit('backend-client-disconnected', instance);
  repositoryFeeds.get(instance)?.dispose();
  resourceFeeds.get(instance)?.dispose();
  checkoutFeeds.get(instance)?.dispose();
  selectionFeeds.get(instance)?.dispose();
  nativeReviewFeeds.get(instance)?.dispose();
  instance.dispose();
  // Eviction alone moves a guest id out of `openIds`: `dispose()` on an
  // already-disconnected client emits no status change, so the forwarder
  // below never pushes the fresh list on its own.
  refreshGuestSessionsForPoolChange(id);
}

/**
 * Replay the reconnect marker for a client rebuilt under live windows once
 * it has GENUINELY connected. `connectBackendClient` resolves as soon as the
 * client is constructed and started — its socket is still dialing — so a
 * `status: 'connected'` pushed at that point tells the window's renderer the
 * backend is healthy while the real status is `connecting`: the daemon-loss
 * overlay dismisses on the fabricated `connected` and re-arms its grace timer
 * on the next real `disconnected`, which reads as the overlay flickering
 * whenever the host is unreachable. The rebuilt client's FIRST connect is a
 * plain `connected`, not a `reconnected`, so the marker is still owed — it
 * just waits for that connect. A client that is evicted or replaced before
 * connecting never replays.
 */
function replayReconnectOnceConnected(id: string, rebuilt: JsonRpcClient): void {
  let replayed = false;
  const replay = (): void => {
    if (replayed || backendClients.get(id) !== rebuilt) return;
    replayed = true;
    broadcastBackendStatus(id, rebuilt, { status: 'connected', extras: { reconnected: true } });
    backendReconnectForwarder.emit('reconnected', id);
  };
  if (rebuilt.getStatus() === 'connected') {
    replay();
    return;
  }
  const onStatus = (status: ConnectionStatus): void => {
    if (status !== 'connected') return;
    rebuilt.off('status', onStatus);
    replay();
  };
  rebuilt.on('status', onStatus);
}

/**
 * A guest re-join (or a keychain sync applying a newer record) replaces the
 * session's credential — and possibly its principal — in place under the
 * SAME id. Anything built on the old credential is invalidated at once: the
 * generation bump makes an in-flight construction re-read the store, and a
 * pooled client is evicted synchronously so no window keeps acting as the
 * superseded principal. If that client was serving windows, it is rebuilt
 * from the fresh record on the connection-operation lane and the reconnect
 * marker is replayed exactly as the owner `connections:add` path does, so
 * renderer consumers holding daemon `events.subscribe` leases re-subscribe
 * against the new client. Subscribed at module scope so it holds regardless
 * of which entry point registered the IPC handlers.
 */
function onGuestCredentialReplaced(id: string): void {
  backendCredentialGenerations.set(id, (backendCredentialGenerations.get(id) ?? 0) + 1);
  const hadLiveClient = backendClients.has(id);
  disconnectBackendClient(id);
  if (!hadLiveClient) return;
  void enqueueConnectionOperation(async (owner) => {
    const rebuilt = await connectBackendClientOwned(id, undefined, owner);
    replayReconnectOnceConnected(id, rebuilt);
  }).catch((error: unknown) => {
    logger.warn('Failed to rebuild guest client after credential replacement', {
      id,
      error: error instanceof Error ? error.name : typeof error,
    });
  });
}
guestSessionsStore.onGuestCredentialReplaced(onGuestCredentialReplaced);

/**
 * A keychain-sync tombstone deleted a live guest session: the guest was
 * forgotten on another device. The pooled client built on the now-deleted
 * credential is evicted synchronously (and the generation bump makes an
 * in-flight construction re-read the store, where the record is gone), so
 * the forgotten credential stops being usable at once rather than at the next
 * restart. Windows served by that client are torn down on the connection lane
 * exactly as a local owner forget does — with the local fallback created
 * first so the window-all-closed path is never entered mid-teardown.
 */
function onGuestSessionRemovedBySync(id: string): void {
  backendCredentialGenerations.set(id, (backendCredentialGenerations.get(id) ?? 0) + 1);
  const hadLiveClient = backendClients.has(id);
  disconnectBackendClient(id);
  if (!hadLiveClient) return;
  void enqueueConnectionOperation(async () => {
    await windowHooks.ensureLocalWindowBeforeClose?.(id);
    await windowHooks.closeForBackend?.(id);
  }).catch((error: unknown) => {
    logger.warn('Failed to close windows of a guest session forgotten elsewhere', {
      id,
      error: error instanceof Error ? error.name : typeof error,
    });
  });
}
guestSessionsStore.onGuestSessionRemovedBySync(onGuestSessionRemovedBySync);

/** Build a pool member and route its renderer events by connection id. */
const invitedConnectionGuards = new Map<string, guestSessionsStore.InvitedCommitGuard>();
// The admitted host role per invited guard: dropping a guard drops its role.
const invitedConnectionRoles = new WeakMap<
  guestSessionsStore.InvitedCommitGuard,
  'guest' | 'member'
>();

/**
 * True when `connectionId` is a live invited connection whose principal is a
 * workspace guest (not a host member). Such a caller reaches the daemon's
 * `/tunnel` only through the guest service preview (`?workspaceId=`).
 */
export function isConnectedWorkspaceGuest(connectionId: string): boolean {
  const guard = invitedConnectionGuards.get(connectionId);
  return !!guard && guard() && invitedConnectionRoles.get(guard) === 'guest';
}
const invitedClientCredentials = new WeakMap<
  JsonRpcClient,
  guestSessionsStore.InvitedCredentialLease
>();
const invitedClientHellos = new WeakMap<JsonRpcClient, unknown>();

function createAdditionalBackendClient(
  id: string,
  config: BackendConnectionConfig,
  invitedCredential?: guestSessionsStore.InvitedCredentialLease,
): JsonRpcClient {
  // The hello provider/result and socket must retain the same credential context.
  const clientConfig = Object.freeze({ ...config });
  // A fresh pool member starts with clean cert/auth/protocol-mismatch guards
  // for its backend — its own connect + `client.hello` re-detects any failure.
  clearBackendFailureState(id);
  // The failure-event identity for this pool member. `null` for a pooled
  // local/UDS client (no cert/auth/protocol mismatch to attribute).
  const meta =
    id !== LOCAL_CONNECTION_ID && config.host != null && config.port != null
      ? { id, host: config.host, port: config.port }
      : null;
  // The guest-only `events.subscribe` lease, one per transport generation:
  // the daemon drops it with the socket, so every non-`connected` status
  // bumps the generation and forgets it (a late answer from the old socket is
  // discarded by the generation check), and a hello on a socket that already
  // holds or is acquiring one — a same-socket capability re-hello — reuses it.
  // Events on any other subscription are the renderer's.
  const guestWorkspaceEvents: {
    generation: number;
    subscriptionId: string | undefined;
    subscribing: boolean;
  } = { generation: 0, subscriptionId: undefined, subscribing: false };
  let latestHello: unknown;
  let identityRevision = 0;
  let refreshPending = false;
  let refreshAgain = false;
  let hostMembership = false;
  const refreshInvited = (parent?: PoolOwner) =>
    poolWork('invited-principal', parent, async (owner) => {
      if (!invitedCredential) return;
      poolClient(owner, instance);
      if (refreshPending) {
        refreshAgain = true;
        return;
      }
      refreshPending = true;
      try {
        do {
          refreshAgain = false;
          const generation = guestWorkspaceEvents.generation;
          const revision = identityRevision;
          const current = Object.assign(
            () =>
              backendClients.get(id) === instance &&
              guestWorkspaceEvents.generation === generation &&
              identityRevision === revision,
            { credential: invitedCredential },
          );
          invitedConnectionGuards.delete(id);
          const principal = await poolRequest(owner, instance, 'principal.me');
          if (!current()) continue;
          const snapshot = parsePrincipalSnapshot(latestHello, principal);
          const role = snapshot && invitedRole(snapshot);
          if (!snapshot || !role || snapshot.principal.id !== invitedCredential.principalId)
            continue;
          if (
            !(await guestSessionsStore.setPrincipal(
              id,
              {
                login: snapshot.principal.login,
                identity: snapshot.principal.identity,
                hostRole: role,
              },
              current,
            )) ||
            !current()
          )
            continue;
          invitedConnectionGuards.set(id, current);
          invitedConnectionRoles.set(current, role);
          hostMembership = snapshot.capabilities.hostMembership;
          void captureRemoteHostnameOwned(id, owner);
          void captureRemoteUpdateSupportedOwned(id, owner);
          void hydrateGuestWorkspacesOwned(id, owner);
          if (
            guestWorkspaceEvents.subscriptionId === undefined &&
            !guestWorkspaceEvents.subscribing
          ) {
            guestWorkspaceEvents.subscribing = true;
            const sameTransport = () =>
              backendClients.get(id) === instance && guestWorkspaceEvents.generation === generation;
            void poolWork('guest-subscription-followup', owner, (child) =>
              subscribeGuestWorkspaceEventsOwned(
                id,
                instance,
                sameTransport,
                hostMembership,
                child,
              ).then((subscriptionId) => {
                if (
                  guestWorkspaceEvents.generation !== generation ||
                  backendClients.get(id) !== instance
                )
                  return;
                guestWorkspaceEvents.subscribing = false;
                guestWorkspaceEvents.subscriptionId = subscriptionId;
              }),
            );
          }
        } while (refreshAgain);
      } catch (error) {
        recordPoolError(owner, error);
        logger.warn('Invited principal refresh failed', { code: revokeFailureCode(error) });
      } finally {
        refreshPending = false;
      }
    });
  let observedGeneration: number | undefined;
  const instance = new JsonRpcClient({
    ...(poolLifecycle
      ? {
          lifecycle: {
            scope: poolLifecycle.scope,
            generation: (observedGeneration = ++poolLifecycle.generation),
          },
        }
      : {}),
    config: clientConfig,
    // Enable a liveness heartbeat: reconnect-on-close alone misses a silently
    // half-open socket. `host.status` is the transport-agnostic capability
    // probe (PROTOCOL.md §5.14) — answered on BOTH UDS and WSS.
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    healthCheckFailureThreshold: 2,
    healthCheck: (producer) =>
      observeHealth(async (owner) => {
        await observeStatus(instance, 'healthCheck', owner, () =>
          producer
            ? instance.request('host.status', undefined, undefined, producer)
            : instance.request('host.status'),
        );
      }),
    // §5.17 stable identity: present the persisted clientId on every
    // (re)connect so daemon-side client-scoped state (`drafts.*`, §5.16)
    // survives app restarts and renderer reloads. REV-2: this pooled client
    // is the one that registers the `browser.exec` reverse handler below, so
    // it alone advertises `capabilities.browserExec` plus the app's name and
    // host identification (the auxiliary setup/transfer/quit clients stay
    // clientId-only).
    helloParams: async () => ({ ...(await buildMainClientHelloParams(clientConfig)) }),
    onHelloResult: (result, producer) =>
      poolWork(
        'hello-result',
        undefined,
        (owner) => {
          const obj =
            result && typeof result === 'object'
              ? (result as { clientId?: unknown; protocolVersion?: unknown })
              : undefined;
          const clientId = obj?.clientId;
          if (
            backendClients.get(id) === instance &&
            typeof clientId === 'string' &&
            clientId.length > 0
          ) {
            void poolWork('persist-client-id', owner, () =>
              persistClientId(clientId, clientConfig),
            );
          }
          // T15: `protocolVersion` from the handshake feeds the protocol-compat
          // check — record it for local, compare it against local for a remote,
          // latched per connection id and broadcast to this backend's windows only.
          const helloProtocolVersion =
            typeof obj?.protocolVersion === 'string' ? obj.protocolVersion : null;
          const parsedHelloProtocolVersion = parseProtocolVersion(helloProtocolVersion);
          if (parsedHelloProtocolVersion)
            connectedProtocolVersions.set(id, parsedHelloProtocolVersion);
          else connectedProtocolVersions.delete(id);
          if (id === LOCAL_CONNECTION_ID) {
            localHelloObserved = true;
            // Re-negotiation invalidates any prepared collaboration continuation.
            localIdentityGeneration++;
            const hello = result as {
              server?: { capabilities?: { collaborationIdentity?: unknown } };
            } | null;
            localCollaborationIdentitySupported =
              hello?.server?.capabilities?.collaborationIdentity === 1;
          }
          handleHelloProtocolVersion(helloProtocolVersion, meta);
          if (!invitedCredential) scheduleBackendsReport([instance]);
          // #3649: log each connected daemon's build identity once at INFO, keyed
          // by connection id so multi-backend setups record every daemon build.
          logDaemonHelloBuild(result, id);
          // Pool members capture their remote's daemon version; the id is fixed
          // at construction so no active-meta guard is needed. Skipped for the
          // pooled local client — the #3448 refresh below owns local.
          if (id !== LOCAL_CONNECTION_ID) {
            captureRemoteDaemonVersion(result, id, owner);
            if (invitedCredential) {
              latestHello = result;
              invitedClientHellos.set(instance, result);
              identityRevision++;
              invitedConnectionGuards.delete(id);
              void refreshInvited(owner);
            } else {
              void captureRemoteHostnameOwned(id, owner);
              void captureRemoteUpdateSupportedOwned(id, owner);
              void captureRemoteDaemonModeOwned(id, result, owner);
              void captureConnectedProvidersOwned(id, owner);
              void captureConnectedEnabledProvidersOwned(id, owner);
            }
          } else {
            // #3448: refresh the adopted external daemon's version info from the
            // live `server.version` on every (re)connect — the startup probe only
            // latches it once, so a daemon upgrade would otherwise stay stale.
            // For the handshake hello this runs BEFORE `finishConnect` emits
            // `connected`, so that broadcast already carries the refreshed info;
            // the explicit re-broadcast below covers caller-issued hellos while
            // connected (no status event follows those).
            const refreshed = computeDaemonVersionRefresh({
              helloResult: result,
              isLocalBackend: true,
              transport: instance.getConfig().transport,
              connectionMode: getConnectionMode(),
              pinnedVersion: getPinnedVersion(),
              current: getDaemonVersionInfo(),
            });
            if (refreshed) {
              setDaemonVersionInfo(refreshed);
              broadcastBackendStatus(id, instance);
            }
            // Capture whether the adopted external local daemon supports
            // self-update (system.status `updateSupported`), mirroring the
            // remote capture above. Fire-and-forget/fail-soft; the capture
            // itself guards on external + UDS and clears otherwise.
            void captureLocalUpdateSupportedOwned(owner);
            void captureLocalDeviceKindOwned(owner);
            void getLiveSelfFingerprintOwned(undefined, owner);
            void captureConnectedProvidersOwned(LOCAL_CONNECTION_ID, owner);
            void captureConnectedEnabledProvidersOwned(LOCAL_CONNECTION_ID, owner);
          }
        },
        instance,
        producer,
      ),
  });
  // Subscribe before start/hello. Older test doubles have no private source feed.
  if (typeof instance.onRepositoryConnectionEvent === 'function') {
    repositoryFeeds.set(instance, createRepositoryAuthorityFeed(instance));
    resourceFeeds.set(instance, createRepositoryResourceFeed(instance));
    checkoutFeeds.set(instance, createRepositoryCheckoutFeed(instance));
    selectionFeeds.set(instance, createRepositorySelectionFeed(instance));
    nativeReviewFeeds.set(instance, createNativeReviewFeed(instance));
  }
  instance.on('identity-confirmed', () => {
    retireDraftBroker(instance);
    if (backendClients.get(id) === instance) {
      flushPendingNotifications(id);
      broadcast(BACKEND.PR_MONITOR.READY, {}, id);
    }
  });
  instance.on('notification', (notification: JsonRpcNotification) => {
    if (
      notification.method === 'workspace.repositoryContext.retired' ||
      notification.method === 'sourceControl.read.retired' ||
      notification.method === 'workspace.repositorySelection.retired' ||
      notification.method === 'accept-changes.retired'
    )
      return;
    if (backendClients.get(id) !== instance) return;
    enqueueNotificationBroadcast(id, instance, notification);
    backendNotificationForwarder.emit('notification', id, notification);
    if (id === LOCAL_CONNECTION_ID) savedHostsSync.handleLocalNotification(notification);
    if (poolLifecycle && poolLifecycle.phase !== 'active') return;
    if (backendClients.get(id) !== instance) return;
    // Whichever subscription carries it, a provider enablement change re-reads
    // that host's enabled providers so its Settings → Machines row hides or
    // shows them without a reconnect. Only connections with an events
    // subscription (the renderer's, on the backend a window uses — where
    // provider settings are edited) receive it; other rows refresh on their
    // next reconnect.
    if (isProviderDiscoveryInvalidatingEvent(notification)) {
      invalidateSharedProviderDiscovery(instance);
    }
    if (isExecutionContextChangedEvent(notification)) {
      void captureConnectedEnabledProvidersOwned(id);
    }
    if (
      isGuestWorkspaceRefreshEvent(
        notification,
        guestWorkspaceEvents.subscriptionId,
        hostMembership,
      )
    ) {
      const type = (notification.params as { event?: { type?: string } })?.event?.type;
      if (type === 'host:members-changed') {
        retireDraftBroker(instance);
        identityRevision++;
        invitedConnectionGuards.delete(id);
        void refreshInvited();
      } else requestGuestWorkspaceRefresh(id);
    }
  });
  instance.on('status', (status: ConnectionStatus) => {
    if (backendClients.get(id) !== instance) return;
    flushPendingNotifications(id);
    if (status !== 'connected') {
      invalidateSharedProviderDiscovery(instance);
      retireDraftBroker(instance);
      if (id === LOCAL_CONNECTION_ID) {
        localIdentityGeneration++;
        localCollaborationIdentitySupported = false;
      }
      connectedDaemonVersions.delete(id);
      connectedProtocolVersions.delete(id);
      clearConnectedHostFacts(id);
      invitedConnectionGuards.delete(id);
      identityRevision++;
      guestWorkspaceEvents.generation += 1;
      guestWorkspaceEvents.subscriptionId = undefined;
      guestWorkspaceEvents.subscribing = false;
    }
    notePendingDaemonUpdateStatus(id, status);
    broadcastBackendStatus(id, instance, { status });
    backendStatusForwarder.emit('status', id, status);
    refreshConnectionsForStatusChange();
  });
  // Startup progress changes while the status stays `connecting` (or after a
  // failed start leaves it `disconnected`): re-broadcast the current status
  // with the new startup state so every window's overlay follows it.
  instance.on('startup', () => {
    if (backendClients.get(id) !== instance) return;
    broadcastBackendStatus(id, instance);
  });
  instance.on('reconnected', () => {
    if (backendClients.get(id) !== instance) return;
    flushPendingNotifications(id);
    notePendingDaemonUpdateStatus(id, 'connected');
    broadcastBackendStatus(id, instance, { status: 'connected', extras: { reconnected: true } });
    backendReconnectForwarder.emit('reconnected', id);
  });
  // Non-fatal per-host pin mismatches from the multi-host connection race
  // (#1746): a connect can succeed through one candidate host while another
  // presents a mismatching pinned cert. Accumulated per host and pushed as
  // `connections:cert-warnings` — informative only, never blocks anything.
  instance.on('cert-warning', (info: HostCertMismatch) => {
    if (meta) recordCertWarning(meta, info);
  });
  instance.on('error', (error: Error) => {
    if (backendClients.get(id) !== instance) return;
    // Same non-transient failure handling as the primary client (see
    // getBackendClient's `error` handler), latched per connection id and
    // broadcast to this backend's windows only.
    if (error instanceof PinMismatchError) {
      if (meta && !certMismatchNotifiedIds.has(meta.id)) {
        certMismatchNotifiedIds.add(meta.id);
        const payload: ConnectionCertMismatchEvent = {
          id: meta.id,
          host: meta.host,
          port: meta.port,
          expectedFingerprint: error.expected,
          actualFingerprint: error.actual,
          // Every per-host mismatch the failing race observed (#1746), so the
          // trust modal can name each candidate host. Empty below the race
          // layer (single-host failures carry no host attribution).
          ...(error.mismatches.length > 0
            ? {
                mismatches: error.mismatches.map((m) => ({
                  host: m.host,
                  expectedFingerprint: m.expected,
                  actualFingerprint: m.actual,
                })),
              }
            : {}),
        };
        // Latch BEFORE broadcasting (same ordering as the primary). The boot
        // restore starts pooled clients before their windows exist, so the
        // one-shot broadcast alone can fire into zero windows; the latch is
        // replayed on each window's initial `connections:list` fetch.
        certMismatchById.set(meta.id, payload);
        broadcast(CONNECTIONS.CERT_MISMATCH, payload, meta.id);
      }
      logger.warn('Backend pool certificate fingerprint mismatch', { id, host: meta?.host });
      return;
    }
    if (error instanceof CloudAccessError) {
      if (backendClients.get(id) !== instance) return;
      void handleCloudAccessFailure(id, instance, error);
      return;
    }
    if (error instanceof AuthRejectedError) {
      if (backendClients.get(id) !== instance) return;
      if (invitedCredential && error.statusCode === 401) {
        invitedConnectionGuards.delete(id);
        void poolWork(
          'credential-removal',
          undefined,
          (owner) =>
            guestSessionsStore
              .forget(id, invitedCredential)
              .then(async (removed) => {
                if (!removed) return;
                onGuestSessionRemovedBySync(id);
                await broadcastGuestSessionsChangedOwned(owner);
              })
              .catch((error: unknown) => {
                recordPoolError(owner, error);
                logger.warn('Could not persist invited credential removal');
              }),
          instance,
        );
      }
      if (meta && !authRejectedNotifiedIds.has(meta.id)) {
        authRejectedNotifiedIds.add(meta.id);
        const payload: ConnectionAuthRejectedEvent = {
          id: meta.id,
          host: meta.host,
          port: meta.port,
          statusCode: error.statusCode,
        };
        // Latch BEFORE broadcasting so a renderer that fetches
        // `connections:list` between the broadcast and its own listener
        // registration still replays it (same ordering as the primary).
        authRejectedById.set(meta.id, payload);
        broadcast(CONNECTIONS.AUTH_REJECTED, payload, meta.id);
      }
      logger.warn('Backend pool rejected WebSocket authentication', {
        id,
        statusCode: error.statusCode,
      });
      return;
    }
    logger.warn('Backend pool transport error', { id, error: error.message });
  });
  registerBrowserExecReverseHandler(instance, {
    saveAsset: (params) => instance.request<{ url?: string } | undefined>('note.saveAsset', params),
    backendId: id,
    savedRemote: id !== LOCAL_CONNECTION_ID,
  });
  registerDesktopExecReverseHandler(instance, id);
  // Owner connections only: a guest credential never reports or relays.
  if (!invitedCredential) registerBackendRelayHandler(instance, assistantRelayDeps);
  if (invitedCredential) invitedClientCredentials.set(instance, invitedCredential);
  captureRegistrations.set(id, devConsoleCapture.registerClient(id, id, instance));
  poolLifecycle?.members.set(instance, { id });
  if (poolLifecycle)
    observePool(poolLifecycle, {
      phase: 'member',
      scope: poolLifecycle.scope,
      client: instance,
      generation: observedGeneration!,
    });
  instance.start();
  if (poolLifecycle?.phase === 'stopping') {
    instance.beginRetirement();
    repositoryFeeds.get(instance)?.dispose();
    resourceFeeds.get(instance)?.dispose();
    checkoutFeeds.get(instance)?.dispose();
    selectionFeeds.get(instance)?.dispose();
    nativeReviewFeeds.get(instance)?.dispose();
    poolChanged();
  }
  return instance;
}

/**
 * Register a main-process listener for backend reconnects. Fires each time the
 * shared JsonRpcClient re-establishes the connection after a drop — AND once
 * per client rebuild (e.g. an active re-pair) — so consumers that hold
 * long-lived `events.subscribe` subscriptions (terminal registry, script
 * manager, notification/app-settings services, ACP terminal handler) can
 * re-issue them. Returns a disposer.
 *
 * The handler is attached to the stable {@link backendReconnectForwarder}, NOT
 * to the live client instance, so it survives client swaps: a service registers
 * once and keeps replaying subscriptions against whatever client is current,
 * even across an arbitrary number of client rebuilds.
 */
export function onBackendReconnected(handler: () => void, backendId?: string): () => void {
  poolAuxiliary('external-forwarder');
  // Ensure the local client exists (and is wired into the forwarder) so a
  // reconnect against the default transport actually reaches this handler.
  getLocalBackendClient();
  const listener = (emittingBackendId: string): void => {
    if (emittingBackendId === (backendId ?? LOCAL_CONNECTION_ID)) handler();
  };
  backendReconnectForwarder.on('reconnected', listener);
  return () => backendReconnectForwarder.off('reconnected', listener);
}

/**
 * Register a main-process listener for reconnects on ANY backend, receiving
 * the emitting backend id. For consumers whose state is partitioned per
 * backend (e.g. the user-activity cache) rather than pinned to one id.
 * Returns a disposer.
 */
export function onAnyBackendReconnected(handler: (backendId: string) => void): () => void {
  poolAuxiliary('external-forwarder');
  getLocalBackendClient();
  const listener = (emittingBackendId: string): void => handler(emittingBackendId);
  backendReconnectForwarder.on('reconnected', listener);
  return () => backendReconnectForwarder.off('reconnected', listener);
}

/**
 * Register a main-process listener for daemon JSON-RPC notifications
 * (`events.event` and friends). Fires for every notification on whatever client
 * is currently live. Returns a disposer.
 *
 * Like {@link onBackendReconnected}, the handler is attached to the stable
 * {@link backendNotificationForwarder}, NOT to the live client instance, so it
 * survives client swaps: a service registers once and keeps receiving daemon
 * events against whatever client is current, even across an arbitrary number of
 * client rebuilds.
 */
export function onBackendNotification(
  handler: (notification: JsonRpcNotification) => void,
  backendId?: string,
): () => void {
  poolAuxiliary('external-forwarder');
  // Ensure the local client exists (and is wired into the forwarder) so
  // notifications on the default transport actually reach this handler.
  getLocalBackendClient();
  const listener = (emittingBackendId: string, notification: JsonRpcNotification): void => {
    if (emittingBackendId === (backendId ?? LOCAL_CONNECTION_ID)) handler(notification);
  };
  backendNotificationForwarder.on('notification', listener);
  return () => backendNotificationForwarder.off('notification', listener);
}

/**
 * Register a main-process listener for daemon JSON-RPC notifications on ANY
 * backend, receiving the emitting backend id. For consumers whose state is
 * partitioned per backend (e.g. the notification service's per-backend
 * `agent:idle` subscriptions) rather than pinned to one id. Returns a disposer.
 */
export function onAnyBackendNotification(
  handler: (backendId: string, notification: JsonRpcNotification) => void,
): () => void {
  poolAuxiliary('external-forwarder');
  getLocalBackendClient();
  const listener = (emittingBackendId: string, notification: JsonRpcNotification): void =>
    handler(emittingBackendId, notification);
  backendNotificationForwarder.on('notification', listener);
  return () => backendNotificationForwarder.off('notification', listener);
}

/**
 * Register a main-process listener for backend connection-status transitions
 * (the same values broadcast on `backend:status`). Fires for every status
 * change on whatever client is currently live. Returns a disposer.
 *
 * Attached to the stable {@link backendStatusForwarder}, so a connect-retry
 * `status` listener (app-settings / notification.service `armStatusRetry`)
 * survives client swaps instead of stranding on the disposed client.
 */
export function onBackendStatus(
  handler: (status: ConnectionStatus) => void,
  backendId?: string,
): () => void {
  poolAuxiliary('external-forwarder');
  getLocalBackendClient();
  const listener = (emittingBackendId: string, status: ConnectionStatus): void => {
    if (emittingBackendId === (backendId ?? LOCAL_CONNECTION_ID)) handler(status);
  };
  backendStatusForwarder.on('status', listener);
  return () => backendStatusForwarder.off('status', listener);
}

/**
 * Register a main-process listener for status transitions on ANY backend,
 * receiving the emitting backend id. This is also the "new backend appeared"
 * signal: a freshly pooled client's first `connected` transition flows
 * through here (its first connect is a plain `connected`, never a
 * `reconnected`), so per-backend services can pick up late-opened remotes.
 * Returns a disposer.
 */
export function onAnyBackendStatus(
  handler: (backendId: string, status: ConnectionStatus) => void,
): () => void {
  poolAuxiliary('external-forwarder');
  getLocalBackendClient();
  const listener = (emittingBackendId: string, status: ConnectionStatus): void =>
    handler(emittingBackendId, status);
  backendStatusForwarder.on('status', listener);
  return () => backendStatusForwarder.off('status', listener);
}

interface PendingNotificationBatch {
  instance: JsonRpcClient;
  notifications: JsonRpcNotification[];
}

const pendingNotificationBatches = new Map<string, PendingNotificationBatch>();
let notificationFlushScheduled = false;

function scheduleNotificationFlush(): void {
  if (notificationFlushScheduled) return;
  notificationFlushScheduled = true;
  queueMicrotask(() => {
    notificationFlushScheduled = false;
    flushAllPendingNotifications();
  });
}

function enqueueNotificationBroadcast(
  backendId: string,
  instance: JsonRpcClient,
  notification: JsonRpcNotification,
): void {
  const existing = pendingNotificationBatches.get(backendId);
  if (existing) {
    if (existing.instance !== instance) {
      flushPendingNotifications(backendId);
      pendingNotificationBatches.set(backendId, { instance, notifications: [notification] });
    } else {
      existing.notifications.push(notification);
    }
  } else {
    pendingNotificationBatches.set(backendId, { instance, notifications: [notification] });
  }
  scheduleNotificationFlush();
}

function flushPendingNotifications(backendId: string): void {
  const entry = pendingNotificationBatches.get(backendId);
  if (!entry) return;
  pendingNotificationBatches.delete(backendId);
  if (entry.notifications.length === 0) return;
  if (backendClients.get(backendId) !== entry.instance) return;
  sendToWindows(BACKEND.NOTIFICATION_BATCH, entry.notifications, backendId);
}

function flushAllPendingNotifications(): void {
  if (pendingNotificationBatches.size === 0) return;
  for (const backendId of [...pendingNotificationBatches.keys()]) {
    flushPendingNotifications(backendId);
  }
}

/**
 * Broadcast a payload to live renderer windows, optionally scoped to one backend.
 * `backend:status` is refused at compile time: send it through
 * {@link broadcastBackendStatus}, which always names the backend.
 */
function broadcast<C extends string>(
  // A literal channel other than `backend:status`; a widened `string` is
  // refused too, since it could carry the status channel past this guard.
  channel: C & (string extends C ? never : C extends typeof BACKEND.STATUS ? never : unknown),
  payload: unknown,
  backendId?: string,
): void {
  sendToWindows(channel, payload, backendId);
}

/** Delivery for {@link broadcast} and {@link broadcastBackendStatus}; do not call it directly. */
function sendToWindows(channel: string, payload: unknown, backendId?: string): void {
  if (channel !== BACKEND.NOTIFICATION_BATCH) {
    if (backendId !== undefined) {
      flushPendingNotifications(backendId);
    } else {
      flushAllPendingNotifications();
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    // A window's own renderer plus its machine views (machine rail), each
    // bound to its own backend.
    for (const renderer of getRendererWebContents(win)) {
      if (backendId && getBackendIdForWebContents(renderer) !== backendId) continue;
      try {
        renderer.send(channel, payload);
      } catch (error) {
        logger.warn('Failed to broadcast backend message', {
          channel,
          windowId: win.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

/** Per-push overrides: the event's own status and its markers. */
type BackendStatusEventOptions = Pick<BuildBackendStatusOptions, 'status' | 'extras'>;

/**
 * The `backend:status` payload for one backend's windows: the client's live
 * state plus this backend's daemon-update marker. Every scoped status push and
 * the get-status reply go through here so they carry the same fields.
 */
function backendStatusPayload(
  backendId: string,
  client: BackendStatusSource,
  options: BackendStatusEventOptions = {},
): BackendStatusPayload {
  return buildBackendStatusPayload(client, {
    pinnedVersion: getPinnedVersion(),
    updateMarker: daemonUpdateMarker(backendId),
    sidecarStarting: backendId === LOCAL_CONNECTION_ID && isSidecarStarting(),
    ...options,
  });
}

/** Push `backendId`'s status to that backend's windows only. */
function broadcastBackendStatus(
  backendId: string,
  client: BackendStatusSource,
  options?: BackendStatusEventOptions,
): void {
  sendToWindows(BACKEND.STATUS, backendStatusPayload(backendId, client, options), backendId);
}

/** Resolve a renderer invoke event to the client bound to its window's backend. */
export function getBackendClientForIpcEvent(event?: Electron.IpcMainInvokeEvent): {
  backendId: string;
  client: JsonRpcClient;
} {
  const backendId = event?.sender ? getBackendIdForWebContents(event.sender) : LOCAL_CONNECTION_ID;
  return { backendId, client: getBackendClientForId(backendId) };
}

/**
 * Consume a `protocolVersion` from a `client.hello` handshake (T15).
 *
 * `connectionMeta` is the pool member's failure-event identity (built from its
 * config): `null` for the local/UDS client, the remote's identity otherwise.
 *   - Local handshake → record the value as the baseline `localProtocolVersion`.
 *   - Remote handshake → compare its **major** against the local baseline (see
 *     {@link resolveLocalProtocolBaseline}); on a mismatch latch it in the
 *     sticky {@link protocolMismatchById} AND broadcast a single non-blocking
 *     `connections:protocol-mismatch` notice (the connection still proceeds —
 *     warn-but-allow). An unknown/absent version on either side surfaces
 *     nothing. Latched per connection id and broadcast to that backend's
 *     windows only.
 */
function handleHelloProtocolVersion(
  protocolVersion: string | null,
  connectionMeta: { id: string; host: string; port: number } | null,
): void {
  const meta = connectionMeta;
  if (!meta) {
    // Local sidecar / env default: remember the baseline protocolVersion.
    if (protocolVersion) localProtocolVersion = protocolVersion;
    return;
  }
  if (protocolMismatchNotifiedIds.has(meta.id)) return;
  const localBaseline = resolveLocalProtocolBaseline();
  if (compareProtocolMajor(localBaseline, protocolVersion) !== 'mismatch') return;
  protocolMismatchNotifiedIds.add(meta.id);
  const payload: ConnectionProtocolMismatchEvent = {
    id: meta.id,
    host: meta.host,
    port: meta.port,
    // Both are non-null: `compareProtocolMajor` only returns 'mismatch' when both parse.
    localProtocolVersion: localBaseline as string,
    remoteProtocolVersion: protocolVersion as string,
    // A pool member is only built for a window the user pointed at that
    // backend (boot restore included), so the advisory is always modal-worthy
    // (`'switch'` is the legacy wire value for a user-initiated connect).
    origin: 'switch',
  };
  // Latch BEFORE broadcasting so a renderer that fetches `connections:list`
  // between the broadcast and its own listener registration still replays it.
  protocolMismatchById.set(meta.id, payload);
  logger.warn('Remote backend protocol version differs from local (warn-only)', {
    id: meta.id,
    localProtocolVersion: localBaseline,
    remoteProtocolVersion: protocolVersion,
  });
  // Scoped to the mismatching backend's windows — primary or pooled — so
  // windows bound to other backends never surface this backend's advisory.
  broadcast(CONNECTIONS.PROTOCOL_MISMATCH, payload, meta.id);
}

/**
 * Resolve the local intentd protocolVersion baseline for the compat check.
 *
 * Prefers the local renderer client's own `client.hello` value
 * ({@link localProtocolVersion}) when available, and falls back to the sidecar
 * manager's stable startup-probe value ({@link getLocalDaemonProtocolVersion})
 * — which survives client disposal — so a remote connect before the local
 * hello resolved still has a baseline to compare against (cloudlands-fe#823).
 */
function resolveLocalProtocolBaseline(): string | null {
  return localProtocolVersion ?? getLocalDaemonProtocolVersion();
}

/** Normalize a thrown error into a serializable IPC error payload. */
function toErrorPayload(error: unknown): {
  code: string;
  message: string;
  data: unknown;
  rpcCode?: number;
} {
  if (error instanceof JsonRpcError) return error.toErrorPayload();
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'TRANSPORT_ERROR', message, data: { code: 'TRANSPORT_ERROR' } };
}

// ============================================================================
// Multi-backend connect: open orchestration + connections registry IPC.
// ============================================================================

/**
 * Pull the hostname out of a `host.status` or guest-safe `system.status`
 * result. Both carry `{ hostname, prettyHostname?, ... }`. Prefers a trimmed non-empty
 * `prettyHostname` (the human-friendly machine name, e.g. macOS ComputerName)
 * over the network `hostname`; returns `null` when neither is present so
 * callers keep the `host:port` fallback.
 */
function extractHostname(result: unknown): string | null {
  if (result && typeof result === 'object') {
    const { hostname, prettyHostname } = result as {
      hostname?: unknown;
      prettyHostname?: unknown;
    };
    for (const value of [prettyHostname, hostname]) {
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  return null;
}

/**
 * Label a freshly-connected remote by its hostname (T14). Reuses the live
 * client's `host.status` capability probe (guest sessions use the admitted
 * `system.status` projection instead) to read the remote machine's hostname,
 * persists it on the connection record, and re-broadcasts the list so the menu upgrades `host:port` to
 * `hostname (host:port)`.
 *
 * Fire-and-forget by design: it must never block or fail an open. The
 * status request queues until the fresh socket connects, so awaiting it
 * inline would stall the open on a slow/unreachable remote — instead the
 * label upgrades asynchronously once the hostname arrives. Any failure
 * (unreachable, malformed result, store write error) is swallowed with a warn;
 * the connection keeps its `host:port` label. Results that arrive after the
 * backend's client was disposed are discarded (monorepo#2221).
 */

function captureRemoteHostnameOwned(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('captureRemoteHostname', parent, (owner) =>
    captureRemoteHostnameOriginal(id, owner),
  );
}

// One generation across hello captures and renderer polls: the newest request owns the label.
const guestHostnameReads = new WeakMap<JsonRpcClient, number>();
function beginGuestHostnameRead(
  id: string,
  client: JsonRpcClient,
): guestSessionsStore.InvitedCommitGuard | undefined {
  const admitted = invitedConnectionGuards.get(id);
  if (!admitted?.()) return undefined;
  const generation = (guestHostnameReads.get(client) ?? 0) + 1;
  guestHostnameReads.set(client, generation);
  return Object.assign(
    () =>
      backendClients.get(id) === client &&
      admitted() &&
      guestHostnameReads.get(client) === generation,
    { credential: admitted.credential },
  );
}

function refreshGuestHostname(
  id: string,
  result: unknown,
  guard: guestSessionsStore.InvitedCommitGuard,
  parent?: PoolOwner,
): Promise<void> {
  return poolWork('refreshGuestHostname', parent, async (owner) => {
    try {
      if (!guard()) return;
      const name = collaborationMachineName(result);
      const renamed = !!name && (await guestSessionsStore.setHostname(id, name, guard));
      // `system.status` reports the machine's kind in its `host` block.
      const kind = extractDeviceKind((result as { host?: unknown } | null)?.host);
      const kindChanged =
        !!kind && (await guestSessionsStore.setDetectedDeviceKind(id, kind, guard));
      if (renamed || kindChanged) await broadcastGuestSessionsChangedOwned(owner);
    } catch (error) {
      recordPoolError(owner, error);
      logger.warn('Failed to refresh collaboration machine name', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

async function captureRemoteHostnameOriginal(id: string, owner?: PoolOwner): Promise<void> {
  try {
    // Snapshot this backend's pooled client; the id-keyed pool lookup below
    // protects against a stale capture after the client is disposed.
    const client = poolClient(owner, getBackendClientForId(id));
    const guard = beginGuestHostnameRead(id, client);
    const guest = await guestSessionsStore.findById(id);
    if (guest && !guard?.()) return;
    const result = await observeStatus(client, 'captureRemoteHostname', owner, () =>
      poolRequest(owner, client, guest ? 'system.status' : 'host.status'),
    );
    const hostname = extractHostname(result);
    const deviceKind = extractDeviceKind(result);
    // Drop the result when this backend's client changed mid-flight — the
    // snapshot client may have answered just before its disposal.
    if (backendClients.get(id) === client) {
      if (guest) {
        if (!guard?.()) return;
        await refreshGuestHostname(id, result, guard, owner);
        return;
      }
      const osChanged = setConnectedHostPlatform(id, result);
      const kindChanged = await connectionsStore.setDetectedDeviceKind(id, deviceKind);
      if (hostname) await connectionsStore.setHostname(id, hostname);
      if (hostname || kindChanged || osChanged) await broadcastConnectionsChangedOwned(owner);
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to capture remote hostname for connection label', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function extractDeviceKind(result: unknown): DetectedDeviceKind | null {
  if (!result || typeof result !== 'object') return null;
  const value = (result as { deviceKind?: unknown }).deviceKind;
  return isDetectedDeviceKind(value) ? value : null;
}

/**
 * Pull `{ id, title }` refs out of a `workspace.list` result (PROTOCOL §5 —
 * `{ workspaces: [{ id, title, ... }] }`); null when the payload is not that
 * shape, so a malformed answer never overwrites the cached list.
 */
function extractWorkspaceRefs(result: unknown): GuestWorkspaceRef[] | null {
  const rows = (result as { workspaces?: unknown } | null)?.workspaces;
  if (!Array.isArray(rows)) return null;
  const refs: GuestWorkspaceRef[] = [];
  for (const row of rows) {
    const { id, title } = (row ?? {}) as { id?: unknown; title?: unknown };
    if (typeof id !== 'string' || typeof title !== 'string') return null;
    refs.push({ id, title });
  }
  return refs;
}

/**
 * Per-session count of local membership edits (per-workspace *Leave*). A
 * hydration snapshot requested before an edit describes a membership that no
 * longer holds, so it must never be written over the edit — a
 * `workspace.list` answer that predates a successful *Leave* would otherwise
 * restore the left workspace.
 */
const guestMembershipEpochs = new Map<string, number>();

function bumpGuestMembershipEpoch(id: string): void {
  guestMembershipEpochs.set(id, (guestMembershipEpochs.get(id) ?? 0) + 1);
}

/**
 * Per-session generation of the latest hydration read issued. Only that read
 * may commit: two hello-triggered `workspace.list` calls on the same pooled
 * client can answer out of order, and the older answer must not overwrite
 * the newer membership.
 */
const guestHydrationReads = new Map<string, number>();

/**
 * Hydrate a guest session's joined-workspace list from the host once its
 * connection is up (every (re)connect hello, like {@link captureRemoteHostname}).
 * The local list is only a last-known cache: rows imported by keychain sync
 * (which never carries the list) and rows written before the field existed
 * have none, and a membership removed on the host must not linger. The
 * guest connection's `workspace.list` is membership-filtered by the daemon,
 * so its rows ARE the joined workspaces; the store reconciles by id. Fail-soft:
 * an unreachable host, a refusal or a malformed answer keeps the cached list.
 * A snapshot is discarded when the pooled client was replaced, a newer read
 * was issued, or a local membership edit happened while it was in flight.
 * The same fences are re-checked by the store at the commit boundary, so a
 * mutation queued ahead of the write (a same-daemon re-join replacing the
 * record, a *Leave*) also discards it; an edit that lands during the store
 * write itself is queued behind it by the store and wins.
 */

function hydrateGuestWorkspacesOwned(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('hydrateGuestWorkspaces', parent, (owner) =>
    hydrateGuestWorkspacesOriginal(id, owner),
  );
}

async function hydrateGuestWorkspacesOriginal(id: string, owner?: PoolOwner): Promise<void> {
  try {
    const guard = invitedConnectionGuards.get(id);
    const original = owner ? poolClient(owner, getBackendClientForId(id)) : undefined;
    if (!guard?.() || (await guestSessionsStore.findById(id)) === null) return;
    const client = original ?? poolClient(owner, getBackendClientForId(id));
    if (owner && backendClients.get(id) !== client) return;
    const epoch = guestMembershipEpochs.get(id);
    const read = (guestHydrationReads.get(id) ?? 0) + 1;
    guestHydrationReads.set(id, read);
    const stillValid = Object.assign(
      () =>
        guard() &&
        backendClients.get(id) === client &&
        guestHydrationReads.get(id) === read &&
        guestMembershipEpochs.get(id) === epoch,
      { credential: guard.credential },
    );
    const result = await collectListPages(
      (params) => poolRequest<Record<string, unknown>>(owner, client, 'workspace.list', params),
      undefined,
      'workspaces',
    );
    if (!stillValid()) return;
    const refs = extractWorkspaceRefs(result);
    if (refs === null) {
      logger.warn('Ignoring malformed workspace.list from guest host', { id });
      return;
    }
    if (await guestSessionsStore.setWorkspaces(id, refs, stillValid)) {
      await broadcastGuestSessionsChangedOwned(owner);
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to hydrate guest workspaces from host', {
      id,
      code: revokeFailureCode(error),
    });
  }
}

/**
 * Per-session hydration gate: `true` while a hydration is in flight AND a
 * trailing one was requested meanwhile, `false` while one is in flight with
 * nothing pending, absent when idle.
 */
const guestWorkspaceRefreshPending = new Map<string, boolean>();

/**
 * Event-driven {@link hydrateGuestWorkspaces}, single-flight with trailing
 * coalesce: host events arriving while a read is in flight collapse into at
 * most one follow-up read once it settles, so a burst costs at most two
 * `workspace.list` calls instead of one per event. The hello path calls
 * {@link hydrateGuestWorkspaces} directly — its read-generation fence already
 * settles two hellos on one client.
 */
function requestGuestWorkspaceRefresh(id: string, parent?: PoolOwner): void {
  if (poolLifecycle && poolLifecycle.phase !== 'active' && !parent) return;
  if (guestWorkspaceRefreshPending.has(id)) {
    guestWorkspaceRefreshPending.set(id, true);
    return;
  }
  void poolWork('guest-refresh-loop', parent, async (owner) => {
    do {
      guestWorkspaceRefreshPending.set(id, false);
      await hydrateGuestWorkspacesOwned(id, owner);
    } while (guestWorkspaceRefreshPending.get(id));
    guestWorkspaceRefreshPending.delete(id);
  });
}

/** Host events that can change a guest's cached `{ id, title }` list. */
const GUEST_WORKSPACE_EVENT_TYPES = ['workspace:updated', 'workspace:deleted'];

/**
 * Subscribe a guest session's pooled client to the host's workspace events
 * (PROTOCOL §6.2) so a rename or a membership removal refreshes the cached
 * joined-workspace list without waiting for the next reconnect hello. The
 * caller runs it once per transport generation and matches notifications
 * strictly on the returned id. Resolves `undefined` for a paired (owner)
 * backend, a replaced client, or a failure (fail-soft: the next hello on the
 * same socket retries, and the cache still refreshes on every hello).
 *
 * `isCurrent` is re-checked after the registry read, BEFORE the request goes
 * out: the read is a real file read, and a socket that dropped and redialed
 * while it was pending already cleared the caller's guard, so a request from
 * here would land a second lease on the new socket (`request()` waits across
 * a non-connected status instead of failing).
 */

function subscribeGuestWorkspaceEventsOwned(
  id: string,
  client: JsonRpcClient,
  isCurrent: () => boolean,
  hostMembership = false,
  parent?: PoolOwner,
): Promise<string | undefined> {
  return poolWork('subscribeGuestWorkspaceEvents', parent, (owner) =>
    subscribeGuestWorkspaceEventsOriginal(id, client, isCurrent, hostMembership, owner),
  );
}

async function subscribeGuestWorkspaceEventsOriginal(
  id: string,
  client: JsonRpcClient,
  isCurrent: () => boolean,
  hostMembership = false,
  owner?: PoolOwner,
): Promise<string | undefined> {
  try {
    poolClient(owner, client);
    if ((await guestSessionsStore.findById(id)) === null) return undefined;
    if (!isCurrent()) return undefined;
    const result = (await poolRequest(owner, client, 'events.subscribe', {
      eventTypes: hostMembership
        ? [...GUEST_WORKSPACE_EVENT_TYPES, 'workspace:created', 'host:members-changed']
        : GUEST_WORKSPACE_EVENT_TYPES,
    })) as { subscriptionId?: unknown } | undefined;
    if (!isCurrent()) return undefined;
    if (typeof result?.subscriptionId !== 'string' || !result.subscriptionId) {
      logger.warn('events.subscribe for guest workspace events returned no subscriptionId', {
        id,
      });
      return undefined;
    }
    return result.subscriptionId;
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('events.subscribe for guest workspace events failed', {
      id,
      code: revokeFailureCode(error),
    });
    return undefined;
  }
}

/**
 * Whether a daemon notification is a `workspace:updated` / `workspace:deleted`
 * on the guest subscription that can change the cached list: a title change,
 * the removed member's final `removedPrincipalId` delta (§6.5, multiplayer
 * unshare), or a deletion. Other deltas (the debounced `lastActivity` push,
 * status/attention flips) never touch `{ id, title }` and must not cost a
 * `workspace.list` round trip.
 */
function isGuestWorkspaceRefreshEvent(
  notification: JsonRpcNotification,
  subscriptionId: string | undefined,
  hostMembership = false,
): boolean {
  if (subscriptionId === undefined || notification.method !== 'events.event') return false;
  const params = notification.params as
    { subscriptionId?: unknown; event?: { type?: unknown; data?: unknown } } | undefined;
  if (params?.subscriptionId !== subscriptionId) return false;
  const type = params.event?.type;
  if (hostMembership && (type === 'workspace:created' || type === 'host:members-changed'))
    return true;
  if (type === 'workspace:deleted') return true;
  if (type !== 'workspace:updated') return false;
  const changes = (params.event?.data as { changes?: unknown } | undefined)?.changes as
    { title?: unknown; removedPrincipalId?: unknown } | undefined;
  return typeof changes?.title === 'string' || typeof changes?.removedPrincipalId === 'string';
}

/**
 * Capture the synthesized local record's kind from the connected daemon.
 *
 * The same `host.status` result is this machine's own identification, so it
 * also feeds the REV-2 `client.hello` host triple: when `prettyHostname` /
 * `deviceKind` change from what the connect-time handshake presented, the
 * local client re-hellos so the daemon's `client.list` row (what OTHER
 * clients see when picking a browser target) reflects the learned identity.
 * Remote backends are never re-helloed here — they describe a different host.
 */

/**
 * Capture the providers a connected daemon (local or a saved remote) reports
 * installed, via `host.providerDiscovery`, for the Settings → Machines row.
 * Runs on every (re)connect hello, so a provider installed or removed while
 * connected shows up after the next reconnect. Guest sessions are skipped
 * (they never appear in the Machines list). Fail-soft: an error or malformed
 * answer leaves the row's providers unknown (nothing shown). A result from a
 * client replaced mid-flight is dropped.
 */
function captureConnectedProvidersOwned(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('captureConnectedProviders', parent, (owner) =>
    captureConnectedProvidersOriginal(id, owner),
  );
}

async function captureConnectedProvidersOriginal(id: string, owner?: PoolOwner): Promise<void> {
  try {
    const client = backendClients.get(id);
    if (!client) return;
    // Bind this owner to the member before any await, like the hostname capture.
    poolClient(owner, client);
    if (id !== LOCAL_CONNECTION_ID && (await guestSessionsStore.findById(id))) return;
    const result = await requestSharedProviderDiscovery(client, {
      force: true,
      request: () => poolRequest(owner, client, 'host.providerDiscovery', {}),
    });
    if (backendClients.get(id) !== client) return;
    const providers = extractInstalledProviders(result);
    if (providers) connectedInstalledProviders.set(id, providers);
    else connectedInstalledProviders.delete(id);
    if (refreshConnectedProviders(id)) await broadcastConnectionsChangedOwned(owner);
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to capture installed providers for the Machines list', {
      connectionId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function isExecutionContextChangedEvent(notification: JsonRpcNotification): boolean {
  if (notification.method !== 'events.event') return false;
  const params = notification.params as { event?: { type?: unknown } } | undefined;
  return params?.event?.type === 'host:execution-context-changed';
}

/**
 * Capture which providers a connected daemon (local or a saved remote) has
 * enabled, via `host.executionContext` `enabledProviderIds`, so its Settings →
 * Machines row hides installed-but-disabled providers. Runs on every
 * (re)connect hello and on `host:execution-context-changed`; only the latest
 * read for a connection applies. Guest sessions are skipped. Fail-soft: an error or a host without the projection leaves
 * enablement unknown, which keeps showing every installed provider. A result
 * from a client replaced mid-flight is dropped.
 */
function captureConnectedEnabledProvidersOwned(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('captureConnectedEnabledProviders', parent, (owner) =>
    captureConnectedEnabledProvidersOriginal(id, owner),
  );
}

async function captureConnectedEnabledProvidersOriginal(
  id: string,
  owner?: PoolOwner,
): Promise<void> {
  const client = backendClients.get(id);
  if (!client) return;
  const generation = (enabledProviderReadGenerations.get(id) ?? 0) + 1;
  enabledProviderReadGenerations.set(id, generation);
  const current = () =>
    backendClients.get(id) === client && enabledProviderReadGenerations.get(id) === generation;
  try {
    // Bind this owner to the member before any await, like the hostname capture.
    poolClient(owner, client);
    if (id !== LOCAL_CONNECTION_ID && (await guestSessionsStore.findById(id))) return;
    const result = await poolRequest(owner, client, 'host.executionContext', {});
    if (!current()) return;
    const enabled = extractEnabledProviderIds(result);
    if (enabled) connectedEnabledProviderIds.set(id, enabled);
    else connectedEnabledProviderIds.delete(id);
  } catch (error) {
    recordPoolError(owner, error);
    if (!current()) return;
    connectedEnabledProviderIds.delete(id);
    logger.warn('Failed to capture enabled providers for the Machines list', {
      connectionId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (refreshConnectedProviders(id)) await broadcastConnectionsChangedOwned(owner);
}

function captureLocalDeviceKindOwned(parent?: PoolOwner): Promise<void> {
  return poolWork('captureLocalDeviceKind', parent, (owner) =>
    captureLocalDeviceKindOriginal(owner),
  );
}

async function captureLocalDeviceKindOriginal(owner?: PoolOwner): Promise<void> {
  try {
    const client = backendClients.get(LOCAL_CONNECTION_ID);
    if (!client) return;
    const result = await observeStatus(client, 'captureLocalDeviceKind', owner, () =>
      poolRequest(owner, client, 'host.status'),
    );
    if (backendClients.get(LOCAL_CONNECTION_ID) !== client) return;
    const osChanged = setConnectedHostPlatform(LOCAL_CONNECTION_ID, result);
    const identityChanged = setLocalHostIdentity(result);
    const kindChanged = await connectionsStore.setDetectedDeviceKind(
      LOCAL_CONNECTION_ID,
      extractDeviceKind(result),
    );
    // A new `prettyHostname` renames the local Machines row (`machineName`).
    if (kindChanged || identityChanged || osChanged) {
      await broadcastConnectionsChangedOwned(owner);
    }
    if (identityChanged && backendClients.get(LOCAL_CONNECTION_ID) === client) {
      // The pooled client merges the persisted identity + capabilities into
      // every caller-issued hello, so this presents the full REV-2 params.
      await poolRequest(owner, client, 'client.hello', {});
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to capture local device kind', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Pull the `updateSupported` flag out of a `system.status` result. Returns
 * `null` when the field is absent or malformed (a daemon too old to report
 * it) so callers persist "unknown" for a conclusive-but-flagless response.
 */
function extractUpdateSupported(result: unknown): boolean | null {
  if (result && typeof result === 'object') {
    const value = (result as { updateSupported?: unknown }).updateSupported;
    if (typeof value === 'boolean') return value;
  }
  return null;
}

/**
 * Capture whether a freshly-connected remote's daemon supports self-update
 * (`exactUpdateSupported` from `system.status`) and persist it on the connection
 * record, following the `captureRemoteHostname` capture pattern. Runs on
 * every (re)connect hello so a daemon upgrade/downgrade (or a supervision
 * change) refreshes the stored flag; the renderer gates the Update affordance
 * on it. The same response also refreshes the stored tailcat tunnel endpoint
 * (`tcAddress`, PROTOCOL §12.3) used as a connect-race candidate when it is
 * present; an omitted one keeps the last known address (see
 * {@link extractTcAddress}), and the
 * candidate-host list (`localIps`) for records whose "detect all backend IPs"
 * option is on — `server.pairingInfo` (the {@link refreshRemoteHosts} path)
 * is local-only on the daemon, so this is how REMOTE records converge on the
 * backend's current interfaces. `system.status` `localIps` is the DIAGNOSTIC
 * surface (PROTOCOL §system.status): it keeps bound loopback entries and is
 * empty while the listener is down, so loopback is filtered out first and an
 * empty result leaves the stored list untouched (never wiping candidates on a
 * listener-down answer). A SUCCESSFUL response lacking a boolean field (a
 * daemon too old to report it — e.g. the machine's daemon was replaced/downgraded) is a
 * conclusive "unknown" and clears any previously-stored flag to `null`, so a
 * stale `true` never keeps offering Update against a daemon whose capability
 * is no longer known. Only a FAILED request
 * (unreachable, method unknown, store write error) is fail-soft: swallowed
 * with a warn, stored value kept as-is. Results that arrive after the
 * backend's client was disposed are discarded (monorepo#2221). Never called
 * for the local entry.
 */

/**
 * Detect the remote's running mode on every connect (reported
 * `server.daemonMode`, else the `node-mode` refusal probe) and store it, so a
 * node moves to Nodes and a re-set-up daemon moves back to Machines. Unknown
 * (transport failure) keeps the stored value until the next connect.
 */
function captureRemoteDaemonModeOwned(
  id: string,
  hello: unknown,
  parent?: PoolOwner,
): Promise<void> {
  return poolWork('captureRemoteDaemonMode', parent, async (owner) => {
    try {
      const client = poolClient(owner, getBackendClientForId(id));
      const mode = await detectDaemonMode(hello, (method, params, options) =>
        poolRequest(owner, client, method, params, options),
      );
      if (!mode || backendClients.get(id) !== client) return;
      if (await connectionsStore.setDaemonMode(id, mode))
        await broadcastConnectionsChangedOwned(owner);
    } catch (error) {
      logger.warn('Failed to capture remote daemon mode', {
        connectionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function captureRemoteUpdateSupportedOwned(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('captureRemoteUpdateSupported', parent, (owner) =>
    captureRemoteUpdateSupportedOriginal(id, owner),
  );
}

async function captureRemoteUpdateSupportedOriginal(id: string, owner?: PoolOwner): Promise<void> {
  try {
    // Snapshot this backend's pooled client; the id-keyed pool lookup below
    // protects against a stale capture after the client is disposed.
    const client = poolClient(owner, getBackendClientForId(id));
    const guard = invitedConnectionGuards.get(id);
    const guest = await guestSessionsStore.findById(id);
    if (guest && !guard?.()) return;
    const result = await poolRequest(owner, client, 'system.status');
    const supported =
      result &&
      typeof result === 'object' &&
      'exactUpdateSupported' in result &&
      typeof result.exactUpdateSupported === 'boolean'
        ? result.exactUpdateSupported
        : null;
    const tcAddress = extractTcAddress(result);
    // Loopback entries are only reachable from the backend itself (the
    // daemon's pairing surfaces filter them the same way); an empty list
    // after filtering (listener down, loopback-only bind) is not persisted.
    const ips = (extractLocalIps(result) ?? []).filter((ip) => !isLoopbackHost(ip));
    // Drop the result when this backend's client changed mid-flight — the
    // snapshot client may have answered just before its disposal.
    if (backendClients.get(id) === client) {
      // A guest session keeps its route metadata in the guest registry: the
      // tunnel address and interface list learned here replace the invite-time
      // envelope so later reconnects and keychain sync carry current routes.
      // Guests never gate an Update affordance, so `updateSupported` is not
      // recorded for them.
      if (guest) {
        if (!guard?.()) return;
        const rawTc = (result as { tcAddress?: unknown } | null)?.tcAddress;
        const guestTcChanged =
          (rawTc === null || (typeof rawTc === 'string' && rawTc.length > 0)) &&
          (await guestSessionsStore.setTcAddress(id, rawTc, guard));
        const guestHostsChanged =
          guest.detectHosts !== false &&
          ips.length > 0 &&
          backendClients.get(id) === client &&
          (await guestSessionsStore.setHosts(id, ips, guard));
        if (guestTcChanged || guestHostsChanged) await broadcastGuestSessionsChangedOwned(owner);
        return;
      }
      const changed = await connectionsStore.setUpdateSupported(id, supported);
      // The tc address is stable: a response without one (tunnel sidecar
      // down or restarting) keeps the last known route.
      const tcChanged = tcAddress !== null && (await connectionsStore.setTcAddress(id, tcAddress));
      // Re-check after the awaited writes above: a disconnect/replacement
      // during them must not let the disposed client's answer overwrite the
      // replacement connection's candidate list.
      const hostsChanged =
        ips.length > 0 &&
        (await connectionsStore.getDetectHosts(id)) &&
        backendClients.get(id) === client &&
        (await connectionsStore.setHosts(id, ips));
      if (changed || tcChanged || hostsChanged) await broadcastConnectionsChangedOwned(owner);
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to capture remote updateSupported flag', {
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Capture whether the adopted external LOCAL daemon supports self-update
 * (`updateSupported` from `system.status`), mirroring
 * {@link captureRemoteUpdateSupported} but storing the flag in the
 * connection-mode module state (the local entry is synthesized, never
 * persisted). Runs from the local `onHelloResult` branch on every
 * (re)connect. Only an `external` connection mode over UDS captures —
 * sidecar/unresolved modes and non-UDS transports clear the flag to `null`
 * (unknown). A (re)connect first resets a previously-captured flag to `null`
 * synchronously — the daemon behind the socket may have been replaced, so the
 * old value must not be advertised during the capture window — which also
 * makes a FAILED request conclude as "unknown" rather than retaining a stale
 * value (the failure itself stays fail-soft: swallowed with a warn). A
 * successful flagless response is a conclusive "unknown" and stays `null` the
 * same way. Results that arrive after the local client was disposed/replaced
 * are discarded (monorepo#2221). Broadcasts `connections:changed` only when
 * the value actually changed; a changed capture also re-pushes
 * `backend:status` so the daemon-health saga's behind-pin suppression sees
 * the flag-bearing transport payload (its earlier connected status is emitted
 * before this capture resolves).
 */
function captureLocalUpdateSupported(): Promise<void> {
  return captureLocalUpdateSupportedOwned();
}

function captureLocalUpdateSupportedOwned(parent?: PoolOwner): Promise<void> {
  return poolWork('captureLocalUpdateSupported', parent, (owner) =>
    captureLocalUpdateSupportedOriginal(owner),
  );
}

async function captureLocalUpdateSupportedOriginal(owner?: PoolOwner): Promise<void> {
  try {
    // Snapshot the pooled local client; the pool lookup below protects
    // against a stale capture after the client is disposed/replaced.
    const client = backendClients.get(LOCAL_CONNECTION_ID);
    if (!client) return;
    poolClient(owner, client);
    if (getConnectionMode() !== 'external' || client.getConfig().transport !== 'uds') {
      if (getLocalUpdateSupported() !== null) {
        setLocalUpdateSupported(null);
        await broadcastConnectionsChangedOwned(owner);
      }
      return;
    }
    // Reset before the async capture: the connected daemon's capability is
    // unknown until this hello's own capture answers, and the reset runs
    // synchronously within the hello callback so no broadcast in the capture
    // window carries the previous daemon's flag.
    if (getLocalUpdateSupported() !== null) {
      setLocalUpdateSupported(null);
      await broadcastConnectionsChangedOwned(owner);
    }
    const result = await poolRequest(owner, client, 'system.status');
    const supported = extractUpdateSupported(result);
    // Drop the result when the local client changed mid-flight — the
    // snapshot client may have answered just before its disposal.
    if (backendClients.get(LOCAL_CONNECTION_ID) === client) {
      if (getLocalUpdateSupported() !== supported) {
        setLocalUpdateSupported(supported);
        await broadcastConnectionsChangedOwned(owner);
        // The daemon-health saga decides the passive mismatch warning from
        // `backend:status`, whose connected event precedes this capture —
        // push a flag-bearing status so its behind-pin suppression can
        // resolve (see daemon-health-saga `maybeNotifyVersionMismatch`).
        broadcastBackendStatus(LOCAL_CONNECTION_ID, client);
      }
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.warn('Failed to capture local updateSupported flag', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Re-run the local updateSupported capture after the startup connection-mode
 * resolution (see {@link captureLocalUpdateSupported}). The pooled local
 * client is constructed — and its hello can resolve — during `setupConfigIPC`,
 * BEFORE `startIntentdSidecar` resolves the mode, so an adopted external
 * daemon's hello-time capture sees `unknown` and skips, and nothing re-runs it
 * while the socket stays connected (the Devices row then shows the behind-pin
 * dot without the Update menu). Called by the sidecar manager whenever it
 * resolves an `external` mode; a no-op when no local client exists yet (the
 * eventual hello captures with the mode already resolved).
 */
export function refreshLocalUpdateSupported(): Promise<void> {
  return captureLocalUpdateSupported();
}

/**
 * Refresh a remote connection's candidate-host list from the live backend's
 * `server.pairingInfo` (#1746). Skipped when the record's "detect all backend
 * IPs" option is off. Fire-and-forget / fail-soft by design — the daemon
 * currently answers `server.pairingInfo` only on LOCAL (UDS) connections and
 * rejects remote callers with -32001 ("server.* methods are local-only"), so
 * until the daemon relaxes that gating this refresh quietly no-ops; the stored
 * host list keeps whatever candidates it already has, and the multi-host
 * reconnect racing still applies. When the daemon does answer, the persisted
 * list tracks the backend's current interfaces on every connect, and the same
 * response also refreshes the stored tunnel tc address (PROTOCOL §12.3) when
 * it carries one. The every-connect `system.status` capture
 * ({@link captureRemoteUpdateSupported}) is what actually refreshes remote
 * records today: it covers the tc address for records whose detectHosts is
 * off (this path early-returns for those) AND the candidate-host list from
 * the remotely-served `localIps` (loopback-filtered) for records with
 * detectHosts on.
 */

function refreshRemoteHostsOwned(
  id: string,
  parent?: PoolOwner,
  tunnelEnabled?: boolean,
): Promise<void> {
  return poolWork('refreshRemoteHosts', parent, (owner) =>
    refreshRemoteHostsOriginal(id, owner, tunnelEnabled),
  );
}

/**
 * `tunnelEnabled` is set after the user toggled the remote's tunnel: turning
 * it off is the one conclusive signal that clears the stored tc address.
 */
async function refreshRemoteHostsOriginal(
  id: string,
  owner?: PoolOwner,
  tunnelEnabled?: boolean,
): Promise<void> {
  try {
    // Snapshot this backend's pooled client BEFORE the first await: a
    // concurrent disconnect/reconnect replaces the pool entry, and querying
    // the NEW client here would persist another socket's answer.
    const client = poolClient(owner, getBackendClientForId(id));
    // A guest session has no detect-hosts opt-out: the invite envelope's
    // list is always refreshed from the daemon's current interfaces.
    const isGuest = (await guestSessionsStore.findById(id)) !== null;
    // Invited routes come from authenticated system.status, never owner-only pairingInfo.
    if (isGuest) return;
    const detectHosts = await connectionsStore.getDetectHosts(id);
    if (!detectHosts && tunnelEnabled === undefined) return;
    const result = await poolRequest(owner, client, 'server.pairingInfo');
    const ips = extractLocalIps(result);
    // Drop the result when this backend's client changed mid-flight — the
    // snapshot client may have answered just before its disposal.
    if (backendClients.get(id) === client) {
      if (ips && detectHosts) await connectionsStore.setHosts(id, ips);
      const tcAddress = tunnelEnabled === false ? null : extractTcAddress(result);
      const tcChanged =
        (tcAddress !== null || tunnelEnabled === false) &&
        (await connectionsStore.setTcAddress(id, tcAddress));
      if ((ips && detectHosts) || tcChanged) await broadcastConnectionsChangedOwned(owner);
    }
  } catch (error) {
    recordPoolError(owner, error);
    logger.debug('Could not refresh candidate hosts from server.pairingInfo (fail-soft)', {
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Cached single-flight probe of the LIVE local daemon's cert fingerprint
 * (normalized), used alongside the persisted self fingerprint for self-entry
 * detection. The daemon's cert is stable for the app session, so a successful
 * probe is cached (concurrent callers share the one in-flight promise); a
 * FAILED/unusable probe caches nothing and is retried on a later call.
 * Fail-soft: resolves `null` when the local daemon is unreachable or the app
 * is pinned to a remote with no local pool member — callers fall back to the
 * persisted fingerprint alone. `timeoutMs` bounds each caller's wait
 * independently (whether starting or sharing a probe) while letting the
 * single-flight probe finish, persist, and coalesce in the background; callers
 * on latency-sensitive paths (boot, rail candidate listing) pass a short bound
 * so a hung local daemon cannot stall them for the client's 30s default.
 */
let cachedLiveSelfFingerprint: string | null = null;
let liveSelfFingerprintProbe: Promise<string | null> | null = null;

function awaitProbeWithDeadline(
  probe: Promise<string | null>,
  timeoutMs: number | undefined,
): Promise<string | null> {
  if (timeoutMs === undefined) return probe;
  return new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    probe.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function getLiveSelfFingerprintOwned(
  timeoutMs?: number,
  parent?: PoolOwner,
): Promise<string | null> {
  if (cachedLiveSelfFingerprint !== null) return Promise.resolve(cachedLiveSelfFingerprint);
  if (liveSelfFingerprintProbe) {
    return awaitProbeWithDeadline(liveSelfFingerprintProbe, timeoutMs);
  }
  const probe = poolWork('getLiveSelfFingerprint', parent, (owner) =>
    getLiveSelfFingerprintOriginal(owner),
  );
  liveSelfFingerprintProbe = probe;
  const clearProbe = () => {
    if (liveSelfFingerprintProbe === probe) liveSelfFingerprintProbe = null;
  };
  void probe.then(clearProbe, clearProbe);
  return awaitProbeWithDeadline(probe, timeoutMs);
}

function getLiveSelfFingerprintOriginal(owner?: PoolOwner): Promise<string | null> {
  const localClient = getLocalBackendClientOwned(owner);
  return poolRequest(owner, localClient, 'server.pairingInfo')
    .then(
      (result) => normalizeFingerprint(extractSelfPairingInfo(result)?.certFingerprint ?? null),
      () => null,
    )
    .then(async (fingerprint) => {
      // Fail-soft: never cache an unusable probe (unreachable daemon,
      // malformed result) — a later call retries it.
      if (fingerprint !== null && cachedLiveSelfFingerprint === null) {
        cachedLiveSelfFingerprint = fingerprint;
        // Persist the discovered fingerprint when none is stored yet so the
        // next cold start recognizes saved self-connections before probing.
        try {
          if ((await getStoredSelfFingerprint()) === null) {
            await setStoredSelfFingerprint(fingerprint);
          }
        } catch (error: unknown) {
          recordPoolError(owner, error);
        }
        // A list served before the probe resolved could not hide a
        // live-matching entry — coalesce any live rails holding it and refresh
        // every renderer now that it can, but only when the new key actually
        // matches a stored record. Fail-soft on store read errors.
        try {
          const records = await connectionsStore.list();
          const selfKeys = buildSelfFingerprintKeys(fingerprint);
          const selfMatches = records.filter((c) => isSelfConnectionRecord(c, selfKeys));
          if (selfMatches.length > 0) {
            for (const match of selfMatches) {
              await windowHooks.coalesceSelfBackend?.(match.id);
            }
            await broadcastConnectionsChangedOwned(owner).catch((error: unknown) => {
              recordPoolError(owner, error);
            });
          }
        } catch (error) {
          recordPoolError(owner, error);
          // Ignored — the next listConnections call serves the corrected list.
        }
      }
      return fingerprint;
    });
}

/** Collapse persisted/live self fingerprints into a non-null normalized key set. */
function buildSelfFingerprintKeys(...fingerprints: Array<string | null>): Set<string> {
  return new Set(fingerprints.filter((key): key is string => key !== null));
}

/**
 * Whether a stored record is THIS machine's own published self entry: its
 * fingerprint matches one of the self keys (the persisted self cert
 * fingerprint and/or the live local daemon's), normalized so the comparison
 * mirrors the store's fingerprint-keyed dedupe. The local pseudo-entry never
 * matches (its fingerprint is null).
 */
function isSelfConnectionRecord(
  record: { fingerprint?: string | null },
  selfKeys: ReadonlySet<string>,
): boolean {
  if (selfKeys.size === 0) return false;
  const key = normalizeFingerprint(record.fingerprint);
  return key !== null && selfKeys.has(key);
}

/**
 * Token-free presentation snapshots only. A store upsert may consolidate an ID
 * that still owns a live renderer; keep its label/icon until its last window
 * releases it. Never use these records to resolve transport or credentials.
 */
const liveConnectionRecords = new Map<string, ConnectionRecord>();

function projectLiveConnectionRecords(connections: ConnectionRecord[]): {
  records: ConnectionRecord[];
  referencedIds: Set<string>;
} {
  const referencedIds = new Set<string>();
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    for (const id of windowMachines(window)) referencedIds.add(id);
  }
  for (const id of liveConnectionRecords.keys()) {
    if (!referencedIds.has(id)) liveConnectionRecords.delete(id);
  }
  for (const connection of connections) {
    if (referencedIds.has(connection.id)) {
      liveConnectionRecords.set(connection.id, { ...connection });
    }
  }
  const storedIds = new Set(connections.map(({ id }) => id));
  return {
    records: [
      ...connections,
      ...[...liveConnectionRecords.values()].filter(({ id }) => !storedIds.has(id)),
    ],
    referencedIds,
  };
}

/**
 * The connections list + persisted and window-scoped selections surfaced to
 * the renderer. The machine's own published self entry is hidden here —
 * connecting to yourself over WSS is meaningless when the same daemon is
 * already reachable as `local` — while the record stays in the store so the
 * keychain reconcile keeps pushing it to the user's OTHER devices (where it
 * must appear). Open windows retain their referenced records so their live
 * renderer IDs remain valid; hidden self entries disappear after release.
 * Presentation-only: `getSelfPublishedState` still reports it
 * as published. Detection matches the persisted self fingerprint AND the live
 * local daemon's cert fingerprint, so the entry hides even when this machine
 * never published it (e.g. it synced in from another device). The live probe
 * is NOT awaited — a slow local daemon must never delay the list (or a
 * mutation, which awaits the changed-list broadcast): the cached value
 * is used when available, and the probe's own resolution re-broadcasts the
 * list. Fail-soft: a fingerprint read/probe error hides nothing.
 */
function listConnections(
  windowBackendId: string = LOCAL_CONNECTION_ID,
): Promise<ConnectionsListResult> {
  return listConnectionsOwned(windowBackendId);
}

/** Cloud tenant records; `[]` while the Labs switch is off or on any failure. */
function listCloudTenantRecordsSafe(owner?: PoolOwner): Promise<ConnectionRecord[]> {
  return listCloudTenantRecords().catch((error: unknown) => {
    recordPoolError(owner, error);
    return [];
  });
}

function listConnectionsOwned(
  windowBackendId: string = LOCAL_CONNECTION_ID,
  parent?: PoolOwner,
): Promise<ConnectionsListResult> {
  return poolWork('listConnections', parent, (owner) =>
    listConnectionsOriginal(windowBackendId, owner),
  );
}

async function listConnectionsOriginal(
  windowBackendId: string = LOCAL_CONNECTION_ID,
  owner?: PoolOwner,
): Promise<ConnectionsListResult> {
  const originalLocal = backendClients.get(LOCAL_CONNECTION_ID);
  if (originalLocal) poolClient(owner, originalLocal);
  const [savedConnections, activeId, storedFingerprint, cloudRecords] = await Promise.all([
    connectionsStore.list(),
    connectionsStore.getActiveId(),
    getStoredSelfFingerprint().catch((error: unknown) => {
      recordPoolError(owner, error);
      return null;
    }),
    listCloudTenantRecordsSafe(owner),
  ]);
  // Cloud tenants (Labs) come from the Intent account, not the store: they
  // join the list here only, so sync and fingerprint dedupe never see them.
  const connections = [...savedConnections, ...cloudRecords];
  // Kick off (or reuse) the live probe without awaiting it (see above).
  void getLiveSelfFingerprintOwned(undefined, owner);
  const selfKeys = buildSelfFingerprintKeys(storedFingerprint, cachedLiveSelfFingerprint);
  const { records, referencedIds } = projectLiveConnectionRecords(connections);
  const storedIds = new Set(connections.map(({ id }) => id));
  // Replay any sticky protocol mismatch / auth rejection for THIS WINDOW'S
  // backend so a renderer that missed the one-shot broadcast (e.g. a window
  // created after the remote handshake already fired, a boot into
  // a rejecting remote, or a reload of a pooled-backend window) still surfaces
  // the advisory / actionable state (cloudlands-fe#823 pattern), per backend.
  // The local entry is synthesized (never persisted), so its adopted external
  // daemon observations live in connection-mode state rather than the store:
  // enrich it here with the daemon's version and updateSupported capture.
  // Sidecar/unresolved modes leave both fields absent.
  const localVersionInfo = getConnectionMode() === 'external' ? getDaemonVersionInfo() : null;
  const localUpdateSupported =
    getConnectionMode() === 'external' ? getLocalUpdateSupported() : null;
  const localMachineName = getLocalMachineName();
  return {
    connections: records
      .filter((c) => referencedIds.has(c.id) || !isSelfConnectionRecord(c, selfKeys))
      .map((connection) => {
        const status = backendClients.get(connection.id)?.getStatus() ?? 'not-open';
        // `connectedDaemonVersions` only holds remote captures (the local id
        // skips captureRemoteDaemonVersion) — the connected local row's inline
        // version comes from the external-daemon version handshake instead,
        // so it renders like every connected remote's.
        const intentdVersion =
          status === 'connected'
            ? connection.id === LOCAL_CONNECTION_ID
              ? (localVersionInfo?.daemonVersion ?? undefined)
              : connectedDaemonVersions.get(connection.id)
            : undefined;
        const platform =
          status === 'connected' ? connectedHostPlatforms.get(connection.id) : undefined;
        const providers =
          status === 'connected' ? connectedProviders.get(connection.id) : undefined;
        return {
          ...connection,
          ...(!storedIds.has(connection.id) || isSelfConnectionRecord(connection, selfKeys)
            ? { displayOnly: true as const }
            : {}),
          ...(connection.id === LOCAL_CONNECTION_ID
            ? {
                ...(localVersionInfo?.daemonVersion
                  ? { daemonVersion: localVersionInfo.daemonVersion }
                  : {}),
                ...(localUpdateSupported !== null ? { updateSupported: localUpdateSupported } : {}),
                ...(localMachineName ? { machineName: localMachineName } : {}),
              }
            : {}),
          status,
          ...(intentdVersion ? { intentdVersion } : {}),
          ...(platform ? { hostOs: platform.os } : {}),
          ...(platform?.arch ? { hostArch: platform.arch } : {}),
          ...(providers ? { providers } : {}),
        };
      }),
    activeId,
    windowBackendId,
    protocolMismatch: protocolMismatchById.get(windowBackendId) ?? null,
    authRejected: authRejectedById.get(windowBackendId) ?? null,
    certMismatch: certMismatchById.get(windowBackendId) ?? null,
    certWarnings: getCertWarningsEvent(windowBackendId),
    // The app's pinned intentd version so the renderer can compare each
    // remote's captured `daemonVersion` without a separate channel.
    pinnedVersion: getPinnedVersion(),
    // Live per-connection connectivity so the renderer can gate
    // connected-only actions (the remote Update button). Kept fresh by the
    // status-forwarder re-broadcast of `connections:changed`.
    connectedIds: [...backendClients.entries()]
      .filter(([, instance]) => instance.getStatus() === 'connected')
      .map(([id]) => id),
  };
}

/** Broadcast the current list + selections, tailored to each recipient window. */
function broadcastConnectionsChanged(): Promise<void> {
  return broadcastConnectionsChangedOwned();
}

function broadcastConnectionsChangedOwned(parent?: PoolOwner): Promise<void> {
  return poolWork('broadcastConnectionsChanged', parent, (owner) =>
    broadcastConnectionsChangedOriginal(owner),
  );
}

async function broadcastConnectionsChangedOriginal(owner?: PoolOwner): Promise<void> {
  // Also notify main-process listeners (the Window menu labels entries with
  // connection labels) — renderers get the tailored payload below.
  mainEvents.emit('connections-changed');
  const payload = await listConnectionsOwned(undefined, owner);
  for (const win of BrowserWindow.getAllWindows()) {
    for (const renderer of getRendererWebContents(win)) {
      const windowBackendId = getBackendIdForWebContents(renderer);
      // Re-derive the per-backend sticky replay for THIS renderer's backend —
      // the shared payload was computed for the local default.
      const windowPayload: ConnectionsChangedEvent = {
        ...payload,
        windowBackendId,
        protocolMismatch: protocolMismatchById.get(windowBackendId) ?? null,
        authRejected: authRejectedById.get(windowBackendId) ?? null,
        certMismatch: certMismatchById.get(windowBackendId) ?? null,
        certWarnings: getCertWarningsEvent(windowBackendId),
      };
      try {
        renderer.send(CONNECTIONS.CHANGED, windowPayload);
      } catch (error) {
        recordPoolError(owner, error);
        logger.warn('Failed to broadcast connections change', {
          windowId: win.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

/** Push a fresh list after a pooled client's transient status changes. */
function refreshConnectionsForStatusChange(): void {
  if (poolLifecycle && poolLifecycle.phase !== 'active') return;
  void broadcastConnectionsChanged().catch((error) => {
    logger.warn('Failed to refresh connection statuses', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Push the token-free guest sessions list to every renderer after a local
 * mutation (invite redeemed, forgotten, hostname captured) or a keychain
 * pull. Fail-soft per window, like {@link broadcastConnectionsChanged}.
 */
function broadcastGuestSessionsChanged(): Promise<void> {
  return broadcastGuestSessionsChangedOwned();
}

function broadcastGuestSessionsChangedOwned(parent?: PoolOwner): Promise<void> {
  return poolWork('broadcastGuestSessionsChanged', parent, (owner) =>
    broadcastGuestSessionsChangedOriginal(owner),
  );
}

async function broadcastGuestSessionsChangedOriginal(owner?: PoolOwner): Promise<void> {
  const payload = await buildGuestSessionsListResult();
  // Native Window-menu entries use the same guest labels as renderer chrome.
  mainEvents.emit('guest-sessions-changed');
  for (const win of BrowserWindow.getAllWindows()) {
    for (const renderer of getRendererWebContents(win)) {
      try {
        renderer.send(GUEST_SESSIONS.CHANGED, payload);
      } catch (error) {
        recordPoolError(owner, error);
        logger.warn('Failed to broadcast guest sessions change', {
          windowId: win.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

/**
 * The token-free guest sessions list plus the ids with a pooled client
 * (`openIds` — a window for that host was opened) and the subset whose client
 * is live (`connectedIds` — the nav block's "connected" / "not connected"; a
 * session outside `openIds` shows no status). Same connectivity source as the
 * connections list's `connectedIds`.
 */
async function buildGuestSessionsListResult(): Promise<GuestSessionsListResult> {
  const sessions = await guestSessionsStore.list();
  const ids = sessions.map((session) => session.id);
  return {
    sessions,
    openIds: ids.filter((id) => backendClients.has(id)),
    connectedIds: ids.filter((id) => backendClients.get(id)?.getStatus() === 'connected'),
  };
}

/**
 * Bounded projection of a failed `principal.revokeSelf` for the main log: the
 * daemon's numeric code when it answered, otherwise a fixed transport /
 * timeout marker — never the raw message, which may echo host material.
 */
function revokeFailureCode(error: unknown): string {
  if (error instanceof JsonRpcError) return `rpc:${error.rpcCode}`;
  if (error instanceof Error && /timed out/i.test(error.message)) return 'timeout';
  return 'transport';
}

/**
 * Bound on the best-effort `principal.revokeSelf` issued by *Leave host*: the
 * credential is deleted locally right after regardless of the outcome, so a
 * slow or unreachable host must not hold the local teardown hostage.
 */
export const GUEST_REVOKE_SELF_TIMEOUT_MS = 5_000;

/**
 * *Leave host* (multiplayer w4): ask the host to invalidate this device's
 * guest credential (`principal.revokeSelf`, best-effort within
 * {@link GUEST_REVOKE_SELF_TIMEOUT_MS} — only when the session's pooled
 * client is live; there is no retry queue), then delete the guest session
 * locally and close that host's windows. Mirrors {@link forgetConnectionLocked}
 * for the window/pool teardown; a dangling principal on an unreachable host is
 * the owner's *Remove* to clean up.
 */
function leaveGuestSessionLocked(id: string, parent?: PoolOwner): Promise<LeaveGuestSessionResult> {
  return poolWork('leaveGuestSessionLocked', parent, (owner) =>
    leaveGuestSessionLockedOriginal(id, owner),
  );
}
async function leaveGuestSessionLockedOriginal(
  id: string,
  owner?: PoolOwner,
): Promise<LeaveGuestSessionResult> {
  poolAuxiliary('guest-revocation');
  if ((await guestSessionsStore.findById(id)) === null) {
    // Idempotent: a repeated / concurrent leave (another window, a retry after
    // a lost reply) finds the session already gone — that is completion, not
    // an error. No second revoke or forget; only a pooled client this id may
    // still hold is torn down (paired connections keep theirs).
    if (backendClients.has(id) && !(await connectionsStore.list()).some((c) => c.id === id)) {
      await windowHooks.ensureLocalWindowBeforeClose?.(id);
      await windowHooks.closeForBackend?.(id);
      disconnectBackendClient(id);
    }
    return { id, revoked: false };
  }
  let revoked = false;
  const client = backendClients.get(id);
  if (client && client.getStatus() === 'connected') {
    try {
      await client.request('principal.revokeSelf', undefined, {
        timeoutMs: GUEST_REVOKE_SELF_TIMEOUT_MS,
      });
      revoked = true;
    } catch (error) {
      recordPoolError(owner, error);
      logger.warn('principal.revokeSelf failed before leaving guest session (best-effort)', {
        id,
        code: revokeFailureCode(error),
      });
    }
  }
  await guestSessionsStore.forget(id);
  await windowHooks.ensureLocalWindowBeforeClose?.(id);
  await windowHooks.closeForBackend?.(id);
  disconnectBackendClient(id);
  return { id, revoked };
}

/**
 * Bound on the `workspace.members.leave` round trip of a per-workspace
 * *Leave*, including the dial when the host has no live pooled client.
 */
export const GUEST_LEAVE_WORKSPACE_TIMEOUT_MS = 10_000;

/**
 * A per-workspace *Leave* that did not complete on the host, reduced to a
 * bounded code before it crosses IPC (the raw transport / daemon message may
 * echo host material). The local record is left untouched so the user can
 * retry.
 */
export class GuestWorkspaceLeaveError extends Error {
  constructor(readonly code: string) {
    // i18n-ignore (bounded machine code, never rendered)
    super(`guest workspace leave failed: ${code}`);
    this.name = 'GuestWorkspaceLeaveError';
  }
}

/**
 * The host's `workspace.members.leave` for a per-workspace *Leave*: on the
 * session's pooled client when it is live, otherwise on a short-lived client
 * dialled from the stored guest credential (a joined host that was never
 * opened has no pooled client, and *Leave* must not pool one — that would
 * flip the nav block to "not connected" for a host with no window).
 */
async function requestGuestWorkspaceLeave(id: string, workspaceId: string): Promise<boolean> {
  const pooled = backendClients.get(id);
  const request = async (client: JsonRpcClient) => {
    const result = (await client.request(
      'workspace.members.leave',
      { workspaceId },
      { timeoutMs: GUEST_LEAVE_WORKSPACE_TIMEOUT_MS },
    )) as { left?: unknown } | null;
    return result?.left === true;
  };
  if (pooled && pooled.getStatus() === 'connected') return request(pooled);
  const { config } = await buildConfigForConnection(id);
  const clientConfig = Object.freeze({ ...config });
  const client = new JsonRpcClient({
    config: clientConfig,
    helloParams: async () => ({ clientId: await getOrCreateClientId(clientConfig) }),
  });
  client.on('error', () => {});
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      request(client),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), GUEST_LEAVE_WORKSPACE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    client.dispose();
  }
}

/**
 * Per-workspace *Leave* (multiplayer w4): ask the host to drop this
 * principal's membership (`workspace.members.leave`), then drop the workspace
 * from the session's local record. The record is dropped when the host
 * confirms OR answers that the membership is already gone (`-32602`: the
 * owner removed the guest first); any other failure keeps the record and
 * rejects with a bounded code so the user can retry. A workspace no longer
 * in the record (another window already left it) is completion, not an
 * error, and sends nothing. The session itself is kept even at zero
 * workspaces — *Leave host* is the only thing that forgets it.
 */
function leaveGuestWorkspaceLocked(
  id: string,
  workspaceId: string,
  parent?: PoolOwner,
): Promise<LeaveGuestWorkspaceResult> {
  return poolWork('leaveGuestWorkspaceLocked', parent, (owner) =>
    leaveGuestWorkspaceLockedOriginal(id, workspaceId, owner),
  );
}
async function leaveGuestWorkspaceLockedOriginal(
  id: string,
  workspaceId: string,
  owner?: PoolOwner,
): Promise<LeaveGuestWorkspaceResult> {
  poolAuxiliary('guest-revocation');
  const session = await guestSessionsStore.findById(id);
  if (!session?.workspaces.some((w) => w.id === workspaceId)) {
    return { id, workspaceId, left: false };
  }
  let left = false;
  try {
    left = await requestGuestWorkspaceLeave(id, workspaceId);
  } catch (error) {
    recordPoolError(owner, error);
    if (
      error instanceof JsonRpcError &&
      error.rpcCode === -32602 &&
      error.code === 'host-membership-required'
    ) {
      return { id, workspaceId, left: false, refused: 'host-membership-required' };
    }
    if (!(error instanceof JsonRpcError && error.rpcCode === -32602)) {
      const code = revokeFailureCode(error);
      logger.warn('workspace.members.leave failed; keeping the local record', {
        id,
        workspaceId,
        code,
      });
      throw new GuestWorkspaceLeaveError(code);
    }
  }
  bumpGuestMembershipEpoch(id);
  await guestSessionsStore.leaveWorkspace(id, workspaceId);
  return { id, workspaceId, left };
}

/** Register the guest sessions IPC (token-free list, leave, leave-workspace) + the change push. */
function registerGuestSessionsHandlers(): void {
  ipcMain.handle(
    GUEST_SESSIONS.LIST,
    createValidatedHandler(
      GuestSessionsListSchema,
      async (): Promise<GuestSessionsListResult> => buildGuestSessionsListResult(),
      GUEST_SESSIONS.LIST,
    ),
  );
  ipcMain.handle(
    GUEST_SESSIONS.LEAVE,
    createValidatedHandler(
      GuestSessionsLeaveSchema,
      async (_event, { id }) =>
        enqueueConnectionOperation((owner) => leaveGuestSessionLocked(id, owner)),
      GUEST_SESSIONS.LEAVE,
    ),
  );
  ipcMain.handle(
    GUEST_SESSIONS.LEAVE_WORKSPACE,
    createValidatedHandler(
      GuestSessionsLeaveWorkspaceSchema,
      async (_event, { id, workspaceId }) =>
        enqueueConnectionOperation((owner) => leaveGuestWorkspaceLocked(id, workspaceId, owner)),
      GUEST_SESSIONS.LEAVE_WORKSPACE,
    ),
  );
  guestSessionsStore.onGuestSessionsMutated(() => {
    if (poolLifecycle && poolLifecycle.phase !== 'active') return;
    void broadcastGuestSessionsChanged();
    keychainSyncLifecycle?.requestReconcile();
  });
  // A guest session's pooled client appearing (its first 'connecting' moves
  // the id into `openIds`), connecting or dropping flips its status in the
  // nav block (same forwarder that keeps the connections list's
  // `connectedIds` fresh).
  backendStatusForwarder.on('status', (id: string) => refreshGuestSessionsForPoolChange(id));
}

/**
 * Workspace presence (multiplayer w5): each window's `presence:report` joins
 * its backend's merged `presence.update` (see {@link PresenceAggregator}). A
 * window leaving (`destroyed`) drops its contribution; a backend's pooled
 * client (re)connecting re-sends the merged state, since the daemon binds
 * presence to the connection and forgets it on close.
 */
const presenceAggregator = new PresenceAggregator((backendId, params) =>
  getBackendClientForId(backendId).request<PresenceUpdateResult>('presence.update', params),
);
const presenceTrackedWebContents = new Set<number>();

/** Nobody is using the computer (see `watchUserIdle`); presence carries it. */
export function setPresenceUserIdle(idle: boolean): void {
  presenceAggregator.setIdle(idle);
}

function registerPresenceHandlers(): void {
  ipcMain.handle(
    PRESENCE.REPORT,
    createValidatedHandler(
      PresenceReportSchema,
      async (event, params): Promise<PresenceReportResult> => {
        poolAuxiliary('presence');
        const { sender } = event;
        if (!presenceTrackedWebContents.has(sender.id)) {
          presenceTrackedWebContents.add(sender.id);
          sender.once('destroyed', () => {
            presenceTrackedWebContents.delete(sender.id);
            presenceAggregator.dropWindow(sender.id);
          });
        }
        const typingSource = await presenceAggregator.report(
          getBackendIdForWebContents(sender),
          sender.id,
          params,
        );
        return { typingSource };
      },
      PRESENCE.REPORT,
    ),
  );
  backendStatusForwarder.on('status', (backendId: string, status: ConnectionStatus) => {
    if (status === 'connected') presenceAggregator.reconnected(backendId);
  });
}

/** Push a fresh guest list when a pooled client for a guest session id changes. */
function refreshGuestSessionsForPoolChange(id: string, parent?: PoolOwner): void {
  if (poolLifecycle && poolLifecycle.phase !== 'active' && !parent) return;
  void poolWork('guest-pool-status', parent, (owner) =>
    guestSessionsStore
      .findById(id)
      .then((session) => (session ? broadcastGuestSessionsChangedOwned(owner) : undefined))
      .catch((error: unknown) => {
        recordPoolError(owner, error);
      }),
  );
}

/**
 * The dial envelope of a remote backend id, whichever registry holds it: a
 * paired (owner) backend from the connections store or a guest session from
 * the guest-sessions store. Both share one id space (random UUIDs), so the
 * window/backend layer stays keyed by id alone and never needs to know which
 * registry a window belongs to. `null` for the local id or an unknown id.
 */
export async function resolveBackendRecord(id: string): Promise<{
  kind: 'owner' | 'guest';
  id: string;
  host: string;
  hosts: string[];
  port: number;
  fingerprint: string;
  tcAddress: string | null;
  getToken: () => Promise<string | null>;
  invitedIdentity?: { principalId: string; pairedAt: number };
} | null> {
  if (id === LOCAL_CONNECTION_ID) return null;
  const owner = (await connectionsStore.list()).find((c) => c.id === id && !c.isLocal);
  if (owner && owner.host != null && owner.port != null && owner.fingerprint != null) {
    // Capture before opening the renderer: dedup can remove this exact ID
    // before its first connections:list. This copy never participates in dialing.
    liveConnectionRecords.set(id, { ...owner });
    return {
      kind: 'owner',
      id,
      host: owner.host,
      hosts: owner.hosts?.length ? owner.hosts : [owner.host],
      port: owner.port,
      fingerprint: owner.fingerprint,
      tcAddress: owner.tcAddress ?? null,
      getToken: () => connectionsStore.getDecryptedToken(id),
    };
  }
  const guest = await guestSessionsStore.findById(id);
  if (!guest) return null;
  return {
    kind: 'guest',
    invitedIdentity: {
      principalId: guest.principalId,
      pairedAt: guest.pairedAt ?? guest.updatedAt,
    },
    id,
    host: guest.host,
    hosts: guest.hosts.length ? guest.hosts : [guest.host],
    port: guest.port,
    fingerprint: guest.fingerprint,
    tcAddress: guest.tcAddress,
    getToken: () => guestSessionsStore.getDecryptedToken(id),
  };
}

/**
 * Resolve the transport config + cert-mismatch identity for a connection id.
 * `local` maps to the env/UDS default (no pinned cert); a remote id builds the
 * pinned `wss` config from its stored host/port/fingerprint + decrypted token.
 * Throws for an unknown/incomplete connection or a missing token — the caller
 * runs this BEFORE any teardown so a bad target never disrupts the live backend.
 *
 * Exported for the workspace-transfer relay, which builds a second,
 * short-lived JsonRpcClient to the chosen target while the active client
 * stays pinned to the source.
 */
export async function buildConfigForConnection(
  id: string,
  tokenOverride?: string,
): Promise<{
  config: BackendConnectionConfig;
  invitedCredential?: guestSessionsStore.InvitedCredentialLease;
  meta: { id: string; host: string; port: number } | null;
}> {
  if (id === LOCAL_CONNECTION_ID) {
    return { config: resolveBackendConfig(process.env, { isDev: !app.isPackaged }), meta: null };
  }
  if (isCloudConnectionId(id)) {
    // A cloud tenant: normal TLS and a minted tenant token, never a stored
    // token or a pin (cloud-tenant-socket.ts).
    const cloud = await resolveCloudTenantDial(id);
    if (!cloud) throw new Error(`Unknown or incomplete connection: ${id}`);
    liveConnectionRecords.set(id, cloud.record);
    return {
      config: { transport: 'wss', host: cloud.host, port: cloud.port, cloud: cloud.dial },
      meta: { id, host: cloud.host, port: cloud.port },
    };
  }
  const record = await resolveBackendRecord(id);
  if (!record) {
    throw new Error(`Unknown or incomplete connection: ${id}`);
  }
  return buildConfigForRecord(record, tokenOverride);
}

/**
 * Tail of the connection-operation serialization queue: every
 * connection-affecting operation chains onto it via
 * {@link enqueueConnectionOperation}, so operations run strictly one at a
 * time. The open/forget/publish flows have several await points (store
 * reads/writes, window hooks) with pool state mutated across them; two
 * interleaved operations could tear down one backend's client while another
 * operation still uses it, and mislabel records via `captureRemoteHostname`
 * (monorepo#2221). Always a settled-or-pending promise that never rejects — a
 * failed operation must not poison subsequent operations.
 */
let connectionOperationQueue: Promise<void> = Promise.resolve();

/**
 * Run `fn` serialized with every connection-affecting operation
 * (monorepo#2228). The `connections:forget` / `connections:add` handlers make
 * read-decide decisions on `getActiveId()`; reading the active id OUTSIDE the
 * queue and then acting on it was a TOCTOU — a concurrent operation could land
 * between the read and the enqueued action, making the decision stale (e.g.
 * forget disconnecting a backend the user just opened). Enqueuing the whole
 * read-decide sequence makes the decision atomic with respect to every other
 * connection operation.
 *
 * Inside `fn`, never enqueue (a nested `enqueueConnectionOperation` would
 * chain onto the queue tail behind the currently-running `fn` and
 * self-deadlock). The returned promise settles with `fn`'s outcome; a
 * rejection propagates to the caller but never poisons the queue (the tail
 * swallows it).
 */
function enqueueConnectionOperation<T>(fn: (owner?: PoolOwner) => Promise<T>): Promise<T> {
  poolOwnershipStarted = true;
  return poolWork('connection-queue', undefined, (owner) => {
    const result = connectionOperationQueue.then(
      poolLifecycle ? () => fn(owner) : (fn as () => Promise<T>),
    );
    connectionOperationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });
}

/**
 * Connect one pooled backend and open/focus its windows.
 *
 * A REMOTE open creates/focuses the window as soon as the pooled client is
 * built — no pre-window `host.status` probe. A dead or slow host therefore
 * gives immediate visible feedback (the renderer's connection-lost overlay,
 * or the latched cert-mismatch / auth-rejected failure event replayed on
 * `connections:list`, owns recovery while the client's reconnect loop keeps
 * retrying) and never holds the connection-operation queue for a network
 * round-trip. Only a missing secret ({@link ConnectionSecretUnavailableError},
 * thrown before any client is built) still blocks the window — there is
 * nothing for a window to retry against.
 *
 * The LOCAL open keeps strict probe semantics: one authenticated
 * `host.status` completes before the window is created, and a failure
 * rejects — {@link openLocalAndSpawn}'s deadline/retry loop depends on it.
 * The one exception is a daemon that is still starting: its window opens
 * right away to show startup progress.
 * `options.probeTimeoutMs` bounds that local probe for a single call (used by
 * deadline-driven callers whose budget is shorter than the 30s client
 * default); it is ignored for a remote, which issues no probe.
 */
/**
 * Save an owner connection and apply the fresh credential to a live (or
 * active) pooled client in place, then broadcast. Runs inside the caller's
 * connection-operation critical section.
 */
async function saveOwnerConnectionOwned(
  params: connectionsStore.NewConnection,
  owner?: PoolOwner,
): Promise<{ connection: ConnectionRecord; activeId: string }> {
  const connection = await connectionsStore.add(params);
  const activeId = await connectionsStore.getActiveId();
  // Open-only model: the persisted activeId no longer tracks which
  // backends have windows, so the rebuild decision keys off the live
  // pool — any backend serving windows gets the refreshed credentials
  // applied in place, active or not.
  const hadLiveClient = backendClients.has(connection.id);
  disconnectBackendClient(connection.id);
  if (hadLiveClient || connection.id === activeId) {
    // Refresh a live (or active) target's credentials without
    // destroying any windows. The caller opens/focuses it through
    // connections:open.
    const rebuilt = await connectBackendClientOwned(connection.id, undefined, owner);
    // This backend's windows stay alive across the swap. Replay the
    // reconnect marker exactly as the instance's own `reconnected`
    // handler would — once the fresh socket has connected — so
    // main-process services and renderer consumers holding daemon
    // `events.subscribe` leases re-subscribe against the new client
    // (requests queue until then, T8).
    replayReconnectOnceConnected(connection.id, rebuilt);
  }
  await broadcastConnectionsChangedOwned(owner);
  return { connection, activeId };
}

/** {@link saveOwnerConnectionOwned} in its own critical section (pair links). */
export function saveOwnerConnection(
  params: connectionsStore.NewConnection,
): Promise<ConnectionRecord> {
  return enqueueConnectionOperation(
    async (owner) => (await saveOwnerConnectionOwned(params, owner)).connection,
  );
}

/** Store a saved remote's newly tested mode and refresh every window's lists. */
export async function refreshStoredDaemonMode(id: string, mode: DaemonMode): Promise<void> {
  if (await connectionsStore.setDaemonMode(id, mode)) await broadcastConnectionsChanged();
}

/** A node only runs agents for other backends: it never opens a backend window. */
export class NodeWindowRefusedError extends Error {
  constructor(readonly connectionId: string) {
    super('A node cannot open a backend window'); // i18n-ignore (main-process diagnostic)
    this.name = 'NodeWindowRefusedError';
  }
}

/**
 * Whether a just-connected remote is a node, before any window opens: the
 * reported `daemonMode`, else the stored mode, else the refusal probe (older
 * daemons). Unknown after all three opens the window, as before.
 */
async function remoteIsNodeOwned(
  id: string,
  client: JsonRpcClient,
  owner?: PoolOwner,
): Promise<boolean> {
  try {
    const hello = client.getAcknowledgedHello?.() ?? null;
    let mode = reportedDaemonMode(hello);
    if (!mode) {
      const stored = (await connectionsStore.list()).find((c) => c.id === id)?.daemonMode;
      if (stored) return stored === 'node';
      mode = await detectDaemonMode(hello, (method, params, options) =>
        poolRequest(owner, client, method, params, options),
      );
    }
    if (!mode) return false;
    if (await connectionsStore.setDaemonMode(id, mode))
      await broadcastConnectionsChangedOwned(owner);
    return mode === 'node';
  } catch {
    return false;
  }
}

export function openBackendWindow(
  id: string,
  options?: {
    probeTimeoutMs?: number;
    mayOpen?: () => boolean;
    parentWindow?: Electron.BrowserWindow | null;
    workspaceId?: string;
    /** Open this agent once the backend's window shows (the recent-agent switcher). */
    agent?: ConnectionAgentTarget;
    /** "Switch to": show Settings → Machines once the backend's window shows. */
    switchTo?: boolean;
    bench?: string;
    benchSource?: Electron.WebContents;
  },
): Promise<{ id: string }> {
  return enqueueConnectionOperation((owner) => performOpenBackendWindowOwned(id, options, owner));
}

function performOpenBackendWindowOwned(
  id: string,
  options?: {
    probeTimeoutMs?: number;
    mayOpen?: () => boolean;
    parentWindow?: Electron.BrowserWindow | null;
    workspaceId?: string;
    /** Open this agent once the backend's window shows (the recent-agent switcher). */
    agent?: ConnectionAgentTarget;
    /** "Switch to": show Settings → Machines once the backend's window shows. */
    switchTo?: boolean;
    bench?: string;
    benchSource?: Electron.WebContents;
  },
  parent?: PoolOwner,
): Promise<{ id: string }> {
  return poolWork('performOpenBackendWindow', parent, (owner) =>
    performOpenBackendWindowOriginal(id, options, owner),
  );
}

/** Bounded timeout when awaiting the live self-fingerprint probe on open/rail paths. */
const SELF_FINGERPRINT_PROBE_TIMEOUT_MS = 1_500;

/**
 * Resolve stored + live self-fingerprint keys, awaiting a bounded live probe
 * only when neither a persisted nor a cached fingerprint is available yet.
 */
async function resolveSelfFingerprintKeys(
  timeoutMs: number = SELF_FINGERPRINT_PROBE_TIMEOUT_MS,
  owner?: PoolOwner,
): Promise<Set<string>> {
  const stored = await getStoredSelfFingerprint().catch(() => null);
  let live = cachedLiveSelfFingerprint;
  if (stored === null && live === null) {
    live = await getLiveSelfFingerprintOwned(timeoutMs, owner).catch(() => null);
  } else if (live === null) {
    void getLiveSelfFingerprintOwned(undefined, owner);
  }
  return buildSelfFingerprintKeys(stored, live);
}

/** Whether `fingerprint` matches this computer's own local daemon. */
export async function isLocalSelfFingerprint(
  fingerprint: string | null | undefined,
  timeoutMs: number = SELF_FINGERPRINT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const key = normalizeFingerprint(fingerprint);
  if (key === null) return false;
  const selfKeys = await resolveSelfFingerprintKeys(timeoutMs);
  return selfKeys.has(key);
}

/**
 * Saved connection ids matching this computer's own daemon. Used at boot so
 * persisted window frames collapse duplicate self-connections into `local`.
 */
export async function listSelfMachineIds(
  timeoutMs: number = SELF_FINGERPRINT_PROBE_TIMEOUT_MS,
): Promise<string[]> {
  const [connections, selfKeys] = await Promise.all([
    connectionsStore.list(),
    resolveSelfFingerprintKeys(timeoutMs),
  ]);
  if (selfKeys.size === 0) return [];
  return connections
    .filter((connection) => isSelfConnectionRecord(connection, selfKeys))
    .map((connection) => connection.id);
}

async function resolveEffectiveOpenBackendId(id: string, owner?: PoolOwner): Promise<string> {
  if (id === LOCAL_CONNECTION_ID) return LOCAL_CONNECTION_ID;
  const record = (await connectionsStore.list().catch(() => [])).find(
    (connection) => connection.id === id,
  );
  if (!record?.fingerprint) return id;
  const stored = await getStoredSelfFingerprint().catch(() => null);
  let live = cachedLiveSelfFingerprint;
  if (
    stored === null &&
    live === null &&
    backendClients.get(LOCAL_CONNECTION_ID)?.getStatus() === 'connected'
  ) {
    live = await getLiveSelfFingerprintOwned(SELF_FINGERPRINT_PROBE_TIMEOUT_MS, owner).catch(
      () => null,
    );
  }
  const selfKeys = buildSelfFingerprintKeys(stored, live);
  if (isSelfConnectionRecord(record, selfKeys)) {
    return LOCAL_CONNECTION_ID;
  }
  return id;
}

async function performOpenBackendWindowOriginal(
  requestedId: string,
  options?: {
    probeTimeoutMs?: number;
    mayOpen?: () => boolean;
    parentWindow?: Electron.BrowserWindow | null;
    workspaceId?: string;
    /** Open this agent once the backend's window shows (the recent-agent switcher). */
    agent?: ConnectionAgentTarget;
    /** "Switch to": show Settings → Machines once the backend's window shows. */
    switchTo?: boolean;
    bench?: string;
    benchSource?: Electron.WebContents;
  },
  owner?: PoolOwner,
): Promise<{ id: string }> {
  if (options?.mayOpen && !options.mayOpen()) throw new Error('Invitation is no longer current');
  const id = await resolveEffectiveOpenBackendId(requestedId, owner);
  if (options?.mayOpen && !options.mayOpen()) throw new Error('Invitation is no longer current');
  const hadClient = getBackendClientForConnection(id) !== undefined;
  const target = await connectBackendClientOwned(id, undefined, owner);
  try {
    if (id === LOCAL_CONNECTION_ID) {
      // Complete one authenticated request over the pinned transport before
      // creating a renderer, so the common healthy open never flashes the
      // connection-lost overlay. A failure rejects: openLocalAndSpawn's
      // deadline loop retries on it, and a local window without a daemon has
      // no client reconnect posture worth showing. A daemon that is still
      // starting cannot answer yet: open the window so it shows startup
      // progress instead of failing the open at the deadline.
      if (target.getStartupState?.()?.state !== 'starting') {
        try {
          await observeStatus(target, 'performOpenBackendWindow', owner, () =>
            target.request('host.status', undefined, { timeoutMs: options?.probeTimeoutMs }),
          );
        } catch (error) {
          // The connect-time hello can discover startup while this probe waits.
          if (classifyStartupReply(error)?.kind !== 'not-ready') throw error;
        }
      }
    } else {
      // Label the remote by its hostname once it connects (T14). Reuses the
      // live client's `host.status`; fire-and-forget so a slow remote never
      // stalls the open — the label upgrades from `host:port` to
      // `hostname (host:port)` asynchronously (the request queues until the
      // socket connects, so this also covers an unreachable host once the
      // client eventually reconnects). The candidate-host refresh (#1746)
      // piggybacks on the same post-connect window, equally
      // fire-and-forget/fail-soft.
      void captureRemoteHostnameOwned(id, owner);
      void refreshRemoteHostsOwned(id, owner);
      if (await remoteIsNodeOwned(id, target, owner)) throw new NodeWindowRefusedError(id);
    }
    if (options?.mayOpen && !options.mayOpen()) throw new Error('Invitation is no longer current');
    if (
      options?.parentWindow &&
      (await windowHooks.openInWindow?.(
        id,
        options.parentWindow,
        options.workspaceId,
        options.mayOpen,
      ))
    )
      return { id };
    if (options?.mayOpen && !options.mayOpen()) throw new Error('Invitation is no longer current');
    if (options?.bench && windowHooks.openBench) {
      await windowHooks.openBench(id, options.bench, options.benchSource);
      return { id };
    }
    await windowHooks.openOrFocus?.(id);
    if (options?.workspaceId && (!options.mayOpen || options.mayOpen()))
      await windowHooks.showWorkspace?.(id, options.workspaceId);
    if (options?.agent && (!options.mayOpen || options.mayOpen()))
      await windowHooks.showAgent?.(id, options.agent);
    if (options?.switchTo && (!options.mayOpen || options.mayOpen()))
      await windowHooks.showHostsSettings?.(id);
    return { id };
  } catch (error) {
    recordPoolError(owner, error);
    // The always-on local member is never torn down on a failed probe; it
    // lazily rebuilds and main-process services depend on it.
    // A cancelled second open must not disconnect a window already using this client.
    if (id !== LOCAL_CONNECTION_ID && !hadClient) disconnectBackendClient(id);
    throw error;
  }
}

/**
 * Spawn the app-managed sidecar on demand (#439 fallback). Probes the live
 * client's transport first — the on-demand sidecar always binds the local UDS
 * socket, so a WS/TCP client would keep reconnecting to its original target and
 * never reach the daemon we spawned, stranding the renderer on a pending spawn.
 * On a successful spawn, re-broadcast the current status so the reconnect UI
 * updates while the JsonRpcClient's ≤5s reconnect loop picks up the new socket.
 *
 * Extracted from the `backend:spawn-sidecar` handler so {@link openLocalAndSpawn}
 * can reuse the exact same spawn semantics before opening the local backend's
 * windows (the always-on local pooled client keeps the `uds` transport, so the
 * guard passes without any switch).
 */
async function performSpawnSidecar(): Promise<{
  ok: boolean;
  spawned: boolean;
  reason?: string;
  error?: unknown;
}> {
  try {
    const transport = getLocalBackendClient().getConfig().transport;
    if (transport !== 'uds') {
      return {
        ok: false,
        spawned: false,
        reason: `connection target is not a local socket (transport: ${transport})`,
      };
    }
    const result = await spawnSidecarOnDemand(
      process.env,
      app.isPackaged,
      process.resourcesPath,
      process.cwd(),
    );
    if (result.ok) {
      // The daemon-loss modal resolves as soon as the spawn kicked off; the
      // JsonRpcClient's ≤5s reconnect loop picks up the socket once the
      // daemon is serving and broadcasts `backend:status` as usual. Scoped to
      // local windows: this is the LOCAL client's status, and openLocalAndSpawn
      // makes the spawn reachable from remote windows — an unscoped broadcast
      // would let an already-connected local client mark a remote window's
      // still-dead backend healthy and wrongly dismiss its overlay.
      const client = getLocalBackendClient();
      broadcastBackendStatus(LOCAL_CONNECTION_ID, client);
    }
    return result;
  } catch (error) {
    return { ok: false, spawned: false, error: toErrorPayload(error) };
  }
}

interface RestartOrphanedSidecarIpcResult {
  ok: boolean;
  spawned: boolean;
  cancelled?: boolean;
  reason?: string;
  error?: unknown;
}

/**
 * In-flight orphan recovery; concurrent invocations (toast double-click, a
 * second window) share the same promise so the verify/confirm/kill sequence
 * runs at most once at a time (mirrors `spawnOnDemandInFlight`).
 */
let restartOrphanInFlight: Promise<RestartOrphanedSidecarIpcResult> | null = null;

/**
 * Kill-and-restart recovery for an orphaned sidecar (#2444): the user accepted
 * the renderer's offer to replace the adopted leftover daemon (executable
 * inside our own bundle) with the bundled sidecar. Wires the real main-process
 * collaborators into {@link restartOrphanedSidecar}: agent-safety via the live
 * client's `isResponding` flags, a native confirmation dialog when agents
 * would be interrupted, and the existing on-demand spawn path (which re-probes
 * the socket and never runs two daemons side by side). On success the new
 * transport posture is re-broadcast.
 */
function performRestartOrphanedSidecar(): Promise<RestartOrphanedSidecarIpcResult> {
  if (restartOrphanInFlight) return restartOrphanInFlight;
  restartOrphanInFlight = doPerformRestartOrphanedSidecar().finally(() => {
    restartOrphanInFlight = null;
  });
  return restartOrphanInFlight;
}

async function doPerformRestartOrphanedSidecar(): Promise<RestartOrphanedSidecarIpcResult> {
  try {
    const [{ dialog }, { listRespondingAgents }, { buildOrphanRestartDialogOptions }] =
      await Promise.all([
        import('electron'),
        import('../../../main/running-agents'),
        import('../../../main/orphan-restart-dialog'),
      ]);
    const result = await restartOrphanedSidecar({
      getOrphanedSidecarInfo,
      clearOrphanState: () => {
        setOrphanedSidecarInfo(null);
        setDaemonVersionInfo(null);
      },
      detectOrphan: () => detectOrphanedSidecar(process.env, process.resourcesPath),
      listRespondingAgents: () => listRespondingAgents(getLocalBackendClient()),
      confirmInterrupt: async (agents) => {
        const focused = BrowserWindow.getFocusedWindow();
        const options = buildOrphanRestartDialogOptions(agents);
        const outcome = focused
          ? await dialog.showMessageBox(focused, options)
          : await dialog.showMessageBox(options);
        return outcome.response === 0;
      },
      kill: defaultKill,
      spawnSidecar: () =>
        spawnSidecarOnDemand(process.env, app.isPackaged, process.resourcesPath, process.cwd()),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    if (result.ok) {
      const client = getLocalBackendClient();
      // Scoped to local windows: this is the LOCAL client's status. Sent to
      // every window, a connected local client would mark a remote window's
      // still-dead backend healthy and dismiss its overlay.
      broadcastBackendStatus(LOCAL_CONNECTION_ID, client);
    }
    return result;
  } catch (error) {
    return { ok: false, spawned: false, error: toErrorPayload(error) };
  }
}

/** How long "Open local" keeps probing for the freshly spawned daemon. */
const OPEN_LOCAL_PROBE_DEADLINE_MS = 15_000;
/** Cadence between "Open local" probe retries while the daemon starts up. */
const OPEN_LOCAL_PROBE_RETRY_MS = 500;

/**
 * Open-only "Open local" recovery from a remote window's stopped overlay:
 * spawn the app-managed sidecar (if needed) AND open/focus the local backend's
 * windows in a SINGLE main-process action. Nothing retargets any existing
 * window — the initiating remote window keeps its own (dead) backend and its
 * overlay; the user lands in a local window alongside it.
 *
 * Why this lives wholly in main: the two steps must complete even if the
 * initiating renderer is closed mid-flight, and spawn-then-open belongs in one
 * action so a fresh local window never opens against a socket nobody serves.
 *
 * Order matters: spawn FIRST so the local UDS socket is (about to be) served,
 * THEN open. `spawnSidecarOnDemand` resolves as soon as the child is forked —
 * before the daemon binds the socket — and a connect attempt against an
 * unserved socket rejects fast, so the open retries on a short cadence until
 * the daemon answers the authenticated probe (or the deadline lapses). A spawn
 * that reports a live daemon already on the socket (`spawned: false`) still
 * proceeds to the open. The spawn's uds guard needs no switch: the always-on
 * local pooled client is UDS-configured regardless of any window's backend.
 *
 * Each probe is bounded by the REMAINING deadline budget (not the client's
 * flat 30s request default): a socket that accepts but never answers would
 * otherwise hold this IPC — and the overlay's disabled button — well past the
 * documented deadline.
 */
export async function openLocalAndSpawn(): Promise<{
  ok: boolean;
  spawned: boolean;
  reason?: string;
  error?: unknown;
}> {
  const spawnResult = await performSpawnSidecar();
  if (!spawnResult.ok) return spawnResult;
  const deadline = Date.now() + OPEN_LOCAL_PROBE_DEADLINE_MS;
  for (;;) {
    try {
      const remainingMs = Math.max(deadline - Date.now(), OPEN_LOCAL_PROBE_RETRY_MS);
      await openBackendWindow(LOCAL_CONNECTION_ID, { probeTimeoutMs: remainingMs });
      return spawnResult;
    } catch (error) {
      if (Date.now() >= deadline) {
        return { ...spawnResult, ok: false, error: toErrorPayload(error) };
      }
      await new Promise((resolve) => setTimeout(resolve, OPEN_LOCAL_PROBE_RETRY_MS));
    }
  }
}

/**
 * Remove one stored connection with full teardown: forget it in the store
 * (tombstone written so keychain sync propagates the deletion; the store
 * resets a matching persisted `activeId` to local itself), dispose its pooled
 * client, close its windows, and broadcast. Runs INSIDE the connection-operation
 * queue — callers must already hold the enqueued critical section
 * (monorepo#2228): a stale pre-queue read could disconnect the backend the
 * user just selected behind a concurrent operation.
 *
 * `latchSuppression` controls the self-entry marker. `connections:forget`
 * passes `true`: forgetting this machine's own published entry is a local
 * unpublish, so the persistent "do not auto-publish" marker is set so the
 * originator honors the removal and never silently re-asserts (spec "Forget =
 * fingerprint-keyed tombstone"); cleared only by an explicit re-publish.
 * `connections:unpublish-self` passes `false`: the record is removed but
 * auto-publish offers stay allowed.
 */
function forgetConnectionLocked(
  id: string,
  latchSuppression: boolean | 'force',
  parent?: PoolOwner,
): Promise<void> {
  return poolWork('forgetConnectionLocked', parent, (owner) =>
    forgetConnectionLockedOriginal(id, latchSuppression, owner),
  );
}
async function forgetConnectionLockedOriginal(
  id: string,
  latchSuppression: boolean | 'force',
  owner?: PoolOwner,
): Promise<void> {
  const wasActive = (await connectionsStore.getActiveId()) === id;
  // The fingerprint match is resolved BEFORE the forget (the record is still
  // readable), but the marker is set only AFTER the forget succeeds —
  // latching it first would leave a published entry with refresh-self
  // permanently disabled if the forget throws. Fail-soft on any lookup error.
  // `'force'` is used by explicit `connections:unpublish-self` after
  // `findSelfRecord` already proved `id` is this machine's self entry, so
  // suppression latches right after `forget` and before teardown/broadcast.
  let forgetsSelf = latchSuppression === 'force';
  if (latchSuppression === true) {
    try {
      const [records, selfFingerprint] = await Promise.all([
        connectionsStore.list(),
        getStoredSelfFingerprint(),
      ]);
      const target = records.find((c) => c.id === id);
      const targetKey = normalizeFingerprint(target?.fingerprint);
      forgetsSelf = selfFingerprint !== null && targetKey === selfFingerprint;
    } catch (error) {
      recordPoolError(owner, error);
      logger.warn('Could not evaluate self-entry suppression on forget (fail-soft)', {
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await connectionsStore.forget(id); // rejects the reserved local id; resets a matching activeId
  if (forgetsSelf) await setAutoPublishSuppressed(true);
  if (wasActive) {
    // The persisted activeId fell back to local; rebuild anything gated on it.
    mainEvents.emit('backend-connection-changed');
  }
  // If the forgotten backend owns every live window, create/focus local
  // before destroying any of them. This prevents window-all-closed from
  // entering the quit/session-clear path between teardown and fallback.
  await windowHooks.ensureLocalWindowBeforeClose?.(id);
  await windowHooks.closeForBackend?.(id);
  disconnectBackendClient(id);
  await broadcastConnectionsChangedOwned(owner);
}

/**
 * A cloud tenant's client stopped on a {@link CloudAccessError}. A `1008`
 * revocation asks the account API what changed: a tenant no longer listed
 * leaves (through {@link handleCloudTenantsChange}); one still listed dials
 * once more with a new token; otherwise the record shows why it is stopped.
 */
async function handleCloudAccessFailure(
  id: string,
  instance: JsonRpcClient,
  error: CloudAccessError,
): Promise<void> {
  try {
    if (error.reason === 'revoked') {
      const outcome = await cloudTenantRevoked(id);
      if (outcome === 'reconnect' && backendClients.get(id) === instance) {
        instance.retryNow();
        return;
      }
    }
    await broadcastConnectionsChanged();
  } catch (failure) {
    logger.warn('Could not settle a cloud tenant refusal', {
      id,
      error: failure instanceof Error ? failure.message : String(failure),
    });
  }
}

/**
 * Cloud tenants changed: tenants that left the list (access removed, signed
 * in as someone else, the Labs switch turned off) leave every window and rail
 * like a forgotten machine; tenants that may connect again (signed back in)
 * are dialed now.
 */
async function handleCloudTenantsChange(change: {
  removed: string[];
  reconnect: string[];
  accessEnded?: string[];
}): Promise<void> {
  // Tell the user once per window (its shown renderer), before its views close.
  for (const name of change.accessEnded ?? []) {
    for (const win of getAppWindows()) {
      if (win.isDestroyed()) continue;
      try {
        getShownRendererWebContents(win).send(IPC_CHANNELS.CLOUD_ACCOUNT.TENANT_REMOVED, { name });
      } catch {
        // A closing window: nothing to tell.
      }
    }
  }
  for (const id of change.removed) {
    try {
      await windowHooks.ensureLocalWindowBeforeClose?.(id);
      await windowHooks.closeForBackend?.(id);
    } catch (error) {
      logger.warn('Could not close a removed cloud tenant', {
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    liveConnectionRecords.delete(id);
    disconnectBackendClient(id);
  }
  for (const id of change.reconnect) backendClients.get(id)?.retryNow();
  await broadcastConnectionsChanged();
}

let cloudTenantsSubscribed = false;
function subscribeCloudTenants(): void {
  if (cloudTenantsSubscribed) return;
  cloudTenantsSubscribed = true;
  onCloudTenantsChanged((change) => {
    void handleCloudTenantsChange(change).catch((error: unknown) =>
      logger.warn('Cloud tenant change failed', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  });
}

/** Whether the pooled client of `id` is connected right now. */
export function isBackendClientConnected(id: string): boolean {
  return backendClients.get(id)?.getStatus() === 'connected';
}

/**
 * Dial `id` now, for a user who asked to see that machine: resolves `true`
 * once it is connected and `false` once that attempt fails.
 */
export async function retryBackendConnection(id: string): Promise<boolean> {
  // A cloud tenant stopped after repeated revocations dials again only when asked.
  if (isCloudConnectionId(id)) retryCloudTenant(id);
  const client = await connectBackendClient(id);
  if (client.getStatus() === 'connected') return true;
  return new Promise((resolve) => {
    const onStatus = (status: string): void => {
      if (status !== 'connected' && status !== 'disconnected') return;
      client.off('status', onStatus);
      resolve(status === 'connected');
    };
    client.on('status', onStatus);
    // No dial now (cooldown, shutting down) and none in flight: report the failure at once.
    if (!client.retryNow() && client.getStatus() !== 'connecting') {
      client.off('status', onStatus);
      resolve(false);
    }
  });
}

/**
 * Ids of the machines a window may show in its machine rail: every saved
 * connection except nodes, which never open a window, then every host joined
 * as a guest.
 */
/**
 * Every saved machine: connection records (self records and nodes included)
 * and guest sessions. Restored frames drop machines that are not listed, so
 * this throws when either store cannot be read in full rather than listing
 * its machines as forgotten.
 */
export async function listSavedMachineIds(): Promise<string[]> {
  const [connections, guests, cloud] = await Promise.all([
    connectionsStore.listIdsStrict(),
    guestSessionsStore.listIdsStrict(),
    listCloudTenantRecordsSafe(),
  ]);
  return [...connections, ...cloud.map((record) => record.id), ...guests];
}

export async function readMachineRailDirectory() {
  const [list, guests] = await Promise.all([
    listConnectionsOwned(),
    buildGuestSessionsListResult(),
  ]);
  return {
    connections: list.connections,
    connectedIds: list.connectedIds ?? [],
    pinnedVersion: list.pinnedVersion ?? null,
    guestSessions: guests.sessions,
    guestConnectedIds: guests.connectedIds,
    updatingIds: [...backendUpdateRequests.keys()],
  };
}

export function triggerMachineRailBackendUpdate(id: string): Promise<UpdateBackendResult> {
  return requestBackendUpdate(id);
}

let benchWorkspacesFetcher:
  | ((sender: Electron.WebContents, id: string, summaryOnly?: boolean) => Promise<BenchWorkspace[]>)
  | null = null;

export async function fetchBenchWorkspacesForMachine(
  sender: Electron.WebContents,
  id: string,
  summaryOnly = false,
): Promise<BenchWorkspace[]> {
  if (!benchWorkspacesFetcher) return [];
  return benchWorkspacesFetcher(sender, id, summaryOnly);
}

export async function listMachineRailCandidateIds(): Promise<string[]> {
  // Eligibility must use the actual store, never the presentation snapshots
  // retained for live renderers. Self records remain unavailable for new rails.
  const [connections, guests, selfKeys, cloud] = await Promise.all([
    connectionsStore.list(),
    guestSessionsStore.list(),
    resolveSelfFingerprintKeys(SELF_FINGERPRINT_PROBE_TIMEOUT_MS),
    listCloudTenantRecordsSafe(),
  ]);
  return [
    ...connections
      .filter(
        (connection) =>
          connection.daemonMode !== 'node' && !isSelfConnectionRecord(connection, selfKeys),
      )
      .map((connection) => connection.id),
    ...cloud.map((record) => record.id),
    ...guests.map((session) => session.id),
  ];
}

/** Register the backend bridge IPC handlers (idempotent). */
export function registerBackendHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;
  subscribeCloudTenants();

  // Local-only user gesture. Never forward this channel or native operations to a daemon.
  ipcMain.handle(BACKEND.DESKTOP_PERMISSIONS, async (event, params: unknown) => {
    try {
      const { client } = getBackendClientForIpcEvent(event);
      return { ok: true, result: await requestDesktopPermissions(client, params) };
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  });
  ipcMain.handle(BACKEND.DESKTOP_OS_PERMISSIONS, async (_event, params: unknown) => {
    try {
      return { ok: true, result: await requestLocalDesktopPermissions(params) };
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  });

  nativeReviewRoutes = registerNativeReviewHandlers(ipcMain, {
    readBackend: (id) => backendClients.get(id),
    prepare: (client, connection, input) => {
      const feed = nativeReviewFeeds.get(client);
      if (!feed) return Promise.reject(new Error('NATIVE_REVIEW_UNAVAILABLE'));
      return feed.prepare(connection, input);
    },
  });
  selectionRoutes = registerRepositorySelectionHandlers(ipcMain, {
    readBackend: (id) => backendClients.get(id),
    capture: (client, connection, root) => {
      const feed = selectionFeeds.get(client);
      if (!feed) return Promise.reject(new Error('REPOSITORY_SELECTION_UNAVAILABLE'));
      return feed.capture(connection, root);
    },
  });
  checkoutRoutes = registerRepositoryCheckoutHandlers(ipcMain, {
    readBackend: (id) => backendClients.get(id),
    capture: (client, connection, query) => {
      const feed = checkoutFeeds.get(client);
      if (!feed) return Promise.reject(new Error('REPOSITORY_CHECKOUT_UNAVAILABLE'));
      return feed.capture(connection, query);
    },
    errorPayload: toErrorPayload,
  });
  prMonitorRoutes = registerPrMonitorHandlers(ipcMain, {
    readBackend: (id) => backendClients.get(id),
    errorPayload: toErrorPayload,
  });
  resourceRoutes = registerRepositoryResourceHandlers(ipcMain, {
    readBackend: (id) => backendClients.get(id),
    capture: (client, connection, workspaceId) => {
      const feed = resourceFeeds.get(client);
      if (!feed) return Promise.reject(new Error('REPOSITORY_RESOURCE_UNAVAILABLE'));
      return feed.capture(connection, workspaceId);
    },
  });
  repositoryRoutes = registerRepositoryRouteHandlers(ipcMain, {
    // Explicit pool lookup only: do not instantiate local or follow focus.
    readBackend: (id) => backendClients.get(id),
    resolveLifetime: ({ client, connection, root }) =>
      repositoryFeeds.get(client)?.capture(connection, root) ?? null,
    errorPayload: toErrorPayload,
  });

  const parsePreEncodedParamsJson = (
    value: unknown,
  ): { ok: true; parsed: unknown } | { ok: false } => {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.includes('\n') ||
      value.includes('\r')
    ) {
      return { ok: false };
    }
    try {
      return { ok: true, parsed: JSON.parse(value) };
    } catch {
      return { ok: false };
    }
  };

  ipcMain.handle(
    BACKEND.REQUEST,
    async (
      event,
      payload: {
        method?: string;
        params?: unknown;
        paramsJson?: string;
        timeoutMs?: number;
        localMachine?: boolean;
        reviewMonitoring?: unknown;
      },
    ) => {
      const method = payload?.method;
      if (typeof method !== 'string' || method.length === 0) {
        return { ok: false, error: { code: 'INVALID_PARAMS', message: 'method is required' } };
      }
      const rawParamsJson = payload?.paramsJson;
      let parsedParamsJson: unknown;
      if (rawParamsJson !== undefined) {
        const validated = parsePreEncodedParamsJson(rawParamsJson);
        if (!validated.ok) {
          return {
            ok: false,
            error: {
              code: 'INVALID_PARAMS',
              // i18n-ignore (wire-protocol error)
              message: 'paramsJson must be a valid single-line JSON value',
            },
          };
        }
        parsedParamsJson = validated.parsed;
      }
      const getParams = (): unknown =>
        payload.params !== undefined ? payload.params : parsedParamsJson;
      try {
        if (method === DRAFT_SYNC_METHOD) {
          return sharedDraftRequest(
            event,
            payload.params !== undefined ? payload : { ...payload, params: getParams() },
          );
        }
        if (
          method.startsWith('sourceControl.read.') ||
          method.startsWith('sourceControl.checkout.') ||
          method === 'workspace.repositoryContext' ||
          method === 'workspace.repositoryContext.capture' ||
          method === 'workspace.repositoryContext.release' ||
          method === 'workspace.repositorySelection.capture' ||
          method === 'workspace.repositorySelection.save' ||
          method === 'workspace.repositorySelection.reset' ||
          method === 'workspace.repositorySelection.reconcile' ||
          method === 'workspace.repositorySelection.release' ||
          method === 'accept-changes.reconcile' ||
          method === 'accept-changes.release' ||
          ((method === 'accept-changes.prepare' || method === 'accept-changes.execute') &&
            (() => {
              const p = getParams();
              return (
                p !== null &&
                typeof p === 'object' &&
                Object.prototype.hasOwnProperty.call(p, 'review')
              );
            })())
        ) {
          return {
            ok: false,
            // i18n-ignore (internal route diagnostic; facade emits a typed unavailable state)
            error: { code: 'REPOSITORY_ROUTE_UNAVAILABLE', message: 'Repository route required' },
          };
        }
        if (method === 'workspace.create') {
          const createParams = getParams();
          if (
            createParams !== null &&
            typeof createParams === 'object' &&
            Object.prototype.hasOwnProperty.call(createParams, 'repositoryCheckout')
          ) {
            if (payload.localMachine === true || !checkoutRoutes)
              return {
                ok: false,
                error: {
                  code: 'REPOSITORY_CHECKOUT_UNAVAILABLE',
                  message: 'REPOSITORY_CHECKOUT_UNAVAILABLE',
                },
              };
            return checkoutRoutes.create(event, createParams, payload.timeoutMs);
          }
        }
        // `timeoutMs` is an optional per-call override forwarded verbatim to the
        // JSON-RPC client. Long daemon operations (e.g. `git.pull`, whose own
        // bound exceeds the flat 30s default) pass a larger value so the daemon's
        // structured `{ok:false}` result wins over a transport timeout.
        const timeoutMs = typeof payload?.timeoutMs === 'number' ? payload.timeoutMs : undefined;
        const history =
          payload.localMachine === true || !REVIEW_MONITOR_HISTORY_METHODS.has(method)
            ? undefined
            : prMonitorRoutes?.requestHistory(
                event,
                method,
                getParams(),
                payload.reviewMonitoring,
                timeoutMs,
              );
        if (history !== undefined) return history;
        const { backendId, client } =
          payload.localMachine === true
            ? { backendId: LOCAL_CONNECTION_ID, client: getLocalBackendClient() }
            : getBackendClientForIpcEvent(event);
        // Bulk attachment transfers on a remote backend ride their own
        // short-lived connection so a slow-draining 20+ MiB frame never
        // head-of-line-blocks the main channel (its heartbeat and unrelated
        // RPCs stay unaffected) — monorepo#2458. The local UDS sidecar keeps
        // the single socket: no uplink to saturate, same-host bandwidth.
        if (shouldUseTransferConnection(method, client.getConfig())) {
          poolAuxiliary('transfer');
          const result = await requestOverTransferConnection(
            client.getConfig(),
            method,
            getParams(),
            { timeoutMs },
            backendId,
          );
          return { ok: true, result };
        }
        const nameGuard =
          method === 'system.status' ? beginGuestHostnameRead(backendId, client) : undefined;
        // Renderer capability/identity reads must not renegotiate the pooled
        // connection: a real hello invalidates desktop consent and its event epoch.
        // Main-owned identity refreshes and explicit renderer hellos still go on wire.
        let result: unknown;
        if (method === 'client.hello') {
          const helloParams = getParams();
          const helloRead =
            helloParams == null ||
            (typeof helloParams === 'object' &&
              !Array.isArray(helloParams) &&
              Object.keys(helloParams).length === 0);
          result = helloRead
            ? await client.readHelloSnapshot()
            : await client.request(method, helloParams, { timeoutMs });
        } else if (payload.params === undefined && rawParamsJson !== undefined) {
          result = await client.request(method, undefined, {
            timeoutMs,
            paramsJson: rawParamsJson,
          });
        } else {
          result = await client.request(method, payload?.params, {
            timeoutMs,
          });
        }
        if (nameGuard?.()) void refreshGuestHostname(backendId, result, nameGuard);
        const expected = invitedClientCredentials.get(client);
        if (expected && method === 'principal.me') {
          const snapshot = parsePrincipalSnapshot(invitedClientHellos.get(client), result);
          if (!snapshot || snapshot.principal.id !== expected.principalId || !invitedRole(snapshot))
            throw new Error('Invited principal unavailable');
        }
        return { ok: true, result };
      } catch (error) {
        return { ok: false, error: toErrorPayload(error) };
      }
    },
  );

  ipcMain.handle(BACKEND.SUBSCRIBE, async (event, params: unknown) => {
    try {
      if (typeof params === 'string') {
        if (!parsePreEncodedParamsJson(params).ok) {
          return {
            ok: false,
            error: {
              code: 'INVALID_PARAMS',
              // i18n-ignore (wire-protocol error)
              message: 'paramsJson must be a valid single-line JSON value',
            },
          };
        }
        const result = await getBackendClientForIpcEvent(event).client.request(
          'events.subscribe',
          undefined,
          { paramsJson: params },
        );
        return { ok: true, result };
      }
      const result = await getBackendClientForIpcEvent(event).client.request(
        'events.subscribe',
        params,
      );
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  });

  ipcMain.handle(
    BACKEND.UNSUBSCRIBE,
    async (event, params: { subscriptionId?: string; workspaceId?: string }) => {
      try {
        const result = await getBackendClientForIpcEvent(event).client.request(
          'events.unsubscribe',
          params,
        );
        return { ok: true, result };
      } catch (error) {
        return { ok: false, error: toErrorPayload(error) };
      }
    },
  );

  ipcMain.handle(BACKEND.READ_PRINCIPAL, async (event) => {
    try {
      return await poolWork('principal-discovery', undefined, async (owner) => {
        const { backendId, client } = getBackendClientForIpcEvent(event);
        poolClient(owner, client);
        const connection = client.getRepositoryConnection();
        const hello = client.getAcknowledgedHello();
        if (!connection || !hello) throw new Error('Principal discovery unavailable');
        const principal = await client.requestOnCapturedConnection(
          connection,
          'principal.me',
          {},
          undefined,
          owner?.producer,
        );
        if (
          event.sender.isDestroyed() ||
          getBackendIdForWebContents(event.sender) !== backendId ||
          backendClients.get(backendId) !== client ||
          client.getRepositoryConnection() !== connection
        )
          throw new Error('Principal discovery connection changed');
        const expected = invitedClientCredentials.get(client);
        if (expected) {
          const snapshot = parsePrincipalSnapshot(hello, principal);
          if (!snapshot || snapshot.principal.id !== expected.principalId || !invitedRole(snapshot))
            return {
              ok: false,
              // i18n-ignore (internal diagnostic; principal hydration renders its localized state)
              error: { code: 'AUTH_REJECTED', message: 'Invited principal unavailable' },
            };
        }
        return { ok: true, result: { hello, principal } };
      });
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  });

  ipcMain.handle(BACKEND.NODE_CAPABILITIES, (event) => {
    try {
      const { client } = getBackendClientForIpcEvent(event);
      return { ok: true, result: { server: { capabilities: client.getNodeCapabilities() } } };
    } catch (error) {
      return { ok: false, error: toErrorPayload(error) };
    }
  });

  ipcMain.handle(BACKEND.GET_STATUS, async (event) => {
    const { backendId, client } = getBackendClientForIpcEvent(event);
    const payload = backendStatusPayload(backendId, client);
    // Boot-time startup failures fire before this module registers its
    // `onSidecarStartupFailed` listener and before any window exists, so the
    // broadcast alone is lossy. Expose the latched failure here so the
    // renderer's boot-time get-status fetch learns about it regardless of
    // ordering (PR #402 review; spec addendum under "Pinned IPC contract").
    const startupFailure = backendId === LOCAL_CONNECTION_ID ? getSidecarStartupFailure() : null;
    const snapshot: BackendStatusSnapshot = startupFailure
      ? {
          ...payload,
          sidecarStartupFailed: true,
          sidecarStartupFailedReason: startupFailure.reason,
        }
      : payload;
    return snapshot;
  });

  ipcMain.handle(BACKEND.SPAWN_SIDECAR, async () => {
    poolAuxiliary('sidecar');
    return performSpawnSidecar();
  });

  // Kill-and-restart recovery for an orphaned sidecar (#2444).
  ipcMain.handle(BACKEND.RESTART_ORPHANED_SIDECAR, async () => {
    poolAuxiliary('sidecar');
    return performRestartOrphanedSidecar();
  });

  // Open-only recovery: spawn the sidecar (if needed) AND open/focus the local
  // backend's windows in one main-side action; no window is retargeted.
  ipcMain.handle(BACKEND.OPEN_LOCAL_AND_SPAWN, async () => {
    poolAuxiliary('sidecar');
    return openLocalAndSpawn();
  });

  // Per-run sidecar log capture: the renderer's daemon-loss dialog offers to
  // show the captured stdout/stderr tail from the last sidecar run. The
  // payload is renderer-safe by construction (no env values, no secrets).
  ipcMain.handle(BACKEND.GET_SIDECAR_RUN_LOG, async () => getSidecarRunLog());

  // Sidecar posture but the spawn could not happen at all (binary not found,
  // spawn error): broadcast a `sidecarStartupFailed` marker on the status
  // channel (same pattern as `sidecarGaveUp`) so the renderer says the
  // app-managed intentd failed to start instead of "connection was lost".
  onSidecarStartupFailed((reason) => {
    poolAuxiliary('sidecar');
    const instance = getBackendClient();
    broadcastBackendStatus(LOCAL_CONNECTION_ID, instance, {
      extras: { sidecarStartupFailed: true, reason },
    });
  });

  // The local sidecar started launching, answered its first probe, or exited
  // before answering (intent-hq/intent#10525). Once it answers, dial it now
  // rather than waiting out the reconnect backoff.
  onSidecarStartingChanged((_starting, { answered }) => {
    poolAuxiliary('sidecar');
    const instance = getBackendClient();
    if (answered) instance.retryNow();
    broadcastBackendStatus(LOCAL_CONNECTION_ID, instance);
  });

  // Crash-looping sidecar: the restart policy exhausted its attempts. Reuse
  // the `backend:status` channel with a `sidecarGaveUp` marker (same pattern
  // as `reconnected`) so the renderer surfaces the daemon-loss modal instead
  // of the sidecar dying invisibly (#439).
  onSidecarGaveUp((reason) => {
    poolAuxiliary('sidecar');
    const instance = getBackendClient();
    // Report the client's ACTUAL status: in the probe→spawn TOCTOU race the
    // crash-looping child lost the socket to an external daemon the client
    // has meanwhile connected to — hardcoding 'disconnected' would flip a
    // healthy renderer to 'down' until the next poll corrected it.
    broadcastBackendStatus(LOCAL_CONNECTION_ID, instance, {
      extras: { sidecarGaveUp: true, reason },
    });
  });

  registerConnectionsHandlers();
  registerGuestSessionsHandlers();
  registerPresenceHandlers();

  // Keychain sync (T3): pref-gated (opt-out — absent reads as enabled on
  // macOS), fail-soft, fully async. When a reconcile pulls remote changes into
  // the store, refresh every renderer via the existing connections:changed
  // broadcast. Availability changes push connections:sync-status-changed so
  // the settings UI stays live (T4). Guest sessions ride the same lifecycle as
  // a secondary pass against their own keychain service.
  keychainSyncLifecycle = initKeychainSyncLifecycle({
    onRemoteApplied: () => {
      poolAuxiliary('keychain-engine');
      return broadcastConnectionsChanged();
    },
    guestAdapter: guestSessionsStore.createInvitedSyncAdapter(authenticateInvitedCredential),
    onGuestRemoteApplied: () => {
      poolAuxiliary('keychain-engine');
      return broadcastGuestSessionsChanged();
    },
    onStatusChanged: (status) => sendToWindows(CONNECTIONS.SYNC_STATUS_CHANGED, status),
  });

  logger.info('Backend bridge IPC handlers registered');
}

type SavedRemoteConnection = ConnectionRecord & {
  host: string;
  port: number;
  fingerprint: string;
};

async function getRemoteConnection(id: string): Promise<SavedRemoteConnection> {
  if (id === LOCAL_CONNECTION_ID) throw new Error('Cannot update the local connection');
  const connection = (await connectionsStore.list()).find((candidate) => candidate.id === id);
  if (!connection) throw new Error(`Unknown connection id: ${id}`);
  if (connection.isLocal || !connection.host || !connection.port || !connection.fingerprint) {
    throw new Error(`Connection is not a saved remote: ${id}`);
  }
  return connection as SavedRemoteConnection;
}

function connectionTunnelOperation(id: string, enabled?: boolean): Promise<ConnectionTunnelResult> {
  return enqueueConnectionOperation(async (owner) => {
    await getRemoteConnection(id);
    const client = backendClients.get(id);
    if (!client) {
      throw new Error('The remote device is not connected'); // i18n-ignore (connection diagnostic)
    }
    const assertConnected = () => {
      if (backendClients.get(id) !== client || client.getStatus() !== 'connected') {
        throw new Error('The remote device is not connected'); // i18n-ignore (connection diagnostic)
      }
    };
    assertConnected();
    const request = async (method: string, params?: unknown): Promise<unknown> => {
      assertConnected();
      const result = await poolRequest(owner, client, method, params);
      assertConnected();
      return result;
    };
    if (enabled === undefined) return getConnectionTunnel(request);
    const result = await setConnectionTunnel(request, enabled);
    if (result.supported) await refreshRemoteHostsOwned(id, owner, result.enabled);
    return result;
  });
}

async function loadSavedConnectionSecret(
  id: string,
): Promise<{ status: 'success'; token: string } | { status: 'secret-unavailable' }> {
  try {
    const token = await connectionsStore.getDecryptedToken(id);
    return token ? { status: 'success', token } : { status: 'secret-unavailable' };
  } catch {
    return { status: 'secret-unavailable' };
  }
}

async function validateConnectionAddress(
  connection: ConnectionRecord,
  host: string,
  port: number,
  token: string,
  confirmedFingerprint?: string,
): Promise<TestConnectionResult> {
  assertNormalAppOperation();
  // Trust before transmission (monorepo#3782): probe the address WITHOUT the
  // bearer token first — the saved secret must never reach a host whose
  // certificate the user has not confirmed. The unauthenticated upgrade is
  // expected to be rejected (PROTOCOL §2.1); only the TLS-layer fingerprint
  // matters here.
  const probe = await captureFingerprint({ host, port });
  if (!probe.ok) {
    // No pin is passed on this probe, so `fingerprint-mismatch` cannot occur;
    // the branch only satisfies the narrowed result union.
    return {
      status: 'failed',
      reason: probe.code === 'fingerprint-mismatch' ? 'connect-failed' : probe.code,
    };
  }
  const actualFingerprint = normalizeTransportFingerprint(probe.fingerprint ?? '');
  const expectedFingerprint = normalizeTransportFingerprint(connection.fingerprint ?? '');
  if (!actualFingerprint || !expectedFingerprint) {
    return { status: 'failed', reason: 'no-certificate' };
  }
  const confirmed = confirmedFingerprint
    ? normalizeTransportFingerprint(confirmedFingerprint)
    : undefined;
  if (actualFingerprint !== expectedFingerprint && confirmed !== actualFingerprint) {
    return {
      status: 'fingerprint-confirmation-required',
      expectedFingerprint,
      actualFingerprint,
    };
  }
  // The presented certificate is trusted (saved pin or explicit user
  // confirmation) — only now is the token transmitted, exercising the real
  // authenticated upgrade path. The trusted fingerprint is pinned at the TLS
  // handshake (`expectedFingerprint`): a certificate swap between the two
  // probes aborts the connection before the upgrade request — and the token —
  // is written (TOCTOU, monorepo#3782), surfacing as a fresh confirmation
  // requirement instead of a disclosure.
  const captured = await captureFingerprint({
    host,
    port,
    token,
    expectedFingerprint: actualFingerprint,
  });
  if (!captured.ok) {
    if (captured.code === 'fingerprint-mismatch') {
      const swappedFingerprint = normalizeTransportFingerprint(captured.actualFingerprint);
      // An empty presented fingerprint means no certificate — a plain failure,
      // not something to ask the user to confirm.
      if (!swappedFingerprint) {
        return { status: 'failed', reason: 'no-certificate' };
      }
      return {
        status: 'fingerprint-confirmation-required',
        expectedFingerprint,
        actualFingerprint: swappedFingerprint,
      };
    }
    return { status: 'failed', reason: captured.code };
  }
  if (!captured.tokenValid) {
    return { status: 'authentication-rejected', statusCode: captured.statusCode ?? 401 };
  }
  if (!captured.connected) {
    return {
      status: 'failed',
      reason: 'connect-failed',
      ...(captured.statusCode !== undefined ? { statusCode: captured.statusCode } : {}),
    };
  }
  return { status: 'success', fingerprint: actualFingerprint };
}

/** Rebuild only an already-open client after its durable transport config changed. */
function rebuildConnectionClientIfOpen(id: string, parent?: PoolOwner): Promise<void> {
  return poolWork('rebuildConnectionClientIfOpen', parent, (owner) =>
    rebuildConnectionClientIfOpenOriginal(id, owner),
  );
}
async function rebuildConnectionClientIfOpenOriginal(id: string, owner?: PoolOwner): Promise<void> {
  if (!backendClients.has(id)) return;
  disconnectBackendClient(id);
  await connectBackendClientOwned(id, undefined, owner);
}

/**
 * Register the multi-backend connections registry IPC handlers (part of
 * {@link registerBackendHandlers}). Each channel validates its params against
 * the T0 Zod schema before touching the store/transport. The bearer token
 * crosses renderer→main only at capture/add time (the user just typed it); it
 * is consumed here and never echoed onto any returned connection shape.
 */
function registerConnectionsHandlers(): void {
  // List all connections (local first, then remotes) + the active selection.
  ipcMain.handle(
    CONNECTIONS.LIST,
    createValidatedHandler(
      ConnectionsListSchema,
      async (event) =>
        listConnections(
          event.sender ? getBackendIdForWebContents(event.sender) : LOCAL_CONNECTION_ID,
        ),
      CONNECTIONS.LIST,
    ),
  );

  // Trust-on-first-use: open a `wss` connection, read the presented cert's
  // fingerprint for the user to confirm, then close. On a structured capture
  // failure (timeout / connect-failed / no-certificate) reject so the renderer
  // surfaces the reason; on success return the fingerprint (no token) plus
  // whether the daemon accepted the token on the capture upgrade, so a bad or
  // stale token surfaces during pairing instead of after the entry is stored.
  ipcMain.handle(
    CONNECTIONS.CAPTURE_FINGERPRINT,
    createValidatedHandler(
      ConnectionsCaptureFingerprintSchema,
      async (_event, params) => {
        assertNormalAppOperation();
        poolAuxiliary('connection-probe');
        const result = await captureFingerprint(params);
        if (!result.ok) {
          throw new Error(result.error);
        }
        return {
          fingerprint: result.fingerprint,
          tokenValid: result.tokenValid,
          ...(result.statusCode !== undefined ? { statusCode: result.statusCode } : {}),
        } satisfies CaptureFingerprintResult;
      },
      CONNECTIONS.CAPTURE_FINGERPRINT,
    ),
  );

  // Add a remote connection (token encrypted at rest by the store). The store
  // upserts by host:port, so re-adding an existing target refreshes its
  // token/fingerprint/label in place. If the upserted record has a LIVE pooled
  // client (windows are open on it) — or is the persisted active selection —
  // rebuild that client immediately so the refreshed token takes effect
  // without closing any windows; a re-pair of a dormant remote only invalidates
  // its pool entry. `switched` stays pinned to the persisted active id for
  // wire compatibility. The whole
  // add + live-client/active-id read + conditional rebuild is ONE enqueued
  // critical section (monorepo#2228): a stale pre-queue read could rebuild
  // against this record after another backend operation had already run.
  ipcMain.handle(
    CONNECTIONS.ADD,
    createValidatedHandler(
      ConnectionsAddSchema,
      async (event, params) => {
        assertNormalAppOperation();
        const allowed = captureCollaborationPolicy(event.sender?.id ?? null);
        return enqueueConnectionOperation(async (owner) => {
          const { refuseNode, ...connectionParams } = params;
          const inspected = await inspectPairCredential({
            ...connectionParams,
            hosts: [params.host],
            tcAddress: params.tcAddress ?? null,
          });
          const remote = inspected.snapshot;
          const role = invitedRole(remote);
          if (role) {
            if (!allowed()) throw new Error('Multiplayer is unavailable');
            const invited = await guestSessionsStore.add({
              ...connectionParams,
              principalId: remote.principal.id,
              login: remote.principal.login,
              identity: remote.principal.identity,
              hostRole: role,
            });
            await broadcastGuestSessionsChangedOwned(owner);
            return {
              connection: { ...invited, isLocal: false },
              switched: false,
            } satisfies AddConnectionResult;
          }
          if (!remote.principal.isAdministrator)
            throw new Error('Personal credential identity unavailable');
          // A node the current backend can't use is refused before anything is
          // written, so a refused link never changes a saved node either.
          if (inspected.daemonMode === 'node' && refuseNode)
            throw new Error(`${NODE_REFUSED_MARKER}:${refuseNode}`);
          // Unknown mode while nodes are refused: an older daemon could be a
          // node, so save nothing. A reported mode this app doesn't know is
          // never a node.
          if (!inspected.daemonMode && !inspected.modeReported && refuseNode)
            throw new Error(`${NODE_REFUSED_MARKER}:unknown`);
          const { connection, activeId } = await saveOwnerConnectionOwned(
            {
              ...connectionParams,
              ...(inspected.daemonMode ? { daemonMode: inspected.daemonMode } : {}),
            },
            owner,
          );
          return {
            connection,
            switched: connection.id === activeId,
          } satisfies AddConnectionResult;
        });
      },
      CONNECTIONS.ADD,
    ),
  );

  // Update remote metadata without carrying a token. Address changes are
  // validated with the saved main-only secret before any durable mutation.
  // `detectHosts` / `syncExcluded` flips ride the same call; the store's
  // mutation notification drives the keychain reconcile that pushes an
  // exclusion tombstone or re-publishes a re-included record.
  ipcMain.handle(
    CONNECTIONS.UPDATE,
    createValidatedHandler(
      ConnectionsUpdateSchema,
      async (_event, params) =>
        enqueueConnectionOperation(async (owner) => {
          if (params.id === LOCAL_CONNECTION_ID) {
            const connection = await connectionsStore.updateMetadata(params.id, params);
            await broadcastConnectionsChangedOwned(owner);
            return { status: 'updated', connection } satisfies UpdateConnectionResult;
          }
          const saved = await getRemoteConnection(params.id);
          const host = params.host ?? saved.host;
          const port = params.port ?? saved.port;
          const addressChanged = host !== saved.host || port !== saved.port;
          const detectHostsChanged =
            params.detectHosts !== undefined && params.detectHosts !== (saved.detectHosts ?? true);
          let fingerprint = saved.fingerprint;
          if (addressChanged) {
            const secret = await loadSavedConnectionSecret(params.id);
            if (secret.status === 'secret-unavailable') return secret;
            const validation = await validateConnectionAddress(
              saved,
              host,
              port,
              secret.token,
              params.confirmedFingerprint,
            );
            if (validation.status !== 'success') return validation;
            fingerprint = validation.fingerprint;
          }
          const connection = await connectionsStore.updateMetadata(params.id, {
            label: params.label,
            accent: params.accent,
            host,
            port,
            fingerprint,
            detectedDeviceKind: params.detectedDeviceKind,
            deviceIcon: params.deviceIcon,
            detectHosts: params.detectHosts,
            syncExcluded: params.syncExcluded,
          });
          // An open pooled client froze its dial candidates at build time, so a
          // detectHosts flip (which clears the detected extras) must rebuild it
          // too — otherwise reconnects keep racing the IPs the user just disabled.
          if (addressChanged || detectHostsChanged) {
            await rebuildConnectionClientIfOpen(params.id, owner);
          }
          await broadcastConnectionsChangedOwned(owner);
          return { status: 'updated', connection } satisfies UpdateConnectionResult;
        }),
      CONNECTIONS.UPDATE,
    ),
  );

  // Test saved routes unless the form specifies a different address, which
  // must be validated explicitly. Use a write-only override or the saved secret.
  // This intentionally has no store mutation and no window hook.
  ipcMain.handle(
    CONNECTIONS.TEST,
    createValidatedHandler(
      ConnectionsTestSchema,
      async (_event, { id, host, port, token }) =>
        enqueueConnectionOperation(async () => {
          const connection = await getRemoteConnection(id);
          const secret = token
            ? ({ status: 'success', token } as const)
            : await loadSavedConnectionSecret(id);
          if (secret.status === 'secret-unavailable') return secret;
          if (host === connection.host && port === connection.port) {
            const { config } = await buildConfigForConnection(id, secret.token);
            const expectedFingerprint = normalizeTransportFingerprint(config.fingerprint ?? '');
            try {
              poolAuxiliary('connection-probe');
              await testWssConnection(config);
              return {
                status: 'success',
                fingerprint: expectedFingerprint,
              } satisfies TestConnectionResult;
            } catch (error) {
              if (error instanceof PinMismatchError) {
                return error.actual
                  ? {
                      status: 'fingerprint-confirmation-required',
                      expectedFingerprint,
                      actualFingerprint: error.actual,
                    }
                  : { status: 'failed', reason: 'no-certificate' };
              }
              if (error instanceof AuthRejectedError) {
                return { status: 'authentication-rejected', statusCode: error.statusCode };
              }
              return {
                status: 'failed',
                reason:
                  error instanceof Error && 'code' in error && error.code === 'ETIMEDOUT'
                    ? 'timeout'
                    : 'connect-failed',
              } satisfies TestConnectionResult;
            }
          }
          return validateConnectionAddress(connection, host, port, secret.token);
        }),
      CONNECTIONS.TEST,
    ),
  );

  // Secret rotation is a separate write-only operation. The replacement is
  // persisted only after authentication and certificate validation succeed.
  ipcMain.handle(
    CONNECTIONS.ROTATE_SECRET,
    createValidatedHandler(
      ConnectionsRotateSecretSchema,
      async (_event, { id, token, confirmedFingerprint }) =>
        enqueueConnectionOperation(async (owner) => {
          const connection = await getRemoteConnection(id);
          const validation = await validateConnectionAddress(
            connection,
            connection.host,
            connection.port,
            token,
            confirmedFingerprint,
          );
          if (validation.status !== 'success') return validation;
          const remote = await inspectPersonalCredential({
            host: connection.host,
            hosts: connection.hosts ?? [connection.host],
            port: connection.port,
            fingerprint: validation.fingerprint,
            token,
            tcAddress: connection.tcAddress ?? null,
          });
          if (!remote.principal.isAdministrator) throw new Error('Owner credential required');
          const updated = await connectionsStore.replaceSecret(id, token, validation.fingerprint);
          await rebuildConnectionClientIfOpen(id, owner);
          await broadcastConnectionsChangedOwned(owner);
          return {
            status: 'updated',
            connection: updated,
          } satisfies RotateConnectionSecretResult;
        }),
      CONNECTIONS.ROTATE_SECRET,
    ),
  );

  // Administrative settings for a saved remote, addressed independently of
  // the caller's window and the local daemon. Standard IPC authorization applies.
  ipcMain.handle(
    CONNECTIONS.GET_TUNNEL,
    createValidatedHandler(
      ConnectionsGetTunnelSchema,
      async (_event, { id }) => connectionTunnelOperation(id),
      CONNECTIONS.GET_TUNNEL,
    ),
  );
  ipcMain.handle(
    CONNECTIONS.SET_TUNNEL,
    createValidatedHandler(
      ConnectionsSetTunnelSchema,
      async (_event, { id, enabled }) => connectionTunnelOperation(id, enabled),
      CONNECTIONS.SET_TUNNEL,
    ),
  );

  // Open or focus one backend without changing activeId or tearing down any
  // other backend's windows/client. A failed remote probe (unreachable, bad
  // token/cert) still opens the window — the renderer's connection-lost
  // overlay / latched failure events own recovery; only a missing stored
  // secret blocks the open (structured `secret-unavailable`, no window).
  ipcMain.handle(
    CONNECTIONS.OPEN,
    createValidatedHandler(
      ConnectionsOpenSchema,
      async (event, { id, agent, switchTo, bench }) => {
        const allowed = captureCollaborationPolicy(event.sender?.id ?? null);
        const invited = (await guestSessionsStore.findById(id)) !== null;
        const mayOpen = () => allowed() && !event.sender.isDestroyed();
        if (invited && !mayOpen()) throw new Error('Multiplayer is unavailable');
        try {
          const opened = await openBackendWindow(id, {
            ...(invited ? { mayOpen } : {}),
            ...(agent ? { agent } : {}),
            ...(switchTo ? { switchTo } : {}),
            ...(bench && !agent && !switchTo ? { bench, benchSource: event.sender } : {}),
          });
          return { status: 'opened', id: opened.id } satisfies OpenConnectionResult;
        } catch (error) {
          if (error instanceof ConnectionSecretUnavailableError) {
            return { status: 'secret-unavailable' } satisfies OpenConnectionResult;
          }
          if (error instanceof NodeWindowRefusedError) {
            return { status: 'node', id } satisfies OpenConnectionResult;
          }
          throw error;
        }
      },
      CONNECTIONS.OPEN,
    ),
  );

  // Reads of one machine can overlap. The last one drops a client that none of
  // them found open, so a finished read never disconnects a running one.
  const machineReads = new Map<string, { active: number; held: boolean }>();
  const withMachineClient = async <T>(
    id: string,
    run: (client: JsonRpcClient) => Promise<T>,
  ): Promise<T> => {
    const reads = machineReads.get(id) ?? {
      active: 0,
      held: getBackendClientForConnection(id) !== undefined,
    };
    reads.active++;
    machineReads.set(id, reads);
    let client: JsonRpcClient | undefined;
    try {
      client = await assistantRelayDeps.clientFor(id);
      return await run(client);
    } finally {
      reads.active--;
      if (reads.active === 0) {
        machineReads.delete(id);
        if (
          client &&
          !reads.held &&
          id !== LOCAL_CONNECTION_ID &&
          !isMachineInUse(id) &&
          getBackendClientForConnection(id) === client
        )
          disconnectBackendClient(id);
      }
    }
  };

  const loadBenchWorkspaces = async (
    sender: Electron.WebContents,
    id: string,
    summaryOnly = false,
    includePreviews = false,
  ): Promise<BenchWorkspace[]> => {
    const saved = await connectionsStore.list();
    if (!saved.some((c) => c.id === id && c.daemonMode !== 'node' && !c.displayOnly)) return [];
    return withMachineClient(id, async (client) => {
      const result = await collectListPages(
        (params) =>
          client.request<Record<string, unknown>>('workspace.list', params, {
            timeoutMs: 10000,
          }),
        undefined,
        'workspaces',
      );
      const rows = result?.workspaces;
      if (!Array.isArray(rows)) return [];
      const active = rows.filter((row) => row?.status === 'Active');
      if (!extractWorkspaceRefs({ workspaces: active })) return [];
      return await rankBenchWorkspaces(sender, id, client, active, summaryOnly, includePreviews);
    });
  };
  benchWorkspacesFetcher = loadBenchWorkspaces;
  const mutateBenchWorkspace = async (
    event: Electron.IpcMainInvokeEvent,
    id: string,
    workspaceId: string,
    change:
      | { type: 'read' }
      | { type: 'rename'; title: string }
      | { type: 'label'; label: string | null },
  ) => {
    const source = getBackendIdForWebContents(event.sender);
    const saved = await connectionsStore.list();
    if (
      !source ||
      source === id ||
      !saved.some((c) => c.id === source) ||
      !saved.some((c) => c.id === id && c.daemonMode !== 'node' && !c.displayOnly)
    )
      throw new Error('Unknown Bench machine');
    return withMachineClient(id, async (client) => {
      if (change.type === 'read') {
        const { workspace } = await client.request<{
          workspace: { id: string; attention?: string };
        }>('workspace.markSeen', { workspaceId }, { timeoutMs: 10000 });
        if (workspace.id !== workspaceId || workspace.attention === 'unread') return false;
        const { updateBenchRemoteRow } = await import('../../../main/machine-rail');
        updateBenchRemoteRow(id, workspaceId, (row) => ({
          ...row,
          waiting: false,
          status: { ...row.status, attention: 'none' },
        }));
        return true;
      }
      if (change.type === 'rename') {
        const { workspace } = await client.request<{ workspace: { id: string; title: string } }>(
          'workspace.update',
          { workspaceId, title: change.title },
          { timeoutMs: 10000 },
        );
        if (workspace.id !== workspaceId || workspace.title !== change.title) return false;
        const { updateBenchRemoteRow } = await import('../../../main/machine-rail');
        updateBenchRemoteRow(id, workspaceId, (row) => ({ ...row, title: workspace.title }));
        return true;
      }
      const { label } = change;
      const caps = await client.request<{ workspaceLabels?: number }>(
        'system.capabilities',
        {},
        { timeoutMs: 10000 },
      );
      if (caps.workspaceLabels !== 1) throw new Error('Workspace labels unavailable');
      const { workspace } = await client.request<{
        workspace: { id: string; label?: string | null };
      }>('workspace.update', { workspaceId, label }, { timeoutMs: 10000 });
      if (workspace.id !== workspaceId || (workspace.label ?? null) !== label)
        throw new Error('Workspace label was not saved');
      const { updateBenchRemoteRow } = await import('../../../main/machine-rail');
      updateBenchRemoteRow(id, workspaceId, (row) => ({
        ...row,
        label,
        pinned: label === 'pinned',
      }));
      return true;
    });
  };
  ipcMain.handle(
    CONNECTIONS.BENCH_MARK_READ,
    createValidatedHandler(
      BenchMarkReadSchema,
      (event, { id, workspaceId }) =>
        mutateBenchWorkspace(event, id, workspaceId, { type: 'read' }),
      CONNECTIONS.BENCH_MARK_READ,
    ),
  );
  ipcMain.handle(
    CONNECTIONS.BENCH_RENAME,
    createValidatedHandler(
      BenchRenameSchema,
      (event, { id, workspaceId, title }) =>
        mutateBenchWorkspace(event, id, workspaceId, { type: 'rename', title }),
      CONNECTIONS.BENCH_RENAME,
    ),
  );
  ipcMain.handle(
    CONNECTIONS.BENCH_SET_LABEL,
    createValidatedHandler(
      BenchSetLabelSchema,
      (event, { id, workspaceId, label }) =>
        mutateBenchWorkspace(event, id, workspaceId, { type: 'label', label }),
      CONNECTIONS.BENCH_SET_LABEL,
    ),
  );

  ipcMain.handle(
    CONNECTIONS.BENCH_WORKSPACES,
    createValidatedHandler(
      BenchWorkspacesSchema,
      async (event, { id, summaryOnly }) => {
        const source = getBackendIdForWebContents(event.sender);
        const saved = await connectionsStore.list();
        if (!source || source === id || !saved.some((c) => c.id === source)) return [];
        return loadBenchWorkspaces(event.sender, id, summaryOnly, true);
      },
      CONNECTIONS.BENCH_WORKSPACES,
    ),
  );

  // Usage of one saved machine, the caller's own included. A machine that
  // cannot answer reads as null, never as zero usage.
  ipcMain.handle(
    CONNECTIONS.MACHINE_USAGE,
    createValidatedHandler(
      MachineUsageSchema,
      async (event, { id, ...params }): Promise<MachineUsageReading | null> => {
        const source = getBackendIdForWebContents(event.sender);
        const saved = await connectionsStore.list();
        const machine = saved.find((c) => c.id === id && c.daemonMode !== 'node' && !c.displayOnly);
        if (!source || !machine || !saved.some((c) => c.id === source)) return null;
        try {
          const usage = await withMachineClient(id, (client) =>
            client.request<UsageStatsResult>('stats.getUsage', params, { timeoutMs: 10000 }),
          );
          // Same rule as the usage overlay: without these the daemon is too old.
          if (!Array.isArray(usage?.byModel) || !Array.isArray(usage.byProvider)) return null;
          if (id === LOCAL_CONNECTION_ID && !localBackendFacts) await refreshLocalBackendFacts();
          const fingerprint =
            id === LOCAL_CONNECTION_ID
              ? (localBackendFacts?.fingerprint ?? null)
              : normalizeFingerprint(machine.fingerprint);
          return { fingerprint, usage };
        } catch (error) {
          logger.debug('Machine usage read failed', { id, error });
          return null;
        }
      },
      CONNECTIONS.MACHINE_USAGE,
    ),
  );

  // Assistant cards for a workspace on another machine: read it over this
  // app's saved connection, and open it in the asking window's machine rail
  // (adding the machine when needed), else in that machine's own window.
  ipcMain.handle(
    CONNECTIONS.WORKSPACE_CARDS,
    createValidatedHandler(
      ConnectionsWorkspaceCardsSchema,
      async (_event, params) =>
        readBackendWorkspaceCards(params, {
          ...assistantRelayDeps,
          hasClient: (id) => getBackendClientForConnection(id) !== undefined,
          // A window may have opened for the machine while the read waited.
          release: (id) => {
            if (!isMachineInUse(id)) disconnectBackendClient(id);
          },
        }),
      CONNECTIONS.WORKSPACE_CARDS,
    ),
  );
  ipcMain.handle(
    CONNECTIONS.OPEN_WORKSPACE,
    createValidatedHandler(
      ConnectionsOpenWorkspaceSchema,
      async (event, params) =>
        openBackendWorkspace(params, {
          relay: assistantRelayDeps,
          open: async (id, workspaceId) => {
            try {
              const opened = await openBackendWindow(id, {
                parentWindow: getWindowForWebContents(event.sender),
                workspaceId,
              });
              return { status: 'opened', id: opened.id } satisfies OpenConnectionResult;
            } catch (error) {
              if (error instanceof ConnectionSecretUnavailableError) {
                return { status: 'secret-unavailable' } satisfies OpenConnectionResult;
              }
              if (error instanceof NodeWindowRefusedError) {
                return { status: 'node', id } satisfies OpenConnectionResult;
              }
              throw error;
            }
          },
        }),
      CONNECTIONS.OPEN_WORKSPACE,
    ),
  );

  // Forget a remote connection. Close and disconnect only that backend.
  // Forgetting this machine's own published entry additionally latches the "do not
  // auto-publish" marker. The whole removal is ONE enqueued critical section
  // (see {@link forgetConnectionLocked}).
  ipcMain.handle(
    CONNECTIONS.FORGET,
    createValidatedHandler(
      ConnectionsForgetSchema,
      async (_event, { id }) =>
        enqueueConnectionOperation(async (owner) => {
          await forgetConnectionLocked(id, true, owner);
          return { id } satisfies ForgetConnectionResult;
        }),
      CONNECTIONS.FORGET,
    ),
  );

  // Ask one connected remote backend's daemon to self-update: route
  // `system.requestUpdate` to that backend's pooled client with the main-owned
  // bundle pin. Capability detection prevents older daemons from ignoring the
  // target. Adopted local daemons retain their existing channel-update path.
  // The result is structured (never a thrown daemon error) so the renderer can
  // toast a specific message per failure mode: local/method-unknown daemons →
  // 'unsupported', no live client → 'not-connected', a structured daemon error
  // (unsupervised, non-unix) → 'failed' with the daemon's message.
  ipcMain.handle(
    CONNECTIONS.UPDATE_BACKEND,
    createValidatedHandler(
      ConnectionsUpdateBackendSchema,
      async (_event, { id }) => requestBackendUpdate(id),
      CONNECTIONS.UPDATE_BACKEND,
    ),
  );

  // Keychain sync settings surface (T4): read the opt-out pref (absent =
  // enabled on macOS) + last-known availability, and flip the pref. Enabling
  // requests an immediate reconcile so the settings UI gets a live
  // availability verdict; disabling stops sync but never touches existing
  // keychain items.
  ipcMain.handle(
    CONNECTIONS.SYNC_GET_STATE,
    createValidatedHandler(
      ConnectionsSyncGetStateSchema,
      async () => getKeychainSyncState(),
      CONNECTIONS.SYNC_GET_STATE,
    ),
  );

  ipcMain.handle(
    CONNECTIONS.SYNC_SET_ENABLED,
    createValidatedHandler(
      ConnectionsSyncSetEnabledSchema,
      async (_event, { enabled }) => {
        assertNormalAppOperation();
        await setLocalPref(KEYCHAIN_SYNC_ENABLED_KEY, enabled);
        if (enabled) {
          // Drop the pre-disable verdict so the returned state (and any
          // sync-get-state until the fresh reconcile lands) shows "checking"
          // instead of a stale status (PR #1715 review).
          keychainSyncLifecycle?.resetStatus();
          keychainSyncLifecycle?.requestReconcile();
        }
        return getKeychainSyncState();
      },
      CONNECTIONS.SYNC_SET_ENABLED,
    ),
  );

  // Self-publish: upsert THIS machine's own backend into the connections
  // store so the store→keychain reconcile pushes it to the user's other
  // devices. Main gathers everything from `server.pairingInfo` over the
  // LOCAL client — the bearer token never crosses to the renderer.
  ipcMain.handle(
    CONNECTIONS.PUBLISH_SELF,
    createValidatedHandler(
      ConnectionsPublishSelfSchema,
      async () => publishSelfBackend(),
      CONNECTIONS.PUBLISH_SELF,
    ),
  );

  // Whether a self entry exists + whether auto-publish offers are suppressed
  // (gates the publish/removal modals and the explicit re-publish button).
  ipcMain.handle(
    CONNECTIONS.SELF_PUBLISHED_STATE,
    createValidatedHandler(
      ConnectionsSelfPublishedStateSchema,
      async () => getSelfPublishedState(),
      CONNECTIONS.SELF_PUBLISHED_STATE,
    ),
  );

  // Refresh the published self entry after a local change to its published
  // fields (token rotation, WSS port change). Strict no-op while unpublished
  // or while the "do not auto-publish" marker is set.
  ipcMain.handle(
    CONNECTIONS.REFRESH_SELF,
    createValidatedHandler(
      ConnectionsRefreshSelfSchema,
      async () => refreshSelfBackend(),
      CONNECTIONS.REFRESH_SELF,
    ),
  );

  // Unpublish THIS machine's published self entry: remove the stored record
  // through the standard forget/teardown path (tombstone included, so
  // keychain sync propagates the deletion). Explicit removal passes
  // `{ suppress: true }` to latch the "do not auto-publish" marker; implicit
  // toggle-off omits it so re-enabling remote access still auto-publishes.
  ipcMain.handle(
    CONNECTIONS.UNPUBLISH_SELF,
    createValidatedHandler(
      ConnectionsUnpublishSelfSchema,
      async (_event, params) => unpublishSelfBackend(params?.suppress === true),
      CONNECTIONS.UNPUBLISH_SELF,
    ),
  );
}

/** Assemble the `connections:sync-get-state` / `sync-set-enabled` result. */
async function getKeychainSyncState(): Promise<KeychainSyncStateResult> {
  return {
    supported: process.platform === 'darwin',
    enabled: await isKeychainSyncEnabled(),
    status: keychainSyncLifecycle?.getStatus() ?? null,
  };
}

/**
 * `connections:publish-self`: query the local daemon's `server.pairingInfo`,
 * build the record per the spec Mechanics (label = hostname with `host:port`
 * fallback, host = first local IP, hosts = all local IPs, port = bound wsApi
 * port, fingerprint = cert fingerprint, token, detectHosts on), and upsert it
 * via the store (fingerprint-keyed dedupe; the mutation triggers the keychain
 * reconcile push). Persists the machine's own cert fingerprint for self
 * detection and clears the "do not auto-publish" marker — publishing is
 * explicit user intent. Rejects when the local backend is unreachable
 * (remote-pinned app), the wsApi listener is off (`port: null`), or there is
 * neither a routable local IP nor a tunnel tc address to publish (tunnel-only
 * posture publishes with the tc address as host). Runs as ONE enqueued
 * critical section,
 * serialized with `connections:unpublish-self` and every forget: a
 * rapid WSS off→on could otherwise land this upsert while the unpublish is
 * still queued, which would then delete the fresh record (PR #1781 review).
 */
async function publishSelfBackend(): Promise<PublishSelfResult> {
  assertNormalAppOperation();
  return enqueueConnectionOperation((owner) => performPublishSelfBackend(owner));
}

/** The actual publish; only entered from the serialized critical section. */
function performPublishSelfBackend(parent?: PoolOwner): Promise<PublishSelfResult> {
  return poolWork('performPublishSelfBackend', parent, (owner) =>
    performPublishSelfBackendOriginal(owner),
  );
}
async function performPublishSelfBackendOriginal(owner?: PoolOwner): Promise<PublishSelfResult> {
  const localClient = getLocalBackendClientOwned(owner);
  const info = extractSelfPairingInfo(await localClient.request('server.pairingInfo'));
  if (!info) {
    throw new Error('publish-self failed: malformed server.pairingInfo result');
  }
  if (info.port === null) {
    throw new Error('publish-self failed: the WebSocket API is not enabled');
  }
  if (!info.localIps[0] && !info.tcAddress) {
    throw new Error('publish-self failed: no routable local IP or tunnel address to publish');
  }
  // Publishing is explicit user intent to sync this machine, so force-clear
  // any per-backend exclusion on the record (mirrors clearing the marker).
  const record = await upsertSelfRecord(
    { ...info, port: info.port },
    { syncExcluded: false, request: (method) => localClient.request(method) },
  );
  await setStoredSelfFingerprint(info.certFingerprint);
  await setAutoPublishSuppressed(false);
  await broadcastConnectionsChangedOwned(owner);
  const connection = (await connectionsStore.list()).find((c) => c.id === record.id) ?? record;
  return { connection } satisfies PublishSelfResult;
}

/**
 * Shared upsert of this machine's self record from validated pairing info
 * (label = hostname with `host:port` fallback, host = first local IP, hosts =
 * all local IPs, port = bound wsApi port, fingerprint = cert fingerprint,
 * token, detectHosts on). In tunnel-only posture — the daemon binds loopback
 * only, so no routable local IP exists — the tc address stands in as the
 * host, matching the manual tunnel-entry convention (ConnectBackendModal
 * stores the tc address as the record's host). The store dedupes by
 * fingerprint — a host/port change collapses into the existing record with a
 * fresh `updatedAt` — and the mutation triggers the keychain reconcile push.
 * `opts.syncExcluded` follows the store's tri-state: publish passes `false`
 * (explicit intent to sync), refresh omits it so the store preserves an
 * existing per-backend exclusion — a freshness re-upsert must never flip the
 * user's opt-out. Callers must have validated `port` as non-null and at
 * least one of `localIps[0]` / `tcAddress` as present.
 */
async function upsertSelfRecord(
  info: SelfPairingInfo & { port: number },
  opts: { syncExcluded?: boolean; request: (method: string) => Promise<unknown> },
): Promise<ConnectionRecord> {
  const host = info.localIps[0] ?? info.tcAddress;
  if (!host) {
    throw new Error('upsertSelfRecord requires a routable local IP or a tc address');
  }
  const label = info.prettyHostname ?? info.hostname ?? `${host}:${info.port}`;
  const record = await connectionsStore.add({
    label,
    host,
    port: info.port,
    fingerprint: info.certFingerprint,
    token: info.token,
    detectedDeviceKind: info.deviceKind,
    detectHosts: true,
    ...(opts.syncExcluded !== undefined ? { syncExcluded: opts.syncExcluded } : {}),
  });
  // Persist the full candidate-host list + the machine hostname on the
  // record, matching what post-connect refreshes capture for remotes.
  // ALWAYS set it — even for a single IP — so extras from an interface that
  // has since disappeared are dropped instead of syncing stale addresses
  // (add() only removes the new primary from preserved extras).
  await connectionsStore.setHosts(record.id, info.localIps);
  const hostname = info.prettyHostname ?? info.hostname;
  if (hostname) {
    await connectionsStore.setHostname(record.id, hostname);
  }
  // pairingInfo also omits the tc address while the sidecar restarts, and a
  // clear syncs to every device. The address is stable, so clear it only
  // when this machine's tunnel setting is off; an unreadable setting keeps it.
  if (info.tcAddress !== null || (await isLocalTunnelOff(opts.request))) {
    await connectionsStore.setTcAddress(record.id, info.tcAddress);
  }
  await connectionsStore.setDetectedDeviceKind(LOCAL_CONNECTION_ID, info.deviceKind);
  return record;
}

async function isLocalTunnelOff(request: (method: string) => Promise<unknown>): Promise<boolean> {
  try {
    const tunnel = await getConnectionTunnel(request);
    return !tunnel.supported || !tunnel.enabled;
  } catch {
    return false;
  }
}

/**
 * `connections:refresh-self`: re-upsert the published self entry from the
 * live `server.pairingInfo` so a token rotation or WSS port/host change gets
 * a fresh `updatedAt` and propagates to the user's other devices via the
 * keychain reconcile (a host:port change is collapsed by the store's
 * fingerprint dedupe, and the reconcile tombstones the stale keychain account
 * — the record is rewritten under the new account).
 *
 * Strictly a freshness path, entirely fail-soft: while the "do not
 * auto-publish" marker is set, while no published self entry exists, when the
 * app is pinned to a remote, or when the pairing info is unavailable/
 * incomplete (WSS off, neither a routable IP nor a tc address) it is a no-op
 * (`refreshed: false`).
 * Unlike publish it NEVER sets or clears the suppression marker, and its
 * upsert omits `syncExcluded` so the store preserves a per-backend exclusion
 * — refreshing is not user intent to (re-)publish or to sync.
 */
function refreshSelfBackend(parent?: PoolOwner): Promise<RefreshSelfResult> {
  return poolWork('refreshSelfBackend', parent, (owner) => refreshSelfBackendOriginal(owner));
}
async function refreshSelfBackendOriginal(owner?: PoolOwner): Promise<RefreshSelfResult> {
  if (await isAutoPublishSuppressed()) {
    return { refreshed: false } satisfies RefreshSelfResult;
  }
  const localClient = getLocalBackendClientOwned(owner);
  let info: ReturnType<typeof extractSelfPairingInfo>;
  try {
    info = extractSelfPairingInfo(await localClient.request('server.pairingInfo'));
  } catch (error) {
    recordPoolError(owner, error);
    logger.debug('Could not refresh the self entry from server.pairingInfo (fail-soft)', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { refreshed: false } satisfies RefreshSelfResult;
  }
  if (!info || info.port === null || (!info.localIps[0] && !info.tcAddress)) {
    return { refreshed: false } satisfies RefreshSelfResult;
  }
  // Only refresh an entry that is actually published: a stored record whose
  // fingerprint matches the persisted self fingerprint or the live one.
  const [records, storedFingerprint] = await Promise.all([
    connectionsStore.list(),
    getStoredSelfFingerprint(),
  ]);
  const liveFingerprint = normalizeFingerprint(info.certFingerprint);
  const selfKeys = buildSelfFingerprintKeys(storedFingerprint, liveFingerprint);
  const published = records.some((c) => isSelfConnectionRecord(c, selfKeys));
  if (!published) {
    return { refreshed: false } satisfies RefreshSelfResult;
  }
  await upsertSelfRecord(
    { ...info, port: info.port },
    { request: (method) => localClient.request(method) },
  );
  await setStoredSelfFingerprint(info.certFingerprint);
  await broadcastConnectionsChangedOwned(owner);
  return { refreshed: true } satisfies RefreshSelfResult;
}

/**
 * Resolve this machine's published self record among `records`: a stored
 * record whose fingerprint matches the persisted self fingerprint OR the
 * live local daemon's cert fingerprint (via the shared cached
 * {@link getLiveSelfFingerprint} probe). Shared by
 * `connections:self-published-state` and `connections:unpublish-self` so the
 * UI's "published" decision and the unpublish target can never diverge
 * (PR #1781 review). The live probe is fail-soft — when the local daemon is
 * unreachable (or the app is pinned to a remote), detection falls back to
 * the persisted fingerprint alone.
 */
function findSelfRecord(
  records: ConnectionRecord[],
  parent?: PoolOwner,
): Promise<ConnectionRecord | undefined> {
  return poolWork('findSelfRecord', parent, (owner) => findSelfRecordOriginal(records, owner));
}
async function findSelfRecordOriginal(
  records: ConnectionRecord[],
  owner?: PoolOwner,
): Promise<ConnectionRecord | undefined> {
  const [storedFingerprint, liveFingerprint] = await Promise.all([
    getStoredSelfFingerprint(),
    getLiveSelfFingerprintOwned(undefined, owner),
  ]);
  const selfKeys = buildSelfFingerprintKeys(storedFingerprint, liveFingerprint);
  return records.find((c) => isSelfConnectionRecord(c, selfKeys));
}

/**
 * `connections:unpublish-self`: remove this machine's published self entry —
 * resolved via {@link findSelfRecord}, the same lookup (persisted OR live
 * fingerprint) that decides `published` in `connections:self-published-state`
 * — through the standard forget/teardown path. Latches the "do not
 * auto-publish" marker only when `suppress` is true (explicit removal) and the
 * forget succeeds. No-op (`removed: false`) when no self entry exists.
 * The lookup + removal run as ONE enqueued critical section so a concurrent
 * forget cannot interleave (monorepo#2228).
 */
async function unpublishSelfBackend(suppress = false): Promise<UnpublishSelfResult> {
  return enqueueConnectionOperation(async (owner) => {
    const selfRecord = await findSelfRecord(await connectionsStore.list(), owner);
    if (!selfRecord) {
      return { removed: false } satisfies UnpublishSelfResult;
    }
    await forgetConnectionLocked(selfRecord.id, suppress ? 'force' : false, owner);
    return { removed: true } satisfies UnpublishSelfResult;
  });
}

/**
 * `connections:self-published-state`: whether a self entry exists (per
 * {@link findSelfRecord}) and whether the persistent "do not auto-publish"
 * marker is set.
 */
function getSelfPublishedState(parent?: PoolOwner): Promise<SelfPublishedStateResult> {
  return poolWork('getSelfPublishedState', parent, (owner) => getSelfPublishedStateOriginal(owner));
}
async function getSelfPublishedStateOriginal(owner?: PoolOwner): Promise<SelfPublishedStateResult> {
  const [records, suppressed] = await Promise.all([
    connectionsStore.list(),
    isAutoPublishSuppressed(),
  ]);
  const selfRecord = await findSelfRecord(records, owner);
  return {
    published: selfRecord !== undefined,
    suppressed,
    selfConnectionId: selfRecord?.id ?? null,
  } satisfies SelfPublishedStateResult;
}

/** Dispose every pooled backend client (app shutdown). */
export function disposeAllBackendClients(): void {
  liveConnectionRecords.clear();
  repositoryRoutes?.dispose();
  resourceRoutes?.dispose();
  prMonitorRoutes?.dispose();
  checkoutRoutes?.dispose();
  selectionRoutes?.dispose();
  nativeReviewRoutes?.dispose();
  for (const [id, instance] of backendClients) {
    flushPendingNotifications(id);
    backendClients.delete(id);
    captureRegistrations.get(id)?.();
    captureRegistrations.delete(id);
    if (id === LOCAL_CONNECTION_ID) {
      localIdentityGeneration++;
      localCollaborationIdentitySupported = false;
    }
    connectedProtocolVersions.delete(id);
    clearBackendFailureState(id);
    disposeTransferConnectionsForBackend(id);
    repositoryFeeds.get(instance)?.dispose();
    resourceFeeds.get(instance)?.dispose();
    checkoutFeeds.get(instance)?.dispose();
    selectionFeeds.get(instance)?.dispose();
    nativeReviewFeeds.get(instance)?.dispose();
    instance.dispose();
  }
}
