// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { fetchRelease } from './web-release';
import { benchRepo } from './web-package';

afterEach(() => vi.unstubAllGlobals());
it('fetches public releases inline through the authenticated same-origin endpoint', async () => {
  const fetcher = vi.fn(
    async () => new Response('zip', { headers: { 'content-type': 'application/zip' } }),
  );
  vi.stubGlobal('fetch', fetcher);
  await expect(fetchRelease('https://example.com/team/view')).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await fetchRelease('https://github.com/team/view/');
  expect(fetcher).toHaveBeenCalledWith(
    '/__browser-access/bench-release?repo=team%2Fview',
    expect.objectContaining({ redirect: 'error' }),
  );
  await fetchRelease(benchRepo);
  expect(fetcher).toHaveBeenCalledWith('/__browser-access/bench-release', expect.anything());
});
