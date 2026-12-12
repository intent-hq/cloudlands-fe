import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchSearch({ page }) {
  await openMockBench(page);
  const sidebar = page.locator('[data-retained-workspace-active=true] [data-bench] aside').first();
  const search = sidebar.getByRole('button', { name: 'Search', exact: true });
  const field = sidebar.getByRole('searchbox', { name: 'Search workspaces' });
  const rows = sidebar.locator('nav button[data-bench-workspace]');
  await rows.nth(1).waitFor({ timeout: 12000 });
  const original = await sidebar.locator('nav [aria-current=page]').getAttribute('title');
  const target = (await rows.evaluateAll((items) => items.map((item) => item.title))).find(
    (name) => name && name !== original,
  );
  assert(original && target);
  assert.equal(await field.count(), 0);
  await search.click();
  await field.fill('This computer');
  await rows.nth(1).waitFor({ timeout: 5000 });
  await field.press('ArrowDown');
  assert(await rows.first().evaluate((node) => document.activeElement === node));
  await page.keyboard.press('ArrowDown');
  assert(await rows.nth(1).evaluate((node) => document.activeElement === node));
  await page.keyboard.press('Escape');
  assert(await search.evaluate((node) => document.activeElement === node));
  await search.click();
  await field.fill('unmatched-workspace-987654321');
  await field.press('Enter');
  assert.equal(await rows.count(), 0);
  await field.fill(target);
  await field.press('Enter');
  await sidebar
    .locator('nav [aria-current=page]')
    .and(page.getByTitle(target, { exact: true }))
    .waitFor({ timeout: 10000 });
  await sidebar.locator('nav').getByTitle(original, { exact: true }).click({ timeout: 5000 });
  await sidebar
    .locator('nav [aria-current=page]')
    .and(page.getByTitle(original, { exact: true }))
    .waitFor({ timeout: 10000 });
  console.log('Local search, result focus, Escape, no matches and workspace opening passed');
}
