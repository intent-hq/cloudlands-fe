// Run with headless-electron.mjs --socket <mock stack socket> --route /workspace/<id>.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchWidths({ app, page }) {
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 15000 });
  const rail = bench.locator('[data-workspace-sidebar-rail-shell]');
  const sidebar = bench.locator('aside').first();
  const editor = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.waitFor({ timeout: 10000 });
  for (const width of [800, 1100, 1440]) {
    await app.evaluate(
      ({ BrowserWindow }, { url, width }) => {
        const frame = BrowserWindow.getAllWindows().find((window) =>
          window.contentView.children.some(
            (child) => child.webContents?.getURL() === url && child.getVisible(),
          ),
        );
        frame.setContentSize(width, width === 800 ? 600 : 800);
      },
      { url: page.url(), width },
    );
    await page.waitForFunction((target) => window.innerWidth === target, width, { timeout: 5000 });
    await page.screenshot({
      path: process.env.BENCH_WIDTH_PREFIX
        ? process.env.BENCH_WIDTH_PREFIX + width + '.png'
        : undefined,
      animations: 'disabled',
    });
    const [nav, composer, tools] = await Promise.all(
      [sidebar, editor, rail].map((item) => item.boundingBox()),
    );
    console.log(JSON.stringify({ width, nav, composer, tools }));
    assert(nav.x + nav.width <= composer.x);
    assert(composer.x + composer.width <= tools.x + 1);
    assert(tools.x + tools.width <= width + 1);
    assert(composer.y + composer.height <= (await page.evaluate(() => window.innerHeight)));
    await chat.click({ trial: true, timeout: 3000 });
    await editor.click({ trial: true, timeout: 3000 });
  }
}
