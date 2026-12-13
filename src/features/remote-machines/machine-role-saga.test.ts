/**
 * Per-runner roles on the wire (PROTOCOL `methods/nodes.md` → "Machine roles"):
 * `role` is parsed on each `MachineOrderRow` and role controls are enabled only
 * with exact `machineRoles: 1` beside `machineStrategy: 1` and `machineOrder: 1`.
 * Owner changes send `remoteMachines.setRole { row, role }` with an optimistic
 * update, apply the backend's answer (or reload on `order-stale`), and roll back
 * with an error toast on failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel, type Task } from 'redux-saga';
vi.mock(
  '$lib/client/live/backend-transport',
  async () => (await import('../../test/mocks/backend-transport.mock')).mockBackendTransportModule,
);
const ui = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: ui }));
vi.mock('$lib/components/patterns/confirm', () => ({ confirm: vi.fn(async () => true) }));
import {
  BackendError,
  installMockBackend,
  resetMockBackend,
} from '../../test/mocks/backend-transport.mock';
import type { MachineOrderRow } from '$shared/types/remote-machines';
import { store } from '$store/renderer/store';
import { connectionStatusChanged } from '$store/renderer/slices/daemon-health/daemon-health-slice';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import { routeDaemonEventsNotification } from '$features/events/daemon-events-bridge.client';
import { remoteMachinesSaga } from './remote-machines-saga';
import {
  machineRoleSetRequested,
  machineStrategySetRequested,
  remoteMachinesRefreshRequested,
} from './remote-machines-slice';
import { selectMachineRolesVisible } from './remote-machines-selectors';

const ORDER: MachineOrderRow[] = [
  { kind: 'local', name: 'build-host', role: 'auto' },
  { kind: 'machine', nodeId: 'd-mac', name: 'Studio Mac', role: 'auto' },
  { kind: 'cloud', cloudMachineId: 'e2b', name: 'E2B', role: 'overflow' },
];
const ALL = { remoteMachines: 1, machineOrder: 1, machineStrategy: 1, machineRoles: 1 };

let task: Task;
let channel: ReturnType<typeof stdChannel>;

function start() {
  channel = stdChannel();
  task = runSaga(
    {
      channel,
      getState: () => store.state,
      dispatch: (action: unknown) => store.dispatch(action as Parameters<typeof store.dispatch>[0]),
    },
    remoteMachinesSaga,
  );
}

function dispatch(action: { type: string }) {
  store.dispatch(action as Parameters<typeof store.dispatch>[0]);
  channel.put(action);
}

async function loaded(
  capabilities: Record<string, unknown>,
  orderReply: unknown = {
    order: ORDER,
    strategy: 'leastBusy',
  },
) {
  const mock = installMockBackend();
  mock.onRequest('client.hello', () => ({ server: { capabilities } }));
  mock.onRequest('remoteMachines.list', () => ({ machines: [] }));
  mock.onRequest('remoteMachines.order', () => orderReply);
  mock.onRequest('executor.list', () => ({ backends: [] }));
  start();
  dispatch(remoteMachinesRefreshRequested());
  await vi.waitFor(() => expect(store.state.remoteMachines.supported).toBe(true));
  return mock;
}

const orderEvent = (data: Record<string, unknown>) =>
  routeDaemonEventsNotification('events.event', {
    event: { type: 'remoteMachine:changed', data },
  });

describe('machine roles saga', () => {
  beforeEach(() => {
    store.init();
    store.dispatch(backendReconnected());
    (window as unknown as { electronAPI: unknown }).electronAPI = { invoke: vi.fn() };
    vi.clearAllMocks();
  });

  afterEach(() => {
    task?.cancel();
    resetMockBackend();
  });

  it('enables roles only with exact machineRoles: 1 beside machineStrategy: 1 and machineOrder: 1', async () => {
    await loaded(ALL);
    expect(store.state.remoteMachines.machineRoles).toBe(true);
    expect(selectMachineRolesVisible.select(store.state)).toBe(true);
    expect(store.state.remoteMachines.order?.map((r) => r.role)).toEqual([
      'auto',
      'auto',
      'overflow',
    ]);
  });

  it.each([
    { remoteMachines: 1, machineOrder: 1, machineStrategy: 1 },
    { remoteMachines: 1, machineOrder: 1, machineStrategy: 1, machineRoles: 2 },
    { remoteMachines: 1, machineOrder: 1, machineStrategy: 0, machineRoles: 1 },
    { remoteMachines: 1, machineOrder: 0, machineStrategy: 1, machineRoles: 1 },
  ])('keeps roles hidden for capabilities %o', async (capabilities) => {
    await loaded(capabilities);
    expect(store.state.remoteMachines.machineRoles).toBe(false);
    expect(selectMachineRolesVisible.select(store.state)).toBe(false);
  });

  it('optimistically updates the row role and sends remoteMachines.setRole', async () => {
    const mock = await loaded(ALL);
    const updated: MachineOrderRow[] = [ORDER[0], { ...ORDER[1], role: 'onRequest' }, ORDER[2]];
    let resolveSave!: (reply: unknown) => void;
    mock.onRequest(
      'remoteMachines.setRole',
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));

    await vi.waitFor(() => expect(store.state.remoteMachines.order?.[1].role).toBe('onRequest'));
    expect(store.state.remoteMachines.roleSaving['machine:d-mac']).toBeTruthy();
    expect(mock.requests.find((r) => r.method === 'remoteMachines.setRole')?.params).toEqual({
      row: { kind: 'machine', nodeId: 'd-mac' },
      role: 'onRequest',
    });

    resolveSave({ order: updated, strategy: 'leastBusy' });
    await vi.waitFor(() =>
      expect(store.state.remoteMachines.roleSaving['machine:d-mac']).toBeUndefined(),
    );
    expect(store.state.remoteMachines.order?.[1].role).toBe('onRequest');
    expect(ui.error).not.toHaveBeenCalled();
  });

  it('reloads the list and notifies on order-stale', async () => {
    const mock = await loaded(ALL);
    const latest: MachineOrderRow[] = [ORDER[0], ORDER[2]];
    mock.onRequest('remoteMachines.setRole', () => {
      throw new BackendError({
        code: 'INVALID_PARAMS',
        message: 'order is stale',
        rpcCode: -32602,
        data: { code: 'order-stale', order: latest },
      });
    });

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));

    await vi.waitFor(() => expect(store.state.remoteMachines.order).toEqual(latest));
    expect(store.state.remoteMachines.roleSaving['machine:d-mac']).toBeUndefined();
    expect(ui.info).toHaveBeenCalledTimes(1);
    expect(ui.error).not.toHaveBeenCalled();
  });

  it('rolls back the row role and shows an error toast on failure', async () => {
    const mock = await loaded(ALL);
    mock.onRequest('remoteMachines.setRole', () => {
      throw new BackendError({ code: 'FORBIDDEN', message: 'owner only', rpcCode: -32003 });
    });

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));

    await vi.waitFor(() => expect(ui.error).toHaveBeenCalledTimes(1));
    expect(store.state.remoteMachines.order?.[1].role).toBe('auto');
    expect(store.state.remoteMachines.roleSaving['machine:d-mac']).toBeUndefined();
  });

  it('rolls back both rows cleanly when overlapping two-row saves both fail', async () => {
    const mock = await loaded(ALL);
    const pending: Array<{ reject: (err: Error) => void }> = [];
    mock.onRequest(
      'remoteMachines.setRole',
      () =>
        new Promise((_, reject) => {
          pending.push({ reject });
        }),
    );
    // Simulate order reload also failing so per-row local fallback is exercised.
    mock.onRequest('remoteMachines.order', () => {
      throw new BackendError({ code: 'UNAVAILABLE', message: 'offline', rpcCode: -32000 });
    });

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));
    dispatch(machineRoleSetRequested({ kind: 'cloud', cloudMachineId: 'e2b' }, 'auto'));

    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(store.state.remoteMachines.order?.[1].role).toBe('onRequest');

    pending[0].reject(new BackendError({ code: 'INTERNAL', message: 'fail A', rpcCode: -32000 }));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    // Row A was already rolled back before Row B started.
    expect(store.state.remoteMachines.order?.[1].role).toBe('auto');
    expect(store.state.remoteMachines.order?.[2].role).toBe('auto');

    pending[1].reject(new BackendError({ code: 'INTERNAL', message: 'fail B', rpcCode: -32000 }));
    await vi.waitFor(() => expect(ui.error).toHaveBeenCalledTimes(2));
    expect(store.state.remoteMachines.order?.map((r) => r.role)).toEqual([
      'auto',
      'auto',
      'overflow',
    ]);
    expect(store.state.remoteMachines.roleSaving).toEqual({});
  });

  it('serializes overlapping two-row saves so neither clobbers the other on success', async () => {
    const mock = await loaded(ALL);
    const pending: Array<{ resolve: (reply: unknown) => void }> = [];
    mock.onRequest(
      'remoteMachines.setRole',
      () =>
        new Promise((resolve) => {
          pending.push({ resolve });
        }),
    );

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));
    dispatch(machineRoleSetRequested({ kind: 'cloud', cloudMachineId: 'e2b' }, 'auto'));

    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const afterA: MachineOrderRow[] = [ORDER[0], { ...ORDER[1], role: 'onRequest' }, ORDER[2]];
    pending[0].resolve({ order: afterA, strategy: 'leastBusy' });

    await vi.waitFor(() => expect(pending).toHaveLength(2));
    const afterB: MachineOrderRow[] = [
      ORDER[0],
      { ...ORDER[1], role: 'onRequest' },
      { ...ORDER[2], role: 'auto' },
    ];
    pending[1].resolve({ order: afterB, strategy: 'leastBusy' });

    await vi.waitFor(() => expect(store.state.remoteMachines.roleSaving).toEqual({}));
    expect(store.state.remoteMachines.order?.map((r) => r.role)).toEqual([
      'auto',
      'onRequest',
      'auto',
    ]);
  });

  it('discards buffered mutations after backendReconnected loads another host', async () => {
    const mock = await loaded(ALL);
    const pending: Array<{ resolve: (reply: unknown) => void }> = [];
    mock.onRequest(
      'remoteMachines.setRole',
      () =>
        new Promise((resolve) => {
          pending.push({ resolve });
        }),
    );
    mock.onRequest('remoteMachines.setStrategy', () => ({ order: ORDER, strategy: 'order' }));

    // First edit is in flight; local role and strategy edits are buffered behind it.
    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));
    dispatch(machineRoleSetRequested({ kind: 'local' }, 'onRequest'));
    dispatch(machineStrategySetRequested('order'));
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    // Switch to another backend while the first write has not settled yet.
    const hostBOrder: MachineOrderRow[] = [{ kind: 'local', name: 'host-b', role: 'auto' }];
    mock.onRequest('remoteMachines.order', () => ({ order: hostBOrder, strategy: 'leastBusy' }));
    dispatch(backendReconnected());
    await vi.waitFor(() => expect(store.state.remoteMachines.order).toEqual(hostBOrder));

    // Even after the old RPC settles, none of Host A's buffered edits run against Host B.
    pending[0].resolve({ order: ORDER, strategy: 'leastBusy' });
    await Promise.resolve();
    expect(mock.requests.filter((r) => r.method === 'remoteMachines.setRole')).toHaveLength(1);
    expect(mock.requests.filter((r) => r.method === 'remoteMachines.setStrategy')).toHaveLength(0);
    expect(store.state.remoteMachines.order).toEqual(hostBOrder);
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');

    // A fresh edit on Host B executes normally.
    const hostBUpdated: MachineOrderRow[] = [{ kind: 'local', name: 'host-b', role: 'onRequest' }];
    mock.onRequest('remoteMachines.setRole', () => ({
      order: hostBUpdated,
      strategy: 'leastBusy',
    }));
    dispatch(machineRoleSetRequested({ kind: 'local' }, 'onRequest'));
    await vi.waitFor(() => expect(store.state.remoteMachines.order).toEqual(hostBUpdated));
  });

  it('discards buffered mutations when connection generation changes mid-save', async () => {
    const mock = await loaded(ALL);
    const pending: Array<{ resolve: (reply: unknown) => void }> = [];
    mock.onRequest(
      'remoteMachines.setRole',
      () =>
        new Promise((resolve) => {
          pending.push({ resolve });
        }),
    );
    mock.onRequest('remoteMachines.setStrategy', () => ({ order: ORDER, strategy: 'order' }));

    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));
    dispatch(machineRoleSetRequested({ kind: 'local' }, 'onRequest'));
    dispatch(machineStrategySetRequested('order'));
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    store.dispatch(connectionStatusChanged('disconnected'));
    store.dispatch(connectionStatusChanged('connected'));
    pending[0].resolve({ order: ORDER, strategy: 'leastBusy' });

    await vi.waitFor(() => expect(store.state.remoteMachines.roleSaving).toEqual({}));
    expect(mock.requests.filter((r) => r.method === 'remoteMachines.setRole')).toHaveLength(1);
    expect(mock.requests.filter((r) => r.method === 'remoteMachines.setStrategy')).toHaveLength(0);
  });

  it('updates row roles from live remoteMachine:changed events', async () => {
    await loaded(ALL);
    const next: MachineOrderRow[] = [
      ORDER[0],
      { ...ORDER[1], role: 'onRequest' },
      { ...ORDER[2], role: 'auto' },
    ];
    orderEvent({ order: next, strategy: 'leastBusy' });
    expect(store.state.remoteMachines.order?.map((r) => r.role)).toEqual([
      'auto',
      'onRequest',
      'auto',
    ]);
  });

  it('ignores role requests when machineRoles is unsupported', async () => {
    const mock = await loaded({ remoteMachines: 1, machineOrder: 1, machineStrategy: 1 });
    dispatch(machineRoleSetRequested({ kind: 'machine', nodeId: 'd-mac' }, 'onRequest'));
    expect(mock.requests.filter((r) => r.method === 'remoteMachines.setRole')).toEqual([]);
  });
});
