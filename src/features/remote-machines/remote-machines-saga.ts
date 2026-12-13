/**
 * Remote machines (renderer): load the current backend's exposed machines
 * and drive the owner actions. The credential-bearing expose relay runs in the
 * main process (`remote-machines:*` IPC); the renderer only sees the saved
 * machine rows and failure codes, never an executor token.
 */

import { buffers, channel } from 'redux-saga';
import {
  call,
  delay,
  fork,
  put,
  race,
  take,
  takeEvery,
  takeLatest,
  type SagaGenerator,
} from 'typed-redux-saga';
import { m } from '$shared/paraglide/messages.js';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  machineOrderId,
  parseExecutorBackend,
  parseMachineOrder,
  parseMachineStrategy,
  parseRemoteMachine,
  type ExecutorBackend,
  type MachineOrderRow,
  type MachineStrategy,
  type MachineTransferPreviewResult,
  type MachineTransferRunResult,
  type RemoteMachine,
  type RemoteMachineExposeResult,
  type RemoteMachineFailure,
  type RemoteMachineUnexposeResult,
} from '$shared/types/remote-machines';
import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
import { backendRequest, observeBackendNodeCapabilities } from '$lib/client/live/backend-transport';
import { confirm } from '$lib/components/patterns/confirm';
import { notify } from '$lib/components/patterns/notify';
import { store } from '$store/renderer/store';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import { principalReceived } from '$store/renderer/slices/principal/principal-slice';
import {
  executorBackendRevoked,
  executorRevokeRequested,
  machineOrderSaveSettled,
  machineOrderSaveStarted,
  machineOrderLoaded,
  machineOrderSetRequested,
  machineRoleSaveSettled,
  machineRoleSaveStarted,
  machineRoleSetRequested,
  machineStrategySaveSettled,
  machineStrategySaveStarted,
  machineStrategySetRequested,
  machineTransferPreviewRequested,
  machineTransferPreviewSettled,
  machineTransferRunRequested,
  machineTransferRunSettled,
  remoteMachineChanged,
  remoteMachineExposeRequested,
  remoteMachineOperationSettled,
  remoteMachineOperationStarted,
  remoteMachineRemoved,
  remoteMachinesLoaded,
  machineRefreshKey,
  remoteMachineRefreshRequested,
  remoteMachinesRefreshRequested,
  remoteMachineUnexposeRequested,
} from './remote-machines-slice';
import { selectConnectionLabel, selectCurrentBackendLabel } from './remote-machines-selectors';

function bridge() {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.invoke) throw new Error('remote machines bridge unavailable'); // i18n-ignore (developer diagnostic)
  return api;
}

// Each call names its channel so the IPC reachability scan can see the main handler's caller.
const invokeExpose = async (params: unknown): Promise<unknown> =>
  bridge().invoke(IPC_CHANNELS.REMOTE_MACHINES.EXPOSE, params);
const invokeUnexpose = async (params: unknown): Promise<unknown> =>
  bridge().invoke(IPC_CHANNELS.REMOTE_MACHINES.UNEXPOSE, params);
const invokeMachineFingerprint = async (connectionId: string): Promise<unknown> =>
  bridge().invoke(IPC_CHANNELS.REMOTE_MACHINES.MACHINE_FINGERPRINT, connectionId);

function errorFailure(error: unknown): RemoteMachineFailure {
  return {
    success: false,
    code: 'failed',
    message: error instanceof Error ? error.message : String(error),
  };
}

const FAILURE_CODES: ReadonlySet<string> = new Set<RemoteMachineFailure['code']>([
  'unsupported-backend',
  'same-machine',
  'not-owner',
  'machine-not-connected',
  'listener-off',
  'machine-update-required',
  'machine-unreachable',
  'machine-in-use',
  'machine-orchestrator',
  'failed',
]);

/**
 * Narrow a `remote-machines:*` bridge reply. A bridge without the channel (the
 * web build's mock `electronAPI`) answers `{ success: false, error }`, which
 * becomes a generic failure instead of leaking an unknown shape into state.
 */
function bridgeFailure(reply: unknown): RemoteMachineFailure | null {
  const value = (reply ?? {}) as Record<string, unknown>;
  if (value.success === false && typeof value.code === 'string' && FAILURE_CODES.has(value.code))
    return reply as RemoteMachineFailure;
  return {
    success: false,
    code: 'failed',
    ...(typeof value.error === 'string' ? { message: value.error } : {}),
  };
}

