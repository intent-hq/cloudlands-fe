import {
  faArrowRight,
  faCircleXmark,
  faLayerGroup,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import type { SidebarMenuEntry } from '$lib/components/ui/sidebar-context-menu/types';
import { createWorkspaceMicroKeyMenu } from '$features/hardware-console/assignment/workspace-key-menu';
import { m } from '$shared/paraglide/messages.js';
import {
  createWorkspaceLifecycleItems,
  createWorkspacePeopleItems,
  joinWorkspaceMenuSections,
} from '$features/workspace/menu/workspace-menu';
import { isArchivedOrPurged } from '$features/home/home-model';
import { store as appStore } from '$store/renderer/store';
import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';

export type WorkspaceTabBulkCloseMode = 'others' | 'right';

export interface WorkspaceTabContextMenuOptions {
  microConnected?: boolean;
  onDismiss?: () => void;
  order: string[];
  workspaceId: string;
  onClose: () => void;
  onCloseTabs: (workspaceIds: string[], focusWorkspaceId?: string) => void;
}

export function buildWorkspaceTabContextMenu({
  order,
  workspaceId,
  onClose,
  onCloseTabs,
  microConnected = false,
  onDismiss = () => {},
}: WorkspaceTabContextMenuOptions): SidebarMenuEntry[] {
  const closeOthers = getWorkspaceTabBulkCloseIds(order, workspaceId, 'others');
  const closeRight = getWorkspaceTabBulkCloseIds(order, workspaceId, 'right');
  const workspace = selectWorkspaceById.select(appStore.state, workspaceId);
  return joinWorkspaceMenuSections({
    open: [
      { id: 'close', label: m.layout_panelTabBar_close_label(), icon: faXmark, onClick: onClose },
      { type: 'separator' },
      {
        id: 'close-others',
        label: m.layout_panelTabBar_closeAllOthers_label(),
        icon: faLayerGroup,
        disabled: closeOthers.length === 0,
        onClick: () => onCloseTabs(closeOthers, workspaceId),
      },
      {
        id: 'close-right',
        label: m.layout_panelTabBar_closeTabsToRight_label(),
        icon: faArrowRight,
        disabled: closeRight.length === 0,
        onClick: () => onCloseTabs(closeRight),
      },
      ...(getArchivedWorkspaceTabIds(order).length > 0
        ? [
            {
              id: 'close-archived',
              label: m.layout_workspaceTabStrip_closeArchived_label(),
              icon: faCircleXmark,
              onClick: () => onCloseTabs(getArchivedWorkspaceTabIds(order)),
            },
          ]
        : []),
    ],
    organize: createWorkspaceMicroKeyMenu(workspaceId, {
      connected: microConnected,
      onClose: onDismiss,
    }),
    people: workspace ? createWorkspacePeopleItems(workspace, { onClose: onDismiss }) : [],
    lifecycle: workspace ? createWorkspaceLifecycleItems(workspace, { onClose: onDismiss }) : [],
  });
}

function getArchivedWorkspaceTabIds(order: string[]): string[] {
  return order.filter((id) => {
    const workspace = selectWorkspaceById.select(appStore.state, id);
    return workspace ? isArchivedOrPurged(workspace) : false;
  });
}

export function getWorkspaceTabBulkCloseIds(
  order: string[],
  workspaceId: string,
  mode: WorkspaceTabBulkCloseMode,
): string[] {
  const index = order.indexOf(workspaceId);
  if (index < 0) return [];
  return mode === 'right'
    ? order.slice(index + 1)
    : order.filter((candidate) => candidate !== workspaceId);
}
