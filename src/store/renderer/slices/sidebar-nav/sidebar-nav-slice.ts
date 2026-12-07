/**
 * Sidebar Nav Slice
 *
 * Actions and reducer for the sidebar navigation state.
 */

import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { TabId } from '$lib/components/workspace/multi-select-sidebar-tabs';
import type { SidebarNavState } from './sidebar-nav-types';

// ── localStorage keys ──
export const PINNED_WORKSPACES_KEY = 'intent:pinned-workspaces';
/** Set once local pins have been copied to daemon labels; the pin key is kept for rollback. */
export const PINNED_WORKSPACES_LABEL_MIGRATION_KEY = 'intent:pinned-workspaces-label-migration';
export const CHIEF_ACTIVE_AGENT_ID_KEY = 'intent:chief-active-agent-id';
export const MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX = 'multiselect-sidebar-';
export const MULTISELECT_SIDEBAR_TAB_ORDER_KEY = 'multiselect-sidebar-tab-order';
export const HIDDEN_SIDEBAR_TABS_KEY = 'intent:hidden-sidebar-tabs';
export const WORKSPACE_NOTE_ORDER_PREFIX = 'workspace-note-order-';
export const WORKSPACE_COLLAPSED_NOTES_PREFIX = 'workspace-collapsed-notes-';
export const WORKSPACE_EXPANDED_NOTES_PREFIX = 'workspace-expanded-notes-';

// ── Initial State ──
export const initialState: SidebarNavState = {
  panelItem: null,
  onboardingActive: false,
  showCreateModal: false,
  createModalUsesHomeRepository: false,
  createModalPrefillRequest: 0,
  pinnedWorkspaceIds: [],
  multiSelectTabOrder: [],
  hiddenSidebarTabIds: [],
  multiSelectSelectedTabIdsByWorkspaceId: {},
  noteOrderByWorkspaceId: {},
  collapsedNoteIdsByWorkspaceId: {},
  expandedNoteIdsByWorkspaceId: {},
  chiefActiveAgentId: null,
  statsOverlayOpen: false,
  autoArchiveIdleAfterDays: null,
};

// ── Actions ──

// Onboarding
export const setOnboardingActive = createAction<[active: boolean]>(
  'sidebarNav/setOnboardingActive',
);

// Create modal
/**
 * Open or close the New Workspace dialog. Only Home's own New workspace button
 * passes `homeRepository`; other openers default to the last-used repository.
 */
export const setShowCreateModal = createAction<
  [show: boolean, options?: { homeRepository?: boolean }]
>('sidebarNav/setShowCreateModal');
/** Ask an already-open New Workspace dialog to apply a freshly written `workspace-prefill`. */
export const createModalPrefillRequested = createAction('sidebarNav/createModalPrefillRequested');

/**
 * Pin or unpin a workspace. On a daemon with label support this sets or clears
 * the `"pinned"` label; otherwise it toggles the local pin list.
 */
export const togglePinWorkspace = createAction<[id: string]>('sidebarNav/togglePinWorkspace');
/**
 * Set (string) or clear (`null`) a workspace's label via `workspace.update`.
 * Applied right away and rolled back with an error toast if the call fails.
 */
export const setWorkspaceLabel = createAction<[workspaceId: string, label: string | null]>(
  'sidebarNav/setWorkspaceLabel',
);
/**
 * Turn a workspace's auto-archive opt-out on (`true`) or off via
 * `workspace.update`. Applied right away and rolled back with an error toast
 * if the call fails.
 */
export const setWorkspaceAutoArchiveDisabled = createAction<
  [workspaceId: string, disabled: boolean]
>('sidebarNav/setWorkspaceAutoArchiveDisabled');
/**
 * Hydrate `workspace.autoArchiveIdleAfterDays` from the settings snapshot or a
 * `settings:changed` delta; `0` means idle auto-archive is off.
 */
export const autoArchiveIdleAfterDaysHydrated = createAction<[days: number]>(
  'sidebarNav/autoArchiveIdleAfterDaysHydrated',
);
/**
 * Forget the hydrated auto-archive setting when the settings authority (host
 * connection or owner admission) changes, so the previous host's value never
 * drives the menu while the new snapshot is read.
 */
export const autoArchiveIdleAfterDaysCleared = createAction(
  'sidebarNav/autoArchiveIdleAfterDaysCleared',
);
export const setMultiSelectSidebarSelectedTabs = createAction<
  [workspaceId: string, tabIds: string[]]
