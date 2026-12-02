import { faSitemap } from '@fortawesome/free-solid-svg-icons';
import type { Workspace } from '$shared/types';
import type { SidebarMenuItem } from '$lib/components/ui/sidebar-context-menu/types';
import { m } from '$shared/paraglide/messages.js';
import { createLogger } from '$lib/utils/client-logger';
import { store } from '$store/renderer/store';
import { WORKSPACE_PREFILL_KEY } from '$store/renderer/slices/deep-links/utils/deep-link-workspace';
import {
  createModalPrefillRequested,
  setShowCreateModal,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { prefillForParent } from './workspace-lineage';
import { selectCanStartWorkspaceFrom } from './workspace-lineage-selectors';

const logger = createLogger('workspace-lineage');

/** "New workspace from this" is offered: lineage capability, creation allowed, a real workspace. */
export function canOpenNewWorkspaceFrom(workspace: Workspace | undefined): boolean {
  return !!workspace && selectCanStartWorkspaceFrom.select(store.state, workspace.id);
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

/** "New workspace from this…" for the workspace menus' open section, or null when not offered. */
export function newWorkspaceFromMenuItem(
  parent: Workspace,
  { onClose }: { onClose: () => void },
): SidebarMenuItem | null {
  if (!canOpenNewWorkspaceFrom(parent)) return null;
  return {
    id: 'new-workspace-from-this',
    label: m.workspace_lineage_newFromThis_label(),
    icon: faSitemap,
    onClick: () => {
      onClose();
      openNewWorkspaceFrom(parent);
    },
  };
}
