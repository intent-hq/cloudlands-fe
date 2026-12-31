/**
 * Daemon Health Types
 *
 * Types for the daemon-health Redux slice.
 * Safe to import from any process.
 */

import type { DaemonStartupState } from '$shared/daemon-startup';
import type { ProtocolVersion } from '$shared/protocol-version';

/**
 * Tri-state health value derived from connection + heartbeat status.
 */
export type DaemonHealth = 'healthy' | 'degraded' | 'down';

/**
 * Safe category for a failed system.status poll. `timeout` is only reported
 * when the transport tags the failure as one (`code: 'TIMEOUT'`); everything
 * else is the generic `status-check-failed` — the category is never guessed
 * from an error message.
 */
export type DaemonStatusCheckFailureKind = 'timeout' | 'status-check-failed';

/**
 * Serializable context for the most recent failed system.status poll while
 * connected (#4439). Carries only the category and timing — never the raw
 * error, its message, or transport details.
 */
export interface DaemonStatusCheckFailure {
  kind: DaemonStatusCheckFailureKind;
  /** ISO 8601 time the failed check settled. */
  failedAt: string;
  /** Failed checks in a row since the last successful check or connect. */
  consecutiveFailures: number;
}

/** Host 1-, 5-, and 15-minute load averages (`system.status.loadAverage`). */
export interface DaemonLoadAverage {
  one: number;
  five: number;
  fifteen: number;
}

/**
 * system.status wire payload shape (intentd control.rs §5.7, §12.3).
 * New fields (maxAgents, version, uptimeSeconds) are optional for graceful
 * degradation when the daemon lacks them.
 *
 * A Collaborator caller receives the guest-safe projection (intentd #1934,
 * `control::collaborator_status_json`): only `running`, `listenMode`, `port`,
 * `version`, `buildCommit`, `protocolVersion`, `fingerprint`, `localIps`,
 * `tcAddress`, `hostname`, `prettyHostname` and `host.{os, arch, locality,
 * deviceKind, hardwareModel}`. `transports`, daemon-global counts (`clients`,
 * `agents`, `maxAgents`), process/disk telemetry and `host.hasDisplay` are
 * administrator-only and therefore optional here — consumers derive row
 * visibility from field presence, never from a guest flag. The exact
 * projected key set is pinned as a typed literal in
 * `daemon-health.test-fixtures.ts` (covered by `pnpm run check`).
 */
export interface SystemStatusWirePayload {
  running: boolean;
  listenMode: string;
  /** Administrator-only: omitted from the collaborator projection. */
  transports?: string[];
  port?: number | null;
  /** Administrator-only: omitted from the collaborator projection. */
  clients?: number;
  /** Administrator-only: omitted from the collaborator projection. */
  agents?: number;
  /** New in PR #244, may be missing on older daemons. Administrator-only. */
  maxAgents?: number;
  /** New in PR #244, may be missing on older daemons. */
  version?: string;
  /** Source commit embedded in the daemon build. May be missing on older or metadata-free builds. */
  buildCommit?: string;
  /** New in PR #244, may be missing on older daemons. */
  uptimeSeconds?: number;
  /** Daemon process CPU usage in percent (sysinfo convention, may exceed 100%). May be missing on older daemons. */
  cpuPercent?: number;
  /** Whole-host CPU usage across all cores in [0, 100]; omitted until sampled, on older daemons, and on collaborator projections. */
  hostCpuPercent?: number;
  /** Host 1-, 5-, and 15-minute load averages; omitted on Windows, older daemons, and collaborator projections. */
  loadAverage?: DaemonLoadAverage;
  /** Daemon process resident memory (RSS) in bytes. May be missing on older daemons. */
  memoryBytes?: number;
  /** Available bytes on the volume holding the workspaces root. May be missing on older daemons. */
  workspacesDiskAvailableBytes?: number;
  /** Total bytes on the volume holding the workspaces root. May be missing on older daemons. */
  workspacesDiskTotalBytes?: number;
  /** Process count in the daemon's descendant tree; null until the first sample. May be missing on older daemons. */
  childProcesses?: number | null;
  /** Aggregate RSS of the daemon's descendant tree in bytes; null until the first sample. May be missing on older daemons. */
  childMemoryBytes?: number | null;
  /** High-water mark of the sampled descendant-tree memory since daemon start; null until the first sample. May be missing on older daemons. */
  childMemoryPeakBytes?: number | null;
  /** Memory attributable to spawned agent adapters (sum of the per-agent buckets) in bytes; null until the first sample. May be missing on older daemons. */
  agentMemoryBytes?: number | null;
  /** Spawned agents with a live root pid; null until the first sample. May be missing on older daemons. */
  agentProcessCount?: number | null;
  /**
   * Live daemon-to-daemon links (§5.7 remote machines): `backends` this
   * machine runs agents for, `machines` this daemon is linked to as backend.
   * Omitted by older daemons.
   */
  remoteLinks?: DaemonRemoteLinks;
  fingerprint?: string | null;
  /** Local OS hostname (additive routing field, §5.7). May be missing on older daemons. */
  hostname?: string;
  /** Collaborator-only display override; null restores the ordinary hostname. */
  collaborationName?: string | null;
  protocolVersion: string;
  host: {
    os: string;
    arch: string;
    /** Administrator-only: omitted from the collaborator projection. */
    hasDisplay?: boolean;
    locality: 'local' | 'remote';
  };
}

