// Use a fresh --seed-profile with one local window-frames.json entry for
// BENCH_START_ROUTE and --wait-for '[data-retained-workspace-active="true"] [data-panel-id]:visible'.
// Leave --route unset so Electron restores the saved frame without a second navigation.
import assert from 'node:assert/strict';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkStartup({ page, readyMs, route }) {
  await requireMockStack();
  assert.equal(route, '/');
  const expected = process.env.BENCH_START_ROUTE;
  assert.match(expected, /^\/workspace\/[\w-]+(\?bench=1)?$/);
  const bench = expected.endsWith('?bench=1');
  const url = new URL(page.url());
  assert.equal(url.pathname, expected.split('?')[0]);
  const frame = await page.evaluate(() => window.electronAPI.invoke('machine-rail:get-state', {}));
  assert.equal(frame.bench, bench);
  const workspace = page.locator('[data-retained-workspace-active="true"]');
  assert(await workspace.locator('[data-panel-id]:visible').first().isVisible());
  assert.equal(await workspace.locator('[data-bench]').isVisible(), bench);
  assert(readyMs > 0);
  console.log(
    'Startup sample',
    JSON.stringify({
      bench,
      readyMs: Math.round(readyMs),
      size: await page.evaluate(() => [window.innerWidth, window.innerHeight]),
    }),
  );
}
