import type { Locator } from '@playwright/experimental-ct-svelte';
import { expect, test, wheelUntilScrolled, expectMotionToSettle } from '../../../../test/ct-test';
import ChatViewportFillHost from './ChatViewportFillHost.svelte';

test.setTimeout(120_000);
test.use({ viewport: { width: 900, height: 1800 } });

test('condensed loading fills the viewport with request reading surfaces instead of an unloaded spacer', async ({
  mount,
  page,
}, info) => {
  const component = await mount(ChatViewportFillHost, {
    props: { condensed: true, scenario: 'automatic', height: 1100 },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect
    .poll(() =>
      viewport.evaluate((node) => {
        const first = [
          ...node.querySelectorAll<HTMLElement>('[data-live-request-conversation]'),
        ].find((row) => row.getBoundingClientRect().height > 0);
        return !!first && first.getBoundingClientRect().top <= node.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  await expect
    .poll(() =>
      viewport.evaluate((node) => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)),
    )
    .toBeLessThan(3);
  await expect(component.getByTestId('chat-older-history-loading')).toHaveCount(0);
  await expect
    .poll(async () => JSON.parse(await component.getByTestId('requests').innerText()).inFlight)
    .toBe(0);
  const result = JSON.parse(await component.getByTestId('requests').innerText());
  expect(result.maxInFlight).toBe(1);
  // Full user bubbles and per-turn replies now supply the reading area. Fill
  // only as many serial pages as their actual rendered height requires.
  expect(result.requests.length).toBeGreaterThan(0);
  expect(result.requests.length).toBeLessThan(8);
  expect(result.requests[0]).toMatchObject({
    agentId: 'primary',
    workspaceId: 'viewport-fill',
    limit: 50,
    projection: 'slim',
    nextToken: 'before-395',
  });
  expect(result.requests[0].aroundMessageId).toBeUndefined();
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(component.locator('[data-request-prompt][data-message-id="m-384"]')).toBeVisible();
  await expect(component.locator('[data-message-id="m-385"]')).toContainText('Message 385.');
  const latestUpdates = component.locator('[data-request-background-group]').last();
  // Seven updates collapse into one summary row; their rows exist only once it opens.
  await expect(latestUpdates.getByTestId('request-background-toggle')).toHaveCount(0);
  const more = latestUpdates.getByTestId('request-background-more-toggle');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toContainText('7 updates');
  for (const [index, request] of result.requests.entries()) {
    expect(request.nextToken).toBe(`before-${395 - 50 * index}`);
  }
  expect(result.requests.every((request: { limit: number }) => request.limit === 50)).toBe(true);
  expect(
    result.requests.every((request: { aroundIndex?: number }) => request.aroundIndex === undefined),
  ).toBe(true);
  await expect(component.getByTestId('chat-virtual-scrollback-spacer')).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(JSON.parse(await component.getByTestId('requests').innerText()).requests.length).toBe(
    result.requests.length,
  );
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toBeFocused();
  await expect(latestUpdates.getByTestId('request-background-toggle')).toHaveCount(7);
  await more.press('Space');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeFocused();
  await expect(latestUpdates.getByTestId('request-background-toggle')).toHaveCount(0);
  await info.attach('condensed-filled-viewport.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('condensed upward paging preserves the visible answer when a delayed page arrives', async ({
  mount,
  page,
}, info) => {
  // Failure intent: prepends can remain inside the 240px older-paging band
  // and legitimately chain. Every page must preserve the same authored
  // node and offset; the chain must stop before exhaustion, without forward
  // repair reads or a jump when the loading indicator retires.
  const component = await mount(ChatViewportFillHost, {
    props: { condensed: true, scenario: 'automatic', height: 700 },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const state = async () => JSON.parse(await component.getByTestId('requests').innerText());
  await expect
    .poll(() =>
      viewport.evaluate((node) => {
        const first = [
          ...node.querySelectorAll<HTMLElement>('[data-live-request-conversation]'),
        ].find((row) => row.getBoundingClientRect().height > 0);
        return !!first && first.getBoundingClientRect().top <= node.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  await page.waitForTimeout(700);
  const initial = await state();
  const before = initial.requests.length;
  // Full visible turns need more than the old reserved current-area fixture's
  // single page. The measured fill remains serial and bounded, never exhaustive.
  expect(before).toBeGreaterThan(0);
  expect(before).toBeLessThan(8);
  expect(initial.maxInFlight).toBe(1);
  expect(initial.requests[0]).toMatchObject({
    agentId: 'primary',
    workspaceId: 'viewport-fill',
    limit: 50,
    projection: 'slim',
    nextToken: 'before-395',
  });
  await expect(component.getByTestId('chat-older-history-loading')).toHaveCount(0);
  await component.update({ props: { controlled: true } });
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  await expect.poll(async () => (await state()).requests.length).toBe(before + 1);
  // Read an authored paragraph after a loaded human prompt. A leading orphan
  // can correctly fold into newly discovered automatic context on the next page.
  // This known human reply's exact node/offset must survive measured paging.
  const visibleAnswer = await viewport.evaluate((node) => {
    const clip = node.getBoundingClientRect();
    const paragraph = [
      ...node.querySelectorAll<HTMLElement>('[data-request-reply] [data-message-id] p'),
    ].find((candidate) => {
      const box = candidate.getBoundingClientRect();
      const section = candidate.closest('[data-live-request-section]');
      return (
        !!section?.querySelector('[data-request-prompt]') &&
        box.height > 0 &&
        box.top >= clip.top &&
        box.bottom <= clip.bottom
      );
    });
    return paragraph
      ? {
          messageId: paragraph.closest<HTMLElement>('[data-message-id]')!.dataset.messageId!,
          text: paragraph.textContent!.trim(),
        }
      : null;
  });
  expect(visibleAnswer).not.toBeNull();
  await info.attach('condensed-upward-authored-anchor.json', {
    body: JSON.stringify(visibleAnswer, null, 2),
    contentType: 'application/json',
  });
  const answer = viewport
    .locator(`[data-message-id="${visibleAnswer!.messageId}"]`)
    .getByText(visibleAnswer!.text, { exact: true });
  await expect(answer).toBeInViewport();
  const anchor = await answer.elementHandle();
  expect(anchor).not.toBeNull();
  const pending = await state();
  expect(pending.inFlight).toBe(1);
  expect(pending.maxInFlight).toBe(1);
  expect(pending.requests.at(-1)).toMatchObject({
    agentId: 'primary',
    workspaceId: 'viewport-fill',
    limit: 50,
    projection: 'slim',
    nextToken: `before-${395 - 50 * before}`,
  });
  await info.attach('condensed-upward-page-pending.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  const offset = await anchor!.evaluate((node) => node!.getBoundingClientRect().top);
  const assertAnswerPreserved = async () => {
    expect(await anchor!.evaluate((node) => node.isConnected)).toBe(true);
    expect(
      Math.abs((await anchor!.evaluate((node) => node.getBoundingClientRect().top)) - offset),
    ).toBeLessThan(2);
    await expect(answer).toBeInViewport();
  };
  let stopped = false;
  for (let releasedPages = 1; releasedPages <= 5; releasedPages++) {
    await component.update({ props: { releasedPages } });
    // A completed page either starts the next controlled backward read or
    // leaves the chain idle. Waiting only for inFlight=0 would deadlock when
    // the next legitimate page is already parked in the fixture transport.
    await expect
      .poll(async () => {
        const current = await state();
        return current.requests.length > before + releasedPages || current.inFlight === 0;
      })
      .toBe(true);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await assertAnswerPreserved();
    await page.waitForTimeout(700);
    await assertAnswerPreserved();
    const current = await state();
    expect(current.maxInFlight).toBe(1);
    expect(current.requests.length).toBeLessThan(8);
    if (current.inFlight === 0) {
      expect(current.requests.length).toBe(before + releasedPages);
      stopped = true;
      break;
    }
    expect(current.inFlight).toBe(1);
    expect(current.requests.length).toBe(before + releasedPages + 1);
  }
  expect(stopped).toBe(true);
  const settled = await state();
  expect(settled.requests.length).toBeGreaterThan(before);
  expect(settled.requests.length).toBeLessThan(8);
  expect(settled.maxInFlight).toBe(1);
  for (const [index, request] of settled.requests.entries()) {
    expect(request).toMatchObject({
      agentId: 'primary',
      workspaceId: 'viewport-fill',
      limit: 50,
      projection: 'slim',
      nextToken: `before-${395 - 50 * index}`,
    });
    expect(request.aroundMessageId).toBeUndefined();
    expect(request.aroundIndex).toBeUndefined();
  }
  await expect(component.getByTestId('chat-older-history-loading')).toHaveCount(0);
  await page.waitForTimeout(700);
  expect((await state()).requests.length).toBe(settled.requests.length);
  expect((await state()).inFlight).toBe(0);
  await assertAnswerPreserved();
  await expect(answer).toBeInViewport();
  await expect(component.getByTestId('chat-virtual-scrollback-spacer')).toHaveCount(0);
  await info.attach('condensed-upward-page.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await anchor!.dispose();
});

test('condensed unread fill stops at capacity and outer upward input continues without a forward repair loop', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      condensed: true,
      // Older authored updates stay inside Worked, so this history remains
      // underfilled until the resident-message cap stops passive paging.
      scenario: 'long-response',
      height: 900,
      progressive: 700,
      received: 1,
      lastSeen: 'm-0',
    },
  });
  await expect(component.locator('[data-message-id="m-699"]').first()).toBeVisible();
  await component.update({ props: { received: 20, complete: true } });
  const state = async () => JSON.parse(await component.getByTestId('requests').innerText());
  // These endpoints require ten initial or four/five round-trip serial pages.
  // Under full-suite load the old five-second waits expired mid-transfer
  // (after-646 or before-78), before the final page could reach the DOM.
  // Bound each whole chain without changing the exact cap or idle checks.
  const pageChainTimeout = 20_000;
  await expect
    .poll(async () => (await state()).requests.length, { timeout: pageChainTimeout })
    .toBe(10);
  await expect.poll(async () => (await state()).inFlight).toBe(0);
  await page.waitForTimeout(700);
  expect((await state()).requests.length).toBe(10);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  // A real nested scroll region consumes its own input. Its bubbled events
  // must not acquire an uncapped outer history walk after passive fill stops.
  await viewport.evaluate((node) => {
    const region = document.createElement('div');
    region.tabIndex = 0;
    region.dataset.testid = 'nested-scroll-fixture';
    region.style.cssText = 'overflow-y:auto;max-height:100px;white-space:pre-wrap';
    region.textContent = Array.from({ length: 100 }, (_, index) => `Nested detail ${index}.`).join(
      '\n',
    );
    node.querySelector('[data-message-id="m-699"]')!.append(region);
  });
  const inner = component.getByTestId('nested-scroll-fixture');
  await inner.focus();
  await page.keyboard.press('End');
  // End scrolls natively over several frames. Capture its settled position
  // before testing the opposite wheel direction.
  await expect
    .poll(() => inner.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThan(2);
  const innerTop = await inner.evaluate((node) => node.scrollTop);
  await wheelUntilScrolled(inner, { deltaY: -40 });
  await expect.poll(() => inner.evaluate((node) => node.scrollTop)).toBeLessThan(innerTop);
  await page.waitForTimeout(700);
  expect((await state()).requests.length).toBe(10);
  await inner.evaluate((node) => node.remove());
  await viewport.hover();
  // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- The capped response can underfill the viewport; real upward intent must page even without native scroll room.
  await page.mouse.wheel(0, -40);
  await expect
    .poll(async () => (await state()).requests.length, { timeout: pageChainTimeout })
    .toBeGreaterThan(10);
  await expect(component.locator('[data-message-id="m-0"]').first()).toBeVisible({
    timeout: pageChainTimeout,
  });
  await expect.poll(async () => (await state()).inFlight).toBe(0);
  const loaded = (await state()).requests;
  expect(
    loaded.every((request: { nextToken?: string }) => !request.nextToken?.startsWith('after-')),
  ).toBe(true);
  await page.waitForTimeout(700);
  expect((await state()).requests.length).toBe(loaded.length);
  await expect(component.getByTestId('chat-virtual-scrollback-spacer')).toHaveCount(0);
  // Closing a hole must not leave a stop latch on the next capped window.
  // Two round trips exercise a newly opened gap, not merely the first fill.
  for (let trip = 0; trip < 2; trip++) {
    // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- Exercise downward paging intent at the history edge even when the collapsed response has no native scroll room.
    await page.mouse.wheel(0, 40);
    await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0, {
      timeout: pageChainTimeout,
    });
    await expect.poll(async () => (await state()).inFlight).toBe(0);
    await expect(component.getByTestId('chat-history-gap-load-button')).toHaveCount(0);
    const count = (await state()).requests.length;
    await page.waitForTimeout(700);
    expect((await state()).requests.length).toBe(count);
    if (trip === 0) {
      // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- The capped response can underfill the viewport; real upward intent must page even without native scroll room.
      await page.mouse.wheel(0, -40);
      await expect(component.locator('[data-message-id="m-0"]').first()).toBeVisible({
        timeout: pageChainTimeout,
      });
      await expect.poll(async () => (await state()).inFlight).toBe(0);
      await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(1);
      await expect(component.getByTestId('chat-history-gap-load-button')).toHaveCount(0);
    }
  }
});

test('condensed upward paging past capacity loads via top button without decollapsing superseded updates', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      condensed: true,
      scenario: 'long-updates',
      height: 900,
    },
  });
  const state = async () => JSON.parse(await component.getByTestId('requests').innerText());
  const pageChainTimeout = 20_000;
  // Passive fill stops at HISTORY_SEGMENT_MAX (10 pages of 50) while older updates remain.
  await expect
    .poll(async () => (await state()).requests.length, { timeout: pageChainTimeout })
    .toBe(10);
  await expect.poll(async () => (await state()).inFlight).toBe(0);
  await expect(component.locator('[data-surfaced-update-reply]')).toHaveCount(1);
  await expect(component.locator('[data-surfaced-update-reply]')).toContainText('Message 699.');
  const loadOlder = component.getByTestId('chat-older-history-load-button');
  await expect(loadOlder).toBeVisible();

  // Explicit upward paging walks past the cap and detaches from the tail without
  // decollapsing superseded updates at the detached bottom edge.
  await loadOlder.click();
  await expect(component.locator('[data-request-prompt][data-message-id="m-0"]')).toBeVisible({
    timeout: pageChainTimeout,
  });
  await expect.poll(async () => (await state()).inFlight).toBe(0);
  await expect(loadOlder).toHaveCount(0);
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(1);
  await expect(component.locator('[data-surfaced-update-reply]')).toHaveCount(0);

  // Returning to the tail restores the true closing answer.
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await viewport.hover();
  // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- Exercise downward paging intent when the collapsed updates group underfills the viewport.
  await page.mouse.wheel(0, 40);
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0, {
    timeout: pageChainTimeout,
  });
  await expect(component.locator('[data-surfaced-update-reply]')).toHaveCount(1);
  await expect(component.locator('[data-surfaced-update-reply]')).toContainText('Message 699.');
});

test('fills with serial five-row pages despite virtual spacers, then stays at the bottom', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      viewport.evaluate((node) => {
        const first = node.querySelector<HTMLElement>('[data-message-id]');
        // With the newest row bottom-pinned, real content reaches the top;
        // a virtual spacer alone cannot satisfy this assertion.
        return !!first && first.getBoundingClientRect().top <= node.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  const before = JSON.parse(await component.getByTestId('requests').innerText());
  expect(before.maxInFlight).toBe(1);
  expect(before.requests.every((request: { limit: number }) => request.limit === 5)).toBe(true);
  expect(
    new Set(before.requests.map((request: { nextToken: string }) => request.nextToken)).size,
  ).toBe(before.requests.length);
  await expect
    .poll(() =>
      viewport.evaluate((node) => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)),
    )
    .toBeLessThan(3);
  await page.waitForTimeout(400);
  expect(JSON.parse(await component.getByTestId('requests').innerText()).requests.length).toBe(
    before.requests.length,
  );
  await page.screenshot({
    path: test.info().outputPath('five-message-filled.png'),
    fullPage: true,
  });
  await test.info().attach('five-message-filled.png', {
    path: test.info().outputPath('five-message-filled.png'),
    contentType: 'image/png',
  });
});

test('snapshot refresh preserves the cursor when viewport growth needs more history', async ({
  mount,
  page,
}, testInfo) => {
  const component = await mount(ChatViewportFillHost, { props: { height: 900 } });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const result = async () => JSON.parse(await component.getByTestId('requests').innerText());
  await expect
    .poll(() =>
      viewport.evaluate((node) => {
        const first = node.querySelector<HTMLElement>('[data-message-id]');
        return !!first && first.getBoundingClientRect().top <= node.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  await page.waitForTimeout(400);
  const before = (await result()).requests.length;
  expect(before).toBeGreaterThan(0);
  await component.update({ props: { height: 1600, refreshSnapshot: true } });
  await expect.poll(async () => (await result()).requests.length).toBeGreaterThan(before);
  await expect
    .poll(() =>
      viewport.evaluate((node) => {
        const first = node.querySelector<HTMLElement>('[data-message-id]');
        return !!first && first.getBoundingClientRect().top <= node.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  await page.waitForTimeout(400);
  const { requests, maxInFlight } = await result();
  await testInfo.attach('conversation-requests', {
    body: JSON.stringify({ requests, maxInFlight }, null, 2),
    contentType: 'application/json',
  });
  expect(maxInFlight).toBe(1);
  expect(new Set(requests.map((request: { nextToken: string }) => request.nextToken)).size).toBe(
    requests.length,
  );
  for (const request of requests) {
    expect(request).toMatchObject({
      agentId: 'primary',
      workspaceId: 'viewport-fill',
      limit: 5,
      projection: 'slim',
    });
    expect(request.aroundMessageId).toBeUndefined();
  }
});

test('large hydrated rows need no history, but shrinking their content remeasures', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, { props: { scenario: 'large' } });
  await expect(component.locator('[data-lazy-visible="true"]').first()).toBeVisible();
  await page.waitForTimeout(400);
  expect(JSON.parse(await component.getByTestId('requests').innerText()).requests).toEqual([]);
  await component.update({ props: { scenario: 'large', compact: true } });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThan(0);
});

test('viewport growth fills again and inactive panels fetch nothing', async ({ mount, page }) => {
  const component = await mount(ChatViewportFillHost, { props: { active: false, height: 900 } });
  await page.waitForTimeout(400);
  expect(JSON.parse(await component.getByTestId('requests').innerText()).requests).toEqual([]);
  await component.update({ props: { active: true, height: 900 } });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const count = JSON.parse(await component.getByTestId('requests').innerText()).requests.length;
  await component.update({ props: { active: true, height: 1400 } });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThan(count);
});

for (const scenario of ['error', 'stalled'] as const) {
  test(`${scenario} page stops automatic retries through resize`, async ({ mount, page }) => {
    const component = await mount(ChatViewportFillHost, { props: { scenario, height: 1500 } });
    await expect
      .poll(
        async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
      )
      .toBe(1);
    await page.waitForTimeout(400);
    await component.update({ props: { scenario, height: 1600 } });
    await page.waitForTimeout(400);
    expect(JSON.parse(await component.getByTestId('requests').innerText()).requests.length).toBe(1);
  });
}

test('empty rendered pages advance by cursor and switching cannot continue the old fill', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: { scenario: 'filtered', height: 1400 },
  });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThanOrEqual(3);
  await component.update({ props: { scenario: 'filtered', height: 1400, agent: 'secondary' } });
  await expect
    .poll(async () =>
      JSON.parse(await component.getByTestId('requests').innerText()).requests.some(
        (r: { agentId: string }) => r.agentId === 'secondary',
      ),
    )
    .toBe(true);
  await page.waitForTimeout(800);
  const { requests } = JSON.parse(await component.getByTestId('requests').innerText());
  const switched = requests.findIndex((r: { agentId: string }) => r.agentId === 'secondary');
  expect(
    requests.slice(switched).every((r: { agentId: string }) => r.agentId === 'secondary'),
  ).toBe(true);
});

test('exhaustion stops an underfilled viewport at the first message', async ({ mount, page }) => {
  const component = await mount(ChatViewportFillHost, {
    props: { scenario: 'exhausted', height: 1600 },
  });
  await expect(component.locator('[data-message-id="m-0"]').first()).toBeVisible();
  await page.waitForTimeout(400);
  const result = JSON.parse(await component.getByTestId('requests').innerText());
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0].nextToken).toBe('before-3');
  expect(result.requests[0].limit).toBe(5);
});

test('retained placeholders hydrate before requesting another page', async ({ mount }) => {
  const component = await mount(ChatViewportFillHost, { props: { retained: true, height: 6000 } });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBeGreaterThan(0);
  const result = JSON.parse(await component.getByTestId('requests').innerText());
  expect(result.requests[0].nextToken).toBe('before-60');
  expect(
    result.requests.every((request: { placeholders: number }) => request.placeholders === 0),
  ).toBe(true);
});

for (const scenario of ['gap-error-once', 'gap-error', 'gap-stalled'] as const) {
  test(`${scenario} stops automatic forward paging without a Load more button`, async ({
    mount,
    page,
  }) => {
    const component = await mount(ChatViewportFillHost, { props: { scenario, height: 1600 } });
    const result = async () => JSON.parse(await component.getByTestId('requests').innerText());
    await expect.poll(async () => (await result()).requests.length).toBe(1);
    await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(1);
    await expect(
      component.getByRole('button', { name: 'Load more of the conversation' }),
    ).toHaveCount(0);
    await component.update({ props: { scenario, height: 1700 } });
    await page.waitForTimeout(500);
    const { requests, maxInFlight } = await result();
    expect(requests).toHaveLength(1);
    expect(maxInFlight).toBe(1);
    expect(requests[0]).toMatchObject({ nextToken: 'after-4', limit: 5 });
    // A stopped forward walk never strands the reader: jump-to-latest stays
    // available and returns to the live tail.
    await component.getByRole('button', { name: 'Scroll to bottom' }).click();
    await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
    await expect(component.locator('[data-message-id="m-10"]').first()).toBeVisible();
  });
}

test('a direct message seek shows only the sought window and fills forward from its cursor', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: { scenario: 'seek', height: 1400 },
  });
  await expect(component.locator('[data-lazy-visible="true"]').first()).toBeVisible();
  const result = async () => JSON.parse(await component.getByTestId('requests').innerText());
  await page.waitForTimeout(400);
  expect((await result()).requests).toHaveLength(0);
  await component.getByTestId('seek-middle').click();
  await expect(component.locator('[data-message-id="m-500"]').first()).toBeVisible();
  // This tall viewport naturally continues forward from the sought window.
  // The real helper/saga tests separately cover backward continuation before
  // forward settlement invalidates the opposite cursor.
  await expect
    .poll(async () =>
      (await result()).requests.some(
        (request: { nextToken?: string }) => request.nextToken === 'after-502',
      ),
    )
    .toBe(true);
  const { requests } = await result();
  expect(requests[0]).toMatchObject({ aroundMessageId: 'm-500', limit: 5 });
  expect(
    requests.every(
      (request: { limit: number; nextToken?: string }) =>
        request.limit === 5 && request.nextToken !== 'before-995',
    ),
  ).toBe(true);
  // The live tail stays loaded but is not shown behind the unloaded rows.
  await expect(component.locator('[data-message-id="m-995"]')).toHaveCount(0);
  await expect(component.locator('[data-message-id="m-503"]').first()).toHaveCount(1);
});