>('sidebarNav/setMultiSelectSidebarSelectedTabs');
/**
 * Add one section to a workspace's selected sidebar tabs, keeping its saved
 * group (or the default group when it has none). Used before navigating to a
 * workspace that has not mounted yet, so its stored choice is read first.
 */
export const revealSidebarTabRequested = createAction<[workspaceId: string, tabId: TabId]>(
  'sidebarNav/revealSidebarTabRequested',
);
/**
 * Switch a workspace's sidebar to `tabId` unless `tabId` is already selected
 * (preserving a multi-select group that already includes `tabId`).
 */
export const showSidebarTabRequested = createAction<[workspaceId: string, tabId: TabId]>(
  'sidebarNav/showSidebarTabRequested',
);
/** Hide or show one sidebar section's icon in the rail (Settings › Appearance, or its menu). */
export const setSidebarTabHidden = createAction<[tabId: string, hidden: boolean]>(
  'sidebarNav/setSidebarTabHidden',
);
export const activateSidebarSectionRequested = createAction<
  [workspaceId: string, sectionId: string, panelLayoutId?: string]
>('sidebarNav/activateSidebarSectionRequested');
export const cancelSidebarSectionNavigation = createAction<[workspaceId: string]>(
  'sidebarNav/cancelSidebarSectionNavigation',
);
export const setWorkspaceNoteOrder = createAction<[workspaceId: string, noteIds: string[]]>(
  'sidebarNav/setWorkspaceNoteOrder',
);
export const setChiefActiveAgentId = createAction<[agentId: string | null]>(
  'sidebarNav/setChiefActiveAgentId',
);
export const toggleWorkspaceCollapsedNote = createAction<[workspaceId: string, noteId: string]>(
  'sidebarNav/toggleWorkspaceCollapsedNote',
);

export const setWorkspaceNoteExpanded = createAction<
  [workspaceId: string, noteId: string, expanded: boolean]
>('sidebarNav/setWorkspaceNoteExpanded');

// Usage-stats overlay
export const setStatsOverlayOpen = createAction<[open: boolean]>('sidebarNav/setStatsOverlayOpen');

export const openPanel = createAction<[item: 'chief']>('sidebarNav/openPanel');
export const closePanel = createAction('sidebarNav/closePanel');

// Hydration from localStorage
type SidebarNavHydrationState = Partial<
  Pick<
    SidebarNavState,
    'pinnedWorkspaceIds' | 'multiSelectTabOrder' | 'chiefActiveAgentId' | 'hiddenSidebarTabIds'
  >
>;

export const hydrateSidebarNav = createAction(
  'sidebarNav/hydrate',
  (data: SidebarNavHydrationState) => data,
);

export const hydrateWorkspaceSidebarUi = createAction<
  [
    workspaceId: string,
    data: {
      selectedTabIds?: string[];
      noteOrder?: string[];
      collapsedNoteIds?: string[];
      expandedNoteIds?: string[];
    },
  ]
>('sidebarNav/hydrateWorkspaceSidebarUi');

