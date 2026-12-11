import { expect, test } from '../../../../test/ct-test';
import type { Locator } from '@playwright/test';
import PullConflictDialogLayeringHarness from './PullConflictDialogLayeringHarness.svelte';

test.use({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });

async function isHittable(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && el.contains(hit);
  });
}

test('PullConflictDialog stays on the shared modal layer with hittable editor menu above it', async ({
  mount,
  page,
}, testInfo) => {
  await mount(PullConflictDialogLayeringHarness);

  const dialog = page.locator('[data-slot="dialog-content"][data-pull-conflict-dialog]');
  await expect(dialog).toBeVisible();

  const openInButton = dialog.getByRole('button', { name: 'Resolve conflicts in another app' });
  await openInButton.click();

  const menu = page.locator('[data-slot="menu-content"]');
  await expect(menu).toBeVisible();

  const vscodeItem = menu.getByRole('menuitem', { name: 'VS Code' });
  await expect(vscodeItem).toBeVisible();
  await expect.poll(() => isHittable(vscodeItem)).toBe(true);

  const layers = await page.evaluate(() => {
    const modalLayerToken = Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--layer-modal'),
      10,
    );
    const overlayEl = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    const dialogEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"][data-pull-conflict-dialog]',
    );
    const menuEl = document.querySelector<HTMLElement>('[data-slot="menu-content"]');
    const z = (el: HTMLElement | null) =>
      el ? Number.parseInt(getComputedStyle(el).zIndex, 10) : NaN;
    return {
      modalLayerToken,
      overlayZ: z(overlayEl),
      dialogZ: z(dialogEl),
      menuZ: z(menuEl),
      hasBodyMarker: document.body.hasAttribute('data-pull-conflict-dialog-open'),
    };
  });

  expect(layers.overlayZ).toBe(layers.modalLayerToken);
  expect(layers.dialogZ).toBe(layers.modalLayerToken);
  expect(layers.menuZ).toBe(layers.modalLayerToken);
  expect(layers.hasBodyMarker).toBe(false);

  await testInfo.attach('pull-conflict-dialog-menu', {
    body: await page.screenshot({ path: testInfo.outputPath('pull-conflict-menu.png') }),
    contentType: 'image/png',
  });

  await vscodeItem.click();
  await expect(menu).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test('PullConflictDialog stacked over NewSpaceModal receives hits and keeps its editor menu hittable', async ({
  mount,
  page,
}, testInfo) => {
  await mount(PullConflictDialogLayeringHarness, { props: { stackedOverNewSpaceModal: true } });

  const newSpace = page.locator('[data-slot="dialog-content"][data-new-space-modal]');
  await expect(newSpace).toBeVisible();

  await newSpace.getByRole('button', { name: 'Trigger pull conflict' }).click();

  const conflict = page.locator('[data-slot="dialog-content"][data-pull-conflict-dialog]');
  await expect(conflict).toBeVisible();

  const stacking = await page.evaluate(() => {
    const modalLayerToken = Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--layer-modal'),
      10,
    );
    const newSpaceEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"][data-new-space-modal]',
    );
    const conflictEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"][data-pull-conflict-dialog]',
    );
    const z = (el: HTMLElement | null) =>
      el ? Number.parseInt(getComputedStyle(el).zIndex, 10) : NaN;
    const rect = conflictEl?.getBoundingClientRect();
    const hit = rect
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    return {
      modalLayerToken,
      newSpaceZ: z(newSpaceEl),
      conflictZ: z(conflictEl),
      centerHitInConflict: Boolean(hit && conflictEl?.contains(hit)),
    };
  });

  expect(stacking.newSpaceZ).toBe(stacking.modalLayerToken);
  expect(stacking.conflictZ).toBe(stacking.modalLayerToken);
  expect(stacking.centerHitInConflict).toBe(true);

  await conflict.getByRole('button', { name: 'Resolve conflicts in another app' }).click();
  const cursorItem = page.locator('[data-slot="menu-content"]').getByRole('menuitem', {
    name: 'Cursor',
  });
  await expect(cursorItem).toBeVisible();
  await expect.poll(() => isHittable(cursorItem)).toBe(true);

  await testInfo.attach('pull-conflict-stacked-over-new-space', {
    body: await page.screenshot({ path: testInfo.outputPath('pull-conflict-stacked.png') }),
    contentType: 'image/png',
  });

  await cursorItem.click();
  await expect(page.locator('[data-slot="menu-content"]')).toHaveCount(0);

  await conflict.getByRole('button', { name: /close pull conflict dialog/i }).click();
  await expect(conflict).toHaveCount(0);
  await expect(newSpace).toBeVisible();
  await expect(page.getByTestId('conflict-dismisses')).toHaveText('1');
  await expect(page.getByTestId('new-space-dismisses')).toHaveText('0');
});
