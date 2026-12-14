import { expect, test } from '../../../../test/ct-test';
import Host from './SimpleRichInputQueueTestHost.svelte';

test('the screenshot picker opens markup and attaches the edited image to the original draft', async ({
  mount,
  page,
}, info) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  const originalImage = await page.evaluate(() => {
    const original = Reflect.get(window, 'electronAPI');
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 420;
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#193049';
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.fillStyle = '#8cb4d3';
    draw.fillRect(60, 60, 600, 54);
    draw.fillRect(60, 171, 360, 24);
    draw.fillRect(60, 219, 480, 24);
    const base64 = canvas.toDataURL('image/png').split(',')[1];
    Reflect.set(window, 'electronAPI', {
      ...original,
      versions: { ...original?.versions, electron: '44.0.0' },
      platform: 'darwin',
      invoke: (channel: string, request: { action: string; mode?: string }) => {
        if (channel !== 'chat-screenshot:control') return original?.invoke?.(channel, request);
        Reflect.set(window, '__captureModes', [
          ...((Reflect.get(window, '__captureModes') as string[] | undefined) ?? []),
          request.mode,
        ]);
        return Promise.resolve(
          request.mode === 'region'
            ? { ok: false, error: 'unavailable', detail: 'cancelled' }
            : {
                ok: true,
                value: {
                  base64,
                  mimeType: 'image/png',
                  width: canvas.width,
                  height: canvas.height,
                },
              },
        );
      },
    });
    return canvas.toDataURL();
  });
  const composer = await mount(Host, { props: { chief: true, queueCount: 0, width: 560 } });
  const editor = page.locator('.tiptap-editor');
  await editor.fill('Can you take a look at this?');
  const capture = page.getByRole('button', { name: 'Take a screenshot', exact: true });
  const menu = page.getByRole('menu', { name: 'Screenshot options' });
  const attachment = page.getByRole('img', { name: 'screenshot.png', exact: true });

  const clip = { x: 0, y: 375, width: 560, height: 185 };
  await expect(capture).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('screenshot-before.png'), clip });
  await composer.update({ props: { enableScreenshotCapture: true } });
  const captureModes = () => page.evaluate(() => Reflect.get(window, '__captureModes') ?? []);
  await capture.click();
  await expect(menu.getByRole('menuitemradio', { name: 'Full screen' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('screenshot-menu.png'), clip });
  await capture.click();
  await expect(menu).toBeHidden();
  expect(await captureModes()).toEqual([]);
  await capture.click();
  await menu.getByRole('menuitemradio', { name: 'Region' }).click();
  await expect(menu).toBeHidden();
  await expect(attachment).toHaveCount(0);
  await expect(editor).toHaveText('Can you take a look at this?');

  expect(await captureModes()).toEqual(['region']);
  await expect(capture).toBeEnabled();
  await capture.focus();
  await capture.press('Enter');
  await expect(menu.getByRole('menuitemradio', { name: 'Region' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const windowMode = menu.getByRole('menuitemradio', { name: 'Window' });
  await windowMode.click();
  const review = page.getByRole('dialog', { name: 'Screenshot', exact: true });
  const canvas = review.getByRole('application');
  await expect(canvas).toBeVisible();
  await review.getByRole('button', { name: 'Box', exact: true }).click();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('No screenshot canvas');
  await page.mouse.move(bounds.x + bounds.width * 0.3, bounds.y + bounds.height * 0.36);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.58, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(review.getByRole('option', { name: 'Mark 1 · Box' })).toBeVisible();
  await review.getByRole('button', { name: 'Pointer', exact: true }).click();
  await expect(review.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('screenshot-markup.png') });
  await review.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(review).toBeHidden();
  await expect(attachment).toBeVisible();
  await expect(attachment).not.toHaveAttribute('src', originalImage);
  await expect(editor).toHaveText('Can you take a look at this?');
  await page.screenshot({ path: info.outputPath('screenshot-attached.png'), clip });
  await page.getByRole('button', { name: 'Remove screenshot.png', exact: true }).click();
  await expect(attachment).toHaveCount(0);
});

test('manually attached images stay closed on attach and open markup from the thumbnail edit button', async ({
  mount,
  page,
}, info) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const pngBytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 420;
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#1b2b3a';
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.fillStyle = '#a7c7e7';
    draw.fillRect(50, 50, 620, 60);
    draw.fillRect(50, 140, 380, 32);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((value) => resolve(value!), 'image/png'),
    );
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  // Minimal 1x1 GIF89a.
  const gifBytes = Array.from(
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  );

  await mount(Host, {
    props: { chief: true, queueCount: 0, width: 560, enableScreenshotCapture: true },
  });
  const editor = page.locator('.tiptap-editor');
  await editor.fill('Check the header spacing in this mockup');

  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles([
    { name: 'mockup.png', mimeType: 'image/png', buffer: Buffer.from(pngBytes) },
    { name: 'spinner.gif', mimeType: 'image/gif', buffer: Buffer.from(gifBytes) },
  ]);

  const review = page.getByRole('dialog', { name: 'Screenshot', exact: true });
  const pngThumb = page.getByRole('img', { name: 'mockup.png', exact: true });
  const gifThumb = page.getByRole('img', { name: 'spinner.gif', exact: true });
  const clip = { x: 0, y: 340, width: 560, height: 220 };

  await expect(pngThumb).toBeVisible();
  await expect(gifThumb).toBeVisible();
  // Manually attached images must NOT automatically open the annotation UI.
  await expect(review).toHaveCount(0);

  const originalSrc = await pngThumb.getAttribute('src');
  expect(originalSrc).toBeTruthy();

  // Editable PNG exposes the Edit button on thumbnail hover; GIF does not.
  const editButton = page.getByRole('button', { name: 'Edit mockup.png', exact: true });
  await expect(editButton).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Edit spinner.gif', exact: true })).toHaveCount(0);

  await pngThumb.hover();
  await page.screenshot({ path: info.outputPath('manual-attach-hover-edit.png'), clip });

  // Open via Edit button, then Close without edits: original stays untouched.
  await editButton.click();
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(review).toBeHidden();
  await expect(pngThumb).toHaveAttribute('src', originalSrc!);

  // Open again, draw a box annotation, and save: thumbnail updates in place.
  await editButton.click();
  const canvas = review.getByRole('application');
  await expect(canvas).toBeVisible();
  await review.getByRole('button', { name: 'Box', exact: true }).click();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('No screenshot canvas');
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.6, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(review.getByRole('option', { name: 'Mark 1 · Box' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('manual-attach-annotation-ui.png') });
  await review.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(review).toBeHidden();
  await expect(pngThumb).toBeVisible();
  await expect(pngThumb).not.toHaveAttribute('src', originalSrc!);
  await expect(editor).toHaveText('Check the header spacing in this mockup');
  await page.screenshot({ path: info.outputPath('manual-attach-after-save.png'), clip });

  // Delete inside the annotation UI removes only the edited image.
  await editButton.click();
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Delete screenshot', exact: true }).click();
  await expect(review).toBeHidden();
  await expect(pngThumb).toHaveCount(0);
  await expect(gifThumb).toBeVisible();
  await expect(editor).toHaveText('Check the header spacing in this mockup');
});
