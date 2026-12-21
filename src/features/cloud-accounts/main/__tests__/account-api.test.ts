import { describe, expect, it } from 'vitest';
import {
  AccountApiError,
  AccountNetworkError,
  createAccountApi,
  resolveAccountsBaseUrl,
} from '../account-api';

const GRANT_WIRE = {
  refresh_token: 'refresh-2',
  session_id: 'sid-1',
  refresh_expires_at: '2027-01-19T11:00:00Z',
  access_token: 'eyJ.access',
  access_token_expires_at: '2026-12-20T11:15:00Z',
  token_type: 'Bearer',
  user: {
    id: '01JFUSER',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    primary_email: 'ada@example.com',
    identities: [
      {
        provider: 'github',
        login: 'ada',
        email: 'ada@example.com',
        email_verified: true,
        linked_at: '2026-12-20T11:00:00Z',
      },
    ],
  },
};

function recordingFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

describe('account API client', () => {
  it('builds the documented start URL', () => {
    const api = createAccountApi({ baseUrl: 'https://accounts.test/' });
    const url = new URL(
      api.startUrl('github', {
        codeChallenge: 'chal',
        state: 'st',
        redirectUri: 'http://127.0.0.1:5000/callback',
        deviceName: 'ada-mac',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.test/v1/auth/github/start');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      code_challenge: 'chal',
      code_challenge_method: 'S256',
      state: 'st',
      redirect_uri: 'http://127.0.0.1:5000/callback',
      device_name: 'ada-mac',
    });
  });

  it('exchanges a code with {code, code_verifier} and parses the grant', async () => {
    const { calls, fetch } = recordingFetch(200, GRANT_WIRE);
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    const grant = await api.exchangeCode('one-time', 'verifier');
    expect(calls[0].url).toBe('https://accounts.test/v1/auth/token');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      code: 'one-time',
      code_verifier: 'verifier',
    });
    expect(grant).toEqual({
      refreshToken: 'refresh-2',
      sessionId: 'sid-1',
      refreshExpiresAt: '2027-01-19T11:00:00Z',
      accessToken: 'eyJ.access',
      accessTokenExpiresAt: '2026-12-20T11:15:00Z',
      user: {
        id: '01JFUSER',
        displayName: 'Ada Lovelace',
        avatarUrl: null,
        primaryEmail: 'ada@example.com',
        identities: [{ provider: 'github', login: 'ada', email: 'ada@example.com' }],
      },
    });
  });

  it('sends the refresh token only in the refresh body, never as a header', async () => {
    const { calls, fetch } = recordingFetch(200, GRANT_WIRE);
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    await api.refresh('refresh-1');
    expect(calls[0].url).toBe('https://accounts.test/v1/session/refresh');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ refresh_token: 'refresh-1' });
    expect(calls[0].init.headers).not.toHaveProperty('Authorization');
  });

  it('logs out with the account access token as bearer', async () => {
    const { calls, fetch } = recordingFetch(204, undefined);
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    await api.logout('eyJ.access');
    expect(calls[0].url).toBe('https://accounts.test/v1/session/logout');
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer eyJ.access' });
    expect(calls[0].init.body).toBeUndefined();
  });

  it('turns an error body into its stable code', async () => {
    const { fetch } = recordingFetch(400, {
      error: 'refresh_reused',
      error_description: 'refresh token reused; the session is revoked',
    });
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    const error = await api.refresh('old').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccountApiError);
    expect(error).toMatchObject({ status: 400, code: 'refresh_reused' });
  });

  it('treats a 5xx without the error shape and an incomplete grant as network failures', async () => {
    const bad = createAccountApi({
      baseUrl: 'https://accounts.test',
      fetch: recordingFetch(502, undefined).fetch,
    });
    await expect(bad.refresh('r')).rejects.toBeInstanceOf(AccountNetworkError);
    const partial = createAccountApi({
      baseUrl: 'https://accounts.test',
      fetch: recordingFetch(200, { ...GRANT_WIRE, access_token: undefined }).fetch,
    });
    await expect(partial.refresh('r')).rejects.toBeInstanceOf(AccountNetworkError);
  });

  it('lists tenants from the wrapped answer and skips malformed entries', async () => {
    const { calls, fetch } = recordingFetch(200, {
      tenants: [
        {
          id: 'tabc',
          org_id: 'o1',
          name: 'Acme',
          status: 'active',
          host: 'tabc.cloud.intentapp.dev',
          role: 'admin',
        },
        { id: 'tbad', name: 'No host', status: 'active', role: 'member' },
        {
          id: 'tx',
          org_id: 'o1',
          name: 'X',
          status: 'weird',
          host: 'tx.cloud.intentapp.dev',
          role: 'member',
        },
      ],
    });
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    const tenants = await api.listTenants('eyJ.access');
    expect(calls[0].url).toBe('https://accounts.test/v1/tenants');
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer eyJ.access' });
    expect(tenants).toEqual([
      {
        id: 'tabc',
        orgId: 'o1',
        name: 'Acme',
        status: 'active',
        host: 'tabc.cloud.intentapp.dev',
        role: 'admin',
      },
    ]);
  });

  it('refuses a bare array where the wrapped tenant list belongs', async () => {
    const api = createAccountApi({
      baseUrl: 'https://accounts.test',
      fetch: recordingFetch(200, []).fetch,
    });
    await expect(api.listTenants('a')).rejects.toBeInstanceOf(AccountNetworkError);
  });

  it('mints a tenant token with the account bearer', async () => {
    const { calls, fetch } = recordingFetch(200, {
      access_token: 'eyJ.tenant',
      expires_at: '2026-12-21T11:00:00Z',
      tenant: {
        id: 'tabc',
        org_id: 'o1',
        name: 'Acme',
        status: 'active',
        host: 'tabc.cloud.intentapp.dev',
        role: 'member',
      },
    });
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    const minted = await api.mintTenantToken('eyJ.access', 'tabc');
    expect(calls[0].url).toBe('https://accounts.test/v1/tenants/tabc/token');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer eyJ.access' });
    expect(minted).toEqual({
      token: 'eyJ.tenant',
      expiresAt: Date.parse('2026-12-21T11:00:00Z'),
      tenant: expect.objectContaining({ id: 'tabc', role: 'member' }),
    });
  });

  it('escapes the tenant id in the mint path', async () => {
    const { calls, fetch } = recordingFetch(403, { error: 'forbidden', error_description: '' });
    const api = createAccountApi({ baseUrl: 'https://accounts.test', fetch });
    await expect(api.mintTenantToken('a', '../me')).rejects.toMatchObject({ code: 'forbidden' });
    expect(calls[0].url).toBe('https://accounts.test/v1/tenants/..%2Fme/token');
  });

  it('reads INTENT_ACCOUNTS_URL for development', () => {
    expect(resolveAccountsBaseUrl({})).toBe('https://accounts.intentapp.dev');
    expect(resolveAccountsBaseUrl({ INTENT_ACCOUNTS_URL: 'http://127.0.0.1:8080/' })).toBe(
      'http://127.0.0.1:8080',
    );
  });
});
