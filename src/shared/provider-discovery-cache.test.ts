import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_DISCOVERY_CACHE_TTL_MS,
  invalidateSharedProviderDiscovery,
  isProviderDiscoveryInvalidatingEvent,
  requestSharedProviderDiscovery,
  type ProviderDiscoveryClient,
} from './provider-discovery-cache';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makeClient() {
  const request = vi.fn();
  const client: ProviderDiscoveryClient = { request };
  return { client, request };
}

describe('shared per-client host.providerDiscovery cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('single-flights concurrent reads and reuses the result within TTL per client', async () => {
    const a = makeClient();
    const b = makeClient();
    const gate = deferred<{ providers: Array<{ id: string }> }>();
    a.request.mockReturnValueOnce(gate.promise);
    b.request.mockResolvedValue({ providers: [{ id: 'codex' }] });

    const first = requestSharedProviderDiscovery(a.client);
    const second = requestSharedProviderDiscovery(a.client);
    const other = await requestSharedProviderDiscovery(b.client);

    expect(a.request).toHaveBeenCalledTimes(1);
    expect(a.request).toHaveBeenCalledWith('host.providerDiscovery', {});
    expect(b.request).toHaveBeenCalledTimes(1);
    expect(other).toEqual({ providers: [{ id: 'codex' }] });

    gate.resolve({ providers: [{ id: 'claude-code' }] });
    await expect(first).resolves.toEqual({ providers: [{ id: 'claude-code' }] });
    await expect(second).resolves.toEqual({ providers: [{ id: 'claude-code' }] });

    await expect(requestSharedProviderDiscovery(a.client)).resolves.toEqual({
      providers: [{ id: 'claude-code' }],
    });
    expect(a.request).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(PROVIDER_DISCOVERY_CACHE_TTL_MS);
    a.request.mockResolvedValueOnce({ providers: [{ id: 'pi' }] });
    await expect(requestSharedProviderDiscovery(a.client)).resolves.toEqual({
      providers: [{ id: 'pi' }],
    });
    expect(a.request).toHaveBeenCalledTimes(2);
  });

  it('lets a forced read supersede an in-flight passive read immediately without stale overwrite', async () => {
    const { client, request } = makeClient();
    const passiveGate = deferred<{ providers: Array<{ id: string }> }>();
    const forcedGate = deferred<{ providers: Array<{ id: string }> }>();
    request.mockReturnValueOnce(passiveGate.promise).mockReturnValueOnce(forcedGate.promise);

    const passive = requestSharedProviderDiscovery(client);
    const forced = requestSharedProviderDiscovery(client, { force: true });
    const joining = requestSharedProviderDiscovery(client);
    expect(request).toHaveBeenCalledTimes(2);

    forcedGate.resolve({ providers: [{ id: 'fresh' }] });
    await expect(forced).resolves.toEqual({ providers: [{ id: 'fresh' }] });
    await expect(joining).resolves.toEqual({ providers: [{ id: 'fresh' }] });

    passiveGate.resolve({ providers: [{ id: 'stale' }] });
    await expect(passive).resolves.toEqual({ providers: [{ id: 'stale' }] });
    await expect(requestSharedProviderDiscovery(client)).resolves.toEqual({
      providers: [{ id: 'fresh' }],
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('supports custom request executors and drops cache on invalidation or error', async () => {
    const { client } = makeClient();
    const custom = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ providers: [{ id: 'v1' }] })
      .mockResolvedValueOnce({ providers: [{ id: 'v2' }] });

    await expect(requestSharedProviderDiscovery(client, { request: custom })).rejects.toThrow(
      'offline',
    );
    await expect(requestSharedProviderDiscovery(client, { request: custom })).resolves.toEqual({
      providers: [{ id: 'v1' }],
    });
    expect(custom).toHaveBeenCalledTimes(2);

    invalidateSharedProviderDiscovery(client);
    await expect(requestSharedProviderDiscovery(client, { request: custom })).resolves.toEqual({
      providers: [{ id: 'v2' }],
    });
    expect(custom).toHaveBeenCalledTimes(3);
  });

  it('identifies daemon notifications that invalidate provider discovery', () => {
    expect(
      isProviderDiscoveryInvalidatingEvent({
        method: 'events.event',
        params: { event: { type: 'host:execution-context-changed' } },
      }),
    ).toBe(true);
    expect(
      isProviderDiscoveryInvalidatingEvent({
        method: 'events.event',
        params: {
          event: {
            type: 'settings:changed',
            data: { changes: [{ path: 'providers.paths', value: { codex: '/opt/codex' } }] },
          },
        },
      }),
    ).toBe(true);
    expect(
      isProviderDiscoveryInvalidatingEvent({
        method: 'events.event',
        params: {
          event: {
            type: 'settings:changed',
            data: { changes: [{ path: 'providers.paths.codex', value: '/opt/codex' }] },
          },
        },
      }),
    ).toBe(true);
    expect(
      isProviderDiscoveryInvalidatingEvent({
        method: 'events.event',
        params: { event: { type: 'settings:changed', data: {} } },
      }),
    ).toBe(true);
    expect(
      isProviderDiscoveryInvalidatingEvent({
        method: 'events.event',
        params: {
          event: {
            type: 'settings:changed',
            data: { changes: [{ path: 'model.defaultProvider', value: 'codex' }] },
          },
        },
      }),
    ).toBe(false);
    expect(isProviderDiscoveryInvalidatingEvent({ method: 'other.event', params: {} })).toBe(false);
  });
});
