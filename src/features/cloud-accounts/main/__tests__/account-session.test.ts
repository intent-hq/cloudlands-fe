import { describe, expect, it } from 'vitest';
import { createAccountSession, SignedOutError } from '../account-session';
import { AccountNetworkError } from '../account-api';
import { EncryptionUnavailableError } from '../refresh-token-store';
import { apiError, deferred, FakeApi, grant, MemoryStore, NOW, USER } from './fakes';

async function signedIn(opts: { accessLifetimeMs?: number } = {}) {
  const api = new FakeApi();
  const store = new MemoryStore();
  let now = NOW;
  const session = createAccountSession({ api, store, now: () => now });
  await session.completeSignIn(grant(1, opts.accessLifetimeMs));
  store.events = [];
  return { api, store, session, advance: (ms: number) => (now += ms) };
}

describe('account session refresh', () => {
  it('sends one refresh request for two concurrent callers and gives both the new token', async () => {
    const { api, session, advance } = await signedIn();
    advance(15 * 60_000);
    const answer = deferred<ReturnType<typeof grant>>();
    api.refreshImpl = () => answer.promise;

    const first = session.getAccessToken();
    const second = session.getAccessToken();
    answer.resolve(grant(2));

    await expect(Promise.all([first, second])).resolves.toEqual(['access-2', 'access-2']);
    expect(api.refreshCalls).toEqual(['refresh-1']);
  });

  it('refreshes after the held access token is discarded for a 401, and only that token', async () => {
    const { api, session } = await signedIn();
    session.discardAccessToken('some-other-token');
    await expect(session.getAccessToken()).resolves.toBe('access-1');
    session.discardAccessToken('access-1');
    await expect(session.getAccessToken()).resolves.toBe('access-2');
    expect(api.refreshCalls).toEqual(['refresh-1']);
  });

  it('reuses a held access token with more than a minute left', async () => {
    const { api, session, advance } = await signedIn();
    advance(10 * 60_000);
    await expect(session.getAccessToken()).resolves.toBe('access-1');
    expect(api.refreshCalls).toEqual([]);
  });

  it('refreshes when the held access token has under a minute left, then uses the new refresh token', async () => {
    const { api, session, advance } = await signedIn();
    advance(14 * 60_000 + 30_000);
    await expect(session.getAccessToken()).resolves.toBe('access-2');
    advance(15 * 60_000);
    api.refreshImpl = async () => grant(3);
    await expect(session.getAccessToken()).resolves.toBe('access-3');
    expect(api.refreshCalls).toEqual(['refresh-1', 'refresh-2']);
  });

  it('stores the rotated refresh token before it hands out the new access token', async () => {
    const { store, session, advance } = await signedIn();
    advance(15 * 60_000);
    const write = deferred<void>();
    store.saveImpl = () => write.promise;
    let handedOut = false;
    const token = session.getAccessToken().then((value) => {
      handedOut = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.events).toEqual(['save:refresh-2']);
    expect(handedOut).toBe(false);
    write.resolve();
    await expect(token).resolves.toBe('access-2');
    expect(store.saved?.refreshToken).toBe('refresh-2');
  });

  it('signs out when the rotated refresh token cannot be stored', async () => {
    const { api, store, session, advance } = await signedIn();
    advance(15 * 60_000);
    store.saveImpl = async () => {
      throw new EncryptionUnavailableError();
    };
    await expect(session.getAccessToken()).rejects.toBeInstanceOf(SignedOutError);
    expect(session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'encryption-unavailable' },
    });
    // The rotated session cannot be kept here, so it is revoked on the server.
    expect(api.logoutCalls).toEqual(['access-2']);
  });

  it.each([
    [400, 'invalid_grant', { kind: 'session-ended' }],
    [400, 'refresh_reused', { kind: 'session-ended' }],
    [401, 'invalid_token', { kind: 'session-ended' }],
    [403, 'account_disabled', { kind: 'account-disabled' }],
  ])('a refresh answered %i %s ends the session and deletes it', async (status, code, problem) => {
    const { api, store, session, advance } = await signedIn();
    advance(15 * 60_000);
    api.refreshImpl = async () => {
      throw apiError(status, code);
    };
    await expect(session.getAccessToken()).rejects.toBeInstanceOf(SignedOutError);
    expect(session.getState()).toEqual({ status: 'signed-out', problem });
    expect(store.saved).toBeNull();
    await expect(session.getAccessToken()).rejects.toBeInstanceOf(SignedOutError);
    expect(api.refreshCalls).toHaveLength(1);
  });

  it.each([
    [429, 'rate_limited'],
    [400, 'invalid_request'],
    [500, 'server_error'],
  ])('keeps the session on a non-terminal %i %s refresh answer', async (status, code) => {
    const { api, store, session, advance } = await signedIn();
    advance(15 * 60_000);
    api.refreshImpl = async () => {
      throw apiError(status, code);
    };
    await expect(session.getAccessToken()).rejects.toMatchObject({ code });
    expect(session.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(store.saved?.refreshToken).toBe('refresh-1');
  });

  it('signs out without a current access token by refreshing once, then logging out', async () => {
    const { api, session, advance } = await signedIn();
    advance(15 * 60_000);
    await session.signOut();
    expect(api.refreshCalls).toEqual(['refresh-1']);
    expect(api.logoutCalls).toEqual(['access-2']);
  });

  it('keeps the session when the account service is unreachable', async () => {
    const { api, store, session, advance } = await signedIn();
    advance(15 * 60_000);
    api.refreshImpl = async () => {
      throw new AccountNetworkError('offline');
    };
    await expect(session.getAccessToken()).rejects.toBeInstanceOf(AccountNetworkError);
    expect(session.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(store.saved?.refreshToken).toBe('refresh-1');
    api.refreshImpl = async () => grant(2);
    await expect(session.getAccessToken()).resolves.toBe('access-2');
  });

  it('sign-out waits for an in-flight refresh, then revokes with its token and deletes the session', async () => {
    const { api, store, session, advance } = await signedIn();
    advance(15 * 60_000);
    const answer = deferred<ReturnType<typeof grant>>();
    api.refreshImpl = () => answer.promise;
    const pending = session.getAccessToken();
    const signOut = session.signOut();
    answer.resolve(grant(2));
    await signOut;
    await pending.catch(() => {});
    expect(store.saved).toBeNull();
    expect(session.getState()).toEqual({ status: 'signed-out', problem: null });
    // Sign-out revoked the session with the token the shared refresh produced.
    expect(api.logoutCalls).toEqual(['access-2']);
  });
});

describe('account session lifecycle', () => {
  it('restores a stored session at start without a network call', async () => {
    const api = new FakeApi();
    const store = new MemoryStore();
    store.saved = {
      refreshToken: 'refresh-9',
      sessionId: 'sid-9',
      refreshExpiresAt: '2027-01-19T11:00:00Z',
      user: USER,
    };
    const session = createAccountSession({ api, store, now: () => NOW });
    await session.init();
    expect(session.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(api.refreshCalls).toEqual([]);
    await expect(session.getAccessToken()).resolves.toBe('access-2');
    expect(api.refreshCalls).toEqual(['refresh-9']);
  });

  it('signs out with the held access token and deletes the stored session', async () => {
    const { api, store, session } = await signedIn();
    await session.signOut();
    expect(api.logoutCalls).toEqual(['access-1']);
    expect(store.events).toEqual(['clear']);
    expect(session.getState()).toEqual({ status: 'signed-out', problem: null });
  });

  it('allows one sign-in at a time and only from signed out', async () => {
    const { session } = await signedIn();
    expect(session.beginSignIn('github')).toBe(false);
    await session.signOut();
    expect(session.beginSignIn('google')).toBe(true);
    expect(session.beginSignIn('github')).toBe(false);
    session.failSignIn({ kind: 'timed-out' });
    expect(session.getState()).toEqual({ status: 'signed-out', problem: { kind: 'timed-out' } });
  });

  it('revokes a sign-in it cannot store', async () => {
    const api = new FakeApi();
    const store = new MemoryStore();
    store.saveImpl = async () => {
      throw new EncryptionUnavailableError();
    };
    const session = createAccountSession({ api, store, now: () => NOW });
    session.beginSignIn('github');
    await session.completeSignIn(grant(1));
    expect(session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'encryption-unavailable' },
    });
    expect(api.logoutCalls).toEqual(['access-1']);
  });

  it('keeps a newer sign-in when a cancelled one finishes storing later', async () => {
    const api = new FakeApi();
    const store = new MemoryStore();
    const session = createAccountSession({ api, store, now: () => NOW });
    const firstSave = deferred<void>();
    store.saveImpl = (saved) =>
      saved.refreshToken === 'refresh-1' ? firstSave.promise : Promise.resolve();

    session.beginSignIn('github');
    const first = session.completeSignIn(grant(1));
    session.cancelSignIn();
    expect(session.getState()).toEqual({ status: 'signed-out', problem: null });

    session.beginSignIn('github');
    const second = session.completeSignIn(grant(2));
    firstSave.resolve();
    await Promise.all([first, second]);

    expect(session.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(store.saved?.refreshToken).toBe('refresh-2');
    expect(store.events).not.toContain('clear');
    expect(api.logoutCalls).toEqual(['access-1']);
  });
});
