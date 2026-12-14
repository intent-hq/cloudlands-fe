import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchRename({ page }) {
  await openMockBench(page);
  const bar = page
    .locator('[data-retained-workspace-active="true"] [data-bench] [data-panel-tab-bar]')
    .filter({ has: page.getByRole('tab', { name: /Coordinator/ }) })
    .first();
  const original = 'Agent';
  const changed = 'Bench rename check';
  const tab = (name) => bar.getByRole('tab').filter({ has: page.getByText(name, { exact: true }) });
  const rename = async (from, to, key = 'Enter') => {
    if (from === original) {
      await tab(from).focus();
      await page.keyboard.press('F2');
    } else await tab(from).getByText(from, { exact: true }).dblclick({ timeout: 6000 });
    const input = bar.locator('input.tab-title');
    await input.fill(to, { timeout: 5000 });
    await input.press(key);
    const restored = tab(key === 'Escape' ? from : to);
    await restored.waitFor({ timeout: 5000 });
    assert(await restored.evaluate((node) => document.activeElement === node));
  };
  await bar.waitFor({ timeout: 12000 });
  const shortcut = (name) => bar.getByRole('navigation').getByRole('button', { name, exact: true });
  await tab(original).or(shortcut(original)).first().waitFor({ timeout: 8000 });
  if (await shortcut(original).count()) await shortcut(original).click();
  await tab(original).click({ timeout: 5000 });
  await rename(original, changed, 'Escape');
  assert.equal(await tab(changed).count(), 0);
  try {
    await rename(original, changed);
    await tab(changed).getByRole('button', { name: 'Close tab' }).click();
    await shortcut(changed).click({ timeout: 5000 });
    await tab(changed).waitFor({ timeout: 5000 });
    assert.equal(await tab(changed).getAttribute('aria-selected'), 'true');
    console.log('Cancel retained the agent name. Rename survived closing and reopening.');
  } finally {
    if (await shortcut(changed).count()) await shortcut(changed).click({ timeout: 5000 });
    if (await tab(changed).count()) await rename(changed, original);
  }
}