function exposeReply(reply: unknown): RemoteMachineExposeResult {
  const value = (reply ?? {}) as Record<string, unknown>;
  if (value.success === true) {
    const machine = parseRemoteMachine(value.machine);
    if (machine) return { success: true, machine };
  }
  return bridgeFailure(reply) as RemoteMachineFailure;
}

function unexposeReply(reply: unknown): RemoteMachineUnexposeResult {
  const value = (reply ?? {}) as Record<string, unknown>;
  if (value.success === true) return { success: true, revoked: value.revoked === true };
  return bridgeFailure(reply) as RemoteMachineFailure;
}

/**
 * The connection generation whose snapshot is being read, or was read with a
 * known capability snapshot (supported or not); null otherwise.
 */
let snapshotGeneration: number | null = null;

/**
 * Read the list once a principal is read, unless this connection's snapshot is
 * already read or being read: the first connect dispatches no
 * `backendReconnected`, and a read that never saw the hello is read again.
 */
function* refreshOnPrincipal(): SagaGenerator<void> {
  if (snapshotGeneration === generation()) return;
  yield* call(refresh);
}

function generation(): number {
  return store.state.daemonHealth.connectionGeneration;
}

/**
 * Combined connection lifecycle scope: advances on both transport status changes
 * (`daemonHealth.connectionGeneration`) and `backendReconnected` resets
 * (`remoteMachines.reconnectGeneration`).
 */
function connectionScope(): string {
  return `${generation()}:${store.state.remoteMachines.reconnectGeneration}`;
}

/**
 * `remoteMachines: 1` (and `remoteInitialAgent: 1`) from the current hello, or
 * null while unknown: the transport clears its capability snapshot whenever
 * another `client.hello` is in flight, and reports no snapshot until that
 * reply lands.
 */
async function readSupported(): Promise<{
  supported: boolean;
  initialAgentPlacement: boolean;
  claimInvites: boolean;
  machineOrder: boolean;
  machineStrategy: boolean;
  machineRoles: boolean;
  machineTransfer: boolean;
} | null> {
  try {
    const hello = (await observeBackendNodeCapabilities()) as {
      server?: {
        capabilities?: {
          remoteMachines?: unknown;
          remoteInitialAgent?: unknown;
          remoteMachineClaim?: unknown;
          machineOrder?: unknown;
          machineStrategy?: unknown;
          machineRoles?: unknown;
          machineTransfer?: unknown;
        } | null;
      };
    } | null;
    const capabilities = hello?.server?.capabilities;
    if (!capabilities) return null;
    const supported = capabilities.remoteMachines === 1;
    const machineOrder = supported && capabilities.machineOrder === 1;
    const machineStrategy = machineOrder && capabilities.machineStrategy === 1;
    return {
      supported,
      initialAgentPlacement: supported && capabilities.remoteInitialAgent === 1,
      claimInvites: supported && capabilities.remoteMachineClaim === 1,
      machineOrder,
      // Advertised only together with `machineOrder: 1`.
      machineStrategy,
      // Advertised only together with `machineStrategy: 1` and `machineOrder: 1`.
      machineRoles: machineStrategy && capabilities.machineRoles === 1,
      machineTransfer: supported && capabilities.machineTransfer === 1,
    };
  } catch {
    return null;
  }
}

/** Retry an unknown capability snapshot briefly before treating it as unsupported. */
const CAPABILITY_RETRIES = 10;
const CAPABILITY_RETRY_MS = 500;

async function readMachines(): Promise<RemoteMachine[]> {
  const result = await backendRequest<{ machines?: unknown }>('remoteMachines.list');
  return Array.isArray(result?.machines)
    ? result.machines.flatMap((value) => {
        const machine = parseRemoteMachine(value);
        return machine ? [machine] : [];
      })
    : [];
}

/**
 * `remoteMachines.order` (owner and members): the list, null when it can't be
 * read, and its `strategy` (`machineStrategy: 1`), null when unreadable.
 */
