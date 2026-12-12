import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  reconnect: undefined as undefined | (() => void),
  ownClientId: vi.fn(),
  getBrowserClient: vi.fn(),
  setBrowserClient: vi.fn(),
  navigateTab: vi.fn(),
  closeTab: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    onBackendReconnected: (fn: () => void) => {
      mocks.reconnect = fn;
      return () => {};
    },
  }),
);
vi.mock('$lib/client', () => ({
  appClient: {
    clients: { list: mocks.list, ownClientId: mocks.ownClientId },
    workspaces: {
      getBrowserClient: mocks.getBrowserClient,
      setBrowserClient: mocks.setBrowserClient,
    },
    browser: {
      navigateTab: mocks.navigateTab,
      closeTab: mocks.closeTab,
    },
  },
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: mocks.toastError } }));

import type { LiveClient } from '$shared/types/browser-clients';
import { resolveDrivingClientSwitch } from '$lib/components/workspace/driving-indicator';
import { GuestNavigationRefusedError } from '$lib/utils/browser-guest-navigation';
import type { StoreAction } from '@themislib/themis/types';
import type { StoreState } from '../../../types';
import { removeWorkspaceEntity } from '../../workspace/workspace-slice';
import { selectWorkspaceDrivingClient } from '../browser-clients-selectors';
import {
  initialState as lifecycleInitialState,
  workspaceDeleted,
  workspaceLifecycleReducer,
  workspaceUnmounted,
} from '../../workspace-lifecycle/workspace-lifecycle-slice';
import {
  browserClientsConsumerMounted,
  browserClientsReducer,
  browserRouteInputChanged,
  browserTabClosed,
  closeBrowserTabRequested,
  fetchWorkspaceBrowserClientRequested,
  hydrateBrowserClientsRequested,
  initialState,
  navigateBrowserTabRequested,
  refreshLiveClientsRequested,
  setWorkspaceBrowserClientRequested,
  workspaceBrowserClientReceived,
} from '../browser-clients-slice';
import { browserClientsSaga, PRESENCE_ROUTE_REREAD_MS } from './browser-clients-saga';

const mountBrowserConsumer = (id: string) => browserClientsConsumerMounted(id, 'test-browser');

const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const desk: LiveClient = {
  clientId: 'cli-desk',
  name: 'Intent Desktop',
  capabilities: { browserExec: true },
  connections: 1,
  transports: ['uds'],
  connectedAt: '2026-09-07T00:00:00.000Z',
};

function start() {
  const channel = stdChannel();
  const dispatch = vi.fn((action) => channel.put(action));
  const state = { browserClients: initialState, workspaceLifecycle: lifecycleInitialState };
  const task = runSaga({ channel, dispatch, getState: () => state }, browserClientsSaga);
  const dispatched = () => dispatch.mock.calls.map(([action]) => action);
  return { channel, task, dispatched };
}

/** Saga wired to the real reducers, so lifecycle races are observed on state. */
function startWithReducer() {
  const channel = stdChannel();
  let state = { browserClients: initialState, workspaceLifecycle: lifecycleInitialState };
  const dispatch = (action: StoreAction<unknown>) => {
    state = {
      browserClients: browserClientsReducer(state.browserClients, action),
      workspaceLifecycle: workspaceLifecycleReducer(state.workspaceLifecycle, action),
    };
    channel.put(action);
  };
  const task = runSaga({ channel, dispatch, getState: () => state }, browserClientsSaga);
  return {
    dispatch,
    task,
    entry: (wsId: string) => state.browserClients.byWorkspaceId[wsId],
    /** The workspace menu's primary client. */
    sidebar: (wsId: string) =>
      resolveDrivingClientSwitch(
        selectWorkspaceDrivingClient.select(state as unknown as StoreState, wsId),
      ),
  };
}

