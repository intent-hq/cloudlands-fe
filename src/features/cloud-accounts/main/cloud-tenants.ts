/**
 * Cloud tenants of the signed-in Intent account, owned by the main process
 * (A0 §9; docs/protocol/cloud-accounts.md §4 and §7).
 *
 * The account API is the source of the list (`GET /v1/tenants`). The last
 * list is cached on disk without secrets so machine rails restored at start
 * still know their cloud tenants before the first refresh. Tenant access
 * tokens live in memory only, one per tenant, minted through the account
 * session's single-flight refresh and re-minted when less than an hour is left.
 *
 * Nothing here runs while Settings → Labs → Intent account is off: there are
 * no entries and no request is made.
 */
import type {
  CloudAccountState,
  CloudTenant,
  CloudTenantProblem,
} from '$shared/types/cloud-account';
import type { ConnectionRecord } from '$shared/types/connections';
import { CloudAccessError } from '../../backend/main/cloud-tenant-socket';
import { AccountApiError, type AccountApi } from './account-api';
import { SignedOutError, type AccountSession } from './account-session';

/** Connection ids of cloud tenants: `cloud:<tenant id>`. */
export const CLOUD_CONNECTION_PREFIX = 'cloud:';

/** Mint a new tenant token before a connect when the held one has less than this left (§7). */
const TENANT_TOKEN_MIN_REMAINING_MS = 60 * 60_000;

/** After a revocation, reconnect a tenant that is still listed at most this often. */
const REVOCATION_RECONNECT_INTERVAL_MS = 60_000;

/** The production tenant host suffix; only a development account API may name another host. */
const CLOUD_HOST_SUFFIX = '.cloud.intentapp.dev';

export function cloudConnectionId(tenantId: string): string {
  return `${CLOUD_CONNECTION_PREFIX}${tenantId}`;
}

/** The tenant id of a `cloud:` connection id, else `null`. */
export function tenantIdOfConnection(connectionId: string): string | null {
  return connectionId.startsWith(CLOUD_CONNECTION_PREFIX) && connectionId.length > 6
    ? connectionId.slice(CLOUD_CONNECTION_PREFIX.length)
    : null;
}

/** The token-free connection record of a cloud tenant (connections list, rail, Settings). */
export function cloudTenantRecord(entry: CloudTenantEntry): ConnectionRecord {
  const { tenant, dial, problem } = entry;
  return {
    id: cloudConnectionId(tenant.id),
    label: tenant.name,
    accent: 'violet',
    detectedDeviceKind: 'cloudVm',
    host: dial.host,
    hosts: [dial.host],
    port: dial.port,
    fingerprint: null,
    syncExcluded: true,
    detectHosts: false,
    daemonMode: 'regular',
    cloud: { tenantId: tenant.id, role: tenant.role, problem },
    isLocal: false,
  };
}

export interface CloudTenantEntry {
  tenant: CloudTenant;
  /** Where to dial: the production host on 443, or a development `host:port`. */
  dial: { host: string; port: number };
  problem: CloudTenantProblem | null;
}

/** What a `1008` revocation led to. */
export type RevocationOutcome =
  /** No longer listed: removed from the list (and so from every rail). */
  | 'removed'
  /** Still listed: dial again once with a new token. */
  | 'reconnect'
  /** The entry now carries this problem; nothing dials until the user or the account acts. */
  | CloudTenantProblem;

export interface CloudTenantsChange {
  /** Connection ids that left the list. */
  removed: string[];
  /**
   * Names of tenants that left because the account lost access (not because
   * the Labs switch turned off): the user is told once.
   */
  accessEnded?: string[];
  /** Connection ids that can connect again (the account signed back in). */
  reconnect: string[];
}

export interface CloudTenantCache {
  load(): Promise<CloudTenant[]>;
  save(tenants: CloudTenant[]): Promise<void>;
}

export interface CloudTenants {
  /** Entries while the Labs switch is on; `[]` while it is off. Loads the cache first. */
  entries(): Promise<CloudTenantEntry[]>;
  /** Same as {@link entries} without waiting for the cache (empty until it is loaded). */
  entriesNow(): CloudTenantEntry[];
  /** Fetch the list from the account API. */
  refresh(): Promise<'ok' | 'signed-out' | 'failed'>;
  /** A tenant token for one connect; rejects with {@link CloudAccessError} when there is none. */
  getToken(tenantId: string, options: { force: boolean }): Promise<string>;
  /** The server closed a socket with `1008`. */
  handleRevoked(tenantId: string): Promise<RevocationOutcome>;
  /** The user asked to connect again: clear a problem that only they could clear. */
  clearProblem(tenantId: string): void;
  /** The account state changed (main subscribes this to the session). */
  accountChanged(state: CloudAccountState): void;
  /** The Labs switch turned off: forget tokens; entries read as empty. */
  disabled(): void;
  subscribe(listener: (change: CloudTenantsChange) => void): () => void;
}

