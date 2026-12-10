/**
 * Workspace Script Types
 *
 * Types for workspace scripts — named processes with lifecycle management.
 * Scripts can be long-running services (dev servers) or one-shot commands (test suites).
 */

/**
 * Script execution mode.
 * - `service`: Long-running, auto-restartable (dev server, file watcher)
 * - `command`: Run-once, exits with result (test suite, build, lint)
 */
export type ScriptMode = 'service' | 'command';

export type ScriptArchiveFilter = 'active';
export type ScriptPurpose = 'saved' | 'oneOff';
interface ScriptLastRun {
  runId?: string;
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  exitCode?: number;
  startedAt?: string;
  stoppedAt: string;
  error?: string;
}
export interface ScriptArchiveResult {
  archived: string[];
  skipped: { scriptId: string; reason: 'live' | 'service' | 'notFound' }[];
}
export interface ScriptRestoreResult {
  restored: string[];
  skipped: { scriptId: string; reason: 'notFound' }[];
}

/**
 * Script category for grouping in the UI.
 */
export type ScriptCategory =
  'dev' | 'build' | 'test' | 'lint' | 'typecheck' | 'format' | 'storybook' | 'other';

/**
 * Runtime status of a script process.
 */
export type ScriptStatus = 'idle' | 'starting' | 'running' | 'restarting' | 'exited';

/**
 * A workspace script definition — persisted by the intentd daemon.
 */
export interface WorkspaceScript {
  id: string;
  workspaceId: string;
  name: string;
  command: string;
  healthUrl?: string;
  readyPattern?: string;
  cwd?: string; // Relative to workspace repo root
  env?: Record<string, string>;
  mode: ScriptMode;
  // Daemon fields are open strings; creation UI uses the known aliases above.
  category?: string;
  source: string;
  autoStart?: boolean; // Start when workspace opens (services only)
  createdAt: string;
  updatedAt?: string;
  lastRunAt?: string;
  purpose?: ScriptPurpose;
  archivedAt?: string;
  lastRun?: ScriptLastRun;
  /**
   * Remote agents' runs of this script on their own machines
   * (`remoteScripts: 1` backends), at most one per agent. `runtime` and
   * `lastRun` above stay the backend's own run. Omitted when there are none.
   */
  machineRuns?: ScriptMachineRun[];
}

/** One remote agent's run of a saved script on its machine. */
export interface ScriptMachineRun {
  remoteAgentId: string;
  /** The machine's `remoteMachines.list` id; the run carries no machine name. */
  nodeId: string;
  runtime: ScriptRuntimeState;
  lastRun?: ScriptLastRun;
}

/**
 * Runtime state of a script process — kept in memory, not persisted.
 */
export interface ScriptRuntimeState {
  runId?: string;
  status: ScriptStatus;
  pid?: number;
  exitCode?: number | null;
  startedAt?: string;
  stoppedAt?: string;
  restartCount: number;
  error?: string;
  detectedUrl?: string; // URL detected from stdout (for services)
  /**
   * TCP ports a running service's process tree serves on IPv4 loopback, as
   * verified by the daemon (ascending, no duplicates; omitted when none or
   * not running). Daemons advertising `guestServicePreview: 1` send it; it is
   * the set a workspace guest can open, never an access grant by itself.
   */
  servedPorts?: number[];
  previouslyRunning?: boolean; // Service was running before the daemon shut down (PROTOCOL §5.8)
}

/**
 * Combined script definition + runtime state for the renderer.
 */
export interface ScriptWithState extends WorkspaceScript {
  runtime: ScriptRuntimeState;
}

/**
 * Default runtime state for a script that hasn't been started.
 */
export function createDefaultRuntimeState(): ScriptRuntimeState {
  return {
    status: 'idle',
    restartCount: 0,
  };
}

/** Display-only projection. Omitted definition fields cannot be written back. */
type ScriptSummary = Omit<
  ScriptWithState,
  'command' | 'env' | 'cwd' | 'healthUrl' | 'readyPattern' | 'archivedAt' | 'lastRunAt'
> & {
  commandPreview: string;
  commandTruncated: boolean;
  command?: never;
  healthUrl?: never;
  readyPattern?: never;
  env?: never;
  cwd?: never;
  archivedAt?: never;
  lastRunAt?: never;
};
export type ScriptListEntry = ScriptWithState | ScriptSummary;
export interface ScriptListPage {
  view: 'summary';
  scripts: ScriptSummary[];
  nextCursor?: string;
}
export function scriptCommandLabel(script: ScriptListEntry): string {
  return 'commandPreview' in script ? script.commandPreview : script.command;
}