/** One OS process in an agent's sampled process tree (`agent.memoryUsage`). */
interface AgentMemoryProcessWirePayload {
  pid: number;
  parentPid: number;
  name: string;
  /** Full command line as sampled. */
  cmdline: string;
  /** Resident memory (RSS) in bytes. */
  memoryBytes: number;
}

/** Owning backend of an agent this machine runs for another daemon (`agent.memoryUsage`). */
export interface AgentMemoryRemoteOwner {
  backendId: string;
  /** Display name; the UI falls back to a short `backendId` when it is blank. */
  backendName: string;
}

/**
 * One spawned agent adapter and its process tree (`agent.memoryUsage`).
 * Rows tagged `remoteOwner` are agents run for another backend: they carry
 * the launch's values and may omit `agentName`, `workspaceId`,
 * `workspaceTitle` and `provider`.
 */
export interface AgentMemoryUsageAgentWirePayload {
  agentId: string;
  agentName?: string;
  workspaceId?: string;
  /**
   * `remoteOwner` rows only: the owning backend's workspace title from the
   * launch, omitted when the launch sent none. Local rows omit it; the client
   * resolves its own workspace titles.
   */
  workspaceTitle?: string;
  provider?: string;
  model?: string;
  /** Present only on agents run for another backend; absent on local rows and older daemons. */
  remoteOwner?: AgentMemoryRemoteOwner;
  rootPid: number;
  processCount: number;
  /** Resident memory summed across the agent's process tree, in bytes. */
  memoryBytes: number;
  processes: AgentMemoryProcessWirePayload[];
}

/**
 * agent.memoryUsage wire payload (daemon-wide, no params). `agents` is
 * sorted by `memoryBytes` descending by the daemon; `sampledAt` and
 * `totalBytes` are null (and `agents` empty) before the first sample or when
 * no process-tree probe is installed.
 */
export interface AgentMemoryUsageWirePayload {
  /** ISO 8601 time of the sample, or null before the first sample. */
  sampledAt: string | null;
  /** Sum of every agent's `memoryBytes`, or null before the first sample. */
  totalBytes: number | null;
  agents: AgentMemoryUsageAgentWirePayload[];
}

/** `system.status.remoteLinks` live counts. */
interface DaemonRemoteLinks {
  /** Backends with an open inbound link to this machine. */
  backends: number;
  /** Exposed machines this daemon holds a live outbound link to. */
  machines: number;
}

/** One managed Unsloth server in `unsloth.status.servers` (one per model). */
export interface UnslothServerWirePayload {
  repoId?: string;
  port?: number;
  pid?: number;
  uptimeSecs?: number;
  phase?: string;
  cpuPercent?: number;
  memoryBytes?: number;
  /** Tracked agents spawned on this server's model. */
  attachedAgentCount?: number;
}

/**
 * unsloth.status wire payload (intentd traits.rs / PROTOCOL §5.37):
 * `{ running, repoId?, port?, pid?, uptimeSecs?, phase?, cpuPercent?,
 * memoryBytes?, attachedAgentCount? }`. `running: false` means no managed
 * server is up and every per-server field is omitted. `attachedAgentCount`
 * is reported regardless of `running` when the daemon's agent manager is
 * attached (a stopped-but-attached state is possible mid-restart), but a
 * daemon without an attached agent manager reports exactly `{ running:
 * false }` — so the field is optional.
 */
