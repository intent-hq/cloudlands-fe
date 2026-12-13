import type {
  ExecutorBackend,
  MachineOrderRow,
  MachineStrategy,
  MachineTransferPreviewResult,
  MachineTransferRunResult,
  RemoteMachine,
  RemoteMachineFailure,
} from '$shared/types/remote-machines';

export interface MachineTransferSliceState {
  previewLoading: boolean;
  preview: MachineTransferPreviewResult | null;
  running: boolean;
  result: MachineTransferRunResult | null;
}

/**
 * One pending operation per key: a saved connection id (expose), machine id
 * (remove), credential id (revoke) or `setupRetryKey(agentId)` (setup retry).
 */
export type RemoteMachineOperation =
  'exposing' | 'removing' | 'revoking' | 'refreshing' | 'retrying-setup';

export interface RemoteMachinesState {
  /** `client.hello` on the current backend advertises `remoteMachines: 1`. */
  supported: boolean;
  /**
   * `client.hello` also advertises `remoteInitialAgent: 1`: `workspace.create`
   * accepts `initialAgent.placement`. Older backends may ignore the field.
   */
  initialAgentPlacement: boolean;
  /** `client.hello` also advertises the node-invite claim capability (`intent://node` links). */
  claimInvites: boolean;
  /** `client.hello` also advertises `machineOrder: 1`: one user-ordered machine list. */
  machineOrder: boolean;
  /**
   * `remoteMachines.order` (first = preferred); null until read or without
   * `machineOrder: 1`. Owner reorders replace it optimistically.
   */
  order: MachineOrderRow[] | null;
  /**
   * The id of the `remoteMachines.setOrder` in flight, or null. Further moves
   * wait for it, and only that save (or a new connection) settles it.
   */
  orderSaving: string | null;
  /** `client.hello` also advertises `machineStrategy: 1` (only with `machineOrder: 1`). */
  machineStrategy: boolean;
  /** `client.hello` also advertises `machineRoles: 1` (only with `machineStrategy: 1` and `machineOrder: 1`). */
  machineRoles: boolean;
  /** `client.hello` also advertises `machineTransfer: 1`. */
  machineTransfer: boolean;
  /**
   * The saved strategy from `remoteMachines.order` or the `{ order }` event;
   * null until read, without `machineStrategy: 1`, or for a value this client
   * can't read. Owner changes replace it optimistically.
   */
  strategy: MachineStrategy | null;
  /** The id of the `remoteMachines.setStrategy` in flight, or null. */
  strategySaving: string | null;
  /** In-flight `remoteMachines.setRole` save ids, keyed by `machineOrderId(row)`. */
  roleSaving: Record<string, string>;
  /** The current backend's exposed machines, keyed by machine (daemon) id. */
  machines: Record<string, RemoteMachine>;
  /** WSS certificate fingerprint of this computer's own daemon, to match its row. */
  localFingerprint: string | null;
  /** Backends the current backend's own machine is available to (`executor.list`); null when unavailable. */
  executorBackends: ExecutorBackend[] | null;
  pending: Record<string, RemoteMachineOperation>;
  /** Last failure per key (connection id for expose, machine id for remove, credential id for revoke). */
  failures: Record<string, RemoteMachineFailure>;
  /**
   * Failed setups of remote agents dismissed this session, by
   * `agentSetupFailureKey`, so a later failure of the same agent shows.
   */
  dismissedSetupFailures: Record<string, true>;
  /** Copy-only machine transfer modal state. */
  transfer: MachineTransferSliceState;
  /** Monotonic counter bumped on each `backendReconnected` to fence queued mutations. */
  reconnectGeneration: number;
}
