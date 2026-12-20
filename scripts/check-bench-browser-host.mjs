// Probe browser document continuity across two windows in the disposable mock stack.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';
import { withBrowserFixture } from './check-bench-tools.mjs';
import checkBenchWindow from './check-bench-window.mjs';

export default async function checkBrowserHost({ app, page }) {
  await openMockBench(page);
  const { active } = await page.evaluate(() =>
    window.electronAPI.invoke('browser-view:get-lab', {}),
  );
  console.log('Main-owned browser pages:', active);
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
      .filter({ has: page.locator(active ? '[data-browser-view-slot]' : 'webview') })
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
    const original = await app.evaluate(async ({ webContents }, url) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const guest = webContents
          .getAllWebContents()
          .find((item) => item.getURL() === url && !item.isLoading());
        if (!guest) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        return guest.executeJavaScript(
          "document.querySelector('input').value='Original draft';window.scrollTo(0,620);[document.querySelector('input').value,window.scrollY,performance.timeOrigin]",
        );
      }
      throw new Error('Browser host did not load the local page');
    }, url);
    const originalTabId = await localTab.getAttribute('data-tab-id');
    assert.deepEqual(original.slice(0, 2), ['Original draft', 620]);
    const bench = await checkBenchWindow({ app, page });
    const tab = bench.getByRole('tab', { name: 'Bench session check ' + new URL(url).port });
    await tab.click({ timeout: 8000 });
    assert(originalTabId);
    assert.equal(await tab.getAttribute('data-tab-id'), originalTabId);
    if (active) {
      await app.evaluate(
        async ({ BrowserWindow }, { url, benchUrl }) => {
          for (let i = 0; i < 100; i++) {
            const frame = BrowserWindow.getAllWindows().find((win) =>
              win.contentView.children.some(
                (child) => child.webContents?.getURL() === benchUrl && child.getVisible(),
              ),
            );
            const visible = frame?.contentView.children.find(
              (child) => child.webContents?.getURL() === url && child.getVisible(),
            );
            if (visible && visible.getBounds().width > 0 && visible.getBounds().height > 0) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error('Browser document was not shown in the surviving Bench window');
        },
        { url, benchUrl: bench.url() },
      );
    }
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
