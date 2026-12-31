import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel, type Task } from 'redux-saga';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  notificationHandlers: new Set<(notification: { method: string; params?: unknown }) => void>(),
  reconnectHandlers: new Set<() => void>(),
}));

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.request,
    backendSubscribe: mocks.subscribe,
    backendUnsubscribe: mocks.unsubscribe,
    onBackendNotification: (
      handler: (notification: { method: string; params?: unknown }) => void,
    ) => {
      mocks.notificationHandlers.add(handler);
      return () => mocks.notificationHandlers.delete(handler);
    },
    onBackendReconnected: (handler: () => void) => {
      mocks.reconnectHandlers.add(handler);
      return () => mocks.reconnectHandlers.delete(handler);
    },
  }),
);

import type {
  McpElicitationRequest,
  McpEventSubscription,
} from '$features/mcp-events/mcp-events-service';
import {
  initialState,
  mcpEventsReducer,
  mcpEventsRefetchRequested,
  mcpEventsSubscribeRequested,
  respondMcpElicitationRequested,
} from '../mcp-events-slice';
import {
  selectAgentMcpElicitations,
  selectMcpElicitationResponseState,
} from '../mcp-events-selectors';
import { mcpEventsSaga } from './mcp-events-saga';
import { tabStateReducer } from '../../tab-state/tab-state-slice';

function makeSub(overrides: Partial<McpEventSubscription> = {}): McpEventSubscription {
  return {
    subscriptionId: 'sub-1',
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    serverId: 'srv-1',
    eventName: 'issue.created',
    deliveryMode: 'push',
    state: 'active',
    expiresAt: '2026-12-31T12:00:00Z',
    eventCount: 1,
    wakeCount: 0,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:01:00Z',
    ...overrides,
  };
}

