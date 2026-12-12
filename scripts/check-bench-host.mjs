// BENCH_HOST="Saved name" pnpm run electron:headless -- --check scripts/check-bench-host.mjs
import assert from 'node:assert/strict';

export default async function checkBenchHost({ app, page: initial }) {
  const host = process.env.BENCH_HOST;
  assert(host, 'Set BENCH_HOST to a saved host with at least one workspace');
  const timeout = 45000;
  const waitForPanel = (view) =>
    view
      .locator('[data-retained-workspace-active="true"] [data-bench] [data-panel-id]:visible')
      .first()
      .waitFor({ timeout });
  // Use the palette's native window path. Navigating the initial page only changes its renderer.
  const opened = app.context().waitForEvent('page', {
    timeout,
    predicate: async (candidate) => {
      await candidate
        .waitForURL((url) => url.searchParams.get('bench') === '1', { timeout })
        .catch(() => {});
      return new URL(candidate.url()).searchParams.get('bench') === '1';
    },
  });
  await initial.evaluate(() =>
    window.electronAPI.invoke('window:open-new', { route: '/?bench=1' }),
  );
  const page = await opened;
  await page.locator('[data-bench]').first().waitFor({ timeout });
  const frameId = async (view) =>
    app.evaluate(
      ({ BrowserWindow }, url) =>
        BrowserWindow.getAllWindows().find((frame) =>
          frame.contentView.children.some(
            (child) => child.webContents?.getURL() === url && child.getVisible(),
          ),
        )?.id,
      view.url(),
    );
  const original = await frameId(page);
  assert(original, 'Bench needs a visible frame');
  const sourceRows = page.locator(
    '[data-bench] aside nav button[data-host=' + JSON.stringify(host) + ']',
  );
  const row = sourceRows.first();
  await row.waitFor({ timeout });
  const title = await row.locator('span.text-left').innerText();
  assert.equal(await row.locator('.workspace-status-icon').count(), 1);
  await row.click();
  const deadline = Date.now() + timeout;
  let remote;
  while (!remote && Date.now() < deadline) {
    for (const view of app.context().pages()) {
      if (
        view !== page &&
        (await view
          .locator('[data-bench] nav button[aria-current="page"]')
          .getByText(title, { exact: true })
          .isVisible())
      ) {
        remote = view;
        break;
      }
    }
    if (!remote) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(remote, 'The remote workspace did not open');
  await waitForPanel(remote);
  const rows = remote.locator(
    '[data-bench] aside nav button:not([data-host]) .workspace-status-icon',
  );
  await rows.first().waitFor({ timeout });
  assert.equal(await frameId(remote), original, 'Remote workspace opened outside the source frame');
  assert(!page.isClosed(), 'The original machine view closed');
  console.log('Remote workspace count in combined list:', await sourceRows.count());
  if (process.env.BENCH_SCREENSHOT) {
    await remote.locator('[data-bench] aside').screenshot({ path: process.env.BENCH_SCREENSHOT });
  }
  if (process.env.BENCH_RETURN_TITLE) {
    const back = remote
      .locator('[data-bench] aside nav button[data-host]')
      .filter({ hasText: process.env.BENCH_RETURN_TITLE });
    await back.first().click({ timeout });
    await page
      .locator('[data-bench] nav button[aria-current="page"]')
      .filter({ hasText: process.env.BENCH_RETURN_TITLE })
      .first()
      .waitFor({ timeout });
    await waitForPanel(page);
    assert.equal(await frameId(page), original);
  }
}
