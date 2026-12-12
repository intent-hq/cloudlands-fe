// Use a mock workspace with a browser tab in the Coordinator panel.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkMoveTool({ page }) {
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active=true] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 15000 });
  const panel = bench
    .locator('[data-panel-id]')
    .filter({ has: page.getByRole('tab', { name: /Coordinator/ }) })
    .first();
  const tool = panel.getByRole('tab', { name: /Browser/ }).first();
  await tool.click({ button: 'right', timeout: 5000 });
  const id = await tool.getAttribute('data-tab-id');
  assert(id);
  await page.getByText('Move tab to new right column', { exact: true }).click({ timeout: 5000 });
  const moved = bench.locator('[role=tab][data-tab-id="' + id + '"]');
  await moved.waitFor({ timeout: 5000 });
  assert.equal(await moved.count(), 1);
  assert.equal(await chat.getAttribute('aria-selected'), 'true');
  assert.equal(await moved.getAttribute('aria-selected'), 'true');
  await page.waitForFunction(
    (id) => {
      const tab = document.querySelector(
        '[data-retained-workspace-active=true] [role=tab][data-tab-id="' +
          window.CSS.escape(id) +
          '"]',
      );
      const panels = document.querySelectorAll(
        '[data-retained-workspace-active=true] [data-bench] [data-panel-id]',
      );
      return Array.from(panels).some(
        (p) =>
          p.querySelector('[role=tab][aria-selected=true]')?.textContent.includes('Coordinator') &&
          p.getBoundingClientRect().right <= tab?.getBoundingClientRect().left,
      );
    },
    id,
    { timeout: 5000 },
  );
  if (process.env.BENCH_MOVE_SCREENSHOT)
    await page.screenshot({ path: process.env.BENCH_MOVE_SCREENSHOT, animations: 'disabled' });
  console.log('The same browser tab moved right and chat stayed selected.');
}
