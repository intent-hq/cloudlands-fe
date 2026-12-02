import {
  faBoxArchive,
  faBoxOpen,
  faHardDrive,
  faHourglassHalf,
  faRightLeft,
  faTrash,
  faUserPlus,
} from '@fortawesome/free-solid-svg-icons';
import type { MenuAction } from '$features/workspace/components/WorkspaceActionsMenu.svelte';
import {
  isSeparator,
  type SidebarMenuEntry,
  type SidebarMenuItem,
} from '$lib/components/ui/sidebar-context-menu/types';
import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';
import { m } from '$shared/paraglide/messages.js';
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import { store } from '$store/renderer/store';
import {
  selectCanSetWorkspaceAutoArchive,
  selectWorkspaceAutoArchiveDisabled,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import { setWorkspaceAutoArchiveDisabled } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import {
  selectCanShareWorkspace,
  selectHidesOwnerWorkspaceActions,
} from '$store/renderer/slices/workspace/workspace-selectors';
import {
  requestArchiveWorkspace,
  requestDeleteWorkspace,
  requestRetireWorkspace,
  requestUnarchiveWorkspace,
} from '$store/renderer/slices/workspace-operations/workspace-operations-slice';
import { openShareDialog } from '$store/renderer/slices/workspace-share/workspace-share-slice';
import { openTransferModal } from '$store/renderer/slices/workspace-transfer/workspace-transfer-slice';

/**
 * Every workspace menu (Home row, card, tab, sidebar ellipsis) lists its
 * sections in this order. A menu leaves out the sections it does not offer.
 */
export const WORKSPACE_MENU_SECTIONS = [
  'open',
  'organize',
  'people',
  'folder',
  'window',
  'lifecycle',
] as const;
export type WorkspaceMenuSection = (typeof WORKSPACE_MENU_SECTIONS)[number];
export type WorkspaceMenuSections<T> = Partial<Record<WorkspaceMenuSection, readonly T[]>>;

function orderedSections<T>(sections: WorkspaceMenuSections<T>): (readonly T[])[] {
  return WORKSPACE_MENU_SECTIONS.map((key) => sections[key] ?? []).filter(
    (section) => section.length > 0,
  );
}

/** Context-menu form: sections in the shared order, with a separator between them. */
export function joinWorkspaceMenuSections(
  sections: WorkspaceMenuSections<SidebarMenuEntry>,
): SidebarMenuEntry[] {
  return orderedSections(sections).flatMap((section, index) =>
    index === 0 ? [...section] : [{ type: 'separator' as const }, ...section],
  );
}

/** Dropdown form: sections in the shared order; only each later section's first item has a divider. */
export function joinWorkspaceActionSections(
  sections: WorkspaceMenuSections<MenuAction>,
): MenuAction[] {
  return orderedSections(sections).flatMap((section, index) =>
    section.map((action, position) => ({
      ...action,
      dividerBefore: position === 0 && index > 0,
    })),
  );
}

function toMenuAction(item: SidebarMenuItem): MenuAction {
  return {
    id: item.id,
    label: item.label,
    icon: item.icon,
    onClick: item.onClick,
    variant: item.destructive ? 'destructive' : undefined,
    shortcut: item.shortcut,
    checked: item.checked,
    indicator: item.indicator,
    disabled: item.disabled,
    disabledReason: item.disabledReason,
    selection: item.selection,
    // Like the context menu, a checked setting stays open so its change is visible.
    closeOnSelect:
      item.closeOnSelect ?? (item.checked !== undefined && !item.submenu ? false : undefined),
    submenu: item.submenu ? toMenuActions(item.submenu) : undefined,
  };
}

/** Render context-menu entries in a dropdown; a separator becomes the next item's divider. */
export function toMenuActions(entries: readonly SidebarMenuEntry[]): MenuAction[] {
  const actions: MenuAction[] = [];
  let divider = false;
  for (const entry of entries) {
    if (isSeparator(entry)) {
      divider = actions.length > 0;
      continue;
    }
    if (!('id' in entry)) continue;
    actions.push(divider ? { ...toMenuAction(entry), dividerBefore: true } : toMenuAction(entry));
    divider = false;
  }
  return actions;
}

interface WorkspaceMenuItemOptions {
  onClose: () => void;
}

export function createWorkspaceShareItem(
  workspace: Workspace,
  { onClose }: WorkspaceMenuItemOptions,
): SidebarMenuItem | null {
  // A guest window or unsettled identity never shares, whatever `myRole` the row carries.
  if (
    selectHidesOwnerWorkspaceActions.select(store.state, workspace.id) ||
    !selectCanShareWorkspace.select(store.state, workspace.id)
  )
    return null;
  return {
    id: 'share',
    label: m.workspace_share_menu_label(),
    icon: faUserPlus,
    onClick: () => {
      onClose();
      // Read at click time: access may have changed while the menu was open.
      if (!selectCanShareWorkspace.select(store.state, workspace.id)) return;
      store.dispatch(
        openShareDialog({ workspaceId: workspace.id, workspaceTitle: workspace.title }),
      );
    },
  };
}

export function createWorkspaceTransferItem(
  workspace: Workspace,
  { onClose }: WorkspaceMenuItemOptions,
): SidebarMenuItem | null {
  // Owner-only (`require_owner`); purged workspaces have no folder and plain folders no git.
  if (
    selectHidesOwnerWorkspaceActions.select(store.state, workspace.id) ||
    workspace.status === WorkspaceStatusEnum.Retired ||
    isPlainFolderWorkspace(workspace)
  )
    return null;
  return {
    id: 'transfer',
    label: m.workspace_card_transfer_label(),
    icon: faRightLeft,
    onClick: () => {
      onClose();
      store.dispatch(
        openTransferModal({ workspaceId: workspace.id, workspaceTitle: workspace.title }),
      );
    },
  };
}

/** The shared "people and place" section: Share, then Transfer/Download. */
export function createWorkspacePeopleItems(
  workspace: Workspace,
  options: WorkspaceMenuItemOptions,
): SidebarMenuItem[] {
  return [
    createWorkspaceShareItem(workspace, options),
    createWorkspaceTransferItem(workspace, options),
  ].filter((entry): entry is SidebarMenuItem => entry !== null);
}

interface WorkspaceLifecycleOptions extends WorkspaceMenuItemOptions {
  onArchive?: () => void;
  onUnarchive?: () => void;
  onDelete?: () => void;
}

/**
 * The shared lifecycle section, owner-only. A Retired workspace (PROTOCOL §5.1;
 * its folder was purged) is presented as archived, and unarchiving revives it as
 * a fresh checkout. Purge is offered only on an archived workspace that still
 * has its folder.
 */
export function createWorkspaceLifecycleItems(
  workspace: Workspace,
  { onClose, onArchive, onUnarchive, onDelete }: WorkspaceLifecycleOptions,
): SidebarMenuItem[] {
  if (selectHidesOwnerWorkspaceActions.select(store.state, workspace.id)) return [];
  const retired = workspace.status === WorkspaceStatusEnum.Retired;
  const archived = retired || workspace.status === WorkspaceStatusEnum.Archived;
  const items: SidebarMenuItem[] = [];
  // Per-workspace opt-out from the daemon's auto-archive sweep (PROTOCOL §5.1),
  // offered only while idle auto-archive is on. The switch is on while the
  // workspace follows that setting.
  if (selectCanSetWorkspaceAutoArchive.select(store.state, workspace.id)) {
    items.push({
      id: 'auto-archive',
      label: m.home_workspace_autoArchive_label(),
      icon: faHourglassHalf,
      checked: !selectWorkspaceAutoArchiveDisabled.select(store.state, workspace.id),
      indicator: 'switch',
      onClick: () => {
        // Read at click time: the flag may have changed while the menu was open.
        const disabled = selectWorkspaceAutoArchiveDisabled.select(store.state, workspace.id);
        store.dispatch(setWorkspaceAutoArchiveDisabled(workspace.id, !disabled));
      },
    });
  }
  items.push({
    id: 'archive',
    label: archived
      ? m.ui_workspaceActions_unarchiveSpace_label()
      : m.ui_workspaceActions_archiveSpace_label(),
    icon: archived ? faBoxOpen : faBoxArchive,
    onClick: () => {
      onClose();
      if (archived) {
        if (onUnarchive) onUnarchive();
        else store.dispatch(requestUnarchiveWorkspace(workspace.id));
      } else if (onArchive) onArchive();
      else store.dispatch(requestArchiveWorkspace(workspace.id));
    },
  });
  if (archived && !retired)
    items.push({
      id: 'purge',
      label: m.workspace_purge_menu_label(),
      icon: faHardDrive,
      onClick: () => {
        onClose();
        store.dispatch(requestRetireWorkspace(workspace.id));
      },
    });
  items.push({
    id: 'delete',
    label: m.workspace_card_deleteSpace_label(),
    icon: faTrash,
    destructive: true,
    onClick: () => {
      onClose();
      if (onDelete) onDelete();
      else store.dispatch(requestDeleteWorkspace(workspace.id));
    },
  });
  return items;
}