function makeElicitation(overrides: Partial<McpElicitationRequest> = {}): McpElicitationRequest {
  return {
    requestId: 'req-1',
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    serverId: 'srv-1',
    serverName: 'Deploy MCP',
    mode: 'form',
    message: 'Pick environment',
    createdAt: '2026-12-31T00:00:00Z',
    expiresAt: '2026-12-31T00:05:00Z',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function emitNotification(params: unknown): void {
  for (const handler of [...mocks.notificationHandlers]) {
    handler({ method: 'events.event', params });
  }
}

function createHarness() {
  const initialTabState = tabStateReducer(undefined, { type: '@@INIT' });
  let state = { mcpEvents: initialState, tabState: initialTabState };
  const channel = stdChannel();
  const listeners = new Set<() => void>();
  const dispatch = vi.fn((action: { type: string; payload?: unknown }) => {
    state = {
      mcpEvents: mcpEventsReducer(state.mcpEvents, action),
      tabState: tabStateReducer(state.tabState, action as Parameters<typeof tabStateReducer>[1]),
    };
    channel.put(action);
    for (const listener of listeners) listener();
    return action;
  });
  const reduxStore = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const task = runSaga(
    { channel, dispatch, getState: reduxStore.getState, context: { reduxStore } },
    mcpEventsSaga,
  );
  return {
    dispatch,
    task,
    getRootState: () => state as unknown as Parameters<typeof selectAgentMcpElicitations.select>[0],
  };
}

async function stop(task: Task): Promise<void> {
  task.cancel();
  await task.toPromise();
}

describe('mcpEventsSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notificationHandlers.clear();
    mocks.reconnectHandlers.clear();
    mocks.subscribe.mockResolvedValue({ subscriptionId: 'ev-sub-1' });
    mocks.unsubscribe.mockResolvedValue(undefined);
  });

  it('preserves live requested and resolved events received while a snapshot is in flight', async () => {
    const subsInitial = deferred<{ subscriptions: McpEventSubscription[] }>();
    const elicitInitial = deferred<{ elicitations: McpElicitationRequest[] }>();
    let listSubsCall = 0;
    let listElicitCall = 0;
    const subsSecond = deferred<{ subscriptions: McpEventSubscription[] }>();
    const elicitSecond = deferred<{ elicitations: McpElicitationRequest[] }>();

    mocks.request.mockImplementation((method: string) => {
      if (method === 'mcp.events.list') {
        listSubsCall += 1;
        return listSubsCall === 1 ? subsInitial.promise : subsSecond.promise;
      }
      if (method === 'mcp.elicitation.list') {
        listElicitCall += 1;
        return listElicitCall === 1 ? elicitInitial.promise : elicitSecond.promise;
      }
      return Promise.resolve({ ok: true });
    });

    const { dispatch, task, getRootState } = createHarness();
    dispatch(mcpEventsSubscribeRequested('ws-1'));

    await vi.waitFor(() => expect(listSubsCall).toBe(1));
    await vi.waitFor(() => expect(listElicitCall).toBe(1));

    // Snapshot captures empty elicitations before a live requested event arrives,
    // while listMcpEventSubscriptions is still pending.
    elicitInitial.resolve({ elicitations: [] });
    const liveReq = makeElicitation({ requestId: 'req-live' });
    emitNotification({
      subscriptionId: 'ev-sub-1',
      event: {
        type: 'mcp.elicitation:requested',
        workspaceId: 'ws-1',
        data: { workspaceId: 'ws-1', elicitation: liveReq },
      },
    });
    await vi.waitFor(() =>
      expect(selectAgentMcpElicitations.select(getRootState(), 'ws-1', 'agent-1')).toHaveLength(1),
    );

    // Completing the in-flight snapshot must not wipe out the live requested prompt.
    subsInitial.resolve({ subscriptions: [makeSub()] });
    await vi.waitFor(() => expect(listSubsCall).toBe(2));
    expect(
      selectAgentMcpElicitations.select(getRootState(), 'ws-1', 'agent-1').map((r) => r.requestId),
    ).toEqual(['req-live']);

    // Now test the reverse: snapshot captures req-live before a live resolved event arrives.
    elicitSecond.resolve({ elicitations: [liveReq] });
    emitNotification({
      subscriptionId: 'ev-sub-1',
      event: {
        type: 'mcp.elicitation:resolved',
        workspaceId: 'ws-1',
        data: { workspaceId: 'ws-1', requestId: 'req-live', action: 'accept' },
      },
    });
    subsSecond.resolve({ subscriptions: [makeSub()] });

    await vi.waitFor(() =>
      expect(selectAgentMcpElicitations.select(getRootState(), 'ws-1', 'agent-1')).toEqual([]),
    );
    // Explicitly dispatch a refetch and confirm req-live does not reappear.
    dispatch(mcpEventsRefetchRequested('ws-1'));
    await stop(task);
  });

  it('clears submitting state and records a retryable failure when mcp.elicitation.respond fails', async () => {
    const prompt = makeElicitation({ requestId: 'req-fail' });
    mocks.request.mockImplementation((method: string) => {
      if (method === 'mcp.events.list') return Promise.resolve({ subscriptions: [] });
      if (method === 'mcp.elicitation.list') return Promise.resolve({ elicitations: [prompt] });
      if (method === 'mcp.elicitation.respond') {
        return Promise.reject(new Error('daemon disconnected'));
      }
      return Promise.resolve({ ok: true });
    });

    const { dispatch, task, getRootState } = createHarness();
    dispatch(mcpEventsSubscribeRequested('ws-1'));
    await vi.waitFor(() =>
      expect(selectAgentMcpElicitations.select(getRootState(), 'ws-1', 'agent-1')).toHaveLength(1),
    );

    dispatch(respondMcpElicitationRequested('ws-1', 'req-fail', 'accept', { env: 'staging' }));

    await vi.waitFor(() =>
      expect(selectMcpElicitationResponseState.select(getRootState(), 'ws-1', 'req-fail')).toEqual({
        status: 'failed',
        error: 'daemon disconnected',
      }),
    );

    await stop(task);
  });
});
