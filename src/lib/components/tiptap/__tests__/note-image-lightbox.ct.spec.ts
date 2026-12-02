import type { Page } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
import NoteImageEditorHarness from './NoteImageEditorHarness.svelte';

const pngDataUrl = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#2772df';
    context.fillRect(0, 0, 320, 200);
    return canvas.toDataURL();
  });

for (const alt of ['Paragraph image', 'Table image']) {
  test(`a click on an editable ${alt.toLowerCase()} opens the lightbox and keeps it selected`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const component = await mount(NoteImageEditorHarness, {
      props: { src: await pngDataUrl(page), editable: true },
    });
    const image = component.getByRole('img', { name: alt, exact: true });
    await expect(image).toBeVisible();

    await image.click();

    const dialog = page.getByRole('dialog', { name: /image preview/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('img', { name: alt, exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('lightbox-open.png') });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(component.locator('.note-image-node.selected')).toHaveCount(1);
    await expect(component.locator('.ProseMirror')).toBeFocused();
  });
}

test('a double-click on an editable image leaves the lightbox open', async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(NoteImageEditorHarness, {
    props: { src: await pngDataUrl(page), editable: true },
  });

  await component.getByRole('img', { name: 'Paragraph image', exact: true }).dblclick();

  await expect(page.getByRole('dialog', { name: /image preview/i })).toBeVisible();
});
