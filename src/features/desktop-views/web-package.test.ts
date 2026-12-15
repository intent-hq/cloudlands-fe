// @vitest-environment node
import { it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { parseBenchZip, limit } from './web-package';
function zip(id = 'intent-bench', extra = {}) {
  const bytes = zipSync({
    'intent-view.json': strToU8(
      JSON.stringify({
        id,
        name: 'Bench',
        permissions: [],
        sdkVersion: 1,
        desktopShell: 'bench',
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