async function readMachineOrder(): Promise<{
  order: MachineOrderRow[] | null;
  strategy: MachineStrategy | null;
}> {
  try {
    const result = await backendRequest<{ order?: unknown; strategy?: unknown }>(
      'remoteMachines.order',
    );
    return {
      order: parseMachineOrder(result?.order),
      strategy: parseMachineStrategy(result?.strategy),
    };
  } catch {
    return { order: null, strategy: null };
  }
}

/** `executor.list` on the current backend's own machine; null when it is unavailable. */
async function readExecutorBackends(): Promise<ExecutorBackend[] | null> {
  try {
    const result = await backendRequest<{ backends?: unknown }>('executor.list');
    if (!Array.isArray(result?.backends)) return null;
    return result.backends.flatMap((value) => {
      const backend = parseExecutorBackend(value);
      return backend ? [backend] : [];
    });
  } catch {
    return null;
  }
}

async function readLocalFingerprint(): Promise<string | null> {
  try {
    const reply = await invokeMachineFingerprint(LOCAL_CONNECTION_ID);
    return typeof reply === 'string' ? reply : null;
  } catch {
    return null;
  }
}

/** A snapshot read against one connection generation. */
function* readSnapshot(): SagaGenerator<{
  snapshot: Parameters<typeof remoteMachinesLoaded>[0];
  known: boolean;
}> {
  let known = yield* call(readSupported);
  for (let attempt = 0; known === null && attempt < CAPABILITY_RETRIES; attempt += 1) {
    yield* delay(CAPABILITY_RETRY_MS);
    known = yield* call(readSupported);
  }
  const supported = known?.supported === true;
  const initialAgentPlacement = known?.initialAgentPlacement === true;
  const claimInvites = known?.claimInvites === true;
  const machineOrder = known?.machineOrder === true;
  const machineStrategy = machineOrder && known?.machineStrategy === true;
  const machineRoles = machineStrategy && known?.machineRoles === true;
  const machineTransfer = supported && known?.machineTransfer === true;
  let machines: RemoteMachine[] = [];
  let localFingerprint: string | null = null;
  let order: MachineOrderRow[] | null = null;
  let strategy: MachineStrategy | null = null;
  if (supported) {
    try {
      machines = yield* call(readMachines);
    } catch {
      machines = [];
    }
    localFingerprint = yield* call(readLocalFingerprint);
    if (machineOrder) ({ order, strategy } = yield* call(readMachineOrder));
  }
  const executorBackends = yield* call(readExecutorBackends);
  return {
    snapshot: {
      supported,
      initialAgentPlacement,
      claimInvites,
      machineOrder,
      order,
      machineStrategy,
      machineRoles,
      machineTransfer,
      strategy: machineStrategy ? strategy : null,
      machines,
      localFingerprint,
      executorBackends,
    },
    known: known !== null,
  };
}

/**
 * The connection generation also moves on the first connect, which does not
 * dispatch `backendReconnected`; a snapshot read across a move is read again
 * rather than dropped, so the section does not stay hidden after startup.
 */
const SNAPSHOT_ATTEMPTS = 3;

function* refresh(): SagaGenerator<void> {
  let read = false;
  try {
    for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt += 1) {
      const started = generation();
      snapshotGeneration = started;
      const { snapshot, known } = yield* call(readSnapshot);
      if (started === generation()) {
        yield* put(remoteMachinesLoaded(snapshot));
        read = known;
        return;
      }
    }
  } finally {
    if (!read) snapshotGeneration = null;
  }
}

function* expose(action: ReturnType<typeof remoteMachineExposeRequested>): SagaGenerator<void> {
  const [connectionId, enableListener, confirmed] = action.payload;
  if (store.state.remoteMachines.pending[connectionId]) return;
  const machine = selectConnectionLabel.select(store.state, connectionId);
  const backend = selectCurrentBackendLabel.select(store.state);
  if (!enableListener && !confirmed) {
    const accepted = yield* call(confirm, {
      title: m.remoteMachines_expose_confirmTitle({ machine, backend }),
      description: m.remoteMachines_expose_warning({ machine, backend }),
      confirmLabel: m.remoteMachines_expose_confirm_label(),
    });
    if (!accepted) return;
  }
  const started = generation();
  yield* put(remoteMachineOperationStarted(connectionId, 'exposing'));
  let result: RemoteMachineExposeResult;
  try {
    result = exposeReply(
      yield* call(invokeExpose, {
        machineConnectionId: connectionId,
        ...(enableListener ? { enableListener } : {}),
      }),
    );
  } catch (error) {
    result = errorFailure(error);
  }
  if (started !== generation()) return;
  if (result.success) {
    yield* put(remoteMachineChanged(result.machine));
    yield* put(remoteMachineOperationSettled(connectionId, null));
    yield* call(notify.success, m.remoteMachines_expose_success({ machine, backend }));
  } else {
    yield* put(remoteMachineOperationSettled(connectionId, result));
  }
}

