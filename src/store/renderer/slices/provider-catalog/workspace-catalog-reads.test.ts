import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import McpServersSection from '$lib/components/workspace/sidebar/McpServersSection.svelte';
import { __resetProviderAuthStatusForTests } from '$features/providers/provider-auth-status.client';
import { invalidateProviderDiscovery } from '$features/providers/provider-discovery.client';
vi.mock(
  '$lib/client/live/backend-transport',
  async () =>
    (await import('../../../../test/mocks/backend-transport.mock')).mockBackendTransportModule,
);
const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('$lib/electron-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/electron-bridge')>()),
  invoke: ipc.invoke,
}));
import { providerAvailabilitySaga } from '../agent-availability/sagas/provider-availability-saga';
import {
  checkSingleProviderRequested,
  checkAllProvidersRequested,
} from '../agent-availability/agent-availability-slice';
import {
  selectContextModelProviderIds,
  selectContextQuotaRetryProviderIds,
} from './workspace-catalog-selectors';
import {
  BackendError,
  installMockBackend,
  resetMockBackend,
  type MockBackendHandle,
} from '../../../../test/mocks/backend-transport.mock';
import { store } from '../../store';
import { HOST_EXECUTION_FIXTURE } from '../../../../test/fixtures/host-execution-state';
import { onBackendNotification } from '$lib/client/live/backend-transport';
import { workspaceCatalogEventReceived } from './provider-catalog-slice';
import type { WorkspaceEvent } from '$features/events/types';
import { hostExecutionConnectionChanged } from '../host-execution/host-execution-slice';
import { workspaceCatalogSaga } from './workspace-catalog-saga';
import { settingsHydrationSaga } from '../settings-events/sagas/settings-hydration-saga';
import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
import {
  workspaceMounted,
  workspaceUnmounted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  workspaceCatalogRequested,
  ensureWorkspaceCatalogRequested,
  workspaceCatalogSettingsHydrated,
  workspaceCatalogSpecialistsInvalidated,
} from './provider-catalog-slice';

