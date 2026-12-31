import { describe, expect, it, vi } from 'vitest';
import {
  foldMcpElicitationRequested,
  foldMcpElicitationResolved,
  foldMcpEventSubscriptionChanged,
  listMcpElicitations,
  listMcpEventSubscriptions,
  type McpElicitationRequest,
  type McpEventSubscription,
} from '$features/mcp-events/mcp-events-service';
import {
  initialState,
  mcpEventsMarkedStale,
  mcpEventsReducer,
  mcpEventsSnapshotFailed,
  mcpEventsUpdated,
  respondMcpElicitationFailed,
  respondMcpElicitationRequested,
} from './mcp-events-slice';
import {
  selectAgentMcpElicitations,
  selectAgentMcpEventSubscriptions,
  selectMcpElicitationResponseState,
  selectMcpEventsSnapshotStatus,
} from './mcp-events-selectors';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';

const backendRequestMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: backendRequestMock,
  }),
);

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
    eventCount: 2,
    wakeCount: 1,
    createdAt: '2026-12-31T00:00:00Z',
    updatedAt: '2026-12-31T00:05:00Z',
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
    requestedSchema: {
      type: 'object',
      required: ['env'],
      properties: { env: { type: 'string', enum: ['staging', 'prod'] } },
    },
    createdAt: '2026-12-31T00:00:00Z',
    expiresAt: '2026-12-31T00:05:00Z',
    ...overrides,
  };
}

describe('mcpEventsReducer & folds', () => {
  it('stores subscriptions and elicitations and filters by active agent', () => {
    const subs = [makeSub(), makeSub({ subscriptionId: 'sub-2', agentId: 'agent-2' })];
    const reqs = [makeElicitation(), makeElicitation({ requestId: 'req-2', agentId: 'agent-2' })];
    const state = mcpEventsReducer(initialState, mcpEventsUpdated('ws-1', subs, reqs));
    const root = { mcpEvents: state } as Parameters<
      typeof selectAgentMcpEventSubscriptions.select
    >[0];
    expect(selectAgentMcpEventSubscriptions.select(root, 'ws-1', 'agent-1')).toHaveLength(1);
    expect(selectAgentMcpElicitations.select(root, 'ws-1', 'agent-1')).toHaveLength(1);
    expect(selectMcpEventsSnapshotStatus.select(root, 'ws-1')).toBe('ready');
  });

  it('tracks failed, stale, and workspace removal transitions', () => {
    let state = mcpEventsReducer(initialState, mcpEventsSnapshotFailed('ws-1'));
    expect(
      selectMcpEventsSnapshotStatus.select(
        { mcpEvents: state } as Parameters<typeof selectMcpEventsSnapshotStatus.select>[0],
        'ws-1',
      ),
    ).toBe('failed');
    state = mcpEventsReducer(state, mcpEventsUpdated('ws-1', [makeSub()], []));
    state = mcpEventsReducer(state, mcpEventsMarkedStale('ws-1'));
    expect(state.byWorkspaceId['ws-1']?.stale).toBe(true);
    state = mcpEventsReducer(state, removeWorkspaceEntity('ws-1'));
    expect(state.byWorkspaceId['ws-1']).toBeUndefined();
  });

  it('folds subscription upsert and terminal removal', () => {
    const inserted = foldMcpEventSubscriptionChanged([], { subscription: makeSub() });
    expect(inserted).toHaveLength(1);
    const updated = foldMcpEventSubscriptionChanged(inserted, {
      subscription: makeSub({ eventCount: 5 }),
    });
    expect(updated[0]?.eventCount).toBe(5);
    const removed = foldMcpEventSubscriptionChanged(updated, {
      subscription: makeSub({ state: 'cancelled' }),
    });
    expect(removed).toHaveLength(0);
  });

  it('folds elicitation requested and resolved events', () => {
    const added = foldMcpElicitationRequested([], { elicitation: makeElicitation() });
    expect(added).toHaveLength(1);
    const resolved = foldMcpElicitationResolved(added, { requestId: 'req-1', action: 'accept' });
    expect(resolved).toHaveLength(0);
  });

  it('returns empty lists on -32601 Method not found from older hosts', async () => {
    backendRequestMock.mockRejectedValueOnce({ code: -32601, message: 'Method not found' });
    await expect(listMcpEventSubscriptions('ws-1')).resolves.toEqual([]);
    backendRequestMock.mockRejectedValueOnce({ code: -32601, message: 'Method not found' });
    await expect(listMcpElicitations('ws-1')).resolves.toEqual([]);
  });

  it('tracks elicitation response submitting, failure, retry, and cleanup on resolution', () => {
    const req = makeElicitation({ requestId: 'req-1' });
    let state = mcpEventsReducer(initialState, mcpEventsUpdated('ws-1', [], [req]));
    const asRoot = (s: typeof state) =>
      ({ mcpEvents: s }) as Parameters<typeof selectMcpElicitationResponseState.select>[0];

    state = mcpEventsReducer(state, respondMcpElicitationRequested('ws-1', 'req-1', 'accept'));
    expect(selectMcpElicitationResponseState.select(asRoot(state), 'ws-1', 'req-1')).toEqual({
      status: 'submitting',
    });

    state = mcpEventsReducer(state, respondMcpElicitationFailed('ws-1', 'req-1', 'network lost'));
    expect(selectMcpElicitationResponseState.select(asRoot(state), 'ws-1', 'req-1')).toEqual({
      status: 'failed',
      error: 'network lost',
    });

    // A refetch returning the same still-pending request keeps the retryable failure state.
    state = mcpEventsReducer(state, mcpEventsUpdated('ws-1', [], [req]));
    expect(selectMcpElicitationResponseState.select(asRoot(state), 'ws-1', 'req-1')).toEqual({
      status: 'failed',
      error: 'network lost',
    });

    // Once resolved and removed from the active list, its response state is pruned.
    state = mcpEventsReducer(state, mcpEventsUpdated('ws-1', [], []));
    expect(selectMcpElicitationResponseState.select(asRoot(state), 'ws-1', 'req-1')).toBeNull();
  });
});
