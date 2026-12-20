import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type {
  ExecutorBackend,
  MachineOrderKey,
  MachineOrderRow,
  MachineRole,
  MachineStrategy,
  MachineTransferPreviewResult,
  MachineTransferRequest,
  MachineTransferRunResult,
  RemoteMachine,
  RemoteMachineFailure,
  RemoteMachineListener,
} from '$shared/types/remote-machines';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import type {
  MachineTransferSliceState,
  RemoteMachineOperation,
  RemoteMachinesState,
} from './remote-machines-types';

const initialTransferState: MachineTransferSliceState = {
  previewLoading: false,
  preview: null,
  running: false,
  result: null,
};

export const initialState: RemoteMachinesState = {
  supported: false,
  initialAgentPlacement: false,
  claimInvites: false,
  machineOrder: false,
  order: null,
  orderSaving: null,
  machineStrategy: false,
  machineRoles: false,
  machineTransfer: false,
  strategy: null,
  strategySaving: null,
  roleSaving: {},
  machines: {},
  localFingerprint: null,
  executorBackends: null,
  pending: {},
  failures: {},
  dismissedSetupFailures: {},
  transfer: initialTransferState,
  reconnectGeneration: 0,
};

export const remoteMachinesRefreshRequested = createAction('remoteMachines/refreshRequested');
/** Ask one machine for a fresh capabilities report (`remoteMachines.refresh`). */
export const remoteMachineRefreshRequested = createAction<[machineId: string]>(
  'remoteMachines/machineRefreshRequested',
);
/** Pending key of a machine's report refresh (machine ids alone key removals). */
export const machineRefreshKey = (machineId: string) => `refresh:${machineId}`;
/** Retry a remote agent's failed setup (`agent.retrySetup`); `machine` names it in a refusal. */
export const remoteSetupRetryRequested = createAction<
  [params: { workspaceId: string; agentId: string; machine: string }]
>('remoteMachines/setupRetryRequested');
/** Pending key of an agent's setup retry request. */
export const setupRetryKey = (agentId: string) => `setup-retry:${agentId}`;
export const remoteMachinesLoaded = createAction<
  [
    snapshot: {
      supported: boolean;
      /** `remoteInitialAgent: 1`; absent counts as unsupported. */
      initialAgentPlacement?: boolean;
      /** Node-invite claim capability; absent counts as unsupported. */
      claimInvites?: boolean;
      /** `machineOrder: 1`; absent counts as unsupported. */
      machineOrder?: boolean;
      /** `remoteMachines.order`; null when unread or unsupported. */
      order?: MachineOrderRow[] | null;
      /** `machineStrategy: 1`; absent counts as unsupported. */
      machineStrategy?: boolean;
      /** `machineRoles: 1`; absent counts as unsupported. */
      machineRoles?: boolean;
      /** `machineTransfer: 1`; absent counts as unsupported. */
      machineTransfer?: boolean;
      /** The `strategy` of `remoteMachines.order`; null when unread or unsupported. */
      strategy?: MachineStrategy | null;
      machines: RemoteMachine[];
      localFingerprint: string | null;
      executorBackends: ExecutorBackend[] | null;
    },
  ]
>('remoteMachines/loaded');
/**
 * The backend's ordered machine list (`remoteMachines.order`, a reply or
 * `remoteMachine:changed { order }`), with its `strategy` when it carries one.
 */
export const machineOrderLoaded = createAction<
  [order: MachineOrderRow[], strategy?: MachineStrategy | null]
>('remoteMachines/orderLoaded');
/** Owner reorder: send the whole list (`remoteMachines.setOrder`). */
export const machineOrderSetRequested = createAction<[order: MachineOrderKey[]]>(
  'remoteMachines/orderSetRequested',
);
/** Save `saveId` started: its optimistic `order` shows until it settles. */
export const machineOrderSaveStarted = createAction<[saveId: string, order: MachineOrderRow[]]>(
  'remoteMachines/orderSaveStarted',
);
/** Save `saveId` settled, with the order to keep (none: leave the list as it is). */
export const machineOrderSaveSettled = createAction<[saveId: string, order?: MachineOrderRow[]]>(
  'remoteMachines/orderSaveSettled',
);
/** Owner change of where new agents start (`remoteMachines.setStrategy`). */
export const machineStrategySetRequested = createAction<[strategy: MachineStrategy]>(
  'remoteMachines/strategySetRequested',
);
/** Save `saveId` started: its optimistic `strategy` shows until it settles. */
export const machineStrategySaveStarted = createAction<[saveId: string, strategy: MachineStrategy]>(
  'remoteMachines/strategySaveStarted',
);
/** Save `saveId` settled, with the strategy to keep (none: leave it as it is). */
export const machineStrategySaveSettled = createAction<
  [saveId: string, strategy?: MachineStrategy]