function* unexpose(action: ReturnType<typeof remoteMachineUnexposeRequested>): SagaGenerator<void> {
  const [machineId, connectionId, stopAgents] = action.payload;
  if (store.state.remoteMachines.pending[machineId]) return;
  const name = store.state.remoteMachines.machines[machineId]?.name ?? machineId;
  const backend = selectCurrentBackendLabel.select(store.state);
  if (!stopAgents) {
    const accepted = yield* call(confirm, {
      title: m.remoteMachines_unexpose_confirmTitle({ machine: name, backend }),
      description: m.remoteMachines_unexpose_confirm_description({ machine: name, backend }),
      confirmLabel: m.remoteMachines_unexpose_label(),
      destructive: true,
    });
    if (!accepted) return;
  }
  const started = generation();
  yield* put(remoteMachineOperationStarted(machineId, 'removing'));
  let result: RemoteMachineUnexposeResult;
  try {
    result = unexposeReply(
      yield* call(invokeUnexpose, {
        machineId,
        ...(connectionId ? { machineConnectionId: connectionId } : {}),
        ...(stopAgents ? { stopAgents: true } : {}),
      }),
    );
  } catch (error) {
    result = errorFailure(error);
  }
  if (started !== generation()) return;
  if (!result.success) {
    yield* put(remoteMachineOperationSettled(machineId, result));
    return;
  }
  yield* put(remoteMachineRemoved(machineId));
  yield* put(remoteMachineOperationSettled(machineId, null));
  if (result.revoked)
    yield* call(notify.success, m.remoteMachines_unexpose_success({ machine: name, backend }));
  else yield* call(notify.warning, m.remoteMachines_unexpose_unrevoked_warning({ machine: name }));
}

function* revokeExecutor(action: ReturnType<typeof executorRevokeRequested>): SagaGenerator<void> {
  const [credentialId] = action.payload;
  if (store.state.remoteMachines.pending[credentialId]) return;
  const backend = store.state.remoteMachines.executorBackends?.find(
    (entry) => entry.credentialId === credentialId,
  );
  if (!backend) return;
  const accepted = yield* call(confirm, {
    title: m.remoteMachines_revoke_confirmTitle({ backend: backend.backendName }),
    description: m.remoteMachines_revoke_confirm_description({ backend: backend.backendName }),
    confirmLabel: m.remoteMachines_revoke_label(),
    destructive: true,
  });
  if (!accepted) return;
  const started = generation();
  yield* put(remoteMachineOperationStarted(credentialId, 'revoking'));
  try {
    yield* call(backendRequest, 'executor.revoke', { credentialId });
    if (started !== generation()) return;
    yield* put(executorBackendRevoked(credentialId));
    yield* put(remoteMachineOperationSettled(credentialId, null));
  } catch (error) {
    if (started !== generation()) return;
    yield* put(remoteMachineOperationSettled(credentialId, errorFailure(error)));
  }
}

/**
 * Ask one machine for a fresh report. A failure updates the machine's state
 * on the backend, so the list is read again rather than kept as a failure.
 */
function* refreshMachine(
  action: ReturnType<typeof remoteMachineRefreshRequested>,
): SagaGenerator<void> {
  const [machineId] = action.payload;
  const key = machineRefreshKey(machineId);
  if (store.state.remoteMachines.pending[key]) return;
  const started = generation();
  yield* put(remoteMachineOperationStarted(key, 'refreshing'));
  let machine: RemoteMachine | null = null;
  try {
    const result = yield* call(backendRequest<{ machine?: unknown }>, 'remoteMachines.refresh', {
      machineId,
    });
    machine = parseRemoteMachine(result?.machine);
  } catch {
    machine = null;
  }
  if (started !== generation()) return;
  if (machine) yield* put(remoteMachineChanged(machine));
  else yield* call(refresh);
  yield* put(remoteMachineOperationSettled(key, null));
}

