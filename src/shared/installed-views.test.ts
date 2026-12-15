import { expect, it } from 'vitest';
import { viewRequestSchema, viewManifestSchema } from './installed-views';

const repository = 'https://github.com/intent-hq/intent-bench';
const manifest = {
  id: 'intent-bench',
  name: 'Bench',
  version: '1.0.0',
  sdkVersion: 1,
  permissions: ['workspaces.read', 'workspaces.open'],
};

it('binds an installation to the manifest presented to the user', () => {
  const request = { action: 'install', repository, manifest };
  expect(viewRequestSchema.parse(request)).toEqual(request);
  expect(viewRequestSchema.safeParse({ ...request, manifest: undefined }).success).toBe(false);
  expect(viewRequestSchema.safeParse({ ...request, download: 'file:///tmp/view' }).success).toBe(
    false,
  );
});

it.each([
  'http://github.com/user/repo',
  'https://github.com.evil.org/user/repo',
  'https://github.com/user/repo/releases',
  'https://github.com/user/..',
  'https://user@github.com/user/repo',
])('rejects invalid repository %s', (repository) => {
  expect(viewRequestSchema.safeParse({ action: 'preview', repository }).success).toBe(false);
});

it.each([
  { id: 'default' },
  { id: '../../tmp' },
  { id: 'constructor' },
  { name: 'Default' },
  { name: 'Foo\nBar' },
  { sdkVersion: 2 },
  { version: 'latest' },
  { permissions: ['shell'] },
  { permissions: ['workspaces.read', 'workspaces.read'] },
])('rejects unsupported manifests %j', (patch) => {
  expect(viewManifestSchema.safeParse({ ...manifest, ...patch }).success).toBe(false);
});
