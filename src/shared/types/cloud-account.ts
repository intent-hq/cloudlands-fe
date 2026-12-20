/**
 * Intent account (cloud sign-in) state shared by main and renderer.
 *
 * Main owns the session (docs/protocol/cloud-accounts.md §8); renderers only
 * see this snapshot, never a token.
 */

export type CloudAccountProvider = 'github' | 'google';

interface CloudAccountIdentity {
  provider: CloudAccountProvider;
  login: string | null;
  email: string | null;
}

export interface CloudAccountUser {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  primaryEmail: string | null;
  identities: CloudAccountIdentity[];
}

/**
 * Why the last sign-in or session ended badly. `null` after a normal
 * sign-out or a cancelled sign-in.
 */
export type CloudAccountProblem =
  /** The session ended on the server (rotated token reused, revoked, expired). */
  | { kind: 'session-ended' }
  | { kind: 'account-disabled' }
  /** The email belongs to a user who signs in with `existingProvider`. */
  | { kind: 'link-required'; existingProvider: CloudAccountProvider | null }
  /** The email belongs to another account; only support can fix it. */
  | { kind: 'email-in-use' }
  /** This computer cannot encrypt the stored token (Electron safeStorage). */
  | { kind: 'encryption-unavailable' }
  /** The browser returned to the app without a matching sign-in. */
  | { kind: 'callback-refused' }
  | { kind: 'timed-out' }
  /** Network, provider or server failure; try again later. */
  | { kind: 'unavailable' };

export type CloudAccountState =
  | { status: 'signed-out'; problem: CloudAccountProblem | null }
  | { status: 'signing-in'; provider: CloudAccountProvider }
  | { status: 'signed-in'; user: CloudAccountUser };

/** What main answers on every cloud-account channel and pushes on `cloud-account:changed`. */
export interface CloudAccountSnapshot {
  /** Settings → Labs → Intent account. Off: no account UI and no account API calls. */
  labEnabled: boolean;
  account: CloudAccountState;
}
