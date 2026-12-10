import type { StoreState } from '$store/renderer/types';
import {
  closeWorkspaceTab,
  moveWorkspace,
  reopenLastClosedWorkspaceTab,
  switchToWorkspaceTabByIndex,
  switchToNextWorkspaceTab,
  switchToPreviousWorkspaceTab,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import {
  selectCurrentWorkspaceTabId,
  selectLastClosedWorkspaceTab,
  selectWorkspaceTabOrder,
} from '$store/renderer/slices/tab-state/tab-state-selectors';
import {
  closeFocusedPanelTab,
  openBlankWorkingPanel,
  reopenClosedPanelColumn,
  reopenClosedTab,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import {
  selectFocusedPanel,
  selectFocusedPanelId,
  selectLastPanelClose,
  selectPanels,
} from '$store/renderer/slices/panel-layout/panel-layout-selectors';
import { toggleSidebar } from '$store/renderer/slices/ui-layout/ui-layout-slice';
import { resolveWindowEmptyDestination } from './window-empty-destination';
import type { KeyboardShortcut } from '$lib/utils/keyboardShortcuts';
import { m } from '$shared/paraglide/messages.js';
import { SHORTCUTS, getShortcutChord } from '$lib/utils/shortcuts';
import {
  isEventClaimedByCustomBinding,
  SHORTCUT_DEFAULTS,
  shortcutDefault,
  type ShortcutId,
} from '$lib/utils/shortcut-bindings';
import {
  selectMachineRailEnabled,
  selectMachineRailItems,
} from '$store/renderer/slices/machine-rail/machine-rail-selectors';
import { selectRailMachineRequested } from '$store/renderer/slices/machine-rail/machine-rail-slice';
import { getPanelKeyboardShortcuts } from '$features/layout/panel-keyboard-shortcuts.svelte';
import type { WorkspaceTabMovedEventDetail } from './workspace-tab-move-event';

export type WorkspaceTabDirection = 'next' | 'previous';

interface WorkspaceTabNavigationStore {
  readonly state: StoreState;
  dispatch(
    action:
      | ReturnType<typeof switchToNextWorkspaceTab>
      | ReturnType<typeof switchToPreviousWorkspaceTab>
      | ReturnType<typeof switchToWorkspaceTabByIndex>
      | ReturnType<typeof closeWorkspaceTab>
      | ReturnType<typeof moveWorkspace>
      | ReturnType<typeof reopenLastClosedWorkspaceTab>
      | ReturnType<typeof closeFocusedPanelTab>
      | ReturnType<typeof openBlankWorkingPanel>
      | ReturnType<typeof reopenClosedPanelColumn>
      | ReturnType<typeof reopenClosedTab>
      | ReturnType<typeof toggleSidebar>
      | ReturnType<typeof selectRailMachineRequested>,
  ): unknown;
}

type RegisterShortcut = (shortcut: KeyboardShortcut) => void;

export type WorkspaceTabMoveDirection = 'left' | 'right';

export function moveActiveWorkspaceTab(
  store: WorkspaceTabNavigationStore,
  direction: WorkspaceTabMoveDirection,
): string | null {
  const order = selectWorkspaceTabOrder.select(store.state);
  const workspaceId = selectCurrentWorkspaceTabId.select(store.state);
  if (!workspaceId) return null;
  const currentIndex = order.indexOf(workspaceId);
  const targetIndex = currentIndex + (direction === 'left' ? -1 : 1);
  const targetWorkspaceId = order[targetIndex];
  if (currentIndex < 0 || !targetWorkspaceId) return null;
  store.dispatch(
    moveWorkspace(workspaceId, targetWorkspaceId, direction === 'left' ? 'before' : 'after'),
  );
  return workspaceId;
}

interface RegisterWorkspaceTabShortcutsOptions {
  isMac: boolean;
  register: RegisterShortcut;
  store: WorkspaceTabNavigationStore;
  getCurrentPath: () => string;
  navigate: (path: string) => unknown;
  openNewWorkspace: () => void;
  /** Includes an unconfirmed reorder already displayed by the rail. */
  getRailMachineIds?: () => readonly string[];
  onCreateAgent?: (workspaceId: string) => void;
  onCreateNote?: (workspaceId: string) => void;
  onCreateTerminal?: (workspaceId: string) => void;
  onCreateBrowser?: (workspaceId: string) => void;
  onWorkspaceTabMoved?: (detail: WorkspaceTabMovedEventDetail) => void;
  /** Closes the app window once the last workspace tab is gone; omitted on the web build. */
  closeWindow?: () => unknown;
  resolveBinding?: (id: ShortcutId) => string;
}

/**
 * The current tab id only while it is in the tab strip. `loadWorkspaceTabsState`
 * keeps a persisted `currentTabId` the normalized stacks omit, so a non-null id
 * is not enough to prove a reachable tab.
 */
function selectReachableWorkspaceTabId(state: StoreState): string | null {
  const workspaceId = selectCurrentWorkspaceTabId.select(state);
  if (!workspaceId) return null;
  return selectWorkspaceTabOrder.select(state).includes(workspaceId) ? workspaceId : null;
}

function navigateToSelectedWorkspace(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  navigate: (path: string) => unknown,
): string | null {
  const workspaceId = selectReachableWorkspaceTabId(store.state);
  const nextPath = workspaceId
    ? `/workspace/${workspaceId}`
    : resolveWindowEmptyDestination(store.state);
  if (currentPath !== nextPath) navigate(nextPath);
  return workspaceId;
}

function closeWorkspaceTabById(
  store: WorkspaceTabNavigationStore,
  workspaceId: string,
  currentPath: string,
  navigate: (path: string) => unknown,
): string {
  store.dispatch(closeWorkspaceTab(workspaceId));
  navigateToSelectedWorkspace(store, currentPath, navigate);
  return workspaceId;
}

function resolveWorkspaceTabToClose(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
): string | null {
  const match = currentPath.match(/^\/workspace\/([^/]+)/);
  const workspaceId = match?.[1];
  if (workspaceId) return workspaceId === 'new' ? null : workspaceId;

  return null;
}

export function cycleWorkspaceTab(
  store: WorkspaceTabNavigationStore,
  direction: WorkspaceTabDirection,
  currentPath: string,
  navigate: (path: string) => unknown,
): string | null {
  if (currentPath === '/') {
    return selectWorkspaceTabByPosition(
      store,
      direction === 'next' ? 0 : 'last',
      currentPath,
      navigate,
    );
  }

  store.dispatch(
    direction === 'next' ? switchToNextWorkspaceTab() : switchToPreviousWorkspaceTab(),
  );
  const workspaceId = selectCurrentWorkspaceTabId.select(store.state);
  if (!workspaceId) return null;

  const nextPath = `/workspace/${workspaceId}`;
  if (currentPath !== nextPath) navigate(nextPath);
  return workspaceId;
}

export function closeActiveWorkspaceTab(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  navigate: (path: string) => unknown,
): string | null {
  const workspaceId = resolveWorkspaceTabToClose(store, currentPath);
  if (!workspaceId) return null;

  return closeWorkspaceTabById(store, workspaceId, currentPath, navigate);
}

/** Close focused content, collapsing its structural column when it becomes empty. */
export function closeActivePanelTab(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  availableCanvasWidth?: number,
): string | null {
  const workspaceId = resolveWorkspaceTabToClose(store, currentPath);
  if (!workspaceId) return null;

  const panel = selectFocusedPanel.select(store.state, workspaceId);
  if (!panel) return null;

  const activeTab = panel.tabs.find((tab) => tab.id === panel.activeTabId);
  const isEmpty = panel.tabs.length === 0 && panel.activeTabId === null;
  const canRemovePanel =
    Object.keys(selectPanels.select(store.state, workspaceId)).length > 1 &&
    (isEmpty ||
      (panel.tabs.length === 1 && activeTab !== undefined && activeTab.closable !== false));
  if ((!activeTab || activeTab.closable === false) && !canRemovePanel) return null;

  const measuredWidth =
    availableCanvasWidth ??
    getPanelKeyboardShortcuts(workspaceId)?.availableCanvasWidth ??
    undefined;
  store.dispatch(closeFocusedPanelTab(workspaceId, undefined, measuredWidth));
  return activeTab?.id ?? panel.id;
}

export type CloseTabCascadeLevel = 'panel' | 'workspace' | 'window';

interface CloseTabCascadeOptions {
  navigate: (path: string) => unknown;
  closeWindow?: () => unknown;
  availableCanvasWidth?: number;
}

/**
 * True when a restored layout has nothing left to close without emptying its
 * final panel — either already empty, or down to one panel with a single
 * closable tab (kept intact when the workspace tab closes).
 */
function shouldCloseWorkspaceTabInsteadOfPanel(
  layout: StoreState['panelLayout']['byWorkspaceId'][string],
): boolean {
  const panels = Object.values(layout.panels);
  if (panels.length === 0) return true;
  if (panels.length > 1) return false;

  const [solePanel] = panels;
  if (solePanel.tabs.length === 0) return true;
  if (solePanel.tabs.length > 1) return false;

  const [soleTab] = solePanel.tabs;
  return soleTab.closable !== false && solePanel.activeTabId === soleTab.id;
}

/**
 * Workspace level: route to the current tab. The reducer allows a null or
 * unreachable current id while tabs remain (restored tabs never become
 * current; a persisted id may be absent from the loaded stacks), so select
 * the first surviving tab first rather than treating that as empty.
 */
function navigateToRemainingWorkspace(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  navigate: (path: string) => unknown,
): void {
  if (!selectReachableWorkspaceTabId(store.state)) {
    store.dispatch(switchToWorkspaceTabByIndex(0));
  }
  navigateToSelectedWorkspace(store, currentPath, navigate);
}

/** Window level: close the window, or on the web build show the empty-window destination. */
function closeEmptyWindow(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  { navigate, closeWindow }: CloseTabCascadeOptions,
): CloseTabCascadeLevel | null {
  if (!closeWindow) {
    navigateToSelectedWorkspace(store, currentPath, navigate);
    return null;
  }
  closeWindow();
  return 'window';
}

/**
 * Cmd+W: close focused panel content while another panel or stacked tab
 * remains; on the last open panel (single panel with at most one closable
 * tab), keep that panel intact and close the workspace tab instead; once no
 * workspace tab remains close the window. Non-closable tabs stop the cascade
 * at the panel level.
 */
export function closeActiveTabCascade(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  options: CloseTabCascadeOptions,
): CloseTabCascadeLevel | null {
  const workspaceId = resolveWorkspaceTabToClose(store, currentPath);
  if (!workspaceId) {
    if (selectWorkspaceTabOrder.select(store.state).length > 0) return null;
    return closeEmptyWindow(store, currentPath, options);
  }

  const layout = store.state.panelLayout.byWorkspaceId[workspaceId];
  if (!layout || layout.restoreStatus === 'pending') return null;

  if (!shouldCloseWorkspaceTabInsteadOfPanel(layout)) {
    return closeActivePanelTab(store, currentPath, options.availableCanvasWidth) !== null
      ? 'panel'
      : null;
  }

  store.dispatch(closeWorkspaceTab(workspaceId));
  if (selectWorkspaceTabOrder.select(store.state).length > 0) {
    navigateToRemainingWorkspace(store, currentPath, options.navigate);
    return 'workspace';
  }
  return closeEmptyWindow(store, currentPath, options) ?? 'workspace';
}

export function reopenWorkspaceTab(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  navigate: (path: string) => unknown,
): string | null {
  store.dispatch(reopenLastClosedWorkspaceTab());
  return navigateToSelectedWorkspace(store, currentPath, navigate);
}

/**
 * Contextual Cmd+Shift+T: reopen the newest panel column, panel tab, or
 * workspace tab by comparing close timestamps across both slices.
 */
export function reopenPanelOrWorkspaceTab(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
  navigate: (path: string) => unknown,
): 'column' | 'tab' | 'workspace' | null {
  const match = currentPath.match(/^\/workspace\/([^/]+)/);
  const workspaceId = match && match[1] !== 'new' ? match[1] : null;

  const lastClosedWorkspace = selectLastClosedWorkspaceTab.select(store.state);
  const lastPanelClose = workspaceId ? selectLastPanelClose.select(store.state, workspaceId) : null;

  if (
    workspaceId &&
    lastPanelClose &&
    (!lastClosedWorkspace || lastPanelClose.closedAt >= lastClosedWorkspace.closedAt)
  ) {
    if (lastPanelClose.kind === 'column') {
      store.dispatch(reopenClosedPanelColumn(workspaceId));
      return 'column';
    }
    store.dispatch(reopenClosedTab(workspaceId));
    return lastPanelClose.kind;
  }

  if (lastClosedWorkspace) {
    reopenWorkspaceTab(store, currentPath, navigate);
    return 'workspace';
  }

  return null;
}

/** Cmd+T: insert a pristine blank column immediately right of the focused column. */
export function openNewPanel(
  store: WorkspaceTabNavigationStore,
  currentPath: string,
): string | null {
  const match = currentPath.match(/^\/workspace\/([^/]+)/);
  const workspaceId = match && match[1] !== 'new' ? match[1] : null;
  if (!workspaceId) return null;

  const action = openBlankWorkingPanel(workspaceId);
  store.dispatch(action);
  return selectFocusedPanelId.select(store.state, workspaceId);
}

export function selectWorkspaceTabByPosition(
  store: WorkspaceTabNavigationStore,
  position: number | 'last',
  currentPath: string,
  navigate: (path: string) => unknown,
): string | null {
  const tabOrder = selectWorkspaceTabOrder.select(store.state);
  const index = position === 'last' ? tabOrder.length - 1 : position;
  if (index < 0 || index >= tabOrder.length) return null;

  store.dispatch(switchToWorkspaceTabByIndex(index));
  return navigateToSelectedWorkspace(store, currentPath, navigate);
}

export function registerWorkspaceTabShortcuts({
  isMac,
  register,
  store,
  getCurrentPath,
  navigate,
  openNewWorkspace,
  getRailMachineIds,
  onCreateAgent,
  onCreateNote,
  onCreateTerminal,
  onCreateBrowser,
  onWorkspaceTabMoved,
  closeWindow,
  resolveBinding,
}: RegisterWorkspaceTabShortcutsOptions): void {
  const mod = isMac ? { meta: true } : { ctrl: true };
  const sidebarChord = getShortcutChord('TOGGLE_SIDEBAR', isMac);
  const withRoute = (action: (currentPath: string) => unknown) => () => action(getCurrentPath());
  const withWorkspace = (action: (workspaceId: string) => void) => () => {
    const match = getCurrentPath().match(/^\/workspace\/([^/]+)/);
    if (match?.[1] && match[1] !== 'new') action(match[1]);
  };
  const effective = (id: ShortcutId) =>
    resolveBinding ? { binding: () => resolveBinding(id) } : {};
  const resolve = (id: ShortcutId) => resolveBinding?.(id) ?? shortcutDefault(id);

  register({
    ...effective('global.new-space'),
    ...mod,
    key: 'n',
    global: true,
    description: m.workspace_shortcuts_newSpace_description(),
    action: openNewWorkspace,
  });
  register({
    ...effective('panel.toggle-sidebar'),
    ...sidebarChord,
    global: true,
    description: SHORTCUTS.TOGGLE_SIDEBAR.label,
    action: () => store.dispatch(toggleSidebar()),
  });
  register({
    ...effective('navigation.new-tab'),
    ...mod,
    key: 't',
    global: true,
    description: m.workspace_shortcuts_newPanel_description(),
    action: withRoute((path) => openNewPanel(store, path)),
  });
  for (const [id, key, description, action] of [
    ['workspace.new-agent', 'a', m.ui_shortcuts_newAgent_label(), onCreateAgent],
    [
      'workspace.new-note',
      'n',
      m.layout_panelEmptyState_newItem_tooltip({
        label: m.layout_panelEmptyState_note_label(),
      }),
      onCreateNote,
    ],
    [
      'workspace.new-terminal',
      't',
      m.layout_panelEmptyState_newItem_tooltip({
        label: m.layout_panelEmptyState_terminal_label(),
      }),
      onCreateTerminal,
    ],
    [
      'workspace.new-browser',
      'b',
      m.layout_panelEmptyState_newItem_tooltip({
        label: m.layout_panelEmptyState_browser_label(),
      }),
      onCreateBrowser,
    ],
  ] as const) {
    if (!action) continue;
    register({
      ...effective(id),
      ...mod,
      key,
      alt: true,
      global: true,
      allowInTerminal: true,
      description,
      action: withWorkspace(action),
    });
  }
  register({
    ...effective('navigation.close-tab'),
    ...mod,
    key: 'w',
    global: true,
    description: m.workspace_shortcuts_closePanelTab_description(),
    action: withRoute((path) => closeActiveTabCascade(store, path, { navigate, closeWindow })),
  });
  register({
    ...effective('navigation.close-space-tab'),
    ...mod,
    key: 'w',
    shift: true,
    global: true,
    description: m.workspace_shortcuts_closeSpaceTab_description(),
    action: withRoute((path) => closeActiveWorkspaceTab(store, path, navigate)),
  });
  register({
    ...effective('navigation.reopen-tab'),
    ...mod,
    key: 't',
    shift: true,
    global: true,
    description: m.workspace_shortcuts_reopenClosedTabOrSpace_description(),
    action: withRoute((path) => reopenPanelOrWorkspaceTab(store, path, navigate)),
  });

  register({
    ...effective('navigation.move-space-tab-left'),
    ...mod,
    key: 'ArrowLeft',
    alt: true,
    shift: true,
    global: true,
    description: SHORTCUTS.MOVE_SPACE_TAB_LEFT.label,
    action: () => {
      const workspaceId = moveActiveWorkspaceTab(store, 'left');
      if (!workspaceId) return;
      onWorkspaceTabMoved?.({
        workspaceId,
        position: selectWorkspaceTabOrder.select(store.state).indexOf(workspaceId) + 1,
      });
    },
  });
  register({
    ...effective('navigation.move-space-tab-right'),
    ...mod,
    key: 'ArrowRight',
    alt: true,
    shift: true,
    global: true,
    description: SHORTCUTS.MOVE_SPACE_TAB_RIGHT.label,
    action: () => {
      const workspaceId = moveActiveWorkspaceTab(store, 'right');
      if (!workspaceId) return;
      onWorkspaceTabMoved?.({
        workspaceId,
        position: selectWorkspaceTabOrder.select(store.state).indexOf(workspaceId) + 1,
      });
    },
  });

  for (const [direction, shift] of [
    ['next', false],
    ['previous', true],
  ] as const) {
    register({
      ...effective(direction === 'next' ? 'global.next-space' : 'global.previous-space'),
      key: 'Tab',
      ctrl: true,
      shift,
      global: true,
      description:
        direction === 'next'
          ? m.workspace_shortcuts_nextSpaceTab_description()
          : m.workspace_shortcuts_previousSpaceTab_description(),
      action: withRoute((path) => cycleWorkspaceTab(store, direction, path, navigate)),
    });
    // Mac-style Mod+Shift+] / [ (Safari, Chrome, Terminal). A separate row so Ctrl+Tab
    // customizations stay untouched. preferLocal lets the terminal drawer (2+ terminals) and
    // the Windows/Linux code editor (Fold/Unfold) claim the chord first; workspace switching
    // is the fallback, including from terminals in columns.
    const altId = direction === 'next' ? 'global.next-space-alt' : 'global.previous-space-alt';
    register({
      ...effective(altId),
      ...mod,
      key: direction === 'next' ? '}' : '{',
      shift: true,
      global: true,
      allowInTerminal: true,
      preferLocal: true,
      enabled: (event) =>
        !resolveBinding || !isEventClaimedByCustomBinding(altId, event, resolveBinding, isMac),
      description:
        direction === 'next'
          ? m.workspace_shortcuts_nextSpaceTab_description()
          : m.workspace_shortcuts_previousSpaceTab_description(),
      action: withRoute((path) => cycleWorkspaceTab(store, direction, path, navigate)),
    });
  }

  const selectTab = (digit: number) => {
    if (digit === 1) navigate('/');
    else
      selectWorkspaceTabByPosition(
        store,
        digit === 9 ? 'last' : digit - 2,
        getCurrentPath(),
        navigate,
      );
  };
  for (let digit = 1; digit <= 9; digit++) {
    register({
      ...mod,
      key: String(digit),
      binding: () => resolve('navigation.go-to-device').replace(/([1-8])-9$/, String(digit)),
      global: true,
      allowInTerminal: true,
      enabled: (event) =>
        selectMachineRailEnabled.select(store.state) &&
        !isEventClaimedByCustomBinding('navigation.go-to-device', event, resolve, isMac),
      description: m.machineRail_nav_ariaLabel(),
      action: () => {
        const ids =
          getRailMachineIds?.() ??
          selectMachineRailItems.select(store.state).map((item) => item.id);
        const id = ids[digit === 9 ? ids.length - 1 : digit - 1];
        if (id) store.dispatch(selectRailMachineRequested(id));
      },
    });
  }
  // Keep the familiar workspace digits while the machine rail is off, unless a user binding owns them.
  for (let digit = 1; digit <= 9; digit++) {
    register({
      ...mod,
      key: String(digit),
      binding: () =>
        SHORTCUT_DEFAULTS['navigation.go-to-device'].replace(/([1-8])-9$/, String(digit)),
      global: true,
      allowInTerminal: true,
      enabled: (event) =>
        !selectMachineRailEnabled.select(store.state) &&
        resolve('navigation.go-to-tab') === SHORTCUT_DEFAULTS['navigation.go-to-tab'] &&
        !isEventClaimedByCustomBinding('navigation.go-to-device', event, resolve, isMac),
      description: m.ui_shortcuts_goToTab_label(),
      action: () => selectTab(digit),
    });
  }
  for (let digit = 1; digit <= 9; digit++) {
    register({
      binding: () => resolve('navigation.go-to-tab').replace(/([1-8])-9$/, String(digit)),
      ...mod,
      alt: true,
      key: String(digit),
      global: true,
      allowInTerminal: true,
      enabled: (event) =>
        !isEventClaimedByCustomBinding('navigation.go-to-tab', event, resolve, isMac),
      description:
        digit === 1
          ? m.home_navigation_description()
          : digit === 9
            ? m.workspace_shortcuts_selectLastSpaceTab_description()
            : m.workspace_shortcuts_selectSpaceTab_description({ digit }),
      action: () => selectTab(digit),
    });
  }
}
