/**
 * The Intent account session, owned by the Electron main process.
 *
 * Refresh rotation is strict on the server (docs/protocol/cloud-accounts.md
 * §5): a rotated refresh token presented again revokes the whole session. So
 * this module
 *  - runs at most one refresh at a time for the whole app (every window and
 *    caller shares the in-flight promise),
 *  - writes the new refresh token to disk before it hands out the new access
 *    token, and signs out if that write fails,
 *  - ignores the result of a refresh that finishes after the session ended
 *    (a newer `generation`), so it can never bring back a session. Today no
 *    path ends a session during a refresh without waiting for it (sign-out
 *    shares the in-flight refresh), so these checks are a guard for later
 *    callers rather than a reachable race,
 *  - drops a sign-in cancelled while its session was being stored: the saved
 *    copy is deleted and the server session revoked.
 */
import type {
  CloudAccountProblem,
  CloudAccountProvider,
  CloudAccountState,
} from '$shared/types/cloud-account';
import { AccountApiError, type AccountApi, type TokenGrant } from './account-api';
import { EncryptionUnavailableError, type RefreshTokenStore } from './refresh-token-store';

/** Mint a new account access token when the held one has less than this left. */
const ACCESS_TOKEN_MIN_REMAINING_MS = 60_000;

/** Refresh answers after which the stored session is dead. */
const TERMINAL_REFRESH_CODES = new Set([
  'invalid_grant',
  'refresh_reused',
  'invalid_token',
  'account_disabled',
]);

/** @internal */
export class SignedOutError extends Error {
  constructor() {
    super('Not signed in to an Intent account.');
    this.name = 'SignedOutError';
  }
}

interface LiveSession {
  refreshToken: string;
  sessionId: string;
  refreshExpiresAt: string;
  access: { token: string; expiresAt: number } | null;
}

export interface AccountSession {
  /** Load the stored session; no network. */
  init(): Promise<void>;
  getState(): CloudAccountState;
  subscribe(listener: (state: CloudAccountState) => void): () => void;
  /**
   * A current account access token, refreshing at most once at a time.
   * Rejects with {@link SignedOutError} when there is no session (or the
   * refresh ended it), and with the network error when the service is
   * unreachable (the session is kept).
   */
  getAccessToken(): Promise<string>;
  /**
   * The account API answered `401 invalid_token` for `token`: forget it so
   * the next {@link getAccessToken} refreshes (§5 rule 3). A newer token is kept.
   */
  discardAccessToken(token: string): void;
  /** Moves from `signed-out` to `signing-in`; false in any other state. */
  beginSignIn(provider: CloudAccountProvider): boolean;
  /** Stores a sign-in grant, then moves to `signed-in`. */
  completeSignIn(grant: TokenGrant): Promise<void>;
  /** Ends a sign-in attempt without a session. */
  failSignIn(problem: CloudAccountProblem | null): void;
  /**
   * The user cancelled the sign-in (or turned the Labs switch off): signed out
   * now, and a {@link completeSignIn} still storing its grant drops it.
   */
  cancelSignIn(): void;
  /** Revokes the session on the server when possible and deletes it here. */
  signOut(): Promise<void>;
}

