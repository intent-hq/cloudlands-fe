/**
 * mcp-events slice — per-workspace live MCP Events subscriptions (§5.22.3)
 * and pending MRTR elicitation prompts (§5.22.4).
 */
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  createCollection,
  type Collection,
} from '@themislib/themis/utils/collections/collection-utils';
import { createWorkspaceScopedHelpers } from '../../utils/workspace-scoped';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';
import type {
  McpElicitationAction,
  McpElicitationRequest,
  McpEventSubscription,
} from '$features/mcp-events/mcp-events-service';

export type McpEventsSnapshotStatus = 'loading' | 'ready' | 'failed';

interface McpEventsWorkspaceState {
  subscriptions: Collection<McpEventSubscription, 'subscriptionId'>;
  elicitations: Collection<McpElicitationRequest, 'requestId'>;
  stale: boolean;
  snapshotStatus: McpEventsSnapshotStatus;
}

export interface McpEventsState {
  byWorkspaceId: Record<string, McpEventsWorkspaceState>;
}

const emptyMcpEventsWorkspaceState: McpEventsWorkspaceState = {
  subscriptions: createCollection<McpEventSubscription, 'subscriptionId'>('subscriptionId'),
  elicitations: createCollection<McpElicitationRequest, 'requestId'>('requestId'),
  stale: false,
  snapshotStatus: 'loading',
};

/** @internal */
export const initialState: McpEventsState = {
  byWorkspaceId: {},
};

const { setWorkspaceState, clearWorkspaceState } = createWorkspaceScopedHelpers(
  emptyMcpEventsWorkspaceState,
);

// ── Actions ──

export const mcpEventsSubscribeRequested = createAction<[workspaceId: string]>(
  'mcpEvents/subscribeRequested',
);

export const mcpEventsUnsubscribeRequested = createAction<[workspaceId: string, holdMs?: number]>(
  'mcpEvents/unsubscribeRequested',
);

export const mcpEventsRefetchRequested = createAction<[workspaceId: string]>(
  'mcpEvents/refetchRequested',
);

export const mcpEventsSnapshotFailed = createAction<[workspaceId: string]>(
  'mcpEvents/snapshotFailed',
);

export const mcpEventsUpdated =
  createAction<
    [
      workspaceId: string,
      subscriptions: McpEventSubscription[],
      elicitations: McpElicitationRequest[],
      provisional?: boolean,
    ]
  >('mcpEvents/updated');

export const mcpEventsMarkedStale = createAction<[workspaceId: string]>('mcpEvents/markedStale');

export const cancelMcpEventSubscriptionRequested = createAction<
  [workspaceId: string, subscriptionId: string]
>('mcpEvents/cancelSubscriptionRequested');

export const respondMcpElicitationRequested = createAction<
  [
    workspaceId: string,
    requestId: string,
    action: McpElicitationAction,
    content?: Record<string, unknown>,
  ]
>('mcpEvents/respondElicitationRequested');

// ── Reducer ──

export const mcpEventsReducer = createReducer<McpEventsState>(initialState);

mcpEventsReducer.with(
  mcpEventsUpdated,
  (state, { payload: [workspaceId, subscriptions, elicitations, provisional] }) =>
    setWorkspaceState(state, workspaceId, {
      subscriptions: createCollection<McpEventSubscription, 'subscriptionId'>(
        'subscriptionId',
        subscriptions,
      ),
      elicitations: createCollection<McpElicitationRequest, 'requestId'>('requestId', elicitations),
      stale: provisional === true ? (state.byWorkspaceId[workspaceId]?.stale ?? false) : false,
      snapshotStatus:
        provisional === true
          ? (state.byWorkspaceId[workspaceId]?.snapshotStatus ?? 'loading')
          : 'ready',
    }),
);

mcpEventsReducer.with(mcpEventsSnapshotFailed, (state, { payload: [workspaceId] }) => {
  const entry = state.byWorkspaceId[workspaceId] ?? emptyMcpEventsWorkspaceState;
  return setWorkspaceState(state, workspaceId, { ...entry, snapshotStatus: 'failed' });
});

mcpEventsReducer.with(mcpEventsMarkedStale, (state, { payload: [workspaceId] }) => {
  const entry = state.byWorkspaceId[workspaceId];
  if (!entry) return state;
  return setWorkspaceState(state, workspaceId, { ...entry, stale: true });
});

mcpEventsReducer.with(removeWorkspaceEntity, (state, { payload: [wsId] }) =>
  clearWorkspaceState(state, wsId),
);
