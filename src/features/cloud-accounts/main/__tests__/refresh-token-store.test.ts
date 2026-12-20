import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRefreshTokenStore,
  EncryptionUnavailableError,
  secureStorageAvailable,
  type SafeStorageLike,
} from '../refresh-token-store';
import { USER } from './fakes';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cloud-account-store-'));
  dirs.push(dir);
  return path.join(dir, 'cloud-account.json');
}

/** Reversible stand-in for OS encryption: byte-reverses with a marker. */
function fakeSafeStorage(available = true): SafeStorageLike & { encrypted: string[] } {
  const encrypted: string[] = [];
  return {
    encrypted,
    isEncryptionAvailable: () => available,
    encryptString(plain) {
      encrypted.push(plain);
      return Buffer.from(`ENC:${[...plain].reverse().join('')}`);
    },
    decryptString(buffer) {
      const text = buffer.toString();
      if (!text.startsWith('ENC:')) throw new Error('not encrypted');
      return [...text.slice(4)].reverse().join('');
    },
  };
}

const SESSION = {
  refreshToken: 'secret-refresh-token-value',
  sessionId: 'sid-1',
  refreshExpiresAt: '2027-01-19T11:00:00Z',
  user: USER,
};

describe('refresh token store', () => {
  it('writes the refresh token only through safeStorage, never in plain text', async () => {
    const filePath = tempFile();
    const safe = fakeSafeStorage();
    const store = createRefreshTokenStore({ filePath, safeStorage: safe });
    await store.save(SESSION);

    expect(safe.encrypted).toEqual(['secret-refresh-token-value']);
    const raw = readFileSync(filePath, 'utf8');
    expect(raw).not.toContain('secret-refresh-token-value');
    expect(statSync(filePath).mode & 0o077).toBe(0);
    await expect(store.load()).resolves.toEqual(SESSION);
  });

  it('refuses to store when encryption is unavailable and writes nothing', async () => {
    const filePath = tempFile();
    const store = createRefreshTokenStore({ filePath, safeStorage: fakeSafeStorage(false) });
    await expect(store.save(SESSION)).rejects.toBeInstanceOf(EncryptionUnavailableError);
    expect(existsSync(filePath)).toBe(false);
  });

  it('loads nothing when the stored token cannot be decrypted', async () => {
    const filePath = tempFile();
    await createRefreshTokenStore({ filePath, safeStorage: fakeSafeStorage() }).save(SESSION);
    const broken: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from(''),
      decryptString: () => {
        throw new Error('key changed');
      },
    };
    await expect(createRefreshTokenStore({ filePath, safeStorage: broken }).load()).resolves.toBe(
      null,
    );
  });

  it('clear deletes the file', async () => {
    const filePath = tempFile();
    const store = createRefreshTokenStore({ filePath, safeStorage: fakeSafeStorage() });
    await store.save(SESSION);
    await store.clear();
    expect(existsSync(filePath)).toBe(false);
    await expect(store.load()).resolves.toBeNull();
  });

  it('refuses Linux basic_text storage, whose key is a well-known constant', async () => {
    const filePath = tempFile();
    const safe = { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'basic_text' };
    const store = createRefreshTokenStore({ filePath, safeStorage: safe, platform: 'linux' });

    await expect(store.save(SESSION)).rejects.toBeInstanceOf(EncryptionUnavailableError);
    expect(safe.encrypted).toEqual([]);
    expect(existsSync(filePath)).toBe(false);
  });

  it('does not decrypt a stored session once only basic_text is left', async () => {
    const filePath = tempFile();
    const safe = { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'gnome_libsecret' };
    await createRefreshTokenStore({ filePath, safeStorage: safe, platform: 'linux' }).save(SESSION);

    safe.getSelectedStorageBackend = () => 'basic_text';
    const store = createRefreshTokenStore({ filePath, safeStorage: safe, platform: 'linux' });
    await expect(store.load()).resolves.toBeNull();
  });
});

describe('secureStorageAvailable', () => {
  it.each([
    ['linux', 'basic_text', false],
    ['linux', 'unknown', false],
    ['linux', 'gnome_libsecret', true],
    ['linux', 'kwallet6', true],
    ['darwin', 'unknown', true],
    ['win32', 'unknown', true],
  ] as const)('%s with %s → %s', (platform, backend, expected) => {
    const safe = { ...fakeSafeStorage(), getSelectedStorageBackend: () => backend };
    expect(secureStorageAvailable(safe, platform)).toBe(expected);
  });

  it('is unavailable whenever Electron says encryption is unavailable', () => {
    expect(secureStorageAvailable(fakeSafeStorage(false), 'darwin')).toBe(false);
  });
});
