// Run against the disposable mock stack with at least two workspace titles containing "e".
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchSectionActions({ page }) {
  await openMockBench(page);
  const sidebar = page
    .locator('[data-retained-workspace-active="true"] [data-bench] aside')
    .first();
  const field = page.locator('[role=dialog] input');
  const section = sidebar
    .locator('nav > div')
    .filter({ has: page.getByText('Batch check', { exact: true }) });
  const options = section.getByRole('button', { name: 'Section options' });
  const muted = sidebar.getByTitle('Mute in Bench');
  const toggle = async () => {
    await options.click({ timeout: 5000 });
    await page
      .getByRole('menuitemcheckbox', { name: 'Mute all in section' })
      .click({ timeout: 5000 });
  };
  await sidebar.getByText('New section', { exact: true }).click({ timeout: 12000 });
  await field.fill('Batch check');
  await field.press('Enter');
  await options.click();
  await page.getByText('Group by title once', { exact: true }).click();
  await field.fill('e');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  const rows = sidebar.locator('button[data-bench-workspace]');
  const titles = () =>
    rows.evaluateAll((buttons) => buttons.map((button) => button.dataset.benchWorkspace));
  const before = await titles();
  assert(before.length >= 2);
  const snapshot = async (name) => {
    if (process.env.BENCH_SECTION_PREFIX)
      await sidebar.screenshot({
        path: process.env.BENCH_SECTION_PREFIX + name + '.png',
        animations: 'disabled',
      });
  };
  await snapshot('recent');
  await rows.first().hover();
  await rows
    .first()
    .locator('xpath=ancestor::div[contains(@class,"group/row")]')
    .getByRole('button', { name: 'Section options' })
    .click();
  await page.getByText('Move down', { exact: true }).click();
  const moved = [before[1], before[0], ...before.slice(2)];
  assert.deepEqual(await titles(), moved);
  await page.reload();
  await options.waitFor({ timeout: 15000 });
  await rows.nth(before.length - 1).waitFor({ timeout: 10000 });
  assert.deepEqual(await titles(), moved);
  await snapshot('manual');
  await options.click();
  await page.getByText('Most recent first', { exact: true }).click();
  assert.deepEqual(await titles(), before);
  console.log('Manual workspace order survived reload and reset to recency.');
  await toggle();
  await muted.nth(1).waitFor({ timeout: 5000 });
  const footer = sidebar.locator('footer');
  const notice = page
    .locator('[data-sonner-toast][data-front=true]')
    .filter({ hasText: 'Undo' })
    .last();
  await notice.waitFor({ timeout: 5000 });
  await notice.hover({ timeout: 3000 });
  const controls = await footer.boundingBox();
  const clearAll = page.getByRole('button', { name: /^Dismiss all .* notifications$/ });
  for (const item of [notice, clearAll]) {
    if (item === clearAll && !(await item.isVisible())) continue;
    const box = await item.boundingBox();
    assert(box && controls && box.y + box.height <= controls.y, JSON.stringify({ box, controls }));
  }
  console.log(
    'Section notification cleared sidebar controls. Clear all visible',
    await clearAll.isVisible(),
  );
  const count = await muted.count();
  await page.reload();
  await muted.nth(count - 1).waitFor({ timeout: 15000 });
  assert.equal(await muted.count(), count);
  await toggle();
  await muted.first().waitFor({ state: 'detached', timeout: 5000 });
  await page.getByText('Undo', { exact: true }).last().click({ timeout: 5000 });
  await muted.nth(count - 1).waitFor({ timeout: 5000 });
  console.log('Section mute survived reload. Undo restored', count, 'muted workspaces.');
}
