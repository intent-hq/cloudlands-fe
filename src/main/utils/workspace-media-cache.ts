import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../shared/logger';

type WorkspaceMediaKind = 'asset' | 'attachment';

export interface WorkspaceMediaCacheKey {
  backendId: string;
  workspaceId: string;
  kind: WorkspaceMediaKind;
  itemKey: string;
}

export interface CachedWorkspaceMedia {
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface WorkspaceMediaCacheOptions {
  dir: string;
  maxBytes?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  touchIntervalMs?: number;
}

const DEFAULT_MAX_CACHE_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_CACHE_ENTRIES = 2000;
const DEFAULT_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const DEFAULT_TOUCH_INTERVAL_MS = 60_000;
const STALE_TMP_AGE_MS = 5 * 60_000;
const CACHE_MAGIC = Buffer.from('IMGC1\n', 'ascii');
const MAX_HEADER_LINE_BYTES = 512;

const IMMUTABLE_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * True when `filePath` is a single regular image directly inside
 * `.intent/attachments/` (collision-safe immutable upload directory).
 */
export function isImmutableWorkspaceAttachmentImage(filePath: string, mimeType: string): boolean {
  if (!IMMUTABLE_IMAGE_MIME_TYPES.has(mimeType)) return false;
  const segments = filePath.split('/');
  return (
    segments.length === 3 &&
    segments[0] === '.intent' &&
    segments[1] === 'attachments' &&
    segments[2].length > 0 &&
    segments[2] !== '.' &&
    segments[2] !== '..'
  );
}

function hashCacheKey(key: WorkspaceMediaCacheKey): string {
  return createHash('sha256')
    .update(JSON.stringify([key.backendId, key.workspaceId, key.kind, key.itemKey]))
    .digest('hex');
}

function encodeEntry(entry: CachedWorkspaceMedia): Buffer {
  const header = Buffer.from(
    `${JSON.stringify({ mimeType: entry.mimeType, byteLength: entry.bytes.byteLength })}\n`,
    'utf8',
  );
  return Buffer.concat([CACHE_MAGIC, header, entry.bytes]);
}

function decodeEntry(raw: Buffer): CachedWorkspaceMedia | null {
  if (raw.byteLength < CACHE_MAGIC.byteLength + 3) return null;
  if (!raw.subarray(0, CACHE_MAGIC.byteLength).equals(CACHE_MAGIC)) return null;
  const searchEnd = Math.min(raw.byteLength, CACHE_MAGIC.byteLength + MAX_HEADER_LINE_BYTES);
  const newlineIdx = raw.indexOf(0x0a, CACHE_MAGIC.byteLength);
  if (newlineIdx === -1 || newlineIdx >= searchEnd) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(raw.subarray(CACHE_MAGIC.byteLength, newlineIdx).toString('utf8'));
  } catch {
    return null;
  }
  if (
    !meta ||
    typeof meta !== 'object' ||
    typeof (meta as { mimeType?: unknown }).mimeType !== 'string' ||
    typeof (meta as { byteLength?: unknown }).byteLength !== 'number'
  ) {
    return null;
  }
  const { mimeType, byteLength } = meta as { mimeType: string; byteLength: number };
  const payload = raw.subarray(newlineIdx + 1);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || payload.byteLength !== byteLength) {
    return null;
  }
  const bytes = new Uint8Array(byteLength);
  bytes.set(payload);
  return { mimeType, bytes };
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

interface IndexEntry {
  size: number;
  lastUsedMs: number;
}

/**
 * Bounded, crash-safe on-disk LRU cache for immutable workspace media
 * (`workspace-asset://` images and `.intent/attachments/*` images) with
 * concurrent in-flight request deduplication. All filesystem errors degrade
 * transparently to cache misses.
 */
