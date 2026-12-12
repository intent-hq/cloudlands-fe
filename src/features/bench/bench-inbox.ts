import { store } from '$store/renderer/store';
import { WorkspaceStatus } from '$shared/types';
import { selectWorkspaceItems } from '$store/renderer/slices/workspace/workspace-selectors';
import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import { selectPermissionRequests } from '$store/renderer/slices/permission/permission-selectors';
import { selectHomeSetAsideWorkspaceIds } from '$features/home/home-workspaces-selectors';
import { getHomeAttentionRequests } from '$features/home/home-attention';

export const selectBenchInbox = store.createSelector((state) => {
  const aside = new Set(selectHomeSetAsideWorkspaceIds.select(state));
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
        count,
        aside: aside.has(workspace.id),
        agentId: approvals[0]?.sessionId ?? requests[0]?.agentId,
        update:
          workspace.attention === 'review_required' ||
          workspace.displayStatus === 'complete' ||
          workspace.displayStatus === 'pr_ready',
      };
    });
});
