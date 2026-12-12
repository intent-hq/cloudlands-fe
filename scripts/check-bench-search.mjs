import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchSearch({ page }) {
  await openMockBench(page);
  const sidebar = page.locator('[data-retained-workspace-active=true] [data-bench] aside').first();
  const search = sidebar.getByRole('button', { name: 'Search', exact: true });
  const field = sidebar.getByRole('searchbox', { name: 'Search workspaces' });
  const rows = sidebar.locator('nav button[data-bench-workspace]');
  await rows.nth(1).waitFor({ timeout: 12000 });
  const bench = page.locator('[data-retained-workspace-active=true] [data-bench]');
  await bench
    .getByRole('tab', { name: /Coordinator/ })
    .first()
    .click();
  const launcher = sidebar.getByRole('button', { name: 'New Workspace', exact: true });
  const dialog = page.getByRole('dialog', { name: 'New Workspace', exact: true });
  const editor = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.waitFor({ timeout: 5000 });
  assert.equal((await editor.innerText()).trim(), '');
  const draft = 'Keep this agent draft when canceling workspace creation';
  await editor.fill(draft);
  const initialUrl = page.url();
  await launcher.click({ timeout: 5000 });
  await dialog.waitFor({ timeout: 5000 });
  assert(!(await dialog.innerText()).includes(draft));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(page.url(), initialUrl);
  assert.equal((await editor.innerText()).trim(), draft);
  await editor.fill('');
  assert(
    await bench
      .getByRole('tab', { name: /Coordinator/, selected: true })
      .first()
      .isVisible(),
  );
  console.log('New Workspace opened and canceled without leaving the current agent.');
  await search.click();
  await field.fill('Agent 2');
  const agentResult = rows.and(sidebar.locator('[aria-current=page]'));
  await agentResult.getByText('Agent 2', { exact: true }).waitFor({ timeout: 5000 });
  await agentResult.click();
  await bench.getByRole('tab', { name: /Agent 2/, selected: true }).waitFor({ timeout: 5000 });
  await search.click();
  await field.fill('Agent');
  assert.equal(await agentResult.getByText('Agent 2', { exact: true }).count(), 0);
  await field.press('Escape');
  console.log(
    'Unique agent search opened the matching conversation and ambiguous search kept the workspace.',
  );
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
  assert.equal(await field.count(), 0);
  const sectionName = 'Search fixture';
  await sidebar.getByRole('button', { name: 'New section', exact: true }).click();
  const prompt = page.locator('[role=dialog] input');
  await prompt.fill(sectionName);
  await prompt.press('Enter');
  const heading = sidebar.getByRole('button', { name: sectionName, exact: true });
  await heading.waitFor({ timeout: 5000 });
  const current = sidebar.locator('nav [aria-current=page]');
  await current.hover();
  await current
    .locator('xpath=ancestor::div[contains(@class,"group/row")]')
    .getByRole('button', { name: 'Section options' })
    .click();
  const assign = page.getByRole('menuitemcheckbox', { name: sectionName });
  await assign.click();
  if (await assign.isVisible()) await page.keyboard.press('Escape');
  await heading.click();
  await current.waitFor({ state: 'detached', timeout: 5000 });
  await search.click();
  await field.fill(sectionName.toLowerCase());
  await current.waitFor({ timeout: 5000 });
  assert.equal(await rows.count(), 1);
  assert.equal(await current.getAttribute('title'), original);
  await field.press('Escape');
  await current.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await heading.getAttribute('aria-expanded'), 'false');
  await heading.click();
  await current.waitFor({ timeout: 5000 });
  console.log('Section search revealed its workspace and Escape restored the collapsed section');
  const nav = sidebar.locator('nav');
  const limit = await page.addStyleTag({
    content: '[data-bench] aside nav:has([data-bench-workspace]) { max-height: 70px; }',
  });
  const position = await nav.evaluate((list) => {
    list.scrollTop = list.scrollHeight;
    return list.scrollTop;
  });
  assert(position > 0);
  await search.click();
  await field.fill('unmatched-workspace-987654321');
  await rows.first().waitFor({ state: 'detached', timeout: 5000 });
  assert((await nav.evaluate((list) => list.scrollTop)) < position);
  await field.press('Escape');
  await rows.nth(1).waitFor({ timeout: 5000 });
  assert.equal(await nav.evaluate((list) => list.scrollTop), position);
  await limit.evaluate((style) => style.remove());
  console.log('Clearing search restored the workspace list scroll position');
}
