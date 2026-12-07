import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const storage = vi.hoisted(() => ({ getJSON: vi.fn(), setJSON: vi.fn() }));
vi.mock('../../../utils/safe-local-storage-saga', () => ({
  getLocalStorageJSON: function* (key: string) {
    return storage.getJSON(key);
  },
  setLocalStorageJSON: function* (key: string, value: unknown) {
    storage.setJSON(key, value);
  },
}));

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
  togglePinWorkspace,
  setMultiSelectSidebarSelectedTabs,
  setWorkspaceNoteOrder,
  toggleWorkspaceCollapsedNote,
  WORKSPACE_COLLAPSED_NOTES_PREFIX,
  WORKSPACE_EXPANDED_NOTES_PREFIX,
  WORKSPACE_NOTE_ORDER_PREFIX,
} from '../sidebar-nav-slice';
import { initialState } from '../sidebar-nav-slice';
import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
import { connectionsListReceived } from '../../connections/connections-slice';
import { workspaceMounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import { sidebarNavSaga } from './sidebar-nav-saga';

const current = {
  sidebarNav: {
    ...initialState,
    pinnedWorkspaceIds: ['ws-1'],
    chiefActiveAgentId: 'agent-1',
    multiSelectTabOrder: ['context', 'overview'],
  },
  connections: { activeId: LOCAL_CONNECTION_ID, windowBackendId: LOCAL_CONNECTION_ID },
};

const REMOTE_ID = 'remote-1';
const REMOTE_PINNED_KEY = `backend:${REMOTE_ID}:${PINNED_WORKSPACES_KEY}`;
const remoteCurrent = {
  ...current,
  connections: { activeId: REMOTE_ID, windowBackendId: REMOTE_ID },
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('sidebarNavSaga', () => {
  beforeEach(() => vi.clearAllMocks());

  it('hydrates saved pins, Chief thread and tab order while filtering ids', async () => {
    storage.getJSON.mockImplementation((key: string) => {
      if (key === PINNED_WORKSPACES_KEY) return ['ws-1', 2, 'ws-2'];
      if (key === CHIEF_ACTIVE_AGENT_ID_KEY) return 'agent-1';
      if (key === MULTISELECT_SIDEBAR_TAB_ORDER_KEY) return ['context', null, 'overview'];
      return undefined;
    });
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => current },
      sidebarNavSaga,
    );
    await settle();

    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      hydrateSidebarNav({
        pinnedWorkspaceIds: ['ws-1', 'ws-2'],
        chiefActiveAgentId: 'agent-1',
        multiSelectTabOrder: ['context', 'overview'],
      }),
    ]);
    task.cancel();
    await task.toPromise();
  });

  it("follows another host view's hidden-icon change", async () => {
    storage.getJSON.mockReturnValue(undefined);
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => current },
      sidebarNavSaga,
    );
    await settle();
    dispatch.mockClear();

    storage.getJSON.mockImplementation((key: string) =>
      key === HIDDEN_SIDEBAR_TABS_KEY ? ['files', 3, 'changes'] : undefined,
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    window.dispatchEvent(new StorageEvent('storage', { key: HIDDEN_SIDEBAR_TABS_KEY }));
    await settle();
    expect(dispatch.mock.calls).toEqual([
      [hydrateSidebarNav({ hiddenSidebarTabIds: ['files', 'changes'] })],
    ]);

    task.cancel();
    window.dispatchEvent(new StorageEvent('storage', { key: HIDDEN_SIDEBAR_TABS_KEY }));
    await settle();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('follows pins saved by another view of the same host only', async () => {
    storage.getJSON.mockReturnValue(undefined);
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => remoteCurrent },
      sidebarNavSaga,
    );
    await settle();
    dispatch.mockClear();
    storage.setJSON.mockClear();

    storage.getJSON.mockImplementation((key: string) => {
      if (key === REMOTE_PINNED_KEY) return ['ws-9'];
      if (key === PINNED_WORKSPACES_KEY) return ['ws-local'];
      return undefined;
    });
    window.dispatchEvent(new StorageEvent('storage', { key: PINNED_WORKSPACES_KEY }));
    window.dispatchEvent(new StorageEvent('storage', { key: REMOTE_PINNED_KEY }));
    await settle();

    expect(dispatch.mock.calls).toEqual([[hydrateSidebarNav({ pinnedWorkspaceIds: ['ws-9'] })]]);
    expect(storage.setJSON.mock.calls).toEqual([]);
    task.cancel();
    await task.toPromise();
  });

  it('ignores malformed storage', async () => {
    storage.getJSON.mockImplementation((key: string) => {
      if (key === PINNED_WORKSPACES_KEY) return 'bad';
      if (key === CHIEF_ACTIVE_AGENT_ID_KEY) return 4;
      if (key === MULTISELECT_SIDEBAR_TAB_ORDER_KEY) return 'bad';
      return undefined;
    });
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => current },
      sidebarNavSaga,
    );
    await settle();

    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.setJSON.mock.calls).toEqual([]);
    task.cancel();
    await task.toPromise();
  });

  it('survives a storage failure, ignores unrelated actions, and cancels cleanly', async () => {
    storage.getJSON.mockReturnValue(undefined);
    storage.setJSON.mockImplementationOnce(() => {
      throw new Error('quota');
    });
    const channel = stdChannel();
    const task = runSaga({ channel, dispatch: vi.fn(), getState: () => current }, sidebarNavSaga);
    await settle();
    channel.put(togglePinWorkspace('ws-1'));
    channel.put({ type: 'unrelated/action' });
    channel.put(setChiefActiveAgentId('agent-1'));
    await settle();

    expect(storage.setJSON.mock.calls).toEqual([
      [PINNED_WORKSPACES_KEY, ['ws-1']],
      [CHIEF_ACTIVE_AGENT_ID_KEY, 'agent-1'],
    ]);
    task.cancel();
    await task.toPromise();
    expect(task.isCancelled()).toBe(true);
  });

  describe('multi-backend namespacing', () => {
    it('re-hydrates per-backend keys on switch, resetting the ones the backend lacks', async () => {
      storage.getJSON.mockImplementation((key: string) =>
        key === REMOTE_PINNED_KEY ? ['ws-9'] : undefined,
      );
      let state = current;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => state }, sidebarNavSaga);
      await settle();
      dispatch.mockClear();

      state = remoteCurrent;
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: REMOTE_ID,
          windowBackendId: REMOTE_ID,
        }),
      );
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        hydrateSidebarNav({
          pinnedWorkspaceIds: ['ws-9'],
          chiefActiveAgentId: null,
          multiSelectTabOrder: [],
        }),
      ]);
      task.cancel();
      await task.toPromise();
    });
  });

  describe('per-workspace sidebar UI persistence', () => {
    const SELECTED_TABS_KEY = `${MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX}ws-1`;
    const NOTE_ORDER_KEY = `${WORKSPACE_NOTE_ORDER_PREFIX}ws-1`;
    const COLLAPSED_NOTES_KEY = `${WORKSPACE_COLLAPSED_NOTES_PREFIX}ws-1`;
    const EXPANDED_NOTES_KEY = `${WORKSPACE_EXPANDED_NOTES_PREFIX}ws-1`;

    it('hydrates stored selected tabs, note order, and collapsed notes on workspaceMounted', async () => {
      storage.getJSON.mockImplementation((key: string) => {
        if (key === SELECTED_TABS_KEY) return ['context', 7, 'overview'];
        if (key === NOTE_ORDER_KEY) return ['note-2', 'note-1'];
        if (key === COLLAPSED_NOTES_KEY) return ['note-1'];
        return undefined;
      });
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => current }, sidebarNavSaga);
      await settle();
      dispatch.mockClear();

      channel.put(workspaceMounted('ws-1'));
      await settle();

      expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
        hydrateWorkspaceSidebarUi('ws-1', {
          selectedTabIds: ['context', 'overview'],
          noteOrder: ['note-2', 'note-1'],
          collapsedNoteIds: ['note-1'],
        }),
      ]);
      task.cancel();
      await task.toPromise();
    });

    it('does not dispatch when the workspace has nothing stored', async () => {
      storage.getJSON.mockReturnValue(undefined);
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => current }, sidebarNavSaga);
      await settle();
      dispatch.mockClear();

      channel.put(workspaceMounted('ws-1'));
      await settle();

      expect(dispatch).not.toHaveBeenCalled();
      task.cancel();
      await task.toPromise();
    });

    it('cancels pending content navigation on selection and persists workspace-scoped preferences', async () => {
      storage.getJSON.mockReturnValue(undefined);
      const state = {
        ...current,
        sidebarNav: {
          ...current.sidebarNav,
          multiSelectSelectedTabIdsByWorkspaceId: { 'ws-1': ['context', 'overview'] },
          noteOrderByWorkspaceId: { 'ws-1': ['note-2', 'note-1'] },
          collapsedNoteIdsByWorkspaceId: { 'ws-1': ['note-1'] },
        },
      };
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => state }, sidebarNavSaga);
      await settle();

      channel.put(setMultiSelectSidebarSelectedTabs('ws-1', ['context', 'overview']));
      channel.put(setWorkspaceNoteOrder('ws-1', ['note-2', 'note-1']));
      channel.put(toggleWorkspaceCollapsedNote('ws-1', 'note-1'));
      await settle();

      expect(storage.setJSON.mock.calls).toEqual([
        [SELECTED_TABS_KEY, ['context', 'overview']],
        [NOTE_ORDER_KEY, ['note-2', 'note-1']],
        [COLLAPSED_NOTES_KEY, ['note-1']],
        [EXPANDED_NOTES_KEY, []],
      ]);
      expect(dispatch).toHaveBeenCalledWith(cancelSidebarSectionNavigation('ws-1'));
      task.cancel();
      await task.toPromise();
    });

    it('namespaces per-workspace keys for a remote backend', async () => {
      storage.getJSON.mockReturnValue(undefined);
      const state = {
        ...remoteCurrent,
        sidebarNav: {
          ...remoteCurrent.sidebarNav,
          multiSelectSelectedTabIdsByWorkspaceId: { 'ws-1': ['context'] },
        },
      };
      const channel = stdChannel();
      const task = runSaga({ channel, dispatch: vi.fn(), getState: () => state }, sidebarNavSaga);
      await settle();

      channel.put(setMultiSelectSidebarSelectedTabs('ws-1', ['context']));
      await settle();

      expect(storage.setJSON.mock.calls).toEqual([
        [`backend:${REMOTE_ID}:${SELECTED_TABS_KEY}`, ['context']],
      ]);
      task.cancel();
      await task.toPromise();
    });
  });

  describe('revealSidebarTabRequested', () => {
    const TARGET_TABS_KEY = `${MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX}ws-2`;

    async function reveal(
      stored: unknown,
      inState?: string[],
      getState: () => typeof current = () => current,
    ) {
      storage.getJSON.mockImplementation((key: string) =>
        key === TARGET_TABS_KEY ? stored : undefined,
      );
      const base = getState();
      const state = inState
        ? {
            ...base,
            sidebarNav: {
              ...base.sidebarNav,
              multiSelectSelectedTabIdsByWorkspaceId: { 'ws-2': inState },
            },
          }
        : base;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => state }, sidebarNavSaga);
      await settle();
      dispatch.mockClear();
      channel.put(revealSidebarTabRequested('ws-2', 'related'));
      await settle();
      task.cancel();
      await task.toPromise();
      return dispatch.mock.calls.map(([action]) => action);
    }

    it("adds the tab to the target's saved tabs, keeping the others", async () => {
      expect(await reveal(['context', 3, 'files'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['context', 'files', 'related']),
      ]);
    });

    it('prefers the saved choice over a stale in-memory one', async () => {
      expect(await reveal(['files'], ['agents'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['files', 'related']),
      ]);
    });

    it('falls back to the in-memory choice, then the default group', async () => {
      expect(await reveal(undefined, ['agents'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['agents', 'related']),
      ]);
      expect(await reveal(undefined)).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['people', 'agents', 'related']),
      ]);
    });

    it('keeps the default group when the saved list is empty or invalid', async () => {
      for (const saved of [[], ['bogus']]) {
        expect(await reveal(saved)).toEqual([
          setMultiSelectSidebarSelectedTabs('ws-2', ['people', 'agents', 'related']),
        ]);
      }
    });

    it('changes nothing when the tab is already selected', async () => {
      expect(await reveal(['related', 'agents'])).toEqual([]);
    });

    it("reads and writes the remote backend's namespaced key", async () => {
      storage.getJSON.mockClear();
      storage.setJSON.mockClear();
      const remoteState = () => ({
        ...remoteCurrent,
        sidebarNav: {
          ...remoteCurrent.sidebarNav,
          multiSelectSelectedTabIdsByWorkspaceId: { 'ws-2': ['files', 'related'] },
        },
      });
      const channel = stdChannel();
      const dispatch = vi.fn((action) => channel.put(action));
      storage.getJSON.mockImplementation((key: string) =>
        key === `backend:${REMOTE_ID}:${TARGET_TABS_KEY}` ? ['files'] : undefined,
      );
      const task = runSaga({ channel, dispatch, getState: remoteState }, sidebarNavSaga);
      await settle();
      channel.put(revealSidebarTabRequested('ws-2', 'related'));
      await settle();
      task.cancel();
      await task.toPromise();
      expect(dispatch).toHaveBeenCalledWith(
        setMultiSelectSidebarSelectedTabs('ws-2', ['files', 'related']),
      );
      expect(storage.setJSON.mock.calls).toEqual([
        [`backend:${REMOTE_ID}:${TARGET_TABS_KEY}`, ['files', 'related']],
      ]);
    });
  });

  describe('showSidebarTabRequested', () => {
    const TARGET_TABS_KEY = `${MULTISELECT_SIDEBAR_SELECTED_TABS_PREFIX}ws-2`;

    async function showTab(
      stored: unknown,
      inState?: string[],
      getState: () => typeof current = () => current,
    ) {
      storage.getJSON.mockImplementation((key: string) =>
        key === TARGET_TABS_KEY ? stored : undefined,
      );
      const base = getState();
      const state = inState
        ? {
            ...base,
            sidebarNav: {
              ...base.sidebarNav,
              multiSelectSelectedTabIdsByWorkspaceId: { 'ws-2': inState },
            },
          }
        : base;
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => state }, sidebarNavSaga);
      await settle();
      dispatch.mockClear();
      channel.put(showSidebarTabRequested('ws-2', 'changes'));
      await settle();
      task.cancel();
      await task.toPromise();
      return dispatch.mock.calls.map(([action]) => action);
    }

    it('switches to the requested tab when it is not currently selected', async () => {
      expect(await showTab(['agents'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['changes']),
      ]);
      expect(await showTab(['context', 'files'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['changes']),
      ]);
    });

    it('keeps an existing selection unchanged when the requested tab is already shown', async () => {
      expect(await showTab(['changes'])).toEqual([]);
      expect(await showTab(['agents', 'changes'])).toEqual([]);
    });

    it('prefers saved storage over stale in-memory tabs', async () => {
      expect(await showTab(['agents', 'changes'], ['agents'])).toEqual([]);
      expect(await showTab(['context'], ['changes'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['changes']),
      ]);
    });

    it('falls back to in-memory selection when storage has no entry', async () => {
      expect(await showTab(undefined, ['agents', 'changes'])).toEqual([]);
      expect(await showTab(undefined, ['agents'])).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['changes']),
      ]);
      expect(await showTab(undefined)).toEqual([
        setMultiSelectSidebarSelectedTabs('ws-2', ['changes']),
      ]);
    });

    it("reads and writes the remote backend's namespaced key", async () => {
      storage.getJSON.mockClear();
      storage.setJSON.mockClear();
      const remoteState = () => ({
        ...remoteCurrent,
        sidebarNav: {
          ...remoteCurrent.sidebarNav,
          multiSelectSelectedTabIdsByWorkspaceId: { 'ws-2': ['changes'] },
        },
      });
      const channel = stdChannel();
      const dispatch = vi.fn((action) => channel.put(action));
      storage.getJSON.mockImplementation((key: string) =>
        key === `backend:${REMOTE_ID}:${TARGET_TABS_KEY}` ? ['agents'] : undefined,
      );
      const task = runSaga({ channel, dispatch, getState: remoteState }, sidebarNavSaga);
      await settle();
      channel.put(showSidebarTabRequested('ws-2', 'changes'));
      await settle();
      task.cancel();
      await task.toPromise();
      expect(dispatch).toHaveBeenCalledWith(setMultiSelectSidebarSelectedTabs('ws-2', ['changes']));
      expect(storage.setJSON.mock.calls).toEqual([
        [`backend:${REMOTE_ID}:${TARGET_TABS_KEY}`, ['changes']],
      ]);
    });
  });
});
