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
  console.log('Both agent drafts survived tab switches');
  await first.focus();
  await page.keyboard.press('End');
  const tabs = bar.getByRole('tab');
  assert(await tabs.last().evaluate((node) => node === document.activeElement));
  await page.keyboard.press('ArrowRight');
  assert(await first.evaluate((node) => node === document.activeElement));
  await page.keyboard.press('ArrowLeft');
  assert(await tabs.last().evaluate((node) => node === document.activeElement));
  await page.keyboard.press('Home');
  assert(await first.evaluate((node) => node === document.activeElement));
  assert.equal(await first.getAttribute('aria-selected'), 'false');
  await page.keyboard.press('Space');
  await bar.getByRole('tab', { name: /Coordinator/, selected: true }).waitFor({ timeout: 5000 });
  await editor.waitFor({ timeout: 5000 });
  assert.equal(await first.getAttribute('aria-selected'), 'true');
  console.log('Arrow keys wrapped without switching chat until Space');
  const tabOrder = () => tabs.evaluateAll((nodes) => nodes.map((node) => node.dataset.tabId));
  const original = await tabOrder();
  const moved = [original[1], original[0], ...original.slice(2)];
  await first.focus();
  for (const [direction, expected] of [
    ['Left', original],
    ['Right', moved],
    ['Left', original],
  ]) {
    await page.keyboard.press('Alt+Shift+Arrow' + direction);
    await page.waitForFunction(
      ({ id, index }) => {
        const focused = document.activeElement;
        if (focused?.getAttribute('data-tab-id') !== id) return false;
        const strip = focused.closest('[data-panel-tab-bar]');
        return strip?.querySelectorAll('[role=tab]')[index] === focused;
      },
      { id: original[0], index: expected.indexOf(original[0]) },
      { timeout: 3000 },
    );
    assert.deepEqual(await tabOrder(), expected);
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    assert(
      await first.evaluate((node) => node === document.activeElement),
      direction + ' focus: ' + (await page.evaluate(() => document.activeElement?.className)),
    );
  }
  console.log('Keyboard reordering preserved tab focus, selection and the first-tab boundary');
  const agentTab = bar.getByRole('tab').filter({ has: page.getByText('Agent', { exact: true }) });
  const shortcut = bar.getByRole('navigation').getByRole('button', { name: 'Agent', exact: true });
  await agentTab.focus();
  await page.keyboard.press('Delete');
  await agentTab.waitFor({ state: 'detached', timeout: 5000 });
  await editor.getByText('First unsent draft', { exact: true }).waitFor({ timeout: 5000 });
  await page.waitForFunction(
    (id) => document.activeElement?.getAttribute('data-tab-id') === id,
    await first.getAttribute('data-tab-id'),
    { timeout: 3000 },
  );
  await shortcut.focus({ timeout: 5000 });
  const shortcuts = bar.getByRole('navigation').getByRole('button');
  for (const [key, expected] of [
    ['Home', shortcuts.first()],
    ['ArrowLeft', shortcuts.last()],
    ['ArrowRight', shortcuts.first()],
    ['End', shortcuts.last()],
  ]) {
    await page.keyboard.press(key);
    assert(await expected.evaluate((node) => node === document.activeElement), key);
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    assert.equal(await agentTab.count(), 0);
  }
  await shortcut.focus();
  await page.keyboard.press('Enter');
  await agentTab.waitFor({ timeout: 5000 });
  await shortcut.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await agentTab.getAttribute('aria-selected'), 'true');
  assert.equal(await first.getAttribute('aria-selected'), 'false');
  await page.waitForFunction(
    (id) =>
      document.activeElement?.getAttribute('data-tab-id') === id ||
      document.activeElement?.matches('.tiptap[contenteditable=true]'),
    await agentTab.getAttribute('data-tab-id'),
    { timeout: 3000 },
  );
  console.log('Closed agent reopened as the active tab without a duplicate shortcut');
  await editor.getByText('Second unsent draft', { exact: true }).waitFor({ timeout: 5000 });
  console.log('Both drafts survived closing the inactive agent and reopening it');
  // Reload with the second agent selected. Check it before any click can
  // mask a failure to restore the active conversation.
  const startupErrors = [];
  const captureStartupError = (message) => {
    if (
      message.type() === 'error' &&
      /dock-context:get|Provider discovery requires an admitted host/.test(message.text())
    )
      startupErrors.push(message.text());
  };
  page.on('console', captureStartupError);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await agentTab.waitFor({ timeout: 30000 });
  await editor.getByText('Second unsent draft', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await agentTab.getAttribute('aria-selected'), 'true');
  assert.equal(await first.getAttribute('aria-selected'), 'false');
  for (const [tab, draft] of pairs) {
    await tab.click();
    await editor.getByText(draft, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal((await editor.innerText()).trim(), draft);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  }
  page.off('console', captureStartupError);
  assert.deepEqual(startupErrors, [], 'Workspace reload made an unauthorized startup request');
}
