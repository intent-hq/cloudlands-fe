// Run with headless-electron.mjs --socket <mock stack socket> --route '/workspace/<id>?bench=1'.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function requireMockStack() {
  const stack = JSON.parse(
    await readFile(new URL('../../../.dev/sandbox/stack.json', import.meta.url), 'utf8'),
  );
  const socket = process.argv.indexOf('--socket');
  assert(stack.mockAgent && socket > 0 && resolve(process.argv[socket + 1]) === stack.socket);
}

export async function openMockBench(page) {
  await requireMockStack();
  await page
    .locator('[data-retained-workspace-active="true"] [data-panel-id]:visible')
    .first()
    .waitFor({ timeout: 45000 });
  const frame = await page.evaluate(() => window.electronAPI.invoke('machine-rail:get-state', {}));
  if (!frame.bench) {
    await page.keyboard.press('ControlOrMeta+Shift+p');
    await page.locator('[data-palette-results]').waitFor({ timeout: 5000 });
    await page.keyboard.insertText('Switch view between Default and Bench');
    await page
      .locator('[data-palette-index]')
      .filter({ hasText: 'Switch view between Default and Bench' })
      .first()
      .click();
  }
}

export default async function checkBenchDrafts({ page }) {
  await openMockBench(page);
  const workspace = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const first = workspace.getByRole('tab', { name: /Coordinator/ }).first();
  await first.waitFor({ timeout: 45000 });
  const panel = workspace
    .locator('[data-panel-id]')
    .filter({ has: page.getByRole('tab', { name: /Coordinator/ }) })
    .first();
  const bar = panel.locator('[data-panel-tab-bar]');
  const editor = panel.locator(
    '.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible',
  );
  await first.click();
  await editor.waitFor();
  const second = bar.getByText('Agent', { exact: true }).first();
  if (!(await second.count())) await bar.getByRole('button', { name: 'New Agent' }).click();
  await second.waitFor();
  const pairs = [
    [first, 'First unsent draft'],
    [second, 'Second unsent draft'],
  ];
  for (const [tab, draft] of pairs) {
    await tab.click();
    await editor.waitFor();
    assert.equal((await editor.innerText()).trim(), '');
    await editor.click();
    await page.keyboard.insertText(draft);
    await editor.getByText(draft).waitFor();
  }
  for (const [tab, draft] of pairs) {
    await tab.click();
    await editor.getByText(draft).waitFor();
    assert.equal((await editor.innerText()).trim(), draft);
  }
  assert((await bar.getByRole('tab').count()) >= 2);
  if (process.env.BENCH_DRAFT_SCREENSHOT)
    await panel.screenshot({ path: process.env.BENCH_DRAFT_SCREENSHOT });
  for (const [tab, draft] of pairs) {
    await tab.click();
    await editor.getByText(draft).waitFor();
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  }
  console.log('Both agent drafts survived tab switches');
}
