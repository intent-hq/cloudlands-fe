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
  await toggle();
  await muted.nth(1).waitFor({ timeout: 5000 });
  const count = await muted.count();
  await page.reload();
  await muted.nth(count - 1).waitFor({ timeout: 15000 });
  assert.equal(await muted.count(), count);
  await toggle();
  await muted.first().waitFor({ state: 'detached', timeout: 5000 });
  await page.getByRole('button', { name: 'Undo', exact: true }).click({ timeout: 5000 });
  await muted.nth(count - 1).waitFor({ timeout: 5000 });
  console.log('Section mute survived reload. Undo restored', count, 'muted workspaces.');
}