const WS = 'catalog-probes';
const settle = () => vi.advanceTimersByTimeAsync(0);
describe('workspace catalog host probes through live clients', () => {
  let backend: MockBackendHandle;
  let dispose: () => void;
  let cancel: () => void;
  let cancelAvailability: () => void;
  let offEvents: () => void;
  const probes = () => backend.requests.filter((r) => r.method === 'host.providerDiscovery');
  beforeEach(() => {
    vi.useFakeTimers();
    ipc.invoke.mockReset();
    resetMockBackend();
    __resetProviderAuthStatusForTests();
    invalidateProviderDiscovery();
    backend = installMockBackend();
    backend.onRequest('providers.catalog', () => ({ providers: [] }));
    backend.onRequest('settings.list', () => ({ settings: [] }));
    // The workspace host's effective enabled providers (PROTOCOL §5.12).
    backend.onRequest('host.executionContext', () => ({
      ...HOST_EXECUTION_FIXTURE,
      enabledProviderIds: ['claude-code'],
    }));
    backend.onRequest('specialist.list', () => ({ specialists: [] }));
    backend.onRequest('host.providerDiscovery', () => ({
      providers: [{ id: 'claude-code', installed: true }],
    }));
    backend.onRequest('host.providerAuthStatus', () => ({ providers: [] }));
    backend.onRequest('mcp.servers.list', () => ({ servers: [] }));
    backend.onRequest('host.findBinary', () => {
      throw new Error('Workspace catalogs must not probe binaries');
    });
    dispose = store.init();
    cancel = store.runSaga(workspaceCatalogSaga);
    offEvents = onBackendNotification(({ method, params }) => {
      if (method === 'events.event')
        store.dispatch(workspaceCatalogEventReceived((params as { event: WorkspaceEvent }).event));
    });
    cancelAvailability = store.runSaga(providerAvailabilitySaga);
  });
  afterEach(() => {
    const binaryRequests = backend.requests.filter((r) => r.method === 'host.findBinary');
    cleanup();
    offEvents();
    cancelAvailability();
    cancel();
    dispose();
    resetMockBackend();
    vi.useRealTimers();
    expect(binaryRequests).toEqual([]);
  });
  it('shares lifecycle and sidebar mount demand without a second MCP list', async () => {
    let release!: (value: { providers: [] }) => void;
    backend.onRequest(
      'providers.catalog',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    backend.onRequest('mcp.servers.list', () => ({
      servers: [
        { id: 'server', name: 'tools', transport: 'stdio', enabled: true, workspaceDisabled: true },
      ],
    }));
    backend.onRequest('mcp.servers.getStatus', () => ({
      status: { serverId: 'server', state: 'stopped' },
    }));
    store.dispatch(workspaceMounted(WS));
    const options = {
      props: { workspaceId: WS },
      context: new Map([['redux-store-context', { store, dispose }]]),
    };
    render(McpServersSection, options);
    render(McpServersSection, options);
    await settle();
    release({ providers: [] });
    await settle();
    expect(backend.requests.filter((request) => request.method === 'mcp.servers.list')).toEqual([
      { method: 'mcp.servers.list', params: { workspaceId: WS } },
    ]);
    expect(probes()).toHaveLength(1);
    expect(store.state.mcpSettings.byWorkspaceId[WS].disabledServers).toEqual({ server: true });
    cleanup();
    render(McpServersSection, options);
    await settle();
    expect(probes()).toHaveLength(1);
  });

  it('applies settings and MCP status pushes during slow hydration without re-reading catalogs', async () => {
    let release!: (value: { providers: [] }) => void;
    backend.onRequest(
      'providers.catalog',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'model.defaultProvider', value: 'old', origin: 'default' }],
    }));
    backend.onRequest('mcp.servers.list', () => ({
      servers: [
        {
          id: 'server',
          name: 'tools',
          transport: 'stdio',
          enabled: true,
          workspaceDisabled: false,
        },
      ],
    }));
    backend.onRequest('mcp.servers.getStatus', () => ({
      status: { serverId: 'server', state: 'starting' },
    }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: {
        changes: [{ path: 'model.defaultProvider', value: 'codex', origin: 'file' }],
        revision: 1,
      },
    });
    backend.pushEvent({
      type: 'mcp.servers:status-changed',
      workspaceId: '',
      data: { serverId: 'server', status: { serverId: 'server', state: 'running' } },
    });
    backend.pushEvent({
      type: 'workspace:updated',
      workspaceId: WS,
      data: {
        workspaceId: WS,
        changes: { mcpServerToggled: { serverId: 'server', workspaceDisabled: true } },
      },
    });
    release({ providers: [] });
    await settle();
    expect(probes()).toHaveLength(1);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].settings[0]).toMatchObject({
      value: 'codex',
      origin: 'file',
    });
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].mcpStatuses).toEqual([
      { serverId: 'server', state: 'running' },
    ]);
    expect(store.state.mcpSettings.byWorkspaceId[WS].disabledServers).toEqual({ server: true });
  });

  it('refreshes only scoped specialist definitions and ignores duplicate deliveries', async () => {
    store.dispatch(workspaceMounted(WS));
    store.dispatch(workspaceMounted('other'));
    await settle();
    backend.requests.length = 0;
    backend.onRequest('specialist.list', () => ({
      specialists: [{ id: 'new-role', name: 'New role', description: '', source: 'project' }],
    }));
    const event = {
      type: 'specialists:changed',
      workspaceId: WS,
      data: { workspaceId: WS },
      id: 'same-change',
    };
    backend.pushEvent(event);
    backend.pushEvent(event);
    await settle();
    expect(backend.requests).toEqual([
      { method: 'specialist.list', params: { workspaceId: WS, includeProject: true, limit: 500 } },
    ]);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].specialists[0].id).toBe('new-role');
    expect(store.state.providerCatalog.byWorkspaceId?.other.specialists).toEqual([]);
  });

  it('updates complete global settings and scoped toggles without any reads after hydration', async () => {
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'model.defaultProvider', value: 'codex', origin: 'default' }],
    }));
    backend.onRequest('mcp.servers.list', ({ workspaceId }: { workspaceId: string }) => ({
      servers: [
        {
          id: 'server',
          name: 'tools',
          transport: 'stdio',
          enabled: true,
          workspaceDisabled: workspaceId === 'other',
        },
      ],
    }));
    backend.onRequest('mcp.servers.getStatus', () => ({
      status: { serverId: 'server', state: 'running' },
    }));
    store.dispatch(workspaceMounted(WS));
    store.dispatch(workspaceMounted('other'));
    await settle();
    backend.requests.length = 0;
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: {
        changes: [{ path: 'model.defaultProvider', value: 'claude-code', origin: 'file' }],
        revision: 3,
      },
    });
    backend.pushEvent({
      type: 'workspace:updated',
      workspaceId: WS,
      data: { changes: { mcpServerToggled: { serverId: 'server', workspaceDisabled: true } } },
    });
    backend.pushEvent({
      type: 'mcp.servers:status-changed',
      workspaceId: WS,
      data: {
        serverId: 'server',
        status: { serverId: 'server', state: 'error', lastError: 'offline' },
      },
    });
    await settle();
    expect(backend.requests).toEqual([]);
    expect(store.state.providerCatalog.workspaceEpoch ?? 0).toBe(0);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].settings[0]).toMatchObject({
      value: 'claude-code',
      origin: 'file',
    });
    expect(store.state.providerCatalog.byWorkspaceId?.other.settings[0].value).toBe('claude-code');
    expect(store.state.mcpSettings.byWorkspaceId[WS].disabledServers).toEqual({ server: true });
    expect(store.state.mcpSettings.byWorkspaceId.other.disabledServers).toEqual({ server: true });
    expect(store.state.providerCatalog.byWorkspaceId?.other.mcpStatuses).toEqual([
      { serverId: 'server', state: 'running' },
    ]);
    backend.pushEvent({
      type: 'mcp.servers:status-changed',
      workspaceId: WS,
      data: { serverId: 'server', status: { serverId: 'server', state: 'running' } },
    });
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].mcpStatuses).toEqual([
      { serverId: 'server', state: 'running' },
    ]);
    expect(backend.requests).toEqual([]);
  });

  it('reads only redacted MCP configuration and new statuses while retaining other catalogs', async () => {
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'mcp.servers', value: '********' }],
    }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    backend.requests.length = 0;
    backend.onRequest('mcp.servers.list', () => ({
      servers: [
        {
          id: 'new-server',
          name: 'new',
          transport: 'http',
          url: 'https://example.test/mcp',
          enabled: true,
          workspaceDisabled: true,
        },
      ],
    }));
    backend.onRequest('mcp.servers.getStatus', () => ({
      status: { serverId: 'new-server', state: 'running' },
    }));
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: { changes: [{ path: 'mcp.servers', value: '********' }], revision: 3 },
    });
    await settle();
    expect(backend.requests).toEqual([
      { method: 'mcp.servers.list', params: { workspaceId: WS } },
      { method: 'mcp.servers.getStatus', params: { workspaceId: WS, serverId: 'new-server' } },
    ]);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].mcpServers?.[0]).toMatchObject({
      id: 'new-server',
      workspaceDisabled: true,
    });
    expect(store.state.mcpSettings.byWorkspaceId[WS].disabledServers).toEqual({
      'new-server': true,
    });
  });

  it.each([
    {
      name: 'full-map providers.paths',
      path: 'providers.paths',
      initialValue: {},
      nextValue: { codex: '/opt/codex' },
    },
    {
      name: 'nested providers.paths.*',
      path: 'providers.paths.codex',
      initialValue: '',
      nextValue: '/opt/codex',
    },
  ])(
    'refreshes only readiness when settings:changed emits $name',
    async ({ path, initialValue, nextValue }) => {
      backend.onRequest('settings.list', () => ({
        settings: [{ path, value: initialValue }],
      }));
      backend.onRequest('host.providerDiscovery', () => ({
        providers: [{ id: 'codex', installed: false }],
      }));
      store.dispatch(workspaceMounted(WS));
      await settle();
      expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness.codex.available).toBe(false);

      const requestOffset = backend.requests.length;
      backend.onRequest('host.providerDiscovery', () => ({
        providers: [{ id: 'codex', installed: true }],
      }));
      backend.pushEvent({
        type: 'settings:changed',
        workspaceId: '',
        data: { changes: [{ path, value: nextValue, origin: 'file' }], revision: 4 },
      });
      await settle();

      expect(backend.requests.slice(requestOffset)).toEqual([
        { method: 'host.providerDiscovery', params: { workspaceId: WS } },
      ]);
      expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness.codex.available).toBe(true);
    },
  );

  it('does not refresh readiness for unrelated settings sharing the providers.paths prefix', async () => {
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'providers.pathsExtra', value: 'old' }],
    }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    const requestOffset = backend.requests.length;

    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: {
        changes: [{ path: 'providers.pathsExtra', value: 'new', origin: 'file' }],
        revision: 4,
      },
    });
    await settle();

    expect(backend.requests.slice(requestOffset)).toEqual([]);
  });

  it.each(['reconnect', 'identity'] as const)(
    'abandons old reads on %s and preserves pushes on the replacement read',
    async (kind) => {
      let releaseOld!: (value: { providers: [] }) => void;
      backend.onRequest(
        'providers.catalog',
        () =>
          new Promise((resolve) => {
            releaseOld = resolve;
          }),
      );
      store.dispatch(workspaceMounted(WS));
      await settle();
      backend.onRequest('providers.catalog', () => ({ providers: [] }));
      backend.onRequest('settings.list', () => ({
        settings: [{ path: 'model.defaultProvider', value: 'new-daemon' }],
      }));
      if (kind === 'reconnect') backend.triggerReconnect();
      else store.dispatch(hostExecutionConnectionChanged('new-principal'));
      await settle();
      expect(probes()).toHaveLength(2);
      expect(store.state.providerCatalog.byWorkspaceId?.[WS].settings[0].value).toBe('new-daemon');
      backend.pushEvent({
        type: 'settings:changed',
        workspaceId: '',
        data: { changes: [{ path: 'model.defaultProvider', value: 'pushed' }], revision: 1 },
      });
      releaseOld({ providers: [] });
      await settle();
      expect(store.state.providerCatalog.byWorkspaceId?.[WS].settings[0].value).toBe('pushed');
      expect(probes()).toHaveLength(2);
    },
  );

  it('retains every resource invalidation queued behind a slow specialist read', async () => {
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'mcp.servers', value: '********' }],
    }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    backend.requests.length = 0;
    let release!: (value: { specialists: [] }) => void;
    backend.onRequest(
      'specialist.list',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    backend.pushEvent({ type: 'specialists:changed', workspaceId: WS, data: { workspaceId: WS } });
    await settle();
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: { changes: [{ path: 'mcp.servers', value: '********' }], revision: 4 },
    });
    backend.pushEvent({ type: 'skills:changed', workspaceId: WS, data: { workspaceId: WS } });
    backend.onRequest('specialist.list', () => ({
      specialists: [{ id: 'new-role', name: 'New role', source: 'project', description: '' }],
      importDiagnostics: [],
    }));
    release({ specialists: [] });
    await settle();
    expect(backend.requests.map((request) => request.method).sort()).toEqual([
      'mcp.servers.list',
      'specialist.list',
      'specialist.list',
    ]);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].specialists[0].id).toBe('new-role');
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].importDiagnostics).toEqual([]);
  });

  it('does not resurrect an unmounted workspace from a slow read or a scoped event', async () => {
    let release!: (value: { providers: [] }) => void;
    backend.onRequest(
      'providers.catalog',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    store.dispatch(workspaceMounted(WS));
    await settle();
    store.dispatch(workspaceUnmounted(WS));
    backend.pushEvent({ type: 'specialists:changed', workspaceId: WS, data: { workspaceId: WS } });
    release({ providers: [] });
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.[WS]).toBeUndefined();
    expect(probes()).toHaveLength(1);
  });

  it.each([
    {
      name: 'npx launch',
      row: { id: 'claude-code', installed: true, resolvedPath: '/bin/npx' },
      available: true,
    },
    {
      name: 'adapter override without npx',
      row: { id: 'claude-code', installed: true, resolvedPath: null },
      available: true,
    },
    { name: 'absent', row: { id: 'claude-code', installed: false }, available: false },
    {
      name: 'gated',
      row: { id: 'claude-code', installed: true, gatedOff: 'disabled' },
      available: false,
    },
    { name: 'missing row', row: undefined, available: false },
  ])('uses discovery for $name', async ({ row, available }) => {
    backend.onRequest('host.providerDiscovery', () => ({ providers: row ? [row] : [] }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    expect(
      store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code']?.available ?? false,
    ).toBe(available);
    expect(probes()).toEqual([{ method: 'host.providerDiscovery', params: { workspaceId: WS } }]);
  });

  it('retains accepted readiness after discovery fails and retries on demand', async () => {
    store.dispatch(workspaceMounted(WS));
    await settle();
    backend.onRequest('host.providerDiscovery', () => {
      throw new Error('discovery down');
    });
    store.dispatch(workspaceCatalogRequested(WS));
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available).toBe(
      true,
    );
    backend.onRequest('host.providerDiscovery', () => ({ providers: [] }));
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    await settle();
    expect(
      store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'],
    ).toBeUndefined();
  });

  it.each([true, false, null])(
    'keeps Claude auth %s separate from discovery readiness',
    async (authenticated) => {
      backend.onRequest('providers.catalog', () => ({
        providers: [
          {
            id: 'claude-code',
            displayName: 'Claude',
            shortName: 'Claude',
            command: 'npx',
            canBeDisabled: false,
            visible: true,
          },
        ],
      }));
      backend.onRequest('host.providerAuthStatus', () => ({
        providers: [{ id: 'claude-code', authenticated }],
      }));
      store.dispatch(workspaceMounted(WS));
      await settle();
      expect(
        store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'],
      ).toMatchObject({ available: true });
      expect(
        store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].authenticated,
      ).toBe(authenticated ?? undefined);
      expect(selectContextQuotaRetryProviderIds.select(store.state, 'codex', WS)).toEqual(
        authenticated === false ? [] : ['claude-code'],
      );
      // A named profile ran out: its Default is a separate account, still offered.
      expect(
        selectContextQuotaRetryProviderIds.select(store.state, 'claude-code@work', WS),
      ).toEqual(authenticated === false ? [] : ['claude-code']);
    },
  );

  it("reads the workspace host's enabled providers and applies its pushed changes", async () => {
    backend.onRequest('providers.catalog', () => ({
      providers: [
        {
          id: 'claude-code',
          displayName: 'Claude',
          shortName: 'Claude',
          command: 'claude',
          canBeDisabled: true,
          visible: true,
        },
      ],
    }));
    // A saved providers.enabled entry is not read: only the host's list counts.
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'providers.enabled', value: { 'claude-code': false } }],
    }));
    store.dispatch(workspaceMounted(WS));
    await settle();
    expect(backend.requests).toContainEqual({
      method: 'host.executionContext',
      params: { workspaceId: WS },
    });
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].enabledProviderIds).toEqual([
      'claude-code',
    ]);
    expect(selectContextModelProviderIds.select(store.state, WS)).toEqual(['claude-code']);

    store.dispatch(
      workspaceCatalogEventReceived({
        type: 'host:execution-context-changed',
        workspaceId: WS,
        data: { ...HOST_EXECUTION_FIXTURE, enabledProviderIds: [] },
      } as unknown as WorkspaceEvent),
    );
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].enabledProviderIds).toEqual([]);
    expect(selectContextModelProviderIds.select(store.state, WS)).toEqual([]);
  });

  it('treats a workspace host without an enabled-provider list as unknown', async () => {
    backend.onRequest('host.executionContext', () => {
      throw new Error('older host');
    });
    store.dispatch(workspaceMounted(WS));
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].enabledProviderIds).toBeNull();
    expect(selectContextModelProviderIds.select(store.state, WS)).toEqual([]);
  });

  it('keeps workspace identities separate and preserves invalidation queued during mount demand', async () => {
    let release!: (value: { providers: [] }) => void;
    const first = new Promise<{ providers: [] }>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    backend.onRequest('providers.catalog', () => (++calls === 1 ? first : { providers: [] }));
    store.dispatch(workspaceMounted(WS));
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    // A real refresh must survive subsequent duplicate mount demand.
    store.dispatch(workspaceCatalogRequested(WS));
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    release({ providers: [] });
    await settle();
    expect(probes()).toHaveLength(2);
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    store.dispatch(workspaceMounted('another-workspace'));
    await settle();
    expect(probes()).toHaveLength(3);
    expect(probes()[2].params).toEqual({ workspaceId: 'another-workspace' });
    backend.pushEvent({ type: 'settings:changed', workspaceId: '', data: {} });
    await settle();
    expect(probes()).toHaveLength(3);
  });

  it.each(['explicit'] as const)(
    'retries stale cached readiness on mount after a failed %s refresh',
    async () => {
      store.dispatch(workspaceMounted(WS));
      await settle();
      expect(
        store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available,
      ).toBe(true);
      backend.onRequest('providers.catalog', () => {
        throw new Error('temporary failure');
      });
      store.dispatch(workspaceCatalogRequested(WS));
      await settle();
      expect(
        store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available,
      ).toBe(true);
      backend.onRequest('providers.catalog', () => ({ providers: [] }));
      backend.onRequest('host.providerDiscovery', () => ({
        providers: [{ id: 'claude-code', installed: false }],
      }));
      store.dispatch(ensureWorkspaceCatalogRequested(WS));
      await settle();
      expect(
        store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available,
      ).toBe(false);
      expect(probes()).toHaveLength(3);
    },
  );

  it('retries when the trailing refresh fails after an older pending snapshot succeeds', async () => {
    let release!: (value: { providers: [] }) => void;
    const first = new Promise<{ providers: [] }>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    backend.onRequest('providers.catalog', () => {
      calls++;
      if (calls === 1) return first;
      if (calls === 2) throw new Error('trailing refresh failed');
      return { providers: [] };
    });
    store.dispatch(workspaceMounted(WS));
    store.dispatch(workspaceCatalogRequested(WS));
    release({ providers: [] });
    await settle();
    expect(calls).toBe(2);
    backend.onRequest('host.providerDiscovery', () => ({
      providers: [{ id: 'claude-code', installed: false }],
    }));
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    await settle();
    expect(calls).toBe(3);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available).toBe(
      false,
    );
  });

  it.each(['single', 'all'] as const)(
    'refreshes workspace readiness after an explicit %s provider recheck',
    async (kind) => {
      backend.onRequest('providers.catalog', () => ({
        providers: [
          {
            id: 'claude-code',
            displayName: 'Claude',
            shortName: 'Claude',
            command: 'claude',
            canBeDisabled: false,
            visible: true,
          },
        ],
      }));
      let installed = false;
      backend.onRequest('host.providerDiscovery', () => ({
        providers: [{ id: 'claude-code', installed }],
      }));
      ipc.invoke.mockImplementation(async (channel: string) => ({
        success: true,
        data:
          channel === 'providers:get-availability'
            ? { hiddenProviders: [], providers: {}, hasAnyProvider: true }
            : { available: installed },
      }));
      store.dispatch(workspaceMounted(WS));
      await settle();
      expect(selectContextModelProviderIds.select(store.state, WS)).toEqual([]);
      installed = true;
      store.dispatch(
        kind === 'single'
          ? checkSingleProviderRequested('claude-code')
          : checkAllProvidersRequested(),
      );
      await settle();
      expect(store.state.agentAvailability.providerStatusMap['claude-code'].available).toBe(true);
      store.dispatch(ensureWorkspaceCatalogRequested(WS));
      store.dispatch(ensureWorkspaceCatalogRequested(WS));
      await settle();
      expect(selectContextModelProviderIds.select(store.state, WS)).toEqual(['claude-code']);
      expect(probes()).toHaveLength(2);
      store.dispatch(ensureWorkspaceCatalogRequested(WS));
      await settle();
      expect(probes()).toHaveLength(2);
    },
  );

  it('does not refresh workspace catalogs for failed or superseded provider checks', async () => {
    store.dispatch(workspaceMounted(WS));
    await settle();
    ipc.invoke.mockRejectedValueOnce(new Error('provider probe failed'));
    store.dispatch(checkSingleProviderRequested('claude-code'));
    await settle();
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    await settle();
    expect(probes()).toHaveLength(1);
    let release!: (value: { success: boolean; data: { available: boolean } }) => void;
    const stale = new Promise((resolve) => {
      release = resolve;
    });
    ipc.invoke
      .mockReturnValueOnce(stale)
      .mockResolvedValueOnce({ success: true, data: { available: true } });
    store.dispatch(checkSingleProviderRequested('claude-code'));
    store.dispatch(checkSingleProviderRequested('claude-code'));
    await settle();
    expect(probes()).toHaveLength(2);
    release({ success: true, data: { available: false } });
    await settle();
    expect(probes()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available).toBe(
      true,
    );
  });

  it('retains a provider recheck invalidation while a workspace catalog read is pending', async () => {
    let release!: (value: { providers: { id: string; installed: boolean }[] }) => void;
    const old = new Promise<{ providers: { id: string; installed: boolean }[] }>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    backend.onRequest('host.providerDiscovery', () =>
      ++calls === 1 ? old : { providers: [{ id: 'claude-code', installed: true }] },
    );
    store.dispatch(workspaceMounted(WS));
    await settle();
    ipc.invoke.mockResolvedValue({ success: true, data: { available: true } });
    store.dispatch(checkSingleProviderRequested('claude-code'));
    await settle();
    store.dispatch(ensureWorkspaceCatalogRequested(WS));
    release({ providers: [{ id: 'claude-code', installed: false }] });
    await settle();
    expect(probes()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.[WS].readiness['claude-code'].available).toBe(
      true,
    );
  });

  it('shares catalog demand across same-workspace mounts while preserving explicit refresh and reconnect', async () => {
    store.dispatch(workspaceMounted(WS));
    store.dispatch(workspaceMounted(WS));
    await settle();
    store.dispatch(workspaceMounted(WS));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probes()).toEqual([{ method: 'host.providerDiscovery', params: { workspaceId: WS } }]);
    store.dispatch(workspaceCatalogRequested(WS));
    await settle();
    expect(probes()).toHaveLength(2);
    backend.triggerReconnect();
    await settle();
    expect(probes()).toHaveLength(3);
    store.dispatch(workspaceUnmounted(WS));
    store.dispatch(workspaceMounted(WS));
    await settle();
    expect(probes()).toHaveLength(3);
    expect(backend.requests.filter((r) => r.method === 'providers.catalog')).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(60_000);
    store.dispatch(workspaceUnmounted(WS));
    store.dispatch(workspaceMounted(WS));
    await settle();
    expect(probes()).toHaveLength(4);
  });

  it('reuses cached settings.list across workspaces and cached specialist.list across remounts until invalidated', async () => {
    const settingsCalls = () => backend.requests.filter((r) => r.method === 'settings.list');
    const specialistCalls = () => backend.requests.filter((r) => r.method === 'specialist.list');

    backend.onRequest('settings.list', () => ({
      settings: [
        { path: 'model.defaultProvider', value: 'codex', origin: 'default' },
        { path: 'providers.order', value: ['codex'], origin: 'default' },
      ],
      revision: 1,
    }));
    backend.onRequest('specialist.list', (params: unknown) => {
      const workspaceId = (params as { workspaceId?: string } | undefined)?.workspaceId;
      return {
        specialists: [
          {
            id: `spec-${workspaceId ?? 'global'}`,
            name: 'Spec',
            description: '',
            source: 'project',
          },
        ],
      };
    });

    store.dispatch(workspaceMounted('ws-a'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(specialistCalls()).toHaveLength(1);

    // Switching to another workspace reuses settings.list (0 extra calls) and reads ws-b's project specialists once.
    store.dispatch(workspaceMounted('ws-b'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(specialistCalls()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-b'].settings[0].value).toBe('codex');
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-b'].specialists[0].id).toBe('spec-ws-b');

    // Unmounting and remounting ws-a reuses both cached settings.list (patched in place) and ws-a's cached specialist.list.
    store.dispatch(workspaceUnmounted('ws-a'));
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: {
        changes: [{ path: 'providers.order', value: ['claude-code', 'codex'], origin: 'file' }],
        revision: 2,
      },
    });
    await settle();
    store.dispatch(workspaceMounted('ws-a'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(specialistCalls()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-a'].settings[1]).toMatchObject({
      value: ['claude-code', 'codex'],
      origin: 'file',
    });
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-a'].specialists[0].id).toBe('spec-ws-a');

    // A specialists:changed event while ws-a is unmounted invalidates ws-a's cache for the next mount.
    store.dispatch(workspaceUnmounted('ws-a'));
    backend.onRequest('specialist.list', () => ({
      specialists: [{ id: 'spec-ws-a-v2', name: 'Spec v2', description: '', source: 'project' }],
    }));
    backend.pushEvent({
      type: 'specialists:changed',
      workspaceId: 'ws-a',
      data: { workspaceId: 'ws-a' },
    });
    await settle();
    store.dispatch(workspaceMounted('ws-a'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(specialistCalls()).toHaveLength(3);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-a'].specialists[0].id).toBe(
      'spec-ws-a-v2',
    );

    // User-tier specialist invalidation clears unmounted workspace specialist caches too.
    store.dispatch(workspaceUnmounted('ws-b'));
    store.dispatch(workspaceCatalogSpecialistsInvalidated());
    await settle();
    store.dispatch(workspaceMounted('ws-b'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(specialistCalls()).toHaveLength(4);
  });

  it('seeds settings cache from production settingsHydrationSaga so first workspace mount sends zero extra settings.list calls', async () => {
    const settingsCalls = () => backend.requests.filter((r) => r.method === 'settings.list');
    backend.onRequest('settings.list', () => ({
      settings: [
        {
          path: 'model.defaultProvider',
          value: 'claude-code',
          origin: 'file',
          type: 'string',
          label: 'Provider',
          category: 'Providers',
          description: '',
          defaultValue: '',
        },
      ],
      revision: 5,
    }));

    const cancelHydration = store.runSaga(settingsHydrationSaga);
    try {
      admitLegacyPrincipal('owner');
      await settle();
      const callsAfterBoot = settingsCalls().length;
      expect(callsAfterBoot).toBeGreaterThanOrEqual(1);

      store.dispatch(workspaceMounted('ws-boot'));
      await settle();
      expect(settingsCalls()).toHaveLength(callsAfterBoot);
      expect(store.state.providerCatalog.byWorkspaceId?.['ws-boot'].settings[0].value).toBe(
        'claude-code',
      );
    } finally {
      cancelHydration();
    }
  });

  it('ignores stale boot hydration seeds after newer settings:changed, reconnect epoch bump, or faster workspace reads', async () => {
    const settingsCalls = () => backend.requests.filter((r) => r.method === 'settings.list');
    const makeSetting = (value: string) => ({
      path: 'model.defaultProvider',
      value,
      origin: 'file' as const,
      type: 'string' as const,
      label: 'Provider',
      category: 'Providers',
      description: '',
      defaultValue: '',
    });

    // 1. A settings:changed event at revision 6 prevents a stale revision-5 seed from being cached.
    backend.onRequest('settings.list', () => ({ settings: [makeSetting('from-ws')], revision: 6 }));
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: { changes: [{ path: 'model.defaultProvider', value: 'v6' }], revision: 6 },
    });
    await settle();
    store.dispatch(workspaceCatalogSettingsHydrated([makeSetting('stale-v5')], 5, 0));
    await settle();
    store.dispatch(workspaceMounted('ws-stale'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-stale'].settings[0].value).toBe(
      'from-ws',
    );

    // 2. A slower boot seed does not clobber the already-populated cache from ws-stale.
    store.dispatch(workspaceCatalogSettingsHydrated([makeSetting('slow-boot')], 7, 0));
    await settle();
    store.dispatch(workspaceMounted('ws-second'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-second'].settings[0].value).toBe(
      'from-ws',
    );

    // 3. After reconnect bumps workspaceEpoch with no mounted workspaces, a pre-reconnect epoch-0 seed is dropped.
    store.dispatch(workspaceUnmounted('ws-stale'));
    store.dispatch(workspaceUnmounted('ws-second'));
    await settle();
    backend.onRequest('settings.list', () => ({
      settings: [makeSetting('post-reconnect')],
      revision: 1,
    }));
    backend.triggerReconnect();
    await settle();
    const callsAfterReconnect = settingsCalls().length;
    store.dispatch(workspaceCatalogSettingsHydrated([makeSetting('pre-reconnect')], 10, 0));
    await settle();
    store.dispatch(workspaceMounted('ws-post'));
    await settle();
    expect(settingsCalls().length).toBe(callsAfterReconnect + 1);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-post'].settings[0].value).toBe(
      'post-reconnect',
    );
  });

  it('does not leak explicit refresh intent across reads and preserves it after an initial failure', async () => {
    const settingsCalls = () => backend.requests.filter((r) => r.method === 'settings.list');
    let failCatalogOnce = true;
    backend.onRequest('providers.catalog', () => {
      if (failCatalogOnce) {
        failCatalogOnce = false;
        throw new Error('transient');
      }
      return { providers: [] };
    });
    backend.onRequest('settings.list', () => ({
      settings: [{ path: 'model.defaultProvider', value: 'fresh', origin: 'file' }],
      revision: 2,
    }));

    // Seed cache, then trigger an explicit refresh on an unmounted workspace that fails on first attempt.
    store.dispatch(
      workspaceCatalogSettingsHydrated(
        [
          {
            path: 'model.defaultProvider',
            value: 'cached',
            origin: 'default',
            type: 'string',
            label: 'Provider',
            category: 'Providers',
            description: '',
            defaultValue: '',
          },
        ],
        1,
        0,
      ),
    );
    await settle();
    store.dispatch(workspaceCatalogRequested('ws-retry'));
    await settle();
    expect(settingsCalls()).toHaveLength(1);

    // A follow-up mount demand retries the failed explicit refresh instead of serving the stale cache.
    store.dispatch(ensureWorkspaceCatalogRequested('ws-retry'));
    await settle();
    expect(settingsCalls()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-retry'].settings[0].value).toBe('fresh');

    // Explicit refresh when previous is already present must not leak into a later unmount+remount.
    store.dispatch(workspaceCatalogRequested('ws-retry'));
    await settle();
    expect(settingsCalls()).toHaveLength(3);
    store.dispatch(workspaceUnmounted('ws-retry'));
    await settle();
    store.dispatch(workspaceMounted('ws-retry'));
    await settle();
    expect(settingsCalls()).toHaveLength(3);
  });

  it('caches the global specialist catalog once per connection across distinct workspaces and merges project overrides, aliases, and diagnostics', async () => {
    const specialistCalls = () => backend.requests.filter((r) => r.method === 'specialist.list');
    const globalCalls = () =>
      specialistCalls().filter(
        (r) =>
          !(r.params as { projectOnly?: boolean; includeProject?: boolean } | undefined)
            ?.projectOnly,
      );
    const projectOnlyCalls = () =>
      specialistCalls().filter(
        (r) => (r.params as { projectOnly?: boolean } | undefined)?.projectOnly === true,
      );

    backend.onRequest('client.hello', () => ({
      server: { capabilities: { specialistProjectOnly: 1 } },
    }));
    backend.onRequest('specialist.list', (params: unknown) => {
      const { workspaceId, projectOnly } = (params ?? {}) as {
        workspaceId?: string;
        projectOnly?: boolean;
      };
      if (!projectOnly) {
        return {
          specialists: [
            {
              id: 'developer',
              name: 'Bundled Dev',
              description: '',
              source: 'bundled',
              aliases: ['dev'],
            },
            {
              id: 'reviewer',
              name: 'User Reviewer',
              description: '',
              source: 'user',
              importedFrom: 'claude-code',
              path: '/home/u/.claude/agents/reviewer.md',
            },
            {
              id: 'alias-target',
              name: 'User Alias Import',
              description: '',
              source: 'user',
              importedFrom: 'claude-code',
              path: '/home/u/.claude/agents/alias-target.md',
            },
          ],
          importDiagnostics: [
            {
              path: '/home/u/.claude/agents/bad-user.md',
              source: 'user',
              code: 'invalid',
              message: 'bad user file',
            },
          ],
        };
      }
      if (workspaceId === 'ws-a') {
        return {
          specialists: [
            {
              id: 'developer',
              name: 'Project A Dev',
              description: '',
              source: 'project',
              path: '/ws-a/.intent/specialists/developer.md',
              aliases: ['alias-target'],
            },
            {
              id: 'reviewer',
              name: 'Project A Reviewer',
              description: '',
              source: 'project',
              importedFrom: 'claude-code',
              path: '/ws-a/.claude/agents/reviewer.md',
            },
          ],
          importDiagnostics: [
            {
              path: '/ws-a/.claude/agents/bad-a.md',
              source: 'project',
              code: 'invalid',
              message: 'bad project A file',
            },
          ],
        };
      }
      return { specialists: [] };
    });

    // Concurrent cold mounts of ws-a and ws-b share ONE global specialist.list call.
    store.dispatch(workspaceMounted('ws-a'));
    store.dispatch(workspaceMounted('ws-b'));
    await settle();
    expect(globalCalls()).toEqual([{ method: 'specialist.list', params: { limit: 500 } }]);
    expect(projectOnlyCalls()).toEqual([
      { method: 'specialist.list', params: { workspaceId: 'ws-a', projectOnly: true, limit: 500 } },
      { method: 'specialist.list', params: { workspaceId: 'ws-b', projectOnly: true, limit: 500 } },
    ]);

    // ws-a merges project overrides over user/bundled, shadows alias-target, and combines diagnostics.
    expect(
      store.state.providerCatalog.byWorkspaceId?.['ws-a'].specialists.map((s) => [
        s.id,
        s.source,
        s.name,
      ]),
    ).toEqual([
      ['developer', 'project', 'Project A Dev'],
      ['reviewer', 'project', 'Project A Reviewer'],
    ]);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-a'].importDiagnostics).toEqual([
      {
        path: '/home/u/.claude/agents/bad-user.md',
        source: 'user',
        code: 'invalid',
        message: 'bad user file',
      },
      {
        path: '/ws-a/.claude/agents/bad-a.md',
        source: 'project',
        code: 'invalid',
        message: 'bad project A file',
      },
      {
        path: '/home/u/.claude/agents/reviewer.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'reviewer',
        winnerPath: '/ws-a/.claude/agents/reviewer.md',
      },
      {
        path: '/home/u/.claude/agents/alias-target.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'alias-target',
        winnerPath: '/ws-a/.intent/specialists/developer.md',
      },
    ]);

    // ws-b has no project overrides and gets the full global catalog cleanly.
    expect(
      store.state.providerCatalog.byWorkspaceId?.['ws-b'].specialists.map((s) => s.id),
    ).toEqual(['developer', 'reviewer', 'alias-target']);

    // Mounting a third distinct workspace ws-c sends ZERO extra global calls and only projectOnly for ws-c.
    store.dispatch(workspaceMounted('ws-c'));
    await settle();
    expect(globalCalls()).toHaveLength(1);
    expect(projectOnlyCalls()).toHaveLength(3);
  });

  it('invalidates the cached global specialist catalog on events, specialist settings, user mutations, reconnect, and connection change, with capability fallback', async () => {
    const specialistCalls = () => backend.requests.filter((r) => r.method === 'specialist.list');
    const globalCalls = () =>
      specialistCalls().filter((r) => {
        const p = (r.params ?? {}) as { projectOnly?: boolean; includeProject?: boolean };
        return !p.projectOnly && !p.includeProject;
      });
    const includeProjectCalls = () =>
      specialistCalls().filter(
        (r) => (r.params as { includeProject?: boolean } | undefined)?.includeProject === true,
      );

    let supportsProjectOnly = true;
    let globalVersion = 1;
    backend.onRequest('client.hello', () => ({
      server: { capabilities: supportsProjectOnly ? { specialistProjectOnly: 1 } : {} },
    }));
    backend.onRequest('specialist.list', (params: unknown) => {
      const p = (params ?? {}) as { projectOnly?: boolean; includeProject?: boolean };
      if (p.projectOnly) return { specialists: [] };
      return {
        specialists: [
          {
            id: `dev-v${globalVersion}`,
            name: `Dev v${globalVersion}`,
            description: '',
            source: 'bundled',
          },
        ],
      };
    });

    // Initial cold mount caches global v1.
    store.dispatch(workspaceMounted('ws-1'));
    await settle();
    expect(globalCalls()).toHaveLength(1);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-1'].specialists[0].id).toBe('dev-v1');

    // 1. specialists:changed invalidates global cache.
    globalVersion = 2;
    backend.pushEvent({
      type: 'specialists:changed',
      workspaceId: 'ws-1',
      data: { workspaceId: 'ws-1' },
    });
    await settle();
    expect(globalCalls()).toHaveLength(2);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-1'].specialists[0].id).toBe('dev-v2');

    // 2. skills:changed invalidates global cache.
    globalVersion = 3;
    backend.pushEvent({
      type: 'skills:changed',
      workspaceId: 'ws-1',
      data: { workspaceId: 'ws-1' },
    });
    await settle();
    expect(globalCalls()).toHaveLength(3);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-1'].specialists[0].id).toBe('dev-v3');

    // 3. specialist-affecting settings:changed invalidates global cache for next mount.
    globalVersion = 4;
    backend.pushEvent({
      type: 'settings:changed',
      workspaceId: '',
      data: {
        changes: [{ path: 'model.defaultProvider', value: 'codex', origin: 'file' }],
        revision: 2,
      },
    });
    await settle();
    store.dispatch(workspaceMounted('ws-2'));
    await settle();
    expect(globalCalls()).toHaveLength(4);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-2'].specialists[0].id).toBe('dev-v4');

    // 4. user-tier mutation invalidates global cache for next mount.
    globalVersion = 5;
    store.dispatch(workspaceCatalogSpecialistsInvalidated());
    await settle();
    store.dispatch(workspaceMounted('ws-3'));
    await settle();
    expect(globalCalls()).toHaveLength(5);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-3'].specialists[0].id).toBe('dev-v5');

    // 5. reconnect re-checks capability and falls back to includeProject: true on an older daemon.
    supportsProjectOnly = false;
    globalVersion = 6;
    backend.triggerReconnect();
    await settle();
    expect(includeProjectCalls().length).toBeGreaterThanOrEqual(3);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-1'].specialists[0].id).toBe('dev-v6');

    // 6. connection change re-checks capability and resumes projectOnly: true on a capable daemon.
    supportsProjectOnly = true;
    globalVersion = 7;
    const globalBeforeSwitch = globalCalls().length;
    store.dispatch(hostExecutionConnectionChanged('capable-daemon'));
    await settle();
    // All 3 mounted workspaces share 1 global fetch on the new connection.
    expect(globalCalls().length).toBe(globalBeforeSwitch + 1);
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-1'].specialists[0].id).toBe('dev-v7');
  });

  it('falls back to includeProject: true when a project override drops a shadowing alias or a global specialist has missingSkills', async () => {
    backend.onRequest('client.hello', () => ({
      server: { capabilities: { specialistProjectOnly: 1 } },
    }));

    // Case 1: Daemon-shaped unscoped response where user native `developer` with alias `reviewer`
    // shadowed user Claude `reviewer`, and workspace ws-unshadow overrides `developer` with aliases: [].
    let projectSkillInstalled = true;
    let scenario: 'alias-unshadow' | 'missing-skills' = 'alias-unshadow';
    backend.onRequest('specialist.list', (params: unknown) => {
      const p = (params ?? {}) as {
        workspaceId?: string;
        projectOnly?: boolean;
        includeProject?: boolean;
      };
      if (scenario === 'alias-unshadow') {
        if (!p.projectOnly && !p.includeProject) {
          return {
            specialists: [
              {
                id: 'developer',
                name: 'User Dev',
                description: '',
                source: 'user',
                aliases: ['reviewer'],
                path: '/home/u/.intent/specialists/developer.md',
              },
            ],
            importDiagnostics: [
              {
                path: '/home/u/.claude/agents/reviewer.md',
                source: 'user',
                code: 'shadowed',
                message: 'Another definition with this name takes precedence.',
                specialistId: 'reviewer',
                winnerPath: '/home/u/.intent/specialists/developer.md',
              },
            ],
          };
        }
        if (p.projectOnly) {
          return {
            specialists: [
              {
                id: 'developer',
                name: 'Project Dev',
                description: '',
                source: 'project',
                aliases: [],
                path: '/proj/.intent/specialists/developer.md',
              },
            ],
          };
        }
        // Full includeProject: true response preserves the unshadowed user Claude specialist and drops the obsolete diagnostic.
        return {
          specialists: [
            {
              id: 'developer',
              name: 'Project Dev',
              description: '',
              source: 'project',
              aliases: [],
              path: '/proj/.intent/specialists/developer.md',
            },
            {
              id: 'reviewer',
              name: 'User Claude Reviewer',
              description: '',
              source: 'user',
              importedFrom: 'claude-code',
              path: '/home/u/.claude/agents/reviewer.md',
            },
          ],
        };
      }

      // Case 2: Global user Claude import requires a skill supplied only by the workspace's .claude/skills.
      if (!p.projectOnly && !p.includeProject) {
        return {
          specialists: [
            {
              id: 'user-skilled',
              name: 'User Skilled',
              description: '',
              source: 'user',
              importedFrom: 'claude-code',
              missingSkills: ['project-only-skill'],
              path: '/home/u/.claude/agents/user-skilled.md',
            },
          ],
        };
      }
      if (p.projectOnly) return { specialists: [] };
      return {
        specialists: [
          {
            id: 'user-skilled',
            name: 'User Skilled',
            description: '',
            source: 'user',
            importedFrom: 'claude-code',
            ...(projectSkillInstalled ? {} : { missingSkills: ['project-only-skill'] }),
            path: '/home/u/.claude/agents/user-skilled.md',
          },
        ],
      };
    });

    store.dispatch(workspaceMounted('ws-unshadow'));
    await settle();
    const unshadowSnap = store.state.providerCatalog.byWorkspaceId?.['ws-unshadow'];
    expect(unshadowSnap?.specialists.map((s) => s.id)).toEqual(['developer', 'reviewer']);
    expect(unshadowSnap?.importDiagnostics).toBeUndefined();

    // Switch to Case 2 and refresh via skills:changed.
    scenario = 'missing-skills';
    backend.pushEvent({
      type: 'skills:changed',
      workspaceId: 'ws-unshadow',
      data: { workspaceId: 'ws-unshadow' },
    });
    await settle();
    expect(
      store.state.providerCatalog.byWorkspaceId?.['ws-unshadow'].specialists[0].missingSkills,
    ).toBeUndefined();

    // Warm global cache with missingSkills skips projectOnly entirely for a second workspace mount.
    projectSkillInstalled = false;
    const beforeWs2 = backend.requests.filter((r) => r.method === 'specialist.list').length;
    store.dispatch(workspaceMounted('ws-no-skill'));
    await settle();
    const ws2Calls = backend.requests
      .filter((r) => r.method === 'specialist.list')
      .slice(beforeWs2);
    expect(
      ws2Calls.some((r) => (r.params as { projectOnly?: boolean } | undefined)?.projectOnly),
    ).toBe(false);
    expect(
      ws2Calls.some((r) => (r.params as { includeProject?: boolean } | undefined)?.includeProject),
    ).toBe(true);
    expect(
      store.state.providerCatalog.byWorkspaceId?.['ws-no-skill'].specialists[0].missingSkills,
    ).toEqual(['project-only-skill']);
  });

  it('handles global read failure, in-flight forceRefresh, and transient hello unavailability without poisoning cache', async () => {
    let helloAttempt = 0;
    backend.onRequest('client.hello', () => {
      helloAttempt += 1;
      if (helloAttempt === 1) {
        throw new BackendError({ code: 'UNAVAILABLE', message: 'hello not ready' });
      }
      return { server: { capabilities: { specialistProjectOnly: 1 } } };
    });

    // 1. Transient UNAVAILABLE hello falls back for ws-hello-1 without pinning false for the epoch.
    backend.onRequest('specialist.list', (params: unknown) => {
      const p = (params ?? {}) as { projectOnly?: boolean; includeProject?: boolean };
      if (p.projectOnly) return { specialists: [] };
      return {
        specialists: [{ id: 'dev', name: 'Dev', description: '', source: 'bundled' }],
      };
    });
    store.dispatch(workspaceMounted('ws-hello-1'));
    await settle();
    store.dispatch(workspaceMounted('ws-hello-2'));
    await settle();
    expect(
      backend.requests.some(
        (r) =>
          r.method === 'specialist.list' &&
          (r.params as { workspaceId?: string; projectOnly?: boolean } | undefined)?.workspaceId ===
            'ws-hello-2' &&
          (r.params as { projectOnly?: boolean } | undefined)?.projectOnly === true,
      ),
    ).toBe(true);

    // Unmount prior workspaces before switching epochs so retry-epoch starts cleanly.
    store.dispatch(workspaceUnmounted('ws-hello-1'));
    store.dispatch(workspaceUnmounted('ws-hello-2'));
    await settle();

    // 2. Global specialist.list rejection clears cleanly and retries on next request (no unhandled rejection).
    store.dispatch(hostExecutionConnectionChanged('retry-epoch'));
    await settle();
    let failFirstGlobal = true;
    const firstInFlight: {
      release:
        | ((value: {
            specialists: Array<{
              id: string;
              name: string;
              description: string;
              source: 'bundled';
            }>;
          }) => void)
        | null;
    } = { release: null };
    let globalAttempts = 0;
    backend.onRequest('specialist.list', (params: unknown) => {
      const p = (params ?? {}) as { projectOnly?: boolean; includeProject?: boolean };
      if (p.projectOnly) return { specialists: [] };
      globalAttempts += 1;
      if (failFirstGlobal) {
        failFirstGlobal = false;
        throw new Error('global failed');
      }
      if (globalAttempts === 2) {
        return new Promise((resolve) => {
          firstInFlight.release = resolve;
        });
      }
      return {
        specialists: [{ id: 'fresh-dev', name: 'Fresh Dev', description: '', source: 'bundled' }],
      };
    });

    store.dispatch(workspaceMounted('ws-fail'));
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-fail']).toBeUndefined();

    // 3. Explicit forceRefresh while a global read is in flight starts a fresh read instead of joining the stale promise.
    store.dispatch(workspaceMounted('ws-inflight-a'));
    await settle();
    expect(firstInFlight.release).not.toBeNull();
    store.dispatch(workspaceCatalogRequested('ws-inflight-b'));
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-inflight-b'].specialists[0].id).toBe(
      'fresh-dev',
    );

    // Resolving the older in-flight global promise must not clobber the fresher global cache.
    firstInFlight.release?.({
      specialists: [{ id: 'stale-dev', name: 'Stale Dev', description: '', source: 'bundled' }],
    });
    await settle();
    store.dispatch(workspaceMounted('ws-after-stale'));
    await settle();
    expect(store.state.providerCatalog.byWorkspaceId?.['ws-after-stale'].specialists[0].id).toBe(
      'fresh-dev',
    );
  });
});
