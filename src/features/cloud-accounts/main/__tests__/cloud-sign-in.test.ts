import { describe, expect, it } from 'vitest';
import { createAccountSession } from '../account-session';
import { createCloudSignIn, pkceChallenge } from '../cloud-sign-in';
import { deferred, FakeApi, MemoryStore, NOW, USER } from './fakes';

function setup(options: { encryptionAvailable?: boolean } = {}) {
  const api = new FakeApi();
  const store = new MemoryStore();
  const session = createAccountSession({ api, store, now: () => NOW });
  const opened: string[] = [];
  let onOpen: (url: URL) => void = () => {};
  const signIn = createCloudSignIn({
    api,
    session,
    openExternal: async (url) => {
      opened.push(url);
      onOpen(new URL(url));
    },
    encryptionAvailable: () => options.encryptionAvailable ?? true,
    deviceName: 'test-host',
    messages: { success: 'ok', failure: 'failed' },
    timeoutMs: 5_000,
  });
  return {
    api,
    store,
    session,
    signIn,
    opened,
    /** What the "browser" does once the start URL opens. */
    browser(fn: (start: URL) => void) {
      onOpen = fn;
    },
  };
}

async function hit(redirectUri: string, query: Record<string, string>) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url);
  return { status: response.status, text: await response.text() };
}

describe('cloud sign-in', () => {
  it('runs loopback PKCE and stores the session', async () => {
    const t = setup();
    const answers: Array<Promise<{ status: number }>> = [];
    t.browser((start) => {
      const redirect = start.searchParams.get('redirect_uri')!;
      answers.push(hit(redirect, { code: 'one-time', state: start.searchParams.get('state')! }));
    });
    await t.signIn.signIn('github');

    const start = new URL(t.opened[0]);
    expect(start.pathname).toBe('/v1/auth/github/start');
    expect(start.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(t.api.exchangeCalls).toHaveLength(1);
    expect(t.api.exchangeCalls[0].code).toBe('one-time');
    expect(pkceChallenge(t.api.exchangeCalls[0].verifier)).toBe(
      start.searchParams.get('code_challenge'),
    );
    await expect(answers[0]).resolves.toMatchObject({ status: 200 });
    expect(t.session.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(t.store.saved?.refreshToken).toBe('refresh-1');
  });

  it('refuses a callback with the wrong state and exchanges nothing', async () => {
    const t = setup();
    const answers: Array<Promise<{ status: number }>> = [];
    t.browser((start) => {
      answers.push(
        hit(start.searchParams.get('redirect_uri')!, { code: 'stolen', state: 'not-the-state' }),
      );
    });
    await t.signIn.signIn('github');

    await expect(answers[0]).resolves.toMatchObject({ status: 400 });
    expect(t.api.exchangeCalls).toEqual([]);
    expect(t.store.saved).toBeNull();
    expect(t.session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'callback-refused' },
    });
  });

  it('refuses a callback that carries both a code and an error', async () => {
    const t = setup();
    t.browser((start) => {
      void hit(start.searchParams.get('redirect_uri')!, {
        code: 'one-time',
        error: 'access_denied',
        state: start.searchParams.get('state')!,
      });
    });
    await t.signIn.signIn('github');
    expect(t.api.exchangeCalls).toEqual([]);
    expect(t.session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'callback-refused' },
    });
  });

  it('refuses a callback with neither code nor error', async () => {
    const t = setup();
    t.browser((start) => {
      void hit(start.searchParams.get('redirect_uri')!, {
        state: start.searchParams.get('state')!,
      });
    });
    await t.signIn.signIn('google');
    expect(t.api.exchangeCalls).toEqual([]);
    expect(t.session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'callback-refused' },
    });
  });

  it.each([
    [{ error: 'email_in_use' }, { kind: 'email-in-use' }],
    [
      { error: 'link_required', existing_provider: 'github' },
      { kind: 'link-required', existingProvider: 'github' },
    ],
    [{ error: 'account_disabled' }, { kind: 'account-disabled' }],
    [{ error: 'provider_error' }, { kind: 'unavailable' }],
    [{ error: 'access_denied' }, null],
  ])('maps the callback error %j to %j', async (query, problem) => {
    const t = setup();
    t.browser((start) => {
      void hit(start.searchParams.get('redirect_uri')!, {
        ...query,
        state: start.searchParams.get('state')!,
      });
    });
    await t.signIn.signIn('google');
    expect(t.api.exchangeCalls).toEqual([]);
    expect(t.session.getState()).toEqual({ status: 'signed-out', problem });
  });

  it('does not start when secure storage is unavailable', async () => {
    const t = setup({ encryptionAvailable: false });
    await t.signIn.signIn('github');
    expect(t.opened).toEqual([]);
    expect(t.session.getState()).toEqual({
      status: 'signed-out',
      problem: { kind: 'encryption-unavailable' },
    });
  });

  it('cancel ends the attempt and closes the listener', async () => {
    const t = setup();
    let redirect = '';
    t.browser((start) => {
      redirect = start.searchParams.get('redirect_uri')!;
    });
    const running = t.signIn.signIn('github');
    await new Promise((resolve) => setTimeout(resolve, 20));
    t.signIn.cancel();
    await running;
    expect(t.session.getState()).toEqual({ status: 'signed-out', problem: null });
    await expect(fetch(redirect)).rejects.toThrow();
  });

  it('drops a sign-in cancelled while its session is being stored', async () => {
    const t = setup();
    const saving = deferred<void>();
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => (saveStarted = resolve));
    t.store.saveImpl = () => {
      saveStarted();
      return saving.promise;
    };
    t.browser((start) => {
      void hit(start.searchParams.get('redirect_uri')!, {
        code: 'one-time',
        state: start.searchParams.get('state')!,
      });
    });
    const running = t.signIn.signIn('github');
    await started;
    t.signIn.cancel();
    expect(t.session.getState()).toEqual({ status: 'signed-out', problem: null });
    saving.resolve();
    await running;

    expect(t.session.getState()).toEqual({ status: 'signed-out', problem: null });
    expect(t.store.saved).toBeNull();
    expect(t.store.events).toEqual(['save:refresh-1', 'clear']);
    // The server session the exchange created is revoked.
    expect(t.api.logoutCalls).toEqual(['access-1']);
  });

  it('does not open the browser when cancelled while the listener starts', async () => {
    const t = setup();
    const running = t.signIn.signIn('github');
    t.signIn.cancel();
    await running;
    expect(t.opened).toEqual([]);
    expect(t.api.exchangeCalls).toEqual([]);
    expect(t.session.getState()).toEqual({ status: 'signed-out', problem: null });
  });
});
