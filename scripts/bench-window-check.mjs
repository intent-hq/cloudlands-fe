// electron:headless --route /workspace/<id> --check scripts/bench-window-check.mjs
// Use an isolated daemon with an open agent chat and an English profile.
import assert from 'node:assert/strict';

export default async function checkBench({ app, page }) {
  const sourceUrl = page.url();
  const source = await app.evaluate(({ BrowserWindow }, url) => {
    return BrowserWindow.getAllWindows().find((window) =>
      window.contentView.children.some((child) => child.webContents?.getURL() === url),
    )?.id;
  }, sourceUrl);
  assert.ok(source, 'Expected a machine view in the original frame');
  await page.keyboard.press('ControlOrMeta+Shift+p');
  const palette = page.getByPlaceholder('Search or jump to…');
  await palette.fill('Open Intent Bench', { timeout: 10000 });
  const opened = app.context().waitForEvent('page', {
    predicate: async (candidate) => {
      if (candidate === page) return false;
      return candidate.waitForURL(/bench=1/, { timeout: 20000 }).then(
        () => true,
        () => false,
      );
    },
    timeout: 30000,
  });
  await palette.press('Enter');
  const bench = await opened;
  const surface = bench.locator('[data-bench]:visible');
  await surface.getByTestId('chat-transcript-scroll-viewport').first().waitFor({ timeout: 30000 });
  const frame = await app.evaluate(({ BrowserWindow }, url) => {
    return BrowserWindow.getAllWindows().find((window) =>
      window.contentView.children.some((child) => child.webContents?.getURL() === url),
    )?.id;
  }, bench.url());
  assert.ok(frame && frame !== source);
  if (process.env.BENCH_CLOSE_FIRST === '1') {
    await Promise.all([
      bench.waitForEvent('close', { timeout: 10000 }),
      app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), frame),
    ]);
    await page.getByTestId('chat-transcript-scroll-viewport').first().waitFor({ timeout: 10000 });
    return;
  }
  async function traceFocus() {
    const focus = await surface
      .locator('[data-focused="true"] .tab-content-wrapper[aria-hidden="false"]')
      .first()
      .evaluate((tab) => ({
        workspace: tab.closest('[data-layout-id]')?.dataset.layoutId,
        tab: tab.dataset.tabId,
      }));
    console.log('Bench focus', { frame, ...focus });
  }
  await Promise.all([
    page.waitForEvent('close', { timeout: 10000 }),
    app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), source),
  ]);
  const openSearch = surface.getByRole('button', { name: 'Search', exact: true });
  await openSearch.click();
  const search = surface.getByRole('searchbox', { name: 'Search workspaces' });
  await search.fill('no-such-workspace-bench-test');
  await surface.getByText('No results found').waitFor({ timeout: 5000 });
  await search.press('Escape');
  await openSearch.waitFor();
  await surface.locator('aside nav button').first().waitFor();
  assert.equal(bench.isClosed(), false);
  const response = process.env.BENCH_MOCK_REPLY;
  if (response) {
    const transcript = surface.getByTestId('chat-transcript-scroll-viewport').first();
    const replies = transcript.getByText(response, { exact: true });
    await replies.first().waitFor({ timeout: 10000 });
    const before = await replies.count();
    const editor = surface.getByTestId('message-input').locator('[contenteditable="true"]').first();
    await editor.click({ timeout: 10000 });
    await bench.keyboard.type('Is the workspace still connected?', { delay: 15 });
    await bench.keyboard.press('Enter');
    await replies.nth(before).waitFor({ timeout: 30000 });
  }
  if (process.env.BENCH_SCREENSHOT) await bench.screenshot({ path: process.env.BENCH_SCREENSHOT });
  if (process.env.BENCH_TEST_TOOLS === '1') {
    await traceFocus();
    const shortcuts = surface.locator('aside').first();
    await shortcuts.getByRole('button', { name: 'New terminal' }).click({ timeout: 5000 });
    await surface.locator('.terminal-content:visible').first().waitFor({ timeout: 15000 });
    await traceFocus();
    await shortcuts.getByRole('button', { name: 'New Browser' }).click({ timeout: 5000 });
    await surface.getByRole('button', { name: 'Go back', exact: true }).first().waitFor({
      timeout: 15000,
    });
    await traceFocus();
  }
}
