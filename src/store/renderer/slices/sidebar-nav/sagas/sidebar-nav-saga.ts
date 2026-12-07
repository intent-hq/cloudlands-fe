import { call, fork, put, take, takeEvery, type SagaGenerator } from 'typed-redux-saga';

import {
  namespaceBackendKey,
  selectActiveBackendId,
} from '../../../utils/backend-storage-namespace';
import { getLocalStorageJSON, setLocalStorageJSON } from '../../../utils/safe-local-storage-saga';
import {
  persistSharedPreference,
  sharedPreferenceSaga,
  watchSharedPreference,
  type SharedPreferenceSagaOptions,
} from '../../../utils/shared-preference-saga';
import { sidebarSectionNavigationSaga } from './sidebar-section-navigation-saga';
import { withRevealedTab } from '$lib/components/workspace/multi-select-sidebar-tabs';
import { connectionsListReceived } from '../../connections/connections-slice';
import { workspaceMounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import {
  selectChiefActiveAgentId,
  selectHiddenSidebarTabIds,
  selectMultiSelectSidebarSelectedTabIds,
  selectLocalPinnedWorkspaceIds,
  selectWorkspaceCollapsedNoteIds,
  selectWorkspaceExpandedNoteIds,
  selectWorkspaceNoteOrder,
} from '../sidebar-nav-selectors';
import {
  cancelSidebarSectionNavigation,
  CHIEF_ACTIVE_AGENT_ID_KEY,
  HIDDEN_SIDEBAR_TABS_KEY,
  hydrateSidebarNav,
  hydrateWorkspaceSidebarUi,
  MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX,
  MULTISELECT_SIDEBAR_TAB_ORDER_KEY,
  PINNED_WORKSPACES_KEY,
  revealSidebarTabRequested,
  showSidebarTabRequested,
  setChiefActiveAgentId,
  setMultiSelectSidebarSelectedTabs,
  setSidebarTabHidden,
  setWorkspaceAutoArchiveDisabled,
  setWorkspaceLabel,
  setWorkspaceNoteOrder,
  togglePinWorkspace,
  toggleWorkspaceCollapsedNote,
  setWorkspaceNoteExpanded,
  WORKSPACE_EXPANDED_NOTES_PREFIX,
  WORKSPACE_COLLAPSED_NOTES_PREFIX,
  WORKSPACE_NOTE_ORDER_PREFIX,
} from '../sidebar-nav-slice';
import {
  setWorkspaceLabelWorker,
  togglePinWithLabel,
  watchAuthoritativeWorkspaceLabels,
  watchPinLabelMigration,
} from './workspace-label-saga';
import {
  setWorkspaceAutoArchiveDisabledWorker,
  watchAuthoritativeAutoArchiveDisabled,
} from './workspace-auto-archive-saga';

function pinnedWorkspacesKey(backendId: string): string {
  return namespaceBackendKey(PINNED_WORKSPACES_KEY, backendId);
}

function chiefActiveAgentIdKey(backendId: string): string {
  return namespaceBackendKey(CHIEF_ACTIVE_AGENT_ID_KEY, backendId);
}

function multiSelectTabOrderKey(backendId: string): string {
  return namespaceBackendKey(MULTISELECT_SIDEBAR_TAB_ORDER_KEY, backendId);
}

// Per-workspace keys embed backend-specific workspace IDs, so they are
// backend-namespaced too (local keeps the legacy un-prefixed key).
function selectedTabsKey(backendId: string, workspaceId: string): string {
  return namespaceBackendKey(
    `${MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX}${workspaceId}`,
    backendId,
  );
}

function noteOrderKey(backendId: string, workspaceId: string): string {
  return namespaceBackendKey(`${WORKSPACE_NOTE_ORDER_PREFIX}${workspaceId}`, backendId);
}

function collapsedNotesKey(backendId: string, workspaceId: string): string {
  return namespaceBackendKey(`${WORKSPACE_COLLAPSED_NOTES_PREFIX}${workspaceId}`, backendId);
}

function expandedNotesKey(backendId: string, workspaceId: string): string {
  return namespaceBackendKey(`${WORKSPACE_EXPANDED_NOTES_PREFIX}${workspaceId}`, backendId);
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined;
}

/** A display choice, not host data: one list for every host view of this app. */
const hiddenSidebarTabsPreference: SharedPreferenceSagaOptions<string[]> = {
  key: HIDDEN_SIDEBAR_TABS_KEY,
  scope: 'app',
  parse: stringArray,
  hydrate: (hidden, source) =>
    hidden !== undefined || source === 'storage'
      ? hydrateSidebarNav({ hiddenSidebarTabIds: hidden ?? [] })
      : null,
  persistOn: setSidebarTabHidden,
  select: selectHiddenSidebarTabIds.effect,
};

/** Pins belong to one host; that host's other views follow a change. */
const pinnedWorkspacesPreference: SharedPreferenceSagaOptions<string[]> = {
  *key() {
    return pinnedWorkspacesKey(yield* selectActiveBackendId());
  },
  scope: 'host',
  parse: stringArray,
  hydrate: (pinned, source) =>
    source === 'storage' ? hydrateSidebarNav({ pinnedWorkspaceIds: pinned ?? [] }) : null,
  select: selectLocalPinnedWorkspaceIds.effect,
};

function* hydrateSidebarNavState(): SagaGenerator<void> {
  try {
    const backendId = yield* selectActiveBackendId();
    const data: Parameters<typeof hydrateSidebarNav>[0] = {};
    const pinned = stringArray(
      yield* call(getLocalStorageJSON<unknown>, pinnedWorkspacesKey(backendId)),
    );
    if (pinned !== undefined) data.pinnedWorkspaceIds = pinned;

    const chiefAgentId = yield* call(
      getLocalStorageJSON<unknown>,
      chiefActiveAgentIdKey(backendId),
    );
    if (chiefAgentId === null || typeof chiefAgentId === 'string') {
      data.chiefActiveAgentId = chiefAgentId;
    }

    const tabOrder = stringArray(
      yield* call(getLocalStorageJSON<unknown>, multiSelectTabOrderKey(backendId)),
    );
    if (tabOrder !== undefined) data.multiSelectTabOrder = tabOrder;

    if (Object.keys(data).length > 0) yield* put(hydrateSidebarNav(data));
  } catch {
    // Hydration is best-effort; malformed or unavailable storage is ignored.
  }
}

function* handleTogglePinWorkspace(
  action: ReturnType<typeof togglePinWorkspace>,
): SagaGenerator<void> {
  try {
    yield* call(togglePinWithLabel, action);
  } catch {
    // A label write failure is surfaced by its own worker; keep persisting local pins.
  }
  yield* persistSharedPreference(pinnedWorkspacesPreference);
}

function* persistChiefActiveAgentId(): SagaGenerator<void> {
  try {
    yield* call(
      setLocalStorageJSON,
      chiefActiveAgentIdKey(yield* selectActiveBackendId()),
      yield* selectChiefActiveAgentId.effect(),
    );
  } catch {
    // Storage failures are non-fatal and must not terminate the watcher.
  }
}

function* hydrateWorkspaceSidebarUiState(
  action: ReturnType<typeof workspaceMounted>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  if (!workspaceId) return;
  try {
    const backendId = yield* selectActiveBackendId();
    const data: {
      selectedTabIds?: string[];
      noteOrder?: string[];
      collapsedNoteIds?: string[];
      expandedNoteIds?: string[];
    } = {};
    const selectedTabIds = stringArray(
      yield* call(getLocalStorageJSON<unknown>, selectedTabsKey(backendId, workspaceId)),
    );
    if (selectedTabIds !== undefined) data.selectedTabIds = selectedTabIds;
    const noteOrder = stringArray(
      yield* call(getLocalStorageJSON<unknown>, noteOrderKey(backendId, workspaceId)),
    );
    if (noteOrder !== undefined) data.noteOrder = noteOrder;
    const collapsedNoteIds = stringArray(
      yield* call(getLocalStorageJSON<unknown>, collapsedNotesKey(backendId, workspaceId)),
    );
    if (collapsedNoteIds !== undefined) data.collapsedNoteIds = collapsedNoteIds;
    const expandedNoteIds = stringArray(
      yield* call(getLocalStorageJSON<unknown>, expandedNotesKey(backendId, workspaceId)),
    );
    if (expandedNoteIds !== undefined) data.expandedNoteIds = expandedNoteIds;
    if (Object.keys(data).length > 0) yield* put(hydrateWorkspaceSidebarUi(workspaceId, data));
  } catch {
    // Hydration is best-effort; malformed or unavailable storage is ignored.
  }
}

function* handleWorkspaceSelectedTabs(
  action: ReturnType<typeof setMultiSelectSidebarSelectedTabs>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  yield* put(cancelSidebarSectionNavigation(workspaceId));
  try {
    yield* call(
      setLocalStorageJSON,
      selectedTabsKey(yield* selectActiveBackendId(), workspaceId),
      yield* selectMultiSelectSidebarSelectedTabIds.effect(workspaceId),
    );
  } catch {
    // Storage failures are non-fatal and must not terminate the watcher.
  }
}

/**
 * Add a section to a workspace's selected tabs before it mounts. The saved
 * choice wins over memory because mount hydration re-reads storage; the
 * selection action then persists the merged list, so hydration agrees.
 */
function* revealSidebarTab(
  action: ReturnType<typeof revealSidebarTabRequested>,
): SagaGenerator<void> {
  const [workspaceId, tabId] = action.payload;
  try {
    const stored = stringArray(
      yield* call(
        getLocalStorageJSON<unknown>,
        selectedTabsKey(yield* selectActiveBackendId(), workspaceId),
      ),
    );
    const current = stored ?? (yield* selectMultiSelectSidebarSelectedTabIds.effect(workspaceId));
    const next = withRevealedTab(current, tabId);
    if (next.length === current.length && next.every((id, index) => id === current[index])) return;
    yield* put(setMultiSelectSidebarSelectedTabs(workspaceId, next));
  } catch {
    // Best-effort: the workspace still opens with its saved tabs.
  }
}

function* showSidebarTab(action: ReturnType<typeof showSidebarTabRequested>): SagaGenerator<void> {
  const [workspaceId, tabId] = action.payload;
  try {
    const stored = stringArray(
      yield* call(
        getLocalStorageJSON<unknown>,
        selectedTabsKey(yield* selectActiveBackendId(), workspaceId),
      ),
    );
    const current = stored ?? (yield* selectMultiSelectSidebarSelectedTabIds.effect(workspaceId));
    if (current.includes(tabId)) return;
    yield* put(setMultiSelectSidebarSelectedTabs(workspaceId, [tabId]));
  } catch {
    const current = yield* selectMultiSelectSidebarSelectedTabIds.effect(workspaceId);
    if (!current.includes(tabId)) {
      yield* put(setMultiSelectSidebarSelectedTabs(workspaceId, [tabId]));
    }
  }
}

function* persistWorkspaceNoteOrder(
  action: ReturnType<typeof setWorkspaceNoteOrder>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  try {
    yield* call(
      setLocalStorageJSON,
      noteOrderKey(yield* selectActiveBackendId(), workspaceId),
      yield* selectWorkspaceNoteOrder.effect(workspaceId),
    );
  } catch {
    // Storage failures are non-fatal and must not terminate the watcher.
  }
}

function* persistWorkspaceCollapsedNotes(
  action:
    ReturnType<typeof toggleWorkspaceCollapsedNote> | ReturnType<typeof setWorkspaceNoteExpanded>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  try {
    yield* call(
      setLocalStorageJSON,
      collapsedNotesKey(yield* selectActiveBackendId(), workspaceId),
      yield* selectWorkspaceCollapsedNoteIds.effect(workspaceId),
    );
    yield* call(
      setLocalStorageJSON,
      expandedNotesKey(yield* selectActiveBackendId(), workspaceId),
      yield* selectWorkspaceExpandedNoteIds.effect(workspaceId),
    );
  } catch {
    // Storage failures are non-fatal and must not terminate the watcher.
  }
}

/**
 * Backend switched (activeId flips via the boot connections:list refresh after
 * the window reloads): re-hydrate the per-backend keys from the incoming
 * backend's namespace, resetting to empty where it has none so the previous
 * backend's pins/tab order don't linger.
 */
function* watchBackendSwitch(): SagaGenerator<void> {
  let lastBackendId = yield* selectActiveBackendId();
  while (true) {
    yield* take(connectionsListReceived);
    const backendId = yield* selectActiveBackendId();
    if (backendId === lastBackendId) continue;
    lastBackendId = backendId;
    try {
      const pinned = stringArray(
        yield* call(getLocalStorageJSON<unknown>, pinnedWorkspacesKey(backendId)),
      );
      const chiefAgentId = yield* call(
        getLocalStorageJSON<unknown>,
        chiefActiveAgentIdKey(backendId),
      );
      const tabOrder = stringArray(
        yield* call(getLocalStorageJSON<unknown>, multiSelectTabOrderKey(backendId)),
      );
      yield* put(
        hydrateSidebarNav({
          pinnedWorkspaceIds: pinned ?? [],
          chiefActiveAgentId: typeof chiefAgentId === 'string' ? chiefAgentId : null,
          multiSelectTabOrder: tabOrder ?? [],
        }),
      );
    } catch {
      // Backend-specific hydration is best-effort; keep watching future switches.
    }
  }
}

export function* sidebarNavSaga(): SagaGenerator<void> {
  yield* fork(sidebarSectionNavigationSaga);
  yield* call(hydrateSidebarNavState);
  yield* sharedPreferenceSaga(hiddenSidebarTabsPreference);
  yield* watchSharedPreference(pinnedWorkspacesPreference);
  yield* fork(watchBackendSwitch);
  yield* fork(watchPinLabelMigration);
  yield* fork(watchAuthoritativeWorkspaceLabels);
  yield* fork(watchAuthoritativeAutoArchiveDisabled);
  yield* takeEvery(togglePinWorkspace, handleTogglePinWorkspace);
  yield* takeEvery(setWorkspaceLabel, setWorkspaceLabelWorker);
  yield* takeEvery(setWorkspaceAutoArchiveDisabled, setWorkspaceAutoArchiveDisabledWorker);
  yield* takeEvery(setChiefActiveAgentId, persistChiefActiveAgentId);
  yield* takeEvery(workspaceMounted, hydrateWorkspaceSidebarUiState);
  yield* takeEvery(setMultiSelectSidebarSelectedTabs, handleWorkspaceSelectedTabs);
  yield* takeEvery(revealSidebarTabRequested, revealSidebarTab);
  yield* takeEvery(showSidebarTabRequested, showSidebarTab);
  yield* takeEvery(setWorkspaceNoteOrder, persistWorkspaceNoteOrder);
  yield* takeEvery(
    [toggleWorkspaceCollapsedNote, setWorkspaceNoteExpanded],
    persistWorkspaceCollapsedNotes,
  );
}