describe('browserClientsSaga', () => {
  it('keeps workspace client lists separate and discards replies from the old connection', async () => {
    const oldA = deferred<LiveClient[]>();
    mocks.list.mockImplementation((id: string) =>
      id === 'A' ? oldA.promise : Promise.resolve([{ ...desk, clientId: 'B-client' }]),
    );
    const run = startWithReducer();
    run.dispatch(refreshLiveClientsRequested('A'));
    run.dispatch(refreshLiveClientsRequested('B'));
    await settle();
    expect(run.entry('B').liveClients?.ids).toEqual(['B-client']);
    mocks.reconnect?.();
    oldA.resolve([{ ...desk, clientId: 'old-A' }]);
    await settle();
    expect(run.entry('A')?.liveClients?.ids ?? []).toEqual([]);
    expect(mocks.list).toHaveBeenCalledWith('A');
    expect(mocks.list).toHaveBeenCalledWith('B');
    run.task.cancel();
    await run.task.toPromise();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.list.mockResolvedValue([desk]);
    mocks.ownClientId.mockResolvedValue('cli-desk');
  });

  it('re-reads the primary client when tab changes can move an unpinned route', async () => {
    const staleRoute = {
      source: 'default',
      resolved: null,
      target: { clientId: 'legacy-host', via: 'tabs' },
    };
    mocks.getBrowserClient.mockResolvedValue(staleRoute);
    const run = startWithReducer();
    run.dispatch(mountBrowserConsumer('ws-1'));
    await settle();
    expect(run.sidebar('ws-1').mode).toBe('offline');
    const reads = mocks.getBrowserClient.mock.calls.length;

    const tab = {
      tabId: 'user-tab',
      workspaceId: 'ws-1',
      hostClientId: 'cli-desk',
      url: 'https://example.com/',
      visibility: 'visible' as const,
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
    };
    const claimed = { ...tab, ownerAgentId: 'a-1' };
    // A newer claimed tab, or a close on another host, never displaces the oldest host.
    run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab: claimed, change: 'opened' }));
    run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab: claimed, change: 'closed' }));
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads);

    // Closing a tab on the routed host can retire the claimed-tab route.
    mocks.getBrowserClient.mockResolvedValue({
      source: 'default',
      resolved: { clientId: 'cli-desk' },
    });
    run.dispatch(
      browserRouteInputChanged('ws-1', {
        kind: 'tab',
        tab: { ...claimed, tabId: 'stale-tab', hostClientId: 'legacy-host' },
        change: 'closed',
      }),
    );
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 1);
    expect(run.sidebar('ws-1').mode).toBe('here');

    // With no routed client, a newly claimed tab can create a route; a re-home always can.
    run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab: claimed, change: 'opened' }));
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 2);
    run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab, change: 'rehomed' }));
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 3);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('re-reads an unpinned route after presence focus changes, throttled, unless a pin or tab drives it', async () => {
    // intent-hq/intent#7855: the daemon routes an unpinned workspace with no
    // claimed tab to the client that last focused it, with no route event.
    vi.useFakeTimers();
    try {
      mocks.getBrowserClient.mockResolvedValue({
        source: 'default',
        resolved: { clientId: 'cli-laptop' },
      });
      const run = startWithReducer();
      run.dispatch(mountBrowserConsumer('ws-1'));
      await vi.advanceTimersByTimeAsync(0);
      expect(run.sidebar('ws-1').hostName).toBe('cli-laptop');
      const reads = mocks.getBrowserClient.mock.calls.length;

      mocks.getBrowserClient.mockResolvedValue({
        source: 'default',
        resolved: { clientId: 'cli-desk' },
        target: { clientId: 'cli-desk', via: 'focus' },
      });
      for (let i = 0; i < 5; i++) {
        run.dispatch(browserRouteInputChanged('ws-1', { kind: 'presence' }));
      }
      await vi.advanceTimersByTimeAsync(PRESENCE_ROUTE_REREAD_MS - 1);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads);
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 1);
      expect(run.sidebar('ws-1').hostName).toBe(desk.name);

      // Unmounted workspaces are never read.
      run.dispatch(browserRouteInputChanged('ws-other', { kind: 'presence' }));
      await vi.advanceTimersByTimeAsync(PRESENCE_ROUTE_REREAD_MS);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 1);

      // A claimed tab's host drives the route: focus cannot move it.
      mocks.getBrowserClient.mockResolvedValue({
        source: 'default',
        resolved: { clientId: 'cli-desk' },
        target: { clientId: 'cli-desk', via: 'tabs' },
      });
      const tab = {
        tabId: 't-1',
        workspaceId: 'ws-1',
        hostClientId: 'cli-desk',
        ownerAgentId: 'a-1',
        url: 'https://example.com/',
        visibility: 'visible' as const,
        createdAt: '2026-09-07T00:00:00.000Z',
        updatedAt: '2026-09-07T00:00:00.000Z',
      };
      run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab, change: 'rehomed' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 2);
      run.dispatch(browserRouteInputChanged('ws-1', { kind: 'presence' }));
      await vi.advanceTimersByTimeAsync(PRESENCE_ROUTE_REREAD_MS);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 2);

      // A pin drives the route: focus cannot move it either.
      mocks.getBrowserClient.mockResolvedValue({
        clientId: 'cli-desk',
        source: 'workspace',
        resolved: { clientId: 'cli-desk' },
      });
      run.dispatch(browserRouteInputChanged('ws-1', { kind: 'tab', tab, change: 'rehomed' }));
      await vi.advanceTimersByTimeAsync(0);
      run.dispatch(browserRouteInputChanged('ws-1', { kind: 'presence' }));
      await vi.advanceTimersByTimeAsync(PRESENCE_ROUTE_REREAD_MS);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 3);
      run.task.cancel();
      await run.task.toPromise();
    } finally {
      vi.useRealTimers();
    }
  });

  it('queues a re-read for a route input that arrives while a refresh is in flight', async () => {
    const claimedOn = (tabId: string, hostClientId: string) => ({
      tabId,
      workspaceId: 'ws-1',
      hostClientId,
      ownerAgentId: 'a-1',
      url: 'https://example.com/',
      visibility: 'visible' as const,
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
    });
    mocks.getBrowserClient.mockResolvedValueOnce({
      source: 'default',
      resolved: null,
      target: { clientId: 'host-a', via: 'tabs' },
    });
    const run = startWithReducer();
    run.dispatch(mountBrowserConsumer('ws-1'));
    await settle();
    const reads = mocks.getBrowserClient.mock.calls.length;

    // Closing A starts a read that will observe B as the oldest claimed host.
    const afterA = deferred<unknown>();
    mocks.getBrowserClient.mockReturnValueOnce(afterA.promise);
    mocks.getBrowserClient.mockResolvedValue({
      source: 'default',
      resolved: { clientId: 'cli-desk' },
    });
    run.dispatch(
      browserRouteInputChanged('ws-1', {
        kind: 'tab',
        tab: claimedOn('a', 'host-a'),
        change: 'closed',
      }),
    );
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 1);
    // B closes before that reply lands: the stored answer still says A.
    run.dispatch(
      browserRouteInputChanged('ws-1', {
        kind: 'tab',
        tab: claimedOn('b', 'host-b'),
        change: 'closed',
      }),
    );
    afterA.resolve({
      source: 'default',
      resolved: null,
      target: { clientId: 'host-b', via: 'tabs' },
    });
    await settle();
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 2);
    expect(run.sidebar('ws-1').mode).toBe('here');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('queues a re-read for a route input that arrives before the first answer', async () => {
    const first = deferred<unknown>();
    mocks.getBrowserClient.mockReturnValueOnce(first.promise);
    mocks.getBrowserClient.mockResolvedValue({
      source: 'default',
      resolved: { clientId: 'cli-desk' },
    });
    const run = startWithReducer();
    run.dispatch(mountBrowserConsumer('ws-1'));
    await settle();
    const reads = mocks.getBrowserClient.mock.calls.length;
    run.dispatch(
      browserRouteInputChanged('ws-1', {
        kind: 'tab',
        tab: {
          tabId: 'stale-tab',
          workspaceId: 'ws-1',
          hostClientId: 'legacy-host',
          ownerAgentId: 'a-0',
          url: 'https://example.com/',
          visibility: 'visible',
          createdAt: '2026-09-07T00:00:00.000Z',
          updatedAt: '2026-09-07T00:00:00.000Z',
        },
        change: 'closed',
      }),
    );
    first.resolve({
      source: 'default',
      resolved: null,
      target: { clientId: 'legacy-host', via: 'tabs' },
    });
    await settle();
    await settle();
    expect(mocks.getBrowserClient.mock.calls.length).toBeGreaterThan(reads);
    expect(run.sidebar('ws-1').mode).toBe('here');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('re-reads the primary client when a desktop session of a mounted workspace changes', async () => {
    mocks.getBrowserClient.mockResolvedValue({
      source: 'default',
      resolved: null,
      target: { clientId: 'gone-desk', via: 'desktop' },
    });
    const run = startWithReducer();
    run.dispatch(mountBrowserConsumer('ws-1'));
    await settle();
    const reads = mocks.getBrowserClient.mock.calls.length;
    const session = (workspaceId: string) =>
      browserRouteInputChanged(workspaceId, { kind: 'desktop-session' });
    run.dispatch(session('ws-other'));
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads);

    mocks.getBrowserClient.mockResolvedValue({
      source: 'default',
      resolved: { clientId: 'cli-desk' },
    });
    run.dispatch(session('ws-1'));
    await settle();
    expect(mocks.getBrowserClient).toHaveBeenCalledTimes(reads + 1);
    expect(run.sidebar('ws-1').mode).toBe('here');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('identity hydration does not read a roster without browser consumers', async () => {
    const { channel, task, dispatched } = start();
    channel.put(hydrateBrowserClientsRequested());
    await settle();
    task.cancel();

    expect(mocks.ownClientId).toHaveBeenCalledTimes(1);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(dispatched()).toEqual([
      { type: 'browserClients/ownClientIdReceived', payload: ['cli-desk'] },
      { type: 'browserClients/refreshLiveClientsRequested', payload: [] },
    ]);
  });

  it('coalesces a burst of refreshLiveClientsRequested into one in-flight read plus one trailing read', async () => {
    const first = deferred<LiveClient[]>();
    mocks.list.mockReturnValueOnce(first.promise);
    const { channel, task, dispatched } = start();

    channel.put(refreshLiveClientsRequested('ws-1'));
    channel.put(refreshLiveClientsRequested('ws-1'));
    channel.put(refreshLiveClientsRequested('ws-1'));
    channel.put(refreshLiveClientsRequested('ws-1'));
    await settle();
    expect(mocks.list).toHaveBeenCalledTimes(1);

    first.resolve([]);
    await settle();
    task.cancel();

    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(dispatched().filter((a) => a.type === 'browserClients/liveClientsReceived')).toEqual([
      { type: 'browserClients/liveClientsReceived', payload: [[], 'ws-1'] },
      { type: 'browserClients/liveClientsReceived', payload: [[desk], 'ws-1'] },
    ]);
  });

  it('swallows a failed client.list read without dispatching a snapshot', async () => {
    mocks.list.mockRejectedValueOnce(new Error('transport down'));
    const { channel, task, dispatched } = start();
    channel.put(refreshLiveClientsRequested('ws-1'));
    await settle();
    task.cancel();

    expect(dispatched().filter((a) => a.type === 'browserClients/liveClientsReceived')).toEqual([]);
  });

  it('hydrates identity once and reads a separate client list for each workspace', async () => {
    const browserClient = { source: 'default', resolved: { clientId: 'cli-desk' } };
    mocks.getBrowserClient.mockResolvedValue(browserClient);
    const { dispatch, task, entry } = startWithReducer();

    dispatch(mountBrowserConsumer('ws-1'));
    await settle();
    expect(mocks.ownClientId).toHaveBeenCalledTimes(1);
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1']]);
    expect(entry('ws-1').browserClient).toEqual(browserClient);

    dispatch(mountBrowserConsumer('ws-2'));
    await settle();
    task.cancel();

    expect(mocks.ownClientId).toHaveBeenCalledTimes(1);
    expect(mocks.list.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    expect(entry('ws-2').browserClient).toEqual(browserClient);
  });

  describe('presence changes (client:connected / client:disconnected → refreshLiveClientsRequested)', () => {
    const laptop: LiveClient = { ...desk, clientId: 'cli-laptop', name: 'laptop' };
    const pinnedLaptop = { source: 'workspace', clientId: 'cli-laptop', resolved: laptop };
    const pinnedLaptopOffline = { source: 'workspace', clientId: 'cli-laptop', resolved: null };

    it('re-reads the browser client of mounted workspaces only, not on the initial load', async () => {
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1']]);

      dispatch(mountBrowserConsumer('ws-2'));
      await settle();
      dispatch(workspaceUnmounted('ws-2'));
      await settle();
      mocks.getBrowserClient.mockClear();

      dispatch(refreshLiveClientsRequested());
      await settle();
      task.cancel();

      expect(mocks.list).toHaveBeenCalledTimes(3);
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1']]);
    });

    it('does not re-read a workspace that only a global browser:tab-* event touched', async () => {
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task, entry } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      dispatch(browserTabClosed('ws-9', 'tab-x'));
      expect(entry('ws-9')).toBeDefined();
      mocks.getBrowserClient.mockClear();

      dispatch(refreshLiveClientsRequested());
      await settle();
      task.cancel();

      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1']]);
    });

    it('a presence burst during an in-flight re-read coalesces into one trailing read, never overlapping reads', async () => {
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      const slow = deferred<typeof pinnedLaptop>();
      mocks.getBrowserClient.mockClear();
      mocks.getBrowserClient.mockReturnValueOnce(slow.promise).mockResolvedValue(pinnedLaptop);

      dispatch(refreshLiveClientsRequested());
      await settle();
      dispatch(refreshLiveClientsRequested());
      dispatch(refreshLiveClientsRequested());
      dispatch(refreshLiveClientsRequested());
      await settle();
      // The list reads coalesce on their own lane (one in flight + one
      // trailing); none of them starts a second resolution read.
      expect(mocks.list).toHaveBeenCalledTimes(4);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);

      slow.resolve(pinnedLaptop);
      await settle();
      task.cancel();

      expect(mocks.list).toHaveBeenCalledTimes(4);
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1'], ['ws-1']]);
    });

    it('a presence read that started before a confirmed switch cannot revert the new pin', async () => {
      const pinnedDesk = { source: 'workspace', clientId: 'cli-desk', resolved: desk };
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task, sidebar, entry } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'elsewhere' });

      // A presence change starts a resolution read that the daemon answers
      // slowly, with the pin as it was (laptop).
      const held = deferred<typeof pinnedLaptop>();
      const trailing = deferred<typeof pinnedDesk>();
      mocks.getBrowserClient.mockClear();
      mocks.getBrowserClient
        .mockReturnValueOnce(held.promise)
        .mockReturnValueOnce(trailing.promise);
      dispatch(refreshLiveClientsRequested());
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);

      // Meanwhile the user switches the driver here: the write echo lands,
      // then the daemon's `workspace:updated` requests a re-read.
      mocks.setBrowserClient.mockResolvedValue(pinnedDesk);
      dispatch(setWorkspaceBrowserClientRequested('ws-1', 'cli-desk'));
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });
      dispatch(fetchWorkspaceBrowserClientRequested('ws-1'));
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);

      // The older reply lands: it is dropped, not stored, and the lane's
      // trailing read (still in flight) is the only other resolution call.
      held.resolve(pinnedLaptop);
      await settle();
      expect(entry('ws-1').browserClient).toEqual(pinnedDesk);
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1'], ['ws-1']]);

      trailing.resolve(pinnedDesk);
      await settle();
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1'], ['ws-1']]);
      task.cancel();
      expect(entry('ws-1').browserClient).toEqual(pinnedDesk);
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });
    });

    it('a presence read that started during a pending switch cannot revert the confirmed pin', async () => {
      const pinnedDesk = { source: 'workspace', clientId: 'cli-desk', resolved: desk };
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task, sidebar, entry } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'elsewhere' });

      // The user switches the driver here; the daemon has not answered yet.
      const write = deferred<typeof pinnedDesk>();
      mocks.setBrowserClient.mockReturnValueOnce(write.promise);
      dispatch(setWorkspaceBrowserClientRequested('ws-1', 'cli-desk'));
      await settle();
      expect(mocks.setBrowserClient).toHaveBeenCalledTimes(1);

      // While the write is pending, a presence change starts a resolution
      // read that the daemon answers slowly — with the pre-commit pin.
      const held = deferred<typeof pinnedLaptop>();
      const trailing = deferred<typeof pinnedDesk>();
      mocks.getBrowserClient.mockClear();
      mocks.getBrowserClient
        .mockReturnValueOnce(held.promise)
        .mockReturnValueOnce(trailing.promise);
      dispatch(refreshLiveClientsRequested());
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);

      // The write commits and its echo lands first.
      write.resolve(pinnedDesk);
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });

      // The read that overlapped the write settles after it: dropped, and
      // re-read once as the lane's trailing run.
      held.resolve(pinnedLaptop);
      await settle();
      expect(entry('ws-1').browserClient).toEqual(pinnedDesk);
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });
      expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1'], ['ws-1']]);

      trailing.resolve(pinnedDesk);
      await settle();
      task.cancel();
      expect(entry('ws-1').browserClient).toEqual(pinnedDesk);
      expect(sidebar('ws-1')).toMatchObject({ mode: 'here' });
    });

    it('a pinned client disconnecting and reconnecting moves the sidebar offline and back without a remount', async () => {
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      const { dispatch, task, sidebar } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'elsewhere', canSwitchHere: true });

      mocks.list.mockResolvedValue([desk]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptopOffline);
      dispatch(refreshLiveClientsRequested());
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'offline', canSwitchHere: true });

      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue(pinnedLaptop);
      dispatch(refreshLiveClientsRequested());
      await settle();
      task.cancel();

      expect(sidebar('ws-1')).toMatchObject({ mode: 'elsewhere', canSwitchHere: true });
    });

    it('an unpinned default falling through to this client is reflected after the disconnect', async () => {
      mocks.list.mockResolvedValue([desk, laptop]);
      mocks.getBrowserClient.mockResolvedValue({ source: 'default', resolved: laptop });
      const { dispatch, task, sidebar, entry } = startWithReducer();

      dispatch(mountBrowserConsumer('ws-1'));
      await settle();
      expect(sidebar('ws-1')).toMatchObject({ mode: 'elsewhere' });

      mocks.list.mockResolvedValue([desk]);
      mocks.getBrowserClient.mockResolvedValue({ source: 'default', resolved: desk });
      dispatch(refreshLiveClientsRequested());
      await settle();
      task.cancel();

      expect(entry('ws-1').browserClient).toEqual({ source: 'default', resolved: desk });
      // One client still names its primary; fallback is still unpinned.
      expect(sidebar('ws-1')).toMatchObject({
        mode: 'here',
        hostName: 'Intent Desktop',
        canSwitchHere: true,
      });
    });
  });

  it('reads workspace.getBrowserClient per workspace and stores the result', async () => {
    const browserClient = {
      clientId: 'cli-desk',
      source: 'workspace',
      resolved: { clientId: 'cli-desk' },
    };
    mocks.getBrowserClient.mockResolvedValue(browserClient);
    const { channel, task, dispatched } = start();
    channel.put(fetchWorkspaceBrowserClientRequested('ws-1'));
    await settle();
    task.cancel();

    expect(mocks.getBrowserClient.mock.calls).toEqual([['ws-1']]);
    expect(dispatched()).toContainEqual({
      type: 'browserClients/workspaceBrowserClientReceived',
      payload: ['ws-1', browserClient],
    });
  });

  it('writes the pin through workspace.setBrowserClient and stores the daemon result', async () => {
    const cleared = { source: 'default', resolved: null };
    mocks.setBrowserClient.mockResolvedValue(cleared);
    const { channel, task, dispatched } = start();
    channel.put(setWorkspaceBrowserClientRequested('ws-1', null));
    await settle();
    task.cancel();

    expect(mocks.setBrowserClient.mock.calls).toEqual([['ws-1', null]]);
    expect(dispatched()).toContainEqual({
      type: 'browserClients/workspaceBrowserClientReceived',
      payload: ['ws-1', cleared],
    });
  });

  it('keeps only the latest pin write per workspace so a slow earlier echo cannot win', async () => {
    const slowPin = deferred<unknown>();
    const pinned = {
      clientId: 'cli-desk',
      source: 'workspace',
      resolved: { clientId: 'cli-desk' },
    };
    const cleared = { source: 'default', resolved: null };
    const otherPinned = {
      clientId: 'cli-laptop',
      source: 'workspace',
      resolved: { clientId: 'cli-laptop' },
    };
    mocks.setBrowserClient.mockImplementation((wsId: string, clientId: string | null) => {
      if (wsId === 'ws-2') return Promise.resolve(otherPinned);
      return clientId === null ? Promise.resolve(cleared) : slowPin.promise;
    });
    const { channel, task, dispatched } = start();

    channel.put(setWorkspaceBrowserClientRequested('ws-1', 'cli-desk'));
    channel.put(setWorkspaceBrowserClientRequested('ws-1', null));
    channel.put(setWorkspaceBrowserClientRequested('ws-2', 'cli-laptop'));
    await settle();
    slowPin.resolve(pinned);
    await settle();
    task.cancel();

    // Every write still reaches the daemon (it applies them in order) …
    expect(mocks.setBrowserClient.mock.calls).toEqual([
      ['ws-1', 'cli-desk'],
      ['ws-1', null],
      ['ws-2', 'cli-laptop'],
    ]);
    // … but only the latest write per workspace updates the mirror.
    expect(
      dispatched().filter((a) => a.type === 'browserClients/workspaceBrowserClientReceived'),
    ).toEqual([
      { type: 'browserClients/workspaceBrowserClientReceived', payload: ['ws-1', cleared] },
      { type: 'browserClients/workspaceBrowserClientReceived', payload: ['ws-2', otherPinned] },
    ]);
  });

  describe('viewer commands to a remote host (REV-2 Model 3)', () => {
    it('forwards a navigation as browser.navigateTab { tabId, url }, stores nothing from the envelope and resolves', async () => {
      mocks.navigateTab.mockResolvedValue({
        action: 'navigate',
        success: true,
        result: { url: 'https://b/' },
      });
      const { channel, task, dispatched } = start();
      const action = navigateBrowserTabRequested('tab-1', 'https://b/');
      channel.put(action);
      await expect(action.promise).resolves.toBeUndefined();
      task.cancel();

      expect(mocks.navigateTab.mock.calls).toEqual([['tab-1', 'https://b/']]);
      expect(dispatched().map((a) => a.type)).toEqual([navigateBrowserTabRequested.success.type]);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('surfaces a host-rejected navigation (success: false) as an error toast and rejects', async () => {
      mocks.navigateTab.mockResolvedValue({
        action: 'navigate',
        success: false,
        error: 'blocked url',
      });
      const { channel, task } = start();
      const action = navigateBrowserTabRequested('tab-1', 'javascript:x');
      channel.put(action);
      await expect(action.promise).rejects.toThrow('blocked url');
      task.cancel();

      expect(mocks.toastError).toHaveBeenCalledTimes(1);
      expect(mocks.toastError.mock.calls[0]?.[1]).toEqual({ description: 'blocked url' });
    });

    it('surfaces a transport failure (host offline) as an error toast and rejects', async () => {
      mocks.navigateTab.mockRejectedValue(new Error('host client is not connected'));
      const { channel, task } = start();
      const action = navigateBrowserTabRequested('tab-1', 'https://b/');
      channel.put(action);
      await expect(action.promise).rejects.toThrow('host client is not connected');
      task.cancel();

      expect(mocks.toastError).toHaveBeenCalledTimes(1);
      expect(mocks.toastError.mock.calls[0]?.[1]).toEqual({
        description: 'host client is not connected',
      });
    });

    it('rejects a guest navigation the daemon refused (-32003) with that error and no toast', async () => {
      const forbidden = Object.assign(new Error('Forbidden'), { rpcCode: -32003 });
      mocks.navigateTab.mockRejectedValue(forbidden);
      const { channel, task } = start();
      const action = navigateBrowserTabRequested('tab-1', 'http://10.0.0.5:8080/');
      channel.put(action);
      await expect(action.promise).rejects.toBeInstanceOf(GuestNavigationRefusedError);
      task.cancel();

      expect(mocks.navigateTab.mock.calls).toEqual([['tab-1', 'http://10.0.0.5:8080/']]);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('closes through browser.closeTab { tabId } and only sends force when asked', async () => {
      mocks.closeTab.mockResolvedValue({ ok: true });
      const { channel, task, dispatched } = start();
      channel.put(closeBrowserTabRequested('tab-1', false));
      channel.put(closeBrowserTabRequested('tab-2', true));
      await settle();
      task.cancel();

      expect(mocks.closeTab.mock.calls).toEqual([
        ['tab-1', undefined],
        ['tab-2', { force: true }],
      ]);
      expect(dispatched()).toEqual([]);
    });

    it('surfaces a failed close as an error toast', async () => {
      mocks.closeTab.mockRejectedValue(new Error('host client is not connected'));
      const { channel, task } = start();
      channel.put(closeBrowserTabRequested('tab-1', false));
      await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
      task.cancel();
    });
  });

  describe('workspace teardown while a per-workspace call is in flight', () => {
    const WS = 'ws-gone';
    const pinned = {
      source: 'workspace',
      clientId: 'cli-desk',
      resolved: { clientId: 'cli-desk' },
    };
    const unpinned = { source: 'default', resolved: null };

    const requests = {
      getBrowserClient: {
        mock: () => mocks.getBrowserClient,
        request: () => fetchWorkspaceBrowserClientRequested(WS),
        reply: pinned,
      },
      setBrowserClient: {
        mock: () => mocks.setBrowserClient,
        request: () => setWorkspaceBrowserClientRequested(WS, 'cli-desk'),
        reply: pinned,
      },
    } as const;
    const teardowns = {
      workspaceDeleted: () => workspaceDeleted(WS),
      workspaceUnmounted: () => workspaceUnmounted(WS),
      removeWorkspaceEntity: () => removeWorkspaceEntity(WS),
    } as const;
    const cells = Object.keys(requests).flatMap((call) =>
      Object.keys(teardowns).map((teardown) => [call, teardown] as const),
    ) as [keyof typeof requests, keyof typeof teardowns][];

    it.each(cells)('drops the %s reply that lands after %s', async (call, teardown) => {
      const slow = deferred<unknown>();
      requests[call].mock().mockReturnValue(slow.promise);
      const { dispatch, task, entry } = startWithReducer();
      dispatch(workspaceBrowserClientReceived(WS, unpinned));
      dispatch(requests[call].request());
      await settle();
      expect(requests[call].mock()).toHaveBeenCalledTimes(1);

      dispatch(teardowns[teardown]());
      expect(entry(WS)).toBeUndefined();
      slow.resolve(requests[call].reply);
      await settle();
      task.cancel();

      // The cleared entry is not recreated by the late reply.
      expect(entry(WS)).toBeUndefined();
    });

    it('a reply from before an unmount does not apply to the remounted workspace (getBrowserClient)', async () => {
      const first = deferred<unknown>();
      const second = deferred<unknown>();
      mocks.getBrowserClient.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const { dispatch, task, entry } = startWithReducer();

      dispatch(fetchWorkspaceBrowserClientRequested(WS));
      await settle();
      dispatch(workspaceUnmounted(WS));

      first.resolve(pinned);
      await settle();
      expect(entry(WS)).toBeUndefined();

      dispatch(fetchWorkspaceBrowserClientRequested(WS));
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(2);
      second.resolve(unpinned);
      await settle();
      task.cancel();
      expect(entry(WS)?.browserClient).toEqual(unpinned);
    });

    it.each(Object.keys(teardowns) as (keyof typeof teardowns)[])(
      'a trailing resolution read queued behind an in-flight one does not start after %s',
      async (teardown) => {
        const held = deferred<unknown>();
        mocks.getBrowserClient.mockReturnValueOnce(held.promise).mockResolvedValue(pinned);
        const { dispatch, task, entry } = startWithReducer();
        dispatch(workspaceBrowserClientReceived(WS, unpinned));

        dispatch(fetchWorkspaceBrowserClientRequested(WS));
        await settle();
        // A `workspace:updated` re-read arrives while the first is in flight
        // and is queued as the lane's trailing run.
        dispatch(fetchWorkspaceBrowserClientRequested(WS));
        await settle();
        expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);

        dispatch(teardowns[teardown]());
        expect(entry(WS)).toBeUndefined();
        held.resolve(pinned);
        await settle();
        task.cancel();

        // Neither the held reply nor the queued trailing read touches the
        // cleared entry, and the trailing read never reaches the daemon.
        expect(entry(WS)).toBeUndefined();
        expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);
      },
    );

    it('a remount after an unmount with a queued trailing read starts a fresh lane', async () => {
      const held = deferred<unknown>();
      const fresh = deferred<unknown>();
      mocks.getBrowserClient.mockReturnValueOnce(held.promise).mockReturnValueOnce(fresh.promise);
      const { dispatch, task, entry } = startWithReducer();

      dispatch(mountBrowserConsumer(WS));
      await settle();
      dispatch(fetchWorkspaceBrowserClientRequested(WS));
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(1);
      dispatch(workspaceUnmounted(WS));
      expect(entry(WS)).toBeUndefined();

      // The remount's own read is the lane's only call; the pre-unmount
      // trailing trigger was discarded with the lane rather than carried over.
      dispatch(mountBrowserConsumer(WS));
      await settle();
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(2);

      // The pre-unmount reply was abandoned with the old lane: it does not
      // land on the remounted workspace.
      held.resolve(pinned);
      await settle();
      expect(entry(WS)?.browserClient).not.toEqual(pinned);

      fresh.resolve(unpinned);
      await settle();
      task.cancel();
      expect(entry(WS)?.browserClient).toEqual(unpinned);
      expect(mocks.getBrowserClient).toHaveBeenCalledTimes(2);
    });
  });
});