/** The current list a `-32602` `order-stale` answer carries, or null for any other error. */
function staleOrder(error: unknown): MachineOrderRow[] | null {
  const { rpcCode, data } = (error ?? {}) as { rpcCode?: unknown; data?: unknown };
  if (rpcCode !== -32602) return null;
  const payload = (data ?? {}) as { code?: unknown; order?: unknown };
  return payload.code === 'order-stale' ? parseMachineOrder(payload.order) : null;
}

/**
 * Owner reorder: show the new order at once, send the whole list
 * (`remoteMachines.setOrder`) and keep the backend's answer. An `order-stale`
 * answer carries the current list, which replaces ours; any other failure
 * puts the previous order back.
 */
function* setOrder(action: ReturnType<typeof machineOrderSetRequested>): SagaGenerator<void> {
  const state = store.state.remoteMachines;
  if (!state.machineOrder || !state.order || state.orderSaving) return;
  const [keys] = action.payload;
  const previous = state.order;
  const rows = new Map(previous.map((row) => [machineOrderId(row), row]));
  const optimistic = keys.flatMap((key) => {
    const row = rows.get(machineOrderId(key));
    return row ? [row] : [];
  });
  const shown = optimistic.length === previous.length ? optimistic : previous;
  const saveId = crypto.randomUUID();
  const started = connectionScope();
  yield* put(machineOrderSaveStarted(saveId, shown));
  let next: MachineOrderRow[] | null = null;
  let stale = false;
  try {
    const result = yield* call(backendRequest<{ order?: unknown }>, 'remoteMachines.setOrder', {
      order: keys,
    });
    next = parseMachineOrder(result?.order);
  } catch (error) {
    next = staleOrder(error);
    stale = next !== null;
  }
  // A new connection reset the state (`backendReconnected`) and reads the list again.
  if (started !== connectionScope() || store.state.remoteMachines.orderSaving !== saveId) {
    yield* put(machineOrderSaveSettled(saveId));
    return;
  }
  if (next) {
    yield* put(machineOrderSaveSettled(saveId, next));
    if (stale) yield* call(notify.info, m.remoteMachines_order_stale_info());
    return;
  }
  // Put the previous order back unless a live event already replaced ours.
  const current = store.state.remoteMachines.order;
  yield* put(machineOrderSaveSettled(saveId, current === shown ? previous : undefined));
  yield* call(notify.error, m.remoteMachines_order_saveFailed_error());
}

/**
 * Owner change of where new agents start: show the choice at once, send it
 * (`remoteMachines.setStrategy`) and keep the backend's answer, list
 * included. After a failure it shows the strategy the backend reports, or
 * the previous one when that can't be read.
 */
function* setStrategy(action: ReturnType<typeof machineStrategySetRequested>): SagaGenerator<void> {
  const state = store.state.remoteMachines;
  const [strategy] = action.payload;
  if (!state.machineStrategy || !state.strategy || state.strategySaving) return;
  if (state.strategy === strategy) return;
  const previous = state.strategy;
  const saveId = crypto.randomUUID();
  const started = connectionScope();
  yield* put(machineStrategySaveStarted(saveId, strategy));
  let saved: MachineStrategy | null = null;
  let order: MachineOrderRow[] | null = null;
  try {
    const result = yield* call(
      backendRequest<{ order?: unknown; strategy?: unknown }>,
      'remoteMachines.setStrategy',
      { strategy },
    );
    saved = parseMachineStrategy(result?.strategy);
    order = parseMachineOrder(result?.order);
  } catch {
    saved = null;
  }
  // A new connection reset the state (`backendReconnected`) and reads it again.
  if (started !== connectionScope() || store.state.remoteMachines.strategySaving !== saveId) {
    yield* put(machineStrategySaveSettled(saveId));
    return;
  }
  if (saved) {
    yield* put(machineStrategySaveSettled(saveId, saved));
    if (order) yield* put(machineOrderLoaded(order, saved));
    return;
  }
  // Show what the backend saved: a live event may have confirmed the same value
  // meanwhile, which the shown string alone can't tell. Unreadable: the previous one.
  const current = yield* call(readMachineOrder);
  if (started !== connectionScope() || store.state.remoteMachines.strategySaving !== saveId) {
    yield* put(machineStrategySaveSettled(saveId));
    return;
  }
  yield* put(machineStrategySaveSettled(saveId, current.strategy ?? previous));
  if (current.order) yield* put(machineOrderLoaded(current.order, current.strategy));
  yield* call(notify.error, m.remoteMachines_strategy_saveFailed_error());
}

