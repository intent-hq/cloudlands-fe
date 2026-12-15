// Run via headless-electron.mjs --socket <mock stack socket> --route /workspace/<id>.
// Compare warm workspace reloads in one frame. These timings exclude Electron startup.
import assert from 'node:assert/strict';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function compareBench({ app, page }) {
  await requireMockStack();
  const active = page.locator('[data-retained-workspace-active="true"]');
  const ready = active.locator('[data-panel-id]:visible').first();
  await ready.waitFor({ timeout: 45000 });
  const frameBench = () =>
    page.evaluate(
      async () => (await window.electronAPI.invoke('machine-rail:get-state', {})).bench,
    );
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  const metrics = async () =>
    Object.fromEntries(
      (await session.send('Performance.getMetrics')).metrics.map(({ name, value }) => [
        name,
        value,
      ]),
    );
  try {
    for (const bench of [false, true, true, false]) {
      if ((await frameBench()) !== bench) {
        await page.keyboard.press('ControlOrMeta+Shift+p');
        await page.locator('[data-palette-results]').waitFor();
        await page.keyboard.insertText('Switch view between Default and Bench');
        await page
          .locator('[data-palette-index]')
          .filter({ hasText: 'Switch view between Default and Bench' })
          .first()
          .click();
        await active.locator('[data-bench]').waitFor({ state: bench ? 'visible' : 'hidden' });
      }
      const start = performance.now();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready.waitFor({ timeout: 45000 });
      await active
        .locator('[data-bench]')
        .waitFor({ state: bench ? 'visible' : 'hidden', timeout: 10000 });
      const reloadMs = Math.round(performance.now() - start);
      assert.equal(await frameBench(), bench);
      await page.waitForTimeout(1500);
      await session.send('HeapProfiler.collectGarbage');
      const baseline = await metrics();
      await page.waitForTimeout(3000);
      const settled = await metrics();
      // Inactive tabs mount only after a visit. Return to the original selection.
      const bars = active.locator('[data-panel-tab-bar]:visible');
      for (const bar of await bars.all()) {
        const current = bar.locator('[role=tab][aria-selected=true]');
        const other = bar.locator('[role=tab][aria-selected=false]').first();
        if (!(await other.count()) || !(await current.count())) continue;
        const id = await current.getAttribute('data-tab-id');
        await other.click({ timeout: 4000 });
        await bar
          .locator('[role=tab]')
          .filter({ visible: true })
          .evaluateAll((tabs, id) => tabs.find((t) => t.dataset.tabId === id)?.click(), id);
        break;
      }
      await session.send('HeapProfiler.collectGarbage');
      const before = await metrics();
      const idle = await active.evaluate(async (node) => {
        const hidden = node.querySelectorAll('.tab-content-wrapper[aria-hidden="true"]');
        let mutations = 0;
        const observer = new MutationObserver((records) => {
          mutations += records.length;
        });
        for (const tab of hidden)
          observer.observe(tab, {
            subtree: true,
            attributes: true,
            characterData: true,
            childList: true,
          });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        observer.disconnect();
        return { hiddenTabs: hidden.length, mutations };
      });
      const after = await metrics();
      const rssKiB = await app.evaluate(({ app, webContents }, url) => {
        const renderer = webContents.getAllWebContents().find((c) => c.getURL() === url);
        return app.getAppMetrics().find((p) => p.pid === renderer?.getOSProcessId())?.memory
          .workingSetSize;
      }, page.url());
      assert(rssKiB > 0);
      console.log(
        'Bench sample',
        JSON.stringify({
          bench,
          reloadMs,
          rssMiB: Math.round(rssKiB / 1024),
          baselineMiB: Math.round(baseline.JSHeapUsedSize / 1048576),
          baselineTaskMs: Math.round(1000 * (settled.TaskDuration - baseline.TaskDuration)),
          retainedMiB: Math.round(before.JSHeapUsedSize / 1048576),
          heapMiB: Math.round(after.JSHeapUsedSize / 1048576),
          idleTaskMs: Math.round(1000 * (after.TaskDuration - before.TaskDuration)),
          ...idle,
        }),
      );
    }
  } finally {
    await session.detach();
  }
}
