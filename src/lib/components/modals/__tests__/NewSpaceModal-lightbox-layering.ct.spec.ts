import { expect, test } from '../../../../test/ct-test';
import NewSpaceModalLightboxHarness from './NewSpaceModalLightboxHarness.svelte';

test.use({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });

test('attached image lightbox stacks above the New Workspace modal and receives hits over it', async ({
  mount,
  page,
}, testInfo) => {
  await mount(NewSpaceModalLightboxHarness);

  const modal = page.locator('[data-slot="dialog-content"][data-new-space-modal]');
  await expect(modal).toBeVisible();

  const thumbnail = modal.getByRole('button', { name: /mockup\.png/i });
  await expect(thumbnail).toBeVisible();
  await thumbnail.click();

  const lightbox = page.locator('[data-media-lightbox-root]');
  await expect(lightbox).toBeVisible();

  const layers = await page.evaluate(() => {
    const overlayEl = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    const modalEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"][data-new-space-modal]',
    );
    const portalEl = document.querySelector<HTMLElement>(
      '.portal-container[data-portal-layer="lightbox"]',
    );
    const lightboxEl = document.querySelector<HTMLElement>('[data-media-lightbox-root]');

    const z = (el: HTMLElement | null) =>
      el ? Number.parseInt(getComputedStyle(el).zIndex, 10) : NaN;

    const modalRect = modalEl?.getBoundingClientRect();
    const centerHit = modalRect
      ? document.elementFromPoint(
          modalRect.left + modalRect.width / 2,
          modalRect.top + modalRect.height / 2,
        )
      : null;

    return {
      overlayZ: z(overlayEl),
      modalZ: z(modalEl),
      portalZ: z(portalEl),
      lightboxZ: z(lightboxEl),
      centerHitInLightbox: Boolean(centerHit && lightboxEl?.contains(centerHit)),
      centerHitInModal: Boolean(centerHit && modalEl?.contains(centerHit)),
    };
  });

  expect(layers.overlayZ).toBeLessThan(layers.modalZ);
  expect(layers.portalZ).toBeGreaterThan(layers.modalZ);
  expect(layers.lightboxZ).toBeGreaterThan(layers.modalZ);
  expect(layers.centerHitInLightbox).toBe(true);
  expect(layers.centerHitInModal).toBe(false);

  const closeButton = lightbox.getByRole('button', { name: /close/i });
  const closeHittable = await closeButton.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(closeHittable).toBe(true);

  await testInfo.attach('new-space-modal-lightbox-above', {
    body: await page.screenshot({ path: testInfo.outputPath('lightbox-above-modal.png') }),
    contentType: 'image/png',
  });

  await closeButton.click();
  await expect(lightbox).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('modal-close-count')).toHaveText('0');
});

test('dismissing the attached image lightbox via backdrop click or Escape leaves New Workspace modal open', async ({
  mount,
  page,
}) => {
  await mount(NewSpaceModalLightboxHarness);

  const modal = page.locator('[data-slot="dialog-content"][data-new-space-modal]');
  const thumbnail = modal.getByRole('button', { name: /mockup\.png/i });
  const lightbox = page.locator('[data-media-lightbox-root]');

  await thumbnail.click();
  await expect(lightbox).toBeVisible();

  await lightbox.click({ position: { x: 16, y: 16 } });
  await expect(lightbox).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('modal-close-count')).toHaveText('0');

  await thumbnail.click();
  await expect(lightbox).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(lightbox).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('modal-close-count')).toHaveText('0');

  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('modal-close-count')).toHaveText('1');
});
