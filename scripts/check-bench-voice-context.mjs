import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchVoiceContext({ page }) {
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
  await review.getByRole('button', { name: 'Clear context' }).click();
  await review.getByText(/No workspace context/).waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), 'Unsent voice fallback');
  await review.getByRole('button', { name: 'Cancel' }).click();
  await review.waitFor({ state: 'detached', timeout: 5000 });
  await bar.getByText('Coordinator', { exact: true }).click();
  console.log(
    'Voice context stayed fixed until retargeted. Clear preserved typed text. Cancel closed review.',
  );
}
