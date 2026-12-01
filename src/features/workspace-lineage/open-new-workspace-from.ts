import type { Workspace } from '$shared/types';
import { createLogger } from '$lib/utils/client-logger';
import { store } from '$store/renderer/store';
import { WORKSPACE_PREFILL_KEY } from '$store/renderer/slices/deep-links/utils/deep-link-workspace';
import {
  selectWorkspaceCreationVisible,
  selectWorkspaceLineageSupported,
} from '$store/renderer/slices/principal/principal-selectors';
import {
  createModalPrefillRequested,
  setShowCreateModal,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { canStartFromWorkspace, prefillForParent } from './workspace-lineage';

const logger = createLogger('workspace-lineage');

/** "New workspace from this" is offered: lineage capability, creation allowed, a real workspace. */
export function canOpenNewWorkspaceFrom(workspace: Workspace | undefined): boolean {
  return (
    selectWorkspaceLineageSupported.select(store.state) &&
    selectWorkspaceCreationVisible.select(store.state) &&
    canStartFromWorkspace(workspace)
  );
}

/** Open New Workspace with `parent` as the parent chip; nothing is created until submit. */
export function openNewWorkspaceFrom(parent: Workspace): void {
  if (!canOpenNewWorkspaceFrom(parent)) return;
  try {
    sessionStorage.setItem(WORKSPACE_PREFILL_KEY, JSON.stringify(prefillForParent(parent)));
  } catch (error) {
    logger.warn('Failed to store the New Workspace parent prefill', { error });
  }
  store.dispatch(setShowCreateModal(true));
  // An already-open dialog does not re-run its open step; ask it to re-read.
  store.dispatch(createModalPrefillRequested());
}
