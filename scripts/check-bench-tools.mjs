// Run in a disposable mock workspace with a visible Coordinator conversation.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchTools({ page }) {
  await openMockBench(page);
  const workspace = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = workspace.getByRole('tab', { name: /Coordinator/, selected: true }).first();
  await chat.waitFor({ timeout: 45000 });
  const shell = workspace.locator('[data-workspace-sidebar-shell]');
  const open = async (section, label) => {
    await shell
      .locator(`[data-sidebar-section-tab="${section}"]:visible`)
      .first()
      .hover({ timeout: 8000 });
    await shell.getByRole('button', { name: label, exact: true }).first().click({ timeout: 8000 });
    await chat.hover();
  };
  const selected = workspace.locator('[data-panel-tab-bar] [role=tab][aria-selected=true]:visible');
  const rightTab = selected.last();
  const checkPositions = async () => {
    await chat.waitFor({ timeout: 8000 });
    assert((await rightTab.boundingBox()).x > (await chat.boundingBox()).x);
  };
  await open('shell', 'New Terminal');
  const terminal = workspace.locator('.xterm-helper-textarea:visible').first();
  await terminal.waitFor({ timeout: 15000 });
  await checkPositions();
  const terminalId = await rightTab.getAttribute('data-tab-id');
  assert(terminalId);
  const count = await selected.count();
  await open('browser', 'New Browser');
  await terminal.waitFor({ state: 'hidden', timeout: 8000 });
  await checkPositions();
  assert.equal(await selected.count(), count);
  assert.notEqual(await rightTab.getAttribute('data-tab-id'), terminalId);
  await workspace.locator(`[data-tab-id="${terminalId}"]`).first().click();
  await terminal.waitFor({ timeout: 8000 });
  await checkPositions();
  const chatPanel = workspace.locator('[data-panel-id]').filter({ has: chat });
  const before = await terminal.elementHandle();
  await chatPanel.getByRole('button', { name: 'Zoom Panel', exact: true }).click();
  await terminal.waitFor({ state: 'hidden', timeout: 5000 });
  await chatPanel.getByRole('button', { name: 'Unzoom Panel', exact: true }).click();
  await terminal.waitFor({ timeout: 5000 });
  assert(await before.evaluate((element) => element.isConnected));
  assert.equal(await rightTab.getAttribute('data-tab-id'), terminalId);
  await checkPositions();
  if (process.env.BENCH_TOOLS_SCREENSHOT)
    await page.screenshot({ path: process.env.BENCH_TOOLS_SCREENSHOT, animations: 'disabled' });
  console.log('Terminal and browser shared the right panel while chat remained selected');
}
