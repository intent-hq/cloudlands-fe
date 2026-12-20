/**
 * Intent account sign-in: system browser + loopback redirect + PKCE
 * (RFC 8252, docs/protocol/cloud-accounts.md §3).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { CloudAccountProblem, CloudAccountProvider } from '$shared/types/cloud-account';
import {
  startLoopbackCallbackServer,
  type LoopbackCallbackServer,
} from '../../../main/oauth-loopback';
import { AccountApiError, type AccountApi, type TokenGrant } from './account-api';
import type { AccountSession } from './account-session';

/** As long as the account API keeps a pending sign-in (10 minutes). */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1_000;

class CallbackRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CallbackRefusedError';
  }
}

class SignInTimedOutError extends Error {
  constructor() {
    super('Sign-in timed out.');
    this.name = 'SignInTimedOutError';
  }
}

class SignInCancelledError extends Error {
  constructor() {
    super('Sign-in cancelled.');
    this.name = 'SignInCancelledError';
  }
}

function base64Url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

/** @internal */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function isProvider(value: string | null): value is CloudAccountProvider {
  return value === 'github' || value === 'google';
}

/** The problem a failed sign-in shows; null for a plain cancel. */
function problemFor(error: unknown): CloudAccountProblem | null {
  if (error instanceof SignInCancelledError) return null;
  if (error instanceof SignInTimedOutError) return { kind: 'timed-out' };
  if (error instanceof CallbackRefusedError) return { kind: 'callback-refused' };
  if (error instanceof AccountApiError) {
    switch (error.code) {
      case 'access_denied':
        return null;
      case 'link_required':
        return { kind: 'link-required', existingProvider: null };
      case 'email_in_use':
        return { kind: 'email-in-use' };
      case 'account_disabled':
        return { kind: 'account-disabled' };
      default:
        return { kind: 'unavailable' };
    }
  }
  return { kind: 'unavailable' };
}

export interface CloudSignInDeps {
  api: AccountApi;
  session: AccountSession;
  openExternal(url: string): Promise<void>;
  encryptionAvailable(): boolean;
  deviceName: string;
  messages: { success: string; failure: string };
  timeoutMs?: number;
  onError?: (message: string, error: unknown) => void;
}

export interface CloudSignIn {
  /** Runs one sign-in to the end; resolves when it succeeded, failed or was cancelled. */
  signIn(provider: CloudAccountProvider): Promise<void>;
  /** Ends the running sign-in, if any. */
  cancel(): void;
}

export function createCloudSignIn(deps: CloudSignInDeps): CloudSignIn {
  let active: { cancel(): void } | null = null;

  async function run(provider: CloudAccountProvider): Promise<void> {
    if (!deps.encryptionAvailable()) {
      if (deps.session.beginSignIn(provider)) {
        deps.session.failSignIn({ kind: 'encryption-unavailable' });
      }
      return;
    }
    if (!deps.session.beginSignIn(provider)) return;

    const verifier = base64Url(randomBytes(32));
    const state = base64Url(randomBytes(16));
    let grant: TokenGrant | undefined;
    let linkProvider: CloudAccountProvider | null = null;
    let cancelled = false;
    let server: LoopbackCallbackServer | undefined;
    let rejectCancel!: (error: Error) => void;
    const cancelledPromise = new Promise<never>((_, reject) => {
      rejectCancel = reject;
    });
    cancelledPromise.catch(() => {});
    const attempt = {
      cancel() {
        cancelled = true;
        deps.session.cancelSignIn();
        server?.close();
        rejectCancel(new SignInCancelledError());
      },
    };
    active = attempt;

    try {
      server = await startLoopbackCallbackServer(
        async (params) => {
          // Only the browser this attempt opened knows `state`.
          if (params.get('state') !== state) {
            throw new CallbackRefusedError('The sign-in callback did not match this attempt.');
          }
          const error = params.get('error');
          if (error && params.has('code')) {
            throw new CallbackRefusedError(
              'The sign-in callback carried both a code and an error.',
            );
          }
          if (error) {
            const existing = params.get('existing_provider');
            if (isProvider(existing)) linkProvider = existing;
            throw new AccountApiError(400, error, params.get('error_description') ?? '');
          }
          const code = params.get('code');
          if (!code) throw new CallbackRefusedError('The sign-in callback had no code.');
          const exchanged = await deps.api.exchangeCode(code, verifier);
          if (cancelled) {
            // The server made a session the user no longer wants.
            void deps.api.logout(exchanged.accessToken).catch(() => {});
            throw new SignInCancelledError();
          }
          grant = exchanged;
        },
        {
          successMessage: deps.messages.success,
          failureMessage: deps.messages.failure,
          timeoutMs: deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
          timeoutError: () => new SignInTimedOutError(),
        },
      );
      // Cancelled while the listener was starting: do not open the browser.
      if (cancelled) throw new SignInCancelledError();
      const redirectUri = `http://127.0.0.1:${server.port}/callback`;
      const url = deps.api.startUrl(provider, {
        codeChallenge: pkceChallenge(verifier),
        state,
        redirectUri,
        deviceName: deps.deviceName,
      });
      await Promise.race([deps.openExternal(url), cancelledPromise]);
      await Promise.race([server.completion, cancelledPromise]);
      if (cancelled || !grant) throw new SignInCancelledError();
      await deps.session.completeSignIn(grant);
    } catch (error) {
      const problem = problemFor(error);
      if (problem?.kind === 'link-required') problem.existingProvider = linkProvider;
      if (problem && problem.kind === 'unavailable') {
        deps.onError?.('Intent account sign-in failed', error);
      }
      deps.session.failSignIn(problem);
    } finally {
      server?.close();
      if (active === attempt) active = null;
    }
  }

  return {
    signIn: run,
    cancel() {
      active?.cancel();
    },
  };
}
