// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { benchRelease } from './bench-release';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('rejects redirects outside release assets, drops failed requests and shares a successful download', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect('https://example.com/intent-view.zip'))
    .mockResolvedValueOnce(new Response(new Uint8Array(524289)))
    .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/asset'))
    .mockResolvedValueOnce(new Response('zip'));
  vi.stubGlobal('fetch', fetcher);
  await expect(benchRelease()).rejects.toThrow('Missing Bench release');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(benchRelease()).rejects.toThrow('Oversized release');
  const download = benchRelease();
  expect(benchRelease()).toBe(download);
  expect(await download).toEqual(Buffer.from('zip'));
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[0][0]).toBe(
    'https://github.com/intent-hq/intent-bench/releases/latest/download/intent-view.zip',
  );
});
