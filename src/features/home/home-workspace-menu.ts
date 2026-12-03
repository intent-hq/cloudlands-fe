import { createWorkspaceMicroKeyMenu } from '$features/hardware-console/assignment/workspace-key-menu';
import { tick } from 'svelte';
import { homeNewLabel } from './home-new-label.svelte';
import { homeLabelGroupKey } from './home-workspace-labels';
import type {
  SidebarMenuEntry,
  SidebarMenuItem,
} from '$lib/components/ui/sidebar-context-menu/types';
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import { formatInteger } from '$lib/i18n/format';
import type { HomeBulkTargets } from './home-multi-select';
import { m } from '$shared/paraglide/messages.js';
import { store } from '$store/renderer/store';
import {
  setWorkspaceLabel,
  togglePinWorkspace,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import {
  createWorkspaceLifecycleItems,
  createWorkspacePeopleItems,
  joinWorkspaceMenuSections,
} from '$features/workspace/menu/workspace-menu';
import {
  selectCanSetWorkspaceLabel,
  selectLabelsSupported,
  selectWorkspaceLabel,
  selectWorkspaceLabelsInUse,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import { isPinnedWorkspaceLabel } from '$store/renderer/slices/sidebar-nav/workspace-labels';
import {
  openBulkArchiveConfirm,
  openBulkDeleteConfirm,
  openBulkRetireConfirm,
} from '$store/renderer/slices/workspace-operations/workspace-operations-slice';
import { openBulkTransferModal } from '$store/renderer/slices/workspace-bulk-transfer/workspace-bulk-transfer-slice';
import { newWorkspaceFromMenuItem } from '$features/workspace-lineage/open-new-workspace-from';
import {
  faThumbtack,
  faTag,
  faBoxArchive,
  faTrash,
  faArrowRight,
  faArrowDown,
  faArrowUp,
  faHardDrive,
  faRightLeft,
} from '@fortawesome/free-solid-svg-icons';

interface HomeWorkspaceMenuOptions {
  pinned: boolean;
  microConnected: boolean;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Expand a Home list group (`pinned` or `label:<name>`). */
  expandGroup: (key: string) => void;
  getHomeElement: () => HTMLElement | null;
  /** Personal Home shelf state; omit to hide Set aside / Bring back. */
  aside?: { setAside: boolean; onToggle: () => void };
}

/** Return focus to a workspace's Home row once it has re-rendered (possibly in a new group). */
export function focusHomeWorkspaceRow(
  getHomeElement: () => HTMLElement | null,
  workspaceId: string,
): void {
  void tick().then(() => {
    requestAnimationFrame(() =>
      getHomeElement()
        ?.querySelector<HTMLElement>(`[data-home-workspace="${CSS.escape(workspaceId)}"]`)
        ?.closest<HTMLElement>('[role="option"], button')
        ?.focus(),
    );
  });
}

function createLabelSubmenu(
  workspace: Workspace,
  { onClose, expandGroup, getHomeElement }: HomeWorkspaceMenuOptions,
): SidebarMenuItem {
  const current = selectWorkspaceLabel.select(store.state, workspace.id);
  const custom = current !== null && !isPinnedWorkspaceLabel(current) ? current : null;
  // Labels match ignoring case, like the name rules; the in-use list keeps one spelling.
  const isCurrent = (label: string) =>
    custom !== null && label.trim().toLocaleLowerCase() === custom.trim().toLocaleLowerCase();
  const choices: SidebarMenuItem[] = selectWorkspaceLabelsInUse
    .select(store.state)
    .map((label) => ({
      id: homeLabelGroupKey(label),
      label,
      checked: isCurrent(label),
      closeOnSelect: true,
      onClick: () => {
        onClose();
        if (isCurrent(label)) return;
        store.dispatch(setWorkspaceLabel(workspace.id, label));
        expandGroup(homeLabelGroupKey(label));
        focusHomeWorkspaceRow(getHomeElement, workspace.id);
      },
    }));
  return {
    id: 'label',
    label: m.home_workspaceLabel_menu_label(),
    icon: faTag,
    selection: 'single',
    onClick: () => {},
    submenu: [
      ...choices,
      {
        id: 'new-label',
        label: m.home_workspaceLabel_new_label(),
        onClick: () => {
          onClose();
          homeNewLabel.open({ workspaceId: workspace.id, expandGroup, getHomeElement });
        },
      },
      ...(custom === null
        ? []
        : [
            {
              id: 'remove-label',
              label: m.home_workspaceLabel_remove_label(),
              onClick: () => {
                onClose();
                store.dispatch(setWorkspaceLabel(workspace.id, null));
                focusHomeWorkspaceRow(getHomeElement, workspace.id);
              },
            },
          ]),
    ],
  };
}

export function createHomeWorkspaceMenu(
  workspace: Workspace,
  options: HomeWorkspaceMenuOptions,
): SidebarMenuEntry[] {
  const { pinned, microConnected, onOpen, onClose, expandGroup, getHomeElement } = options;
  // On a label-capable daemon a pin is the owner-only "pinned" label; older
  // daemons keep pins local, so everyone may still pin there.
  const canSetLabel = selectCanSetWorkspaceLabel.select(store.state, workspace.id);
  const canPin = !selectLabelsSupported.select(store.state) || canSetLabel;
  const organize: SidebarMenuEntry[] = [];
  if (canPin) {
    organize.push({
      id: 'pin',
      label: pinned ? m.workspace_card_unpin_ariaLabel() : m.workspace_card_pin_ariaLabel(),
      icon: faThumbtack,
      onClick: () => {
        onClose();
        store.dispatch(togglePinWorkspace(workspace.id));
        if (!pinned) expandGroup('pinned');
        focusHomeWorkspaceRow(getHomeElement, workspace.id);
      },
    });
  }
  if (canSetLabel) organize.push(createLabelSubmenu(workspace, options));
  // Set aside is personal Home organization, so collaborators may use it too;
  // archived work already lives in its own view.
  const live =
    workspace.status !== WorkspaceStatusEnum.Archived &&
    workspace.status !== WorkspaceStatusEnum.Retired;
  if (options.aside && live) {
    const { setAside, onToggle } = options.aside;
    organize.push({
      id: 'set-aside',
      label: setAside ? m.home_setAside_bringBack_label() : m.home_setAside_action_label(),
      icon: setAside ? faArrowUp : faArrowDown,
      onClick: () => {
        onClose();
        onToggle();
      },
    });
  }
  organize.push(
    ...createWorkspaceMicroKeyMenu(workspace.id, { connected: microConnected, onClose }),
  );
  const newFrom = newWorkspaceFromMenuItem(workspace, { onClose });
  return joinWorkspaceMenuSections({
    open: [
      {
        id: 'open',
        label: m.home_open_workspace(),
        icon: faArrowRight,
        shortcut: m.home_workspace_open_shortcut(),
        onClick: () => onOpen(workspace.id),
      },
      ...(newFrom ? [newFrom] : []),
    ],
    organize,
    people: createWorkspacePeopleItems(workspace, { onClose }),
    lifecycle: createWorkspaceLifecycleItems(workspace, { onClose }),
  });
}

export interface HomeBulkAction {
  id: 'archive' | 'transfer' | 'purge' | 'delete';
  label: string;
  icon: SidebarMenuItem['icon'];
  destructive?: boolean;
  run: () => void;
}

/** Bulk actions for a Home multi-selection; an action with no eligible workspace is left out. */
export function homeBulkActions(targets: HomeBulkTargets): HomeBulkAction[] {
  const ids = (items: Workspace[]) => items.map((workspace) => workspace.id);
  const actions: HomeBulkAction[] = [];
  if (targets.archive.length)
    actions.push({
      id: 'archive',
      label: m.workspace_card_archive_label(),
      icon: faBoxArchive,
      run: () => store.dispatch(openBulkArchiveConfirm({ workspaceIds: ids(targets.archive) })),
    });
  if (targets.transfer.length)
    actions.push({
      id: 'transfer',
      label: m.home_selection_transfer_label(),
      icon: faRightLeft,
      run: () =>
        store.dispatch(
          openBulkTransferModal({
            workspaces: targets.transfer.map((workspace) => ({
              workspaceId: workspace.id,
              title: workspace.title,
            })),
          }),
        ),
    });
  if (targets.purge.length)
    actions.push({
      id: 'purge',
      label: m.home_selection_purge_label(),
      icon: faHardDrive,
      run: () => store.dispatch(openBulkRetireConfirm({ workspaceIds: ids(targets.purge) })),
    });
  if (targets.delete.length)
    actions.push({
      id: 'delete',
      label: m.home_selection_delete_label(),
      icon: faTrash,
      destructive: true,
      run: () => store.dispatch(openBulkDeleteConfirm({ workspaceIds: ids(targets.delete) })),
    });
  return actions;
}

export function createHomeBulkMenu(
  count: number,
  actions: readonly HomeBulkAction[],
  onClose: () => void,
): SidebarMenuEntry[] {
  const label =
    count === 1
      ? m.home_selection_count_one({ count: formatInteger(count) })
      : m.home_selection_count_many({ count: formatInteger(count) });
  return [
    { type: 'label', id: 'selection', label },
    ...actions.map((action) => ({
      id: action.id,
      label: action.label,
      icon: action.icon,
      destructive: action.destructive,
      onClick: () => {
        onClose();
        action.run();
      },
    })),
  ];
}
