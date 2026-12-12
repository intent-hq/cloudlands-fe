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
  const marker = await page.evaluateHandle(() => document);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const editor = workspace
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  const draft = 'Keep this draft across views';
  if (process.env.BENCH_THEME_DIR) {
    await workspace.getByText('Coordinator', { exact: true }).first().click({ timeout: 8000 });
  }
  await editor.waitFor();
  assert.equal((await editor.innerText()).trim(), '');
  await editor.click();
  await page.keyboard.insertText(draft);
  await editor.getByText(draft).waitFor();
  const windows = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .map((win) => win.id)
        .sort(),
    );
  const initialWindows = await windows();
  const frameSize = () =>
    app.evaluate(
      ({ BrowserWindow }, url) =>
        BrowserWindow.getAllWindows()
          .find((win) =>
            win.contentView.children.some(
              (child) => child.webContents?.getURL() === url && child.getVisible(),
            ),
          )
          .getContentSize(),
      page.url(),
    );
  const dimensions = await frameSize();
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
    assert.deepEqual(await windows(), initialWindows);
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
    if (process.env.BENCH_THEME_DIR) {
      await page.locator('[data-palette-results]').waitFor({ state: 'hidden' });
      try {
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.waitForFunction(
            (theme) => document.documentElement.classList.contains(theme),
            colorScheme,
            { timeout: 5000 },
          );
          assert.deepEqual(await frameSize(), dimensions);
          const view = bench ? 'bench' : 'default';
          await page.screenshot({
            path: `${process.env.BENCH_THEME_DIR}/${view}-${colorScheme}.png`,
            animations: 'disabled',
          });
          console.log('Captured', view, colorScheme, dimensions);
        }
      } finally {
        await page.emulateMedia({ colorScheme: null });
      }
    }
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
