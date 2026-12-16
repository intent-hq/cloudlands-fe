import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from '../../test/ct-test';
import Harness from './DaemonAuditHarness.svelte';

for (const state of [
  'daemon-starting',
  'daemon-preparing-machines',
  'daemon-finalizing',
  'daemon-recovering',
  'daemon-migrating',
  'daemon-start-failed',
  'sidecar-launching',
  'external',
  'long-host',
  'startup',
  'limited',
  'updating',
  'guest-offline',
  'guest-offline-rail',
  'guest-revoked',
  'auth-rejected',
  'auth-disabled',
]) {
  test(`daemon ${state} recovery remains readable in a narrow window`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 360, height: 600 });
    // eslint-disable-next-line intent/no-unpaused-clock-in-ct -- skips the overlay show delay; checks only the settled recovery screen
    await page.clock.install();
    await mount(Harness, { props: { state } });
    await page.clock.runFor(2600);
    const overlay = page.getByRole('alertdialog');
    await expect(overlay).toBeVisible();
    if (state.startsWith('guest-')) {
      await expect(page.getByTestId('daemon-stopped-guest-leave')).toBeVisible();
      if (state.startsWith('guest-offline')) {
        await expect(page.getByTestId('daemon-stopped-close-window')).toHaveText(
          state === 'guest-offline-rail' ? 'Switch host' : 'Close window',
        );
      }
      await expect(page.getByTestId('daemon-stopped-spawn-sidecar')).toHaveCount(0);
      await expect(page.getByTestId('daemon-stopped-repair')).toHaveCount(0);
    } else if (state.startsWith('daemon-') && state !== 'daemon-start-failed') {
      // A starting daemon is not lost: no spawn fallback or retry counter.
      await expect(page.getByTestId('daemon-startup-progress')).toBeVisible();
      await expect(page.getByTestId('daemon-stopped-spawn-sidecar')).toHaveCount(0);
      await expect(page.getByTestId('daemon-stopped-retrying')).toHaveCount(0);
      const named = state === 'daemon-recovering' || state === 'daemon-migrating';
      // A named step is indeterminate: a bar with no value, never a percentage.
      await expect(page.getByTestId('daemon-startup-step')).toHaveCount(named ? 1 : 0);
      if (named) {
        await expect(page.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
        await expect(page.getByTestId('daemon-startup-progress')).not.toContainText('%');
      }
      await expect(page.getByTestId('daemon-startup-slow-step')).toHaveCount(
        state === 'daemon-migrating' ? 1 : 0,
      );
    } else if (state === 'sidecar-launching') {
      await expect(page.getByTestId('daemon-sidecar-launching')).toBeVisible();
      await expect(page.getByTestId('daemon-stopped-spawn-sidecar')).toHaveCount(0);
      await expect(page.getByTestId('daemon-stopped-retrying')).toHaveCount(0);
    } else if (state === 'daemon-start-failed') {
      await expect(page.getByTestId('daemon-startup-progress')).toBeVisible();
      await expect(page.getByTestId('daemon-stopped-retrying')).toBeVisible();
    } else if (state.startsWith('auth-')) {
      await expect(page.getByTestId('daemon-stopped-repair')).toBeVisible();
      await expect(page.getByTestId('daemon-stopped-retrying')).toHaveCount(0);
    }
    if (process.env.MODAL_AUDIT_CAPTURE_DIR) {
      const directory = resolve(process.env.MODAL_AUDIT_CAPTURE_DIR);
      await mkdir(directory, { recursive: true });
      await page.screenshot({ path: resolve(directory, `daemon-${state}-light-360.png`) });
    }
    const panel = overlay.locator(':scope > div');
    const bounds = await panel.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    if (state === 'updating') {
      await page.clock.runFor(8000);
      await expect(page.getByTestId('daemon-updating-overlay')).toHaveCount(0);
      await expect(page.getByTestId('daemon-stopped-overlay')).toBeVisible();
    }
  });
}