// ── Reducer ──
export const sidebarNavReducer = createReducer<SidebarNavState>(initialState);
sidebarNavReducer.with(setOnboardingActive, (state, { payload: [active] }) => ({
  ...state,
  onboardingActive: active,
}));
sidebarNavReducer.with(setShowCreateModal, (state, { payload: [show, options] }) => ({
  ...state,
  showCreateModal: show,
  createModalUsesHomeRepository: show && options?.homeRepository === true,
}));
sidebarNavReducer.with(createModalPrefillRequested, (state) => ({
  ...state,
  createModalPrefillRequest: state.createModalPrefillRequest + 1,
}));
sidebarNavReducer.with(togglePinWorkspace, (state, { payload: [id] }) => {
  if (state.pinnedWorkspaceIds.includes(id)) {
    return {
      ...state,
      pinnedWorkspaceIds: state.pinnedWorkspaceIds.filter((wid) => wid !== id),
    };
  }
  return {
    ...state,
    pinnedWorkspaceIds: [...state.pinnedWorkspaceIds, id],
  };
});
sidebarNavReducer.with(autoArchiveIdleAfterDaysHydrated, (state, { payload: [days] }) => ({
  ...state,
  autoArchiveIdleAfterDays: days,
}));
sidebarNavReducer.with(autoArchiveIdleAfterDaysCleared, (state) => ({
  ...state,
  autoArchiveIdleAfterDays: null,
}));
sidebarNavReducer.with(
  setMultiSelectSidebarSelectedTabs,
  (state, { payload: [workspaceId, tabIds] }) => ({
    ...state,
    multiSelectSelectedTabIdsByWorkspaceId: {
      ...state.multiSelectSelectedTabIdsByWorkspaceId,
      [workspaceId]: tabIds,
    },
  }),
);
sidebarNavReducer.with(setSidebarTabHidden, (state, { payload: [tabId, hidden] }) => {
  const others = state.hiddenSidebarTabIds.filter((id) => id !== tabId);
  return { ...state, hiddenSidebarTabIds: hidden ? [...others, tabId] : others };
});
sidebarNavReducer.with(setWorkspaceNoteOrder, (state, { payload: [workspaceId, noteIds] }) => ({
  ...state,
  noteOrderByWorkspaceId: {
    ...state.noteOrderByWorkspaceId,
    [workspaceId]: noteIds,
  },
}));
sidebarNavReducer.with(setChiefActiveAgentId, (state, { payload: [agentId] }) => ({
  ...state,
  chiefActiveAgentId: agentId,
}));
sidebarNavReducer.with(
  toggleWorkspaceCollapsedNote,
  (state, { payload: [workspaceId, noteId] }) => {
    const current = state.collapsedNoteIdsByWorkspaceId[workspaceId] ?? [];
    const next = current.includes(noteId)
      ? current.filter((id) => id !== noteId)
      : [...current, noteId];
    return {
      ...state,
      collapsedNoteIdsByWorkspaceId: {
        ...state.collapsedNoteIdsByWorkspaceId,
        [workspaceId]: next,
      },
    };
  },
);
sidebarNavReducer.with(
  setWorkspaceNoteExpanded,
  (state, { payload: [workspaceId, noteId, expanded] }) => {
    const collapsed = (state.collapsedNoteIdsByWorkspaceId[workspaceId] ?? []).filter(
      (id) => id !== noteId,
    );
    const opened = (state.expandedNoteIdsByWorkspaceId?.[workspaceId] ?? []).filter(
      (id) => id !== noteId,
    );
    return {
      ...state,
      collapsedNoteIdsByWorkspaceId: {
        ...state.collapsedNoteIdsByWorkspaceId,
        [workspaceId]: expanded ? collapsed : [...collapsed, noteId],
      },
      expandedNoteIdsByWorkspaceId: {
        ...state.expandedNoteIdsByWorkspaceId,
        [workspaceId]: expanded ? [...opened, noteId] : opened,
      },
    };
  },
);
sidebarNavReducer.with(openPanel, (state, { payload: [item] }) => ({
  ...state,
  panelItem: item,
}));
sidebarNavReducer.with(closePanel, (state) => ({
  ...state,
  panelItem: null,
}));
sidebarNavReducer.with(setStatsOverlayOpen, (state, { payload: [open] }) => ({
  ...state,
  statsOverlayOpen: open,
}));
sidebarNavReducer.with(hydrateWorkspaceSidebarUi, (state, { payload: [workspaceId, data] }) => ({
  ...state,
  multiSelectSelectedTabIdsByWorkspaceId:
    data.selectedTabIds === undefined
      ? state.multiSelectSelectedTabIdsByWorkspaceId
      : {
          ...state.multiSelectSelectedTabIdsByWorkspaceId,
          [workspaceId]: data.selectedTabIds,
        },
  noteOrderByWorkspaceId:
    data.noteOrder === undefined
      ? state.noteOrderByWorkspaceId
      : {
          ...state.noteOrderByWorkspaceId,
          [workspaceId]: data.noteOrder,
        },
  expandedNoteIdsByWorkspaceId:
    data.expandedNoteIds === undefined
      ? state.expandedNoteIdsByWorkspaceId
      : { ...state.expandedNoteIdsByWorkspaceId, [workspaceId]: data.expandedNoteIds },
  collapsedNoteIdsByWorkspaceId:
    data.collapsedNoteIds === undefined
      ? state.collapsedNoteIdsByWorkspaceId
      : {
          ...state.collapsedNoteIdsByWorkspaceId,
          [workspaceId]: data.collapsedNoteIds,
        },
}));
sidebarNavReducer.with(hydrateSidebarNav, (state, { payload }) => ({
  ...state,
  ...payload,
}));
