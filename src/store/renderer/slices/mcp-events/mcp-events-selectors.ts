/**
 * MCP Events & Elicitation Selectors
 */
import { store } from '../../store';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import type {
  McpElicitationRequest,
  McpEventSubscription,
} from '$features/mcp-events/mcp-events-service';
import type { McpElicitationResponseState, McpEventsSnapshotStatus } from './mcp-events-slice';

export const selectMcpEventSubscriptions = store.createSelector(
  (state, workspaceId: string): McpEventSubscription[] => {
    const ws = state.mcpEvents?.byWorkspaceId?.[workspaceId];
    if (!ws) return [];
    return getItems(ws.subscriptions);
  },
);

export const selectAgentMcpEventSubscriptions = store.createSelector(
  (state, workspaceId: string, agentId: string): McpEventSubscription[] =>
    selectMcpEventSubscriptions
      .select(state, workspaceId)
      .filter((row) => row.agentId === agentId && row.state === 'active'),
);

export const selectMcpEventsSnapshotStatus = store.createSelector(
  (state, workspaceId: string): McpEventsSnapshotStatus =>
    state.mcpEvents?.byWorkspaceId?.[workspaceId]?.snapshotStatus ?? 'loading',
);

export const selectWorkspaceMcpElicitations = store.createSelector(
  (state, workspaceId: string): McpElicitationRequest[] => {
    const ws = state.mcpEvents?.byWorkspaceId?.[workspaceId];
    if (!ws) return [];
    return getItems(ws.elicitations);
  },
);

export const selectAgentMcpElicitations = store.createSelector(
  (state, workspaceId: string, agentId: string): McpElicitationRequest[] =>
    selectWorkspaceMcpElicitations
      .select(state, workspaceId)
      .filter((row) => row.agentId === agentId),
);

export const selectMcpElicitationResponseState = store.createSelector(
  (state, workspaceId: string, requestId: string): McpElicitationResponseState | null => {
    if (!workspaceId || !requestId) return null;
    return state.mcpEvents?.byWorkspaceId?.[workspaceId]?.elicitationResponses?.[requestId] ?? null;
  },
);