/**
 * Where a tenant is dialed. Production accepts only `<id>.cloud.intentapp.dev`
 * on 443, so a bad account API answer cannot send a tenant token elsewhere; a
 * development account API (`INTENT_ACCOUNTS_URL`) may name `host[:port]`.
 */
export function tenantDialTarget(
  tenant: CloudTenant,
  allowAnyHost: boolean,
): { host: string; port: number } | null {
  const raw = tenant.host.trim().toLowerCase();
  if (!allowAnyHost) {
    return raw === `${tenant.id.toLowerCase()}${CLOUD_HOST_SUFFIX}`
      ? { host: raw, port: 443 }
      : null;
  }
  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(raw);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : 443;
  return port > 0 && port < 65536 ? { host: match[1], port } : null;
}

export function createCloudTenants(deps: {
  api: AccountApi;
  session: AccountSession;
  cache: CloudTenantCache;
  enabled: () => boolean;
  allowAnyHost: boolean;
  now?: () => number;
  onError?: (message: string, error: unknown) => void;
}): CloudTenants {
  const { api, session, cache } = deps;
  const now = deps.now ?? Date.now;
  const report = deps.onError ?? (() => {});
  const listeners = new Set<(change: CloudTenantsChange) => void>();

  let tenants: CloudTenant[] = [];
  let loaded: Promise<void> | null = null;
  const problems = new Map<string, CloudTenantProblem>();
  const tokens = new Map<string, { token: string; expiresAt: number }>();
  const minting = new Map<string, Promise<string>>();
  const lastRevocationReconnect = new Map<string, number>();
  let signedOut = session.getState().status !== 'signed-in';

  function emit(change: CloudTenantsChange): void {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        report('cloud tenants listener failed', error);
      }
    }
  }

  function load(): Promise<void> {
    loaded ??= cache.load().then(
      (cached) => {
        // A refresh that finished first wins over the cache.
        if (tenants.length === 0) tenants = cached;
      },
      (error: unknown) => report('could not read the cloud tenant list', error),
    );
    return loaded;
  }

  function entryOf(tenant: CloudTenant): CloudTenantEntry | null {
    const dial = tenantDialTarget(tenant, deps.allowAnyHost);
    if (!dial) return null;
    const problem: CloudTenantProblem | null = signedOut
      ? 'signed-out'
      : tenant.status !== 'active'
        ? 'unavailable'
        : (problems.get(tenant.id) ?? null);
    return { tenant, dial, problem };
  }

  function currentEntries(): CloudTenantEntry[] {
    if (!deps.enabled()) return [];
    return tenants.flatMap((tenant) => {
      const entry = entryOf(tenant);
      return entry ? [entry] : [];
    });
  }

  function replaceList(next: CloudTenant[]): void {
    const nextIds = new Set(next.map((t) => t.id));
    const removed = tenants.filter((t) => !nextIds.has(t.id)).map((t) => t.id);
    const accessEnded = tenants.filter((t) => !nextIds.has(t.id)).map((t) => t.name);
    tenants = next;
    for (const id of removed) forgetTenant(id);
    void cache
      .save(next)
      .catch((error: unknown) => report('could not save the cloud tenant list', error));
    if (removed.length === 0) return;
    emit({ removed: removed.map(cloudConnectionId), reconnect: [], accessEnded });
  }

  function forgetTenant(id: string): void {
    tokens.delete(id);
    minting.delete(id);
    problems.delete(id);
    lastRevocationReconnect.delete(id);
  }

  function removeTenant(id: string): void {
    if (!tenants.some((t) => t.id === id)) return;
    replaceList(tenants.filter((t) => t.id !== id));
  }

  /** Call the account API with the account bearer; once more after `401 invalid_token` (§5). */
  async function withAccountToken<T>(call: (bearer: string) => Promise<T>): Promise<T> {
    const bearer = await session.getAccessToken();
    try {
      return await call(bearer);
    } catch (error) {
      if (!(error instanceof AccountApiError) || error.code !== 'invalid_token') throw error;
      session.discardAccessToken(bearer);
      return call(await session.getAccessToken());
    }
  }

  async function mint(tenantId: string): Promise<string> {
    try {
      const minted = await withAccountToken((bearer) => api.mintTenantToken(bearer, tenantId));
      tokens.set(tenantId, { token: minted.token, expiresAt: minted.expiresAt });
      problems.delete(tenantId);
      // Keep name and role current without waiting for the next list.
      if (minted.tenant.id === tenantId) {
        tenants = tenants.map((t) => (t.id === tenantId ? minted.tenant : t));
      }
      return minted.token;
    } catch (error) {
      if (error instanceof SignedOutError) throw new CloudAccessError('signed-out', tenantId);
      if (error instanceof AccountApiError) {
        if (error.code === 'forbidden') {
          removeTenant(tenantId);
          throw new CloudAccessError('removed', tenantId);
        }
        if (error.code === 'tenant_unavailable') {
          problems.set(tenantId, 'unavailable');
          emit({ removed: [], reconnect: [] });
          throw new CloudAccessError('unavailable', tenantId);
        }
        if (error.code === 'invalid_token' || error.code === 'account_disabled') {
          throw new CloudAccessError('signed-out', tenantId);
        }
      }
      // Network, 5xx, rate limit: transient, the connection retries later.
      throw error;
    }
  }

  const service: CloudTenants = {
    async entries() {
      if (!deps.enabled()) return [];
      await load();
      return currentEntries();
    },

    entriesNow: currentEntries,

    async refresh() {
      if (!deps.enabled()) return 'failed';
      await load();
      try {
        const next = await withAccountToken((bearer) => api.listTenants(bearer));
        if (!deps.enabled()) return 'failed';
        replaceList(next);
        return 'ok';
      } catch (error) {
        if (
          error instanceof SignedOutError ||
          (error instanceof AccountApiError &&
            (error.code === 'invalid_token' || error.code === 'account_disabled'))
        ) {
          return 'signed-out';
        }
        report('could not list cloud tenants', error);
        return 'failed';
      }
    },

    getToken(tenantId, { force }) {
      if (!deps.enabled() || signedOut) {
        return Promise.reject(new CloudAccessError('signed-out', tenantId));
      }
      if (!tenants.some((t) => t.id === tenantId)) {
        return Promise.reject(new CloudAccessError('removed', tenantId));
      }
      const held = tokens.get(tenantId);
      if (!force && held && held.expiresAt - now() > TENANT_TOKEN_MIN_REMAINING_MS) {
        return Promise.resolve(held.token);
      }
      if (force) tokens.delete(tenantId);
      const running = minting.get(tenantId);
      if (running) return running;
      const run = mint(tenantId).finally(() => {
        if (minting.get(tenantId) === run) minting.delete(tenantId);
      });
      minting.set(tenantId, run);
      return run;
    },

    async handleRevoked(tenantId) {
      tokens.delete(tenantId);
      const listed = await service.refresh();
      if (listed === 'signed-out' || signedOut) return 'signed-out';
      const tenant = tenants.find((t) => t.id === tenantId);
      if (listed === 'ok' && !tenant) return 'removed';
      if (tenant && tenant.status !== 'active') return 'unavailable';
      const last = lastRevocationReconnect.get(tenantId);
      if (
        listed === 'ok' &&
        (last === undefined || now() - last >= REVOCATION_RECONNECT_INTERVAL_MS)
      ) {
        lastRevocationReconnect.set(tenantId, now());
        return 'reconnect';
      }
      problems.set(tenantId, 'access-removed');
      emit({ removed: [], reconnect: [] });
      return 'access-removed';
    },

    clearProblem(tenantId) {
      if (problems.get(tenantId) === 'access-removed') {
        problems.delete(tenantId);
        emit({ removed: [], reconnect: [] });
      }
    },

    accountChanged(state) {
      const wasSignedOut = signedOut;
      signedOut = state.status !== 'signed-in';
      if (signedOut) {
        tokens.clear();
        minting.clear();
        if (!wasSignedOut) emit({ removed: [], reconnect: [] });
        return;
      }
      if (!wasSignedOut) return;
      // Signed in (again): every listed tenant may connect; the list may have changed.
      const reconnect = tenants.map((t) => cloudConnectionId(t.id));
      emit({ removed: [], reconnect });
      void service.refresh();
    },

    disabled() {
      tokens.clear();
      minting.clear();
      problems.clear();
      emit({ removed: tenants.map((t) => cloudConnectionId(t.id)), reconnect: [] });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return service;
}
