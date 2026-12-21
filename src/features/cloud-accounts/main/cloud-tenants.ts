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
const CLOUD_CONNECTION_PREFIX = 'cloud:';

/** Mint a new tenant token before a connect when the held one has less than this left (§7). */
const TENANT_TOKEN_MIN_REMAINING_MS = 60 * 60_000;

/** Fetch the list again on a read once the last good one is this old. */
const LIST_MAX_AGE_MS = 15 * 60_000;

/** After a failed list fetch, wait this long before a read tries again. */
const LIST_RETRY_AFTER_FAILURE_MS = 30_000;

/** The production tenant host suffix; only a development account API may name another host. */
const CLOUD_HOST_SUFFIX = '.cloud.intentapp.dev';

/** A tenant id is one DNS label of its host (`<id>.cloud.intentapp.dev`), compared lowercase. */
const TENANT_ID_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** @internal */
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

/** @internal */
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
  /** Fetch the list from the account API. */
  refresh(): Promise<'ok' | 'signed-out' | 'failed'>;
  /** A tenant token for one connect; rejects with {@link CloudAccessError} when there is none. */
  getToken(tenantId: string, options: { force: boolean }): Promise<string>;
  /** The server closed a socket with `1008`. */
  handleRevoked(tenantId: string): Promise<RevocationOutcome>;
  /** The user asked to connect to this tenant: clear an `access-removed` stop. */
  retry(tenantId: string): void;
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
 *
 * @internal
 */
export function tenantDialTarget(
  tenant: CloudTenant,
  allowAnyHost: boolean,
): { host: string; port: number } | null {
  const raw = tenant.host.trim().toLowerCase();
  if (!allowAnyHost) {
    const label = tenant.id.toLowerCase();
    // Without this, an id such as `x@evil.example/` would pass the comparison
    // below and the URL built from the host would point at evil.example.
    if (!TENANT_ID_LABEL.test(label)) return null;
    return raw === `${label}${CLOUD_HOST_SUFFIX}` ? { host: raw, port: 443 } : null;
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
  /** Tenants that already had their one automatic reconnect after a `1008`. */
  const revocationReconnected = new Set<string>();
  let signedOut = session.getState().status !== 'signed-in';
  /**
   * The list is fetched when someone reads it, not when the session loads:
   * restoring a session makes no request (A5a). A read fetches it when this
   * time has passed: at once after start or signing in, 15 minutes after a
   * good fetch, 30 seconds after a failed one.
   */
  let nextListAt = 0;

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
    const changed = JSON.stringify(tenants) !== JSON.stringify(next);
    tenants = next;
    for (const id of removed) forgetTenant(id);
    void cache
      .save(next)
      .catch((error: unknown) => report('could not save the cloud tenant list', error));
    if (removed.length > 0) {
      emit({ removed: removed.map(cloudConnectionId), reconnect: [], accessEnded });
    } else if (changed) {
      // Added, renamed, new role or status: consumers list again.
      emit({ removed: [], reconnect: [] });
    }
  }

  function forgetTenant(id: string): void {
    tokens.delete(id);
    minting.delete(id);
    problems.delete(id);
    revocationReconnected.delete(id);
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

  async function fetchList(): Promise<'ok' | 'signed-out' | 'failed'> {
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
  }

  const service: CloudTenants = {
    async entries() {
      if (!deps.enabled()) return [];
      if (!signedOut && now() >= nextListAt) {
        // One fetch at a time; refresh() sets the next time when it settles.
        nextListAt = Number.POSITIVE_INFINITY;
        void service.refresh();
      }
      await load();
      return currentEntries();
    },

    async refresh() {
      const result = await fetchList();
      nextListAt = now() + (result === 'ok' ? LIST_MAX_AGE_MS : LIST_RETRY_AFTER_FAILURE_MS);
      return result;
    },

    getToken(tenantId, { force }) {
      if (!deps.enabled() || signedOut) {
        return Promise.reject(new CloudAccessError('signed-out', tenantId));
      }
      if (!tenants.some((t) => t.id === tenantId)) {
        return Promise.reject(new CloudAccessError('removed', tenantId));
      }
      // Revoked again after its automatic reconnect: no new token (so no dial)
      // until the user retries, signs in again or toggles the Labs switch.
      if (problems.get(tenantId) === 'access-removed') {
        return Promise.reject(new CloudAccessError('access-removed', tenantId));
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
      // Still listed: one automatic reconnect with a new token. A second
      // revocation stops for good, so a server that keeps revoking cannot
      // keep the desktop dialing.
      if (listed === 'ok' && !revocationReconnected.has(tenantId)) {
        revocationReconnected.add(tenantId);
        return 'reconnect';
      }
      problems.set(tenantId, 'access-removed');
      emit({ removed: [], reconnect: [] });
      return 'access-removed';
    },

    retry(tenantId) {
      if (problems.get(tenantId) !== 'access-removed') return;
      problems.delete(tenantId);
      emit({ removed: [], reconnect: [] });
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
      // Signed in (again): every listed tenant may connect, with a fresh
      // automatic reconnect; the list may have changed, so the next read fetches it.
      nextListAt = 0;
      problems.clear();
      revocationReconnected.clear();
      const reconnect = tenants.map((t) => cloudConnectionId(t.id));
      emit({ removed: [], reconnect });
    },

    disabled() {
      tokens.clear();
      minting.clear();
      problems.clear();
      revocationReconnected.clear();
      emit({ removed: tenants.map((t) => cloudConnectionId(t.id)), reconnect: [] });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return service;
}
