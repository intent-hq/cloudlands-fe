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
    const [buttonBox, viewportBox, composerBox] = await Promise.all([
      button.boundingBox(),
      viewport.boundingBox(),
      page.getByTestId('chat-composer-shell').boundingBox(),
    ]);
    if (!buttonBox || !viewportBox || !composerBox) throw new Error('Missing chat geometry');
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(composerBox.y);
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

for (const scenario of [
  {
    name: 'condensed with watch tray (light 900)',
    theme: 'light',
    width: 900,
    reducedMotion: 'no-preference',
    withWatchTray: true,
  },
  {
    name: 'condensed with watch tray (dark 360)',
    theme: 'dark',
    width: 360,
    reducedMotion: 'no-preference',
    withWatchTray: true,
  },
  {
    name: 'condensed with watch tray (reduced motion)',
    theme: 'light',
    width: 900,
    reducedMotion: 'reduce',
    withWatchTray: true,
  },
  {
    name: 'condensed without watch tray (light 900)',
    theme: 'light',
    width: 900,
    reducedMotion: 'no-preference',
    withWatchTray: false,
  },
] as const) {
  test(`floating latest button: ${scenario.name}`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 760 });
    await page.emulateMedia({ reducedMotion: scenario.reducedMotion });
    const component = await mount(ChatMessageNavigatorIntegrationHost, {
      props: {
        theme: scenario.theme,
        condensed: true,
        withWatchTray: scenario.withWatchTray,
      },
    });
    const viewport = page.getByTestId('chat-transcript-scroll-viewport');
    const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
    const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await expect(button).toHaveCount(0);
    if (scenario.withWatchTray) {
      await expect(page.getByTestId('watch-tray')).toBeVisible();
      await expect(page.getByTestId('watch-tray')).toHaveAttribute('data-open', 'false');
    }

    await wheelUntilScrolled(viewport, { deltaY: -1400 });
    await expect(button).toBeVisible();
    await testInfo.attach('scrolled-up', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    // Hit-test the button center to ensure no transparent watch-tray layer intercepts clicks.
    const centerHitIsButton = await button.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const target = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return Boolean(target && (target === el || el.contains(target)));
    });
    expect(centerHitIsButton).toBe(true);

    if (scenario.withWatchTray) {
      // Opening the watch tray hides the jump button and yields pointer events to the tray.
      const firstTab = page.getByTestId('watch-tray-category').first();
      await firstTab.click();
      await expect(page.getByTestId('watch-tray')).toHaveAttribute('data-open', 'true');
      await expect
        .poll(() =>
          button.evaluate(
            (el) => getComputedStyle(el.closest('.jump-to-latest-slot') ?? el).pointerEvents,
          ),
        )
        .toBe('none');
      await testInfo.attach('watch-tray-open', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      // Closing the tray restores the jump button to a visible, clickable state.
      await firstTab.click();
      await expect(page.getByTestId('watch-tray')).toHaveAttribute('data-open', 'false');
      await expect
        .poll(() =>
          button.evaluate((el) => {
            const slot = el.closest('.jump-to-latest-slot') ?? el;
            const style = getComputedStyle(slot);
            return { pointerEvents: style.pointerEvents, opacity: Number(style.opacity) };
          }),
        )
        .toEqual({ pointerEvents: 'auto', opacity: 1 });
    }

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

for (const delayMs of [0, 40]) {
  test(`daemon-condensed detached window (${delayMs}ms RPC): clicking floating scroll-to-bottom loads live tail and scrolls all the way to the end`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 760 });
    const component = await mount(ChatMessageNavigatorIntegrationHost, {
      props: {
        theme: 'light',
        condensed: true,
        daemonCondensedDetached: true,
        daemonCondensedReturnDelayMs: delayMs,
      },
    });
    const viewport = page.getByTestId('chat-transcript-scroll-viewport');
    const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
    const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

    await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
    await expect(button).toBeVisible();

    await button.click();
    await expect(component.getByTestId('condensed-tail-requests')).toHaveText('1');
    await expect(page.getByText('Tail reply 99.', { exact: false })).toBeVisible();
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await expect(button).toHaveCount(0);
  });
}

