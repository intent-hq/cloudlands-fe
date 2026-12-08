import { expect, test } from '../../../../test/ct-test';
import PortalLayerStackingHarness from './PortalLayerStackingHarness.svelte';

test.use({ viewport: { width: 900, height: 650 }, reducedMotion: 'reduce' });

async function computedZ(locator: import('@playwright/experimental-ct-svelte').Locator) {
  return locator.evaluate((el) => {
    const portal = el.closest('.portal-container') ?? el;
    return Number.parseInt(getComputedStyle(portal).zIndex, 10);
  });
}

test('composer popovers and sidebar submenus sit below confirmation modals and leave Cancel hittable', async ({
  mount,
  page,
}, testInfo) => {
  await mount(PortalLayerStackingHarness, { props: { scenario: 'composer-sidebar-vs-modal' } });

  const dialog = page.getByRole('dialog', { name: 'Confirm action' });
  const cancelButton = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await expect(dialog).toBeVisible();
  await expect(cancelButton).toBeVisible();

  const popoverZ = await computedZ(page.getByTestId('composer-popover'));
  const submenuZ = await computedZ(page.getByTestId('sidebar-submenu'));
  const modalZ = await dialog.evaluate((el) => Number.parseInt(getComputedStyle(el).zIndex, 10));

  expect(popoverZ).toBeLessThan(submenuZ);
  expect(submenuZ).toBeLessThan(modalZ);

  const hittable = await cancelButton.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(hittable).toBe(true);

  await testInfo.attach('composer-sidebar-vs-modal', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await cancelButton.click();
  await expect(page.getByTestId('cancel-clicks')).toHaveText('1');
});

test('default HoverCard sits below modals while modal-hosted tooltip HoverCard sits above them', async ({
  mount,
  page,
}) => {
  await mount(PortalLayerStackingHarness, { props: { scenario: 'modal-hosted-hovercard' } });

  const dialog = page.getByRole('dialog', { name: 'Bulk action' });
  await expect(dialog).toBeVisible();

  const modalZ = await dialog.evaluate((el) => Number.parseInt(getComputedStyle(el).zIndex, 10));
  const sidebarHoverZ = await computedZ(page.getByTestId('sidebar-hovercard-body'));
  const modalHoverZ = await computedZ(page.getByTestId('modal-hovercard-body'));

  expect(sidebarHoverZ).toBeLessThan(modalZ);
  expect(modalHoverZ).toBeGreaterThan(modalZ);
});

test('HUD connection overlay, modal, lightbox, tooltip, and drag-overlay follow strict semantic ordering', async ({
  mount,
  page,
}) => {
  await mount(PortalLayerStackingHarness, { props: { scenario: 'hud-and-lightbox-stack' } });

  const connectionZ = await computedZ(page.getByTestId('hud-connection-overlay'));
  const modalZ = await computedZ(page.getByTestId('hud-modal-portal'));
  const lightboxZ = await computedZ(page.getByTestId('lightbox-body'));
  const tooltipZ = await computedZ(page.getByTestId('tooltip-overlay'));
  const dragZ = await computedZ(page.getByTestId('drag-overlay'));

  expect(connectionZ).toBeLessThan(modalZ);
  expect(modalZ).toBeLessThan(lightboxZ);
  expect(lightboxZ).toBeLessThan(tooltipZ);
  expect(tooltipZ).toBeLessThan(dragZ);
});
