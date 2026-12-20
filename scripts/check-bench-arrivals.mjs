// Run against an isolated Vite stack with a mock Coordinator. Synthetic rows live in this page only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const stack = JSON.parse(
  await readFile(new URL('../../../.dev/sandbox/stack.json', import.meta.url), 'utf8'),
);
assert(stack.mockAgent);
const workspace = process.argv[2];
assert.match(workspace, /^[\w-]+$/);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  await page.goto('http://127.0.0.1:' + stack.devPort + '/workspace/' + workspace + '?bench=1', {
    timeout: 90000,
    waitUntil: 'domcontentloaded',
  });
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 90000 });
  const nav = bench.locator('aside nav').first();
  const rows = nav.locator('button[data-bench-workspace]');
  await rows.first().waitFor();
  const insert = (count) =>
    page.evaluate(async (count) => {
      const { store } = await import('/src/store/renderer/store.ts');
      const { selectWorkspaceItems } =
        await import('/src/store/renderer/slices/workspace/workspace-selectors.ts');
      const { replaceWorkspaceList } =
        await import('/src/store/renderer/slices/workspace/workspace-slice.ts');
      const existing = selectWorkspaceItems.select(store.state);
      const template = existing.find(
        (row) => row.id === window.location.pathname.split('/').at(-1),
      );
      if (!template) throw new Error('Missing mock workspace');
      store.dispatch(
        replaceWorkspaceList([
          ...existing,
          ...Array.from({ length: count }, (_, i) => ({
            ...template,
            id: 'arrival-' + count + '-' + i,
            title: 'Arrival ' + count + '-' + i,
            attention: count === 1 ? 'unread' : undefined,
          })),
        ]),
      );
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, count);
  await page.mouse.move(0, 0);
  await insert(40);
  const target = rows.filter({ hasText: 'Arrival 40-25' }).first();
  await target.hover();
  await target.focus();
  const snapshot = () =>
    target.evaluate((node) => [
      node.getBoundingClientRect().top,
      node.closest('nav').scrollTop,
      document.activeElement === node,
    ]);
  const before = await snapshot();
  assert(before[1] > 0 && before[2]);
  const incoming = rows.filter({ hasText: 'Arrival 1-0' });
  await insert(1);
  assert.equal(await incoming.count(), 0);
  assert.deepEqual(await snapshot(), before);
  await page.mouse.move(0, 0);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await incoming.count(), 0);
  // Leaving focus on the list must not hide incoming groups indefinitely.
  await incoming.waitFor({ state: 'attached', timeout: 3000 });
  assert.equal(await target.evaluate((node) => document.activeElement === node), true);
  await chat.focus();
  assert.equal(await chat.getAttribute('aria-selected'), 'true');
  console.log('Arrival displayed after navigation settled with focus retained', before);
} finally {
  await browser.close();
}
