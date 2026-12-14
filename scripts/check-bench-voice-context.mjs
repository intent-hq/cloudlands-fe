import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchVoiceContext({ app, page, userDataDir }) {
  await openMockBench(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        throw new window.DOMException('Test microphone denial', 'NotAllowedError');
      },
    });
  });
  const bench = page.locator('[data-retained-workspace-active=true] [data-bench]');
  const bar = bench
    .locator('[data-panel-tab-bar]')
    .filter({ has: page.getByRole('tab', { name: /Coordinator/ }) })
    .first();
  await bar.getByText('Coordinator', { exact: true }).click({ timeout: 12000 });
  const warning = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: 'Connected to an external intentd daemon' });
  if (await warning.isVisible()) await warning.locator('[data-close-button]').click();
  await bench.getByRole('button', { name: 'Talk to Assistant' }).click({ timeout: 10000 });
  const review = bench.getByRole('region', { name: 'Talk to Assistant' });
  await review.getByText(/Coordinator/).waitFor({ timeout: 5000 });
  const draft = review.locator('textarea');
  await draft.fill('Unsent voice fallback');
  await bar.getByText('Agent', { exact: true }).first().click({ timeout: 5000 });
  await bar.getByRole('tab', { name: /Agent/, selected: true }).waitFor({ timeout: 5000 });
  assert(await review.getByText(/Coordinator/).isVisible());
  await review.getByRole('button', { name: 'Use current tab' }).click();
  await review.getByText(/· Agent$/).waitFor({ timeout: 5000 });
  const selected = bar.getByRole('tab', { name: /Agent/, selected: true });
  await selected.getByRole('button', { name: 'Close tab' }).click({ timeout: 5000 });
  const reopen = bar.getByRole('navigation').getByRole('button', { name: 'Agent', exact: true });
  await reopen.waitFor({ timeout: 5000 });
  await review.getByRole('button', { name: 'Send to Assistant' }).click({ timeout: 5000 });
  await review.getByText(/This context is no longer available/).waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), 'Unsent voice fallback');
  await reopen.click();
  await selected.waitFor({ timeout: 5000 });
  await review.getByRole('button', { name: 'Use current tab' }).click();
  assert.equal(await review.getByText(/This context is no longer available/).count(), 0);
  console.log('Closed target blocked submission and preserved the review for retargeting.');
  await review.getByRole('button', { name: 'Clear context' }).click();
  await review.getByText(/No workspace context/).waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), 'Unsent voice fallback');
  await review.getByRole('button', { name: 'Cancel' }).click();
  await review.waitFor({ state: 'detached', timeout: 5000 });
  await bar.getByText('Coordinator', { exact: true }).click();
  const editor = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.fill('Unsent chat draft');
  // A backward selection exercises both endpoints and the direction of the caret.
  await page.keyboard.press('End');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
  const selection = () =>
    editor.evaluate((el) => {
      const range = window.getSelection();
      if (!range || !el.contains(range.anchorNode) || !el.contains(range.focusNode)) return null;
      return [range.toString(), range.anchorOffset, range.focusOffset];
    });
  const before = await selection();
  assert.equal(before?.[0], 'draft');
  assert(before[1] > before[2]);
  const trigger = () =>
    app.evaluate(({ BrowserWindow }, url) => {
      const renderer = BrowserWindow.getAllWindows()
        .flatMap((frame) => frame.contentView.children)
        .find((child) => child.getVisible() && child.webContents?.getURL() === url)?.webContents;
      if (!renderer) throw new Error('Missing visible Bench renderer');
      renderer.send('assistant-voice:start', { lastActive: true });
    }, page.url());
  await trigger();
  await review.getByText(/Last active context/).waitFor({ timeout: 5000 });
  await draft.fill('Keep this review');
  await trigger();
  await page.evaluate(
    () => new Promise((resolve) => window.requestAnimationFrame(() => resolve())),
  );
  assert.equal(await review.count(), 1);
  assert.equal(await draft.inputValue(), 'Keep this review');
  await review.getByText('Assistant shortcut', { exact: true }).click();
  const key = review.getByRole('textbox', { name: 'System shortcut' });
  if (process.env.BENCH_INVALID_SHORTCUT) {
    await review.getByText('Shortcut unavailable', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await key.inputValue(), process.env.BENCH_INVALID_SHORTCUT);
    await key.fill('');
    await review.getByRole('button', { name: 'Save shortcut' }).click();
    await review
      .getByText('Shortcut unavailable', { exact: true })
      .waitFor({ state: 'detached', timeout: 5000 });
    const prefs = JSON.parse(await readFile(join(userDataDir, 'local-prefs.json'), 'utf8'));
    assert.equal(prefs.assistantVoiceShortcut, null);
    console.log('Cleared unavailable startup shortcut from the temporary profile.');
  }
  await key.fill('InvalidBenchTestKey');
  await review.getByRole('button', { name: 'Save shortcut' }).click();
  const warningText = review.locator('details [role=alert]');
  await warningText.waitFor({ timeout: 5000 });
  assert.equal(
    await warningText.innerText(),
    'This shortcut is unavailable. Your previous shortcut is unchanged.',
  );
  assert.equal(await draft.inputValue(), 'Keep this review');
  assert.equal(await key.inputValue(), 'InvalidBenchTestKey');
  const settings = await page.evaluate(() =>
    window.electronAPI.invoke('assistant-voice:settings', {}),
  );
  assert.equal(settings.accelerator, null);
  await page.keyboard.press('Escape');
  await review.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await editor.innerText(), 'Unsent chat draft');
  assert(await editor.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await selection(), before);
  await bench.getByRole('button', { name: 'Talk to Assistant' }).click();
  await draft.waitFor({ timeout: 5000 });
  assert(await draft.evaluate((node) => node === document.activeElement));
  await page.keyboard.insertText('Typed fallback');
  assert.equal(await draft.inputValue(), 'Typed fallback');
  await review.getByRole('button', { name: 'Cancel' }).click();
  await review.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await editor.innerText(), 'Unsent chat draft');
  assert(await editor.evaluate((node) => node === document.activeElement));
  assert.deepEqual(await selection(), before);
  console.log('Microphone button routed typing to review and Cancel restored chat selection.');
  // The original composer remains mounted while the other agent is selected.
  await trigger();
  await draft.waitFor({ timeout: 5000 });
  await bar.getByText('Agent', { exact: true }).first().click();
  await selected.waitFor({ timeout: 5000 });
  await editor.waitFor({ timeout: 5000 });
  const otherDraft = await editor.innerText();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await review.waitFor({ state: 'detached', timeout: 5000 });
  assert(await selected.isVisible());
  assert.equal(await editor.innerText(), otherDraft);
  assert(
    await page.evaluate(() => !document.activeElement?.closest('[aria-hidden=true], [inert]')),
  );
  await bar.getByText('Coordinator', { exact: true }).click();
  await editor.getByText('Unsent chat draft', { exact: true }).waitFor({ timeout: 5000 });
  console.log('Cancel left the other agent selected and preserved the hidden source draft.');
  await editor.fill('');
  console.log(
    'Repeated shortcut delivery preserved review and chat drafts. Escape restored focus and backward selection.',
  );
  console.log(
    'Voice context stayed fixed until retargeted. Clear preserved typed text. Cancel closed review.',
  );
}