export interface UnslothStatusWirePayload {
  running: boolean;
  /** Full HF repo id currently served (or being started). */
  repoId?: string;
  /** Port the managed server listens on. */
  port?: number;
  /** OS pid of the managed server child, when known. */
  pid?: number;
  /** Seconds since the child was spawned. */
  uptimeSecs?: number;
  /** Coarse startup phase: "starting" | "minting" | "loading" | "ready". */
  phase?: string;
  /** CPU percent summed across the server's process tree (sysinfo convention: 100 = one full core). */
  cpuPercent?: number;
  /** Resident memory (bytes) summed across the server's process tree. */
  memoryBytes?: number;
  /** Currently-tracked agents spawned with the unsloth provider. Omitted when the agent manager is not attached. */
  attachedAgentCount?: number;
  /**
   * Every running server, most recently used first; the top-level fields
   * describe the first one. Older daemons omit it and run one server.
   */
  servers?: UnslothServerWirePayload[];
  /** `unsloth.stop` honours `repoId`; older daemons omit it and stop every server. */
  stopByModel?: boolean;
}

/**
 * FE connection mode to the intentd daemon.
 * Additive transport info from backend:get-status and backend:status.
 *   - `sidecar-uds`  → local UDS to the daemon Electron spawned.
 *   - `external-uds` → local UDS to a daemon Electron did not spawn (adopted
 *     an already-running daemon, or an env socket override).
 *   - `external-ws`  → remote WebSocket (or TCP stub).
 */
export interface BackendTransportInfo {
  mode: 'sidecar-uds' | 'external-uds' | 'external-ws';
  target?: string;
  /** Version reported by an adopted external daemon (version handshake). */
  daemonVersion?: string;
  /** Source commit reported by an adopted external daemon, when available. */
  daemonBuildCommit?: string;
  /** True when the adopted daemon's version differs from the bundled intentd.version pin (warn-only). */
  versionMismatch?: boolean;
  /**
   * Whether the adopted external daemon reports self-update support
   * (`updateSupported` from `system.status`), captured after each local
   * hello. Absent when unknown (capture pending, daemon too old to report
   * the field) and in every non-external-uds mode.
   */
  updateSupported?: boolean;
  /** The bundled intentd.version pin, reported in every transport mode. */
  pinnedVersion?: string;
  /**
   * True when the adopted daemon is an orphaned sidecar — a leftover from a
   * crashed/force-quit prior app session running from this app's own bundle
   * (#2444). The renderer offers a kill-and-restart recovery for it.
   */
  isOrphanedSidecar?: boolean;
  /**
   * How a remote pinned `wss` connection reached the daemon: `'tunnel'` when
   * the tailcat tunnel won the connection race, `'direct'` when a host dial
   * won. Absent when unknown and in every non-wss mode.
   */
  connectedVia?: 'direct' | 'tunnel';
}

/**
 * Stats payload exposed by selectors for the health dropdown menu.
 */
