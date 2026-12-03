import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import type { Plugin } from 'vite';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import { parseSandboxArgs, runSandbox, startSandboxServer } from '../scripts/sandbox/runner.mjs';

const SLUG = 'sandbox-render-error';
const FIXTURE_URL = `/test/fixtures/${SLUG}/${SLUG}.preview.svelte`;
const THROWN_MESSAGE = "Cannot read properties of undefined (reading 'os')";

// The fixture stays outside src/ so the catalog never lists it; this registers it
// only on the server this spec starts.
function registerFixturePreview(): Plugin {
  return {
    name: 'register-sandbox-render-error-preview',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/lib/component-catalog/preview-discovery.ts')) return;
      return {
        code: `${code}\nregisterPreviewLoader(${JSON.stringify(SLUG)}, () => import(${JSON.stringify(FIXTURE_URL)}));\n`,
        map: null,
      };
    },
  };
}

test('sandbox runner stops at a preview render error and names it', async () => {
  test.setTimeout(240_000);
  const server = await startSandboxServer({ plugins: [registerFixturePreview()] });
  try {
    const options = parseSandboxArgs([
      SLUG,
      '--state',
      'default',
      '--base-url',
      server.baseUrl,
      '--timeout',
      '120000',
    ]);
    const started = Date.now();
    const failure: Error | null = await runSandbox(options, () => 'unreachable').then(
      () => null,
      (error: Error) => error,
    );
    const elapsedMs = Date.now() - started;

    const artifact = test.info().outputPath('sandbox-render-error.txt');
    writeFileSync(artifact, `elapsed: ${elapsedMs}ms\n\n${failure?.message ?? '(no error)'}\n`);
    await test.info().attach('sandbox-render-error', { path: artifact, contentType: 'text/plain' });

    // A wait that ran out would print “Timed out after …” instead, so the prefix proves
    // the early stop; elapsed time stays in the artifact only, since a cold CI load varies.
    expect(failure?.message).toMatch(
      /^Sandbox readiness failed: the preview page threw an uncaught error\.\nPage reported console errors:\n/,
    );
    expect(failure?.message).toContain(`page: ${THROWN_MESSAGE}`);
  } finally {
    await server.close();
  }
});