async function sampleNewestRow(viewport: Locator) {
  return viewport.evaluate(async (node) => {
    const frames = [];
    for (let i = 0; i < 30; i++) {
      await new Promise(requestAnimationFrame);
      frames.push({
        bottom: node.querySelector('[data-message-id="m-99"]')!.getBoundingClientRect().bottom,
        distance: node.scrollHeight - node.clientHeight - node.scrollTop,
      });
    }
    return frames;
  });
}

test('keeps the newest row anchored after each controlled older page', async ({
  mount,
  page,
}, testInfo) => {
  const component = await mount(ChatViewportFillHost, {
    props: { controlled: true, height: 1600 },
  });
  await expect(component.getByTestId('message-input').locator('.tiptap-editor')).toBeEditable();
  await component.evaluate(() => document.fonts.ready);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const result = async () => JSON.parse(await component.getByTestId('requests').innerText());
  await expect.poll(async () => (await result()).requests.length).toBe(1);
  expect(await viewport.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
  const bottom = await viewport.evaluate(
    (node) => node.querySelector('[data-message-id="m-99"]')!.getBoundingClientRect().bottom,
  );
  const samples = [];
  for (let releasedPages = 1; releasedPages <= 5; releasedPages++) {
    await expect.poll(async () => (await result()).requests.length).toBe(releasedPages);
    const sampling = sampleNewestRow(viewport);
    await component.update({ props: { controlled: true, height: 1600, releasedPages } });
    await expect(
      component.locator(`[data-message-id="m-${95 - releasedPages * 5}"]`).first(),
    ).toHaveCount(1);
    samples.push(await sampling);
  }
  expect(await viewport.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(
    0,
  );
  // Delayed content growth in an already-rendered row must retain the same anchor.
  const hydration = sampleNewestRow(viewport);
  await component.update({
    props: { controlled: true, height: 1600, releasedPages: 5, expanded: true },
  });
  samples.push(await hydration);
  await testInfo.attach('pagination-positions', {
    body: JSON.stringify({ bottom, samples }),
    contentType: 'application/json',
  });
  await page.screenshot({ path: test.info().outputPath('chat-pages-after.png'), fullPage: true });
  await test.info().attach('chat-pages-after.png', {
    path: test.info().outputPath('chat-pages-after.png'),
    contentType: 'image/png',
  });
  expect(Math.max(...samples.flat().map((frame) => Math.abs(frame.bottom - bottom)))).toBeLessThan(
    3,
  );
});

test('keeps the reading row when the user scrolls up with an older page pending', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: { controlled: true, height: 1600 },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const result = async () => JSON.parse(await component.getByTestId('requests').innerText());
  await expect.poll(async () => (await result()).requests.length).toBe(1);
  await component.update({ props: { controlled: true, height: 1600, releasedPages: 1 } });
  await expect.poll(async () => (await result()).requests.length).toBe(2);
  await component.update({ props: { controlled: true, height: 500, releasedPages: 1 } });
  await page.waitForTimeout(500);
  await expect(component.getByTestId('fill-host')).toHaveAttribute('data-following', 'true');
  await wheelUntilScrolled(viewport, { deltaY: -60 });
  await expect
    .poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeGreaterThan(20);
  await page.waitForTimeout(150);
  await expect(component.getByTestId('fill-host')).toHaveAttribute('data-following', 'false');
  const reading = await viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
      (row) => row.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top };
  });
  await component.update({ props: { controlled: true, height: 500, releasedPages: 2 } });
  await expect(component.locator('[data-message-id="m-85"]').first()).toHaveCount(1);
  await page.waitForTimeout(500);
  const after = await component.locator(`[data-message-id="${reading.id}"]`).first().boundingBox();
  expect(Math.abs(after!.y - reading.top)).toBeLessThan(5);
  // Regrouped turns can change the content below this row. Follow ownership,
  // rather than a bottom-distance threshold, proves the reader remains in control.
  await expect(component.getByTestId('fill-host')).toHaveAttribute('data-following', 'false');
});

