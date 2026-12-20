import type { Locator } from '@playwright/test';
import { activateHoverAction, expect, test } from '../../../test/ct-test';
import ComposerMediaPreview from './dock-composer-media.preview.svelte';
import { readDictationIndicators } from './dock-composer.test-helpers';
import { expectDismissibleLayerArmed } from '../../../test/dismissible-layer';
import type { DockComposerAttachment } from './dock-composer-media-presentation';

async function actions(component: Locator): Promise<string[]> {
  return JSON.parse((await component.getAttribute('data-actions')) ?? '[]');
}

test('media controls request capture and recording without inventing confirmed state', async ({
  mount,
}) => {
  const component = await mount(ComposerMediaPreview);
  const editor = component.getByRole('textbox', { name: 'Message Main' });
  await editor.fill('Keep this draft');
  await component.getByRole('button', { name: 'Capture the screen', exact: true }).click();
  await component.getByRole('button', { name: 'Record the screen', exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Keep this draft');
  expect(await actions(component)).toEqual(['capture', 'record']);
  await expect(component).toHaveAttribute('data-confirmed-recording', 'false');
  await expect(component).toHaveAttribute('data-confirmed-capture', '0');
  await expect(component.locator('[data-dock-media-attachments]')).toHaveCount(0);
});

test('screenshot modes open on hover, capture once with the chosen mode and keep the draft focused', async ({
  mount,
  page,
}) => {
  const component = await mount(ComposerMediaPreview);
  const editor = component.getByRole('textbox');
  await editor.fill('A draft with a caret');
  await component.getByRole('button', { name: 'Capture the screen', exact: true }).hover();
  const menu = page.getByRole('menu', { name: 'Screenshot options' });
  await expect(menu.getByRole('menuitemradio', { name: 'Full screen' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await menu.getByRole('menuitemradio', { name: 'Region' }).click();
  await expect(menu).toBeHidden();
  await expect(editor).toHaveValue('A draft with a caret');
  expect(await actions(component)).toEqual(['capture:region']);
  // The bar keeps the chosen mode: a click captures it again without the menu.
  const region = component.getByRole('button', { name: 'Capture a region', exact: true });
  await expect(region.locator('[data-dock-glyph="region"]')).toBeVisible();
  await region.click();
  expect(await actions(component)).toEqual(['capture:region', 'capture']);
});

test('the open screenshot menu never locks the rest of the dock', async ({ mount, page }) => {
  const component = await mount(ComposerMediaPreview);
  const trigger = component.getByRole('button', { name: 'Capture the screen', exact: true });
  await trigger.focus();
  await trigger.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'Screenshot options' });
  await expect(menu).toBeVisible();
  await expectDismissibleLayerArmed(menu);
  // Another dock control takes the click directly while the picker menu is open.
  await component.getByRole('button', { name: 'Record the screen', exact: true }).click();
  expect(await actions(component)).toEqual(['record']);
});

test('screenshot modes support keyboard choice and return focus to the capture button', async ({
  mount,
  page,
}) => {
  const component = await mount(ComposerMediaPreview);
  const trigger = component.locator('.capture-button');
  await trigger.focus();
  await trigger.press('ArrowUp');
  const menu = page.getByRole('menu', { name: 'Screenshot options' });
  await expect(menu.getByRole('menuitemradio', { name: 'Full screen' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio', { name: 'Window' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  expect(await actions(component)).toEqual(['capture:window']);
  const updated = component.locator('.capture-button');
  await expect(updated).toBeFocused();
  await updated.press('ArrowUp');
  await expect(menu.getByRole('menuitemradio', { name: 'Window' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(updated).toBeFocused();
  expect(await actions(component)).toEqual(['capture:window']);
});

test('without window and region capture the screenshot button stays a plain full-screen button', async ({
  mount,
  page,
}) => {
  const component = await mount(ComposerMediaPreview, {
    props: { state: { captureModes: undefined } },
  });
  const trigger = component.getByRole('button', { name: 'Capture the screen', exact: true });
  await expect(trigger).not.toHaveAttribute('aria-haspopup');
  await trigger.focus();
  await trigger.press('ArrowUp');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await trigger.click();
  expect(await actions(component)).toEqual(['capture']);
});

test('image tiles expose markup, lightbox and keyboard removal through owned callbacks', async ({
  mount,
  page,
}) => {
  const component = await mount(ComposerMediaPreview, { props: { mode: 'captured' } });
  const tile = component.locator('[data-attachment-id="image-one"]');
  const image = tile.getByRole('button', { name: 'Screenshot with 0 marks. Open', exact: true });
  await image.focus();
  await tile.getByRole('button', { name: 'Mark up', exact: true }).click();
  expect(await actions(component)).toEqual(['markup:image-one']);
  await image.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Screenshot with 0 marks. Open' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('img')).toHaveAttribute(
    'src',
    (await image.locator('img').getAttribute('src')) ?? '',
  );
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(image).toBeFocused();
  await image.press('Delete');
  await expect(component.locator('[data-dock-media-attachments]')).toHaveCount(0);
  expect(await actions(component)).toEqual(['markup:image-one', 'remove:image-one']);
});

test('several recordings are separate ordered tiles; removing one keeps the others', async ({
  mount,
}) => {
  const component = await mount(ComposerMediaPreview, {
    props: {
      items: [
        { kind: 'file', owner: 'attachment', id: 'file', name: 'layout-notes.txt' },
        { kind: 'clip', owner: 'evidence', id: 'clip-1', duration: '0:14', recording: false },
        { kind: 'clip', owner: 'evidence', id: 'clip-2', duration: '0:05', recording: false },
        {
          kind: 'image',
          owner: 'evidence',
          id: 'image',
          url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="96" height="62"/%3E',
          markCount: 2,
        },
      ],
    },
  });
  // Screenshots, then recordings in the order they were made, then files.
  expect(
    await component
      .locator('[data-attachment-id]')
      .evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('data-attachment-id'))),
  ).toEqual(['image', 'clip-1', 'clip-2', 'file']);
  const first = component.locator('[data-attachment-id="clip-1"]');
  // The strip can still be sliding tiles into their sorted places, so activate the
  // hover-only action without a pointer the tile could move out from under. Watch the
  // strip, which outlives the removed tile.
  await activateHoverAction(
    first.getByRole('button', { name: 'Remove', exact: true }),
    component.locator('[data-dock-media-attachments]'),
    { requireChange: false },
  );
  expect(await actions(component)).toEqual(['remove:clip-1']);
  await expect(component.locator('[data-attachment-id="clip-2"]')).toBeVisible();
  await expect(component.locator('[data-attachment-id="image"]')).toBeVisible();
  await expect(component.locator('[data-attachment-id="file"]')).toBeVisible();
});

test('pending image previews retain removal and retry before restoring open and markup when ready', async ({
  mount,
  page,
}) => {
  const url =
    'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="96" height="62"/%3E';
  const pending: DockComposerAttachment = {
    kind: 'image',
    owner: 'evidence',
    id: 'pending-image',
    url,
    markCount: 2,
    status: 'placing',
  };
  const component = await mount(ComposerMediaPreview, {
    props: {
      items: [
        pending,
        { kind: 'image', owner: 'evidence', id: 'no-preview', url: '', markCount: 0 },
      ],
    },
  });
  for (const id of ['pending-image', 'no-preview']) {
    const tile = component.locator(`[data-attachment-id="${id}"]`);
    await expect(tile.getByRole('status')).toBeVisible();
    await expect(tile.locator('img')).toHaveCount(0);
    await expect(tile.getByRole('button', { name: /Screenshot/ })).toHaveCount(0);
    await expect(tile.getByRole('button', { name: 'Mark up', exact: true })).toHaveCount(0);
  }
  const noPreview = component.locator('[data-attachment-id="no-preview"]');
  const removePending = noPreview.getByRole('button', { name: 'Remove', exact: true });
  await removePending.focus();
  await expect(removePending).toBeVisible();
  await removePending.press('Enter');
  await expect(noPreview).toHaveCount(0);
  expect(await actions(component)).toEqual(['remove:no-preview']);

  await component.update({
    props: { items: [{ ...pending, url: '', status: 'failed', error: 'Preview unavailable' }] },
  });
  const tile = component.locator('[data-attachment-id="pending-image"]');
  await expect(tile.getByRole('alert')).toBeVisible();
  await activateHoverAction(tile.getByRole('button', { name: 'Retry', exact: true }), tile, {
    requireChange: false,
  });
  expect(await actions(component)).toEqual(['remove:no-preview', 'retry:pending-image']);
  await expect(tile.getByRole('alert')).toBeVisible();
  await expect(tile.locator('img')).toHaveCount(0);

  // A controller acknowledgment supplies a usable preview. The production tile
  // restores its actions without creating another attachment or losing its ID.
  await component.update({ props: { items: [{ ...pending, status: undefined }] } });
  await expect(tile.getByRole('status')).toHaveCount(0);
  const open = tile.getByRole('button', { name: 'Screenshot with 2 marks. Open', exact: true });
  await open.focus();
  await open.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Screenshot with 2 marks. Open' });
  await expect(dialog).toBeVisible();
  await expect
    .poll(() => dialog.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await dialog.getByRole('button', { name: 'Mark up', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await actions(component)).toEqual([
    'remove:no-preview',
    'retry:pending-image',
    'markup:pending-image',
  ]);
  await open.focus();
  await open.press('Delete');
  await expect(tile).toHaveCount(0);
  expect(await actions(component)).toEqual([
    'remove:no-preview',
    'retry:pending-image',
    'markup:pending-image',
    'remove:pending-image',
  ]);
});

test('failed attachment keeps its error and requests retry without removing the tile', async ({
  mount,
}) => {
  const component = await mount(ComposerMediaPreview, {
    props: {
      items: [
        {
          kind: 'file',
          owner: 'attachment',
          id: 'failed-file',
          name: 'recording.webm',
          status: 'failed',
          error: 'Upload interrupted',
        },
      ],
    },
  });
  const tile = component.locator('[data-attachment-id="failed-file"]');
  await expect(tile.getByRole('alert')).toHaveText('Upload interrupted');
  await activateHoverAction(tile.getByRole('button', { name: 'Retry', exact: true }), tile, {
    requireChange: false,
  });
  expect(await actions(component)).toEqual(['retry:failed-file']);
  await expect(tile).toBeVisible();
  await expect(tile.getByRole('alert')).toHaveText('Upload interrupted');
});

test('manually attached editable images expose an edit button on the thumbnail while GIFs and pending images do not', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#1e3a5f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#93c5fd';
    ctx.fillRect(16, 16, 128, 22);
    ctx.fillRect(16, 52, 84, 16);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const gifBase64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const items: DockComposerAttachment[] = [
    {
      kind: 'image',
      owner: 'attachment',
      id: 'manual-png',
      url: `data:image/png;base64,${pngBase64}`,
      markCount: 0,
      file: { name: 'design.png', imageData: pngBase64, imageMimeType: 'image/png' },
    },
    {
      kind: 'image',
      owner: 'attachment',
      id: 'manual-webp',
      url: `data:image/png;base64,${pngBase64}`,
      markCount: 0,
      file: { name: 'hero.webp', imageData: pngBase64, imageMimeType: 'image/webp' },
    },
    {
      kind: 'image',
      owner: 'attachment',
      id: 'manual-gif',
      url: `data:image/gif;base64,${gifBase64}`,
      markCount: 0,
      file: { name: 'loading.gif', imageData: gifBase64, imageMimeType: 'image/gif' },
    },
    {
      kind: 'image',
      owner: 'attachment',
      id: 'manual-placing',
      url: `data:image/png;base64,${pngBase64}`,
      markCount: 0,
      status: 'placing',
      file: { name: 'uploading.png', imageData: pngBase64, imageMimeType: 'image/png' },
    },
  ];
  const component = await mount(ComposerMediaPreview, {
    props: { items, enableEdit: true },
  });

  const pngTile = component.locator('[data-attachment-id="manual-png"]');
  const webpTile = component.locator('[data-attachment-id="manual-webp"]');
  const gifTile = component.locator('[data-attachment-id="manual-gif"]');
  const placingTile = component.locator('[data-attachment-id="manual-placing"]');

  const editButton = pngTile.getByRole('button', { name: 'Edit design.png', exact: true });
  await expect(editButton).toHaveCount(1);
  await expect(webpTile.getByRole('button', { name: 'Edit hero.webp', exact: true })).toHaveCount(
    1,
  );
  await expect(gifTile.getByTestId('attachment-edit')).toHaveCount(0);
  await expect(placingTile.getByTestId('attachment-edit')).toHaveCount(0);

  await activateHoverAction(editButton, pngTile, { requireChange: false });
  expect(await actions(component)).toEqual(['edit:manual-png']);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await pngTile.hover();
  await page.screenshot({ path: info.outputPath('dock-manual-image-hover.png') });
  await page.mouse.move(0, 0);

  // Opening the thumbnail itself still opens the full-size lightbox.
  const openLightbox = pngTile.getByRole('button', {
    name: 'View design.png full size',
    exact: true,
  });
  await openLightbox.focus();
  await openLightbox.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
});

for (const mode of ['idle', 'captured', 'annotating', 'dictating', 'recording'] as const) {
  test(`composer media ${mode} keeps all controls reachable at narrow width`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const component = await mount(ComposerMediaPreview, { props: { mode, width: 320 } });
    const controls = [
      component.getByRole('button', { name: 'Capture the screen', exact: true }),
      component.getByRole('button', {
        name: mode === 'recording' ? 'Stop recording' : 'Record the screen',
        exact: true,
      }),
      component.getByRole('button', {
        name: mode === 'dictating' ? 'Stop dictating' : 'Dictate · hold to talk',
        exact: true,
      }),
      component.getByRole('button', { name: 'Send', exact: true }),
    ];
    const bounds = await component.boundingBox();
    if (!bounds) throw new Error('Missing composer bounds');
    let previousRight = bounds.x;
    for (const control of controls) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      if (!box) throw new Error('Missing control bounds');
      expect(box.x).toBeGreaterThanOrEqual(previousRight);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      previousRight = box.x + box.width;
    }
    if (mode === 'dictating') {
      await expect(
        component.locator('[data-dock-media-footer] [data-dictation-elapsed]'),
      ).toBeVisible();
      await expect
        .poll(() => readDictationIndicators(component))
        .toEqual({
          timerUnclipped: true,
          separate: true,
          meterInsidePill: true,
          allBarsVisible: true,
        });
    }
    await testInfo.attach(`composer-media-${mode}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    expect(await actions(component)).toEqual([]);
  });
}
