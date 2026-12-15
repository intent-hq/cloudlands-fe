import { expect, it, vi } from 'vitest';
import { shellLoader } from './trusted-runtime';

it('shares one approved factory across retained workspaces and retries after a stale response', async () => {
  const digest = 'a'.repeat(64);
  const key = Symbol.for('intent.view.' + digest);
  const factory = vi.fn(() => ({ BenchShell: vi.fn(), BenchAgentNavigation: vi.fn() }));
  const load = shellLoader(async () => ({ sdk: { frameOnly: false } }));
  const read = vi.fn(async () => ({ digest, css: '' }));
  read.mockResolvedValueOnce({ digest: 'b'.repeat(64), css: '' });
  await expect(load(digest, read)).rejects.toThrow('Invalid shell approval');
  Reflect.set(globalThis, key, factory);
  try {
    const pending = load(digest, read);
    expect(load(digest, read)).toBe(pending);
    await pending;
    expect(factory).toHaveBeenCalledTimes(1);
    expect(Reflect.has(globalThis, key)).toBe(false);
  } finally {
    Reflect.deleteProperty(globalThis, key);
  }
});
