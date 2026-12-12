// Run with headless-electron.mjs --socket <mock stack socket> --route /workspace/<id> --check scripts/check-bench-view.mjs
import assert from 'node:assert/strict';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkBenchView({ page, app }) {
  await requireMockStack();
  const workspace = page.locator('[data-retained-workspace-active="true"]');
  await workspace.locator('[data-panel-id]:visible').first().waitFor({ timeout: 45000 });
  const path = new URL(page.url()).pathname;
  const readFrame = () =>
    page.evaluate(() => window.electronAPI.invoke('machine-rail:get-state', {}));
  const initial = await readFrame();
  assert.equal(initial.bench, false);
  const rail = workspace.locator('[data-workspace-sidebar-rail-shell]');
  const initialHidden = await rail.getAttribute('aria-hidden');
  assert.equal(initialHidden, 'true', 'The fresh Default profile starts with an expanded sidebar');
  const count = app.windows().length;
  const marker = await page.evaluateHandle(() => document);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const editor = workspace
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  const draft = 'Keep this draft across views';
  await editor.waitFor();
  assert.equal((await editor.innerText()).trim(), '');
  await editor.click();
  await page.keyboard.insertText(draft);
  await editor.getByText(draft).waitFor();
  for (const bench of [true, false]) {
    await page.keyboard.press('ControlOrMeta+Shift+p');
    await page.locator('[data-palette-results]').waitFor({ timeout: 5000 });
    await page.keyboard.insertText('Switch view between Default and Bench');
    await page
      .locator('[data-palette-index]')
      .filter({ hasText: 'Switch view between Default and Bench' })
      .first()
      .click();
    await page.waitForURL((url) => url.searchParams.has('bench') === bench, { timeout: 8000 });
    await workspace
      .locator('[data-bench]')
      .first()
      .waitFor({ state: bench ? 'visible' : 'hidden' });
    await workspace.locator('[data-panel-id]:visible').first().waitFor();
    assert.equal(new URL(page.url()).pathname, path);
    assert.equal(app.windows().length, count);
    assert(await marker.evaluate((doc) => doc === document));
    await editor.getByText(draft).waitFor({ timeout: 8000 });
    assert.equal((await editor.innerText()).trim(), draft);
    assert.deepEqual(errors, []);
    const frame = await readFrame();
    assert.equal(frame.bench, bench);
    assert.equal(frame.selectedId, initial.selectedId);
    assert.deepEqual(frame.machineIds, initial.machineIds);
    assert.equal(frame.enabled, bench ? false : initial.enabled);
    const hidden = bench ? 'false' : initialHidden;
    await workspace
      .locator(`[data-workspace-sidebar-rail-shell][aria-hidden="${hidden}"]`)
      .waitFor({ state: 'attached', timeout: 5000 });
    const screenshot = bench
      ? process.env.BENCH_VIEW_SCREENSHOT
      : process.env.DEFAULT_VIEW_SCREENSHOT;
    if (screenshot) {
      await page.locator('[data-palette-results]').waitFor({ state: 'hidden' });
      await page.screenshot({ path: screenshot, animations: 'disabled' });
    }
  }
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  console.log('Switched views twice and restored the sidebar, workspace, document and draft');
}