for (const total of [1, 19, 20, 21]) {
  test(`progressive history keeps newest content visible and anchored for ${total} rows`, async ({
    mount,
    page,
  }) => {
    const component = await mount(ChatViewportFillHost, {
      props: { progressive: total, height: 900, controlled: true },
    });
    const viewport = component.getByTestId('chat-transcript-scroll-viewport');
    const newest = component.locator(`[data-message-id="m-${total - 1}"]`).first();
    await expect(newest).toBeVisible();
    const bottom = (await newest.boundingBox())!.y + (await newest.boundingBox())!.height;
    const requests = async () =>
      JSON.parse(await component.getByTestId('requests').innerText()).requests;
    expect(await requests()).toHaveLength(0);
    if (total === 21) {
      await page.screenshot({
        path: test.info().outputPath('chat-progressive-partial.png'),
        fullPage: true,
      });
      await test.info().attach('chat-progressive-partial.png', {
        path: test.info().outputPath('chat-progressive-partial.png'),
        contentType: 'image/png',
      });
    }
    for (let received = 2; received <= Math.min(20, total); received++) {
      await component.update({
        props: { progressive: total, height: 900, controlled: true, received },
      });
      await expect(
        component.locator(`[data-message-id="m-${total - received}"]`).first(),
      ).toHaveCount(1);
      await expect
        .poll(async () => {
          const rect = await newest.boundingBox();
          return Math.abs(rect!.y + rect!.height - bottom);
        })
        .toBeLessThan(3);
      expect(await requests()).toHaveLength(0);
    }
    if (total >= 19)
      expect(await viewport.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await component.update({
      props: {
        progressive: total,
        height: 900,
        controlled: true,
        received: Math.min(20, total),
        complete: true,
      },
    });
    await expect(newest).toBeVisible();
    expect(await requests()).toHaveLength(0);
    if (total === 1) {
      await page.screenshot({
        path: test.info().outputPath('chat-progressive-short.png'),
        fullPage: true,
      });
      await test.info().attach('chat-progressive-short.png', {
        path: test.info().outputPath('chat-progressive-short.png'),
        contentType: 'image/png',
      });
    }
    if (total === 21) {
      await expect(component.getByText('Message 11.', { exact: true })).toBeVisible();
      const layout = await viewport.evaluate((node) =>
        [...node.querySelectorAll<HTMLElement>('[data-message-id]')].map((row) => ({
          id: row.dataset.messageId,
          top: row.getBoundingClientRect().top,
          height: row.getBoundingClientRect().height,
          text: row.innerText,
        })),
      );
      await test.info().attach('progressive-row-layout', {
        body: JSON.stringify(layout),
        contentType: 'application/json',
      });
      expect(layout.map((row) => row.id)).toEqual(
        Array.from({ length: 20 }, (_, index) => `m-${index + 1}`),
      );
      for (let index = 0; index < layout.length; index++) {
        expect(layout[index].text).toContain(`Message ${index + 1}.`);
        if (index > 0) expect(layout[index].top).toBeGreaterThan(layout[index - 1].top);
      }
      await page.screenshot({
        path: test.info().outputPath('chat-progressive-complete.png'),
        fullPage: true,
      });
      await test.info().attach('chat-progressive-complete.png', {
        path: test.info().outputPath('chat-progressive-complete.png'),
        contentType: 'image/png',
      });
      // The pinned user prompt can cover the top assistant line at the bottom
      // position. Scroll to make the complete turn readable in the evidence.
      await wheelUntilScrolled(viewport, { deltaY: -120 });
      await expect(component.getByText('Message 11.', { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await page.screenshot({
        path: test.info().outputPath('chat-progressive-readable.png'),
        fullPage: true,
      });
      await test.info().attach('chat-progressive-readable.png', {
        path: test.info().outputPath('chat-progressive-readable.png'),
        contentType: 'image/png',
      });
    }
  });
}

test('progressive empty history waits for explicit completion without fetching older rows', async ({
  mount,
}) => {
  const component = await mount(ChatViewportFillHost, { props: { progressive: 0 } });
  await expect(component.locator('[data-message-id]')).toHaveCount(0);
  await component.update({ props: { progressive: 0, complete: true } });
  await expect
    .poll(
      async () => JSON.parse(await component.getByTestId('requests').innerText()).requests.length,
    )
    .toBe(0);
});

test('progressive prepends preserve a reader who scrolls away before completion', async ({
  mount,
  page,
}, testInfo) => {
  const component = await mount(ChatViewportFillHost, {
    props: { progressive: 21, received: 12, height: 500, controlled: true },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-20"]').first()).toBeVisible();
  await wheelUntilScrolled(viewport, { deltaY: -160 });
  await expect
    .poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeGreaterThan(80);
  const reading = await viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
      (row) => row.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top };
  });
  for (let received = 13; received <= 20; received++) {
    await component.update({ props: { progressive: 21, received, height: 500, controlled: true } });
    await expect
      .poll(async () =>
        Math.abs(
          (await component.locator(`[data-message-id="${reading.id}"]`).first().boundingBox())!.y -
            reading.top,
        ),
      )
      .toBeLessThan(5);
  }
  await component.update({
    props: { progressive: 21, received: 20, complete: true, height: 500, controlled: true },
  });
  await expect
    .poll(async () =>
      Math.abs(
        (await component.locator(`[data-message-id="${reading.id}"]`).first().boundingBox())!.y -
          reading.top,
      ),
    )
    .toBeLessThan(5);
  await page.screenshot({
    path: testInfo.outputPath('chat-progressive-reader.png'),
    fullPage: true,
  });
  expect(JSON.parse(await component.getByTestId('requests').innerText()).requests).toHaveLength(0);
});

// Unread entry during progressive history: rows arrive newest-first, so until
// the seen marker row arrives every loaded row is unseen and the reading point
// is the top of what has loaded. Entry must land there immediately and must
// not jump once the transfer completes (previously: pinned to the bottom, then
// a late smooth scroll up to the "New messages" divider on completion).
const unreadProps = (lastSeen: string, received: number, complete = false) => ({
  progressive: 21,
  height: 500,
  controlled: true,
  lastSeen,
  received,
  complete,
});
const distanceFromBottom = (viewport: Locator) =>
  viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
const offsetFromViewportTop = (viewport: Locator, selector: string) =>
  viewport.evaluate((node, target) => {
    const element = node.querySelector<HTMLElement>(target);
    if (!element) return null;
    return element.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }, selector);

test('unread entry holds at the oldest loaded unseen row, then never jumps at completion', async ({
  mount,
  page,
}, testInfo) => {
  // Marker m-6: unseen tail m-7..m-20 (taller than the viewport) arrives
  // before the marker row, which is the 15th row delivered.
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-6', 1) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-20"]').first()).toBeVisible();
  for (let received = 2; received <= 14; received++) {
    await component.update({ props: unreadProps('m-6', received) });
    const oldest = `[data-message-id="m-${21 - received}"]`;
    await expect(component.locator(oldest).first()).toHaveCount(1);
    // The oldest loaded row (the earliest unseen row so far) stays in view —
    // with the bottom pinned it would scroll above the viewport.
    await expect
      .poll(async () => {
        const offset = await offsetFromViewportTop(viewport, oldest);
        const height = await viewport.evaluate((node) => node.clientHeight);
        return offset !== null && offset >= -2 && offset < height - 40;
      })
      .toBe(true);
  }
  // Once the loaded content overflows, entry is not pinned to the bottom.
  expect(await distanceFromBottom(viewport)).toBeGreaterThan(40);
  await component.update({ props: unreadProps('m-6', 15) });
  const divider = component.locator('[data-new-messages-divider]');
  await expect(divider).toHaveCount(1);
  await page.waitForTimeout(300);
  const landed = await offsetFromViewportTop(viewport, '[data-new-messages-divider]');
  expect(landed).not.toBeNull();
  for (let received = 16; received <= 20; received++) {
    await component.update({ props: unreadProps('m-6', received) });
    await expect(component.locator(`[data-message-id="m-${21 - received}"]`).first()).toHaveCount(
      1,
    );
  }
  await component.update({ props: unreadProps('m-6', 20, true) });
  // Completion previously triggered the smooth scroll to the divider; give
  // any such late motion time to land before measuring.
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- Completion must not schedule a deferred scroll away from the established divider position.
  await page.waitForTimeout(1200);
  await expect(divider).toBeInViewport();
  const settled = await offsetFromViewportTop(viewport, '[data-new-messages-divider]');
  expect(Math.abs(settled! - landed!)).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: testInfo.outputPath('chat-unread-entry-settled.png'),
    fullPage: true,
  });
});

