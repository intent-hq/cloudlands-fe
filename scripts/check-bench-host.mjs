// BENCH_HOST="Saved name" pnpm run electron:headless -- --route '/?bench=1' --check scripts/check-bench-host.mjs
import assert from 'node:assert/strict';

export default async function checkBenchHost({ app, page }) {
  const host = process.env.BENCH_HOST;
  assert(host, 'Set BENCH_HOST to a saved host with at least one workspace');
  const timeout = 45000;
  const menu = (view) => view.locator('[data-bench] aside button[aria-haspopup="menu"]');
  await menu(page).click({ timeout });
  await page.getByRole('menuitem', { name: host, exact: true }).click({ timeout });
  const deadline = Date.now() + timeout;
  let remote;
  while (!remote && Date.now() < deadline) {
    for (const view of app.context().pages()) {
      if (view !== page && (await menu(view).getByText(host, { exact: true }).isVisible())) {
        remote = view;
        break;
      }
    }
    if (!remote) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(remote, 'The remote Bench window did not open');
  const rows = remote.locator('[data-bench] aside nav button');
  await rows.first().waitFor({ timeout });
  assert(await menu(page).isVisible(), 'The original Bench window closed');
  console.log('Remote workspace count:', await rows.count());
  if (process.env.BENCH_SCREENSHOT) {
    await remote.locator('[data-bench] aside').screenshot({ path: process.env.BENCH_SCREENSHOT });
  }
}
