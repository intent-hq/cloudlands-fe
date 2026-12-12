// Probe browser document continuity across two windows in the disposable mock stack.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';
import { withBrowserFixture } from './check-bench-tools.mjs';
import checkBenchWindow from './check-bench-window.mjs';

export default async function checkBrowserHost({ app, page }) {
  await openMockBench(page);
  await withBrowserFixture(page, async (url) => {
    const root = page.locator('[data-retained-workspace-active="true"]');
    await root
      .getByRole('tab', { name: /Coordinator/ })
      .first()
      .click({ timeout: 10000 });
    await root.locator('[data-sidebar-section-tab="browser"]:visible').first().hover();
    await root
      .locator('[data-workspace-sidebar-shell]')
      .getByRole('button', { name: 'New Browser', exact: true })
      .first()
      .click({ timeout: 8000 });
    const localTab = root
      .locator('.tab-content-wrapper[aria-hidden=false]')
      .filter({ has: page.locator('webview') })
      .last();
    await localTab.waitFor({ timeout: 8000 });
    await page.keyboard.press('ControlOrMeta+Shift+p');
    await page.locator('[data-palette-results]').waitFor({ timeout: 5000 });
    await page.keyboard.insertText('Switch view between Default and Bench');
    await page
      .locator('[data-palette-index]')
      .filter({ hasText: 'Switch view between Default and Bench' })
      .first()
      .click({ timeout: 5000 });
    await root.locator('[data-bench]').waitFor({ state: 'hidden', timeout: 8000 });
    const address = localTab.locator('[data-browser-address-surface]');
    await address.click({ timeout: 8000 });
    await address.getByRole('textbox').fill(url, { timeout: 5000 });
    await address.getByRole('textbox').press('Enter');
    await page.waitForFunction(
      (url) =>
        Array.from(window.document.querySelectorAll('webview')).some(
          (webview) => webview.getURL() === url && !webview.isLoading(),
        ),
      url,
      { timeout: 10000 },
    );
    const original = await localTab.locator('webview').evaluate(async (guest, url) => {
      if (guest.getURL() !== url) throw new Error('Unexpected browser host');
      return guest.executeJavaScript(
        "document.querySelector('input').value='Original draft';window.scrollTo(0,620);[document.querySelector('input').value,window.scrollY,performance.timeOrigin]",
      );
    }, url);
    assert.deepEqual(original.slice(0, 2), ['Original draft', 620]);
    const bench = await checkBenchWindow({ app, page });
    const tab = bench.getByRole('tab', { name: 'Bench session check ' + new URL(url).port });
    await tab.click({ timeout: 8000 });
    const state = await app.evaluate(async ({ webContents }, url) => {
      const view = webContents.getAllWebContents().find((item) => item.getURL() === url);
      return view?.executeJavaScript(
        "[document.querySelector('input')?.value,window.scrollY,performance.timeOrigin]",
      );
    }, url);
    console.log('Original document retained:', state?.[2] === original[2]);
    assert.deepEqual(state, original);
  });
}
