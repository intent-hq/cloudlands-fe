/**
 * The machine strategy on the wire (PROTOCOL `methods/nodes.md` → "Machine
 * strategy"): `strategy` is read from `remoteMachines.order` only with exact
 * `machineStrategy: 1` beside `machineOrder: 1`; an owner change goes to
 * `remoteMachines.setStrategy { strategy }` and keeps the backend's answer,
 * or puts the previous strategy back after a failure; the
 * `remoteMachine:changed { order, strategy }` event updates both.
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
import { setLabsRemoteAgentsEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import { routeDaemonEventsNotification } from '$features/events/daemon-events-bridge.client';
import { remoteMachinesSaga } from './remote-machines-saga';
import {
  machineOrderLoaded,
  machineStrategySetRequested,
  remoteMachinesRefreshRequested,
} from './remote-machines-slice';
import { selectMachineStrategy } from './remote-machines-selectors';

const ORDER: MachineOrderRow[] = [
  { kind: 'local', name: 'build-host' },
  { kind: 'machine', nodeId: 'd-mac', name: 'Studio Mac' },
];
const BOTH = { remoteMachines: 1, machineOrder: 1, machineStrategy: 1 };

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
    strategy: 'order',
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

const strategyEvent = (data: Record<string, unknown>) =>
  routeDaemonEventsNotification('events.event', {
    event: { type: 'remoteMachine:changed', data },
  });

beforeEach(() => {
  store.init();
  store.dispatch(backendReconnected());
  store.dispatch(setLabsRemoteAgentsEnabled(true));
  (window as unknown as { electronAPI: unknown }).electronAPI = { invoke: vi.fn() };
});

afterEach(() => {
  task?.cancel();
  resetMockBackend();
  vi.clearAllMocks();
});

describe('strategy from remoteMachines.order', () => {
  it('reads it with exact machineStrategy: 1', async () => {
    await loaded(BOTH, { order: ORDER, strategy: 'leastBusy' });
    expect(store.state.remoteMachines.machineStrategy).toBe(true);
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
    expect(selectMachineStrategy.select(store.state)).toBe('leastBusy');
  });

  it.each([{ machineStrategy: 2 }, { machineStrategy: '1' }, { machineStrategy: true }, {}])(
    'ignores it otherwise (%o)',
    async (flag) => {
      await loaded(
        { remoteMachines: 1, machineOrder: 1, ...flag },
        {
          order: ORDER,
          strategy: 'leastBusy',
        },
      );
      expect(store.state.remoteMachines.machineStrategy).toBe(false);
      expect(store.state.remoteMachines.strategy).toBeNull();
      expect(selectMachineStrategy.select(store.state)).toBeNull();
    },
  );

  it('needs machineOrder: 1 beside it', async () => {
    const mock = await loaded({ remoteMachines: 1, machineStrategy: 1 });
    expect(mock.requests.map((r) => r.method)).not.toContain('remoteMachines.order');
    expect(store.state.remoteMachines.machineStrategy).toBe(false);
  });

  it('hides the picker for a value this client cannot read', async () => {
    await loaded(BOTH, { order: ORDER, strategy: 'roundRobin' });
    expect(store.state.remoteMachines.order).toEqual(ORDER);
    expect(selectMachineStrategy.select(store.state)).toBeNull();
  });
});

describe('remoteMachines.setStrategy', () => {
  it('sends the strategy, shows it at once and keeps the reply with its list', async () => {
    const mock = await loaded(BOTH);
    let resolve!: (value: unknown) => void;
    mock.onRequest('remoteMachines.setStrategy', () => new Promise((done) => (resolve = done)));
    dispatch(machineStrategySetRequested('leastBusy'));

    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).not.toBeNull());
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
    expect(mock.requests.find((r) => r.method === 'remoteMachines.setStrategy')?.params).toEqual({
      strategy: 'leastBusy',
    });
    const reply = [ORDER[0], { ...ORDER[1], name: 'Renamed Mac' }];
    resolve({ order: reply, strategy: 'leastBusy' });
    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).toBeNull());
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
    expect(store.state.remoteMachines.order).toEqual(reply);
    expect(ui.error).not.toHaveBeenCalled();
  });

  it('puts the previous strategy back and says so after a failure', async () => {
    const mock = await loaded(BOTH);
    mock.onRequest('remoteMachines.setStrategy', () => {
      throw new BackendError({ code: 'FORBIDDEN', message: 'owner only', rpcCode: -32003 });
    });
    dispatch(machineStrategySetRequested('leastBusy'));

    await vi.waitFor(() => expect(ui.error).toHaveBeenCalledTimes(1));
    expect(store.state.remoteMachines.strategy).toBe('order');
    expect(store.state.remoteMachines.strategySaving).toBeNull();
  });

  it('shows the strategy the backend reports after a failure', async () => {
    const mock = await loaded(BOTH, { order: ORDER, strategy: 'leastBusy' });
    let reject!: (error: unknown) => void;
    mock.onRequest('remoteMachines.setStrategy', () => new Promise((_, fail) => (reject = fail)));
    dispatch(machineStrategySetRequested('order'));
    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).not.toBeNull());

    // Another owner client saved `order` meanwhile; its event lands before our failure.
    mock.onRequest('remoteMachines.order', () => ({ order: ORDER, strategy: 'order' }));
    store.dispatch(machineOrderLoaded(ORDER, 'order'));
    reject(new BackendError({ code: 'UNAVAILABLE', message: 'down', rpcCode: -32000 }));

    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).toBeNull());
    expect(store.state.remoteMachines.strategy).toBe('order');
    expect(ui.error).toHaveBeenCalledTimes(1);
  });

  it('falls back to the previous strategy when the backend cannot be read either', async () => {
    const mock = await loaded(BOTH);
    const down = () => {
      throw new BackendError({ code: 'UNAVAILABLE', message: 'down', rpcCode: -32000 });
    };
    mock.onRequest('remoteMachines.setStrategy', down);
    mock.onRequest('remoteMachines.order', down);
    dispatch(machineStrategySetRequested('leastBusy'));

    await vi.waitFor(() => expect(ui.error).toHaveBeenCalledTimes(1));
    expect(store.state.remoteMachines.strategy).toBe('order');
    expect(store.state.remoteMachines.order).toEqual(ORDER);
  });

  it('sends nothing for the strategy already saved', async () => {
    const mock = await loaded(BOTH);
    dispatch(machineStrategySetRequested('order'));
    await Promise.resolve();
    expect(mock.requests.map((r) => r.method)).not.toContain('remoteMachines.setStrategy');
  });

  it('sends nothing to a backend without machineStrategy: 1', async () => {
    const mock = await loaded({ remoteMachines: 1, machineOrder: 1 });
    dispatch(machineStrategySetRequested('leastBusy'));
    await Promise.resolve();
    expect(mock.requests.map((r) => r.method)).not.toContain('remoteMachines.setStrategy');
    expect(store.state.remoteMachines.strategy).toBeNull();
  });

  it('clears the in-flight mark when the connection changes mid-save', async () => {
    const mock = await loaded(BOTH);
    let resolve!: (value: unknown) => void;
    mock.onRequest('remoteMachines.setStrategy', () => new Promise((done) => (resolve = done)));
    dispatch(machineStrategySetRequested('leastBusy'));
    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).not.toBeNull());

    store.dispatch(backendReconnected());
    resolve({ order: ORDER, strategy: 'leastBusy' });
    await vi.waitFor(() => expect(store.state.remoteMachines.strategySaving).toBeNull());
    // The new connection reads everything again; the stale answer is not applied.
    expect(store.state.remoteMachines.strategy).toBeNull();
  });
});

describe('remoteMachine:changed { order, strategy }', () => {
  it('updates the list and the strategy together', async () => {
    await loaded(BOTH);
    const order = [ORDER[1], ORDER[0]];
    strategyEvent({ order, strategy: 'leastBusy' });
    expect(store.state.remoteMachines.order).toEqual(order);
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
  });

  it('keeps the strategy when the event has none or an unknown one', async () => {
    await loaded(BOTH, { order: ORDER, strategy: 'leastBusy' });
    strategyEvent({ order: [ORDER[1], ORDER[0]] });
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
    strategyEvent({ order: ORDER, strategy: 'roundRobin' });
    expect(store.state.remoteMachines.strategy).toBe('leastBusy');
  });

  it('ignores the strategy without machineStrategy: 1', async () => {
    await loaded({ remoteMachines: 1, machineOrder: 1 });
    strategyEvent({ order: ORDER, strategy: 'leastBusy' });
    expect(store.state.remoteMachines.order).toEqual(ORDER);
    expect(store.state.remoteMachines.strategy).toBeNull();
  });
});
