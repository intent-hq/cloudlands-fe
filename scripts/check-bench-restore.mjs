// First run headless-electron with --route /workspace/<id> --keep-profile.
// Restore its window-frames.json via --seed-profile on a second run without --route.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkRestore({ app, page, route }) {
  await requireMockStack();
  const expected = process.env.BENCH_RESTORE_ROUTE;
  assert.match(expected, /^\/workspace\/[\w-]+$/);
  const restoring = route === '/';
  if (!restoring) {
    assert.equal(route, expected);
    await page.evaluate(
      (path) => window.electronAPI.invoke('window:open-new', { route: path + '?bench=1' }),
      expected,
    );
  }
  const frames = () =>
    app
      .context()
      .pages()
      .filter((candidate) => {
        const url = new URL(candidate.url());
        return (
          url.protocol === 'app:' && url.hostname === 'workspaces' && url.pathname === expected
        );
      });
  const deadline = Date.now() + 30000;
  while (frames().length < 2 && Date.now() < deadline) await delay(150);
  const pages = frames();
  assert.equal(pages.length, 2, 'Expected two workspace pages on the same machine');
  const modes = [];
  for (const candidate of pages) {
    const workspace = candidate.locator('[data-retained-workspace-active="true"]');
    await workspace.locator('[data-panel-id]:visible').first().waitFor({ timeout: 15000 });
    const state = await candidate.evaluate(() =>
      window.electronAPI.invoke('machine-rail:get-state', {}),
    );
    assert.equal(state.selectedId, 'local');
    assert.equal(await workspace.locator('[data-bench]').isVisible(), state.bench);
    modes.push(state.bench);
    const dir = process.env.BENCH_RESTORE_DIR;
    if (dir)
      await candidate.screenshot({
        path:
          dir +
          '/' +
          (restoring ? 'restored' : 'opened') +
          '-' +
          (state.bench ? 'bench' : 'default') +
          '.png',
        animations: 'disabled',
      });
  }
  assert.deepEqual(modes.sort(), [false, true]);
  const windows = await app.evaluate(
    ({ BrowserWindow }, path) =>
      BrowserWindow.getAllWindows().filter((win) =>
        win.contentView.children.some(
          (child) =>
            child.getVisible() &&
            child.webContents?.getURL().split('?')[0] === 'app://workspaces' + path,
        ),
      ).length,
    expected,
  );
  assert.equal(windows, 2);
  console.log(
    'Dual frame check',
    restoring ? 'restored' : 'opened',
    windows,
    'independent Default and Bench windows',
  );
}
