import { selectPrincipalConnectionContext } from '$store/renderer/slices/principal/principal-selectors';
import { store } from '$store/renderer/store';
import {
  backendRequest,
  onBackendNotification,
  onBackendReconnected,
} from '$lib/client/live/backend-transport';
import {
  PROVIDER_DISCOVERY_CACHE_TTL_MS,
  PROVIDER_DISCOVERY_METHOD,
  isProviderDiscoveryInvalidatingEvent,
} from '$shared/provider-discovery-cache';

type Pending = { globalGeneration: number; keyGeneration: number; promise: Promise<unknown> };
type Cached = { expiresAt: number; value: unknown };

const cache = new Map<string, Cached>();
const pending = new Map<string, Pending>();
const keyGenerations = new Map<string, number>();
let globalGeneration = 0;
let connectionGeneration = 0;

function readConnectionContext(): string | null {
  try {
    return store.state ? selectPrincipalConnectionContext.select(store.state) : null;
  } catch {
    return null;
  }
}

const keyFor = (workspaceId?: string): string =>
  JSON.stringify([readConnectionContext(), connectionGeneration, workspaceId ?? null]);

export function invalidateProviderDiscovery(): void {
  globalGeneration += 1;
  cache.clear();
  pending.clear();
  keyGenerations.clear();
}

if (typeof onBackendNotification === 'function') {
  onBackendNotification((notification) => {
    if (isProviderDiscoveryInvalidatingEvent(notification)) invalidateProviderDiscovery();
  });
}
if (typeof onBackendReconnected === 'function') {
  onBackendReconnected(() => {
    connectionGeneration += 1;
    invalidateProviderDiscovery();
  });
}

export function getProviderDiscovery<T>(
  options: {
    workspaceId?: string;
    force?: boolean;
    request?: (method: string, params: Record<string, unknown>) => Promise<T>;
  } = {},
): Promise<T> {
  const key = keyFor(options.workspaceId);
  let keyGen = keyGenerations.get(key) ?? 0;
  if (options.force) {
    keyGen += 1;
    keyGenerations.set(key, keyGen);
    cache.delete(key);
  } else {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value as T);
    if (cached) cache.delete(key);
    const active = pending.get(key);
    if (active && active.globalGeneration === globalGeneration && active.keyGeneration === keyGen) {
      return active.promise as Promise<T>;
    }
  }

  const requestGlobalGeneration = globalGeneration;
  const params: Record<string, unknown> = options.workspaceId
    ? { workspaceId: options.workspaceId }
    : {};
  const invoke = options.request ?? ((method, p) => backendRequest<T>(method, p));
  const run = invoke(PROVIDER_DISCOVERY_METHOD, params);
  void run.then(
    (value) => {
      if (
        requestGlobalGeneration === globalGeneration &&
        (keyGenerations.get(key) ?? 0) === keyGen
      ) {
        cache.set(key, { value, expiresAt: Date.now() + PROVIDER_DISCOVERY_CACHE_TTL_MS });
      }
      if (pending.get(key)?.promise === run) pending.delete(key);
    },
    () => {
      if (pending.get(key)?.promise === run) pending.delete(key);
    },
  );
  pending.set(key, {
    globalGeneration: requestGlobalGeneration,
    keyGeneration: keyGen,
    promise: run,
  });
  return run;
}
