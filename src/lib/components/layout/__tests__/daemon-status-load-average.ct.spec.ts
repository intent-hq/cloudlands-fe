import type { Page } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
import DaemonStatusIndicator from '../DaemonStatusIndicator.svelte';

const scene = (state: string) => ({
  hooksConfig: { previewScene: { scene: 'daemon-status-indicator', state } },
});

async function openStatusPanel(page: Page) {
  await page.getByRole('button').click();
  await page.getByRole('menuitem', { name: /^Status -/ }).press('ArrowRight');
  const panel = page.getByRole('region', { name: 'Daemon Status', exact: true });
  await expect(panel).toBeVisible();
  await panel.evaluate((element) => window.__INTENT_PREVIEW_CT__.waitForCaptureStability(element));
  return panel;
}

test('Shows host 1m / 5m / 15m load averages directly below CPU', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('healthy'));
  const panel = await openStatusPanel(page);

  const loadRow = panel.getByText('Load average', { exact: true }).locator('..');
  await expect(loadRow).toContainText('1.42, 1.18, 0.95');

  const geometry = await panel.evaluate((section) => {
    const rows = Array.from(section.querySelectorAll('div')).filter((div) =>
      div.classList.contains('justify-between'),
    );
    const labels = rows.map((row) => row.firstElementChild?.textContent?.trim() ?? '');
    return {
      labels,
      overflowsX: section.scrollWidth > section.clientWidth,
    };
  });
  expect(geometry.overflowsX).toBe(false);
  const cpuIndex = geometry.labels.indexOf('CPU');
  const loadIndex = geometry.labels.indexOf('Load average');
  expect(cpuIndex).toBeGreaterThanOrEqual(0);
  expect(loadIndex).toBe(cpuIndex + 1);

  await testInfo.attach('status-panel-load-average.png', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
});

test('Formats multi-digit load averages cleanly without overflow', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('high-load-average'));
  const panel = await openStatusPanel(page);

  const loadRow = panel.getByText('Load average', { exact: true }).locator('..');
  await expect(loadRow).toContainText('14.85, 12.40, 10.05');
  const overflowsX = await panel.evaluate((section) => section.scrollWidth > section.clientWidth);
  expect(overflowsX).toBe(false);

  await testInfo.attach('status-panel-high-load-average.png', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
});

test('Hides Load average when the daemon omits it (Windows or older daemon)', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('agent-memory'));
  const panel = await openStatusPanel(page);

  await expect(panel.getByText('CPU', { exact: true })).toBeVisible();
  await expect(panel.getByText('Load average', { exact: true })).toHaveCount(0);
});
