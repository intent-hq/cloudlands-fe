import type { Page } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
import NoteMediaEditorHarness from './NoteMediaEditorHarness.svelte';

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
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const component = await mount(NoteMediaEditorHarness, {
      props: { src: await pngDataUrl(page), editable: true },
    });
    const image = component.getByRole('img', { name: alt, exact: true });
    await expect(image).toBeVisible();

    await image.click();

    const dialog = page.getByRole('dialog', { name: /image preview/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('img', { name: alt, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(component.locator('.note-image-node.selected')).toHaveCount(1);
    await expect(component.locator('.ProseMirror')).toBeFocused();
  });
}

test('a double-click on an editable image leaves the lightbox open', async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(NoteMediaEditorHarness, {
    props: { src: await pngDataUrl(page), editable: true },
  });

  await component.getByRole('img', { name: 'Paragraph image', exact: true }).dblclick();

  await expect(page.getByRole('dialog', { name: /image preview/i })).toBeVisible();
});

const webmDataUrl = (page: Page) =>
  page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d')!;
    const recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (let frame = 0; frame < 5; frame++) {
      context.fillStyle = frame % 2 ? '#2772df' : '#1a4f9c';
      context.fillRect(0, 0, 320, 180);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    recorder.stop();
    await stopped;
    const reader = new FileReader();
    reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
    await new Promise((resolve) => (reader.onload = resolve));
    return reader.result as string;
  });

test('a click on an editable note video opens the video lightbox and keeps it selected', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(NoteMediaEditorHarness, {
    props: { src: await pngDataUrl(page), videoSrc: await webmDataUrl(page), editable: true },
  });
  const video = component.getByRole('button', { name: 'Play Demo video' });
  await expect(video).toBeVisible();

  await video.click();

  const dialog = page.getByRole('dialog', { name: /video preview/i });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(component.locator('.note-video-node.selected')).toHaveCount(1);
  await expect(component.locator('.ProseMirror')).toBeFocused();
});

test('Enter on a focused note video opens the lightbox without editing the note', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(NoteMediaEditorHarness, {
    props: { src: await pngDataUrl(page), videoSrc: await webmDataUrl(page), editable: true },
  });
  const blocks = component.getByTestId('note-blocks');
  await expect(blocks).toHaveText('["paragraph","image","video","table","paragraph"]');

  await component.getByRole('button', { name: 'Play Demo video' }).focus();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('dialog', { name: /video preview/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(blocks).toHaveText('["paragraph","image","video","table","paragraph"]');
});

test('a note video can be dragged to a new place in an editable note', async ({ mount, page }) => {
  const component = await mount(NoteMediaEditorHarness, {
    props: { src: await pngDataUrl(page), videoSrc: await webmDataUrl(page), editable: true },
  });
  const video = component.getByRole('button', { name: 'Play Demo video' });
  await expect(video).toBeVisible();

  await video.dragTo(component.getByText('Before the image.'), {
    targetPosition: { x: 4, y: 2 },
  });

  await expect(component.getByTestId('note-blocks')).toHaveText(
    '["video","paragraph","image","table","paragraph"]',
  );
});
