export const PROVIDER_DISCOVERY_METHOD = 'host.providerDiscovery';
export const PROVIDER_DISCOVERY_CACHE_TTL_MS = 60_000;

export interface ProviderDiscoveryClient {
  request<T>(method: string, params: unknown): Promise<T>;
}

interface ClientDiscoveryState {
  generation: number;
  cached?: { expiresAt: number; value: unknown };
  pending?: { generation: number; promise: Promise<unknown> };
}

const clientStates = new WeakMap<object, ClientDiscoveryState>();

function getClientState(client: object): ClientDiscoveryState {
  let state = clientStates.get(client);
  if (!state) {
    state = { generation: 0 };
    clientStates.set(client, state);
  }
  return state;
}

/**
 * Whether a daemon notification can change `host.providerDiscovery` output
 * (provider binary path overrides, enablement changes, or an incomplete settings delta).
 */
export function isProviderDiscoveryInvalidatingEvent(notification: {
  method: string;
  params?: unknown;
}): boolean {
  if (notification.method !== 'events.event' || !notification.params) return false;
  const params = notification.params as { event?: unknown; type?: unknown; data?: unknown };
  const event = (params.event && typeof params.event === 'object' ? params.event : params) as {
    type?: unknown;
    data?: unknown;
  };
  if (event.type === 'host:execution-context-changed') return true;
  if (event.type !== 'settings:changed') return false;
  const data = event.data as { changes?: unknown } | undefined;
  if (!Array.isArray(data?.changes) || data.changes.length === 0) return true;
  return data.changes.some((change) => {
    if (!change || typeof change !== 'object') return false;
    const path = (change as { path?: unknown }).path;
    return (
      typeof path === 'string' &&
      (path === 'providers.paths' ||
        path.startsWith('providers.paths.') ||
        path === 'providers.enabled' ||
        path.startsWith('providers.enabled.') ||
        path === 'context.auggiePath')
    );
  });
}

export function invalidateSharedProviderDiscovery(client: ProviderDiscoveryClient): void {
  const state = clientStates.get(client);
  if (!state) return;
  state.generation += 1;
  state.cached = undefined;
  state.pending = undefined;
}

export function requestSharedProviderDiscovery<T>(
  client: ProviderDiscoveryClient,
  options: { force?: boolean; request?: () => Promise<T> } = {},
): Promise<T> {
  const state = getClientState(client);
  if (options.force) {
    state.generation += 1;
    state.cached = undefined;
  } else {
    if (state.cached && state.cached.expiresAt > Date.now()) {
      return Promise.resolve(state.cached.value as T);
    }
    state.cached = undefined;
    if (state.pending && state.pending.generation === state.generation) {
      return state.pending.promise as Promise<T>;
    }
  }

  const requestGeneration = state.generation;
  const invoke = options.request ?? (() => client.request<T>(PROVIDER_DISCOVERY_METHOD, {}));
  const run = invoke();
  void run.then(
    (value) => {
      if (state.generation === requestGeneration) {
        state.cached = { value, expiresAt: Date.now() + PROVIDER_DISCOVERY_CACHE_TTL_MS };
      }
      if (state.pending?.promise === run) state.pending = undefined;
    },
    () => {
      if (state.pending?.promise === run) state.pending = undefined;
    },
  );
  state.pending = { generation: requestGeneration, promise: run };
  return run;
}
