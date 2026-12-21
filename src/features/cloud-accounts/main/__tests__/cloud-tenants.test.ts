import { describe, expect, it } from 'vitest';
import type { CloudTenant } from '$shared/types/cloud-account';
import { CloudAccessError } from '../../../backend/main/cloud-tenant-socket';
import { AccountNetworkError } from '../account-api';
import { createAccountSession } from '../account-session';
import {
  cloudConnectionId,
  createCloudTenants,
  tenantDialTarget,
  tenantIdOfConnection,
  type CloudTenantsChange,
} from '../cloud-tenants';
import { apiError, deferred, FakeApi, grant, MemoryStore, NOW, tenant } from './fakes';

class MemoryCache {
  saved: CloudTenant[] | null = null;
  constructor(public stored: CloudTenant[] = []) {}
  async load() {
    return this.stored;
  }
  async save(tenants: CloudTenant[]) {
    this.saved = tenants;
  }
}

async function setup(
  opts: {
    enabled?: boolean;
    signedIn?: boolean;
    cached?: CloudTenant[];
    allowAnyHost?: boolean;
  } = {},
) {
  const api = new FakeApi();
  const store = new MemoryStore();
  let now = NOW;
  const session = createAccountSession({ api, store, now: () => now });
  if (opts.signedIn ?? true) await session.completeSignIn(grant(1, 60 * 60_000));
  let enabled = opts.enabled ?? true;
  const cache = new MemoryCache(opts.cached);
  const tenants = createCloudTenants({
    api,
    session,
    cache,
    enabled: () => enabled,
    allowAnyHost: opts.allowAnyHost ?? false,
    now: () => now,
  });
  session.subscribe((state) => tenants.accountChanged(state));
  const changes: CloudTenantsChange[] = [];
  tenants.subscribe((change) => changes.push(change));
  return {
    api,
    session,
    cache,
    tenants,
    changes,
    advance: (ms: number) => (now += ms),
    setEnabled: (value: boolean) => (enabled = value),
  };
}

describe('cloud tenant ids', () => {
  it('round-trips cloud:<tenant id> and ignores other ids', () => {
    expect(cloudConnectionId('tabc')).toBe('cloud:tabc');
    expect(tenantIdOfConnection('cloud:tabc')).toBe('tabc');
    expect(tenantIdOfConnection('cloud:')).toBeNull();
    expect(tenantIdOfConnection('local')).toBeNull();
    expect(tenantIdOfConnection('5f0c-uuid')).toBeNull();
  });

  it('dials only <id>.cloud.intentapp.dev on 443 in production', () => {
    expect(tenantDialTarget(tenant('tabc'), false)).toEqual({
      host: 'tabc.cloud.intentapp.dev',
      port: 443,
    });
    expect(tenantDialTarget(tenant('tabc', { host: 'evil.example.com' }), false)).toBeNull();
    expect(
      tenantDialTarget(tenant('tabc', { host: 'tother.cloud.intentapp.dev' }), false),
    ).toBeNull();
    expect(
      tenantDialTarget(tenant('tabc', { host: 'tabc.cloud.intentapp.dev:8443' }), false),
    ).toBeNull();
    // The production check must not be satisfied by an id that is not one DNS label:
    // `wss://x@evil.example/.cloud.intentapp.dev/ws` would dial evil.example.
    for (const id of [
      'x@evil.example/',
      'evil.example?',
      'evil.example#',
      'a.b',
      '-ab',
      'a_b',
      '',
    ]) {
      expect(tenantDialTarget(tenant(id, { host: `${id}.cloud.intentapp.dev` }), false)).toBeNull();
    }
    expect(
      tenantDialTarget(tenant('01JFABC', { host: '01jfabc.cloud.intentapp.dev' }), false),
    ).toEqual({ host: '01jfabc.cloud.intentapp.dev', port: 443 });
    expect(tenantDialTarget(tenant('tabc', { host: 'localhost:8443' }), true)).toEqual({
      host: 'localhost',
      port: 8443,
    });
  });
});