test('daemon-condensed detached window: pressing End returns to live tail without locking onto detached bottom', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const component = await mount(ChatMessageNavigatorIntegrationHost, {
    props: {
      theme: 'light',
      condensed: true,
      daemonCondensedDetached: true,
      daemonCondensedReturnDelayMs: 60,
    },
  });
  const viewport = page.getByTestId('chat-transcript-scroll-viewport');
  const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
  const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

  await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
  await expect(button).toBeVisible();
  await viewport.evaluate((el) => {
    el.tabIndex = 0;
    el.focus();
  });
  await page.keyboard.press('End');
  await expect(component.getByTestId('condensed-tail-requests')).toHaveText('1');
  await expect(page.getByText('Tail reply 99.', { exact: false })).toBeVisible();
  await expect.poll(gap).toBeLessThanOrEqual(2);
  await expect(button).toHaveCount(0);
});

test('daemon-condensed detached window: failed return-to-tail stays detached and retry lands at bottom', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const component = await mount(ChatMessageNavigatorIntegrationHost, {
    props: {
      theme: 'light',
      condensed: true,
      daemonCondensedDetached: true,
      daemonCondensedReturnDelayMs: 0,
      daemonCondensedFailOnce: true,
    },
  });
  const viewport = page.getByTestId('chat-transcript-scroll-viewport');
  const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
  const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

  await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
  await button.click();
  await expect(component.getByTestId('condensed-tail-requests')).toHaveText('1');
  await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
  await expect(button).toBeVisible();

  await button.click();
  await expect(component.getByTestId('condensed-tail-requests')).toHaveText('2');
  await expect(page.getByText('Tail reply 99.', { exact: false })).toBeVisible();
  await expect.poll(gap).toBeLessThanOrEqual(2);
  await expect(button).toHaveCount(0);
});

test('daemon-condensed detached window: scrolling up mid-flight cancels return-to-tail auto-scroll', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const component = await mount(ChatMessageNavigatorIntegrationHost, {
    props: {
      theme: 'light',
      condensed: true,
      daemonCondensedDetached: true,
      daemonCondensedReturnDelayMs: 400,
    },
  });
  const viewport = page.getByTestId('chat-transcript-scroll-viewport');
  const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
  const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

  await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
  await viewport.evaluate((el) => {
    el.scrollTop = 300;
  });
  await button.click();
  // Scroll up while the 400ms tail fetch is in flight.
  await wheelUntilScrolled(viewport, { deltaY: -120 });

  await expect(component.getByTestId('condensed-tail-requests')).toHaveText('1');
  await expect(page.getByText('Tail reply 80.', { exact: false })).toBeVisible();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await gap()).toBeGreaterThan(100);
  await expect(button).toBeVisible();
});

test('daemon-condensed detached window: return-to-tail supersedes an in-flight aroundMessageId seek', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const component = await mount(ChatMessageNavigatorIntegrationHost, {
    props: {
      theme: 'light',
      condensed: true,
      daemonCondensedDetached: true,
      daemonCondensedReturnDelayMs: 40,
      daemonCondensedInFlightSeek: true,
    },
  });
  const viewport = page.getByTestId('chat-transcript-scroll-viewport');
  const button = page.getByTestId('chat-floating-scroll-to-bottom-button');
  const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

  await expect(page.getByText('Detached 10.', { exact: false })).toBeVisible();
  await expect(button).toBeVisible();

  await button.click();
  await expect(component.getByTestId('condensed-tail-requests')).toHaveText('1');
  await expect(page.getByText('Tail reply 99.', { exact: false })).toBeVisible();
  await expect.poll(gap).toBeLessThanOrEqual(2);
  await expect(button).toHaveCount(0);
});