export interface DaemonHealthStats {
  /** Absent when the daemon omits it (collaborator projection, intentd #1934). */
  clients?: number;
  /** Absent when the daemon omits it (collaborator projection, intentd #1934). */
  agents?: number;
  maxAgents?: number;
  listenMode: string;
  port?: number | null;
  version?: string;
  /** Source commit embedded in the running daemon build. */
  buildCommit?: string;
  /**
   * Parsed once from the `system.status` wire string. Absent when the daemon
   * omits it (older daemons) or reports a malformed version — gates treat
   * both as unproven.
   */
  protocolVersion?: ProtocolVersion;
  /**
   * The `system.status` protocol version exactly as reported, for the status
   * panel only — including a malformed one, which is useful when debugging.
   * Never gate on it: use {@link DaemonHealthStats.protocolVersion}.
   */
  protocolVersionText?: string;
  uptimeSeconds?: number;
  /** Daemon process CPU usage in percent (sysinfo convention, may exceed 100%). Optional for older daemons. */
  cpuPercent?: number;
  /** Whole-host CPU usage across all cores in [0, 100]; omitted until sampled, on older daemons, and on collaborator projections. */
  hostCpuPercent?: number;
  /** Host 1-, 5-, and 15-minute load averages; omitted on Windows, older daemons, and collaborator projections. */
  loadAverage?: DaemonLoadAverage;
  /** Daemon process resident memory (RSS) in bytes. Optional for older daemons. */
  memoryBytes?: number;
  /** Available bytes on the volume holding the workspaces root. Optional for older daemons. */
  workspacesDiskAvailableBytes?: number;
  /** Total bytes on the volume holding the workspaces root. Optional for older daemons. */
  workspacesDiskTotalBytes?: number;
  /** Daemon-reported local OS hostname (§5.7). Optional for older daemons. */
  hostname?: string;
  /** Process count in the daemon's descendant tree; null until the first sample. Optional for older daemons. */
  childProcesses?: number | null;
  /** Aggregate RSS of the daemon's descendant tree in bytes; null until the first sample. Optional for older daemons. */
  childMemoryBytes?: number | null;
  /** High-water mark of the sampled descendant-tree memory since daemon start; null until the first sample. Optional for older daemons. */
  childMemoryPeakBytes?: number | null;
  /** Memory attributable to spawned agent adapters in bytes; null until the first sample. Optional for older daemons. */
  agentMemoryBytes?: number | null;
  /** Spawned agents with a live root pid; null until the first sample. Optional for older daemons. */
  agentProcessCount?: number | null;
  /** Live daemon-to-daemon link counts. Absent on older daemons. */
  remoteLinks?: DaemonRemoteLinks;
  os: string;
  arch: string;
  /** FE connection mode (sidecar UDS vs external WebSocket). Optional for backward compatibility. */
  transport?: BackendTransportInfo;
}

/**
 * Daemon health slice state.
 */
