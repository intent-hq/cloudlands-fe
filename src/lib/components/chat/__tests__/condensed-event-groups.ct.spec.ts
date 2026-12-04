import type { Locator } from '@playwright/experimental-ct-svelte';
import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';
import { condensedResponseHistory } from '../condensed-transcript.preview-fixtures';

// A reply's own work disclosure controls its response body; authored groups inside the body do not.
const REPLY_WORK_DISCLOSURE =
  '[data-testid="response-group-disclosure"][aria-controls^="conversation-response-"]';

// Updates collapse into one summary row; its per-update rows exist only once it opens.
async function openAllUpdates(root: Locator) {
  const rows = root.getByTestId('request-background-more-toggle');
  await expect(rows.first()).toBeVisible();
  for (const row of await rows.all())
    if ((await row.getAttribute('aria-expanded')) === 'false') await row.press('Enter');
}

test('independent update rows keep the direct reply mounted while sources fold and grow', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 560,
      height: 800,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: condensedResponseHistory,
      liveMessages: condensedResponseHistory,
      liveStreaming: false,
    },
  });
  await expect(component.locator('[data-live-request-conversation]')).toBeVisible();
  const buildRow = component.locator('[data-request-background-update="update-response-hook"]');
  const reviewRow = component.locator('[data-request-background-update="update-response-review"]');
  const updates = buildRow.getByTestId('request-background-toggle');
  const reviewUpdate = reviewRow.getByTestId('request-background-toggle');
  const answer = component.getByText('The change is ready; checks are running.', { exact: true });
  const more = component.getByTestId('request-background-more-toggle');
  // Both updates collapse into one summary row; opening it lists them oldest first.
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  await expect(more).toContainText('2 updates');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toBeFocused();
  await expect(component.getByTestId('request-background-source')).toHaveText([/Build/, /#42/]);
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(reviewUpdate).toHaveAttribute('aria-expanded', 'false');
  await expect(answer).toBeVisible();
  const original = await answer.elementHandle();
  const originalGroup = await component.locator('[data-request-background-group]').elementHandle();
  const build = component.locator('[data-request-reply="update-response-hook"]');
  // The request's closing answer sits below the updates row, outside the fold.
  const review = component.locator('[data-request-reply="surfaced-update-response-review"]');
  await expect(review).toContainText('All checks passed. Ready for your review.');
  await expect(build).toHaveCount(0);
  await expect(buildRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await updates.focus();
  await updates.press('Enter');
  await expect(build.locator('[data-message-id="response-progress"]')).toBeVisible();
  await expect(component.getByRole('region', { name: /Result.*Build/ })).toHaveAttribute(
    'data-request-background-update',
    'update-response-hook',
  );
  await expect(buildRow.getByTestId('request-background-result')).toContainText(
    'The build passed; review is still running.',
  );
  await expect(buildRow.getByRole('heading', { name: /Build/ })).toBeVisible();
  await expect(buildRow.getByTestId('request-background-result')).not.toContainText(
    'All checks passed.',
  );
  await expect(review).toBeVisible();
  await expect(buildRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(build.getByTestId('response-group-disclosure')).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'chat-panel-operational-agent',
          messageId: 'response-hook',
          requestId: 'reply-only-build-source',
        },
      }),
    ),
  );
  const buildSource = component.locator('[data-message-id="response-hook"]');
  // A message link reveals the complete original body directly under the card header.
  await expect(updates).toHaveAttribute('aria-expanded', 'true');
  await expect(buildSource.getByTestId('automated-wake-details')).toBeVisible();
  await expect(buildSource.getByTestId('automated-wake-details')).toContainText('Build completed.');
  await expect(buildSource.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await reviewUpdate.press('Enter');
  await expect(updates).toHaveAttribute('aria-expanded', 'true');
  // The opened row keeps only its trigger; the answer it produced stays surfaced below.
  await expect(reviewRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(reviewRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(review).toContainText('All checks passed. Ready for your review.');
  // The surfaced answer keeps its work trace behind its own Worked disclosure.
  const reviewTrace = review.locator('[data-tool-use-id="final-read"]');
  await review.locator(REPLY_WORK_DISCLOSURE).click();
  await expect(reviewTrace).toBeVisible();
  await info.attach('background-open.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await updates.focus();
  await updates.press('Space');
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(updates).toBeFocused();
  await expect(component.locator('[data-message-id="response-progress"]')).toHaveCount(0);
  await expect(buildRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(reviewRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(answer).toBeVisible();
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  const nextWake = {
    ...condensedResponseHistory.find((message) => message.id === 'response-hook')!,
    id: 'next-build-wake',
    timestamp: '2026-10-22T00:03:00.000Z',
  };
  await component.update({ props: { liveMessages: [...condensedResponseHistory, nextWake] } });
  // A new update joins the open list without folding it or moving the reader's focus.
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(3);
  await expect(updates).toBeFocused();
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(reviewUpdate).toHaveAttribute('aria-expanded', 'true');
  expect(await originalGroup!.evaluate((node) => node.isConnected)).toBe(true);
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(answer).toBeVisible();
  const nextRow = component.locator('[data-request-background-update="update-next-build-wake"]');
  const nextToggle = nextRow.getByTestId('request-background-toggle');
  await expect(nextRow).not.toHaveAttribute('data-message-id', 'next-build-wake');
  await nextToggle.press('Enter');
  await expect(nextRow.locator('[data-message-id="next-build-wake"]')).toHaveCount(1);
  await expect(nextRow).toHaveAccessibleName(/Trigger.*Build/);
  await expect(component.locator('[data-message-id="next-build-wake"]')).toHaveCount(1);
  await expect(nextRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(nextRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(nextRow.getByTestId('response-group-disclosure')).toHaveCount(0);
  await expect(nextRow.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await expect(nextRow.getByTestId('automated-wake-details')).toContainText('Build completed.');
  await expect(nextToggle).toBeFocused();
  await nextToggle.press('Space');
  await expect(nextToggle).toBeFocused();
  await expect(nextRow).not.toHaveAttribute('data-message-id', 'next-build-wake');
  await expect(component.locator('[data-message-id="next-build-wake"]')).toHaveCount(0);
  await expect(reviewUpdate).toHaveAttribute('aria-expanded', 'true');
  await info.attach('background-folded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  const fourthWake = {
    ...nextWake,
    id: 'fourth-build-wake',
    metadata: { ...nextWake.metadata, hookId: 'separate-fourth-build' },
    timestamp: '2026-10-22T00:04:00.000Z',
  };
  await component.update({
    props: { liveMessages: [...condensedResponseHistory, nextWake, fourthWake] },
  });
  // Every update keeps its own row in the open list, oldest first.
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(4);
  await expect(reviewUpdate).toHaveAttribute('aria-expanded', 'true');
  await expect(updates).toBeVisible();
  await expect(updates.getByTestId('request-background-source')).toHaveText(/Build/);
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await updates.press('Enter');
  await expect(reviewTrace).toBeVisible();
  await expect(component.locator('[data-message-id="response-final"]')).toHaveCount(1);
  await component.update({ props: { fullTranscript: true } });
  await expect(updates).toHaveCount(0);
  await expect(
    component.getByText('The change is ready; checks are running.', { exact: true }),
  ).toBeVisible();
  await expect(
    component.getByText('The build passed; review is still running.', { exact: true }),
  ).toBeVisible();
  await expect(component.locator('[data-message-id="next-build-wake"]')).toHaveCount(1);
  await component.update({ props: { fullTranscript: false } });
  await expect(updates).toHaveAttribute('aria-expanded', 'true');
  await expect(reviewUpdate).toHaveAttribute('aria-expanded', 'true');
  await expect(review).toContainText('All checks passed. Ready for your review.');
  await expect(component.locator('[data-message-id="response-hook"]')).toHaveCount(1);
  await expect(component.locator('[data-message-id="response-review"]')).toHaveCount(1);
  await expect(buildRow.getByTestId('request-background-result')).not.toContainText(
    'All checks passed.',
  );
});

test('background groups stop at visible human requests and retain independent disclosure', async ({
  mount,
  page,
}) => {
  // Keep the panel inside the page so only its chat viewport owns wheel input.
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const wake = condensedResponseHistory.find((message) => message.id === 'response-hook')!;
  const reply = (id: string, text: string, timestamp: string) => ({
    id,
    role: 'assistant' as const,
    timestamp,
    contentBlocks: [{ type: 'text' as const, text }],
  });
  const messages = [
    ...condensedResponseHistory,
    { ...condensedResponseHistory[0], id: 'next-question', timestamp: '2026-10-22T00:03:00.000Z' },
    reply(
      'next-direct-answer',
      'The follow-up change is ready; I am watching its build.',
      '2026-10-22T00:03:00.500Z',
    ),
    { ...wake, id: 'next-first-wake', timestamp: '2026-10-22T00:03:01.000Z' },
    reply('next-first-reply', 'I checked the follow-up build.', '2026-10-22T00:03:02.000Z'),
    { ...wake, id: 'next-second-wake', timestamp: '2026-10-22T00:03:03.000Z' },
    reply('next-final-answer', 'The follow-up is ready.', '2026-10-22T00:03:04.000Z'),
  ];
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 560,
      height: 850,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: messages,
      liveMessages: messages,
    },
  });
  // Failure intent: both real human messages stay full user bubbles; an
  // older turn cannot disappear behind a history title or fake Done state.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  for (const id of ['response-question', 'next-question']) {
    await expect(
      component
        .locator(`[data-request-prompt][data-message-id="${id}"]`)
        .getByTestId('user-message-surface'),
    ).toContainText('Finish the change and watch its checks.');
  }
  await expect(component.locator('[data-request-reply="reply-response-initial"]')).toContainText(
    'The change is ready; checks are running.',
  );
  await expect(component.getByTestId('request-status')).toHaveCount(0);
  // Each turn's updates collapse into their own summary row; opened, every run keeps its own row.
  await expect(component.locator('[data-request-background-group]')).toHaveCount(2);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  await openAllUpdates(component);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(4);
  const older = component
    .locator(
      '[data-request-background-group="updates-response-hook"] [data-request-background-update="update-response-hook"]',
    )
    .getByTestId('request-background-toggle');
  const current = component
    .locator(
      '[data-request-background-group="updates-next-first-wake"] [data-request-background-update="update-next-second-wake"]',
    )
    .getByTestId('request-background-toggle');
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  // Reading earlier turns requires upward input. A click's implicit autoscroll
  // does not acquire reader ownership and can race the active bottom follower.
  const readOlder = async () => {
    const deltaY = -(await viewport.evaluate((node) => node.scrollHeight));
    if ((await viewport.evaluate((node) => node.scrollTop)) > 0.5) {
      await wheelUntilScrolled(viewport, { deltaY });
    } else {
      await viewport.hover();
      // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- Repeated reads can already be at the top; retain upward reader intent without requiring impossible native movement.
      await page.mouse.wheel(0, deltaY);
    }
    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeLessThan(2);
    await expect(older).toBeInViewport();
  };
  await expect(older).toHaveAttribute('aria-expanded', 'false');
  await expect(current).toHaveAttribute('aria-expanded', 'false');
  await readOlder();
  await older.click();
  await expect(component.locator('[data-message-id="response-hook"]')).toBeVisible();
  await expect(component.locator('[data-message-id="next-first-wake"]')).toHaveCount(0);
  // This wheel only positions the next human section's control. Compact rows
  // can already fit, so require movement only when there is room to scroll.
  if (
    await viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop > 0.5)
  ) {
    await wheelUntilScrolled(viewport, {
      deltaY: await viewport.evaluate((node) => node.scrollHeight),
    });
  }
  await expect(current).toBeInViewport();
  await current.click();
  await readOlder();
  await older.click();
  await expect(current).toHaveAttribute('aria-expanded', 'true');
  await expect(component.locator('[data-message-id="response-hook"]')).toHaveCount(0);
  // Consecutive build runs keep separate rows: only the opened later run shows its source.
  await expect(component.locator('[data-message-id="next-second-wake"]')).toBeVisible();
  await expect(component.locator('[data-message-id="next-first-wake"]')).toHaveCount(0);
  await expect(component.locator('[data-message-id="next-final-answer"]')).toContainText(
    'The follow-up is ready.',
  );
  await readOlder();
  await older.click();
  await component
    .locator('[data-request-background-update="update-response-review"]')
    .getByTestId('request-background-toggle')
    .press('Enter');
  await expect(component.locator('[data-message-id="response-final"]')).toContainText(
    'All checks passed. Ready for your review.',
  );
  await older.focus();
  await older.press('Space');
  await expect(older).toBeFocused();
  await expect(older).toHaveAttribute('aria-expanded', 'false');
  await expect(current).toHaveAttribute('aria-expanded', 'true');
  await expect(component.locator('[data-request-reply="reply-response-initial"]')).toContainText(
    'The change is ready; checks are running.',
  );
  await older.press('Enter');
  await expect(older).toHaveAttribute('aria-expanded', 'true');
  await expect(current).toHaveAttribute('aria-expanded', 'true');
});

for (const navigation of ['deep-link', 'search'] as const) {
  test(`${navigation} opens the original source in a folded background rail in a narrow panel`, async ({
    mount,
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: {
        width: 300,
        height: 650,
        fullTranscript: false,
        transcriptReady: true,
        cardSeamMessages: condensedResponseHistory,
        liveMessages: condensedResponseHistory,
      },
    });
    const row = component.locator('[data-request-background-update="update-response-review"]');
    const updates = row.getByTestId('request-background-toggle');
    const buildUpdate = component
      .locator('[data-request-background-update="update-response-hook"]')
      .getByTestId('request-background-toggle');
    const more = component.getByTestId('request-background-more-toggle');
    // The updates start collapsed into their summary row.
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(updates).toHaveCount(0);
    if (navigation === 'search') {
      await component
        .getByTestId('chat-transcript-scroll-viewport')
        .click({ position: { x: 4, y: 4 } });
      await page.keyboard.press('ControlOrMeta+f');
      await component
        .getByRole('search', { name: 'Find in panel' })
        .getByRole('textbox')
        .fill('Review completed.');
    } else {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('chat:open-message', {
            detail: {
              agentId: 'chat-panel-operational-agent',
              messageId: 'response-review',
              requestId: 'folded-event-source',
            },
          }),
        ),
      );
    }
    const wake = component.locator('[data-message-id="response-review"]');
    await expect(updates).toHaveAttribute('aria-expanded', 'true');
    await expect(row.locator('[data-message-role="event"]')).toBeVisible();
    await expect(wake.getByText('Review completed.', { exact: true })).toBeVisible();
    await expect(wake).toHaveCount(1);
    // The reveal opens the summary and only the matching update; the build update stays closed.
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(buildUpdate).toHaveAttribute('aria-expanded', 'false');
    await expect(component.locator('[data-request-reply="update-response-hook"]')).toHaveCount(0);
    await buildUpdate.press('Enter');
    await expect(component.locator('[data-request-reply="update-response-hook"]')).toContainText(
      'The build passed; review is still running.',
    );
    // The closing answer is surfaced below the row with its work behind its own disclosure.
    const review = component.locator('[data-request-reply="surfaced-update-response-review"]');
    await expect(review).toContainText('All checks passed. Ready for your review.');
    await expect(row.getByTestId('request-background-result')).toHaveCount(0);
    await review.locator(REPLY_WORK_DISCLOSURE).click();
    // Work rows mount as they scroll into the narrow panel's view.
    await review.getByText('Confirm the last check.').scrollIntoViewIfNeeded();
    await expect(review.locator('[data-tool-use-id="final-read"]')).toBeVisible();
    await info.attach(`${navigation}-background-source.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    if (navigation === 'search') {
      const query = component.getByRole('search', { name: 'Find in panel' }).getByRole('textbox');
      await query.fill('');
      // The reader opened Build inside the list, so the list stays open; search's own reveal closes.
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await expect(updates).toHaveAttribute('aria-expanded', 'false');
      await expect(buildUpdate).toHaveAttribute('aria-expanded', 'true');
      await updates.click();
      await query.fill('Review completed.');
      await expect(wake.getByText('Review completed.', { exact: true })).toBeVisible();
      await query.fill('');
      await expect(updates).toHaveAttribute('aria-expanded', 'true');
      await expect(buildUpdate).toHaveAttribute('aria-expanded', 'true');
    }
    await updates.focus();
    await updates.press('Space');
    await expect(updates).toBeFocused();
    await expect(wake).toHaveCount(0);
    await expect(row.locator('[data-message-role="event"]')).toHaveCount(0);
    await expect(
      component.getByText('The change is ready; checks are running.', { exact: true }),
    ).toBeVisible();
  });
}
