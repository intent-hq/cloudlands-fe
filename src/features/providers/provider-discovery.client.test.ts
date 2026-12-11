import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  notification: undefined as undefined | ((n: { method: string; params?: unknown }) => void),
  reconnect: undefined as undefined | (() => void),
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../test/mocks/backend-transport-fake')).createBackendTransportFake({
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

import { getProviderDiscovery, invalidateProviderDiscovery } from './provider-discovery.client';

describe('renderer host.providerDiscovery client', () => {
  beforeEach(() => {
    store.init();
    admitLegacyPrincipal();
  });

  afterEach(() => {
    invalidateProviderDiscovery();
    store.dispose();
    vi.clearAllMocks();
  });

  it('single-flights and caches per workspace scope, invalidating on reconnect and relevant events', async () => {
    let releaseA!: (value: unknown) => void;
    const pendingA = new Promise((resolve) => {
      releaseA = resolve;
    });
    mocks.request.mockImplementation(async (_method, params) =>
      params.workspaceId === 'A'
        ? pendingA
        : { providers: [{ id: params.workspaceId ?? 'host', installed: true }] },
    );

    const a1 = getProviderDiscovery<{ providers: Array<{ id: string }> }>({ workspaceId: 'A' });
    const a2 = getProviderDiscovery<{ providers: Array<{ id: string }> }>({ workspaceId: 'A' });
    const host1 = await getProviderDiscovery<{ providers: Array<{ id: string }> }>();
    const host2 = await getProviderDiscovery<{ providers: Array<{ id: string }> }>();

    expect(host1.providers[0].id).toBe('host');
    expect(host2.providers[0].id).toBe('host');
    releaseA({ providers: [{ id: 'A', installed: true }] });
    expect((await a1).providers[0].id).toBe('A');
    expect((await a2).providers[0].id).toBe('A');
    expect(mocks.request).toHaveBeenCalledTimes(2);

    // Unrelated settings change keeps the cache warm.
    mocks.notification?.({
      method: 'events.event',
      params: {
        event: {
          type: 'settings:changed',
          data: { changes: [{ path: 'model.defaultProvider', value: 'codex' }] },
        },
      },
    });
    await getProviderDiscovery();
    expect(mocks.request).toHaveBeenCalledTimes(2);

    // Provider path override invalidates discovery.
    mocks.notification?.({
      method: 'events.event',
      params: {
        event: {
          type: 'settings:changed',
          data: { changes: [{ path: 'providers.paths.codex', value: '/usr/bin/codex' }] },
        },
      },
    });
    await getProviderDiscovery();
    expect(mocks.request).toHaveBeenCalledTimes(3);

    // Reconnect invalidates discovery.
    mocks.reconnect?.();
    await getProviderDiscovery({ workspaceId: 'A' });
    expect(mocks.request).toHaveBeenCalledTimes(4);
    expect(mocks.request).toHaveBeenLastCalledWith('host.providerDiscovery', { workspaceId: 'A' });
  });

  it('starts a forced discovery immediately while a passive read is still in flight', async () => {
    let releasePassive!: (value: unknown) => void;
    let releaseForced!: (value: unknown) => void;
    mocks.request
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releasePassive = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseForced = resolve;
          }),
      );

    const passive = getProviderDiscovery<{ providers: Array<{ id: string }> }>();
    const forced = getProviderDiscovery<{ providers: Array<{ id: string }> }>({ force: true });
    expect(mocks.request).toHaveBeenCalledTimes(2);

    releaseForced({ providers: [{ id: 'fresh' }] });
    expect(await forced).toEqual({ providers: [{ id: 'fresh' }] });

    releasePassive({ providers: [{ id: 'stale' }] });
    expect(await passive).toEqual({ providers: [{ id: 'stale' }] });
    expect(await getProviderDiscovery()).toEqual({ providers: [{ id: 'fresh' }] });
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
});