>('remoteMachines/strategySaveSettled');
/** Owner change of one runner's placement role (`remoteMachines.setRole`). */
export const machineRoleSetRequested = createAction<[row: MachineOrderKey, role: MachineRole]>(
  'remoteMachines/roleSetRequested',
);
/** Role save `saveId` for `rowId` started: optimistic `order` shows until it settles. */
export const machineRoleSaveStarted = createAction<
  [rowId: string, saveId: string, order: MachineOrderRow[]]
>('remoteMachines/roleSaveStarted');
/** Role save `saveId` for `rowId` settled, with the order to keep (none: leave as-is). */
export const machineRoleSaveSettled = createAction<
  [rowId: string, saveId: string, order?: MachineOrderRow[]]
>('remoteMachines/roleSaveSettled');
export const remoteMachineChanged = createAction<[machine: RemoteMachine]>(
  'remoteMachines/machineChanged',
);
/** Why the backend removed a runner on its own, and the runner's name. */
export interface RemoteMachineRemoval {
  /** The runner now runs as an orchestrator (nodes.md "An orchestrator leaves its backends"). */
  reason: 'orchestrator';
  name: string;
}
export const remoteMachineRemoved = createAction<
  [machineId: string, removal?: RemoteMachineRemoval]
>('remoteMachines/machineRemoved');
/**
 * Owner action on a saved machine row: make it available to the current
 * backend. `confirmed` skips the confirmation when the node prompt already asked.
 */
export const remoteMachineExposeRequested = createAction<
  [connectionId: string, enableListener?: RemoteMachineListener, confirmed?: boolean]
>('remoteMachines/exposeRequested');
/** "Stop letting <backend> run agents on this machine": remove from the backend, revoke on the machine. */
export const remoteMachineUnexposeRequested = createAction<
  [machineId: string, connectionId: string | null, stopAgents?: boolean]
>('remoteMachines/unexposeRequested');
/** Settings → Backends with access: revoke one backend's credential on this machine. */
export const executorRevokeRequested = createAction<[credentialId: string]>(
  'remoteMachines/executorRevokeRequested',
);
export const remoteMachineOperationStarted = createAction<
  [key: string, operation: RemoteMachineOperation]
>('remoteMachines/operationStarted');
export const remoteMachineOperationSettled = createAction<
  [key: string, failure: RemoteMachineFailure | null]
>('remoteMachines/operationSettled');
export const executorBackendRevoked = createAction<[credentialId: string]>(
  'remoteMachines/executorBackendRevoked',
);
export const remoteMachineFailureDismissed = createAction<[key: string]>(
  'remoteMachines/failureDismissed',
);
/** One failed setup of an agent: the agent and when that run ended (or started; both are optional). */
export const agentSetupFailureKey = (
  agentId: string,
  setup: { finishedAt?: string; startedAt?: string } | undefined,
) => `${agentId}|${setup?.finishedAt ?? setup?.startedAt ?? ''}`;
/** Hide an agent's failed setup in its chat status bar (`agentSetupFailureKey`). */
export const agentSetupFailureDismissed = createAction<[key: string]>(
  'remoteMachines/setupFailureDismissed',
);
export const machineTransferPreviewRequested = createAction<[request: MachineTransferRequest]>(
  'remoteMachines/transferPreviewRequested',
);
export const machineTransferPreviewSettled = createAction<[preview: MachineTransferPreviewResult]>(
  'remoteMachines/transferPreviewSettled',
);
export const machineTransferRunRequested = createAction<[request: MachineTransferRequest]>(
  'remoteMachines/transferRunRequested',
);
export const machineTransferRunSettled = createAction<[result: MachineTransferRunResult]>(
  'remoteMachines/transferRunSettled',
);
export const machineTransferReset = createAction('remoteMachines/transferReset');

function omit<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

