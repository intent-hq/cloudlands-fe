import { expect, test } from '@playwright/test';
import { globSync } from 'node:fs';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import * as runner from '../scripts/sandbox/runner.mjs';

const { buildSandboxUrl, parseSandboxArgs, startSandboxServer, watchSandboxPage } = runner;

// Every named preview must load its default state in the real sandbox page, under the
// app root, with no console or page errors: `make sandbox-shot` fails on the same errors.
const slugs = globSync(['src/**/*.preview.svelte', 'src/**/*.preview.ts'])
  .map((file) => path.basename(file).replace(/\.preview\.(?:svelte|ts)$/, ''))
  .sort();

// Existing failures, expected to fail until fixed. A fixed preview passes unexpectedly
// and fails this suite, so remove its entry in the same change. Do not add entries.
const KNOWN_FAILURES: Record<string, string> = {
  'chat-scroll-fade': 'AgentQueueReadService: Backend bridge unavailable',
  'diagram-workbench': 'MermaidRenderer logs the intentionally invalid diagram',
  'presence-typing': 'AgentQueueReadService: Backend bridge unavailable',
  'primary-client-menu': "WorkspaceActionsMenu: no mock IPC handler for 'workspace:get'",
  'recent-agent-switcher': 'Preview did not become stable within 5000ms',
  'remote-scripts': 'TerminalAdapter: Backend bridge unavailable',
};

let server: { baseUrl: string; close: () => Promise<void> } | undefined;
let defaultStates: Record<string, string | null> = {};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  // Concurrent workers must not share optimized dependencies (see vite-harness-cache.mjs).
  server = await startSandboxServer({ workerIndex: test.info().parallelIndex });
  const page = await browser.newPage();
  try {
    await page.goto(`${server!.baseUrl}sandbox`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__INTENT_PREVIEW__), undefined, {
      timeout: 180_000,
    });
    defaultStates = await page.evaluate(async (names) => {
      const api = window.__INTENT_PREVIEW__!;
      const entries = await Promise.all(
        names.map(async (slug) => [slug, (await api.defaultState(slug).catch(() => null)) ?? null]),
      );
      return Object.fromEntries(entries);
    }, slugs);
  } finally {
    await page.close();
  }
});

test.afterAll(async () => {
  await server?.close();
});

test('finds the named previews', () => {
  expect(slugs).toContain('sidebar-tabs');
  expect(slugs).toEqual(expect.arrayContaining(Object.keys(KNOWN_FAILURES)));
});

for (const slug of slugs) {
  test(`preview ${slug} loads its default state without console errors`, async ({ page }) => {
    test.setTimeout(120_000);
    test.fail(slug in KNOWN_FAILURES, KNOWN_FAILURES[slug]);
    const state = defaultStates[slug];
    expect(state, `preview “${slug}” did not load a definition`).toBeTruthy();
    const options = parseSandboxArgs([
      slug,
      '--state',
      state!,
      '--base-url',
      server!.baseUrl,
      '--timeout',
      '90000',
    ]);
    await page.setViewportSize({ width: options.width, height: 900 });
    await watchSandboxPage(page, options).open(buildSandboxUrl(server!.baseUrl, options));
  });
}
