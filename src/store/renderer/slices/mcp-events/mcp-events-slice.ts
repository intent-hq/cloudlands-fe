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

export interface McpElicitationResponseState {
  status: 'submitting' | 'failed';
  error?: string;
}

interface McpEventsWorkspaceState {
  subscriptions: Collection<McpEventSubscription, 'subscriptionId'>;
  elicitations: Collection<McpElicitationRequest, 'requestId'>;
  elicitationResponses: Record<string, McpElicitationResponseState>;
  stale: boolean;
  snapshotStatus: McpEventsSnapshotStatus;
}

export interface McpEventsState {
  byWorkspaceId: Record<string, McpEventsWorkspaceState>;
}

const emptyMcpEventsWorkspaceState: McpEventsWorkspaceState = {
  subscriptions: createCollection<McpEventSubscription, 'subscriptionId'>('subscriptionId'),
  elicitations: createCollection<McpElicitationRequest, 'requestId'>('requestId'),
  elicitationResponses: {},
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

export const respondMcpElicitationFailed = createAction<
  [workspaceId: string, requestId: string, error?: string]
>('mcpEvents/respondElicitationFailed');

// ── Reducer ──

export const mcpEventsReducer = createReducer<McpEventsState>(initialState);

mcpEventsReducer.with(
  mcpEventsUpdated,
  (state, { payload: [workspaceId, subscriptions, elicitations, provisional] }) => {
    const prev = state.byWorkspaceId[workspaceId];
    const activeIds = new Set(elicitations.map((req) => req.requestId));
    const elicitationResponses: Record<string, McpElicitationResponseState> = {};
    if (prev) {
      for (const [requestId, responseState] of Object.entries(prev.elicitationResponses)) {
        if (activeIds.has(requestId)) {
          elicitationResponses[requestId] = responseState;
        }
      }
    }
    return setWorkspaceState(state, workspaceId, {
      subscriptions: createCollection<McpEventSubscription, 'subscriptionId'>(
        'subscriptionId',
        subscriptions,
      ),
      elicitations: createCollection<McpElicitationRequest, 'requestId'>('requestId', elicitations),
      elicitationResponses,
      stale: provisional === true ? (prev?.stale ?? false) : false,
      snapshotStatus: provisional === true ? (prev?.snapshotStatus ?? 'loading') : 'ready',
    });
  },
);

mcpEventsReducer.with(
  respondMcpElicitationRequested,
  (state, { payload: [workspaceId, requestId] }) => {
    const entry = state.byWorkspaceId[workspaceId] ?? emptyMcpEventsWorkspaceState;
    return setWorkspaceState(state, workspaceId, {
      ...entry,
      elicitationResponses: {
        ...entry.elicitationResponses,
        [requestId]: { status: 'submitting' },
      },
    });
  },
);

mcpEventsReducer.with(
  respondMcpElicitationFailed,
  (state, { payload: [workspaceId, requestId, error] }) => {
    const entry = state.byWorkspaceId[workspaceId] ?? emptyMcpEventsWorkspaceState;
    return setWorkspaceState(state, workspaceId, {
      ...entry,
      elicitationResponses: {
        ...entry.elicitationResponses,
        [requestId]: { status: 'failed', error },
      },
    });
  },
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
