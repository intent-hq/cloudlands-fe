import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import ChatMessageNavigatorIntegrationHost from './ChatMessageNavigatorIntegrationHost.svelte';

function alphaOf(color: string): number {
  const match =
    color.match(/\/\s*([\d.]+)(%?)\s*\)$/) ?? color.match(/^rgba\([^)]*,\s*([\d.]+)()\)$/);
  if (match) return match[2] === '%' ? Number(match[1]) / 100 : Number(match[1]);
  if (/^[a-z]+\([^/]*\)$/.test(color)) return 1;
  throw new Error(`Cannot read alpha from color: ${color}`);
}

for (const scenario of [
  { theme: 'light', width: 900, reducedMotion: 'no-preference' },
  { theme: 'dark', width: 360, reducedMotion: 'no-preference' },
  { theme: 'light', width: 900, reducedMotion: 'reduce' },
] as const) {
  test(`floating latest button: ${scenario.theme} ${scenario.width} ${scenario.reducedMotion}`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 760 });
    await page.emulateMedia({ reducedMotion: scenario.reducedMotion });
    const component = await mount(ChatMessageNavigatorIntegrationHost, {
      props: { theme: scenario.theme },
    });
    const viewport = page.getByTestId('chat-transcript-scroll-viewport');
    const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
    const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await expect(button).toHaveCount(0);
    await wheelUntilScrolled(viewport, { deltaY: -1400 });
    await expect(button).toBeVisible();
    const [buttonBox, inputBox] = await Promise.all([
      button.boundingBox(),
      page.getByTestId('message-input').boundingBox(),
    ]);
    if (!buttonBox || !inputBox) throw new Error('Missing chat geometry');
    // The latest control shares the watch-pill row above the prompt's right edge.
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(inputBox.y);
    expect(inputBox.y - (buttonBox.y + buttonBox.height)).toBeLessThanOrEqual(16);
    expect(
      Math.abs(buttonBox.x + buttonBox.width - (inputBox.x + inputBox.width)),
    ).toBeLessThanOrEqual(1);
    await expect(button).toBeInViewport();
    await testInfo.attach('scrolled-up', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await button.hover();
    await expect
      .poll(() => button.evaluate((el) => getComputedStyle(el).backgroundImage))
      .not.toBe('none');
    expect(alphaOf(await button.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(1);
    await testInfo.attach('hovered', {
      body: await button.screenshot(),
      contentType: 'image/png',
    });

    await button.click();
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await expect(button).toHaveCount(0);
    await component
      .getByTestId('append-streaming-message')
      .evaluate((el: HTMLButtonElement) => el.click());
    await expect(page.getByText('New streamed tail content.', { exact: false })).toBeVisible();
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await expect(button).toHaveCount(0);
    await testInfo.attach('at-latest', { body: await page.screenshot(), contentType: 'image/png' });
  });
}

test('empty chat keeps the floating latest button hidden', async ({ mount, page }) => {
  await mount(ChatMessageNavigatorIntegrationHost, { props: { messages: [] } });
  await expect(page.getByTestId('chat-composer-shell')).toBeVisible();
  await expect(page.getByTestId('chat-floating-scroll-to-bottom-button')).toHaveCount(0);
});