/**
 * Owner change of one runner's placement role (`remoteMachines.setRole`): show
 * the new role optimistically, keep the backend's answer (or reload on
 * `order-stale`), and on failure reload authoritative state from the backend
 * (falling back to restoring only this row's previous role when unreadable).
 */
function* setRole(action: ReturnType<typeof machineRoleSetRequested>): SagaGenerator<void> {
  const state = store.state.remoteMachines;
  if (!state.machineRoles || !state.order) return;
  const [row, role] = action.payload;
  const rowId = machineOrderId(row);
  if (state.roleSaving[rowId]) return;
  const previous = state.order;
  const target = previous.find((entry) => machineOrderId(entry) === rowId);
  if (!target || target.role === role) return;
  const previousRole = target.role;
  const shown = previous.map((entry) =>
    machineOrderId(entry) === rowId ? { ...entry, role } : entry,
  );
  const saveId = crypto.randomUUID();
  const started = connectionScope();
  yield* put(machineRoleSaveStarted(rowId, saveId, shown));
  let next: MachineOrderRow[] | null = null;
  let savedStrategy: MachineStrategy | null = null;
  let stale = false;
  try {
    const result = yield* call(
      backendRequest<{ order?: unknown; strategy?: unknown }>,
      'remoteMachines.setRole',
      { row, role },
    );
    next = parseMachineOrder(result?.order);
    savedStrategy = parseMachineStrategy(result?.strategy);
  } catch (error) {
    next = staleOrder(error);
    stale = next !== null;
  }
  if (started !== connectionScope() || store.state.remoteMachines.roleSaving[rowId] !== saveId) {
    yield* put(machineRoleSaveSettled(rowId, saveId));
    return;
  }
  if (next) {
    yield* put(machineRoleSaveSettled(rowId, saveId, next));
    if (savedStrategy) yield* put(machineOrderLoaded(next, savedStrategy));
    if (stale) yield* call(notify.info, m.remoteMachines_order_stale_info());
    return;
  }
  const fresh = yield* call(readMachineOrder);
  if (started !== connectionScope() || store.state.remoteMachines.roleSaving[rowId] !== saveId) {
    yield* put(machineRoleSaveSettled(rowId, saveId));
    return;
  }
  if (fresh.order) {
    yield* put(machineRoleSaveSettled(rowId, saveId, fresh.order));
    if (fresh.strategy) yield* put(machineOrderLoaded(fresh.order, fresh.strategy));
  } else {
    const current = store.state.remoteMachines.order;
    const restored = current?.map((entry) =>
      machineOrderId(entry) === rowId
        ? previousRole !== undefined
          ? { ...entry, role: previousRole }
          : (({ role: _omitted, ...rest }) => rest)(entry)
        : entry,
    );
    yield* put(machineRoleSaveSettled(rowId, saveId, restored));
  }
  yield* call(notify.error, m.remoteMachines_role_saveFailed_error());
}

type OrderMutationAction =
  | ReturnType<typeof machineOrderSetRequested>
  | ReturnType<typeof machineRoleSetRequested>
  | ReturnType<typeof machineStrategySetRequested>;

interface QueuedOrderMutation {
  action: OrderMutationAction;
  scope: string;
}

/**
 * Serialize order, role, and strategy writes so concurrent mutations never
 * snapshot another row's unsaved optimistic state or clobber each other out of
 * order. Each queued mutation captures the connection scope active at dispatch
 * and is discarded if the connection changes before it runs; overlapping
 * duplicate saves of the same order/strategy/row are dropped immediately.
 */
