// Isolated mock Vite stack only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const stack = JSON.parse(
  await readFile(new URL('../../../.dev/sandbox/stack.json', import.meta.url), 'utf8'),
);
assert(stack.mockAgent);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + stack.devPort + '/?bench=1', {
    timeout: 90000,
    waitUntil: 'domcontentloaded',
  });
  const shell = page
    .locator(
      '[data-retained-workspace-active=true] [data-bench], main [data-bench]:not([data-retained-workspace-surface] *)',
    )
    .first();
  const assistant = shell.getByRole('button', { name: 'Assistant', exact: true }).first();
  await assistant.waitFor({ timeout: 60000 });
  const rows = shell.locator('[data-bench-workspace]:not([data-host])');
  await rows.nth(1).waitFor();
  const ids = (
    await rows.evaluateAll((nodes) => nodes.map((n) => JSON.parse(n.dataset.benchWorkspace)[1]))
  ).slice(0, 2);
  await page.evaluate(() => {
    window.loadingPanels = 0;
    new MutationObserver(() => {
      if (
        document.querySelector('[data-bench-loading]') &&
        !document.querySelector('[data-assistant-panels]')
      )
        window.loadingPanels++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  for (const id of [...ids, ...ids]) {
    const row = rows.and(page.locator('[data-bench-workspace*="' + id + '"]')).first();
    await row.click();
    await page
      .locator(
        '[data-retained-workspace-active=true] [data-workspace-surface="' +
          id +
          '"] [data-bench] [data-panel-id]:visible',
      )
      .first()
      .waitFor();
    assert.equal(await row.getAttribute('aria-current'), 'page');
    assert.equal(await assistant.getAttribute('aria-current'), null);
    console.log('selected', id);
    await assistant.click();
    await shell.locator('[data-assistant-panels]:visible').waitFor();
    assert.equal(await assistant.getAttribute('aria-current'), 'page');
  }
  assert(await page.evaluate(() => window.loadingPanels > 0));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