export const remoteMachinesReducer = createReducer<RemoteMachinesState>(initialState);
// Dismissals are the user's for this session, not backend state.
remoteMachinesReducer.with(backendReconnected, (state) => ({
  ...initialState,
  dismissedSetupFailures: state.dismissedSetupFailures,
  reconnectGeneration: state.reconnectGeneration + 1,
}));
remoteMachinesReducer.with(remoteMachinesLoaded, (state, { payload: [snapshot] }) => {
  const machineOrder = snapshot.supported && snapshot.machineOrder === true;
  const machineStrategy = machineOrder && snapshot.machineStrategy === true;
  const machineRoles = machineStrategy && snapshot.machineRoles === true;
  return {
    ...state,
    supported: snapshot.supported,
    initialAgentPlacement: snapshot.supported && snapshot.initialAgentPlacement === true,
    claimInvites: snapshot.supported && snapshot.claimInvites === true,
    machineOrder,
    order: machineOrder ? (snapshot.order ?? null) : null,
    machines: Object.fromEntries(snapshot.machines.map((machine) => [machine.id, machine])),
    localFingerprint: snapshot.localFingerprint,
    executorBackends: snapshot.executorBackends,
    machineStrategy,
    machineRoles,
    machineTransfer: snapshot.supported && snapshot.machineTransfer === true,
    strategy: machineStrategy ? (snapshot.strategy ?? null) : null,
  };
});
// An event or reply without a readable `strategy` keeps the one shown.
remoteMachinesReducer.with(machineOrderLoaded, (state, { payload: [order, strategy] }) =>
  state.machineOrder
    ? { ...state, order, ...(state.machineStrategy && strategy ? { strategy } : {}) }
    : state,
);
remoteMachinesReducer.with(
  machineStrategySaveStarted,
  (state, { payload: [saveId, strategy] }) => ({
    ...state,
    strategySaving: saveId,
    strategy,
  }),
);
// Only the save in flight settles; a stale one (its connection is gone) changes nothing.
remoteMachinesReducer.with(machineStrategySaveSettled, (state, { payload: [saveId, strategy] }) =>
  state.strategySaving === saveId
    ? { ...state, strategySaving: null, ...(strategy ? { strategy } : {}) }
    : state,
);
remoteMachinesReducer.with(machineOrderSaveStarted, (state, { payload: [saveId, order] }) => ({
  ...state,
  orderSaving: saveId,
  order,
}));
// Only the save in flight settles; a stale one (its connection is gone) changes nothing.
remoteMachinesReducer.with(machineOrderSaveSettled, (state, { payload: [saveId, order] }) =>
  state.orderSaving === saveId
    ? { ...state, orderSaving: null, ...(order ? { order } : {}) }
    : state,
);
remoteMachinesReducer.with(
  machineRoleSaveStarted,
  (state, { payload: [rowId, saveId, order] }) => ({
    ...state,
    roleSaving: { ...state.roleSaving, [rowId]: saveId },
    order,
  }),
);
remoteMachinesReducer.with(machineRoleSaveSettled, (state, { payload: [rowId, saveId, order] }) =>
  state.roleSaving[rowId] === saveId
    ? {
        ...state,
        roleSaving: omit(state.roleSaving, rowId),
        ...(order ? { order } : {}),
      }
    : state,
);
remoteMachinesReducer.with(remoteMachineChanged, (state, { payload: [machine] }) => ({
  ...state,
  machines: { ...state.machines, [machine.id]: machine },
}));
remoteMachinesReducer.with(remoteMachineRemoved, (state, { payload: [machineId] }) => ({
  ...state,
  machines: omit(state.machines, machineId),
}));
remoteMachinesReducer.with(
  remoteMachineOperationStarted,
  (state, { payload: [key, operation] }) => ({
    ...state,
    pending: { ...state.pending, [key]: operation },
    failures: omit(state.failures, key),
  }),
);
remoteMachinesReducer.with(remoteMachineOperationSettled, (state, { payload: [key, failure] }) => ({
  ...state,
  pending: omit(state.pending, key),
  failures: failure ? { ...state.failures, [key]: failure } : omit(state.failures, key),
}));
remoteMachinesReducer.with(executorBackendRevoked, (state, { payload: [credentialId] }) => ({
  ...state,
  executorBackends:
    state.executorBackends?.filter((backend) => backend.credentialId !== credentialId) ?? null,
}));
remoteMachinesReducer.with(remoteMachineFailureDismissed, (state, { payload: [key] }) => ({
  ...state,
  failures: omit(state.failures, key),
}));
remoteMachinesReducer.with(agentSetupFailureDismissed, (state, { payload: [key] }) =>
  state.dismissedSetupFailures[key]
    ? state
    : { ...state, dismissedSetupFailures: { ...state.dismissedSetupFailures, [key]: true } },
);
remoteMachinesReducer.with(machineTransferPreviewRequested, (state) => ({
  ...state,
  transfer: { ...state.transfer, previewLoading: true },
}));
remoteMachinesReducer.with(machineTransferPreviewSettled, (state, { payload: [preview] }) => ({
  ...state,
  transfer: { ...state.transfer, previewLoading: false, preview },
}));
remoteMachinesReducer.with(machineTransferRunRequested, (state) => ({
  ...state,
  transfer: { ...state.transfer, running: true, result: null },
}));
remoteMachinesReducer.with(machineTransferRunSettled, (state, { payload: [result] }) => ({
  ...state,
  transfer: { ...state.transfer, running: false, result },
}));
remoteMachinesReducer.with(machineTransferReset, (state) => ({
  ...state,
  transfer: initialTransferState,
}));