function* watchOrderMutations(): SagaGenerator<void> {
  const queue = channel<QueuedOrderMutation>(buffers.expanding());
  let orderQueuedScope: string | null = null;
  let strategyQueuedScope: string | null = null;
  const roleQueuedScope = new Map<string, string>();

  function* enqueue(action: OrderMutationAction): SagaGenerator<void> {
    const scope = connectionScope();
    if (action.type === machineOrderSetRequested.type) {
      if (store.state.remoteMachines.orderSaving !== null || orderQueuedScope === scope) return;
      orderQueuedScope = scope;
    } else if (action.type === machineStrategySetRequested.type) {
      if (store.state.remoteMachines.strategySaving !== null || strategyQueuedScope === scope)
        return;
      strategyQueuedScope = scope;
    } else if (action.type === machineRoleSetRequested.type) {
      const [row] = (action as ReturnType<typeof machineRoleSetRequested>).payload;
      const rowId = machineOrderId(row);
      if (store.state.remoteMachines.roleSaving[rowId] || roleQueuedScope.get(rowId) === scope)
        return;
      roleQueuedScope.set(rowId, scope);
    }
    queue.put({ action, scope });
  }

  yield* takeEvery(
    [machineOrderSetRequested, machineRoleSetRequested, machineStrategySetRequested],
    enqueue,
  );

  try {
    while (true) {
      const { action, scope } = yield* take(queue);
      if (action.type === machineOrderSetRequested.type) {
        if (orderQueuedScope === scope) orderQueuedScope = null;
        if (scope !== connectionScope()) continue;
        yield* race({
          work: call(setOrder, action as ReturnType<typeof machineOrderSetRequested>),
          reconnected: take(backendReconnected),
        });
      } else if (action.type === machineRoleSetRequested.type) {
        const roleAction = action as ReturnType<typeof machineRoleSetRequested>;
        const rowId = machineOrderId(roleAction.payload[0]);
        if (roleQueuedScope.get(rowId) === scope) roleQueuedScope.delete(rowId);
        if (scope !== connectionScope()) continue;
        yield* race({
          work: call(setRole, roleAction),
          reconnected: take(backendReconnected),
        });
      } else if (action.type === machineStrategySetRequested.type) {
        if (strategyQueuedScope === scope) strategyQueuedScope = null;
        if (scope !== connectionScope()) continue;
        yield* race({
          work: call(setStrategy, action as ReturnType<typeof machineStrategySetRequested>),
          reconnected: take(backendReconnected),
        });
      }
    }
  } finally {
    queue.close();
  }
}

/** A runner the backend removed because it is now an orchestrator: say so once. */
function* announceRemoval(action: ReturnType<typeof remoteMachineRemoved>): SagaGenerator<void> {
  const [, removal] = action.payload;
  if (removal?.reason !== 'orchestrator') return;
  yield* call(notify.info, m.remoteMachines_removed_orchestrator_info({ machine: removal.name }));
}

function* previewTransfer(
  action: ReturnType<typeof machineTransferPreviewRequested>,
): SagaGenerator<void> {
  const [request] = action.payload;
  let result: MachineTransferPreviewResult;
  try {
    result = (yield* call(
      [bridge(), 'invoke'],
      IPC_CHANNELS.REMOTE_MACHINES.TRANSFER_PREVIEW,
      request,
    )) as MachineTransferPreviewResult;
  } catch {
    result = { success: false, code: 'failed' };
  }
  yield* put(machineTransferPreviewSettled(result));
}

function* runTransfer(action: ReturnType<typeof machineTransferRunRequested>): SagaGenerator<void> {
  const [request] = action.payload;
  let result: MachineTransferRunResult;
  try {
    result = (yield* call(
      [bridge(), 'invoke'],
      IPC_CHANNELS.REMOTE_MACHINES.TRANSFER_RUN,
      request,
    )) as MachineTransferRunResult;
  } catch {
    result = { success: false, code: 'failed' };
  }
  yield* put(machineTransferRunSettled(result));
}

export function* remoteMachinesSaga(): SagaGenerator<void> {
  snapshotGeneration = null;
  yield* takeLatest([remoteMachinesRefreshRequested, backendReconnected], refresh);
  yield* takeLatest(principalReceived, refreshOnPrincipal);
  yield* takeEvery(remoteMachineExposeRequested, expose);
  yield* takeEvery(remoteMachineUnexposeRequested, unexpose);
  yield* takeEvery(executorRevokeRequested, revokeExecutor);
  yield* takeEvery(remoteMachineRefreshRequested, refreshMachine);
  yield* takeEvery(remoteMachineRemoved, announceRemoval);
  yield* fork(watchOrderMutations);
  yield* takeLatest(machineTransferPreviewRequested, previewTransfer);
  yield* takeLatest(machineTransferRunRequested, runTransfer);
}
