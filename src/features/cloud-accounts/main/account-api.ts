/**
 * HTTP client for the Intent account API (docs/protocol/cloud-accounts.md).
 * Main process only: it handles refresh and access tokens.
 */
import type {
  CloudAccountProvider,
  CloudAccountUser,
  CloudTenant,
  CloudTenantStatus,
} from '$shared/types/cloud-account';

const DEFAULT_BASE_URL = 'https://accounts.intentapp.dev';
const REQUEST_TIMEOUT_MS = 15_000;

/** A refused request: the server answered with an `error` code. */
export class AccountApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    description: string,
  ) {
    super(description || code);
    this.name = 'AccountApiError';
  }
}

/**
 * No usable answer: network failure, timeout, or a body that is not the contract.
 *
 * @internal
 */
export class AccountNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountNetworkError';
  }
}

/** §3 "Token grant". */
export interface TokenGrant {
  refreshToken: string;
  sessionId: string;
  refreshExpiresAt: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  user: CloudAccountUser;
}

interface StartParams {
  codeChallenge: string;
  state: string;
  redirectUri: string;
  deviceName?: string;
}

/**
 * `POST /v1/tenants/{id}/token` (§4).
 *
 * @internal
 */
export interface MintedTenantToken {
  token: string;
  /** Epoch ms. */
  expiresAt: number;
  tenant: CloudTenant;
}

export interface AccountApi {
  readonly baseUrl: string;
  startUrl(provider: CloudAccountProvider, params: StartParams): string;
  exchangeCode(code: string, codeVerifier: string): Promise<TokenGrant>;
  refresh(refreshToken: string): Promise<TokenGrant>;
  logout(accessToken: string): Promise<void>;
  /** `GET /v1/tenants`: the tenants this user can open (malformed entries skipped). */
  listTenants(accessToken: string): Promise<CloudTenant[]>;
  /** `POST /v1/tenants/{id}/token`: a tenant access token for one connection. */
  mintTenantToken(accessToken: string, tenantId: string): Promise<MintedTenantToken>;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * `INTENT_ACCOUNTS_URL` overrides the production URL (development only).
 *
 * @internal
 */
export function resolveAccountsBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.INTENT_ACCOUNTS_URL?.trim();
  return (override || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isProvider(value: unknown): value is CloudAccountProvider {
  return value === 'github' || value === 'google';
}

export function parseUser(value: unknown): CloudAccountUser | null {
  if (!isObject(value)) return null;
  const id = str(value.id);
  const displayName = str(value.display_name);
  if (!id || displayName === null) return null;
  const identities = Array.isArray(value.identities) ? value.identities : [];
  return {
    id,
    displayName,
    avatarUrl: str(value.avatar_url),
    primaryEmail: str(value.primary_email),
    identities: identities.flatMap((identity) =>
      isObject(identity) && isProvider(identity.provider)
        ? [{ provider: identity.provider, login: str(identity.login), email: str(identity.email) }]
        : [],
    ),
  };
}

const TENANT_STATUSES: readonly CloudTenantStatus[] = ['provisioning', 'active', 'suspended'];

/** A `<tenant>` object (§4), or `null` when it is not one. */
export function parseTenant(value: unknown): CloudTenant | null {
  if (!isObject(value)) return null;
  const id = str(value.id);
  const orgId = str(value.org_id);
  const name = str(value.name);
  const host = str(value.host);
  const status = value.status;
  const role = value.role;
  if (!id || !orgId || name === null || !host) return null;
  if (!TENANT_STATUSES.includes(status as CloudTenantStatus)) return null;
  if (role !== 'admin' && role !== 'member') return null;
  return { id, orgId, name, status: status as CloudTenantStatus, host, role };
}

function parseGrant(value: unknown): TokenGrant {
  if (!isObject(value)) throw new AccountNetworkError('The account service sent no token grant.');
  const refreshToken = str(value.refresh_token);
  const sessionId = str(value.session_id);
  const refreshExpiresAt = str(value.refresh_expires_at);
  const accessToken = str(value.access_token);
  const accessTokenExpiresAt = str(value.access_token_expires_at);
  const user = parseUser(value.user);
  if (
    !refreshToken ||
    !sessionId ||
    !refreshExpiresAt ||
    !accessToken ||
    !accessTokenExpiresAt ||
    Number.isNaN(Date.parse(accessTokenExpiresAt)) ||
    !user
  ) {
    throw new AccountNetworkError('The account service sent an incomplete token grant.');
  }
  return { refreshToken, sessionId, refreshExpiresAt, accessToken, accessTokenExpiresAt, user };
}

export function createAccountApi(
  options: { baseUrl?: string; fetch?: FetchLike; timeoutMs?: number } = {},
): AccountApi {
  const baseUrl = (options.baseUrl ?? resolveAccountsBaseUrl()).replace(/\/+$/, '');
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  async function request(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown; bearer?: string },
  ): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.bearer) headers.Authorization = `Bearer ${init.bearer}`;
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new AccountNetworkError(
        error instanceof Error ? error.message : 'The account service is unreachable.',
      );
    }
    const text = await response.text().catch(() => '');
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!response.ok) {
      const code = isObject(body) ? str(body.error) : null;
      if (!code) {
        throw new AccountNetworkError(`The account service answered ${response.status}.`);
      }
      throw new AccountApiError(
        response.status,
        code,
        (isObject(body) && str(body.error_description)) || '',
      );
    }
    return { status: response.status, body };
  }

  return {
    baseUrl,
    startUrl(provider, params) {
      const url = new URL(`${baseUrl}/v1/auth/${provider}/start`);
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('state', params.state);
      url.searchParams.set('redirect_uri', params.redirectUri);
      if (params.deviceName) url.searchParams.set('device_name', params.deviceName);
      return url.toString();
    },
    async exchangeCode(code, codeVerifier) {
      const { body } = await request('/v1/auth/token', {
        method: 'POST',
        body: { code, code_verifier: codeVerifier },
      });
      return parseGrant(body);
    },
    async refresh(refreshToken) {
      const { body } = await request('/v1/session/refresh', {
        method: 'POST',
        body: { refresh_token: refreshToken },
      });
      return parseGrant(body);
    },
    async logout(accessToken) {
      await request('/v1/session/logout', { method: 'POST', bearer: accessToken });
    },
    async listTenants(accessToken) {
      const { body } = await request('/v1/tenants', { method: 'GET', bearer: accessToken });
      // §6: list answers are wrapped (`{"tenants": [...]}`), never a bare array.
      if (!isObject(body) || !Array.isArray(body.tenants)) {
        throw new AccountNetworkError('The account service sent no tenant list.');
      }
      return body.tenants.flatMap((entry) => {
        const tenant = parseTenant(entry);
        return tenant ? [tenant] : [];
      });
    },
    async mintTenantToken(accessToken, tenantId) {
      const { body } = await request(`/v1/tenants/${encodeURIComponent(tenantId)}/token`, {
        method: 'POST',
        bearer: accessToken,
      });
      const token = isObject(body) ? str(body.access_token) : null;
      const expiresAt = isObject(body) ? Date.parse(str(body.expires_at) ?? '') : Number.NaN;
      const tenant = isObject(body) ? parseTenant(body.tenant) : null;
      if (!token || Number.isNaN(expiresAt) || !tenant) {
        throw new AccountNetworkError('The account service sent an incomplete tenant token.');
      }
      return { token, expiresAt, tenant };
    },
  };
}
