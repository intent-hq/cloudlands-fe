// Use a fresh --seed-profile with one local window-frames.json entry for
// BENCH_START_ROUTE and --wait-for '[data-retained-workspace-active="true"] [data-panel-id]:visible'.
// Leave --route unset so Electron restores the saved frame without a second navigation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkStartup({ app, page, readyMs, route, userDataDir }) {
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
  // Opt in only for disposable English profiles seeded with a startup preference.
  if (process.env.BENCH_CHECK_MENU === '1') {
    const readMode = async () =>
      JSON.parse(await readFile(join(userDataDir, 'local-prefs.json'), 'utf8')).desktopStartupView;
    const initial = await readMode();
    const selected = await app.evaluate(({ Menu }) => {
      const choices = Menu.getApplicationMenu()
        ?.items.flatMap((item) => item.submenu?.items ?? [])
        .find((item) => item.label === 'Startup view (Experimental)')?.submenu?.items;
      if (!choices || choices.length !== 4 || choices.some((item) => item.type !== 'radio'))
        throw new Error('Missing startup radio choices');
      const checked = choices.filter((item) => item.checked).map((item) => item.label);
      choices.find((item) => item.label === 'Both').click();
      return checked;
    });
    assert.deepEqual(selected, [
      { restore: 'Restore last views', default: 'Default', bench: 'Bench' }[initial],
    ]);
    for (let i = 0; i < 50 && (await readMode()) !== 'both'; i++) await delay(50);
    assert.equal(await readMode(), 'both');
    assert.equal(await workspace.locator('[data-bench]').isVisible(), bench);
    console.log('Startup menu persisted Both from', initial);
  }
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
