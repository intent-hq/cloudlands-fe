import { readFile } from 'node:fs/promises';
import { expect, installPausedClock, test } from '../../../../test/ct-test';
import MarkdownViewer from '../MarkdownViewer.svelte';

const source = 'https://image.test/recover.png?signature=keep%2Fthis';
const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="teal"/></svg>';

type WorkspaceImageClipboardWindow = Window & {
  workspaceImageCopies: Array<{
    mimeType: string;
    bytes: number[];
    width: number;
    height: number;
  }>;
};

async function workspaceImageChunk() {
  const png = await readFile(
    new URL('../../../../assets/icons/Icon-iOS-Dark-128x128@1x.png', import.meta.url),
  );
  return { content: png.toString('base64'), bytesRead: png.length, size: png.length };
}

for (const isStreaming of [false, true]) {
  test(`decodes an inline workspace image and its lightbox in the browser (${isStreaming ? 'streaming' : 'static'})`, async ({
    mount,
    page,
  }, testInfo) => {
    const chunk = await workspaceImageChunk();
    await page.evaluate(() => {
      const copies: WorkspaceImageClipboardWindow['workspaceImageCopies'] = [];
      (window as WorkspaceImageClipboardWindow).workspaceImageCopies = copies;
      Object.defineProperty(navigator.clipboard, 'write', {
        configurable: true,
        value: async (items: ClipboardItem[]) => {
          for (const item of items) {
            const blob = await item.getType('image/png');
            const bitmap = await createImageBitmap(blob);
            copies.push({
              mimeType: blob.type,
              bytes: [...new Uint8Array(await blob.arrayBuffer())],
              width: bitmap.width,
              height: bitmap.height,
            });
            bitmap.close();
          }
        },
      });
    });
    const component = await mount(MarkdownViewer, {
      hooksConfig: { labsCondensedConversation: true, mockBackend: { 'file.readChunk': chunk } },
      props: {
        content: '![workspace chart](intent://local/file/artifacts/plot.png)',
        workspaceId: 'ws-inline-image',
        isStreaming,
      },
    });
    const inline = component.getByRole('button', { name: 'workspace chart', exact: true });
    await expect
      .poll(() => inline.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
    await expect(component.getByTestId('media-unavailable')).toHaveCount(0);
    await expect(inline).toHaveAttribute(
      'src',
      /^workspace-file:\/\/ws-inline-image\/artifacts\/plot\.png(?:\?.*)?$/,
    );
    const canonicalSource = await inline.getAttribute('src');
    await testInfo.attach('decoded-inline-workspace-image.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });

    await inline.click();
    const dialog = page.getByRole('dialog', { name: /image preview/i });
    const enlarged = dialog.getByRole('img', { name: 'workspace chart', exact: true });
    await expect
      .poll(() => enlarged.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
    await expect(inline).toHaveAttribute('src', canonicalSource!);
    await testInfo.attach('decoded-workspace-lightbox.png', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(inline).toBeFocused();
    await inline.press('Enter');
    await expect
      .poll(() => enlarged.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(inline).toBeFocused();
    await expect(inline).toHaveAttribute('src', canonicalSource!);
    await page.keyboard.press('Tab');
    const options = component.getByRole('button', { name: /image options/i });
    await expect(options).toBeFocused();
    await options.click();
    await page.getByRole('menuitem', { name: /copy image/i }).click();
    await page.waitForFunction(
      () => (window as WorkspaceImageClipboardWindow).workspaceImageCopies.length === 1,
      undefined,
      { polling: 'raf' },
    );
    const copied = await page.evaluate(
      () => (window as WorkspaceImageClipboardWindow).workspaceImageCopies[0],
    );
    const png = Buffer.from(chunk.content, 'base64');
    expect(copied.mimeType).toBe('image/png');
    expect(copied.bytes.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([copied.width, copied.height]).toEqual([png.readUInt32BE(16), png.readUInt32BE(20)]);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(options).toBeFocused();
    await options.click();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /download/i }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe('plot.png');
    const downloaded = await readFile((await download.path())!);
    expect(downloaded).toEqual(png);
    await expect(options).toBeFocused();
    await expect(inline).toHaveAttribute('src', canonicalSource!);
    await testInfo.attach('downloaded-workspace-image.png', {
      body: downloaded,
      contentType: 'image/png',
    });
    await testInfo.attach('workspace-image-actions.json', {
      body: JSON.stringify({
        copied,
        downloadedName: download.suggestedFilename(),
        downloadedBytes: downloaded.length,
      }),
      contentType: 'application/json',
    });
    await testInfo.attach('workspace-image-decoding.json', {
      body: JSON.stringify(
        await inline.evaluate((node: HTMLImageElement) => ({
          source: node.getAttribute('src'),
          decodedSource: node.currentSrc,
          naturalWidth: node.naturalWidth,
          naturalHeight: node.naturalHeight,
        })),
      ),
      contentType: 'application/json',
    });
  });
}

test('replaces decoded workspace images when their workspace or message changes', async ({
  mount,
}, testInfo) => {
  const component = await mount(MarkdownViewer, {
    hooksConfig: {
      labsCondensedConversation: true,
      mockBackend: { 'file.readChunk': await workspaceImageChunk() },
    },
    props: {
      content: '![workspace chart](intent://local/file/artifacts/plot.png)',
      workspaceId: 'ws-image-before',
    },
  });
  const inline = component.getByRole('button', { name: 'workspace chart', exact: true });
  await expect
    .poll(() => inline.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);
  const before = await inline.getAttribute('src');
  const beforeDecoded = await inline.evaluate((node: HTMLImageElement) => node.currentSrc);
  await component.update({ props: { workspaceId: 'ws-image-after' } });
  await expect(inline).toHaveAttribute(
    'src',
    /^workspace-file:\/\/ws-image-after\/artifacts\/plot\.png(?:\?.*)?$/,
  );
  await expect
    .poll(() => inline.evaluate((node: HTMLImageElement) => node.currentSrc))
    .not.toBe(beforeDecoded);
  await expect
    .poll(() => inline.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);
  await expect(component.locator('img')).toHaveCount(1);
  await expect(component.getByTestId('media-unavailable')).toHaveCount(0);
  const after = await inline.getAttribute('src');
  const afterDecoded = await inline.evaluate((node: HTMLImageElement) => node.currentSrc);
  expect(after).not.toBe(before);
  await component.update({ props: { content: 'The image was removed from this message.' } });
  await expect(component.locator('img')).toHaveCount(0);
  await expect(component.getByRole('button', { name: /retry/i })).toHaveCount(0);
  await testInfo.attach('workspace-image-replacement.json', {
    body: JSON.stringify({
      before,
      after,
      beforeDecoded,
      afterDecoded,
      remainingImages: await component.locator('img').count(),
    }),
    contentType: 'application/json',
  });
});

for (const isStreaming of [false, true]) {
  test(`recovers a transient image failure (${isStreaming ? 'streaming' : 'static'})`, async ({
    mount,
    page,
  }, testInfo) => {
    const requests: string[] = [];
    await page.route(source, async (route) => {
      requests.push(route.request().url());
      await route.fulfill(
        requests.length === 1
          ? { status: 503, body: 'Temporarily unavailable' }
          : { status: 200, contentType: 'image/svg+xml', body: image },
      );
    });
    const component = await mount(MarkdownViewer, {
      props: {
        content: `![chart](${source})`,
        isStreaming,
        media: { [source]: { width: 80, height: 40 } },
      },
    });
    await expect(component.locator('img')).toHaveJSProperty('naturalWidth', 80);
    await expect(component.getByTestId('media-unavailable')).toHaveCount(0);
    await expect(component.locator('[data-loaded]')).toHaveAttribute('data-loaded', 'true');
    expect(requests).toEqual([source, source]);
    await testInfo.attach('recovered-image.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await testInfo.attach('image-requests.json', {
      body: JSON.stringify(requests),
      contentType: 'application/json',
    });
  });
}

test('bounds persistent failures and lets the reader retry without reattaching', async ({
  mount,
  page,
}, testInfo) => {
  let available = false;
  const requests: string[] = [];
  await page.route(source, async (route) => {
    requests.push(route.request().url());
    await route.fulfill(
      available
        ? { status: 200, contentType: 'image/svg+xml', body: image }
        : { status: 404, body: 'Not available yet' },
    );
  });
  const component = await mount(MarkdownViewer, { props: { content: `![chart](${source})` } });
  const retry = component.getByRole('button', { name: /retry/i });
  await expect(retry).toBeVisible();
  expect(requests).toHaveLength(3);
  // eslint-disable-next-line intent/no-unpaused-clock-in-ct -- checks no retry fires within 10 s; extra elapsed time only makes that stricter
  await page.clock.install();
  await page.clock.fastForward(10_000);
  expect(requests).toHaveLength(3);
  available = true;
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(component.locator('img')).toHaveJSProperty('naturalWidth', 80);
  await expect(retry).toHaveCount(0);
  await expect(component.locator('img')).toBeFocused();
  expect(requests).toHaveLength(4);
  await testInfo.attach('manual-retry.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('image-requests.json', {
    body: JSON.stringify(requests),
    contentType: 'application/json',
  });
});

for (const removal of ['content', 'unmount'] as const) {
  test(`cancels pending retry after ${removal}`, async ({ mount, page }, testInfo) => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    await page.route(source, async (route) => {
      requests += 1;
      await ready;
      await route.fulfill({ status: 503, body: 'Temporarily unavailable' });
    });
    const component = await mount(MarkdownViewer, { props: { content: `![chart](${source})` } });
    await expect.poll(() => requests).toBe(1);
    await installPausedClock(page);
    release();
    await expect(component.locator('img')).toHaveJSProperty('complete', true);
    if (removal === 'content') await component.update({ props: { content: 'New message.' } });
    else await component.unmount();
    await page.clock.fastForward(10_000);
    expect(requests).toBe(1);
    await testInfo.attach('cancelled-retry.json', {
      body: JSON.stringify({ removal, requests }),
      contentType: 'application/json',
    });
  });
}

test('revoking file authority removes a failed workspace image and its retry', async ({
  mount,
  page,
}, testInfo) => {
  const component = await mount(MarkdownViewer, {
    props: { content: '![chart](intent://local/file/artifacts/plot.png)', workspaceId: 'ws-test' },
  });
  await expect(component.getByRole('button', { name: /retry/i })).toBeVisible();
  await component.update({ props: { allowFileMedia: false } });
  await expect(component.getByRole('button', { name: /retry/i })).toHaveCount(0);
  await expect(component.locator('img[src]')).toHaveCount(0);
  // eslint-disable-next-line intent/no-unpaused-clock-in-ct -- checks no retry fires within 10 s; extra elapsed time only makes that stricter
  await page.clock.install();
  await page.clock.fastForward(10_000);
  await expect(component.locator('img[src]')).toHaveCount(0);
  await testInfo.attach('file-authority-revoked.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