it('workspace routing regression: global invalidation cannot race a workspace list', async () => {
  const old = deferred<LiveClient[]>();
  mocks.list
    .mockReset()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue([{ ...desk, clientId: 'current' }]);
  mocks.ownClientId.mockResolvedValue('cli-desk');
  mocks.getBrowserClient.mockResolvedValue({
    source: 'default',
    resolved: { clientId: 'cli-desk' },
  });
  const run = startWithReducer();
  try {
    run.dispatch(mountBrowserConsumer('A'));
    for (let i = 0; i < 20; i++) await settle();
    run.dispatch(refreshLiveClientsRequested());
    for (let i = 0; i < 20; i++) await settle();
    expect(mocks.list).toHaveBeenCalledTimes(1);
    old.resolve([{ ...desk, clientId: 'stale' }]);
    for (let i = 0; i < 20; i++) await settle();
    expect(run.entry('A').liveClients?.ids).toEqual(['current']);
  } finally {
    run.task.cancel();
    await run.task.toPromise();
  }
});

it.each([workspaceUnmounted, workspaceDeleted, removeWorkspaceEntity])(
  'parallel client refresh cannot resurrect a cleaned workspace (%s)',
  async (cleanupAction) => {
    mocks.list.mockReset().mockResolvedValue([desk]);
    mocks.ownClientId.mockResolvedValue('cli-desk');
    mocks.getBrowserClient.mockResolvedValue({ source: 'default', resolved: desk });
    const run = startWithReducer();
    try {
      run.dispatch(mountBrowserConsumer('A'));
      run.dispatch(mountBrowserConsumer('B'));
      for (let i = 0; i < 20; i++) await settle();
      const pending = deferred<LiveClient[]>();
      mocks.list.mockReset().mockReturnValue(pending.promise);
      run.dispatch(refreshLiveClientsRequested());
      await settle();
      expect(mocks.list.mock.calls).toEqual([['A'], ['B']]);
      run.dispatch(cleanupAction('B'));
      pending.resolve([{ ...desk, clientId: 'late' }]);
      for (let i = 0; i < 20; i++) await settle();
      expect(run.entry('B')).toBeUndefined();
      expect(run.entry('A').liveClients?.ids).toEqual(['late']);
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  },
);

it.each([workspaceUnmounted, workspaceDeleted, removeWorkspaceEntity])(
  'an old client refresh cannot overwrite a remounted consumer (%s)',
  async (cleanupAction) => {
    mocks.list.mockReset().mockResolvedValue([desk]);
    mocks.ownClientId.mockResolvedValue('cli-desk');
    mocks.getBrowserClient.mockResolvedValue({ source: 'default', resolved: desk });
    const run = startWithReducer();
    try {
      run.dispatch(mountBrowserConsumer('A'));
      run.dispatch(mountBrowserConsumer('B'));
      for (let i = 0; i < 20; i++) await settle();
      const pending = deferred<LiveClient[]>();
      mocks.list.mockReset().mockReturnValue(pending.promise);
      run.dispatch(refreshLiveClientsRequested());
      await settle();
      run.dispatch(cleanupAction('B'));
      mocks.list.mockResolvedValue([{ ...desk, clientId: 'remounted-B' }]);
      run.dispatch(mountBrowserConsumer('B'));
      for (let i = 0; i < 20; i++) await settle();
      pending.resolve([{ ...desk, clientId: 'obsolete-B' }]);
      for (let i = 0; i < 20; i++) await settle();
      expect(mocks.list.mock.calls).toEqual([['A'], ['B'], ['B']]);
      expect(run.entry('B').liveClients?.ids).toEqual(['remounted-B']);
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  },
);

it('reconnect abandons client refreshes from the old connection', async () => {
  mocks.list.mockReset().mockResolvedValue([desk]);
  mocks.ownClientId.mockResolvedValue('cli-desk');
  mocks.getBrowserClient.mockResolvedValue({ source: 'default', resolved: desk });
  const run = startWithReducer();
  try {
    run.dispatch(mountBrowserConsumer('A'));
    run.dispatch(mountBrowserConsumer('B'));
    for (let i = 0; i < 20; i++) await settle();
    const blocked = deferred<LiveClient[]>();
    mocks.list.mockReset().mockReturnValue(blocked.promise);
    run.dispatch(refreshLiveClientsRequested());
    await settle();
    mocks.list.mockResolvedValue([{ ...desk, clientId: 'new-connection' }]);
    mocks.reconnect?.();
    blocked.resolve([{ ...desk, clientId: 'old-connection' }]);
    for (let i = 0; i < 30; i++) await settle();
    expect(mocks.list.mock.calls).toEqual([['A'], ['B'], ['A'], ['B']]);
    expect(run.entry('A').liveClients?.ids).toEqual(['new-connection']);
    expect(run.entry('B').liveClients?.ids).toEqual(['new-connection']);
  } finally {
    run.task.cancel();
    await run.task.toPromise();
  }
});