describe('cloud tenants', () => {
  it('makes no account request and lists nothing while the Labs switch is off', async () => {
    const { api, tenants } = await setup({ enabled: false, cached: [tenant('tabc')] });
    api.tenants = [tenant('tabc')];
    expect(await tenants.entries()).toEqual([]);
    expect(await tenants.refresh()).toBe('failed');
    await expect(tenants.getToken('tabc', { force: false })).rejects.toMatchObject({
      reason: 'signed-out',
    });
    expect(api.listCalls).toEqual([]);
    expect(api.mintCalls).toEqual([]);
    expect(api.refreshCalls).toEqual([]);
  });

  it('fetches the list on the first read, not when the session loads, and once per sign-in', async () => {
    const { api, session, tenants } = await setup({ cached: [tenant('tabc')] });
    api.tenants = [tenant('tabc'), tenant('tdef')];
    tenants.accountChanged(session.getState());
    expect(api.listCalls).toEqual([]);
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tabc']);
    await expect.poll(() => api.listCalls.length).toBe(1);
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tabc', 'tdef']);
    expect(api.listCalls).toHaveLength(1);
  });

  it('tells consumers when a background fetch adds or updates tenants', async () => {
    const { api, tenants, changes } = await setup();
    const answer = deferred<CloudTenant[]>();
    api.listImpl = () => answer.promise;
    // First sign-in, empty cache: the read returns nothing and fetches behind.
    expect(await tenants.entries()).toEqual([]);
    expect(changes).toEqual([]);
    answer.resolve([tenant('tabc')]);
    await expect.poll(() => changes.length).toBe(1);
    expect(changes[0]).toEqual({ removed: [], reconnect: [] });
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tabc']);

    // A name, role or status change is told too; an unchanged list is not.
    api.listImpl = async () => [tenant('tabc', { role: 'admin' })];
    await tenants.refresh();
    expect(changes).toHaveLength(2);
    await tenants.refresh();
    expect(changes).toHaveLength(2);
  });

  it('lists tenants with the account bearer and caches the list', async () => {
    const { api, tenants, cache } = await setup();
    api.tenants = [tenant('tabc', { role: 'admin' }), tenant('tdef', { status: 'suspended' })];
    expect(await tenants.refresh()).toBe('ok');
    expect(api.listCalls).toEqual(['access-1']);
    expect(cache.saved?.map((t) => t.id)).toEqual(['tabc', 'tdef']);
    expect(await tenants.entries()).toEqual([
      {
        tenant: api.tenants[0],
        dial: { host: 'tabc.cloud.intentapp.dev', port: 443 },
        problem: null,
      },
      {
        tenant: api.tenants[1],
        dial: { host: 'tdef.cloud.intentapp.dev', port: 443 },
        problem: 'unavailable',
      },
    ]);
  });

  it('shows the cached list before the first refresh, as signed out when there is no session', async () => {
    const { tenants } = await setup({ signedIn: false, cached: [tenant('tabc')] });
    expect((await tenants.entries()).map((e) => [e.tenant.id, e.problem])).toEqual([
      ['tabc', 'signed-out'],
    ]);
  });

  it('skips a tenant whose host is not its production host', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc', { host: 'attacker.example.com' }), tenant('tdef')];
    await tenants.refresh();
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tdef']);
  });

  it('reuses a tenant token with more than an hour left and mints a new one under that', async () => {
    const { api, tenants, advance } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    const first = await tenants.getToken('tabc', { force: false });
    expect(await tenants.getToken('tabc', { force: false })).toBe(first);
    expect(api.mintCalls).toHaveLength(1);
    advance(23 * 3_600_000 + 1);
    expect(await tenants.getToken('tabc', { force: false })).not.toBe(first);
    expect(api.mintCalls).toHaveLength(2);
  });

  it('mints once for concurrent callers', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    const answer = deferred<Awaited<ReturnType<FakeApi['mintTenantToken']>>>();
    api.mintImpl = () => answer.promise;
    const a = tenants.getToken('tabc', { force: false });
    const b = tenants.getToken('tabc', { force: false });
    answer.resolve({ token: 'one', expiresAt: NOW + 24 * 3_600_000, tenant: api.tenants[0] });
    expect(await Promise.all([a, b])).toEqual(['one', 'one']);
    expect(api.mintCalls).toHaveLength(1);
  });

  it('forces a new mint after an upgrade 401', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    await tenants.getToken('tabc', { force: false });
    await tenants.getToken('tabc', { force: true });
    expect(api.mintCalls).toHaveLength(2);
  });

  it('refreshes the account token once on 401 invalid_token, then mints', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    let first = true;
    const normal = api.mintImpl;
    api.mintImpl = async (bearer, id) => {
      if (first) {
        first = false;
        throw apiError(401, 'invalid_token');
      }
      return normal(bearer, id);
    };
    await tenants.getToken('tabc', { force: false });
    expect(api.mintCalls.map((c) => c.bearer)).toEqual(['access-1', 'access-2']);
    expect(api.refreshCalls).toEqual(['refresh-1']);
  });

  it('removes a tenant the mint says this user cannot open (403 forbidden)', async () => {
    const { api, tenants, changes } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    api.mintImpl = async () => {
      throw apiError(403, 'forbidden');
    };
    await expect(tenants.getToken('tabc', { force: false })).rejects.toMatchObject({
      reason: 'removed',
    });
    expect(await tenants.entries()).toEqual([]);
    expect(changes.at(-1)).toEqual({
      removed: ['cloud:tabc'],
      reconnect: [],
      accessEnded: ['Tenant tabc'],
    });
  });

  it('marks a provisioning or suspended tenant unavailable on 409', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    api.mintImpl = async () => {
      throw apiError(409, 'tenant_unavailable');
    };
    await expect(tenants.getToken('tabc', { force: false })).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect((await tenants.entries())[0].problem).toBe('unavailable');
  });

  it('passes a network failure through so the connection retries later', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    api.mintImpl = async () => {
      throw new AccountNetworkError('down');
    };
    const error = await tenants.getToken('tabc', { force: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccountNetworkError);
    expect((await tenants.entries())[0].problem).toBeNull();
  });

  it('after a 1008, drops a tenant no longer listed', async () => {
    const { api, tenants, changes } = await setup();
    api.tenants = [tenant('tabc'), tenant('tdef')];
    await tenants.refresh();
    api.tenants = [tenant('tdef')];
    expect(await tenants.handleRevoked('tabc')).toBe('removed');
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tdef']);
    expect(changes.at(-1)?.removed).toEqual(['cloud:tabc']);
    expect(changes.at(-1)?.accessEnded).toEqual(['Tenant tabc']);
  });

  it('after a 1008, reconnects a tenant still listed once, then stops for good', async () => {
    const { api, tenants, advance } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    expect(await tenants.handleRevoked('tabc')).toBe('reconnect');
    advance(5_000);
    expect(await tenants.handleRevoked('tabc')).toBe('access-removed');
    expect((await tenants.entries())[0].problem).toBe('access-removed');
    // Nothing mints (and so nothing dials) until the user or the account acts,
    // however much time passes.
    const mints = api.mintCalls.length;
    advance(10 * 60_000);
    await expect(tenants.getToken('tabc', { force: false })).rejects.toMatchObject({
      reason: 'access-removed',
    });
    await expect(tenants.getToken('tabc', { force: true })).rejects.toMatchObject({
      reason: 'access-removed',
    });
    expect(api.mintCalls).toHaveLength(mints);
    expect(await tenants.handleRevoked('tabc')).toBe('access-removed');
    expect((await tenants.entries())[0].problem).toBe('access-removed');
  });

  it('allows one automatic reconnect per revocation however far apart they are', async () => {
    const { api, tenants, advance } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    expect(await tenants.handleRevoked('tabc')).toBe('reconnect');
    advance(24 * 3_600_000);
    expect(await tenants.handleRevoked('tabc')).toBe('access-removed');
  });

  it('lets a tenant with access removed connect again when the user retries it', async () => {
    const { api, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    await tenants.handleRevoked('tabc');
    await tenants.handleRevoked('tabc');
    tenants.retry('tabc');
    expect((await tenants.entries())[0].problem).toBeNull();
    await expect(tenants.getToken('tabc', { force: false })).resolves.toBeTruthy();
    // The retry is the user's attempt: a revocation right after it stops at once.
    expect(await tenants.handleRevoked('tabc')).toBe('access-removed');
  });

  it('lets a tenant with access removed connect again after signing in again', async () => {
    const { api, session, tenants } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    await tenants.handleRevoked('tabc');
    await tenants.handleRevoked('tabc');
    await session.signOut();
    await session.completeSignIn(grant(5, 60 * 60_000));
    expect((await tenants.entries())[0].problem).toBeNull();
    await expect(tenants.getToken('tabc', { force: false })).resolves.toBeTruthy();
    expect(await tenants.handleRevoked('tabc')).toBe('reconnect');
  });

  it('fetches the list again on a later read after a failed fetch', async () => {
    const { api, tenants, advance } = await setup();
    api.listImpl = async () => {
      throw new AccountNetworkError('offline');
    };
    await tenants.entries();
    await expect.poll(() => api.listCalls.length).toBe(1);
    await tenants.entries();
    expect(api.listCalls).toHaveLength(1);
    advance(30_000);
    api.listImpl = async () => [tenant('tabc')];
    await tenants.entries();
    await expect.poll(() => api.listCalls.length).toBe(2);
    expect((await tenants.entries()).map((e) => e.tenant.id)).toEqual(['tabc']);
  });

  it('fetches the list again on a read once it is 15 minutes old', async () => {
    const { api, tenants, advance } = await setup();
    api.tenants = [tenant('tabc', { status: 'suspended' })];
    await tenants.entries();
    await expect.poll(() => api.listCalls.length).toBe(1);
    advance(14 * 60_000);
    await tenants.entries();
    expect(api.listCalls).toHaveLength(1);
    api.tenants = [tenant('tabc')];
    advance(60_000);
    await tenants.entries();
    await expect.poll(() => api.listCalls.length).toBe(2);
    expect((await tenants.entries())[0].problem).toBeNull();
  });

  it('after a 1008 that ended the session, reports signed out and keeps the tenant', async () => {
    const { api, tenants, advance } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    advance(2 * 3_600_000);
    api.refreshImpl = async () => {
      throw apiError(400, 'refresh_reused');
    };
    expect(await tenants.handleRevoked('tabc')).toBe('signed-out');
    expect((await tenants.entries()).map((e) => [e.tenant.id, e.problem])).toEqual([
      ['tabc', 'signed-out'],
    ]);
    await expect(tenants.getToken('tabc', { force: false })).rejects.toBeInstanceOf(
      CloudAccessError,
    );
  });

  it('asks to reconnect every tenant when the account signs back in', async () => {
    const { api, session, tenants, changes } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    await session.signOut();
    expect((await tenants.entries())[0].problem).toBe('signed-out');
    await session.completeSignIn(grant(5, 60 * 60_000));
    expect(changes.some((c) => c.reconnect.includes('cloud:tabc'))).toBe(true);
    expect((await tenants.entries())[0].problem).toBeNull();
  });

  it('removes every entry when the Labs switch turns off', async () => {
    const { api, tenants, changes, setEnabled } = await setup();
    api.tenants = [tenant('tabc')];
    await tenants.refresh();
    setEnabled(false);
    tenants.disabled();
    expect(changes.at(-1)).toEqual({ removed: ['cloud:tabc'], reconnect: [] });
    expect(await tenants.entries()).toEqual([]);
  });
});