test('unread entry with a short unseen tail still follows the bottom', async ({ mount }) => {
  // Marker m-17: unseen tail m-18..m-20 fits on screen.
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-17', 1) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  for (let received = 2; received <= 20; received++) {
    await component.update({ props: unreadProps('m-17', received) });
    await expect(component.locator(`[data-message-id="m-${21 - received}"]`).first()).toHaveCount(
      1,
    );
  }
  await component.update({ props: unreadProps('m-17', 20, true) });
  await expect.poll(() => distanceFromBottom(viewport)).toBeLessThan(3);
  await expectMotionToSettle(viewport);
  await expect(component.locator('[data-new-messages-divider]')).toBeInViewport();
  expect(await distanceFromBottom(viewport)).toBeLessThan(3);
});

test('unread entry with the marker older than the initial window stays at the oldest loaded row', async ({
  mount,
  page,
}) => {
  // Marker m-0 is outside the 20-row window; older history exists.
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-0', 1) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  for (let received = 2; received <= 20; received++) {
    await component.update({ props: unreadProps('m-0', received) });
    await expect(component.locator(`[data-message-id="m-${21 - received}"]`).first()).toHaveCount(
      1,
    );
  }
  await expectMotionToSettle(viewport);
  const before = await offsetFromViewportTop(viewport, '[data-message-id="m-1"]');
  expect(before).not.toBeNull();
  expect(before!).toBeGreaterThanOrEqual(-2);
  expect(before!).toBeLessThan(120);
  await component.update({ props: unreadProps('m-0', 20, true) });
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- A missing seen-marker must not trigger a deferred completion scroll away from the oldest resident row.
  await page.waitForTimeout(1200);
  const after = await offsetFromViewportTop(viewport, '[data-message-id="m-1"]');
  expect(Math.abs(after! - before!)).toBeLessThanOrEqual(2);
  expect(await distanceFromBottom(viewport)).toBeGreaterThan(40);
});

