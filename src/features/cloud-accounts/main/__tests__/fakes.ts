import type { CloudAccountUser, CloudTenant } from '$shared/types/cloud-account';
import {
  AccountApiError,
  type AccountApi,
  type MintedTenantToken,
  type TokenGrant,
} from '../account-api';
import type { RefreshTokenStore, StoredSession } from '../refresh-token-store';

export const USER: CloudAccountUser = {
  id: '01JFUSER',
  displayName: 'Ada Lovelace',
  avatarUrl: null,
  primaryEmail: 'ada@example.com',
  identities: [{ provider: 'github', login: 'ada', email: 'ada@example.com' }],
};

export const NOW = Date.parse('2026-12-20T11:00:00Z');

export function grant(n: number, accessLifetimeMs = 15 * 60_000): TokenGrant {
  return {
    refreshToken: `refresh-${n}`,
    sessionId: 'sid-1',
    refreshExpiresAt: '2027-01-19T11:00:00Z',
    accessToken: `access-${n}`,
    accessTokenExpiresAt: new Date(NOW + accessLifetimeMs).toISOString(),
    user: USER,
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export class FakeApi implements AccountApi {
  readonly baseUrl = 'https://accounts.test';
  refreshCalls: string[] = [];
  logoutCalls: string[] = [];
  exchangeCalls: Array<{ code: string; verifier: string }> = [];
  refreshImpl: (token: string) => Promise<TokenGrant> = async () => grant(2);
  exchangeImpl: (code: string, verifier: string) => Promise<TokenGrant> = async () => grant(1);

  startUrl(
    provider: string,
    params: { codeChallenge: string; state: string; redirectUri: string },
  ) {
    const url = new URL(`${this.baseUrl}/v1/auth/${provider}/start`);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('state', params.state);
    url.searchParams.set('redirect_uri', params.redirectUri);
    return url.toString();
  }
  exchangeCode(code: string, verifier: string) {
    this.exchangeCalls.push({ code, verifier });
    return this.exchangeImpl(code, verifier);
  }
  refresh(token: string) {
    this.refreshCalls.push(token);
    return this.refreshImpl(token);
  }
  async logout(token: string) {
    this.logoutCalls.push(token);
  }
  listCalls: string[] = [];
  mintCalls: Array<{ bearer: string; tenantId: string }> = [];
  tenants: CloudTenant[] = [];
  listImpl: (bearer: string) => Promise<CloudTenant[]> = async () => this.tenants;
  mintImpl: (bearer: string, tenantId: string) => Promise<MintedTenantToken> = async (
    _bearer,
    tenantId,
  ) => {
    const tenant = this.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw apiError(403, 'forbidden');
    return {
      token: `tenant-${tenantId}-${this.mintCalls.length}`,
      expiresAt: NOW + 24 * 3_600_000,
      tenant,
    };
  };
  listTenants(bearer: string) {
    this.listCalls.push(bearer);
    return this.listImpl(bearer);
  }
  mintTenantToken(bearer: string, tenantId: string) {
    this.mintCalls.push({ bearer, tenantId });
    return this.mintImpl(bearer, tenantId);
  }
}

export function tenant(id: string, overrides: Partial<CloudTenant> = {}): CloudTenant {
  return {
    id,
    orgId: 'o1',
    name: `Tenant ${id}`,
    status: 'active',
    host: `${id}.cloud.intentapp.dev`,
    role: 'member',
    ...overrides,
  };
}

export function apiError(status: number, code: string) {
  return new AccountApiError(status, code, code);
}

export class MemoryStore implements RefreshTokenStore {
  saved: StoredSession | null = null;
  events: string[] = [];
  saveImpl: (session: StoredSession) => Promise<void> = async () => {};
  /** Saves and clears run one at a time, in call order, like the real store. */
  private chain: Promise<unknown> = Promise.resolve();
  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const run = this.chain.then(op, op);
    this.chain = run.catch(() => {});
    return run;
  }
  async load() {
    return this.saved;
  }
  save(session: StoredSession) {
    return this.serialize(async () => {
      this.events.push(`save:${session.refreshToken}`);
      await this.saveImpl(session);
      this.saved = session;
    });
  }
  clear() {
    return this.serialize(async () => {
      this.events.push('clear');
      this.saved = null;
    });
  }
}
