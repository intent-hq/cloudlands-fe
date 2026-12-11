import { expect, test } from '../../../../test/ct-test';
import NewSpaceModalLightboxHarness from './NewSpaceModalLightboxHarness.svelte';

test.use({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });

test('attached image lightbox stacks above New Workspace modal on the shared modal layer', async ({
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
    const modalLayerToken = Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--layer-modal'),
      10,
    );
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
      modalLayerToken,
      overlayZ: z(overlayEl),
      modalZ: z(modalEl),
      portalZ: z(portalEl),
      lightboxZ: z(lightboxEl),
      centerHitInLightbox: Boolean(centerHit && lightboxEl?.contains(centerHit)),
      centerHitInModal: Boolean(centerHit && modalEl?.contains(centerHit)),
    };
  });

  expect(layers.overlayZ).toBe(layers.modalLayerToken);
  expect(layers.modalZ).toBe(layers.modalLayerToken);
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

test('dialog-scoped and modal-band selects stay hittable above New Workspace modal', async ({
  mount,
  page,
}) => {
  await mount(NewSpaceModalLightboxHarness);

  const modal = page.locator('[data-slot="dialog-content"][data-new-space-modal]');
  await expect(modal).toBeVisible();

  await modal.getByRole('combobox', { name: 'Dialog-scoped picker' }).click();
  const beta = page.getByRole('option', { name: 'Beta', exact: true });
  await expect(beta).toBeVisible();
  const betaHittable = await beta.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(betaHittable).toBe(true);
  await beta.click();
  await expect(page.getByTestId('dialog-scoped-choice')).toHaveText('beta');
  await expect(modal).toBeVisible();

  await modal.getByRole('combobox', { name: 'Modal-band picker' }).click();
  const teamB = page.getByRole('option', { name: 'Team B', exact: true });
  await expect(teamB).toBeVisible();
  const teamBHittable = await teamB.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(teamBHittable).toBe(true);
  await teamB.click();
  await expect(page.getByTestId('body-portalled-choice')).toHaveText('team-b');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('modal-close-count')).toHaveText('0');
});

test('nested dialog stacks above New Workspace modal on the shared modal layer and restores parent on close', async ({
  mount,
  page,
}) => {
  await mount(NewSpaceModalLightboxHarness);

  const parent = page.locator('[data-slot="dialog-content"][data-new-space-modal]');
  await expect(parent).toBeVisible();

  await parent.getByRole('button', { name: 'Open nested dialog' }).click();
  const nested = page.getByRole('dialog', { name: 'Nested setup dialog' });
  await expect(nested).toBeVisible();

  const stacking = await page.evaluate(() => {
    const modalLayerToken = Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--layer-modal'),
      10,
    );
    const parentEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"][data-new-space-modal]',
    );
    const nestedEl = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"]:not([data-new-space-modal])',
    );
    const z = (el: HTMLElement | null) =>
      el ? Number.parseInt(getComputedStyle(el).zIndex, 10) : NaN;
    const rect = nestedEl?.getBoundingClientRect();
    const hit = rect
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    return {
      modalLayerToken,
      parentZ: z(parentEl),
      nestedZ: z(nestedEl),
      centerHitInNested: Boolean(hit && nestedEl?.contains(hit)),
    };
  });

  expect(stacking.parentZ).toBe(stacking.modalLayerToken);
  expect(stacking.nestedZ).toBe(stacking.modalLayerToken);
  expect(stacking.centerHitInNested).toBe(true);

  await nested.getByRole('button', { name: 'Confirm nested' }).click();
  await expect(nested).toHaveCount(0);
  await expect(parent).toBeVisible();
  await expect(page.getByTestId('modal-close-count')).toHaveText('0');
});
