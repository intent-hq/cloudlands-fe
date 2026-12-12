import { WorkspaceStatus } from '$shared/types';
import { store } from '$store/renderer/store';
import { selectPinnedWorkspaceIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import { selectWorkspaceHasUnreadForegroundAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import {
  selectWorkspaceItems,
  selectWorkspacesSortedByRecency,
} from '$store/renderer/slices/workspace/workspace-selectors';

export const selectBenchRows = store.createSelector((state) => {
  const pinned = new Set(selectPinnedWorkspaceIds.select(state));
  const workspaces = selectWorkspaceItems
    .select(state)
    .filter((workspace) => workspace.status === WorkspaceStatus.Active);
  return selectWorkspacesSortedByRecency
    .select(state, workspaces)
    .map(({ id, title }) => ({
      id,
      title,
      pinned: pinned.has(id),
      unread: selectWorkspaceHasUnreadForegroundAgents.select(state, id),
    }))
    .sort((a, b) => Number(b.unread) - Number(a.unread));
});
