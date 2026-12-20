import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    permissions: ['workspaces.open'] as ('workspaces.read' | 'workspaces.open')[],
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
  await expect(
    service.request({ action: 'install', repository, manifest, grants: ['workspaces.remote'] }),
  ).rejects.toThrow('not requested');
  await service.request({
    action: 'install',
    repository: 'https://github.com/example/view',
    manifest,
  });
  const grant = {
    action: 'grant' as const,
    repository,
    id: manifest.id,
    version: manifest.version,
    permission: 'workspaces.open' as const,
    enabled: false,
  };
  await expect(service.request({ ...grant, version: '1.0.1' })).rejects.toThrow('Review');
  await expect(
    service.request({ ...grant, permission: 'workspaces.remote', enabled: true }),
  ).rejects.toThrow('Review');
  await service.request(grant);
  const load = async () =>
    (await new InstalledViewService(root).request({ action: 'load', id: manifest.id })).bundle
      ?.manifest.permissions;
  expect(await load()).toEqual([]);
  await service.request({ ...grant, enabled: true });
  expect(await load()).toEqual(['workspaces.open']);
  await service.request(grant);
  manifest = { ...manifest, version: '2.0.0', permissions: ['workspaces.read', 'workspaces.open'] };
  await expect(service.request({ action: 'update', id: 'example' })).rejects.toThrow('permissions');
  await service.request({ action: 'install', repository, manifest });
  expect(await load()).toEqual(['workspaces.read']);
  manifest = { ...manifest, version: '3.0.0', permissions: [] };
  extra = { '../escape': strToU8('blocked') };
  expect(await service.checkUpdates()).toBe(false);
  const cached = await new InstalledViewService(root).request({ action: 'load', id: 'example' });
  expect(cached.bundle?.manifest.version).toBe('2.0.0');
  extra = {};
  expect(await service.checkUpdates()).toBe(true);
  const result = await service.request({ action: 'rollback', id: 'example' });
  expect(await load()).toEqual([]);
  expect(result.views[0]).toMatchObject({
    version: '2.0.0',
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

it('requires approval for a separately installed shell and keeps it out of sandbox loads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shell-'));
  roots.push(root);
  const repository = 'https://github.com/intent-hq/intent-bench';
  const manifest = {
    id: 'intent-bench',
    name: 'Intent Bench',
    desktopShell: 'bench' as const,
    shellApi: 1 as const,
    sdkVersion: 1 as const,
    permissions: [],
    version: '1.0.0',
  };
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('api.github.com'))
      return Response.json({
        assets: [
          {
            name: 'intent-view.zip',
            browser_download_url: repository + '/releases/download/v1/intent-view.zip',
          },
        ],
      });
    if (String(url).startsWith(repository))
      return new Response(null, {
        status: 302,
        headers: { location: 'https://release-assets.githubusercontent.com/bundle' },
      });
    return new Response(
      zipSync({
        'intent-view.json': strToU8(JSON.stringify(manifest)),
        'shell.js': strToU8(manifest.version),
        'shell.css': strToU8(''),
      }),
    );
  });
  const install = { action: 'install' as const, repository, manifest };
  await expect(new InstalledViewService(root).request(install)).rejects.toThrow('approval');
  const approve = vi.fn(async () => true);
  const service = new InstalledViewService(root, approve);
  const { views } = await service.request(install);
  const digest = views[0].shellDigest!;
  expect((await new InstalledViewService(root).trustedShell(digest)).js).toBe('1.0.0');
  await expect(service.request({ action: 'load', id: manifest.id })).rejects.toThrow(
    'trusted shell',
  );
  manifest.version = '1.0.1';
  expect(await service.checkUpdates()).toBe(false);
  expect(approve).toHaveBeenCalledTimes(1);
  expect((await service.trustedShell(digest)).js).toBe('1.0.0');
  await service.request({ action: 'update', id: manifest.id });
  expect(approve).toHaveBeenCalledTimes(2);
  await expect(service.trustedShell(digest)).rejects.toThrow();
  await service.request({ action: 'rollback', id: manifest.id });
  expect((await service.trustedShell(digest)).js).toBe('1.0.0');
  await service.request({ action: 'remove', id: manifest.id });
  expect((await new InstalledViewService(root).request({ action: 'list' })).views).toEqual([]);
  await expect(service.trustedShell(digest)).rejects.toThrow();
});

it('watches approved folders across restarts and keeps the last compatible build', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'view-dev-'));
  roots.push(dir);
  const path = join(dir, 'intent-view.zip');
  const build = (js: string, permissions: string[] = []) =>
    writeFile(
      path,
      zipSync({
        'intent-view.json': strToU8(
          JSON.stringify({
            name: 'Local',
            id: 'local-view',
            version: '1.0.0',
            sdkVersion: 1,
            permissions,
          }),
        ),
        'view.js': strToU8(js),
        'view.css': strToU8(''),
      }),
    );
  const service = new InstalledViewService(dir);
  await build('first');
  await service.installDevelopment(dir, async () => false);
  expect((await service.request({ action: 'list' })).views).toEqual([]);
  await service.installDevelopment(dir, async () => true);
  const restored = new InstalledViewService(dir);
  const list = async () => (await restored.request({ action: 'list' })).views;
  expect((await list())[0].autoUpdate).toBe(false);
  await expect(
    restored.request({ action: 'autoUpdate', id: 'local-view', enabled: true }),
  ).rejects.toThrow();
  await writeFile(path, 'partial');
  expect(await restored.refreshDevelopment(await list())).toBe(false);
  await build('second');
  expect(await restored.refreshDevelopment(await list())).toBe(true);
  await build('more', ['workspaces.read']);
  expect(await restored.refreshDevelopment(await list())).toBe(false);
  expect((await restored.request({ action: 'load', id: 'local-view' })).bundle?.js).toBe('second');
});
