// Run only on a trusted release. The deployed script has full origin privileges.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';

const [, , zip, root = 'dist/web'] = process.argv;
if (!zip) throw new Error('Usage: node scripts/install-web-bench.mjs intent-view.zip [web-root]');
const files = unzipSync(await readFile(zip));
const manifest = JSON.parse(strFromU8(files['intent-view.json']));
if (
  manifest.id !== 'intent-bench' ||
  manifest.desktopShell !== 'bench' ||
  manifest.shellApi !== 1 ||
  manifest.sdkVersion !== 1 ||
  !Array.isArray(manifest.permissions) ||
  manifest.permissions.length ||
  !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(manifest.version) ||
  !files['shell.js']?.length ||
  !files['shell.css']?.length
)
  throw new Error('Expected a trusted Bench shell API 1 release');
const script = `"use strict";
globalThis[Symbol.for("intent.view."+document.currentScript.dataset.digest)] = (${strFromU8(files['shell.js'])}
);
document.currentScript.intentCss = ${JSON.stringify(strFromU8(files['shell.css']))};`;
const digest = createHash('sha256').update(script).digest('hex');
const index = join(root, 'index.html');
const label = String(manifest.name ?? 'Bench')
  .replaceAll('&', '&amp;')
  .replaceAll('"', '&quot;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;');
const html = (await readFile(index, 'utf8')).replace(/<meta name="intent-web-bench"[^>]*>/g, '');
if (!html.includes('</head>')) throw new Error('Expected an Intent Web index');
await writeFile(join(root, 'bench-' + digest + '.js'), script);
await writeFile(
  index,
  html.replace(
    '</head>',
    `<meta name="intent-web-bench" content="${manifest.version}:${digest}" data-view-name="${label}"></head>`,
  ),
);
console.log('Installed Bench', manifest.version, digest);
