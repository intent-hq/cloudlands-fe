/**
 * Durable storage for the Intent account session: one per app install.
 *
 * The refresh token is written only after Electron `safeStorage` encrypts it;
 * when encryption is unavailable nothing is written and the caller signs
 * out (docs/protocol/cloud-accounts.md §8). The profile beside it is not
 * secret and is kept readable so the app can show who is signed in at start.
 * Writes go to a temp file, are fsynced and renamed, so a crash leaves the old
 * or the new session, never a torn one.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { CloudAccountUser } from '$shared/types/cloud-account';
import { parseUser } from './account-api';

/** @internal */
export interface StoredSession {
  refreshToken: string;
  sessionId: string;
  refreshExpiresAt: string;
  user: CloudAccountUser;
}

/** The subset of Electron's `safeStorage` this store needs. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class EncryptionUnavailableError extends Error {
  readonly code = 'encryption-unavailable';
  constructor() {
    super('Secure storage is not available on this computer.');
    this.name = 'EncryptionUnavailableError';
  }
}

export interface RefreshTokenStore {
  /** The stored session, or null when there is none or it cannot be decrypted. */
  load(): Promise<StoredSession | null>;
  save(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

interface FileShape {
  version: 1;
  encryptedRefreshToken: string;
  sessionId: string;
  refreshExpiresAt: string;
  user: unknown;
}

function userToWire(user: CloudAccountUser): unknown {
  return {
    id: user.id,
    display_name: user.displayName,
    avatar_url: user.avatarUrl,
    primary_email: user.primaryEmail,
    identities: user.identities,
  };
}

export function createRefreshTokenStore(options: {
  filePath: string;
  safeStorage: SafeStorageLike;
}): RefreshTokenStore {
  const { filePath, safeStorage } = options;
  let chain: Promise<unknown> = Promise.resolve();
  const serialize = <T>(op: () => Promise<T>): Promise<T> => {
    const run = chain.then(op, op);
    chain = run.catch(() => undefined);
    return run;
  };

  async function writeFile(contents: string): Promise<void> {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
    try {
      const handle = await fs.open(temp, 'w', 0o600);
      try {
        await handle.writeFile(contents, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temp, filePath);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  return {
    load: () =>
      serialize(async () => {
        let raw: string;
        try {
          raw = await fs.readFile(filePath, 'utf8');
        } catch {
          return null;
        }
        try {
          const parsed = JSON.parse(raw) as Partial<FileShape>;
          if (parsed.version !== 1 || typeof parsed.encryptedRefreshToken !== 'string') return null;
          if (typeof parsed.sessionId !== 'string' || typeof parsed.refreshExpiresAt !== 'string') {
            return null;
          }
          const user = parseUser(parsed.user);
          if (!user || !safeStorage.isEncryptionAvailable()) return null;
          const refreshToken = safeStorage.decryptString(
            Buffer.from(parsed.encryptedRefreshToken, 'base64'),
          );
          if (!refreshToken) return null;
          return {
            refreshToken,
            sessionId: parsed.sessionId,
            refreshExpiresAt: parsed.refreshExpiresAt,
            user,
          };
        } catch {
          return null;
        }
      }),
    save: (session) =>
      serialize(async () => {
        if (!safeStorage.isEncryptionAvailable()) throw new EncryptionUnavailableError();
        const document: FileShape = {
          version: 1,
          encryptedRefreshToken: safeStorage.encryptString(session.refreshToken).toString('base64'),
          sessionId: session.sessionId,
          refreshExpiresAt: session.refreshExpiresAt,
          user: userToWire(session.user),
        };
        await writeFile(JSON.stringify(document, null, 2));
      }),
    clear: () =>
      serialize(async () => {
        await fs.rm(filePath, { force: true });
      }),
  };
}
