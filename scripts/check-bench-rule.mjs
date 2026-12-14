import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchRule({ page }) {
  await openMockBench(page);
  const sidebar = page.locator('[data-retained-workspace-active=true] [data-bench] aside').first();
  const active = sidebar.locator('nav [aria-current=page]');
  await active.waitFor({ timeout: 12000 });
  const title = await active.getAttribute('title');
  assert(title);
  const input = page.locator('[role=dialog] input');
  const name = 'Rule check';
  const group = sidebar.locator('nav > div').filter({ has: page.getByText(name, { exact: true }) });
  const member = group.locator('xpath=following-sibling::div[1]').locator('[aria-current=page]');
  await sidebar.getByText('New section', { exact: true }).click();
  await input.fill(name);
  await input.press('Enter');
  async function apply(action, match) {
    await group.getByRole('button', { name: 'Section options' }).first().click({ timeout: 5000 });
    await page.getByText(action, { exact: true }).click({ timeout: 5000 });
    await input.fill(match);
    await input.press('Enter');
    await page.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 5000 });
  }
  await apply('Title rule', title);
  await member.waitFor({ timeout: 5000 });
  await active.hover();
  await active
    .locator('xpath=ancestor::div[contains(@class,"group/row")]')
    .getByRole('button', { name: 'Section options' })
    .click();
  await page.getByText('Title contains · ' + title, { exact: true }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await apply('Group by title once', title);
  await apply('Title rule', '');
  await member.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await active.getAttribute('title'), title);
  console.log(
    'One-time grouping preserved rule membership and clearing the rule released the workspace',
  );
  await apply('Group by title once', title);
  await member.waitFor({ timeout: 5000 });
  const row = active.locator('xpath=ancestor::div[contains(@class,"group/row")]');
  const pin = row.getByRole('button', { name: 'Pin', exact: true });
  const unpin = row.getByRole('button', { name: 'Unpin', exact: true });
  const pinned = sidebar
    .locator('nav > div')
    .filter({ has: page.getByText('Pinned', { exact: true }) });
  await active.hover();
  await pin.click({ timeout: 5000 });
  try {
    await pinned
      .locator('xpath=following-sibling::div[1]')
      .locator('[aria-current=page]')
      .waitFor({ timeout: 5000 });
    await member.waitFor({ state: 'detached', timeout: 5000 });
  } finally {
    await active.hover();
    await unpin.click({ timeout: 5000 });
  }
  await member.waitFor({ timeout: 5000 });
  console.log('Pinning took priority and unpinning restored the manual section');
}
