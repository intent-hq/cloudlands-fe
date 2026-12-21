import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { runSaga as runReduxSaga, stdChannel, type Saga, type RunSagaOptions } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCollection,
  getItem,
  getItems,
} from '@themislib/themis/utils/collections/collection-utils';

// Provide the same Redux subscription context that selector watchers receive in the app.
// Tests publish already-reduced state through their existing action channel.
function runSaga<Action, State extends object, S extends Saga>(
  options: RunSagaOptions<Action, State>,
  saga: S,
  ...args: Parameters<S>
) {
  const listeners = new Set<() => void>();
  const input = options.channel;
  if (input) {
    const put = input.put.bind(input);
    input.put = (action) => {
      put(action);
      for (const listener of listeners) listener();
    };
  }
  return runReduxSaga(
    {
      ...options,
      context: {
        ...options.context,
        reduxStore: {
          // Legacy harnesses replace slices in place; present a fresh Redux root.
          getState: () => ({ ...options.getState?.() }),
          subscribe(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    },
    saga,
    ...args,
  );
}

const mocks = vi.hoisted(() => ({
  clearAdapter: vi.fn(),
  getJSON: vi.fn(),
  getWorkspace: vi.fn(),
  listTabs: vi.fn(),
  loadHistory: vi.fn(),
  removeItem: vi.fn(),
  removeTab: vi.fn(),
  resolveBrowserLinkUrl: vi.fn(),
  saveHistory: vi.fn(),
  setJSON: vi.fn(),
  syncTabs: vi.fn(),
  upsertTab: vi.fn(),
}));

vi.mock('$features/layout/panel-layout-adapter', () => ({
  clearPanelLayoutAdapter: mocks.clearAdapter,
}));
vi.mock('$lib/client', () => ({
  appClient: {
    browser: {
      listTabs: mocks.listTabs,
      upsertTab: mocks.upsertTab,
      removeTab: mocks.removeTab,
      syncTabs: mocks.syncTabs,
    },
    workspaces: {
      get: mocks.getWorkspace,
    },
  },
}));
vi.mock('$features/layout/panel-layout-history.client', () => ({
  loadPanelLayoutHistory: mocks.loadHistory,
  savePanelLayoutHistory: mocks.saveHistory,
}));
vi.mock('$lib/utils/browser-url-resolution', () => ({
  resolveBrowserLinkUrl: mocks.resolveBrowserLinkUrl,
}));
vi.mock('../../../utils/safe-local-storage-saga', () => ({
  // Yield the mock's return value so a test can hand back a Promise to hold
  // a restore in flight (the saga awaits yielded promises; plain values pass
  // through unchanged).
  getLocalStorageJSON: function* (key: string) {
    return yield mocks.getJSON(key);
  },
  removeLocalStorageItem: function* (key: string) {
    mocks.removeItem(key);
  },
  setLocalStorageJSON: function* (key: string, value: unknown) {
    mocks.setJSON(key, value);
  },
}));

import { fork } from 'typed-redux-saga';
import {
  initialState as principalInitialState,
  principalContextChanged,
  principalReceived,
  hostMembershipChanged,
  principalReducer,
} from '../../principal/principal-slice';
import { selectPrincipalConnectionContext } from '../../principal/principal-selectors';
import { backendReconnected } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
import { scriptsReducer, setScriptsData } from '../../scripts/scripts-slice';
import type { AgentSession, ContextLink, Note, Workspace } from '$shared/types';
import type { BrowserTabListing } from '$shared/types/browser-clients';
import { ContentType, NoteVisibility } from '$shared/types';
import {
  browserClientsReducer,
  initialState as browserClientsInitialState,
} from '../../browser-clients/browser-clients-slice';
import {
  browserTabRegistryReducer,
  initialState as browserTabRegistryInitialState,
} from '../../browser-tab-registry/browser-tab-registry-slice';
import { connectionStatusChanged } from '../../daemon-health/daemon-health-slice';
import { connectionsListReceived } from '../../connections/connections-slice';
import { initialState as guestSessionsInitialState } from '../../guest-sessions/guest-sessions-slice';
import {
  replaceWorkspaceList,
  updateWorkspaceEntity,
  bulkUpdateWorkspaceEntities,
  workspaceReducer,
  setWorkspaceEntities,
  setWorkspaceEntity,
  setWorkspaceHasLoaded,
} from '../../workspace/workspace-slice';
import {
  workspaceMounted,
  workspaceUnmounted,
} from '../../workspace-lifecycle/workspace-lifecycle-slice';
import {
  activateVisibleTab,
  clearPanelLayout,
  bootstrapNewWorkspaceLayout,
  closeActiveTab,
  closeAllOthersEverywhere,
  closeAllTabs,
  closeFocusedPanelTab,
  closeOtherTabs,
  closePanel,
  closeTab,
  closeTabsByAgentId,
  closeTabsByType,
  closeTabsToRight,
  consumePendingFocus,
  destroyHiddenTabsByOwnerAgent,
  destroyTabsByType,
  emptyWorkspaceState,
  focusPanel,
  goBack,
  goBackInFocusHistory,
  goForward,
  goForwardInFocusHistory,
  initializeLayout,
  loadLayoutHistory,
  movePanel,
  movePanelToRootEdge,
  moveTabToPanel,
  moveTabToSplit,
  moveTabToSplitLevel,
  openTab,
  openBlankWorkingPanel,
  openHiddenTab,
  openTabBehindActive,
  openTabInAdjacentOrSplit,
  openTabInNewRootColumn,
  openTabInRightmostColumn,
  openTabInRightmostColumnRequested,
  panelLayoutScopeMounted,
  panelLayoutScopeUnmounted,
  preparePanelLayoutBackendRestore,
  resetEmptiedByUserClose,
  reconcilePanelColumnCount,
  reconcileStaleAgentTabs,
  reorderTabs,
  reopenClosedPanelColumn,
  reopenClosedTab,
  restoreHiddenTab,
  revealDeferredSpecTab,
  revealHiddenTabAvoidingPanel,
  resetLayout,
  resizePanelLayoutRightEdge,
  selectNextTab,
  selectPreviousTab,
  setActiveTab,
  setPanelColumnCount,
  setDeferSpecTab,
  setRestoreStatus,
  splitPanel,
  toggleExpandPanel,
  updateFileTabPath,
  updateSizes,
  updateSplitSizes,
  updateTabBrowserUrl,
  updateTabFavicon,
  updateTabTitle,
  setScriptTabRun,
  updateTabViewport,
  terminalTabsRemoved,
} from '../panel-layout-slice';
import { panelLayoutReducer as rawPanelLayoutReducer } from '../panel-layout-slice';
import { withPanelLayoutInvariants } from '../panel-layout-invariants.test-helpers';
import {
  initialState as userPreferencesInitialState,
  setLabsMultiplayerEnabled,
  userPreferencesReducer,
} from '../../user-preferences/user-preferences-slice';
import { setAgents, setAgentsLoaded } from '../../workspace-agents/workspace-agents-slice';
import { removeScript } from '../../scripts/scripts-slice';
import {
  applyLocalNoteUpdate,
  applyNoteUpdated,
  loadWorkspaceNotesSucceeded,
  noteMetadataPushed,
  workspaceNotesReducer,
} from '../../workspace-notes/workspace-notes-slice';
import {
  HISTORY_PERSIST_DEBOUNCE_MS,
  PANEL_LAYOUT_PERSISTENCE_VERSION,
  PANEL_LAYOUT_STORAGE_KEY_PREFIX,
  type LayoutSnapshot,
  type PanelLayoutSliceState,
  type PanelTab,
  type WorkspacePanelLayout,
  type WorkspacePanelLayoutState,
} from '../panel-layout-types';
import {
  displacedOrphanSliverFixture,
  narrowOverlappingGeometryFixture,
  tablessSplitFixture,
} from '../panel-layout-restore.test-fixtures';
import { browserTabRegistrySaga, REPORT_DEBOUNCE_MS } from './browser-tab-registry-saga';
import {
  hydrateWorkspaceLayout,
  isStoredLayoutValid,
  panelLayoutSaga,
  waitForWorkspaceLayoutRestore,
  watchRightmostColumnRequests,
} from './panel-layout-saga';

const panelLayoutReducer = withPanelLayoutInvariants(rawPanelLayoutReducer);

const WS_1 = 'ws-1';
const WS_2 = 'ws-2';
const REMOTE_ID = 'remote-1';
const STORAGE_KEY_1 = `${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_1}`;
const REMOTE_STORAGE_KEY_1 = `backend:${REMOTE_ID}:${STORAGE_KEY_1}`;
const NOW = new Date('2026-07-31T00:00:00.000Z');

const tab = { id: 'tab-1', type: 'note' as const, title: 'Note', closable: true, noteId: 'note-1' };
const layout: WorkspacePanelLayout = {
  version: PANEL_LAYOUT_PERSISTENCE_VERSION,
  root: { type: 'panel', panelId: 'panel-1' },
  panels: { 'panel-1': { id: 'panel-1', tabs: [tab], activeTabId: tab.id } },
  focusedPanelId: 'panel-1',
  canvasWidth: null,
  canvasWidthSource: null,
  columnCount: 1,
};
const snapshot: LayoutSnapshot = { ...layout, timestamp: 10 };

function workspaceState(history: LayoutSnapshot[] = [snapshot]) {
  return {
    ...emptyWorkspaceState,
    ...layout,
    layoutHistory: history,
    historyIndex: history.length - 1,
  };
}

function storeState(
  activeWorkspaceId: string | null = null,
  activeBackendId: string = LOCAL_CONNECTION_ID,
) {
  return withLegacyPrincipal({
    panelLayout: {
      byWorkspaceId: {
        [WS_1]: workspaceState(),
        [WS_2]: workspaceState([{ ...snapshot, timestamp: 20 }]),
      },
    },
    userPreferences: userPreferencesInitialState,
    tabState: { currentTabId: activeWorkspaceId },
    connections: { activeId: activeBackendId, windowBackendId: activeBackendId },
    // Settled owner window: guest list received, no host joined.
    guestSessions: { ...guestSessionsInitialState, hasReceivedList: true },
    workspaceAgents: { byWorkspaceId: {} },
    workspace: { workspaces: createCollection('id'), detailHydrated: {} },
  });
}

/** The daemon advertises `guestBrowserTabs: 1`. */
function withGuestBrowserTabs<T extends Pick<ReturnType<typeof storeState>, 'principal'>>(
  state: T,
): T {
  const principal = state.principal!;
  return {
    ...state,
    principal: {
      ...principal,
      snapshot: {
        ...principal.snapshot!,
        capabilities: { ...principal.snapshot!.capabilities, guestBrowserTabs: 1 as const },
      },
    },
  };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function startSaga(state = storeState(), activeWorkspaceId: string | null = null) {
  const channel = stdChannel();
  const dispatch = vi.fn();
  const task = runSaga({ channel, dispatch, getState: () => state }, panelLayoutSaga, {
    activeWorkspaceId: activeWorkspaceId ?? state.tabState.currentTabId,
  });
  return { channel, dispatch, task };
}

function specNote(content: string, createdAt = '2026-07-31T00:00:00.000Z'): Note {
  return {
    id: 'spec',
    workspaceId: WS_1,
    title: 'Spec',
    content,
    contentType: ContentType.Markdown,
    tags: [],
    isPinned: false,
    isArchived: false,
    visibility: NoteVisibility.Workspace,
    createdAt,
    updatedAt: createdAt,
  };
}

function startLifecycleSaga(initialSpecContent = '', activeWorkspaceId: string | null = null) {
  let state: any = {
    ...storeState(activeWorkspaceId),
    panelLayout: { byWorkspaceId: {} },
    workspaceAgents: { byWorkspaceId: {} },
    agentSessions: { byAgentId: {}, agentIdsByWorkspace: {} },
    workspaceNotes: workspaceNotesReducer(
      undefined,
      loadWorkspaceNotesSucceeded([WS_1], { [WS_1]: [specNote(initialSpecContent)] }),
    ),
    userPreferences: userPreferencesInitialState,
  };
  const channel = stdChannel();
  const dispatch = vi.fn((action) => {
    state = {
      ...state,
      panelLayout: panelLayoutReducer(state.panelLayout, action),
      workspaceNotes: workspaceNotesReducer(state.workspaceNotes, action),
      userPreferences: userPreferencesReducer(state.userPreferences, action),
    };
    channel.put(action);
  });
  const task = runSaga({ channel, dispatch, getState: () => state }, panelLayoutSaga);
  const send = (action: { type: string; payload?: unknown }) => dispatch(action);
  return { dispatch, getState: () => state, send, task };
}

function startRestoreSaga(
  stored: unknown,
  agents: AgentSession[],
  initialLayout = emptyWorkspaceState,
  contextLinks?: ContextLink[],
  opts: {
    workspaceListLoaded?: boolean;
    agentsLoaded?: boolean;
    slimRow?: boolean;
    myRole?: 'owner' | 'collaborator';
    guestBrowserTabs?: boolean;
  } = {},
) {
  mocks.getJSON.mockReturnValue(stored);
  let backendId = LOCAL_CONNECTION_ID;
  let state: any = {
    ...storeState(WS_1),
    panelLayout: { byWorkspaceId: { [WS_1]: { ...initialLayout } } },
    workspaceAgents: {
      byWorkspaceId: {
        [WS_1]: {
          agentsLoaded: opts.agentsLoaded ?? true,
          agentIds: agents.map((agent) => String(agent.id)),
          foregroundAgentIds: agents.map((agent) => agent.id),
        },
      },
    },
    agentSessions: {
      byAgentId: Object.fromEntries(agents.map((agent) => [String(agent.id), agent])),
    },
    workspaceNotes: workspaceNotesReducer(undefined, { type: '@@test/init' }),
    workspace: {
      workspaces: createCollection(
        'id',
        contextLinks || opts.myRole
          ? [{ id: WS_1, contextLinks, myRole: opts.myRole } as unknown as Workspace]
          : opts.slimRow
            ? [{ id: WS_1 } as unknown as Workspace]
            : [],
      ),
      hasLoaded: opts.workspaceListLoaded ?? true,
      detailHydrated: {},
    },
  };
  const channel = stdChannel();
  const dispatch = vi.fn((action) => {
    state = {
      ...state,
      panelLayout: panelLayoutReducer(state.panelLayout, action),
      workspaceNotes: workspaceNotesReducer(state.workspaceNotes, action),
    };
    if (action.type === setAgentsLoaded.type) {
      const [wsId, loaded] = action.payload;
      state.workspaceAgents.byWorkspaceId[wsId].agentsLoaded = loaded;
    }
    if (action.type === setAgents.type) {
      const [wsId, sessions] = action.payload;
      state.workspaceAgents = {
        byWorkspaceId: {
          [wsId]: {
            agentsLoaded: state.workspaceAgents.byWorkspaceId[wsId]?.agentsLoaded ?? false,
            agentIds: sessions.map((session: AgentSession) => String(session.id)),
            foregroundAgentIds: sessions.map((session: AgentSession) => String(session.id)),
          },
        },
      };
      state.agentSessions = {
        byAgentId: Object.fromEntries(
          sessions.map((session: AgentSession) => [String(session.id), session]),
        ),
      };
    }
    if (action.type === setWorkspaceEntity.type) {
      const [workspace, options] = action.payload;
      state = {
        ...state,
        workspace: {
          ...state.workspace,
          workspaces: createCollection('id', [workspace]),
          detailHydrated: options?.detailRead
            ? { ...state.workspace.detailHydrated, [workspace.id]: true }
            : state.workspace.detailHydrated,
        },
      };
    }
    if (action.type === setWorkspaceEntities.type) {
      const [workspaces] = action.payload as [Workspace[]];
      state = {
        ...state,
        workspace: { ...state.workspace, workspaces: createCollection('id', workspaces) },
      };
    }
    if (action.type === replaceWorkspaceList.type) {
      state = {
        ...state,
        workspace: {
          ...state.workspace,
          workspaces: createCollection('id', action.payload[0]),
        },
      };
    }
    if (action.type === setWorkspaceHasLoaded.type) {
      state = { ...state, workspace: { ...state.workspace, hasLoaded: action.payload[0] } };
    }
    channel.put(action);
  });
  // The loaded-list stamp follows the active backend: a real backend switch
  // reloads the workspace list for the incoming backend.
  const getState = () => {
    const current = withLegacyPrincipal({
      ...state,
      connections: { ...state.connections, activeId: backendId, windowBackendId: backendId },
      workspace: {
        ...state.workspace,
        loadedBackendId: state.workspace.hasLoaded ? backendId : null,
      },
    });
    return opts.guestBrowserTabs ? withGuestBrowserTabs(current) : current;
  };
  const task = runSaga({ channel, dispatch, getState }, panelLayoutSaga, {
    activeWorkspaceId: WS_1,
  });
  return {
    dispatch,
    getState,
    send: channel.put,
    setBackendId: (id: string) => {
      backendId = id;
    },
    task,
  };
}

function agent(
  id: string,
  name: string,
  userMessageAt?: string,
  overrides: Partial<AgentSession> = {},
): AgentSession {
  return {
    id,
    backendSessionId: null,
    workspaceId: WS_1,
    name,
    status: 'idle',
    messages: userMessageAt
      ? [{ id: `message-${id}`, role: 'user', timestamp: userMessageAt }]
      : [],
    createdAt: '2026-07-31T00:00:00.000Z',
    updatedAt: '2026-07-31T00:00:00.000Z',
    ...overrides,
  } as AgentSession;
}

async function cancelSaga(task: ReturnType<typeof runSaga>) {
  task.cancel();
  await task.toPromise();
}

const persistActionCreators = [
  initializeLayout,
  openTab,
  openTabInAdjacentOrSplit,
  openTabInNewRootColumn,
  openTabInRightmostColumn,
  openBlankWorkingPanel,
  closeTab,
  closeActiveTab,
  closeFocusedPanelTab,
  closeTabsByType,
  closeTabsByAgentId,
  destroyHiddenTabsByOwnerAgent,
  removeScript,
  terminalTabsRemoved,
  reopenClosedTab,
  setActiveTab,
  activateVisibleTab,
  selectNextTab,
  selectPreviousTab,
  reorderTabs,
  moveTabToPanel,
  moveTabToSplit,
  moveTabToSplitLevel,
  closeOtherTabs,
  closeTabsToRight,
  closeAllTabs,
  closeAllOthersEverywhere,
  focusPanel,
  splitPanel,
  closePanel,
  movePanel,
  movePanelToRootEdge,
  updateSizes,
  updateSplitSizes,
  resizePanelLayoutRightEdge,
  toggleExpandPanel,
  resetLayout,
  goBack,
  goForward,
  goBackInFocusHistory,
  goForwardInFocusHistory,
  setDeferSpecTab,
  reconcileStaleAgentTabs,
  updateTabTitle,
  setScriptTabRun,
  updateTabBrowserUrl,
  updateTabFavicon,
  updateTabViewport,
  updateFileTabPath,
  consumePendingFocus,
  reconcilePanelColumnCount,
  // Sidebar/footer reveals persist through a dedicated watcher (not
  // PERSIST_ACTIONS) so a revealed owned tab does not revert to hidden on
  // restart (monorepo#3112).
  revealHiddenTabAvoidingPanel,
];

describe('panelLayoutSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mocks.loadHistory.mockResolvedValue(null);
    mocks.saveHistory.mockResolvedValue(true);
    // Default: pass-through resolution (no rewrite for this session).
    mocks.resolveBrowserLinkUrl.mockImplementation(async (url: string) => ({
      url,
      rewritten: false,
    }));
  });

  afterEach(() => vi.useRealTimers());

  it('validates stored layout data while allowing recoverable placement mismatches', () => {
    expect(isStoredLayoutValid(layout)).toBe(true);
    expect(isStoredLayoutValid({ ...layout, canvasWidth: 1080 })).toBe(true);
    expect(
      isStoredLayoutValid({ ...layout, canvasWidth: 1080, canvasWidthSource: 'explicit' }),
    ).toBe(true);
    expect(
      isStoredLayoutValid({ ...layout, canvasWidth: 1428, canvasWidthSource: 'intrinsic' }),
    ).toBe(true);
    expect(isStoredLayoutValid({ ...layout, canvasWidthSource: 'viewport' } as never)).toBe(false);
    expect(isStoredLayoutValid({ ...layout, canvasWidth: 0 })).toBe(false);
    expect(isStoredLayoutValid({ ...layout, canvasWidth: Number.NaN })).toBe(false);
    expect(
      isStoredLayoutValid({
        ...layout,
        panels: { 'panel-1': { ...layout.panels['panel-1'], pinned: true } },
      }),
    ).toBe(true);
    expect(
      isStoredLayoutValid({
        ...layout,
        panels: { 'panel-1': { ...layout.panels['panel-1'], pinned: 'yes' } },
      }),
    ).toBe(true);
    expect(
      isStoredLayoutValid({
        ...layout,
        deferSpecTab: true,
        newWorkspaceLifecycle: {
          revealSpecOnFirstWrite: true,
          initialAgentId: 'agent-1',
          initialAgentPending: false,
          spec: { noteId: 'spec', generation: 'spec:created', state: 'deferred' },
        },
      }),
    ).toBe(true);
    expect(isStoredLayoutValid(null)).toBe(false);
    expect(isStoredLayoutValid({ ...layout, root: { type: 'panel', panelId: 'missing' } })).toBe(
      true,
    );
    expect(isStoredLayoutValid({ ...layout, focusedPanelId: 'missing' })).toBe(true);
    expect(isStoredLayoutValid(displacedOrphanSliverFixture(WS_1))).toBe(true);
    expect(
      isStoredLayoutValid({
        ...layout,
        panels: { 'panel-1': { ...layout.panels['panel-1'], tabs: [null] } },
      }),
    ).toBe(false);
    expect(
      isStoredLayoutValid({
        ...layout,
        panels: { 'panel-1': { ...layout.panels['panel-1'], activeTabId: 'missing' } },
      }),
    ).toBe(false);
    expect(
      isStoredLayoutValid({
        ...layout,
        root: { type: 'split', direction: 'horizontal', children: [layout.root], sizes: [] },
      }),
    ).toBe(true);
  });

  it('reveals first canonical Spec write once and does not activate a background workspace', async () => {
    const { dispatch, getState, send, task } = startLifecycleSaga('', WS_2);
    await settle();
    send(bootstrapNewWorkspaceLayout(WS_1, 'agent-1', 'Coordinator'));
    await settle();
    expect(getState().panelLayout.byWorkspaceId[WS_1].newWorkspaceLifecycle.spec).toEqual({
      noteId: 'spec',
      generation: 'spec:2026-07-31T00:00:00.000Z',
      state: 'deferred',
    });

    send(applyLocalNoteUpdate(WS_1, 'spec', { content: '# Optimistic only' }));
    await settle();
    send(loadWorkspaceNotesSucceeded([WS_1], { [WS_1]: [specNote('')] }));
    await settle();
    expect(getState().panelLayout.byWorkspaceId[WS_1].newWorkspaceLifecycle.spec.state).toBe(
      'deferred',
    );
    expect(
      Object.values(getState().panelLayout.byWorkspaceId[WS_1].panels)
        .flatMap((panel: any) => panel.tabs)
        .some((candidate: any) => candidate.type === 'note' && candidate.noteId === 'spec'),
    ).toBe(false);

    mocks.setJSON.mockClear();
    dispatch.mockClear();
    send(applyNoteUpdated(WS_1, 'spec', { ...specNote('# Plan'), rev: 1 }));
    await settle();
    send(applyNoteUpdated(WS_1, 'spec', { ...specNote('# Plan revised'), rev: 2 }));
    await settle();

    const workspace = getState().panelLayout.byWorkspaceId[WS_1];
    const specTabs = Object.values(workspace.panels)
      .flatMap((panel: any) => panel.tabs)
      .filter((candidate: any) => candidate.type === 'note' && candidate.noteId === 'spec');
    expect(specTabs).toHaveLength(1);
    expect(workspace.newWorkspaceLifecycle.spec.state).toBe('revealed');
    expect(workspace.columnCount).toBe(2);
    const order = workspace.root.type === 'split' ? workspace.root.children : [];
    expect(order).toHaveLength(2);
    expect(
      workspace.panels[order[0].type === 'panel' ? order[0].panelId : ''].tabs[0],
    ).toMatchObject({
      type: 'agent',
      agentId: 'agent-1',
    });
    expect(
      workspace.panels[order[1].type === 'panel' ? order[1].panelId : ''].tabs.at(-1),
    ).toMatchObject({ type: 'note', noteId: 'spec' });
    expect(
      dispatch.mock.calls.filter(([action]) => action.type === revealDeferredSpecTab.type),
    ).toHaveLength(1);
    expect(
      dispatch.mock.calls.some(([action]) => action.type === 'tabState/openWorkspaceTab'),
    ).toBe(false);
    expect(mocks.setJSON.mock.calls.at(-1)?.[1]).toMatchObject({
      newWorkspaceLifecycle: { spec: { state: 'revealed' } },
    });
    await cancelSaga(task);
  });

  it('reconciles the configured count before opening ordinary content on the right', async () => {
    const state: any = storeState();
    state.panelLayout.byWorkspaceId[WS_1].columnCount = 3;
    const { channel, dispatch, task } = startSaga(state);
    const action = openTabInRightmostColumnRequested(
      WS_1,
      { type: 'note', title: 'Plan', noteId: 'plan', closable: true },
      { allowDuplicate: true, newTabId: 'tab-plan' },
      123,
    );

    channel.put(action);
    await settle();

    expect(dispatch.mock.calls.slice(0, 2).map(([dispatched]) => dispatched.type)).toEqual([
      'panelLayout/reconcilePanelColumnCount',
      'panelLayout/openTabInRightmostColumn',
    ]);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ payload: { wsId: WS_1, count: 3 } });
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
      payload: {
        wsId: WS_1,
        newTabId: 'tab-plan',
        allowDuplicate: true,
        timestamp: 123,
      },
    });
    await cancelSaga(task);
  });

  // An agent-driven visible open activates the tab in the rightmost column
  // (so it paints and can be captured) but never moves panel focus; the
  // scroll-into-view reveal is dropped when this window does not display the
  // workspace (jsdom's route is `/`) and kept when it does (monorepo#3045).
  it.each([
    ['not displayed', '/', true],
    ['displayed', `/workspace/${WS_1}`, false],
  ])(
    'routes agent-driven content into the rightmost stack, activated without focus (%s)',
    async (_label, route, revealDropped) => {
      window.history.pushState({}, '', route);
      let state: any = storeState();
      state.workspace.workspaces = createCollection('id', [
        { id: WS_1, myRole: 'owner' } as Workspace,
      ]);
      state.panelLayout.byWorkspaceId[WS_1].columnCount = 2;
      const focusedBefore = state.panelLayout.byWorkspaceId[WS_1].focusedPanelId;
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        state = { ...state, panelLayout: panelLayoutReducer(state.panelLayout, action) };
      });
      const task = runSaga(
        { channel, dispatch, getState: () => state },
        watchRightmostColumnRequests,
      );

      try {
        channel.put(
          openTabInRightmostColumnRequested(
            WS_1,
            { type: 'browser', title: 'Browser', browserUrl: 'https://example.test' },
            { newTabId: 'browser-1', agentDriven: true },
            123,
          ),
        );
        await settle();

        expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual([
          'panelLayout/reconcilePanelColumnCount',
          'panelLayout/openTabInRightmostColumn',
          ...(revealDropped
            ? ['panelLayout/consumePanelReveal', 'panelLayout/consumePendingFocus']
            : []),
        ]);
        expect(dispatch.mock.calls[1]?.[0]).toMatchObject({ payload: { preserveFocus: true } });
        const workspace = state.panelLayout.byWorkspaceId[WS_1];
        const rightmostPanelId =
          workspace.root.type === 'split'
            ? workspace.root.children.at(-1).panelId
            : workspace.root.panelId;
        const rightmostPanel = workspace.panels[rightmostPanelId];
        expect(rightmostPanel.activeTabId).toBe('browser-1');
        expect(rightmostPanel.tabs.map((tab: { id: string }) => tab.id)).toContain('browser-1');
        expect(rightmostPanel.attentionTabIds ?? []).not.toContain('browser-1');
        expect(workspace.focusedPanelId).toBe(focusedBefore);
        expect(workspace.pendingFocusTabId).toBeNull();
        expect(workspace.pendingPanelReveal).toEqual(
          revealDropped
            ? null
            : expect.objectContaining({ panelId: rightmostPanelId, tabId: 'browser-1' }),
        );
      } finally {
        await cancelSaga(task);
        window.history.pushState({}, '', '/');
      }
    },
  );

  // The application menu and the global new-browser / new-terminal shortcuts
  // dispatch openTabInRightmostColumnRequested directly, bypassing the
  // owner-only gates in the navigation and terminal sagas; the router is the
  // choke point that drops those for a collaborator (multiplayer w3) while
  // ordinary content still opens.
  it.each([
    ['browser', { type: 'browser', title: 'Browser', browserUrl: 'about:blank', closable: true }],
    ['terminal', { type: 'terminal', title: 'Terminal', terminalId: 'term-1', closable: true }],
  ] as const)('drops a collaborator %s open at the rightmost-column router', async (_type, tab) => {
    const state: any = storeState();
    state.workspace = {
      workspaces: createCollection('id', [{ id: WS_1, myRole: 'collaborator' } as never]),
    };
    const { channel, dispatch, task } = startSaga(state);

    channel.put(openTabInRightmostColumnRequested(WS_1, tab as any, { newTabId: 'blocked' }));
    await settle();
    expect(dispatch).not.toHaveBeenCalled();

    channel.put(
      openTabInRightmostColumnRequested(
        WS_1,
        { type: 'note', title: 'Plan', noteId: 'plan', closable: true },
        { newTabId: 'tab-plan' },
      ),
    );
    await settle();
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual([
      'panelLayout/reconcilePanelColumnCount',
      'panelLayout/openTabInRightmostColumn',
    ]);
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({ payload: { newTabId: 'tab-plan' } });
    await cancelSaga(task);
  });

  it('opens a collaborator browser but still drops a raw terminal when the daemon has guestBrowserTabs', async () => {
    const state: any = withGuestBrowserTabs(storeState());
    state.workspace = {
      workspaces: createCollection('id', [{ id: WS_1, myRole: 'collaborator' } as never]),
    };
    const { channel, dispatch, task } = startSaga(state);

    channel.put(
      openTabInRightmostColumnRequested(
        WS_1,
        { type: 'terminal', title: 'Terminal', terminalId: 'term-1', closable: true },
        { newTabId: 'blocked' },
      ),
    );
    await settle();
    expect(dispatch).not.toHaveBeenCalled();

    channel.put(
      openTabInRightmostColumnRequested(
        WS_1,
        { type: 'browser', title: 'Browser', browserUrl: 'about:blank', closable: true },
        { newTabId: 'guest-browser' },
      ),
    );
    await settle();
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual([
      'panelLayout/reconcilePanelColumnCount',
      'panelLayout/openTabInRightmostColumn',
    ]);
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({ payload: { newTabId: 'guest-browser' } });
    await cancelSaga(task);
  });

  it('preserves the production bootstrap mounts before persistence', async () => {
    const seeded = panelLayoutReducer(
      { byWorkspaceId: {} },
      bootstrapNewWorkspaceLayout(WS_1, 'agent-1', 'Initial agent'),
    ).byWorkspaceId[WS_1];
    const mounted = startRestoreSaga(null, [], seeded);
    await settle();

    const workspace = mounted.getState().panelLayout.byWorkspaceId[WS_1];
    const agentPanels = Object.values(workspace.panels).filter((panel: any) =>
      panel.tabs.some((candidate: any) => candidate.agentId === 'agent-1'),
    );
    expect(agentPanels).toHaveLength(1);
    expect(agentPanels[0]).not.toHaveProperty('pinned');
    expect(workspace.focusedPanelId).toBe(agentPanels[0].id);
    expect(mocks.setJSON.mock.calls.at(-1)?.[1]).toMatchObject({
      newWorkspaceLifecycle: { initialAgentId: 'agent-1', initialAgentPending: false },
    });
    await cancelSaga(mounted.task);
  });

  it('resolves an existing delayed agent snapshot during production mount without duplication', async () => {
    const seeded = panelLayoutReducer(
      { byWorkspaceId: {} },
      bootstrapNewWorkspaceLayout(WS_1, null, 'Initial agent'),
    ).byWorkspaceId[WS_1];
    const initial = agent('agent-delayed', 'Delayed agent');
    const mounted = startRestoreSaga(null, [initial], seeded);
    await settle();
    mounted.send(setAgents(WS_1, [initial]));
    await settle();

    const workspace = mounted.getState().panelLayout.byWorkspaceId[WS_1];
    const agentPanels = Object.values(workspace.panels).filter((panel: any) =>
      panel.tabs.some((candidate: any) => candidate.agentId === initial.id),
    );
    expect(agentPanels).toHaveLength(1);
    expect(agentPanels[0]).not.toHaveProperty('pinned');
    expect(workspace.focusedPanelId).toBe(agentPanels[0].id);
    expect(workspace.newWorkspaceLifecycle).toMatchObject({
      initialAgentId: initial.id,
      initialAgentPending: false,
    });
    await cancelSaga(mounted.task);
  });

  it('resolves delayed agent metadata from the canonical snapshot without duplicates', async () => {
    const { getState, send, task } = startLifecycleSaga();
    await settle();
    send(bootstrapNewWorkspaceLayout(WS_1, null, 'Specialist'));
    await settle();
    const later = {
      id: 'agent-later',
      workspaceId: WS_1,
      name: 'Later',
      createdAt: '2026-07-31T00:01:00.000Z',
    } as AgentSession;
    const canonical = {
      id: 'agent-canonical',
      workspaceId: WS_1,
      name: 'Canonical',
      createdAt: '2026-07-31T00:00:00.000Z',
    } as AgentSession;
    send(setAgents(WS_1, [later, canonical]));
    await settle();
    send(setAgents(WS_1, [later, canonical]));
    await settle();

    const workspace = getState().panelLayout.byWorkspaceId[WS_1];
    expect(Object.values(workspace.panels).flatMap((panel: any) => panel.tabs)).toEqual([
      expect.objectContaining({ type: 'agent', agentId: 'agent-canonical' }),
    ]);
    expect(workspace.newWorkspaceLifecycle).toMatchObject({
      initialAgentId: 'agent-canonical',
      initialAgentPending: false,
    });
    await cancelSaga(task);
  });

  it('persists the canonical bootstrap for exact reload restoration', async () => {
    const lifecycle = startLifecycleSaga();
    await settle();
    lifecycle.send(bootstrapNewWorkspaceLayout(WS_1, 'agent-1', 'Coordinator'));
    await settle();
    const stored = mocks.setJSON.mock.calls.find(([key]) => key === STORAGE_KEY_1)?.[1];
    expect(stored).toMatchObject({
      deferSpecTab: true,
      newWorkspaceLifecycle: {
        revealSpecOnFirstWrite: true,
        initialAgentId: 'agent-1',
        spec: { state: 'deferred' },
      },
    });
    expect(Object.values(stored.panels).every((panel) => !('pinned' in panel))).toBe(true);
    await cancelSaga(lifecycle.task);

    mocks.getJSON.mockReturnValue(stored);
    const restored = startSaga(storeState(WS_1));
    await settle();
    const initialize = restored.dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0];
    expect(initialize?.payload.layout).toEqual(stored);
    await cancelSaga(restored.task);
  });

  it('retroactively restores the active workspace with exact status transitions', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const { dispatch, task } = startSaga(storeState(WS_2), WS_1);
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      setRestoreStatus(WS_1, 'pending'),
      initializeLayout(WS_1, layout),
      setRestoreStatus(WS_1, 'restored'),
    ]);
    await cancelSaga(task);
  });

  it('restores a migrated two-column layout without a second reconciliation', async () => {
    const mismatched: WorkspacePanelLayout = { ...layout, columnCount: 2 };
    const run = startRestoreSaga(mismatched, []);
    await settle();

    const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
    const panelIds = workspace.root.type === 'split' ? workspace.root.children : [];
    const initialized = run.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === initializeLayout.type);

    expect(initialized?.payload.layout.columnCount).toBe(2);
    expect(initialized?.payload.layout.root).toEqual(workspace.root);
    expect(
      run.dispatch.mock.calls.some(([action]) => action.type === reconcilePanelColumnCount.type),
    ).toBe(false);
    expect(panelIds).toHaveLength(2);
    expect(panelIds[0]).toEqual({ type: 'panel', panelId: 'panel-1' });
    expect(workspace.panels['panel-1']).toMatchObject({
      activeTabId: tab.id,
      tabs: [tab],
    });
    expect(workspace.focusedPanelId).toBe('panel-1');
    const missingPanelId = panelIds[1]?.type === 'panel' ? panelIds[1].panelId : '';
    expect(workspace.panels[missingPanelId]).toEqual({
      id: missingPanelId,
      tabs: [],
      activeTabId: null,
      pristine: true,
    });
    expect(workspace.layoutHistory).toEqual([]);
    expect(mocks.saveHistory).not.toHaveBeenCalled();
    expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, initialized?.payload.layout]]);

    const healed = initialized?.payload.layout as WorkspacePanelLayout;
    run.send(panelLayoutScopeUnmounted(WS_1));
    await settle();
    mocks.getJSON.mockReturnValue(healed);
    run.dispatch.mockClear();
    mocks.setJSON.mockClear();
    run.send(panelLayoutScopeMounted(WS_1));
    await settle();

    const repeated = run.getState().panelLayout.byWorkspaceId[WS_1];
    expect(repeated.root.type === 'split' ? repeated.root.children : []).toHaveLength(2);
    expect(
      run.dispatch.mock.calls.some(([action]) => action.type === reconcilePanelColumnCount.type),
    ).toBe(false);
    expect(mocks.setJSON).not.toHaveBeenCalled();
    await cancelSaga(run.task);
  });

  it.each([
    {
      name: 'narrow overlapping geometry',
      stored: narrowOverlappingGeometryFixture(WS_1),
      expectedOrder: ['narrow-left', 'narrow-middle', 'wide-right'],
      expectedFocus: 'narrow-middle',
      expectedActive: ['left-active', 'middle-active', 'right-active'],
    },
    {
      name: 'displaced orphan sliver placement',
      stored: displacedOrphanSliverFixture(WS_1),
      expectedOrder: ['anchored-left', 'displaced'],
      expectedFocus: 'displaced',
      expectedActive: ['left-active', 'recovered-active'],
    },
  ])('repairs and persists $name once, then restores it stably', async (fixture) => {
    const first = startRestoreSaga(fixture.stored, []);
    await settle();

    expect(mocks.setJSON).toHaveBeenCalledTimes(1);
    const repaired = mocks.setJSON.mock.calls[0]?.[1] as WorkspacePanelLayout;
    const repairedOrder =
      repaired.root.type === 'panel'
        ? [repaired.root.panelId]
        : repaired.root.children.map((child) =>
            child.type === 'panel' ? child.panelId : 'nested',
          );
    expect(repairedOrder).toEqual(fixture.expectedOrder);
    expect(repaired.root.type === 'split' ? repaired.root.sizes : [100]).toEqual(
      fixture.expectedOrder.map(() => 100 / fixture.expectedOrder.length),
    );
    expect(repaired.focusedPanelId).toBe(fixture.expectedFocus);
    expect(fixture.expectedOrder.map((panelId) => repaired.panels[panelId].activeTabId)).toEqual(
      fixture.expectedActive,
    );
    await cancelSaga(first.task);

    mocks.setJSON.mockClear();
    const second = startRestoreSaga(repaired, []);
    await settle();

    const initialized = second.dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0].payload.layout;
    expect(initialized).toEqual(repaired);
    expect(mocks.setJSON).not.toHaveBeenCalled();
    await cancelSaga(second.task);
  });

  it('derives a legacy one-panel count when the column count was selected before the restore', async () => {
    const selected = panelLayoutReducer(undefined, setPanelColumnCount(WS_1, 3, 10)).byWorkspaceId[
      WS_1
    ];
    const legacy: WorkspacePanelLayout = {
      root: { type: 'panel', panelId: 'legacy' },
      panels: { legacy: { id: 'legacy', tabs: [tab], activeTabId: tab.id } },
      focusedPanelId: 'legacy',
      canvasWidth: 1600,
    };
    const run = startRestoreSaga(legacy, [], selected);
    await settle();

    const restored = run.getState().panelLayout.byWorkspaceId[WS_1];
    expect(
      run.dispatch.mock.calls.find(
        ([action]) => action.type === preparePanelLayoutBackendRestore.type,
      )?.[0],
    ).toEqual(preparePanelLayoutBackendRestore(WS_1));
    expect(
      run.dispatch.mock.calls.find(([action]) => action.type === initializeLayout.type)?.[0].payload
        .layout.columnCount,
    ).toBe(1);
    expect(
      run.dispatch.mock.calls.some(([action]) => action.type === reconcilePanelColumnCount.type),
    ).toBe(false);
    expect(restored).toMatchObject({
      root: { type: 'panel', panelId: 'legacy' },
      focusedPanelId: 'legacy',
      canvasWidth: null,
      canvasWidthSource: null,
      columnCount: 1,
    });
    expect(restored.panels.legacy).toMatchObject({ activeTabId: tab.id, tabs: [tab] });
    expect(mocks.saveHistory).not.toHaveBeenCalled();
    expect(mocks.setJSON.mock.calls.at(-1)).toEqual([
      STORAGE_KEY_1,
      expect.objectContaining({
        root: { type: 'panel', panelId: 'legacy' },
        focusedPanelId: 'legacy',
        canvasWidth: null,
        canvasWidthSource: null,
        columnCount: 1,
      }),
    ]);
    await cancelSaga(run.task);
  });

  // intent-hq/intent#4835: the retention cap unmounts an out-of-view
  // workspace's panel-layout scope and remounts it later in the same session.
  // Storage holds only what was persisted from this in-memory layout (with
  // registry-held browser fields stripped), so re-installing it would replace
  // the live tabs with geometry shells and re-navigate the offscreen guest.
  it('keeps the live in-memory layout across a same-session scope remount', async () => {
    const run = startRestoreSaga(layout, []);
    await settle();
    run.dispatch(
      openTab(
        WS_1,
        {
          type: 'browser',
          title: 'Sandbox',
          closable: true,
          hostClientId: 'cli-desk',
          browserUrl: 'http://127.0.0.1:52345/',
          browserRequestedUrl: 'http://daemon.localhost:3000/',
          ownerAgentId: 'agent-1',
          emulatedSize: { width: 1280, height: 900 },
        },
        'panel-1',
        'b1',
      ),
    );
    await settle();
    const live = run.getState().panelLayout.byWorkspaceId[WS_1];
    const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout;
    expect(Object.values(persisted.panels).flatMap((panel) => panel.tabs)).toContainEqual(
      expect.not.objectContaining({ browserUrl: expect.anything() }),
    );
    mocks.getJSON.mockReturnValue(persisted);
    mocks.getJSON.mockClear();
    run.dispatch.mockClear();

    run.send(panelLayoutScopeUnmounted(WS_1));
    await settle();
    run.send(panelLayoutScopeMounted(WS_1));
    await settle();

    expect(mocks.getJSON).not.toHaveBeenCalled();
    expect(run.dispatch.mock.calls.map(([action]) => action.type)).not.toContain(
      initializeLayout.type,
    );
    expect(run.dispatch.mock.calls.map(([action]) => action.type)).not.toContain(
      setRestoreStatus.type,
    );
    expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(live);

    // The remounted workspace is still a mounted one: a later mutation persists.
    mocks.setJSON.mockClear();
    run.dispatch(updateTabTitle(WS_1, 'b1', 'Renamed'));
    await settle();
    expect(mocks.setJSON).toHaveBeenCalledTimes(1);
    await cancelSaga(run.task);
  });

  it('restores from storage again after clearPanelLayout voided the in-memory provenance', async () => {
    const run = startRestoreSaga(layout, []);
    await settle();
    run.dispatch.mockClear();
    mocks.getJSON.mockClear();

    run.send(panelLayoutScopeUnmounted(WS_1));
    run.dispatch(clearPanelLayout(WS_1));
    await settle();
    run.send(panelLayoutScopeMounted(WS_1));
    await settle();

    expect(mocks.getJSON).toHaveBeenCalledWith(STORAGE_KEY_1);
    expect(
      run.dispatch.mock.calls.find(([action]) => action.type === initializeLayout.type)?.[0].payload
        .layout,
    ).toMatchObject({ panels: layout.panels });
    expect(run.getState().panelLayout.byWorkspaceId[WS_1].restoreStatus).toBe('restored');
    await cancelSaga(run.task);
  });

  describe('same-session scope remount with the registry saga (intent-hq/intent#4835)', () => {
    const OWN = 'cli-desk';
    const REQUESTED = 'http://daemon.localhost:5920/workspace/x';
    const LIVE = 'http://127.0.0.1:63240/workspace/x';
    const MOVED = 'http://127.0.0.1:61111/workspace/x';
    const SIZE = { width: 1280, height: 900 };
    const claimedRow = (): BrowserTabListing => ({
      tabId: 'b1',
      workspaceId: WS_1,
      hostClientId: OWN,
      url: LIVE,
      requestedUrl: REQUESTED,
      title: 'Intent',
      ownerAgentId: 'agent-1',
      emulatedSize: SIZE,
      visibility: 'visible',
      displayed: true,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      hostConnected: true,
    });
    // What `stripRegistryHeldFields` leaves in storage for a registry-hosted tab.
    const storedShell: WorkspacePanelLayout = {
      ...layout,
      panels: {
        'panel-1': {
          id: 'panel-1',
          tabs: [{ id: 'b1', type: 'browser', title: 'Intent', closable: true, hostClientId: OWN }],
          activeTabId: 'b1',
        },
      },
    };

    async function flush(ms = REPORT_DEBOUNCE_MS) {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.advanceTimersByTimeAsync(0);
    }

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    /** Both sagas over the production reducers, the way the app runs them. */
    function startComposedSaga(stored: WorkspacePanelLayout) {
      mocks.getJSON.mockReturnValue(stored);
      let state: any = {
        ...storeState(WS_1),
        panelLayout: { byWorkspaceId: {} },
        browserTabRegistry: browserTabRegistryInitialState,
        browserClients: { ...browserClientsInitialState, ownClientId: OWN },
        daemonHealth: { health: 'healthy', connectionGeneration: 1 },
        workspaceAgents: { byWorkspaceId: { [WS_1]: { agentIds: [], foregroundAgentIds: [] } } },
        agentSessions: { byAgentId: {} },
        workspaceNotes: workspaceNotesReducer(undefined, { type: '@@test/init' }),
        workspace: {
          workspaces: createCollection('id', [{ id: WS_1 } as unknown as Workspace]),
          hasLoaded: true,
          loadedBackendId: LOCAL_CONNECTION_ID,
          detailHydrated: {},
        },
      };
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        state = {
          ...state,
          panelLayout: panelLayoutReducer(state.panelLayout, action),
          browserTabRegistry: browserTabRegistryReducer(state.browserTabRegistry, action),
          browserClients: browserClientsReducer(state.browserClients, action),
        };
        channel.put(action);
      });
      const task = runSaga({ channel, dispatch, getState: () => state }, function* root() {
        yield* fork(browserTabRegistrySaga);
        yield* panelLayoutSaga({ activeWorkspaceId: WS_1 });
      });
      return {
        dispatch,
        getState: () => state,
        send: channel.put,
        setConnectionGeneration: (connectionGeneration: number) => {
          state = { ...state, daemonHealth: { health: 'healthy', connectionGeneration } };
        },
        tabs: () =>
          Object.values(state.panelLayout.byWorkspaceId[WS_1]?.panels ?? {}).flatMap(
            (panel: any) => panel.tabs as PanelTab[],
          ),
        hidden: () => getItems(state.panelLayout.byWorkspaceId[WS_1].hiddenTabs) as PanelTab[],
        task,
      };
    }

    beforeEach(() => {
      mocks.listTabs.mockResolvedValue([claimedRow()]);
      mocks.syncTabs.mockResolvedValue({ drop: [] });
      mocks.removeTab.mockResolvedValue({ ok: true });
      mocks.upsertTab.mockImplementation(async (workspaceId: string, input: { tabId: string }) => ({
        ...claimedRow(),
        ...input,
        workspaceId,
      }));
    });

    // The retention cap unmounts an out-of-view workspace's scope and
    // remounts it later while its agent-owned tab's guest is kept alive
    // offscreen. The remount must not reinstall the persisted shell over the
    // live tab: the guest's own navigation report (`updateTabBrowserUrl`)
    // then lands on the live tab, not on a de-owned shell, and rows arriving
    // afterwards (here: a reconnect) complete nothing and re-resolve nothing.
    it('keeps the live tab, its claim and its guest across a retention-cap remount', async () => {
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: LIVE,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });
      const run = startComposedSaga(storedShell);
      await flush();
      // Restart path: the shell is restored and filled from the registry row.
      expect(run.tabs()).toEqual([
        expect.objectContaining({
          id: 'b1',
          browserUrl: LIVE,
          browserRequestedUrl: REQUESTED,
          ownerAgentId: 'agent-1',
          emulatedSize: SIZE,
        }),
      ]);
      const live = run.tabs()[0];
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout | undefined;
      expect(Object.values((persisted ?? storedShell).panels).flatMap((p) => p.tabs)[0]).toEqual(
        expect.not.objectContaining({ ownerAgentId: expect.anything() }),
      );
      mocks.getJSON.mockReturnValue(persisted ?? storedShell);
      mocks.getJSON.mockClear();
      mocks.listTabs.mockClear();
      mocks.upsertTab.mockClear();
      mocks.syncTabs.mockClear();
      mocks.resolveBrowserLinkUrl.mockClear();
      run.dispatch.mockClear();
      // The tunnel forward moved meanwhile: a re-resolution would navigate
      // the kept-alive guest to a new port.
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: MOVED,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });

      run.send(panelLayoutScopeUnmounted(WS_1));
      await flush(0);
      run.send(panelLayoutScopeMounted(WS_1));
      await flush();

      expect(mocks.getJSON).not.toHaveBeenCalled();
      expect(mocks.listTabs).not.toHaveBeenCalled();
      expect(run.dispatch.mock.calls.map(([action]) => action.type)).not.toContain(
        initializeLayout.type,
      );
      expect(run.tabs()[0]).toBe(live);

      // The guest reports its location; the rows land only afterwards.
      run.dispatch(updateTabBrowserUrl(WS_1, 'b1', LIVE));
      const listing = deferred<BrowserTabListing[]>();
      mocks.listTabs.mockReturnValue(listing.promise);
      run.setConnectionGeneration(2);
      run.dispatch(connectionStatusChanged('connected'));
      await flush(0);
      listing.resolve([claimedRow()]);
      await flush();

      expect(mocks.resolveBrowserLinkUrl).not.toHaveBeenCalled();
      expect(
        run.dispatch.mock.calls
          .filter(([action]) => action.type === updateTabBrowserUrl.type)
          .map(([action]) => action.payload[2]),
      ).toEqual([LIVE]);
      expect(mocks.upsertTab.mock.calls.filter(([, input]) => input.ownerAgentId === null)).toEqual(
        [],
      );
      expect(
        mocks.syncTabs.mock.calls.flatMap(([inputs]) =>
          (inputs as { ownerAgentId: string | null }[]).filter((i) => i.ownerAgentId === null),
        ),
      ).toEqual([]);
      expect(run.tabs()).toEqual([
        expect.objectContaining({
          id: 'b1',
          browserUrl: LIVE,
          browserRequestedUrl: REQUESTED,
          ownerAgentId: 'agent-1',
          emulatedSize: SIZE,
        }),
      ]);

      // Still owned: a close hides the tab instead of removing the row.
      run.dispatch(closeTab(WS_1, 'b1', 'panel-1', 1000));
      await flush();
      expect(run.hidden().map((t) => t.id)).toEqual(['b1']);
      expect(mocks.removeTab).not.toHaveBeenCalled();
      await cancelSaga(run.task);
    });

    // Closing the workspace tab is a full teardown (`workspaceUnmounted`, on
    // top of the scope unmount): the guests left with the workspace and the
    // registry forgot what it reported. A reopen is not an unpark — it must
    // restore from storage and settle again, or the registry stays
    // `unmounted` (no rows applied, no reports) until the next reconnect.
    it('restores from storage and re-reconciles the registry after a full workspaceUnmounted', async () => {
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: LIVE,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });
      const run = startComposedSaga(storedShell);
      await flush();
      expect(run.tabs()[0]).toEqual(expect.objectContaining({ id: 'b1', ownerAgentId: 'agent-1' }));
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout | undefined;
      mocks.getJSON.mockReturnValue(persisted ?? storedShell);
      mocks.getJSON.mockClear();
      mocks.listTabs.mockClear();
      mocks.upsertTab.mockClear();
      run.dispatch.mockClear();

      run.dispatch(panelLayoutScopeUnmounted(WS_1));
      run.dispatch(workspaceUnmounted(WS_1));
      await flush(0);
      expect(run.getState().browserTabRegistry.byWorkspaceId[WS_1].phase).toBe('unmounted');

      // Scope mount first — the guard must not key off the action type.
      run.dispatch(panelLayoutScopeMounted(WS_1));
      run.dispatch(workspaceMounted(WS_1));
      await flush();

      const types = run.dispatch.mock.calls.map(([action]) => action.type);
      expect(mocks.getJSON).toHaveBeenCalled();
      expect(types).toContain(initializeLayout.type);
      expect(
        run.dispatch.mock.calls
          .filter(([action]) => action.type === setRestoreStatus.type)
          .map(([action]) => action.payload[1]),
      ).toEqual(['pending', 'restored']);
      expect(mocks.listTabs).toHaveBeenCalledTimes(1);
      expect(run.getState().browserTabRegistry.byWorkspaceId[WS_1].phase).toBe('applied');
      expect(run.tabs()).toEqual([
        expect.objectContaining({
          id: 'b1',
          browserUrl: LIVE,
          browserRequestedUrl: REQUESTED,
          ownerAgentId: 'agent-1',
          emulatedSize: SIZE,
        }),
      ]);

      // The reporter is live again: a mutation reaches the daemon.
      run.dispatch(updateTabBrowserUrl(WS_1, 'b1', MOVED));
      await flush();
      expect(mocks.upsertTab).toHaveBeenCalledWith(
        WS_1,
        expect.objectContaining({ tabId: 'b1', url: MOVED }),
      );
      await cancelSaga(run.task);
    });
  });

  it('restores a legacy initial-agent layout without adding pin state', async () => {
    const legacyAgentTab = {
      ...tab,
      type: 'agent' as const,
      agentId: 'agent-1',
      workspaceId: WS_1,
    };
    const legacyLayout: WorkspacePanelLayout = {
      ...layout,
      panels: {
        'panel-1': { id: 'panel-1', tabs: [legacyAgentTab], activeTabId: legacyAgentTab.id },
      },
      newWorkspaceLifecycle: {
        revealSpecOnFirstWrite: true,
        initialAgentId: 'agent-1',
        initialAgentPending: false,
        spec: { noteId: 'spec', generation: null, state: 'revealed' },
      },
    };
    mocks.getJSON.mockReturnValue(legacyLayout);
    const { dispatch, task } = startSaga(storeState(WS_1));
    await settle();

    const restored = dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0].payload.layout;
    expect(restored.panels['panel-1']).not.toHaveProperty('pinned');
    await cancelSaga(task);
  });

  describe('collaborator restore (multiplayer w3)', () => {
    const terminalTab = { id: 'term-1', type: 'terminal' as const, title: 'Shell', closable: true };
    const ownedBrowserTab = {
      id: 'browser-owned',
      type: 'browser' as const,
      title: 'Agent page',
      closable: true,
      ownerAgentId: 'agent-1',
      browserUrl: 'http://a.test/',
    };
    const plainBrowserTab = {
      id: 'browser-plain',
      type: 'browser' as const,
      title: 'Page',
      closable: true,
      browserUrl: 'http://b.test/',
    };
    const hiddenOwnedBrowserTab = { ...ownedBrowserTab, id: 'browser-hidden' };
    const mixedLayout: WorkspacePanelLayout = {
      ...layout,
      root: {
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'panel-1' },
          { type: 'panel', panelId: 'panel-2' },
        ],
        sizes: [50, 50],
      },
      panels: {
        'panel-1': { id: 'panel-1', tabs: [tab, terminalTab], activeTabId: terminalTab.id },
        'panel-2': {
          id: 'panel-2',
          tabs: [ownedBrowserTab, plainBrowserTab],
          activeTabId: plainBrowserTab.id,
        },
      },
      hiddenTabs: [hiddenOwnedBrowserTab],
      columnCount: 2,
    };

    /** Fold what the saga dispatched through the real reducer, in order. */
    function reduceDispatched(dispatch: ReturnType<typeof vi.fn>) {
      return dispatch.mock.calls.reduce((acc, [action]) => panelLayoutReducer(acc, action), {
        byWorkspaceId: {},
      } as PanelLayoutSliceState);
    }

    async function restoreAs(myRole: 'owner' | 'collaborator', guestBrowserTabs = false) {
      mocks.getJSON.mockReturnValue(mixedLayout);
      const state = guestBrowserTabs ? withGuestBrowserTabs(storeState(WS_1)) : storeState(WS_1);
      state.workspace = { workspaces: createCollection('id', [{ id: WS_1, myRole } as never]) };
      const { dispatch, task } = startSaga(state);
      await settle();
      await cancelSaga(task);
      return dispatch;
    }

    const ownerOnlyTabs = (ws: WorkspacePanelLayoutState) =>
      Object.values(ws.panels)
        .flatMap((panel) => panel.tabs)
        .filter((t) => t.type === 'terminal' || t.type === 'browser')
        .map((t) => t.id);

    it('destroys restored terminal and browser tabs before settling and leaves nothing to reopen', async () => {
      const dispatch = await restoreAs('collaborator');
      const actions = dispatch.mock.calls.map(([action]) => action);
      const destroys = actions.filter((action) => action.type === destroyTabsByType.type);
      const initializedAt = actions.findIndex((action) => action.type === initializeLayout.type);
      const restoredAt = actions.findIndex(
        (action) => action.type === setRestoreStatus.type && action.payload[1] === 'restored',
      );
      expect(destroys.length).toBeGreaterThan(0);
      for (const destroy of destroys) {
        const at = actions.indexOf(destroy);
        expect(at).toBeGreaterThan(initializedAt);
        expect(at).toBeLessThan(restoredAt);
      }

      const settled = reduceDispatched(dispatch);
      const ws = settled.byWorkspaceId[WS_1];
      expect(ws.restoreStatus).toBe('restored');
      expect(ownerOnlyTabs(ws)).toEqual([]);
      expect(Object.values(ws.panels).flatMap((p) => p.tabs.map((t) => t.id))).toEqual([tab.id]);
      expect(getItems(ws.hiddenTabs)).toEqual([]);
      expect(ws.recentlyClosed.map((entry) => entry.tab.type)).not.toContain('terminal');
      expect(ws.recentlyClosed.map((entry) => entry.tab.type)).not.toContain('browser');
      for (const snapshot of ws.layoutHistory) {
        expect(
          Object.values(snapshot.panels)
            .flatMap((p) => p.tabs)
            .filter((t) => t.type === 'terminal' || t.type === 'browser'),
        ).toEqual([]);
      }

      let after = panelLayoutReducer(settled, reopenClosedTab(WS_1, 1000));
      after = panelLayoutReducer(after, reopenClosedTab(WS_1, 1001, terminalTab.id));
      after = panelLayoutReducer(after, restoreHiddenTab(WS_1, hiddenOwnedBrowserTab.id));
      after = panelLayoutReducer(after, goBack(WS_1));
      const reopened = after.byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(reopened)).toEqual([]);
      expect(getItems(reopened.hiddenTabs)).toEqual([]);
    });

    it('keeps restored browser tabs but destroys terminals when the daemon has guestBrowserTabs', async () => {
      const dispatch = await restoreAs('collaborator', true);
      const ws = reduceDispatched(dispatch).byWorkspaceId[WS_1];
      expect(ws.restoreStatus).toBe('restored');
      expect(ownerOnlyTabs(ws)).toEqual([ownedBrowserTab.id, plainBrowserTab.id]);
      expect(getItems(ws.hiddenTabs).map((t) => t.id)).toEqual([hiddenOwnedBrowserTab.id]);
      expect(ws.recentlyClosed.map((entry) => entry.tab.type)).not.toContain('terminal');
    });

    it('keeps guest browser tabs when the collaborator record arrives after the restore (workspace refresh) with guestBrowserTabs', async () => {
      const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
        workspaceListLoaded: false,
        guestBrowserTabs: true,
      });
      await settle();
      expect(ownerOnlyTabs(run.getState().panelLayout.byWorkspaceId[WS_1])).toHaveLength(3);

      run.dispatch(
        setWorkspaceEntity({ id: WS_1, myRole: 'collaborator' } as unknown as Workspace),
      );
      await settle();
      run.dispatch(
        replaceWorkspaceList([{ id: WS_1, myRole: 'collaborator' } as unknown as Workspace]),
      );
      run.dispatch(setWorkspaceHasLoaded(true));
      await settle();

      const ws = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(ws)).toEqual([ownedBrowserTab.id, plainBrowserTab.id]);
      expect(getItems(ws.hiddenTabs).map((t) => t.id)).toEqual([hiddenOwnedBrowserTab.id]);
      await cancelSaga(run.task);
    });

    it('preserves saved tabs while authority is unresolved and removes them after confirmed denial', async () => {
      mocks.getJSON.mockReturnValue(mixedLayout);
      const state = storeState(WS_1);
      // A host guest can retain one owned workspace. Confirm this workspace's
      // denial instead of using the host role as blanket management authority.
      state.workspace = {
        ...state.workspace,
        workspaces: createCollection('id', [{ id: WS_1, myRole: 'collaborator' } as never]),
      };
      const guest = withLegacyPrincipal(state, 'guest');
      state.principal = principalInitialState;
      const { dispatch, task, channel } = startSaga(state);
      await settle();
      expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toHaveLength(3);
      state.principal = guest.principal;
      channel.put(
        principalReceived(
          { context: guest.principal.context!, invalidation: 0, presentationVersion: 0 },
          guest.principal.snapshot!,
        ),
      );
      await settle();
      expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toEqual([]);
      await cancelSaga(task);
    });

    it.each(['single', 'bulk'] as const)(
      'removes Manager saved output panels after a %s workspace downgrade',
      async (kind) => {
        const savedTab = { ...terminalTab, id: 'saved-output', scriptId: 'saved' };
        mocks.getJSON.mockReturnValue({
          ...mixedLayout,
          panels: {
            ...mixedLayout.panels,
            'panel-1': { ...mixedLayout.panels['panel-1'], tabs: [tab, terminalTab, savedTab] },
          },
        });
        const state = storeState(WS_1);
        state.workspace = {
          ...workspaceReducer(undefined, { type: 'init' }),
          ...state.workspace,
          workspaces: createCollection('id', [
            { id: WS_1, myRole: 'manager', canManage: false } as never,
          ]),
        };
        state.principal = withLegacyPrincipal(state, 'guest').principal;
        state.principal.snapshot!.capabilities.workspaceGuestRoles = true;
        state.userPreferences = { ...state.userPreferences, labsMultiplayerEnabled: true };
        state.scripts = scriptsReducer(
          undefined,
          setScriptsData(WS_1, [
            {
              id: 'saved',
              workspaceId: WS_1,
              name: 'Check',
              command: 'pnpm check',
              mode: 'command',
              purpose: 'saved',
              source: 'user',
              createdAt: '2026-10-21',
              runtime: { status: 'idle', restartCount: 0 },
            },
          ]),
        );
        const { dispatch, task, channel } = startSaga(state);
        await settle();
        expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toEqual([
          savedTab.id,
        ]);
        const change = updateWorkspaceEntity(WS_1, { myRole: 'collaborator', canManage: false });
        const action = kind === 'bulk' ? bulkUpdateWorkspaceEntities([change]) : change;
        // The app batches single entity intents before they reach the reducer.
        state.workspace = workspaceReducer(state.workspace, bulkUpdateWorkspaceEntities([change]));
        channel.put(action);
        await settle();
        expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toEqual([]);
        await cancelSaga(task);
      },
    );

    it('preserves member tabs with Multiplayer off, then removes them on membership revocation', async () => {
      mocks.getJSON.mockReturnValue(mixedLayout);
      const state = storeState(WS_1);
      state.userPreferences = { ...userPreferencesInitialState, labsMultiplayerEnabled: false };
      state.workspace = {
        ...state.workspace,
        hasLoaded: true,
        loadedBackendId: LOCAL_CONNECTION_ID,
        workspaces: createCollection('id', [
          { id: WS_1, myRole: 'collaborator', canManage: true } as never,
        ]),
      };
      state.principal = {
        ...state.principal,
        snapshot: {
          ...state.principal.snapshot!,
          capabilities: { ...state.principal.snapshot!.capabilities, hostMembership: true },
          principal: {
            ...state.principal.snapshot!.principal,
            isAdministrator: false,
            hostRole: 'member',
            hostMembershipRevision: 1,
          },
        },
        minimumRevision: 1,
      };
      const { dispatch, task, channel } = startSaga(state);
      await settle();
      expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toHaveLength(3);
      const revoked = hostMembershipChanged({
        revision: 2,
        principalId: state.principal.boundPrincipalId!,
        hostRole: 'guest',
        action: 'removed',
      });
      state.principal = principalReducer(state.principal, revoked);
      channel.put(revoked);
      await settle();
      expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toEqual([]);
      await cancelSaga(task);
    });

    it.each(['reconnect', 'backend change'])(
      'does not delete saved tabs on a stale denial after %s',
      async (transition) => {
        mocks.getJSON.mockReturnValue(mixedLayout);
        const state = storeState(WS_1);
        const oldGuest = withLegacyPrincipal(state, 'guest').principal;
        const { dispatch, task, channel } = startSaga(state);
        await settle();
        if (transition === 'reconnect') {
          state.principal = principalReducer(state.principal, backendReconnected());
        } else {
          state.connections = { ...state.connections, windowBackendId: REMOTE_ID };
          state.principal = principalReducer(
            state.principal,
            principalContextChanged(selectPrincipalConnectionContext.select(state)),
          );
        }
        const stale = principalReceived(
          { context: oldGuest.context!, invalidation: 0, presentationVersion: 0 },
          oldGuest.snapshot!,
        );
        state.principal = principalReducer(state.principal, stale);
        channel.put(stale);
        await settle();
        expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toHaveLength(3);

        const current = withLegacyPrincipal(state).principal;
        const admitted = principalReceived(
          {
            context: state.principal.context!,
            invalidation: state.principal.invalidation,
            presentationVersion: state.principal.presentationVersion,
          },
          current.snapshot!,
        );
        state.principal = principalReducer(state.principal, admitted);
        channel.put(admitted);
        for (const enabled of [false, true, false]) {
          const preference = setLabsMultiplayerEnabled(enabled);
          state.userPreferences = userPreferencesReducer(state.userPreferences, preference);
          state.principal = principalReducer(state.principal, preference);
          channel.put(preference);
          await settle();
          expect(ownerOnlyTabs(reduceDispatched(dispatch).byWorkspaceId[WS_1])).toHaveLength(3);
        }
        expect(dispatch.mock.calls.some(([action]) => action.type === destroyTabsByType.type)).toBe(
          false,
        );
        await cancelSaga(task);
      },
    );

    it('leaves an owner restore free of role-driven tab destroys', async () => {
      const dispatch = await restoreAs('owner');
      expect(dispatch.mock.calls.some(([action]) => action.type === destroyTabsByType.type)).toBe(
        false,
      );
      const ws = reduceDispatched(dispatch).byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(ws).sort()).toEqual(
        [terminalTab.id, ownedBrowserTab.id, plainBrowserTab.id].sort(),
      );
      expect(getItems(ws.hiddenTabs).map((t) => t.id)).toEqual([hiddenOwnedBrowserTab.id]);
    });

    const ownerOnlyTabsInHistory = (ws: WorkspacePanelLayoutState) =>
      ws.layoutHistory.flatMap((snapshot) =>
        Object.values(snapshot.panels)
          .flatMap((p) => p.tabs)
          .filter((t) => t.type === 'terminal' || t.type === 'browser')
          .map((t) => t.id),
      );

    it('keeps owner-only tabs out of disk history that lands after the restore purge', async () => {
      let resolveHistory!: (value: unknown) => void;
      mocks.loadHistory.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
      );
      const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
        myRole: 'collaborator',
      });
      await settle();
      expect(run.getState().panelLayout.byWorkspaceId[WS_1].restoreStatus).toBe('restored');
      expect(ownerOnlyTabs(run.getState().panelLayout.byWorkspaceId[WS_1])).toEqual([]);

      resolveHistory({
        history: [
          { ...mixedLayout, timestamp: 1 },
          { ...mixedLayout, timestamp: 2 },
        ],
        historyIndex: 1,
      });
      await settle();

      const imported = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(imported.layoutHistory).toHaveLength(2);
      expect(ownerOnlyTabsInHistory(imported)).toEqual([]);

      run.dispatch(goBack(WS_1));
      run.dispatch(goForward(WS_1));
      const navigated = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(navigated)).toEqual([]);
      expect(getItems(navigated.hiddenTabs)).toEqual([]);
      await cancelSaga(run.task);
    });

    it('withholds owner-only tabs when a backend switch re-restores a mounted workspace', async () => {
      const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
        myRole: 'collaborator',
      });
      await settle();
      expect(ownerOnlyTabs(run.getState().panelLayout.byWorkspaceId[WS_1])).toEqual([]);

      run.dispatch.mockClear();
      run.setBackendId(REMOTE_ID);
      run.send(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      const actions = run.dispatch.mock.calls.map(([action]) => action);
      const initializedAt = actions.findIndex((action) => action.type === initializeLayout.type);
      const restoredAt = actions.findIndex(
        (action) => action.type === setRestoreStatus.type && action.payload[1] === 'restored',
      );
      const destroyAt = actions.findIndex((action) => action.type === destroyTabsByType.type);
      expect(initializedAt).toBeGreaterThanOrEqual(0);
      expect(destroyAt).toBeGreaterThan(initializedAt);
      expect(destroyAt).toBeLessThan(restoredAt);

      const ws = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(ws.restoreStatus).toBe('restored');
      expect(ownerOnlyTabs(ws)).toEqual([]);
      expect(getItems(ws.hiddenTabs)).toEqual([]);
      expect(ws.recentlyClosed.map((entry) => entry.tab.type)).not.toContain('terminal');
      expect(ws.recentlyClosed.map((entry) => entry.tab.type)).not.toContain('browser');
      await cancelSaga(run.task);
    });

    // Layout restore can win the startup race against `workspace.list`: the
    // role is unknown, so the persisted owner-only tabs mount. The record
    // arriving afterwards — by itself or with the list load — must strip them.
    it.each([
      ['alone', (row: Workspace) => setWorkspaceEntity(row)],
      ['in a bulk upsert', (row: Workspace) => setWorkspaceEntities([row])],
    ])(
      'strips owner-only tabs when the collaborator record arrives %s after the restore',
      async (_, upsert) => {
        const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
          workspaceListLoaded: false,
        });
        await settle();
        const restored = run.getState().panelLayout.byWorkspaceId[WS_1];
        expect(restored.restoreStatus).toBe('restored');
        expect(ownerOnlyTabs(restored)).toEqual([
          terminalTab.id,
          ownedBrowserTab.id,
          plainBrowserTab.id,
        ]);
        expect(run.dispatch.mock.calls.map(([a]) => a.type)).not.toContain(destroyTabsByType.type);

        run.dispatch(upsert({ id: WS_1, myRole: 'collaborator' } as unknown as Workspace));
        await settle();

        const ws = run.getState().panelLayout.byWorkspaceId[WS_1];
        expect(ownerOnlyTabs(ws)).toEqual([]);
        expect(Object.values(ws.panels).flatMap((p) => p.tabs.map((t) => t.id))).toEqual([tab.id]);
        expect(getItems(ws.hiddenTabs)).toEqual([]);
        expect(ws.recentlyClosed).toEqual([]);
        await cancelSaga(run.task);
      },
    );

    it('strips owner-only tabs when the workspace list loads after the restore', async () => {
      const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
        workspaceListLoaded: false,
      });
      await settle();
      expect(ownerOnlyTabs(run.getState().panelLayout.byWorkspaceId[WS_1])).toHaveLength(3);

      run.dispatch(
        replaceWorkspaceList([{ id: WS_1, myRole: 'collaborator' } as unknown as Workspace]),
      );
      run.dispatch(setWorkspaceHasLoaded(true));
      await settle();

      const ws = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(ws)).toEqual([]);
      expect(Object.values(ws.panels).flatMap((p) => p.tabs.map((t) => t.id))).toEqual([tab.id]);
      expect(getItems(ws.hiddenTabs)).toEqual([]);
      await cancelSaga(run.task);
    });

    it('leaves an owner layout untouched when the record arrives after the restore', async () => {
      const run = startRestoreSaga(mixedLayout, [], emptyWorkspaceState, undefined, {
        workspaceListLoaded: false,
      });
      await settle();
      const before = run.getState().panelLayout.byWorkspaceId[WS_1];

      run.dispatch(setWorkspaceEntity({ id: WS_1, myRole: 'owner' } as unknown as Workspace));
      run.dispatch(setWorkspaceHasLoaded(true));
      await settle();

      const after = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(ownerOnlyTabs(after)).toEqual(ownerOnlyTabs(before));
      expect(after.panels).toBe(before.panels);
      await cancelSaga(run.task);
    });
  });

  it('removes an explicit legacy unpin during restore', async () => {
    const explicitUnpin: WorkspacePanelLayout = {
      ...layout,
      panels: {
        'panel-1': {
          ...layout.panels['panel-1'],
          tabs: [{ ...tab, type: 'agent', agentId: 'agent-1', workspaceId: WS_1 }],
          pinned: false,
        },
      },
    };
    mocks.getJSON.mockReturnValue(explicitUnpin);
    const { dispatch, task } = startSaga(storeState(WS_1));
    await settle();

    const restored = dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0].payload.layout;
    expect(restored.panels['panel-1']).not.toHaveProperty('pinned');
    await cancelSaga(task);
  });

  it('removes all pin state from a partially migrated layout', async () => {
    const initialAgentTab = {
      ...tab,
      type: 'agent' as const,
      agentId: 'agent-1',
      workspaceId: WS_1,
    };
    const partiallyMigrated: WorkspacePanelLayout = {
      root: {
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'panel-1' },
          { type: 'panel', panelId: 'panel-2' },
        ],
        sizes: [50, 50],
      },
      panels: {
        'panel-1': { id: 'panel-1', tabs: [initialAgentTab], activeTabId: initialAgentTab.id },
        'panel-2': { id: 'panel-2', tabs: [], activeTabId: null, pinned: true },
      },
      focusedPanelId: 'panel-1',
      newWorkspaceLifecycle: {
        revealSpecOnFirstWrite: true,
        initialAgentId: 'agent-1',
        initialAgentPending: false,
        spec: { noteId: 'spec', generation: null, state: 'revealed' },
      },
    };
    mocks.getJSON.mockReturnValue(partiallyMigrated);
    const { dispatch, task } = startSaga(storeState(WS_1));
    await settle();

    const restored = dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0].payload.layout;
    expect(Object.keys(restored.panels)).toEqual(['panel-1', 'panel-2']);
    expect(restored.panels['panel-1']).not.toHaveProperty('pinned');
    expect(restored.panels['panel-2']).not.toHaveProperty('pinned');
    await cancelSaga(task);
  });

  it('removes foreign workspace panels while restoring persisted layout state', async () => {
    const foreignTab = { ...tab, id: 'foreign-tab', workspaceId: WS_2 };
    const contaminatedLayout: WorkspacePanelLayout = {
      root: {
        type: 'split',
        direction: 'horizontal',
        children: [layout.root, { type: 'panel', panelId: 'foreign-panel' }],
        sizes: [50, 50],
      },
      panels: {
        ...layout.panels,
        'foreign-panel': {
          id: 'foreign-panel',
          tabs: [foreignTab],
          activeTabId: foreignTab.id,
        },
      },
      focusedPanelId: 'foreign-panel',
    };
    mocks.getJSON.mockReturnValue(contaminatedLayout);
    const { dispatch, task } = startSaga(storeState(WS_1));
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      setRestoreStatus(WS_1, 'pending'),
      initializeLayout(WS_1, layout),
      setRestoreStatus(WS_1, 'restored'),
    ]);
    await cancelSaga(task);
  });

  it('marks missing and malformed mount storage exactly and skips invalid workspace ids', async () => {
    mocks.getJSON.mockImplementation((key: string) =>
      key.endsWith(WS_1) ? undefined : { bad: true },
    );
    const { channel, dispatch, task } = startSaga();
    await settle();
    channel.put(workspaceMounted(WS_1));
    channel.put(workspaceMounted(WS_2));
    channel.put(workspaceMounted('optimistic-new'));
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual([
      setRestoreStatus.type,
      resetLayout.type,
      setRestoreStatus.type,
      setRestoreStatus.type,
      resetLayout.type,
      setRestoreStatus.type,
    ]);
    expect(
      dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.type === setRestoreStatus.type),
    ).toEqual([
      setRestoreStatus(WS_1, 'pending'),
      setRestoreStatus(WS_1, 'empty'),
      setRestoreStatus(WS_2, 'pending'),
      setRestoreStatus(WS_2, 'invalid'),
    ]);
    await cancelSaga(task);
  });

  describe('empty restored layout reconciliation', () => {
    const emptyStoredLayout: WorkspacePanelLayout = {
      root: { type: 'panel', panelId: 'empty-panel' },
      panels: { 'empty-panel': { id: 'empty-panel', tabs: [], activeTabId: null } },
      focusedPanelId: 'empty-panel',
    };
    const foreignOnlyLayout: WorkspacePanelLayout = {
      root: { type: 'panel', panelId: 'foreign-panel' },
      panels: {
        'foreign-panel': {
          id: 'foreign-panel',
          tabs: [
            {
              id: 'foreign-tab',
              type: 'agent',
              title: 'Foreign',
              agentId: 'foreign-agent',
              workspaceId: WS_2,
              closable: true,
            },
          ],
          activeTabId: 'foreign-tab',
        },
      },
      focusedPanelId: 'foreign-panel',
    };

    // A stored layout that restores valid but tabless ('empty',
    // 'normalized-empty', 'tabless-split') is a lost panel tree, not a user
    // choice, and reseeds with the first-open resolver (initial agent first).
    it.each([
      ['missing', undefined, 'agent-initial'],
      ['invalid', { bad: true }, 'agent-recent'],
      ['empty', emptyStoredLayout, 'agent-initial'],
      ['normalized-empty', foreignOnlyLayout, 'agent-initial'],
      ['tabless-split', tablessSplitFixture(), 'agent-initial'],
    ])('opens the expected agent after a %s restore', async (_name, stored, expectedAgentId) => {
      const initial = agent('agent-initial', 'Initial', undefined, { isInitialAgent: true });
      const recent = agent('agent-recent', 'Recent', '2026-07-31T02:00:00.000Z');
      const background = agent('agent-background', 'Background', '2026-07-31T03:00:00.000Z', {
        isBackground: true,
      });
      const delegated = agent('agent-delegated', 'Delegated', '2026-07-31T04:00:00.000Z', {
        metadata: { createdByAgentId: 'agent-initial' },
      });
      const run = startRestoreSaga(stored, [initial, recent, background, delegated]);
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      const tabs = Object.values(workspace.panels).flatMap((panel: any) => panel.tabs);
      expect(tabs).toEqual([expect.objectContaining({ type: 'agent', agentId: expectedAgentId })]);
      expect(workspace.focusedPanelId).toBeTruthy();
      expect(workspace.pendingFocusTabId).toBe(tabs[0].id);
      expect(
        Object.values(workspace.panels).find((panel: any) => panel.tabs.length > 0),
      ).not.toHaveProperty('pinned');
      expect(mocks.setJSON.mock.calls.at(-1)?.[1]).toMatchObject({
        focusedPanelId: workspace.focusedPanelId,
        panels: workspace.panels,
      });
      await cancelSaga(run.task);
    });

    it('reseeds and persists the primary agent tab for a restored tabless split (lost panel tree)', async () => {
      const initial = agent('agent-initial', 'Coordinator', undefined, { isInitialAgent: true });
      const run = startRestoreSaga(tablessSplitFixture(), [initial]);
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(workspace.restoreStatus).toBe('restored');
      const tabs = Object.values(workspace.panels).flatMap((panel: any) => panel.tabs);
      expect(tabs).toEqual([expect.objectContaining({ type: 'agent', agentId: 'agent-initial' })]);
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout;
      expect(
        Object.values(persisted.panels).flatMap((panel) => panel.tabs.map((tab) => tab.agentId)),
      ).toEqual(['agent-initial']);
      await cancelSaga(run.task);
    });

    it('keeps the layout empty when the user closed the last tab this session', async () => {
      const initial = agent('agent-initial', 'Coordinator', undefined, { isInitialAgent: true });
      const run = startRestoreSaga(layout, [initial]);
      await settle();
      mocks.setJSON.mockClear();

      run.dispatch(closeTab(WS_1, tab.id, 'panel-1', 30));
      run.dispatch(setAgents(WS_1, [initial]));
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(Object.values(workspace.panels).flatMap((panel: any) => panel.tabs)).toEqual([]);
      expect(
        run.dispatch.mock.calls.filter(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toHaveLength(0);
      // The explicit close is the one tabless write that must reach storage.
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout;
      expect(Object.values(persisted.panels).flatMap((panel) => panel.tabs)).toEqual([]);
      await cancelSaga(run.task);
    });

    it('persists the empty layout after a Cmd+W last-tab close and keeps it empty on remount', async () => {
      const initial = agent('agent-initial', 'Coordinator', undefined, { isInitialAgent: true });
      const run = startRestoreSaga(layout, [initial]);
      await settle();
      mocks.setJSON.mockClear();

      // Cmd+W dispatches closeFocusedPanelTab; its inner closeTab never reaches the store.
      run.dispatch(closeFocusedPanelTab(WS_1, 30));
      await settle();

      expect(
        Object.values(run.getState().panelLayout.byWorkspaceId[WS_1].panels).flatMap(
          (panel: any) => panel.tabs,
        ),
      ).toEqual([]);
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout;
      expect(persisted).toBeDefined();
      expect(Object.values(persisted.panels).flatMap((panel) => panel.tabs)).toEqual([]);

      mocks.getJSON.mockReturnValue(persisted);
      run.dispatch(workspaceUnmounted(WS_1));
      await settle();
      run.dispatch(workspaceMounted(WS_1));
      run.dispatch(setAgents(WS_1, [initial]));
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(workspace.restoreStatus).toBe('restored');
      expect(Object.values(workspace.panels).flatMap((panel: any) => panel.tabs)).toEqual([]);
      expect(
        run.dispatch.mock.calls.filter(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toHaveLength(0);
      await cancelSaga(run.task);
    });

    it('keeps a user-emptied layout empty across a same-session unmount and remount', async () => {
      const initial = agent('agent-initial', 'Coordinator', undefined, { isInitialAgent: true });
      const run = startRestoreSaga(layout, [initial]);
      await settle();
      run.dispatch(closeTab(WS_1, tab.id, 'panel-1', 30));
      await settle();
      const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout;
      expect(Object.values(persisted.panels).flatMap((panel) => panel.tabs)).toEqual([]);

      // Switching workspaces and back re-restores from the tabless storage entry.
      mocks.getJSON.mockReturnValue(persisted);
      run.dispatch(workspaceUnmounted(WS_1));
      await settle();
      run.dispatch(workspaceMounted(WS_1));
      run.dispatch(setAgents(WS_1, [initial]));
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(workspace.restoreStatus).toBe('restored');
      expect(Object.values(workspace.panels).flatMap((panel: any) => panel.tabs)).toEqual([]);
      expect(
        run.dispatch.mock.calls.filter(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toHaveLength(0);
      await cancelSaga(run.task);
    });

    it('reseeds a tabless layout restored from another backend even after a user close this session', async () => {
      const initial = agent('agent-initial', 'Coordinator', undefined, { isInitialAgent: true });
      const run = startRestoreSaga(layout, [initial]);
      await settle();
      run.dispatch(closeTab(WS_1, tab.id, 'panel-1', 30));
      await settle();
      expect(run.getState().panelLayout.byWorkspaceId[WS_1].emptiedByUserClose).toBe(true);
      run.dispatch.mockClear();

      // The incoming backend's stored layout is tabless too, but its user
      // never emptied it: the outgoing session's close must not carry over.
      mocks.getJSON.mockReturnValue(tablessSplitFixture());
      run.setBackendId(REMOTE_ID);
      run.send(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      run.dispatch(setAgents(WS_1, [initial]));
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      expect(workspace.restoreStatus).toBe('restored');
      expect(workspace.emptiedByUserClose).toBe(false);
      const tabs = Object.values(workspace.panels).flatMap((panel: any) => panel.tabs);
      expect(tabs).toEqual([expect.objectContaining({ type: 'agent', agentId: 'agent-initial' })]);
      await cancelSaga(run.task);
    });

    it.each([
      ['no user-message stamp', {}],
      ['wrong workspace', { workspaceId: WS_2 }],
      ['deleted status', { status: 'deleted' }],
      ['pending deletion', { pendingDeleteAt: '2026-07-31T03:00:00.000Z' }],
      ['background marker', { isBackground: true }],
      ['delegation marker', { metadata: { createdByAgentId: 'agent-parent' } }],
      ['child marker', { parentSessionId: 'agent-parent' }],
    ])('leaves the restored layout empty for %s', async (_name, overrides) => {
      const timestamp = Object.keys(overrides).length ? '2026-07-31T02:00:00.000Z' : undefined;
      const ineligible = agent('agent-ineligible', 'Ineligible', timestamp, overrides);
      const run = startRestoreSaga(emptyStoredLayout, [ineligible]);
      await settle();
      run.dispatch(setAgents(WS_1, [ineligible]));
      await settle();

      const tabs = Object.values(run.getState().panelLayout.byWorkspaceId[WS_1].panels).flatMap(
        (panel: any) => panel.tabs,
      );
      expect(tabs).toEqual([]);
      expect(
        run.dispatch.mock.calls.filter(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toHaveLength(0);
      await cancelSaga(run.task);
    });

    it('reconciles once when the agent snapshot arrives after the empty restore', async () => {
      const initial = agent('agent-initial', 'Initial', undefined, { isInitialAgent: true });
      const recent = agent('agent-recent', 'Recent', '2026-07-31T02:00:00.000Z');
      const run = startRestoreSaga(emptyStoredLayout, []);
      await settle();

      run.dispatch(setAgents(WS_1, [initial, recent]));
      run.dispatch(setAgents(WS_1, [initial, recent]));
      await settle();

      const tabs = Object.values(run.getState().panelLayout.byWorkspaceId[WS_1].panels).flatMap(
        (panel: any) => panel.tabs,
      );
      expect(tabs).toEqual([expect.objectContaining({ agentId: 'agent-initial' })]);
      expect(
        run.dispatch.mock.calls.filter(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toHaveLength(1);
      await cancelSaga(run.task);
    });

    it('leaves a non-empty restored layout unchanged', async () => {
      const recent = agent('agent-recent', 'Recent', '2026-07-31T02:00:00.000Z');
      const run = startRestoreSaga(layout, [recent]);
      await settle();

      const { version: _version, ...restoredLayout } = layout;
      expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toMatchObject(restoredLayout);
      expect(
        run.dispatch.mock.calls.some(([action]) => action.type === openTabInAdjacentOrSplit.type),
      ).toBe(false);
      await cancelSaga(run.task);
    });

    describe('existing-workspace default panels', () => {
      const coordinator = agent('coordinator', 'Coordinator', undefined, {
        metadata: { specialist: 'spec-writer' },
      });
      const first = agent('first', 'First');
      const child = agent('child', 'Delegated coordinator', undefined, {
        parentAgentId: 'parent',
        isInitialAgent: true,
      });
      const tabs = (run: ReturnType<typeof startRestoreSaga>) =>
        Object.values(run.getState().panelLayout.byWorkspaceId[WS_1].panels).flatMap(
          (panel: any) => panel.tabs,
        );
      const loadSpec = (run: ReturnType<typeof startRestoreSaga>, content = '# Plan') =>
        run.dispatch(loadWorkspaceNotesSucceeded([WS_1], { [WS_1]: [specNote(content)] }));
      function expectPair(run: ReturnType<typeof startRestoreSaga>, agentId: string) {
        const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
        expect(workspace.root).toMatchObject({ type: 'split', direction: 'horizontal' });
        const panels = workspace.root.children.map((node: any) => workspace.panels[node.panelId]);
        expect(panels.map((panel: any) => panel.tabs)).toEqual([
          [expect.objectContaining({ type: 'agent', agentId })],
          [expect.objectContaining({ type: 'note', noteId: 'spec' })],
        ]);
        expect(panels.every((panel: any) => panel.activeTabId === panel.tabs[0].id)).toBe(true);
      }

      it('opens an existing spec that has content', async () => {
        const run = startRestoreSaga(undefined, [child, first, coordinator]);
        await settle();
        loadSpec(run, '# Existing plan');
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it.each(['', '  \n'])(
        'opens an empty spec (%j) beside the agent only once it is written',
        async (content) => {
          const run = startRestoreSaga(undefined, [child, first, coordinator]);
          await settle();
          loadSpec(run, content);
          expect(tabs(run)).toEqual([
            expect.objectContaining({ type: 'agent', agentId: 'coordinator' }),
          ]);
          run.dispatch(applyNoteUpdated(WS_1, 'spec', { ...specNote('# Plan'), rev: 1 }));
          expectPair(run, 'coordinator');
          await cancelSaga(run.task);
        },
      );

      it('keeps a deferred empty spec across a relaunch', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        await settle();
        loadSpec(run, '');
        const saved = run.getState().panelLayout.byWorkspaceId[WS_1];
        expect(saved.newWorkspaceLifecycle).toMatchObject({
          revealSpecOnFirstWrite: true,
          initialAgentId: 'coordinator',
          spec: { state: 'deferred' },
        });
        const persisted = mocks.setJSON.mock.calls.at(-1)?.[1] as WorkspacePanelLayout | undefined;
        expect(persisted?.newWorkspaceLifecycle).toMatchObject({
          revealSpecOnFirstWrite: true,
          spec: { state: 'deferred' },
        });
        await cancelSaga(run.task);

        const relaunched = startRestoreSaga(persisted, [coordinator]);
        await settle();
        loadSpec(relaunched, '# Written while closed');
        expectPair(relaunched, 'coordinator');
        await cancelSaga(relaunched.task);
      });

      it.each(['close all', 'resize', 'open and close the spec'])(
        'drops the deferred spec after a user %s',
        async (edit) => {
          const run = startRestoreSaga(undefined, [coordinator]);
          await settle();
          loadSpec(run, '');
          const panelId = run.getState().panelLayout.byWorkspaceId[WS_1].focusedPanelId;
          if (edit === 'close all') run.dispatch(closeAllTabs(WS_1, panelId ?? undefined));
          if (edit === 'resize') run.dispatch(resizePanelLayoutRightEdge(WS_1, 720, 1200, 1200));
          if (edit === 'open and close the spec') {
            run.dispatch(
              openTab(WS_1, { type: 'note', noteId: 'spec', title: 'Spec', closable: true }),
            );
            const spec = tabs(run).find((tab: any) => tab.type === 'note');
            run.dispatch(closeTab(WS_1, spec.id));
          }
          const edited = run.getState().panelLayout.byWorkspaceId[WS_1];
          expect(edited.newWorkspaceLifecycle).toBeNull();
          run.dispatch(applyNoteUpdated(WS_1, 'spec', { ...specNote('# Plan'), rev: 1 }));
          expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(edited);
          await cancelSaga(run.task);
        },
      );

      it('waits for the notes load before judging a Spec pushed early as empty', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        await settle();
        const { content: _content, ...metadata } = specNote('');
        run.dispatch(noteMetadataPushed(WS_1, metadata));
        run.dispatch(setAgents(WS_1, [coordinator]));
        loadSpec(run, '# Written plan');
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it('opens a Spec whose body has not been fetched yet', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        await settle();
        run.dispatch(
          loadWorkspaceNotesSucceeded([WS_1], {
            [WS_1]: [{ ...specNote(''), contentLength: 42 }],
          }),
        );
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it('uses the first top-level agent without requiring chat history', async () => {
        const run = startRestoreSaga(undefined, [child, first, agent('later', 'Later')]);
        await settle();
        loadSpec(run);
        expectPair(run, 'first');
        await cancelSaga(run.task);
      });

      it('prefers a later coordinator over an initial non-coordinator', async () => {
        const initial = agent('initial', 'Implementor', undefined, {
          isInitialAgent: true,
          metadata: { specialist: 'implementor' },
        });
        const run = startRestoreSaga(undefined, [initial, coordinator]);
        await settle();
        loadSpec(run);
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it('keeps list order when a later non-coordinator has an initial marker', async () => {
        const initial = agent('initial', 'Implementor', undefined, {
          isInitialAgent: true,
          metadata: { specialist: 'implementor' },
        });
        const run = startRestoreSaga(undefined, [first, initial]);
        await settle();
        loadSpec(run);
        expectPair(run, 'first');
        await cancelSaga(run.task);
      });

      it('prefers a coordinator role over an earlier ordinary agent', async () => {
        const run = startRestoreSaga(undefined, [
          first,
          agent('role', 'Planner', undefined, {
            metadata: { specialist: 'spec-writer' },
          }),
        ]);
        await settle();
        loadSpec(run);
        expectPair(run, 'role');
        await cancelSaga(run.task);
      });

      it.each(['notes-first', 'agents-first', 'restore-last'])(
        'handles %s arrival without duplicate tabs',
        async (order) => {
          let finishRestore!: (value: unknown) => void;
          const stored =
            order === 'restore-last'
              ? new Promise((resolve) => {
                  finishRestore = resolve;
                })
              : undefined;
          const run = startRestoreSaga(stored, []);
          await settle();
          if (order === 'agents-first') run.dispatch(setAgents(WS_1, [first, coordinator]));
          loadSpec(run);
          run.dispatch(setAgents(WS_1, [first, coordinator]));
          if (order === 'restore-last') finishRestore(undefined);
          await settle();
          loadSpec(run);
          run.dispatch(setAgents(WS_1, [first, coordinator]));
          expectPair(run, 'coordinator');
          await cancelSaga(run.task);
        },
      );

      it('opens only the agent when no spec exists, then the spec once one is written', async () => {
        const run = startRestoreSaga(undefined, [coordinator], emptyWorkspaceState, [
          {
            kind: 'issue',
            url: 'https://github.com/acme/widgets/issues/7',
            owner: 'acme',
            repo: 'widgets',
            number: 7,
          },
        ]);
        await settle();
        run.dispatch(loadWorkspaceNotesSucceeded([WS_1], { [WS_1]: [] }));
        expect(tabs(run)).toEqual([
          expect.objectContaining({ type: 'agent', agentId: 'coordinator' }),
        ]);
        expect(mocks.getWorkspace).not.toHaveBeenCalled();
        loadSpec(run);
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it.each(['close', 'open', 'resize'])(
        'does not overwrite a user %s while notes are loading',
        async (edit) => {
          const run = startRestoreSaga(undefined, [coordinator]);
          await settle();
          const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
          if (edit === 'close') run.dispatch(closeAllTabs(WS_1, workspace.focusedPanelId));
          if (edit === 'open')
            run.dispatch(
              openTab(WS_1, { type: 'note', noteId: 'mine', title: 'My note', closable: true }),
            );
          if (edit === 'resize') run.dispatch(resizePanelLayoutRightEdge(WS_1, 720, 1200, 1200));
          const edited = run.getState().panelLayout.byWorkspaceId[WS_1];
          loadSpec(run);
          run.dispatch(setAgents(WS_1, [coordinator]));
          expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(edited);
          await cancelSaga(run.task);
        },
      );

      it('waits for the complete agent snapshot before choosing a default', async () => {
        const run = startRestoreSaga(undefined, [first], emptyWorkspaceState, undefined, {
          agentsLoaded: false,
        });
        await settle();
        loadSpec(run);
        expect(tabs(run)).toEqual([]);
        // Production hydration marks readiness before publishing the complete list.
        run.dispatch(setAgentsLoaded(WS_1, true));
        expect(tabs(run)).toEqual([]);
        run.dispatch(setAgents(WS_1, [first, coordinator]));
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it('respects user edits before the agent snapshot arrives', async () => {
        const run = startRestoreSaga(undefined, []);
        await settle();
        run.dispatch(
          splitPanel(
            WS_1,
            run.getState().panelLayout.byWorkspaceId[WS_1].focusedPanelId,
            'horizontal',
          ),
        );
        const edited = run.getState().panelLayout.byWorkspaceId[WS_1];
        run.dispatch(setAgents(WS_1, [coordinator]));
        loadSpec(run);
        expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(edited);
        await cancelSaga(run.task);
      });

      it('allows automatic column initialization before agents and notes arrive', async () => {
        const run = startRestoreSaga(undefined, []);
        await settle();
        run.dispatch(reconcilePanelColumnCount(WS_1, 2));
        run.dispatch(setAgents(WS_1, [coordinator]));
        loadSpec(run);
        expectPair(run, 'coordinator');
        await cancelSaga(run.task);
      });

      it('finishes pending defaults when notes arrive while the panel scope is unmounted', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        try {
          await settle();
          run.dispatch(panelLayoutScopeUnmounted(WS_1));
          loadSpec(run);
          expect(tabs(run)).toHaveLength(1);
          run.dispatch(panelLayoutScopeMounted(WS_1));
          await settle();
          expectPair(run, 'coordinator');
          run.dispatch(panelLayoutScopeUnmounted(WS_1));
          run.dispatch(panelLayoutScopeMounted(WS_1));
          await settle();
          expectPair(run, 'coordinator');
        } finally {
          await cancelSaga(run.task);
        }
      });

      it.each(['sidebar reveal', 'navigation restore'])(
        'cancels pending defaults after a user %s, including after remount',
        async (kind) => {
          const run = startRestoreSaga(undefined, [coordinator]);
          try {
            await settle();
            const source = run.getState().panelLayout.byWorkspaceId[WS_1].focusedPanelId;
            run.dispatch(
              openHiddenTab(
                WS_1,
                {
                  type: 'browser',
                  title: 'Browser',
                  browserUrl: 'https://example.test',
                  closable: true,
                  workspaceId: WS_1,
                  ownerAgentId: 'coordinator',
                },
                'browser-tab',
              ),
            );
            run.dispatch(
              kind === 'sidebar reveal'
                ? revealHiddenTabAvoidingPanel(WS_1, 'browser-tab', source)
                : restoreHiddenTab(WS_1, 'browser-tab'),
            );
            const edited = run.getState().panelLayout.byWorkspaceId[WS_1];
            loadSpec(run);
            expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(edited);
            run.dispatch(panelLayoutScopeUnmounted(WS_1));
            run.dispatch(panelLayoutScopeMounted(WS_1));
            await settle();
            loadSpec(run);
            expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(edited);
          } finally {
            await cancelSaga(run.task);
          }
        },
      );

      it('allows a pending spec after a background browser restore without focus', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        try {
          await settle();
          run.dispatch(
            openHiddenTab(
              WS_1,
              {
                type: 'browser',
                title: 'Browser',
                browserUrl: 'https://example.test',
                closable: true,
              },
              'browser-tab',
            ),
          );
          run.dispatch(restoreHiddenTab(WS_1, 'browser-tab', undefined, false));
          loadSpec(run);
          expect(tabs(run).some((tab: PanelTab) => tab.noteId === 'spec')).toBe(true);
        } finally {
          await cancelSaga(run.task);
        }
      });

      it('never reopens a spec closed after default panels settle', async () => {
        const run = startRestoreSaga(undefined, [coordinator]);
        await settle();
        loadSpec(run);
        const spec = tabs(run).find((tab: PanelTab) => tab.noteId === 'spec');
        expect(spec).toBeDefined();
        run.dispatch(closeTab(WS_1, spec.id));
        loadSpec(run);
        expect(tabs(run)).toHaveLength(1);
        await cancelSaga(run.task);
      });

      it('restores a populated saved layout without reading agent state', async () => {
        const run = startRestoreSaga(layout, []);
        delete run.getState().workspaceAgents;
        await settle();
        expect(run.getState().panelLayout.byWorkspaceId[WS_1].restoreStatus).toBe('restored');
        expect(tabs(run)).toHaveLength(1);
        await cancelSaga(run.task);
      });

      it('leaves saved layouts authoritative when a spec arrives', async () => {
        const run = startRestoreSaga(layout, [coordinator]);
        await settle();
        const restored = run.getState().panelLayout.byWorkspaceId[WS_1];
        loadSpec(run);
        expect(run.getState().panelLayout.byWorkspaceId[WS_1]).toBe(restored);
        await cancelSaga(run.task);
      });

      it('does not open a delegated initial agent or an orphan spec', async () => {
        const run = startRestoreSaga(undefined, [child]);
        await settle();
        loadSpec(run);
        expect(tabs(run)).toEqual([]);
        await cancelSaga(run.task);
      });
    });
  });

  it('restores and cleans up a rendered canonical panel-layout scope', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const { channel, dispatch, task } = startSaga();
    await settle();
    channel.put(panelLayoutScopeMounted(WS_1));
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      setRestoreStatus(WS_1, 'pending'),
      initializeLayout(WS_1, layout),
      setRestoreStatus(WS_1, 'restored'),
    ]);

    channel.put(panelLayoutScopeUnmounted(WS_1));
    await settle();
    expect(mocks.clearAdapter).toHaveBeenCalledWith(WS_1);
    await cancelSaga(task);
  });

  describe('restart rehydration of tunneled browser tabs (monorepo#2789)', () => {
    const REQUESTED = 'http://daemon.localhost:3000/';
    const DEAD_TUNNEL = 'http://127.0.0.1:52345/';
    const FRESH_TUNNEL = 'http://127.0.0.1:61111/';

    function browserLayout(tabOverrides: Record<string, unknown> = {}): WorkspacePanelLayout {
      const browserTab = {
        id: 'tab-b',
        type: 'browser' as const,
        title: 'Browser',
        closable: true,
        browserUrl: DEAD_TUNNEL,
        browserRequestedUrl: REQUESTED,
        ...tabOverrides,
      };
      return {
        root: { type: 'panel', panelId: 'panel-1' },
        panels: {
          'panel-1': { id: 'panel-1', tabs: [browserTab], activeTabId: browserTab.id },
        },
        focusedPanelId: 'panel-1',
        canvasWidth: null,
        canvasWidthSource: null,
      };
    }

    // The rehydration saga re-reads the store before retargeting (stale
    // guard), so these tests need state that reflects the saga's own
    // dispatches (initializeLayout, updateTabBrowserUrl) — unlike startSaga's
    // static state.
    function startReducingSaga(options: { backendId?: () => string } = {}) {
      const getBackendId = options.backendId ?? (() => LOCAL_CONNECTION_ID);
      let panelLayout: ReturnType<typeof panelLayoutReducer> = { byWorkspaceId: {} };
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        panelLayout = panelLayoutReducer(panelLayout, action);
        channel.put(action);
      });
      const getState = () => ({
        ...storeState(WS_1, getBackendId()),
        panelLayout,
      });
      const task = runSaga({ channel, dispatch, getState }, panelLayoutSaga, {
        activeWorkspaceId: null,
      });
      return { channel, dispatch, getState, task };
    }

    it('re-resolves a restored tunneled tab onto the fresh endpoint', async () => {
      mocks.getJSON.mockReturnValue(browserLayout());
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: FRESH_TUNNEL,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });
      const { channel, dispatch, task } = startReducingSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      expect(mocks.resolveBrowserLinkUrl).toHaveBeenCalledWith(REQUESTED, expect.anything());
      expect(dispatch.mock.calls.map(([action]) => action)).toContainEqual(
        updateTabBrowserUrl(WS_1, 'tab-b', FRESH_TUNNEL, REQUESTED),
      );
      await cancelSaga(task);
    });

    it('re-resolves a restored hidden tunneled tab onto the fresh endpoint', async () => {
      const layout = browserLayout();
      const browserTab = layout.panels['panel-1'].tabs[0];
      layout.panels['panel-1'] = { id: 'panel-1', tabs: [], activeTabId: null };
      layout.hiddenTabs = [browserTab];
      mocks.getJSON.mockReturnValue(layout);
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: FRESH_TUNNEL,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });
      const { channel, dispatch, getState, task } = startReducingSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toContainEqual(
        updateTabBrowserUrl(WS_1, 'tab-b', FRESH_TUNNEL, REQUESTED),
      );
      expect(getItem(getState().panelLayout.byWorkspaceId[WS_1].hiddenTabs, 'tab-b')).toMatchObject(
        {
          browserUrl: FRESH_TUNNEL,
          browserRequestedUrl: REQUESTED,
        },
      );
      await cancelSaga(task);
    });

    it('leaves the tab untouched when the resolution lands on the stored URL', async () => {
      mocks.getJSON.mockReturnValue(browserLayout());
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: DEAD_TUNNEL,
        rewritten: true,
        requestedUrl: REQUESTED,
      });
      const { channel, dispatch, task } = startReducingSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      expect(dispatch.mock.calls.some(([action]) => action.type === updateTabBrowserUrl.type)).toBe(
        false,
      );
      await cancelSaga(task);
    });

    it('never resolves legacy layouts without a requested URL (byte-identical restore)', async () => {
      mocks.getJSON.mockReturnValue(browserLayout({ browserRequestedUrl: undefined }));
      const { channel, dispatch, task } = startSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      expect(mocks.resolveBrowserLinkUrl).not.toHaveBeenCalled();
      expect(dispatch.mock.calls.some(([action]) => action.type === updateTabBrowserUrl.type)).toBe(
        false,
      );
      await cancelSaga(task);
    });

    it('falls back to the requested URL when the rewrite cannot be established', async () => {
      mocks.getJSON.mockReturnValue(browserLayout());
      // resolveBrowserLinkUrl never throws: a failed resolution passes the
      // URL through unresolved, so the tab lands on its requested URL and the
      // normal navigation error path shows instead of the dead port.
      mocks.resolveBrowserLinkUrl.mockResolvedValue({ url: REQUESTED, rewritten: false });
      const { channel, dispatch, task } = startReducingSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toContainEqual(
        updateTabBrowserUrl(WS_1, 'tab-b', REQUESTED, REQUESTED),
      );
      await cancelSaga(task);
    });

    it('re-resolves restored tunneled tabs on the backend-switch restore path too', async () => {
      const remoteKey = `backend:${REMOTE_ID}:${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_1}`;
      mocks.getJSON.mockImplementation((key: string) =>
        key === remoteKey ? browserLayout() : undefined,
      );
      mocks.resolveBrowserLinkUrl.mockResolvedValue({
        url: FRESH_TUNNEL,
        rewritten: true,
        requestedUrl: REQUESTED,
        tunneled: true,
      });
      let backendId = LOCAL_CONNECTION_ID;
      const { channel, dispatch, task } = startReducingSaga({ backendId: () => backendId });
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      expect(mocks.resolveBrowserLinkUrl).toHaveBeenCalledWith(REQUESTED, expect.anything());
      expect(dispatch.mock.calls.map(([action]) => action)).toContainEqual(
        updateTabBrowserUrl(WS_1, 'tab-b', FRESH_TUNNEL, REQUESTED),
      );
      await cancelSaga(task);
    });

    it('drops a stale resolution when the tab navigated while the probe was in flight', async () => {
      mocks.getJSON.mockReturnValue(browserLayout());
      let resolveProbe!: (value: unknown) => void;
      mocks.resolveBrowserLinkUrl.mockReturnValue(
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
      );
      const { channel, dispatch, task } = startReducingSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      // User navigates the tab while the dead-port probe is still running
      // (harness dispatch reduces the store and forwards to the channel).
      dispatch(updateTabBrowserUrl(WS_1, 'tab-b', 'http://127.0.0.1:59999/', REQUESTED));
      dispatch.mockClear();

      resolveProbe({ url: FRESH_TUNNEL, rewritten: true, requestedUrl: REQUESTED, tunneled: true });
      await settle();

      // The late resolution must not clobber the newer navigation.
      expect(dispatch.mock.calls.some(([action]) => action.type === updateTabBrowserUrl.type)).toBe(
        false,
      );
      await cancelSaga(task);
    });

    it('settles hydration while rehydration probes are still in flight (listTabs must not time out)', async () => {
      mocks.getJSON.mockReturnValue(browserLayout());
      // A never-settling resolution simulates the dead-port reachability
      // probe (1.5s+ per tab). Hydration callers (browser IPC listTabs, with
      // main's 500ms timeout) wait on the restore settling — an attached
      // rehydration fork would hold `call(handleWorkspaceMountedRestore)`
      // open until every probe finishes.
      mocks.resolveBrowserLinkUrl.mockReturnValue(new Promise(() => {}));
      const { channel, dispatch, task } = startSaga();
      await settle();

      let hydrated = false;
      const state = storeState();
      const waiter = runSaga({ channel, dispatch, getState: () => state }, function* () {
        yield* hydrateWorkspaceLayout(WS_1);
        hydrated = true;
      });
      await settle();

      expect(mocks.resolveBrowserLinkUrl).toHaveBeenCalled();
      expect(hydrated).toBe(true);
      expect(dispatch.mock.calls.map(([action]) => action)).toContainEqual(
        setRestoreStatus(WS_1, 'restored'),
      );
      await waiter.toPromise();
      await cancelSaga(task);
    });

    it('settles every mounted workspace on switch while rehydration probes are still in flight', async () => {
      const remoteKey2 = `backend:${REMOTE_ID}:${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_2}`;
      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 || key === remoteKey2 ? browserLayout() : undefined,
      );
      // Both workspaces restore a tunneled tab whose probe never settles. An
      // attached fork would serialize the probes into the switch restore
      // loop, leaving WS_2's pre-registered inflight entry pending.
      mocks.resolveBrowserLinkUrl.mockReturnValue(new Promise(() => {}));
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const getState = () => storeState(WS_1, backendId);
      const task = runSaga({ channel, dispatch, getState }, panelLayoutSaga, {
        activeWorkspaceId: WS_1,
      });
      await settle();
      channel.put(workspaceMounted(WS_2));
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      let waited = false;
      const waiter = runSaga({ channel, dispatch, getState }, function* () {
        yield* waitForWorkspaceLayoutRestore(WS_2);
        waited = true;
      });
      await settle();

      expect(mocks.resolveBrowserLinkUrl).toHaveBeenCalled();
      expect(waited).toBe(true);
      const dispatched = dispatch.mock.calls.map(([action]) => action);
      expect(dispatched).toContainEqual(setRestoreStatus(WS_1, 'restored'));
      expect(dispatched).toContainEqual(setRestoreStatus(WS_2, 'restored'));
      await waiter.toPromise();
      await cancelSaga(task);
    });
  });

  it.each([
    {
      name: 'drops an unprovenanced legacy fill',
      stored: { ...layout, canvasWidth: 1600, canvasWidthSource: undefined },
      expectedWidth: null,
      expectedSource: null,
    },
    {
      name: 'preserves a proven user width',
      stored: { ...layout, canvasWidth: 720, canvasWidthSource: 'explicit' as const },
      expectedWidth: 720,
      expectedSource: 'explicit',
    },
  ])('$name during restore', async ({ stored, expectedWidth, expectedSource }) => {
    mocks.getJSON.mockReturnValue(stored);
    const { channel, dispatch, task } = startSaga();
    await settle();
    channel.put(panelLayoutScopeMounted(WS_1));
    await settle();

    const restored = dispatch.mock.calls.find(
      ([action]) => action.type === initializeLayout.type,
    )?.[0].payload.layout;
    expect(restored).toMatchObject({
      canvasWidth: expectedWidth,
      canvasWidthSource: expectedSource,
    });
    await cancelSaga(task);
  });

  it('persists explicit width provenance with the exact user width', async () => {
    mocks.getJSON.mockReturnValue(undefined);
    const state = storeState();
    state.panelLayout.byWorkspaceId[WS_1] = {
      ...workspaceState(),
      canvasWidth: 720,
      canvasWidthSource: 'explicit',
    };
    const { channel, task } = startSaga(state);
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    expect(mocks.setJSON.mock.calls[0]?.[1]).toMatchObject({
      canvasWidth: 720,
      canvasWidthSource: 'explicit',
    });
    await cancelSaga(task);
  });

  it.each(persistActionCreators)(
    'persists the exact post-reducer layout for $type',
    async (creator) => {
      mocks.getJSON.mockReturnValue(undefined);
      const { channel, task } = startSaga();
      await settle();
      channel.put({ type: creator.type, payload: { wsId: WS_1 } });
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
      await cancelSaga(task);
    },
  );

  // showTab on a visible-but-inactive tab dispatches only activateVisibleTab,
  // so the activation must persist and snapshot on its own or it is lost on
  // relaunch until an unrelated layout action runs.
  it('persists and snapshots an in-place tab activation (activateVisibleTab)', async () => {
    mocks.getJSON.mockReturnValue(undefined);
    const { channel, task } = startSaga();
    await settle();
    channel.put(activateVisibleTab(WS_1, 'tab-1'));
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await settle();
    expect(mocks.saveHistory).toHaveBeenCalledWith(
      WS_1,
      expect.objectContaining({ workspaceId: WS_1, history: [snapshot] }),
      LOCAL_CONNECTION_ID,
    );
    await cancelSaga(task);
  });

  it('persists and snapshots a reopened panel column through one watcher', async () => {
    const { channel, task } = startSaga();
    await settle();
    channel.put({ type: reopenClosedPanelColumn.type, payload: { wsId: WS_1 } });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await settle();
    expect(mocks.saveHistory).toHaveBeenCalledWith(
      WS_1,
      expect.objectContaining({ workspaceId: WS_1, history: [snapshot] }),
      LOCAL_CONNECTION_ID,
    );
    await cancelSaga(task);
  });

  it('does not reconcile other workspaces when one workspace changes its column count', async () => {
    const state = storeState();
    const { channel, dispatch, task } = startSaga(state);
    await settle();
    dispatch.mockClear();

    channel.put(setPanelColumnCount(WS_1, 3));
    await settle();

    expect(
      dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.type === reconcilePanelColumnCount.type),
    ).toEqual([]);

    await cancelSaga(task);
  });

  it.each([openHiddenTab, openTabBehindActive])(
    'persists $type without adding panel history',
    async (open) => {
      mocks.getJSON.mockReturnValue(undefined);
      const { channel, task } = startSaga();
      await settle();

      channel.put(open(WS_1, { type: 'browser', title: 'Background', closable: true }));
      await settle();

      expect(mocks.setJSON).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
      await settle();
      expect(mocks.saveHistory).not.toHaveBeenCalled();
      await cancelSaga(task);
    },
  );

  // Sidebar/footer reveals persist without adding panel history
  // (monorepo#3112).
  it('persists revealHiddenTabAvoidingPanel without adding panel history', async () => {
    mocks.getJSON.mockReturnValue(undefined);
    const { channel, task } = startSaga();
    await settle();

    channel.put(revealHiddenTabAvoidingPanel(WS_1, 'tab-hidden', 'panel-1'));
    await settle();

    expect(mocks.setJSON).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await settle();
    expect(mocks.saveHistory).not.toHaveBeenCalled();
    await cancelSaga(task);
  });

  // The footer's "Close hidden tabs" destroy (monorepo#2857 semantics) must
  // reach both stores: an unpersisted layout reloads with the hidden tab
  // back, and unpersisted history lets goBack resurrect it after a reload.
  it('persists the layout and purged history after destroyHiddenTabsByOwnerAgent', async () => {
    const owned = {
      id: 'tab-owned',
      type: 'browser' as const,
      title: 'Owned',
      closable: true,
      browserUrl: 'http://a.test/',
      ownerAgentId: 'agent-1',
    };
    const before = storeState();
    before.panelLayout.byWorkspaceId[WS_1] = {
      ...workspaceState([{ ...snapshot, timestamp: 5 }, snapshot]),
      panels: { 'panel-1': { id: 'panel-1', tabs: [tab, owned], activeTabId: tab.id } },
    };
    // The user hid the tab from the tab bar (hide-on-close), then destroyed it
    // from the footer; the real reducers produce the post-destroy state.
    const hidden = panelLayoutReducer(before.panelLayout, closeTab(WS_1, owned.id, 'panel-1', 10));
    expect(getItem(hidden.byWorkspaceId[WS_1].hiddenTabs, owned.id)).toBeDefined();
    const state = {
      ...before,
      panelLayout: panelLayoutReducer(
        hidden,
        destroyHiddenTabsByOwnerAgent(WS_1, 'agent-1', null, 11),
      ),
    };
    mocks.getJSON.mockReturnValue(undefined);
    const { channel, task } = startSaga(state);
    await settle();
    channel.put(destroyHiddenTabsByOwnerAgent(WS_1, 'agent-1', null, 11));
    await settle();

    expect(mocks.setJSON).toHaveBeenCalledTimes(1);
    const stored = mocks.setJSON.mock.calls[0]?.[1] as WorkspacePanelLayout;
    expect(stored.hiddenTabs ?? []).toEqual([]);
    expect(stored.panels['panel-1'].tabs.map((t) => t.id)).toEqual([tab.id]);

    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await settle();
    expect(mocks.saveHistory).toHaveBeenCalledTimes(1);
    const [savedWsId, savedHistory, savedBackendId] = mocks.saveHistory.mock.calls[0];
    expect(savedWsId).toBe(WS_1);
    expect(savedBackendId).toBe(LOCAL_CONNECTION_ID);
    expect(savedHistory.history.length).toBeGreaterThan(0);
    for (const entry of savedHistory.history) {
      expect(entry.panels['panel-1'].tabs.map((t: { id: string }) => t.id)).not.toContain(owned.id);
    }
    await cancelSaga(task);
  });

  it('persists saved widths instead of the session-only expanded geometry', async () => {
    const state = storeState();
    state.panelLayout.byWorkspaceId[WS_1] = {
      ...workspaceState(),
      root: {
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'panel-1' },
          { type: 'panel', panelId: 'panel-2' },
        ],
        sizes: [100, 0],
      },
      panels: {
        ...layout.panels,
        'panel-2': { id: 'panel-2', tabs: [], activeTabId: null },
      },
      expandedPanelId: 'panel-1',
      savedSizesBeforeExpand: [{ nodePath: [], sizes: [35, 65] }],
      canvasWidth: 1652,
      savedCanvasWidthBeforeExpand: null,
      canvasWidthSource: 'explicit',
      savedCanvasWidthSourceBeforeExpand: null,
    };
    const { channel, task } = startSaga(state);
    await settle();
    channel.put(toggleExpandPanel(WS_1, 'panel-1'));
    await settle();

    expect(mocks.setJSON.mock.calls[0]?.[1]).toMatchObject({
      root: { sizes: [35, 65] },
      canvasWidth: null,
      canvasWidthSource: null,
    });
    await cancelSaga(task);
  });

  it('protects a non-empty stored layout from a pre-restore empty-state write', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const state = storeState();
    state.panelLayout.byWorkspaceId[WS_1] = { ...emptyWorkspaceState };
    const { channel, task } = startSaga(state);
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'default'] });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([]);
    await cancelSaga(task);
  });

  it('protects a non-empty stored layout from any pre-restore write, even with in-memory tabs', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const { channel, task } = startSaga();
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([]);
    await cancelSaga(task);
  });

  it('persists normally once the workspace has been restored', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const { channel, task } = startSaga();
    await settle();
    channel.put(workspaceMounted(WS_1));
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
    await cancelSaga(task);
  });

  // A hang can tear tabs out of the in-memory layout before the scope
  // unmounts; the persist that follows must not write that tabless tree over
  // the stored populated one (only an explicit user close may).
  describe('post-restore tabless writes', () => {
    const tablessInMemory = {
      ...workspaceState(),
      panels: { 'panel-1': { id: 'panel-1', tabs: [], activeTabId: null } },
    };
    const tablessPersisted = {
      ...layout,
      panels: { 'panel-1': { id: 'panel-1', tabs: [], activeTabId: null } },
    };

    async function restoreThenEmptyInMemory() {
      mocks.getJSON.mockReturnValue(layout);
      const state = storeState();
      const run = startSaga(state);
      await settle();
      run.channel.put(workspaceMounted(WS_1));
      await settle();
      mocks.setJSON.mockClear();
      state.panelLayout.byWorkspaceId[WS_1] = tablessInMemory;
      return run;
    }

    it.each([reconcileStaleAgentTabs, closeTabsByAgentId, updateTabTitle, focusPanel])(
      'leaves a stored layout with tabs untouched when $type runs against a tabless in-memory layout',
      async (creator) => {
        const { channel, task } = await restoreThenEmptyInMemory();
        channel.put({ type: creator.type, payload: { wsId: WS_1 } });
        await settle();

        expect(mocks.setJSON.mock.calls).toEqual([]);
        await cancelSaga(task);
      },
    );

    it('writes nothing on scope or workspace unmount of a tabless in-memory layout', async () => {
      const { channel, task } = await restoreThenEmptyInMemory();
      channel.put(panelLayoutScopeUnmounted(WS_1));
      channel.put(workspaceUnmounted(WS_1));
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([]);
      await cancelSaga(task);
    });

    it('leaves a stored layout with only hidden tabs untouched too', async () => {
      const hiddenOnly = { ...layout, panels: tablessPersisted.panels, hiddenTabs: [tab] };
      mocks.getJSON.mockReturnValue(hiddenOnly);
      const state = storeState();
      const { channel, task } = startSaga(state);
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();
      mocks.setJSON.mockClear();
      state.panelLayout.byWorkspaceId[WS_1] = tablessInMemory;
      channel.put({ type: updateTabTitle.type, payload: { wsId: WS_1 } });
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([]);
      await cancelSaga(task);
    });

    it.each([
      closeTab,
      closeActiveTab,
      closeFocusedPanelTab,
      closeAllTabs,
      closeTabsByType,
      closePanel,
      resetLayout,
    ])('still persists the tabless layout for the explicit user close $type', async (creator) => {
      const { channel, task } = await restoreThenEmptyInMemory();
      channel.put({ type: creator.type, payload: { wsId: WS_1 } });
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, tablessPersisted]]);
      await cancelSaga(task);
    });

    it('treats a destroying closeTab as teardown, not an explicit user close', async () => {
      const { channel, task } = await restoreThenEmptyInMemory();
      channel.put(closeTab(WS_1, tab.id, 'panel-1', 10, { destroy: true }));
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([]);
      await cancelSaga(task);
    });

    it('persists a tabless layout when the stored one has no tabs either', async () => {
      mocks.getJSON.mockReturnValue(tablessPersisted);
      const state = storeState();
      const { channel, task } = startSaga(state);
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();
      mocks.setJSON.mockClear();
      state.panelLayout.byWorkspaceId[WS_1] = tablessInMemory;
      channel.put({ type: focusPanel.type, payload: { wsId: WS_1 } });
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, tablessPersisted]]);
      await cancelSaga(task);
    });
  });

  // REV-2 §5.45: a registry-hosted browser tab persists geometry only; its
  // URL/owner/size are restored from the daemon and must not shadow it.
  it('persists registry-hosted browser tabs without their registry-held fields', async () => {
    const hosted = {
      id: 'tab-hosted',
      type: 'browser' as const,
      title: 'Hosted',
      closable: true,
      browserUrl: 'http://a.test/',
      browserRequestedUrl: 'http://localhost:1/',
      ownerAgentId: 'agent-1',
      ownerAgentName: 'Agent',
      emulatedSize: { width: 800, height: 600 },
      hostClientId: 'cli-desk',
    };
    const legacy = {
      id: 'tab-legacy',
      type: 'browser' as const,
      title: 'Legacy',
      closable: true,
      browserUrl: 'http://legacy.test/',
    };
    const hiddenHosted = { ...hosted, id: 'tab-hidden' };
    // A pre-migration store still carries the fields; the first write after
    // restore drops them.
    const panels = {
      'panel-1': { id: 'panel-1', tabs: [hosted, legacy], activeTabId: hosted.id },
    };
    mocks.getJSON.mockReturnValue({ ...layout, panels, hiddenTabs: [hiddenHosted] });
    const state = storeState();
    state.panelLayout.byWorkspaceId[WS_1] = {
      ...workspaceState(),
      panels,
      hiddenTabs: createCollection('id', [hiddenHosted]),
    };
    const { channel, task } = startSaga(state);
    await settle();
    channel.put(workspaceMounted(WS_1));
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    expect(mocks.setJSON).toHaveBeenCalledTimes(1);
    const stored = mocks.setJSON.mock.calls[0]?.[1] as WorkspacePanelLayout;
    expect(stored.panels['panel-1'].tabs).toEqual([
      {
        id: 'tab-hosted',
        type: 'browser',
        title: 'Hosted',
        closable: true,
        hostClientId: 'cli-desk',
      },
      legacy,
    ]);
    expect(stored.hiddenTabs).toEqual([
      {
        id: 'tab-hidden',
        type: 'browser',
        title: 'Hosted',
        closable: true,
        hostClientId: 'cli-desk',
      },
    ]);
    await cancelSaga(task);
  });

  it('round-trips browser requested URL and viewport with the persisted tab', async () => {
    const browserTab = {
      id: 'tab-b',
      type: 'browser' as const,
      title: 'Browser',
      closable: true,
      browserUrl: 'http://127.0.0.1:52345/',
      browserRequestedUrl: 'http://daemon.localhost:3000/',
      viewport: { mode: 'preset' as const, presetId: 'iphone-se', width: 375, height: 667 },
    };
    const state = storeState();
    state.panelLayout.byWorkspaceId[WS_1] = {
      ...workspaceState(),
      panels: {
        'panel-1': { id: 'panel-1', tabs: [browserTab], activeTabId: browserTab.id },
      },
    };
    mocks.getJSON.mockReturnValue(undefined);
    const { channel, task } = startSaga(state);
    await settle();
    channel.put(workspaceMounted(WS_1));
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    const persisted = mocks.setJSON.mock.calls.find(([key]) => key === STORAGE_KEY_1)?.[1];
    expect(persisted?.panels['panel-1'].tabs[0]).toMatchObject({
      browserUrl: 'http://127.0.0.1:52345/',
      browserRequestedUrl: 'http://daemon.localhost:3000/',
      viewport: { mode: 'preset', presetId: 'iphone-se', width: 375, height: 667 },
    });
    await cancelSaga(task);
  });

  it('keeps persisting a parked (restored then unmounted) workspace', async () => {
    mocks.getJSON.mockReturnValue(layout);
    const { channel, task } = startSaga();
    await settle();
    channel.put(workspaceMounted(WS_1));
    await settle();
    channel.put(workspaceUnmounted(WS_1));
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
    await cancelSaga(task);
  });

  it('survives a local-storage failure and processes the next mutation', async () => {
    mocks.getJSON.mockReturnValue(undefined);
    mocks.setJSON.mockImplementationOnce(() => {
      throw new Error('quota');
    });
    const { channel, task } = startSaga();
    await settle();
    channel.put({ type: focusPanel.type, payload: [WS_1, 'panel-1'] });
    channel.put({ type: focusPanel.type, payload: [WS_2, 'panel-1'] });
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([
      [STORAGE_KEY_1, layout],
      [`${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_2}`, layout],
    ]);
    await cancelSaga(task);
  });

  it('debounces history independently across workspaces', async () => {
    const { channel, task } = startSaga();
    await settle();
    channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
    channel.put({ type: closeTab.type, payload: { wsId: WS_1 } });
    channel.put({ type: openTab.type, payload: { wsId: WS_2 } });
    await settle();
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await vi.runAllTimersAsync();
    await settle();
    const persistedAt = new Date(NOW.getTime() + HISTORY_PERSIST_DEBOUNCE_MS).toISOString();

    expect(mocks.saveHistory.mock.calls).toEqual([
      [
        WS_1,
        {
          version: 1,
          workspaceId: WS_1,
          history: [snapshot],
          historyIndex: 0,
          lastUpdated: persistedAt,
        },
        LOCAL_CONNECTION_ID,
      ],
      [
        WS_2,
        {
          version: 1,
          workspaceId: WS_2,
          history: [{ ...snapshot, timestamp: 20 }],
          historyIndex: 0,
          lastUpdated: persistedAt,
        },
        LOCAL_CONNECTION_ID,
      ],
    ]);
    await cancelSaga(task);
  });

  it('coalesces repeated same-key history updates and reads the latest state', async () => {
    const state = storeState();
    const { channel, task } = startSaga(state);
    await settle();
    channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
    await settle();
    state.panelLayout.byWorkspaceId[WS_1] = workspaceState([{ ...snapshot, timestamp: 30 }]);
    channel.put({ type: closeTab.type, payload: { wsId: WS_1 } });
    await settle();
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    await settle();

    expect(mocks.saveHistory.mock.calls).toEqual([
      [
        WS_1,
        {
          version: 1,
          workspaceId: WS_1,
          history: [{ ...snapshot, timestamp: 30 }],
          historyIndex: 0,
          lastUpdated: new Date(NOW.getTime() + HISTORY_PERSIST_DEBOUNCE_MS).toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
    ]);
    await cancelSaga(task);
  });

  it('loads valid history after initialization and ignores malformed history', async () => {
    mocks.loadHistory
      .mockResolvedValueOnce({
        version: 1,
        workspaceId: WS_1,
        history: [snapshot],
        historyIndex: 0,
        lastUpdated: NOW.toISOString(),
      })
      .mockResolvedValueOnce({ history: 'bad', historyIndex: 0 });
    const { channel, dispatch, task } = startSaga();
    await settle();
    channel.put(initializeLayout(WS_1, layout));
    await settle();
    channel.put(initializeLayout(WS_2, layout));
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      loadLayoutHistory(WS_1, [snapshot], 0),
    ]);
    await cancelSaga(task);
  });

  it('removes foreign workspace panels from loaded layout history', async () => {
    const foreignTab = { ...tab, id: 'foreign-tab', workspaceId: WS_2 };
    const contaminatedSnapshot: LayoutSnapshot = {
      root: {
        type: 'split',
        direction: 'horizontal',
        children: [layout.root, { type: 'panel', panelId: 'foreign-panel' }],
        sizes: [50, 50],
      },
      panels: {
        ...layout.panels,
        'foreign-panel': {
          id: 'foreign-panel',
          tabs: [foreignTab],
          activeTabId: foreignTab.id,
        },
      },
      focusedPanelId: 'foreign-panel',
      timestamp: 20,
    };
    mocks.loadHistory.mockResolvedValue({
      version: 1,
      workspaceId: WS_1,
      history: [contaminatedSnapshot],
      historyIndex: 0,
      lastUpdated: NOW.toISOString(),
    });
    const { channel, dispatch, task } = startSaga();
    await settle();
    channel.put(initializeLayout(WS_1, layout));
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      loadLayoutHistory(WS_1, [{ ...layout, timestamp: 20 }], 0),
    ]);
    await cancelSaga(task);
  });

  it('ignores an empty workspace id when clearing persisted layout', async () => {
    const { channel, task } = startSaga();
    await settle();
    channel.put(clearPanelLayout(''));
    await settle();

    expect(mocks.removeItem.mock.calls).toEqual([]);
    await cancelSaga(task);
  });

  it('survives rejected history loads, history saves, and adapter cleanup', async () => {
    const historyData = {
      version: 1,
      workspaceId: WS_2,
      history: [{ ...snapshot, timestamp: 20 }],
      historyIndex: 0,
      lastUpdated: NOW.toISOString(),
    };
    mocks.loadHistory
      .mockRejectedValueOnce(new Error('history load failed'))
      .mockResolvedValueOnce(historyData);
    mocks.saveHistory
      .mockRejectedValueOnce(new Error('history save failed'))
      .mockResolvedValueOnce(true);
    mocks.clearAdapter
      .mockRejectedValueOnce(new Error('adapter cleanup failed'))
      .mockResolvedValueOnce(undefined);
    const { channel, dispatch, task } = startSaga();
    await settle();

    channel.put(initializeLayout(WS_1, layout));
    await settle();
    channel.put(initializeLayout(WS_2, layout));
    await settle();
    channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
    await settle();
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    channel.put({ type: openTab.type, payload: { wsId: WS_2 } });
    await settle();
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
    channel.put(workspaceUnmounted(WS_1));
    await settle();
    channel.put(workspaceUnmounted(WS_2));
    await settle();

    expect(mocks.loadHistory.mock.calls).toEqual([
      [WS_1, LOCAL_CONNECTION_ID],
      [WS_2, LOCAL_CONNECTION_ID],
    ]);
    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      loadLayoutHistory(WS_2, historyData.history, historyData.historyIndex),
    ]);
    expect(mocks.saveHistory.mock.calls).toEqual([
      [
        WS_1,
        {
          version: 1,
          workspaceId: WS_1,
          history: [snapshot],
          historyIndex: 0,
          lastUpdated: new Date(NOW.getTime() + HISTORY_PERSIST_DEBOUNCE_MS).toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
      [
        WS_2,
        {
          version: 1,
          workspaceId: WS_2,
          history: historyData.history,
          historyIndex: 0,
          lastUpdated: new Date(NOW.getTime() + HISTORY_PERSIST_DEBOUNCE_MS * 2).toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
    ]);
    expect(mocks.clearAdapter.mock.calls).toEqual([[WS_1], [WS_2]]);
    expect(task.isRunning()).toBe(true);
    await cancelSaga(task);
  });

  it('clears persisted state and cancels only matching history on panel scope teardown', async () => {
    const { channel, task } = startSaga();
    await settle();
    channel.put(clearPanelLayout(WS_1));
    channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
    channel.put({ type: openTab.type, payload: { wsId: WS_2 } });
    channel.put(panelLayoutScopeUnmounted(WS_1));
    await settle();
    await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);

    expect(mocks.removeItem.mock.calls).toEqual([[STORAGE_KEY_1]]);
    expect(mocks.clearAdapter.mock.calls).toEqual([[WS_1]]);
    expect(mocks.saveHistory.mock.calls).toEqual([
      [
        WS_2,
        {
          version: 1,
          workspaceId: WS_2,
          history: [{ ...snapshot, timestamp: 20 }],
          historyIndex: 0,
          lastUpdated: new Date(NOW.getTime() + HISTORY_PERSIST_DEBOUNCE_MS).toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
    ]);
    await cancelSaga(task);
  });

  it('flushes every pending workspace history with its captured backend when cancelled', async () => {
    const { channel, task } = startSaga();
    await settle();
    channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
    channel.put({ type: openTab.type, payload: { wsId: WS_2 } });
    await settle();
    await cancelSaga(task);

    expect(task.isCancelled()).toBe(true);
    expect(mocks.saveHistory.mock.calls).toEqual([
      [
        WS_1,
        {
          version: 1,
          workspaceId: WS_1,
          history: [snapshot],
          historyIndex: 0,
          lastUpdated: NOW.toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
      [
        WS_2,
        {
          version: 1,
          workspaceId: WS_2,
          history: [{ ...snapshot, timestamp: 20 }],
          historyIndex: 0,
          lastUpdated: NOW.toISOString(),
        },
        LOCAL_CONNECTION_ID,
      ],
    ]);
  });

  describe('multi-backend namespacing', () => {
    it('heals and persists a backend-scoped restore without live column state', async () => {
      const mismatched: WorkspacePanelLayout = { ...layout, columnCount: 2 };
      const run = startRestoreSaga(layout, []);
      await settle();
      run.dispatch.mockClear();
      mocks.setJSON.mockClear();
      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 ? mismatched : layout,
      );
      run.setBackendId(REMOTE_ID);

      run.send(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      const children = workspace.root.type === 'split' ? workspace.root.children : [];
      expect(
        run.dispatch.mock.calls.find(([action]) => action.type === initializeLayout.type)?.[0]
          .payload.layout.columnCount,
      ).toBe(2);
      expect(
        run.dispatch.mock.calls.some(([action]) => action.type === reconcilePanelColumnCount.type),
      ).toBe(false);
      expect(children).toHaveLength(2);
      expect(children[0]).toEqual({ type: 'panel', panelId: 'panel-1' });
      const rightPanelId = children[1]?.type === 'panel' ? children[1].panelId : '';
      expect(workspace.panels[rightPanelId]).toEqual({
        id: rightPanelId,
        tabs: [],
        activeTabId: null,
        pristine: true,
      });
      expect(workspace.panels['panel-1']).toMatchObject({ activeTabId: tab.id, tabs: [tab] });
      expect(workspace.focusedPanelId).toBe('panel-1');
      expect(workspace.layoutHistory).toEqual([]);
      expect(mocks.saveHistory).not.toHaveBeenCalled();
      expect(mocks.setJSON.mock.calls).toEqual([
        [REMOTE_STORAGE_KEY_1, expect.objectContaining({ columnCount: 2, root: workspace.root })],
      ]);
      await cancelSaga(run.task);
    });

    it('restores independent counts when switching between backend namespaces', async () => {
      const localLayout: WorkspacePanelLayout = {
        version: PANEL_LAYOUT_PERSISTENCE_VERSION,
        root: {
          type: 'split',
          direction: 'horizontal',
          children: [
            { type: 'panel', panelId: 'local-left' },
            { type: 'panel', panelId: 'local-right' },
          ],
          sizes: [50, 50],
        },
        panels: {
          'local-left': { id: 'local-left', tabs: [], activeTabId: null },
          'local-right': { id: 'local-right', tabs: [], activeTabId: null },
        },
        focusedPanelId: 'local-left',
        canvasWidth: null,
        canvasWidthSource: null,
        columnCount: 2,
      };
      const initialLayout = panelLayoutReducer(undefined, setPanelColumnCount(WS_1, 2, 10))
        .byWorkspaceId[WS_1];
      const run = startRestoreSaga(localLayout, [], initialLayout);
      await settle();
      expect(run.getState().panelLayout.byWorkspaceId[WS_1].columnCount).toBe(2);

      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 ? layout : localLayout,
      );
      run.setBackendId(REMOTE_ID);
      run.send(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();
      expect(run.getState().panelLayout.byWorkspaceId[WS_1].columnCount).toBe(1);

      run.setBackendId(LOCAL_CONNECTION_ID);
      run.send(
        connectionsListReceived({
          connections: [],
          activeId: LOCAL_CONNECTION_ID,
          windowBackendId: LOCAL_CONNECTION_ID,
        }),
      );
      await settle();
      expect(run.getState().panelLayout.byWorkspaceId[WS_1].columnCount).toBe(2);
      await cancelSaga(run.task);
    });

    it('keeps the bare legacy key for the local backend', async () => {
      mocks.getJSON.mockReturnValue(undefined);
      const { channel, task } = startSaga(storeState(null, LOCAL_CONNECTION_ID));
      await settle();
      channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
      await settle();

      expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
      await cancelSaga(task);
    });

    it('namespaces layout reads, writes, clears, and history by remote backend id', async () => {
      mocks.getJSON.mockReturnValue(undefined);
      const { channel, task } = startSaga(storeState(null, REMOTE_ID));
      await settle();
      channel.put(workspaceMounted(WS_1));
      channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
      channel.put(clearPanelLayout(WS_1));
      await settle();
      await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);

      expect(mocks.getJSON.mock.calls).toEqual([[REMOTE_STORAGE_KEY_1]]);
      expect(mocks.setJSON.mock.calls).toEqual([[REMOTE_STORAGE_KEY_1, layout]]);
      expect(mocks.removeItem.mock.calls).toEqual([[REMOTE_STORAGE_KEY_1]]);
      expect(mocks.saveHistory.mock.calls.map(([wsId, , backendId]) => [wsId, backendId])).toEqual([
        [WS_1, REMOTE_ID],
      ]);
      await cancelSaga(task);
    });

    it('re-restores the active workspace from the incoming backend namespace on switch', async () => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 ? layout : undefined,
      );
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
        { activeWorkspaceId: WS_1 },
      );
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        resetEmptiedByUserClose(),
        preparePanelLayoutBackendRestore(WS_1),
        setRestoreStatus(WS_1, 'pending'),
        initializeLayout(WS_1, layout),
        setRestoreStatus(WS_1, 'restored'),
      ]);
      await cancelSaga(task);
    });

    it('re-restores every mounted workspace from the incoming backend namespace on switch', async () => {
      const remoteKey2 = `backend:${REMOTE_ID}:${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_2}`;
      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 || key === remoteKey2 ? layout : undefined,
      );
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
        { activeWorkspaceId: WS_1 },
      );
      await settle();
      channel.put(workspaceMounted(WS_2));
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      // WS_1-before-WS_2 relies on Set insertion order (retroactiveRestore
      // adds WS_1 at saga start, workspaceMounted adds WS_2 later), which is
      // guaranteed in JS — a reordering here means the switch loop changed.
      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        resetEmptiedByUserClose(),
        preparePanelLayoutBackendRestore(WS_1),
        setRestoreStatus(WS_1, 'pending'),
        initializeLayout(WS_1, layout),
        setRestoreStatus(WS_1, 'restored'),
        preparePanelLayoutBackendRestore(WS_2),
        setRestoreStatus(WS_2, 'pending'),
        initializeLayout(WS_2, layout),
        setRestoreStatus(WS_2, 'restored'),
      ]);
      await cancelSaga(task);
    });

    it('registers switch re-restores in flight so hydration waiters see post-switch state (monorepo#2789)', async () => {
      let resolveStored!: (value: unknown) => void;
      const storedPromise = new Promise((resolve) => {
        resolveStored = resolve;
      });
      mocks.getJSON.mockReturnValue(undefined);
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const getState = () => storeState(WS_1, backendId);
      const task = runSaga({ channel, dispatch, getState }, panelLayoutSaga, {
        activeWorkspaceId: WS_1,
      });
      await settle();
      dispatch.mockClear();

      // The incoming backend's storage read stays pending, holding the
      // switch re-restore in flight while the store still has the outgoing
      // backend's layout.
      mocks.getJSON.mockImplementation((key: string) =>
        key === REMOTE_STORAGE_KEY_1 ? storedPromise : undefined,
      );
      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      let waited = false;
      const waiter = runSaga({ channel, dispatch, getState }, function* () {
        yield* waitForWorkspaceLayoutRestore(WS_1);
        waited = true;
      });
      await settle();
      // The waiter must block on the in-flight switch re-restore — a no-op
      // wait here is the stale-tabs leak the registration exists to prevent.
      expect(waited).toBe(false);

      resolveStored(layout);
      await waiter.toPromise();
      expect(waited).toBe(true);
      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        resetEmptiedByUserClose(),
        preparePanelLayoutBackendRestore(WS_1),
        setRestoreStatus(WS_1, 'pending'),
        initializeLayout(WS_1, layout),
        setRestoreStatus(WS_1, 'restored'),
      ]);
      await cancelSaga(task);
    });

    it('skips unmounted workspaces when re-restoring on switch', async () => {
      mocks.getJSON.mockImplementation((key: string) =>
        key.startsWith(`backend:${REMOTE_ID}:`) ? layout : undefined,
      );
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
        { activeWorkspaceId: WS_1 },
      );
      await settle();
      channel.put(workspaceMounted(WS_2));
      channel.put(workspaceUnmounted(WS_2));
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        resetEmptiedByUserClose(),
        preparePanelLayoutBackendRestore(WS_1),
        setRestoreStatus(WS_1, 'pending'),
        initializeLayout(WS_1, layout),
        setRestoreStatus(WS_1, 'restored'),
      ]);
      await cancelSaga(task);
    });

    it('resets the layout on switch when the incoming backend has nothing saved', async () => {
      mocks.getJSON.mockReturnValue(undefined);
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
        { activeWorkspaceId: WS_1 },
      );
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      const dispatched = dispatch.mock.calls.map(([action]) => action);
      expect(dispatched.map((action) => action.type)).toEqual([
        resetEmptiedByUserClose.type,
        preparePanelLayoutBackendRestore.type,
        setRestoreStatus.type,
        resetLayout.type,
        loadLayoutHistory.type,
        setRestoreStatus.type,
      ]);
      expect(dispatched[1]).toEqual(preparePanelLayoutBackendRestore(WS_1));
      expect(dispatched[2]).toEqual(setRestoreStatus(WS_1, 'pending'));
      expect(dispatched[3].payload.wsId).toBe(WS_1);
      expect(dispatched[4]).toEqual(loadLayoutHistory(WS_1, [], 0));
      expect(dispatched[5]).toEqual(setRestoreStatus(WS_1, 'empty'));
      await cancelSaga(task);
    });

    it('restores the lifecycle-mounted workspace after an in-flight workspace switch', async () => {
      const remoteStorageKey2 = `backend:${REMOTE_ID}:${PANEL_LAYOUT_STORAGE_KEY_PREFIX}${WS_2}`;
      mocks.getJSON.mockImplementation((key: string) =>
        key === remoteStorageKey2 ? layout : undefined,
      );
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
        { activeWorkspaceId: WS_1 },
      );
      await settle();

      channel.put(workspaceUnmounted(WS_1));
      channel.put(workspaceMounted(WS_2));
      await settle();
      dispatch.mockClear();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        resetEmptiedByUserClose(),
        preparePanelLayoutBackendRestore(WS_2),
        setRestoreStatus(WS_2, 'pending'),
        initializeLayout(WS_2, layout),
        setRestoreStatus(WS_2, 'restored'),
      ]);
      await cancelSaga(task);
    });

    it('opens the same recent primary agent after an empty backend switch restore', async () => {
      const recent = agent('agent-recent', 'Recent', '2026-07-31T02:00:00.000Z');
      const run = startRestoreSaga(layout, [recent]);
      await settle();
      run.dispatch.mockClear();
      mocks.getJSON.mockReturnValue(undefined);
      run.setBackendId(REMOTE_ID);

      run.send(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      const workspace = run.getState().panelLayout.byWorkspaceId[WS_1];
      const tabs = Object.values(workspace.panels).flatMap((panel: any) => panel.tabs);
      expect(tabs).toEqual([expect.objectContaining({ agentId: 'agent-recent' })]);
      expect(workspace.pendingFocusTabId).toBe(tabs[0].id);
      await cancelSaga(run.task);
    });
  });

  describe('redesigned panel persistence', () => {
    it.each([movePanel, movePanelToRootEdge])(
      'persists whole-panel action $type',
      async (creator) => {
        mocks.getJSON.mockReturnValue(undefined);
        const { channel, task } = startSaga();
        await settle();
        channel.put({ type: creator.type, payload: { wsId: WS_1 } });
        await settle();

        expect(mocks.setJSON.mock.calls).toEqual([[STORAGE_KEY_1, layout]]);
        await cancelSaga(task);
      },
    );

    it('does not save debounced history into a newly selected backend', async () => {
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const task = runSaga(
        { channel, dispatch: vi.fn(), getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
      );
      await settle();
      mocks.saveHistory.mockClear();

      channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
      await settle();
      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();
      await vi.advanceTimersByTimeAsync(HISTORY_PERSIST_DEBOUNCE_MS);
      await settle();

      expect(mocks.saveHistory).not.toHaveBeenCalled();
      await cancelSaga(task);
    });

    it('does not flush stale pending history after a backend switch', async () => {
      let backendId = LOCAL_CONNECTION_ID;
      const channel = stdChannel();
      const task = runSaga(
        { channel, dispatch: vi.fn(), getState: () => storeState(WS_1, backendId) },
        panelLayoutSaga,
      );
      await settle();
      channel.put({ type: openTab.type, payload: { wsId: WS_1 } });
      await settle();

      backendId = REMOTE_ID;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();
      mocks.saveHistory.mockClear();
      await cancelSaga(task);

      expect(mocks.saveHistory).not.toHaveBeenCalled();
    });

    it('keeps restored multi-tab content in one fixed column history', async () => {
      const multiTabLayout = {
        root: { type: 'panel' as const, panelId: 'panel-1' },
        panels: {
          'panel-1': {
            id: 'panel-1',
            tabs: [
              {
                id: 'tab-1',
                type: 'note' as const,
                title: 'Note 1',
                closable: true,
                noteId: 'note-1',
              },
              {
                id: 'tab-2',
                type: 'note' as const,
                title: 'Note 2',
                closable: true,
                noteId: 'note-2',
              },
            ],
            activeTabId: 'tab-2',
          },
        },
        focusedPanelId: 'panel-1',
      };
      mocks.getJSON.mockReturnValue(multiTabLayout);
      const { channel, dispatch, task } = startSaga();
      await settle();
      channel.put(workspaceMounted(WS_1));
      await settle();

      const initializeCalls = dispatch.mock.calls.filter(
        ([action]) => action.type === initializeLayout.type,
      );
      expect(initializeCalls).toHaveLength(1);
      const normalized = initializeCalls[0][0].payload.layout;
      expect(normalized.root).toEqual({ type: 'panel', panelId: 'panel-1' });
      expect(normalized.panels['panel-1'].tabs.map(({ id }: { id: string }) => id)).toEqual([
        'tab-1',
        'tab-2',
      ]);
      expect(normalized.panels['panel-1'].activeTabId).toBe('tab-2');
      expect(normalized.focusedPanelId).toBe('panel-1');
      await cancelSaga(task);
    });
  });
});
