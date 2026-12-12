import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchReturn({ page }) {
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const sidebar = bench.locator('aside').first();
  const current = sidebar.locator('nav [aria-current="page"]');
  await current.waitFor({ timeout: 12000 });
  const title = await current.getAttribute('title');
  assert(title);
  const row = sidebar.locator('nav').getByTitle(title, { exact: true });
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click();
  const editor = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.waitFor({ timeout: 10000 });
  assert.equal((await editor.innerText()).trim(), '');
  const draft = 'Unsent Bench navigation check';
  await editor.click();
  await page.keyboard.insertText(draft);
  await editor.getByText(draft).waitFor();
  try {
    for (const name of ['Unread', 'Inbox', 'Later', 'Assistant']) {
      const destination = sidebar
        .getByRole('button', { name: new RegExp('^' + name + '(?:\\s|$)') })
        .first();
      await destination.click({ timeout: 5000 });
      await chat.waitFor({ state: 'hidden', timeout: 5000 });
      await destination.click({ timeout: 5000 });
      assert.equal(await destination.getAttribute('aria-current'), 'page');
      await row.click({ timeout: 5000 });
      await chat.waitFor({ timeout: 5000 });
      assert.equal(await chat.getAttribute('aria-selected'), 'true');
      await editor.getByText(draft).waitFor({ timeout: 5000 });
      console.log(name, 'retained the selected chat and draft');
    }
  } finally {
    if (!(await chat.isVisible())) await row.click({ timeout: 5000 });
    if ((await editor.innerText()).trim() === draft) {
      await editor.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
    }
  }
}
