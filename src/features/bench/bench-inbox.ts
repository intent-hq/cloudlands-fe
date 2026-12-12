import { benchActivity, benchMembershipKey, type BenchSectionsState } from './bench-sections-slice';
import type { RemoteRow } from './bench-remote';
import type { BenchSummary } from '$shared/types/bench';
import { store } from '$store/renderer/store';
import { WorkspaceStatus } from '$shared/types';
import { selectWorkspaceItems } from '$store/renderer/slices/workspace/workspace-selectors';
import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import { selectPermissionRequests } from '$store/renderer/slices/permission/permission-selectors';
import { selectHomePersistenceScope } from '$features/home/home-workspaces-selectors';
import { getHomeAttentionRequests } from '$features/home/home-attention';

function hasUpdate(status: BenchSummary) {
  return (
    status.attention === 'review_required' ||
    status.displayStatus === 'complete' ||
    status.displayStatus === 'pr_ready'
  );
}

export function remoteInbox(rows: RemoteRow[], preferences: BenchSectionsState) {
  return rows.flatMap((row) => {
    const status = row.status;
    const request =
      status.displayStatus === 'needs_attention' ||
      status.displayStatus === 'blocked' ||
      status.displayStatus === 'failed';
    if (
      !request &&
      !(
        hasUpdate(status) &&
        benchActivity(preferences, benchMembershipKey(row.connection, row.id)).updates
      )
    )
      return [];
    return [{ row, update: !request }];
  });
}

export const selectBenchInbox = store.createSelector((state) => {
  const triage = state.benchInbox;
  const records = triage.scope === selectHomePersistenceScope.select(state) ? triage.records : {};
  const permissions = selectPermissionRequests.select(state);
  return selectWorkspaceItems
    .select(state)
    .filter((workspace) => workspace.status === WorkspaceStatus.Active)
    .map((workspace) => {
      const agents = selectAllWorkspaceAgents.select(state, workspace.id);
      const requests = getHomeAttentionRequests(workspace.id, agents);
      const approvals = permissions.filter((request) =>
        agents.some((agent) => agent.id === request.sessionId),
      );
      const count = requests.length + approvals.length;
      return {
        workspace,
        events: [
          ...approvals.map((approval) => ({
            id: JSON.stringify([workspace.id, 'approval', approval.requestId]),
            kind: 'approval',
            agentId: approval.sessionId,
            reason: approval.title,
          })),
          ...requests
            .filter(
              (request) => !approvals.some((approval) => approval.sessionId === request.agentId),
            )
            .map((request) => ({
              id: JSON.stringify([
                workspace.id,
                request.agentId,
                request.kind,
                request.questionMessageId,
                request.timestamp,
                request.reason,
              ]),
              kind: request.kind,
              agentId: request.agentId,
              reason: request.reason ?? request.agentName,
            })),
          ...(!count &&
          hasUpdate(workspace) &&
          benchActivity(
            state.benchSections,
            benchMembershipKey(state.connections.windowBackendId, workspace.id),
          ).updates
            ? [
                {
                  id: JSON.stringify([
                    workspace.id,
                    workspace.attention,
                    workspace.displayStatus,
                    workspace.statusMessage,
                  ]),
                  kind: 'update',
                  agentId: undefined,
                  reason: workspace.statusMessage,
                },
              ]
            : []),
        ]
          .filter((event) => event.kind === 'approval' || records[event.id] !== 0)
          .map((event) => ({ ...event, snoozed: (records[event.id] ?? 0) > 0 })),
      };
    });
});
