import { viewManifestSchema, isShellPackage } from '$shared/installed-views';
export const benchRepo = 'https://github.com/intent-hq/intent-bench';
export const limit = 512 * 1024;
export async function parseBenchZip(file: Blob, github = false, repository = benchRepo) {
  if (file.size > limit) throw new Error('Oversized view');
  const { unzipSync, strFromU8 } = await import('fflate');
  const names = new Set(['shell.js', 'shell.css', 'intent-view.json']);
  let remaining = limit;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(entry) {
      if (!names.delete(entry.name) || !entry.originalSize || (remaining -= entry.originalSize) < 0)
        throw new Error('Invalid entry');
      return true;
    },
  });
  if (names.size) throw new Error('Incomplete package');
  const manifest = viewManifestSchema.parse(JSON.parse(strFromU8(files['intent-view.json'])));
  if (
    !isShellPackage({ ...manifest, repository: github ? repository : 'file:///browser-upload' }) ||
    (github && repository === benchRepo && manifest.id !== 'intent-bench') ||
    manifest.shellApi !== 1 ||
    manifest.permissions.length
  )
    throw new Error('Unsupported package');
  const script = `"use strict";
globalThis[Symbol.for("intent.view."+document.currentScript.dataset.digest)] = (${strFromU8(files['shell.js'])}
);
document.currentScript.intentCss = ${JSON.stringify(strFromU8(files['shell.css']))};`;
  const digest = await hashShell(script);
  return {
    id: manifest.id,
    name: manifest.name,
    script,
    digest,
    repository: github ? repository : undefined,
    version: manifest.version,
    github,
  };
}
export async function hashShell(script: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('');
}
export type WebPackage = Omit<
  Awaited<ReturnType<typeof parseBenchZip>>,
  'id' | 'name' | 'repository'
> & { id?: string; name?: string; repository?: string };