export class WorkspaceMediaCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly maxEntryBytes: number;
  private readonly touchIntervalMs: number;
  private readonly index = new Map<string, IndexEntry>();
  private readonly lastTouchMs = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private totalBytes = 0;
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private evictionPromise: Promise<void> | null = null;

  constructor(options: WorkspaceMediaCacheOptions) {
    this.dir = options.dir;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
    this.touchIntervalMs = options.touchIntervalMs ?? DEFAULT_TOUCH_INTERVAL_MS;
  }

  private filePathForHash(hash: string): string {
    return path.join(this.dir, `${hash}.bin`);
  }

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    if (!this.hydratePromise) {
      this.hydratePromise = this.hydrate().finally(() => {
        this.hydratePromise = null;
      });
    }
    await this.hydratePromise;
  }

  private async hydrate(): Promise<void> {
    try {
      const names = await readdir(this.dir);
      const now = Date.now();
      for (const name of names) {
        const fullPath = path.join(this.dir, name);
        if (name.endsWith('.tmp')) {
          try {
            const info = await stat(fullPath);
            if (now - info.mtimeMs > STALE_TMP_AGE_MS) {
              await unlink(fullPath).catch(() => {});
            }
          } catch {
            // Best-effort cleanup of stale temp files.
          }
          continue;
        }
        if (!name.endsWith('.bin')) continue;
        const hash = name.slice(0, -4);
        if (!/^[a-f0-9]{64}$/.test(hash)) continue;
        try {
          const info = await stat(fullPath);
          if (!info.isFile()) continue;
          if (!this.index.has(hash)) {
            this.index.set(hash, { size: info.size, lastUsedMs: info.mtimeMs });
            this.totalBytes += info.size;
          }
        } catch {
          // Entry disappeared concurrently.
        }
      }
      this.hydrated = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        this.hydrated = true;
        return;
      }
      logger.debug('Workspace media cache hydration skipped', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async get(key: WorkspaceMediaCacheKey): Promise<CachedWorkspaceMedia | null> {
    const hash = hashCacheKey(key);
    const filePath = this.filePathForHash(hash);
    let raw: Buffer;
    try {
      raw = await readFile(filePath);
    } catch {
      return null;
    }
    const decoded = decodeEntry(raw);
    if (!decoded) {
      await this.deleteHash(hash);
      return null;
    }
    const now = Date.now();
    const existing = this.index.get(hash);
    if (existing) {
      existing.lastUsedMs = now;
    }
    const lastTouch = this.lastTouchMs.get(hash) ?? 0;
    if (now - lastTouch >= this.touchIntervalMs) {
      this.lastTouchMs.set(hash, now);
      const nowDate = new Date(now);
      void utimes(filePath, nowDate, nowDate).catch(() => {});
    }
    return decoded;
  }

  async set(key: WorkspaceMediaCacheKey, entry: CachedWorkspaceMedia): Promise<void> {
    if (entry.bytes.byteLength > this.maxEntryBytes) return;
    const hash = hashCacheKey(key);
    const finalPath = this.filePathForHash(hash);
    const tmpPath = path.join(this.dir, `${hash}.${process.pid}.${randomUUID()}.tmp`);
    const framed = encodeEntry(entry);
    try {
      await this.ensureHydrated();
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(tmpPath, framed, { mode: 0o600 });
      await rename(tmpPath, finalPath);
      const now = Date.now();
      const prev = this.index.get(hash);
      if (prev) this.totalBytes -= prev.size;
      this.index.set(hash, { size: framed.byteLength, lastUsedMs: now });
      this.lastTouchMs.set(hash, now);
      this.totalBytes += framed.byteLength;
      if (this.totalBytes > this.maxBytes || this.index.size > this.maxEntries) {
        await this.evictIfNeeded();
      }
    } catch (error) {
      await unlink(tmpPath).catch(() => {});
      logger.debug('Workspace media cache write failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async delete(key: WorkspaceMediaCacheKey): Promise<void> {
    await this.deleteHash(hashCacheKey(key));
  }

  private async deleteHash(hash: string): Promise<void> {
    const prev = this.index.get(hash);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.size);
      this.index.delete(hash);
    }
    this.lastTouchMs.delete(hash);
    await unlink(this.filePathForHash(hash)).catch(() => {});
  }

  private async evictIfNeeded(): Promise<void> {
    if (this.evictionPromise) {
      await this.evictionPromise;
      return;
    }
    this.evictionPromise = (async () => {
      while (this.totalBytes > this.maxBytes || this.index.size > this.maxEntries) {
        let oldestHash: string | null = null;
        let oldestTime = Infinity;
        for (const [hash, entry] of this.index) {
          if (entry.lastUsedMs < oldestTime) {
            oldestTime = entry.lastUsedMs;
            oldestHash = hash;
          }
        }
        if (!oldestHash) break;
        await this.deleteHash(oldestHash);
      }
    })().finally(() => {
      this.evictionPromise = null;
    });
    await this.evictionPromise;
  }

  /**
   * Deduplicate concurrent fetches for `key`. Aborting one caller rejects only
   * that caller without cancelling the underlying load for other waiters.
   */
  dedupe<T>(key: WorkspaceMediaCacheKey, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }
    const hash = hashCacheKey(key);
    let shared = this.inFlight.get(hash) as Promise<T> | undefined;
    if (!shared) {
      let started: Promise<T>;
      try {
        started = Promise.resolve(load());
      } catch (error) {
        started = Promise.reject(error);
      }
      shared = started.finally(() => {
        if (this.inFlight.get(hash) === shared) {
          this.inFlight.delete(hash);
        }
      });
      // Prevent unhandled rejection crashes if all callers abort before `shared` rejects.
      shared.catch(() => {});
      this.inFlight.set(hash, shared);
    }
    return raceWithSignal(shared, signal);
  }
}
