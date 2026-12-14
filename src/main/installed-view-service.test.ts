import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { InstalledViewService } from './installed-view-service';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('persists installs, rejects permission increases, rolls back and disables updates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'views-'));
  roots.push(root);
  let manifest = {
    id: 'example',
    name: 'Example',
    version: '1.0.0',
    sdkVersion: 1 as const,
    permissions: [] as 'workspaces.read'[],
  };
  let extra: Record<string, Uint8Array> = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const text = String(url);
      if (text.includes('api.github.com'))
        return new Response(
          JSON.stringify({
            assets: [
              {
                name: 'intent-view.zip',
                browser_download_url:
                  'https://github.com/example/view/releases/download/v1/intent-view.zip',
              },
            ],
          }),
        );
      if (text.startsWith('https://github.com'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/bundle' },
        });
      return new Response(
        zipSync({
          'intent-view.json': strToU8(JSON.stringify(manifest)),
          'view.js': strToU8('export {};'),
          'view.css': strToU8(''),
          ...extra,
        }),
      );
    }),
  );
  const service = new InstalledViewService(root);
  const repository = 'https://github.com/example/view';
  const preview = await service.request({ action: 'preview', repository });
  expect(preview.preview).toEqual(manifest);
  await expect(
    service.request({ action: 'install', repository, manifest: { ...manifest, version: '0.9.0' } }),
  ).rejects.toThrow('preview again');
  await service.request({
    action: 'install',
    repository: 'https://github.com/example/view',
    manifest,
  });
  manifest = { ...manifest, version: '2.0.0', permissions: ['workspaces.read'] };
  await expect(service.request({ action: 'update', id: 'example' })).rejects.toThrow('permissions');
  manifest = { ...manifest, permissions: [] };
  extra = { '../escape': strToU8('blocked') };
  expect(await service.checkUpdates()).toBe(false);
  const cached = await new InstalledViewService(root).request({ action: 'load', id: 'example' });
  expect(cached.bundle?.manifest.version).toBe('1.0.0');
  extra = {};
  expect(await service.checkUpdates()).toBe(true);
  const result = await service.request({ action: 'rollback', id: 'example' });
  expect(result.views[0]).toMatchObject({
    version: '1.0.0',
    autoUpdate: false,
    canRollback: false,
  });
  expect(await new InstalledViewService(root).checkUpdates()).toBe(false);
  expect((await service.request({ action: 'remove', id: 'example' })).views).toEqual([]);
});
it('rejects untrusted repository URLs before fetching', async () => {
  const service = new InstalledViewService('unused');
  await expect(
    service.request({ action: 'preview', repository: 'http://localhost/private' }),
  ).rejects.toThrow();
});
