// BENCH_HOST="Saved name" pnpm run electron:headless -- --route '/?bench=1' --check scripts/check-bench-host.mjs
import assert from 'node:assert/strict';

export default async function checkBenchHost({ app, page }) {
  const host = process.env.BENCH_HOST;
  assert(host, 'Set BENCH_HOST to a saved host with at least one workspace');
  const timeout = 45000;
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
  assert(remote, 'The remote Bench window did not open');
  const rows = remote.locator(
    '[data-bench] aside nav button:not([data-host]) .workspace-status-icon',
  );
  await rows.first().waitFor({ timeout });
  assert(await row.isVisible(), 'The original Bench window closed');
  console.log('Remote workspace count in combined list:', await sourceRows.count());
  if (process.env.BENCH_SCREENSHOT) {
    await remote.locator('[data-bench] aside').screenshot({ path: process.env.BENCH_SCREENSHOT });
  }
}
