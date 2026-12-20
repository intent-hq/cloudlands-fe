import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { WorkspaceMediaCache, type WorkspaceMediaCacheKey } from './workspace-media-cache';

describe('WorkspaceMediaCache', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'intent-media-cache-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function key(overrides: Partial<WorkspaceMediaCacheKey> = {}): WorkspaceMediaCacheKey {
    return {
      backendId: 'remote-1',
      workspaceId: 'ws-1',
      itemKey: 'shot-1.png',
      ...overrides,
    };
  }

  it('persists entries across cache instances (restart durability) with exact bytes and MIME type', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const cache1 = new WorkspaceMediaCache({ dir: tmpDir });
    await cache1.set(key(), { mimeType: 'image/png', bytes });

    // A brand-new instance pointing at the same directory simulates an app restart.
    const cache2 = new WorkspaceMediaCache({ dir: tmpDir });
    const hit = await cache2.get(key());
    expect(hit).not.toBeNull();
    expect(hit!.mimeType).toBe('image/png');
    expect(Buffer.from(hit!.bytes)).toEqual(Buffer.from(bytes));
  });

  it('isolates entries across backendId, workspaceId, and itemKey', async () => {
    const cache = new WorkspaceMediaCache({ dir: tmpDir });
    await cache.set(key({ backendId: 'conn-a' }), {
      mimeType: 'image/png',
      bytes: new Uint8Array([1]),
    });
    await cache.set(key({ backendId: 'conn-b' }), {
      mimeType: 'image/png',
      bytes: new Uint8Array([2]),
    });
    await cache.set(key({ workspaceId: 'ws-2' }), {
      mimeType: 'image/png',
      bytes: new Uint8Array([3]),
    });
    await cache.set(key({ itemKey: 'other.jpg' }), {
      mimeType: 'image/jpeg',
      bytes: new Uint8Array([4]),
    });

    expect(Buffer.from((await cache.get(key({ backendId: 'conn-a' })))!.bytes)).toEqual(
      Buffer.from([1]),
    );
    expect(Buffer.from((await cache.get(key({ backendId: 'conn-b' })))!.bytes)).toEqual(
      Buffer.from([2]),
    );
    expect(Buffer.from((await cache.get(key({ workspaceId: 'ws-2' })))!.bytes)).toEqual(
      Buffer.from([3]),
    );
    expect(Buffer.from((await cache.get(key({ itemKey: 'other.jpg' })))!.bytes)).toEqual(
      Buffer.from([4]),
    );
  });

  it('skips caching entries larger than maxEntryBytes', async () => {
    const cache = new WorkspaceMediaCache({ dir: tmpDir, maxEntryBytes: 8 });
    await cache.set(key(), { mimeType: 'image/png', bytes: new Uint8Array(16) });
    expect(await cache.get(key())).toBeNull();
  });

  it('recovers from corrupt or truncated cache files by deleting them and returning null', async () => {
    const cache = new WorkspaceMediaCache({ dir: tmpDir });
    const k = key();
    await cache.set(k, { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4]) });

    const files = await fs.readdir(tmpDir);
    expect(files).toHaveLength(1);
    const cacheFile = path.join(tmpDir, files[0]);

    // Truncate the stored file so header byteLength no longer matches payload.
    await fs.writeFile(cacheFile, 'IMGC1\n{"mimeType":"image/png","byteLength":100}\nabc');
    expect(await cache.get(k)).toBeNull();
    await expect(fs.stat(cacheFile)).rejects.toThrow();

    // Unknown magic header is also cleaned up.
    await fs.writeFile(cacheFile, 'GARBAGE_BYTES');
    expect(await cache.get(k)).toBeNull();
    await expect(fs.stat(cacheFile)).rejects.toThrow();
  });

  it('evicts least-recently-used entries when total bytes exceed maxBytes', async () => {
    // Each entry has ~50B header + 100B payload (~150B). Cap at 360B so 3rd write evicts LRU.
    const cache = new WorkspaceMediaCache({
      dir: tmpDir,
      maxBytes: 360,
      touchIntervalMs: 0,
    });
    const k1 = key({ itemKey: 'a.png' });
    const k2 = key({ itemKey: 'b.png' });
    const k3 = key({ itemKey: 'c.png' });

    await cache.set(k1, { mimeType: 'image/png', bytes: new Uint8Array(100) });
    await new Promise((r) => setTimeout(r, 15));
    await cache.set(k2, { mimeType: 'image/png', bytes: new Uint8Array(100) });
    await new Promise((r) => setTimeout(r, 15));
    // Touch k1 so k2 becomes the least recently used entry.
    expect(await cache.get(k1)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    await cache.set(k3, { mimeType: 'image/png', bytes: new Uint8Array(100) });

    expect(await cache.get(k1)).not.toBeNull();
    expect(await cache.get(k3)).not.toBeNull();
    expect(await cache.get(k2)).toBeNull();
  });

  it('preserves cold-start get() recency when hydrate() runs on a subsequent set()', async () => {
    // Seed two entries on disk with k1 older than k2.
    const seed = new WorkspaceMediaCache({ dir: tmpDir, maxEntries: 10, touchIntervalMs: 0 });
    const k1 = key({ itemKey: 'older-but-hot.png' });
    const k2 = key({ itemKey: 'newer-but-cold.png' });
    const k3 = key({ itemKey: 'new-arrival.png' });

    await seed.set(k1, { mimeType: 'image/png', bytes: new Uint8Array([1]) });
    await new Promise((r) => setTimeout(r, 20));
    await seed.set(k2, { mimeType: 'image/png', bytes: new Uint8Array([2]) });

    // Force k1's on-disk mtime well into the past so if hydrate() ignores
    // lastTouchMs, k1 would be evicted before k2.
    const files = await fs.readdir(tmpDir);
    const oldDate = new Date(Date.now() - 60_000);
    for (const file of files) {
      await fs.utimes(path.join(tmpDir, file), oldDate, oldDate);
    }

    // Fresh cache instance (unhydrated): read k1, then immediately write k3
    // with a 2-entry cap. k1 must survive and k2 must be evicted.
    const fresh = new WorkspaceMediaCache({
      dir: tmpDir,
      maxEntries: 2,
      // Disable utimes so only in-memory lastTouchMs records the cold-start hit.
      touchIntervalMs: Number.MAX_SAFE_INTEGER,
    });
    expect(await fresh.get(k1)).not.toBeNull();
    await fresh.set(k3, { mimeType: 'image/png', bytes: new Uint8Array([3]) });

    expect(await fresh.get(k1)).not.toBeNull();
    expect(await fresh.get(k3)).not.toBeNull();
    expect(await fresh.get(k2)).toBeNull();
  });

  it('evicts oldest entries when entry count exceeds maxEntries', async () => {
    const cache = new WorkspaceMediaCache({ dir: tmpDir, maxEntries: 2, touchIntervalMs: 0 });
    const k1 = key({ itemKey: '1.png' });
    const k2 = key({ itemKey: '2.png' });
    const k3 = key({ itemKey: '3.png' });

    await cache.set(k1, { mimeType: 'image/png', bytes: new Uint8Array([1]) });
    await new Promise((r) => setTimeout(r, 15));
    await cache.set(k2, { mimeType: 'image/png', bytes: new Uint8Array([2]) });
    await new Promise((r) => setTimeout(r, 15));
    await cache.set(k3, { mimeType: 'image/png', bytes: new Uint8Array([3]) });

    expect(await cache.get(k1)).toBeNull();
    expect(await cache.get(k2)).not.toBeNull();
    expect(await cache.get(k3)).not.toBeNull();
  });

  it('deduplicates concurrent in-flight loads without cross-aborting waiting callers', async () => {
    const cache = new WorkspaceMediaCache({ dir: tmpDir });
    const k = key({ itemKey: 'concurrent.png' });
    let resolveLoad!: (value: { mimeType: string; bytes: Uint8Array<ArrayBuffer> }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ mimeType: string; bytes: Uint8Array<ArrayBuffer> }>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const abortA = new AbortController();
    const abortB = new AbortController();

    const pA = cache.dedupe(k, loader, abortA.signal);
    const pB = cache.dedupe(k, loader, abortB.signal);
    expect(loader).toHaveBeenCalledTimes(1);

    // Aborting caller A must reject A without aborting B's shared fetch.
    abortA.abort(new Error('caller A aborted'));
    await expect(pA).rejects.toThrow('caller A aborted');

    const payload = { mimeType: 'image/png', bytes: new Uint8Array([9, 8, 7]) };
    resolveLoad(payload);
    const resB = await pB;
    expect(Buffer.from(resB.bytes)).toEqual(Buffer.from([9, 8, 7]));
  });

  it('degrades gracefully when the cache directory is unwritable', async () => {
    // Place a regular file where the cache directory would be created.
    const blockingFile = path.join(tmpDir, 'not-a-dir');
    await fs.writeFile(blockingFile, 'blocker');
    const cache = new WorkspaceMediaCache({ dir: path.join(blockingFile, 'nested') });

    await expect(
      cache.set(key(), { mimeType: 'image/png', bytes: new Uint8Array([1, 2]) }),
    ).resolves.toBeUndefined();
    expect(await cache.get(key())).toBeNull();
  });
});
