import { createLogger } from '$lib/utils/client-logger';
import { openAndShowWorkspace } from '$lib/utils/show-workspace';
import { store } from '$store/renderer/store';
import { revealSidebarTabRequested } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';

const logger = createLogger('workspace-lineage');

/**
 * Open a workspace from the sidebar Related list. Its Related tab is added to
 * its saved sidebar tabs first, so the user can keep moving between relatives;
 * opening the workspace any other way leaves its tabs as they were.
 */
export async function openRelatedWorkspace(workspaceId: string): Promise<boolean> {
  store.dispatch(revealSidebarTabRequested(workspaceId, 'related'));
  try {
    return await openAndShowWorkspace(workspaceId);
  } catch (error) {
    logger.warn('Failed to open a related workspace', { error });
    return false;
  }
}
