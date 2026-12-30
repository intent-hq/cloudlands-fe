import type { Page } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
import DaemonStatusIndicator from '../DaemonStatusIndicator.svelte';

const scene = (state: string) => ({
  hooksConfig: { previewScene: { scene: 'daemon-status-indicator', state } },
});

async function openStatusPanel(page: Page) {
  await page.getByRole('button').click();
  await page.getByRole('menuitem', { name: /^Status -/ }).press('ArrowRight');
  const panel = page.getByRole('region', { name: 'Status', exact: true });
  await expect(panel).toBeVisible();
  await panel.evaluate((element) => window.__INTENT_PREVIEW_CT__.waitForCaptureStability(element));
  return panel;
}

test('Shows Host CPU, Daemon CPU, and Load average in order', async ({ mount, page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('healthy'));
  const panel = await openStatusPanel(page);

  const hostCpuRow = panel.getByText('Host CPU', { exact: true }).locator('..');
  await expect(hostCpuRow).toContainText('24.6%');
  const daemonCpuRow = panel.getByText('Daemon CPU', { exact: true }).locator('..');
  await expect(daemonCpuRow).toContainText('3.2%');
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
  const hostCpuIndex = geometry.labels.indexOf('Host CPU');
  const daemonCpuIndex = geometry.labels.indexOf('Daemon CPU');
  const loadIndex = geometry.labels.indexOf('Load average');
  expect(hostCpuIndex).toBeGreaterThanOrEqual(0);
  expect(daemonCpuIndex).toBe(hostCpuIndex + 1);
  expect(loadIndex).toBe(daemonCpuIndex + 1);

  await testInfo.attach('status-panel-load-average.png', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
});

test('Formats saturated Host CPU and multi-digit load averages cleanly without overflow', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('high-load-average'));
  const panel = await openStatusPanel(page);

  const hostCpuRow = panel.getByText('Host CPU', { exact: true }).locator('..');
  await expect(hostCpuRow).toContainText('100.0%');
  const daemonCpuRow = panel.getByText('Daemon CPU', { exact: true }).locator('..');
  await expect(daemonCpuRow).toContainText('3.2%');
  const loadRow = panel.getByText('Load average', { exact: true }).locator('..');
  await expect(loadRow).toContainText('14.85, 12.40, 10.05');
  const overflowsX = await panel.evaluate((section) => section.scrollWidth > section.clientWidth);
  expect(overflowsX).toBe(false);

  await testInfo.attach('status-panel-high-load-average.png', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
});

test('Hides Host CPU and Load average when the daemon omits them (older daemon)', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(DaemonStatusIndicator, scene('agent-memory'));
  const panel = await openStatusPanel(page);

  await expect(panel.getByText('Daemon CPU', { exact: true })).toBeVisible();
  await expect(panel.getByText('Host CPU', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('Load average', { exact: true })).toHaveCount(0);
});
