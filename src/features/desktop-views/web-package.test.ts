// @vitest-environment node
import { it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { parseBenchZip, limit } from './web-package';
function zip(id = 'intent-bench', extra = {}, custom = false) {
  const bytes = zipSync({
    'intent-view.json': strToU8(
      JSON.stringify({
        id,
        name: custom ? 'Board' : 'Bench',
        permissions: [],
        sdkVersion: 1,
        desktopShell: custom ? 'custom' : 'bench',
        shellApi: 1,
        version: '0.4.9',
      }),
    ),
    'shell.js': strToU8('sdk=>({})'),
    'shell.css': strToU8('body{}'),
    ...extra,
  });
  return new Blob([Uint8Array.from(bytes)]);
}
it('binds preview to code and styles across sources', async () => {
  const view = await parseBenchZip(zip());
  expect(view.digest).toMatch(/^[a-f0-9]{64}$/);
  expect((await parseBenchZip(zip(), true)).digest).toBe(view.digest);
  expect((await parseBenchZip(zip(undefined, { 'shell.css': strToU8('a{}') }))).digest).not.toBe(
    view.digest,
  );
});
it('rejects other identities, extra files and oversized content', async () => {
  for (const file of [
    zip('other'),
    zip(undefined, { extra: strToU8('a') }),
    zip(undefined, { 'shell.js': new Uint8Array(limit + 1) }),
  ])
    await expect(parseBenchZip(file)).rejects.toThrow();
});

it('supports custom ZIPs and pins the Bench identity to its official repository', async () => {
  const file = zip('board', {}, true);
  expect((await parseBenchZip(file)).id).toBe('board');
  expect((await parseBenchZip(file, true, 'https://github.com/team/board')).id).toBe('board');
  await expect(parseBenchZip(zip(), true, 'https://github.com/team/board')).rejects.toThrow();
  await expect(parseBenchZip(zip('intent-bench', {}, true))).rejects.toThrow();
});
