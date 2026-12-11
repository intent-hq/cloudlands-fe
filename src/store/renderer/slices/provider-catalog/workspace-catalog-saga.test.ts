import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';
import type { StoreAction } from '@themislib/themis/types';
import type { StoreState } from '../../types';
import type { WorkspaceEvent } from '$features/events/types';

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  settings: vi.fn(),
  specialists: vi.fn(),
  request: vi.fn(),
  auth: vi.fn(),
  mcpServers: vi.fn(),
  mcpStatuses: vi.fn(),
  notification: undefined as undefined | ((n: { method: string; params?: unknown }) => void),
  reconnect: undefined as undefined | (() => void),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    providers: { catalog: mocks.catalog },
    settings: {
      list: mocks.settings,
      getMcpServers: mocks.mcpServers,
      getMcpServerStatuses: mocks.mcpStatuses,
    },
    specialists: { list: mocks.specialists },
  },
}));
vi.mock('$features/providers/provider-auth-status.client', () => ({
  getProviderAuthVerdicts: mocks.auth,
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.request,
    onBackendNotification: (fn: typeof mocks.notification) => {
      mocks.notification = fn;
      return () => {};
    },
    onBackendReconnected: (fn: typeof mocks.reconnect) => {
      mocks.reconnect = fn;
      return () => {};
    },
  }),
);
import {
  initialState,
  providerCatalogReducer,
  workspaceCatalogRequested,
  workspaceCatalogReadFailed,
  workspaceCatalogEventReceived,
} from './provider-catalog-slice';
import { workspaceCatalogSaga } from './workspace-catalog-saga';
import { selectProviderCatalogProfiles } from './provider-catalog-selectors';
import {
  selectContextDefaultProvider,
  selectContextSpecialists,
} from './workspace-catalog-selectors';
import {
  initialState as lifecycleInitial,
  workspaceLifecycleReducer,
  workspaceMounted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';

import { initialState as availabilityInitial } from '../agent-availability/agent-availability-slice';
import { invalidateProviderDiscovery } from '$features/providers/provider-discovery.client';

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
afterEach(() => {
  invalidateProviderDiscovery();
  vi.resetAllMocks();
});

describe('workspace catalog ownership', () => {
  it('sends origin IDs, isolates late responses, and recovers only settings on incomplete events and projects scoped toggles', async () => {
    let releaseA!: (value: { providers: [] }) => void;
    const a = new Promise<{ providers: [] }>((resolve) => {
      releaseA = resolve;
    });
    mocks.catalog.mockImplementation((id: string) =>
      id === 'A' ? a : Promise.resolve({ providers: [] }),
    );
    mocks.settings.mockImplementation(async (id: string) => [
      { path: 'model.defaultProvider', value: id },
    ]);
    mocks.specialists.mockImplementation(async (_provider: undefined, id: string) => [
      { id, name: id, description: '', source: 'bundled' },
    ]);
    mocks.request.mockImplementation(async (method: string) =>
      method === 'host.findBinary'
        ? { available: true }
        : { providers: [{ id: 'claude-code', installed: true }] },
    );
    mocks.auth.mockResolvedValue({});
    mocks.mcpServers.mockImplementation(async (id: string) => [
      {
        id: `server-${id}`,
        name: 'same-name',
        type: 'stdio',
        command: 'node',
        env: { SECRET: 'redacted' },
      },
    ]);
    mocks.mcpStatuses.mockResolvedValue([]);
    const channel = stdChannel();
    let state = {
      providerCatalog: initialState,
      workspaceLifecycle: lifecycleInitial,
      agentAvailability: availabilityInitial,
    };
    const listeners = new Set<() => void>();
    const actions: StoreAction<unknown>[] = [];
    const dispatch = (action: StoreAction<unknown>) => {
      actions.push(action);
      state = {
        ...state,
        providerCatalog: providerCatalogReducer(state.providerCatalog, action),
        workspaceLifecycle: workspaceLifecycleReducer(state.workspaceLifecycle, action),
      };
      channel.put(action);
      listeners.forEach((listener) => listener());
    };
    const reduxStore = {
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    mocks.notification = (notification) =>
      dispatch(
        workspaceCatalogEventReceived((notification.params as { event: WorkspaceEvent }).event),
      );
    const task = runSaga(
      { channel, dispatch, getState: reduxStore.getState, context: { reduxStore } },
      workspaceCatalogSaga,
    );
    try {
      dispatch(workspaceMounted('A'));
      dispatch(workspaceMounted('B'));
      await settle();
      expect(selectContextDefaultProvider.select(state as StoreState, 'B')).toBe('B');
      expect(mocks.catalog).toHaveBeenCalledWith('A');
      expect(mocks.settings).toHaveBeenCalledWith('B');
      expect(mocks.specialists).toHaveBeenCalledWith(undefined, 'A');
      expect(mocks.request).toHaveBeenCalledWith('host.providerDiscovery', { workspaceId: 'A' });
      expect(mocks.auth).toHaveBeenCalledWith({ workspaceId: 'B' });
      expect(mocks.request).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
      expect(state.providerCatalog.byWorkspaceId?.B.readiness['claude-code'].available).toBe(true);
      expect(mocks.mcpStatuses).toHaveBeenCalledWith(['server-B'], 'B');
      expect(state.providerCatalog.byWorkspaceId?.B.mcpServers?.[0]).toEqual({
        id: 'server-B',
        name: 'same-name',
        type: 'stdio',
        command: 'node',
      });
      releaseA({ providers: [] });
      await settle();
      expect(selectContextDefaultProvider.select(state as StoreState, 'A')).toBe('A');
      expect(selectContextDefaultProvider.select(state as StoreState, 'B')).toBe('B');
      expect(selectContextSpecialists.select(state as StoreState, 'B')[0].id).toBe('B');
      mocks.notification?.({
        method: 'events.event',
        params: { event: { type: 'settings:changed', data: { value: 'unqualified' } } },
      });
      await settle();
      expect(mocks.catalog.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
      expect(selectContextDefaultProvider.select(state as StoreState, 'B')).toBe('B');
      mocks.notification?.({
        method: 'events.event',
        params: {
          event: {
            type: 'workspace:updated',
            workspaceId: 'A',
            data: {
              workspaceId: 'A',
              changes: { mcpServerToggled: { serverId: 'server-A', workspaceDisabled: true } },
            },
          },
        },
      });
      await settle();
      expect(mocks.catalog.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
      dispatch(workspaceCatalogRequested('B'));
      mocks.reconnect?.();
      await settle();
      expect(state.providerCatalog.workspaceEpoch).toBe(1);
      await settle();
      mocks.catalog.mockRejectedValueOnce(new Error('Catalog unavailable'));
      dispatch(workspaceCatalogRequested('B'));
      await settle();
      expect(actions).toContainEqual(workspaceCatalogReadFailed('B'));
      expect(selectContextSpecialists.select(state as StoreState, 'B')[0].id).toBe('B');
    } finally {
      task.cancel();
      await task.toPromise();
    }
  });
});

describe('named profile changes (§5.54)', () => {
  it('re-reads only the catalog of each workspace on providers:profiles-changed', async () => {
    const work = {
      id: 'pwork00000001',
      providerRef: 'codex@pwork00000001',
      baseProviderId: 'codex',
      name: 'Work',
    };
    mocks.catalog.mockResolvedValue({ providers: [], profiles: [] });
    mocks.settings.mockResolvedValue([]);
    mocks.specialists.mockResolvedValue([]);
    mocks.request.mockResolvedValue({ providers: [] });
    mocks.auth.mockResolvedValue({});
    mocks.mcpServers.mockResolvedValue([]);
    mocks.mcpStatuses.mockResolvedValue([]);
    const channel = stdChannel();
    let state = {
      providerCatalog: initialState,
      workspaceLifecycle: lifecycleInitial,
      agentAvailability: availabilityInitial,
    };
    const dispatch = (action: StoreAction<unknown>) => {
      state = {
        ...state,
        providerCatalog: providerCatalogReducer(state.providerCatalog, action),
        workspaceLifecycle: workspaceLifecycleReducer(state.workspaceLifecycle, action),
      };
      channel.put(action);
    };
    const reduxStore = { getState: () => state, subscribe: () => () => {} };
    const task = runSaga(
      { channel, dispatch, getState: reduxStore.getState, context: { reduxStore } },
      workspaceCatalogSaga,
    );
    try {
      dispatch(workspaceMounted('A'));
      await settle();
      expect(selectProviderCatalogProfiles.select(state as StoreState, 'A')).toEqual([]);
      mocks.catalog.mockClear();
      mocks.settings.mockClear();
      mocks.catalog.mockResolvedValue({ providers: [], profiles: [work] });

      // The event is global: no workspaceId, never env keys or values.
      dispatch(
        workspaceCatalogEventReceived({
          type: 'providers:profiles-changed',
          data: { revision: 4, change: 'created', profileId: work.id, profile: work },
        } as unknown as WorkspaceEvent),
      );
      await settle();

      expect(mocks.catalog).toHaveBeenCalledExactlyOnceWith('A');
      expect(mocks.settings).not.toHaveBeenCalled();
      expect(selectProviderCatalogProfiles.select(state as StoreState, 'A')).toEqual([work]);
    } finally {
      task.cancel();
    }
  });
});