export interface DaemonHealthState {
  /** Tri-state health value. */
  health: DaemonHealth;
  /** Stats from last successful system.status poll, or null if never fetched. */
  stats: DaemonHealthStats | null;
  /** Timestamp of last successful update (ISO 8601), or null. */
  lastUpdated: string | null;
  /** Whether a poll is in flight. */
  polling: boolean;
  /**
   * Last-known transport info from backend:get-status / backend:status.
   * Kept at the top level (unlike stats.transport) so the connection mode
   * survives disconnects — the daemon-loss UI needs it while health is 'down'.
   */
  transport: BackendTransportInfo | null;
  /**
   * Reconnect attempts since the last successful connect, from the main
   * process's backend:status broadcasts (#1750). 0 while connected / before
   * the first retry; the daemon-loss overlay renders it as retry progress.
   */
  reconnectAttempts: number;
  /**
   * True while the last connect attempt was refused with HTTP 503 by the
   * host's guest connection cap (intent-hq/intentd#1917). Main keeps
   * retrying on a slow bounded cadence; the daemon-loss overlay names the
   * cap instead of the generic reconnect copy. Cleared on connect.
   */
  connectionLimited: boolean;
  /**
   * The wait main scheduled before its next attempt while `connectionLimited`
   * (the daemon's `Retry-After`, clamped, or the default cadence); null
   * otherwise. The overlay shows it where it names the cap.
   */
  connectionLimitRetryAfterMs: number | null;
  /**
   * The daemon is starting or failed to start (docs/protocol/startup-readiness.md),
   * from the main process's backend:status broadcasts; null otherwise. While
   * starting, the connection stays `connecting` and the daemon-loss overlay
   * shows startup progress instead of the connection-lost copy.
   */
  daemonStartup: DaemonStartupState | null;
  /**
   * True while the app-managed intentd runs but has not answered yet
   * (intent-hq/intent#10525): the overlay says it is starting instead of
   * "Cannot connect". Cleared on connect.
   */
  sidecarStarting: boolean;
  /**
   * Daemon-reported connection locality from the last system.status poll
   * (`host.locality`, PROTOCOL §5.7/§5.14), or null before the first poll.
   * Authoritative over the FE transport heuristic: it reflects a forced
   * `server.locality` override (§5.12) the transport mode cannot see.
   */
  hostLocality: 'local' | 'remote' | null;
  /**
   * True when the sidecar supervisor exhausted its restart policy and stopped
   * restarting the daemon (#439). Cleared on the next successful connect.
   */
  sidecarGaveUp: boolean;
  /** Reason string from the sidecar give-up broadcast, if any. */
  sidecarGaveUpReason: string | null;
  /**
   * True when the app is in sidecar posture but the spawn could not happen at
   * all (binary not found, spawn error) — latched from the backend:status
   * `sidecarStartupFailed` extra. Cleared on the next successful connect.
   */
  sidecarStartupFailed: boolean;
  /** Reason string from the sidecar startup-failure broadcast, if any. */
  sidecarStartupFailedReason: string | null;
  /**
   * True once a successful connect has landed at any point since app launch.
   * Session-scoped latch (never cleared) so the daemon-loss UI can
   * distinguish "never connected since launch" from "connection lost".
   */
  hasEverConnected: boolean;
  /**
   * True while an on-demand sidecar spawn (backend:spawn-sidecar) is pending —
   * from the user's request until the daemon reconnects or the spawn fails.
   */
  sidecarSpawnPending: boolean;
  /** Error string when the last on-demand sidecar spawn failed. */
  sidecarSpawnError: string | null;
  /**
   * Epoch ms of the first drop main observed for this backend while a
   * user-requested `system.requestUpdate` was outstanding (received via the
   * `daemonUpdateDisconnectedAt` backend:status marker), or null. Main
   * stamps it once per restart so every window shares one "Updating
   * intentd…" countdown deadline; cleared on the next successful connect.
   */
  daemonUpdateDisconnectedAt: number | null;
  /**
   * Last-run sidecar log fetched on demand (backend:get-sidecar-run-log) for
   * the daemon-loss dialog, or null before a fetch / after it is dropped.
   * Cleared on the next successful connect — it is stale by the next show.
   */
  sidecarRunLog: SidecarRunLog | null;
  /** True while a backend:get-sidecar-run-log fetch is in flight. */
  sidecarRunLogPending: boolean;
  /** Error string when the last run-log fetch failed. */
  sidecarRunLogError: string | null;
  /**
   * Context for the failed system.status poll that degraded (or keeps
   * degrading) a connected daemon, or null while checks succeed. Set only
   * while health is not 'down' (a newer disconnect wins over a late poll);
   * cleared by the next successful check or connect.
   */
  statusCheckFailure: DaemonStatusCheckFailure | null;
  /**
   * Connection lifecycle counter, bumped on every backend status change
   * (connected, connecting, disconnected). A system.status poll captures it
   * when the request starts and the reducer discards a result whose
   * generation no longer matches, so a poll that settles after a
   * disconnect, reconnect, or transport switch can never leak the previous
   * connection's health, stats, locality, or freshness into the new one.
   */
  connectionGeneration: number;
  /**
   * Last unsloth.status result, or null before the first poll. Polled only
   * while the status dropdown is open (no constant background polling), so
   * this can be stale between opens.
   */
  unslothStatus: UnslothStatusWirePayload | null;
  /** True while an unsloth.status poll is in flight. */
  unslothPolling: boolean;
  /** True while an unsloth.stop request is in flight. */
  unslothStopping: boolean;
  /** The model that stop targets; null while every server stops. */
  unslothStoppingRepoId: string | null;
  /** Error string when the last unsloth.stop request failed. */
  unslothStopError: string | null;
  /**
   * Last agent.memoryUsage result, or null before the first fetch / after the
   * breakdown closes. Fetched only while the agent memory breakdown is open
   * (refreshed on a fixed cadence there), never in the background.
   */
  agentMemoryUsage: AgentMemoryUsageWirePayload | null;
  /** True while an agent.memoryUsage fetch is in flight. */
  agentMemoryUsageFetching: boolean;
  /** True when the last agent.memoryUsage fetch failed; cleared by the next success or close. */
  agentMemoryUsageError: boolean;
}

/**
 * backend:get-sidecar-run-log response — renderer-safe capture of the most
 * recent sidecar run for this app session (no env values).
 */
export interface SidecarRunLog {
  /** False when no sidecar run has ever been captured. */
  available: boolean;
  /** ISO timestamp of the most recent spawn, or null. */
  startedAt: string | null;
  /** ISO timestamp when the run ended; null while running. */
  endedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  /** Spawn-level failure, e.g. "intentd binary not found". */
  spawnError: string | null;
  /** Tail of combined stdout+stderr, capped (e.g. last 400 lines). */
  lines: string[];
}