test('user scroll during the unread entry hold keeps the reader position through completion', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-6', 12) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-9"]').first()).toHaveCount(1);
  await expect.poll(() => distanceFromBottom(viewport)).toBeGreaterThan(200);
  // Stay clearly away from the bottom so the read position is row-anchored.
  await wheelUntilScrolled(viewport, { deltaY: 60 });
  await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(20);
  const reading = await viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
      (row) => row.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top };
  });
  for (let received = 13; received <= 20; received++) {
    await component.update({ props: unreadProps('m-6', received) });
    await expect(component.locator(`[data-message-id="m-${21 - received}"]`).first()).toHaveCount(
      1,
    );
  }
  await component.update({ props: unreadProps('m-6', 20, true) });
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- Observe that completion cannot reclaim the reader-owned position through a delayed follow or divider scroll.
  await page.waitForTimeout(1200);
  const row = component.locator(`[data-message-id="${reading.id}"]`).first();
  expect(Math.abs((await row.boundingBox())!.y - reading.top)).toBeLessThan(5);
});

test('unread entry hold releases when the seen marker converges to the newest row mid-transfer', async ({
  mount,
  page,
}) => {
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-6', 12) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-9"]').first()).toHaveCount(1);
  // markSeen lands before the original marker row arrives: no divider will
  // ever render, so entry must not stay pinned to the top.
  await component.update({ props: { ...unreadProps('m-6', 12), advanceSeenTo: 'm-20' } });
  for (let received = 13; received <= 20; received++) {
    await component.update({
      props: { ...unreadProps('m-6', received), advanceSeenTo: 'm-20' },
    });
    await expect(component.locator(`[data-message-id="m-${21 - received}"]`).first()).toHaveCount(
      1,
    );
  }
  await component.update({ props: { ...unreadProps('m-6', 20, true), advanceSeenTo: 'm-20' } });
  await expect.poll(() => distanceFromBottom(viewport), { timeout: 3000 }).toBeLessThan(3);
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- The obsolete unread divider must stay absent after deferred transfer-completion effects have run.
  await page.waitForTimeout(300);
  await expect(component.locator('[data-new-messages-divider]')).toHaveCount(0);
});

test('keyboard scrolling releases the unread entry hold', async ({ mount }) => {
  const component = await mount(ChatViewportFillHost, { props: unreadProps('m-6', 12) });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-9"]').first()).toHaveCount(1);
  await expect.poll(() => distanceFromBottom(viewport)).toBeGreaterThan(200);
  // A scroll key pressed with focus inside the transcript (the container's
  // keyboard scroll-intent contract, shared with followBottom).
  await component
    .locator('[data-message-id="m-10"]')
    .first()
    .dispatchEvent('keydown', { key: 'PageDown', bubbles: true });
  await viewport.evaluate((node) => {
    node.scrollTop = 60;
  });
  await expectMotionToSettle(viewport);
  const reading = await viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
      (row) => row.getBoundingClientRect().top >= top,
    )!;
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top };
  });
  // The next prepend must not snap the viewport back to the top.
  await component.update({ props: unreadProps('m-6', 13) });
  await expect(component.locator('[data-message-id="m-8"]').first()).toHaveCount(1);
  await expectMotionToSettle(viewport, { quietMs: 300 });
  const row = component.locator(`[data-message-id="${reading.id}"]`).first();
  expect(Math.abs((await row.boundingBox())!.y - reading.top)).toBeLessThan(5);
});