export function createAccountSession(deps: {
  api: AccountApi;
  store: RefreshTokenStore;
  now?: () => number;
  onError?: (message: string, error: unknown) => void;
}): AccountSession {
  const { api, store } = deps;
  const now = deps.now ?? Date.now;
  const report = deps.onError ?? (() => {});
  const listeners = new Set<(state: CloudAccountState) => void>();

  let state: CloudAccountState = { status: 'signed-out', problem: null };
  let live: LiveSession | null = null;
  /** Bumped whenever the session is replaced or ended. */
  let generation = 0;
  let refreshing: Promise<string> | null = null;
  /** The generation of the latest completeSignIn; only it may delete what it saved. */
  let lastCompletion = 0;

  function setState(next: CloudAccountState): void {
    state = next;
    for (const listener of listeners) {
      try {
        listener(next);
      } catch (error) {
        report('cloud account listener failed', error);
      }
    }
  }

  async function endSession(problem: CloudAccountProblem | null): Promise<void> {
    generation += 1;
    live = null;
    refreshing = null;
    setState({ status: 'signed-out', problem });
    try {
      await store.clear();
    } catch (error) {
      report('could not delete the stored Intent account session', error);
    }
  }

  function accessValid(session: LiveSession): boolean {
    return (
      session.access !== null && session.access.expiresAt - now() > ACCESS_TOKEN_MIN_REMAINING_MS
    );
  }

  async function refreshOnce(session: LiveSession, startedIn: number): Promise<string> {
    let grant: TokenGrant;
    try {
      grant = await api.refresh(session.refreshToken);
    } catch (error) {
      if (startedIn !== generation) throw new SignedOutError();
      if (error instanceof AccountApiError && TERMINAL_REFRESH_CODES.has(error.code)) {
        await endSession(
          error.code === 'account_disabled'
            ? { kind: 'account-disabled' }
            : { kind: 'session-ended' },
        );
        throw new SignedOutError();
      }
      throw error;
    }
    // Signed out (or in again) while this ran: drop the answer, never store it.
    if (startedIn !== generation) throw new SignedOutError();
    try {
      await store.save({
        refreshToken: grant.refreshToken,
        sessionId: grant.sessionId,
        refreshExpiresAt: grant.refreshExpiresAt,
        user: grant.user,
      });
    } catch (error) {
      // The old token is spent and the new one cannot be kept: revoke the session.
      void api.logout(grant.accessToken).catch(() => {});
      if (startedIn === generation) {
        report('could not store the rotated Intent account token', error);
        // The old token is spent and the new one is not durable: signed out.
        await endSession(
          error instanceof EncryptionUnavailableError
            ? { kind: 'encryption-unavailable' }
            : { kind: 'session-ended' },
        );
      }
      throw new SignedOutError();
    }
    if (startedIn !== generation) throw new SignedOutError();
    live = {
      refreshToken: grant.refreshToken,
      sessionId: grant.sessionId,
      refreshExpiresAt: grant.refreshExpiresAt,
      access: { token: grant.accessToken, expiresAt: Date.parse(grant.accessTokenExpiresAt) },
    };
    setState({ status: 'signed-in', user: grant.user });
    return grant.accessToken;
  }

  const session: AccountSession = {
    async init() {
      const stored = await store.load();
      if (!stored) return;
      if (live || state.status !== 'signed-out') return;
      live = { ...stored, access: null };
      setState({ status: 'signed-in', user: stored.user });
    },

    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getAccessToken() {
      const current = live;
      if (!current) return Promise.reject(new SignedOutError());
      if (accessValid(current) && current.access) return Promise.resolve(current.access.token);
      if (refreshing) return refreshing;
      const startedIn = generation;
      const run = refreshOnce(current, startedIn).finally(() => {
        if (refreshing === run) refreshing = null;
      });
      refreshing = run;
      return run;
    },

    discardAccessToken(token) {
      if (live?.access?.token === token) live = { ...live, access: null };
    },

    beginSignIn(provider) {
      // One account per install: sign out before signing in again.
      if (state.status !== 'signed-out') return false;
      setState({ status: 'signing-in', provider });
      return true;
    },

    async completeSignIn(grant) {
      generation += 1;
      const mine = generation;
      lastCompletion = mine;
      refreshing = null;
      try {
        await store.save({
          refreshToken: grant.refreshToken,
          sessionId: grant.sessionId,
          refreshExpiresAt: grant.refreshExpiresAt,
          user: grant.user,
        });
      } catch (error) {
        report('could not store the Intent account session', error);
        // Revoke the session the server just made; nothing here can use it.
        void api.logout(grant.accessToken).catch(() => {});
        if (mine === generation) {
          await endSession(
            error instanceof EncryptionUnavailableError
              ? { kind: 'encryption-unavailable' }
              : { kind: 'unavailable' },
          );
        }
        return;
      }
      if (mine !== generation) {
        // Cancelled while it was being stored: the user does not want it.
        void api.logout(grant.accessToken).catch(() => {});
        if (lastCompletion === mine) {
          try {
            await store.clear();
          } catch (error) {
            report('could not delete a cancelled Intent account sign-in', error);
          }
        }
        return;
      }
      live = {
        refreshToken: grant.refreshToken,
        sessionId: grant.sessionId,
        refreshExpiresAt: grant.refreshExpiresAt,
        access: { token: grant.accessToken, expiresAt: Date.parse(grant.accessTokenExpiresAt) },
      };
      setState({ status: 'signed-in', user: grant.user });
    },

    failSignIn(problem) {
      if (state.status !== 'signing-in') return;
      setState({ status: 'signed-out', problem });
    },

    cancelSignIn() {
      if (state.status !== 'signing-in') return;
      generation += 1;
      setState({ status: 'signed-out', problem: null });
    },

    async signOut() {
      let token: string | null = null;
      if (live) {
        try {
          token = await session.getAccessToken();
        } catch {
          token = null;
        }
      }
      await endSession(null);
      if (token) {
        try {
          await api.logout(token);
        } catch (error) {
          report('Intent account sign-out did not reach the server', error);
        }
      }
    },
  };
  return session;
}
