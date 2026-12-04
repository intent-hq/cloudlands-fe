import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import type { Locator } from '@playwright/experimental-ct-svelte';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';
import { condensedResponseHistory } from '../condensed-transcript.preview-fixtures';

// A reply's own work disclosure controls its response body; authored groups inside the body do not.
const REPLY_WORK_DISCLOSURE =
  '[data-testid="response-group-disclosure"][aria-controls^="conversation-response-"]';

// Updates collapse into one summary row; its per-update rows exist only once it opens.
async function openUpdates(root: Locator) {
  const more = root.getByTestId('request-background-more-toggle');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toBeFocused();
}

test('a system recovery wake keeps the first answer with the request and its source keyboard-accessible', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const recoveryText =
    'You were interrupted for about 2 minutes due to a harness shutdown and restart. You can now continue your work and pick up where you left off.';
  const messages = [
    condensedResponseHistory[0],
    {
      id: 'recovery-wake',
      role: 'user' as const,
      timestamp: '2026-10-22T00:03:00.000Z',
      metadata: { source: 'system' },
      contentBlocks: [{ type: 'text' as const, text: recoveryText }],
    },
    {
      id: 'recovery-answer',
      role: 'assistant' as const,
      timestamp: '2026-10-22T00:04:00.000Z',
      contentBlocks: [{ type: 'text' as const, text: 'Recovery confirmed. The preview is ready.' }],
    },
  ];
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 320,
      height: 650,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: messages,
      liveMessages: messages,
    },
  });
  const updateRow = component.locator('[data-request-background-update="update-recovery-wake"]');
  // A single update has no row of its own: its summary row is the only disclosure.
  const updates = component.getByTestId('request-background-more-toggle');
  const wake = component.locator('[data-message-id="recovery-wake"]');
  const frame = component.locator(':scope > div').last();
  await expect(updateRow.getByTestId('request-background-toggle')).toHaveCount(0);
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(updates.getByTestId('turn-activity-detail')).toHaveText(/\S/);
  await expect(wake).toHaveCount(0);
  await expect(updateRow.locator('[data-message-role="event"]')).toHaveCount(0);
  const answer = component.locator('[data-request-reply="reply-recovery-answer"]');
  await expect(answer).toContainText('Recovery confirmed. The preview is ready.');
  await info.attach('recovery-row-collapsed.png', {
    body: await frame.screenshot(),
    contentType: 'image/png',
  });
  await updates.focus();
  await updates.press('Enter');
  await expect(updateRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(answer).toBeVisible();
  await expect(updateRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(updateRow.getByTestId('response-group-disclosure')).toHaveCount(0);
  const toggle = wake.getByTestId('automated-wake-toggle');
  const details = wake.getByTestId('automated-wake-details');
  // The opened card shows the source body directly; the card toggle is its only disclosure.
  await expect(toggle).toHaveCount(0);
  await expect(details).toBeVisible();
  await expect(details).toHaveText(recoveryText);
  await expect(updates).toBeFocused();
  await expect(component.locator('[data-message-id="recovery-answer"]')).toContainText(
    'Recovery confirmed. The preview is ready.',
  );
  await updates.press('Space');
  await expect(updates).toBeFocused();
  await expect(wake).toHaveCount(0);
  await expect(updateRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'chat-panel-operational-agent',
          messageId: 'recovery-wake',
          requestId: 'recovery-source',
        },
      }),
    ),
  );
  await expect(updates).toHaveAttribute('aria-expanded', 'true');
  await expect(details).toHaveText(recoveryText);
  await info.attach('recovery-row-expanded.png', {
    body: await frame.screenshot(),
    contentType: 'image/png',
  });
  await component.update({ props: { fullTranscript: true } });
  await expect(updates).toHaveCount(0);
  // The full transcript matches main: the recovery notice reads inline, with no disclosure.
  await expect(wake).toHaveCount(1);
  await expect(wake.getByText(recoveryText, { exact: true })).toBeVisible();
  await expect(component.locator('[data-message-id="recovery-answer"]')).toContainText(
    'Recovery confirmed. The preview is ready.',
  );
});

test('independent update rows retain each original interval and work trace', async ({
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
    },
  });
  const transcript = component.getByTestId('chat-transcript-scroll-viewport');
  const buildRow = transcript.locator('[data-request-background-update="update-response-hook"]');
  const reviewRow = transcript.locator('[data-request-background-update="update-response-review"]');
  const updates = reviewRow.getByTestId('request-background-toggle');
  const buildUpdate = buildRow.getByTestId('request-background-toggle');
  await expect(transcript.getByTestId('request-background-toggle')).toHaveCount(0);
  await expect(buildUpdate).toHaveCount(0);
  await openUpdates(transcript);
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(transcript.getByTestId('request-background-toggle')).toHaveCount(2);
  await expect(buildUpdate).toHaveAttribute('aria-expanded', 'false');
  await expect(transcript.locator('[data-request-background-item]')).toHaveCount(0);
  await buildUpdate.press('Enter');
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await updates.press('Enter');
  const initial = transcript.locator('[data-request-reply="reply-response-initial"]');
  const build = transcript.locator('[data-request-reply="update-response-hook"]');
  // The review's reply is the request's closing answer, surfaced below the updates row.
  const review = transcript.locator('[data-request-reply="surfaced-update-response-review"]');
  const initialToggle = initial.getByTestId('response-group-disclosure').first();
  const reviewTrace = review.locator('[data-tool-use-id="final-read"]');
  await expect(transcript.getByTestId('wake-reply-preview')).toHaveCount(0);
  await expect(buildRow.getByTestId('request-background-result')).toContainText(
    'The build passed; review is still running.',
  );
  await expect(buildRow.getByTestId('request-background-result')).not.toContainText(
    'All checks passed.',
  );
  await expect(reviewRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(build.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(build.locator('[data-message-id="response-progress"]')).toBeVisible();
  await expect(review.locator('[data-message-id="response-final"]')).toContainText(
    'All checks passed. Ready for your review.',
  );
  await expect(initialToggle).toHaveAttribute('aria-expanded', 'false');
  // An opened update card shows its reply's work trace directly; the surfaced answer keeps Worked.
  await expect(reviewTrace).toHaveCount(0);
  await review.locator(REPLY_WORK_DISCLOSURE).click();
  await expect(reviewTrace).toBeVisible();
  await expect(initial.getByTestId('turn-activity-duration')).toHaveText('30s');
  // Expanded update headers carry only their time; per-update durations are not shown.
  await expect(reviewRow.getByTestId('request-background-trigger').locator('time')).toBeVisible();
  await expect(buildRow.getByTestId('request-background-trigger').locator('time')).toBeVisible();
  await expect(
    initial.getByText('I am reading the existing change.', { exact: true }),
  ).toBeHidden();
  await initialToggle.focus();
  await initialToggle.press('Enter');
  await expect(initialToggle).toHaveAttribute('aria-expanded', 'true');
  const controls = await initialToggle.getAttribute('aria-controls');
  await expect(
    component.locator(`[id="${controls}"] [data-tool-use-id="initial-read"]`),
  ).toBeVisible();
  await expect(
    initial.getByText('I am reading the existing change.', { exact: true }),
  ).toBeVisible();
  await expect(reviewTrace).toBeVisible();
  for (const messageId of [
    'response-question',
    'response-initial',
    'response-hook',
    'response-progress',
    'response-review',
    'response-final',
  ]) {
    await expect(transcript.locator(`[data-message-id="${messageId}"]`)).toHaveCount(1);
  }
  await expect(transcript.locator('[data-tool-use-id]')).toHaveCount(2);
  await expect(transcript.locator('[data-message-id="response-final"]')).toHaveCount(1);
  await info.attach('wake-sections-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await initialToggle.focus();
  await initialToggle.press('Space');
  await expect(initialToggle).toBeFocused();
  await expect(initial.locator('[data-tool-use-id="initial-read"]')).toBeHidden();
  // Folding the ordinary turn leaves the update card's trace and source in place.
  await expect(reviewTrace).toBeVisible();
  const wake = transcript.locator('[data-message-id="response-review"]');
  await expect(reviewRow.locator('[data-message-role="event"]')).toBeVisible();
  // The opened card shows the review source body directly under its header.
  await expect(wake.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await expect(wake.getByTestId('automated-wake-details')).toBeVisible();
  await expect(wake.getByTestId('automated-wake-details')).toContainText('Review completed.');
  await expect(review.locator('[data-message-id="response-final"]')).toBeVisible();
  await updates.click();
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(transcript.locator('[data-message-id="response-review"]')).toHaveCount(0);
  await expect(reviewRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(buildRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(buildUpdate).toHaveAttribute('aria-expanded', 'true');
  await expect(build.locator('[data-message-id="response-progress"]')).toBeVisible();
  await expect(
    initial.getByText('The change is ready; checks are running.', { exact: true }),
  ).toBeVisible();
  await info.attach('wake-sections-collapsed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('wake sources disclose independently inside one rail without reassigning their reply bodies', async ({
  mount,
  page,
}, info) => {
  // Keep the full panel inside the page so chat owns the reading gesture.
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const firstWake = condensedResponseHistory.find((message) => message.id === 'response-hook')!;
  const secondWake = condensedResponseHistory.find((message) => message.id === 'response-review')!;
  const reply = (id: string, text: string) => ({
    id,
    role: 'assistant' as const,
    timestamp: '2026-10-22T00:02:00.000Z',
    contentBlocks: [
      { type: 'text' as const, text },
      ...(id.endsWith('-check')
        ? [
            {
              type: 'tool_use' as const,
              id: id + '-tool',
              name: 'view',
              input: { path: 'src/change.ts' },
            },
          ]
        : []),
    ],
  });
  const messages = [
    condensedResponseHistory[0],
    condensedResponseHistory[1],
    firstWake,
    reply('build-check', 'I checked the build configuration.'),
    reply('build-result', 'The build completed successfully.\n\nThe output includes both changes.'),
    secondWake,
    reply('review-check', 'I checked the reviewer’s comments.'),
    reply('review-result', 'The review is complete.\n\nBoth comments are addressed.'),
    { ...firstWake, id: 'last-wake', timestamp: '2026-10-22T00:02:00.000Z' },
    reply('last-answer', 'Everything is ready for your review.'),
  ];
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 400,
      height: 850,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: messages,
      liveMessages: messages,
    },
  });
  const transcript = component.getByTestId('chat-transcript-scroll-viewport');
  const updates = transcript.getByTestId('request-background-toggle');
  // Three updates collapse into one summary row; opening it lists all three.
  await expect(updates).toHaveCount(0);
  await openUpdates(transcript);
  await expect(updates).toHaveCount(3);
  const buildUpdateRow = transcript.locator(
    '[data-request-background-update="update-response-hook"]',
  );
  const reviewUpdateRow = transcript.locator(
    '[data-request-background-update="update-response-review"]',
  );
  const lastUpdateRow = transcript.locator('[data-request-background-update="update-last-wake"]');
  await buildUpdateRow.getByTestId('request-background-toggle').press('Enter');
  await expect(reviewUpdateRow.getByTestId('request-background-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await reviewUpdateRow.getByTestId('request-background-toggle').press('Enter');
  await lastUpdateRow.getByTestId('request-background-toggle').press('Enter');
  const rail = transcript.locator('[data-request-background-group]');
  const build = rail.locator('[data-request-reply="update-response-hook"]');
  const review = rail.locator('[data-request-reply="update-response-review"]');
  const buildUpdate = buildUpdateRow.getByTestId('request-background-toggle');
  // Returning to earlier controls requires reader-owned scroll. A click's
  // implicit autoscroll can otherwise race the still-active bottom follower.
  const readOlder = async () => {
    const deltaY = -(await transcript.evaluate((node) => node.scrollHeight));
    if ((await transcript.evaluate((node) => node.scrollTop)) > 0.5) {
      await wheelUntilScrolled(transcript, { deltaY });
    } else {
      await transcript.hover();
      // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- Repeated reads can already be at the top; retain upward reader intent without requiring impossible native movement.
      await page.mouse.wheel(0, deltaY);
    }
    await expect.poll(() => transcript.evaluate((node) => node.scrollTop)).toBeLessThan(2);
    await expect(buildUpdate).toBeInViewport();
  };
  await expect(build.locator('[data-message-id]')).toHaveCount(2);
  await expect(review.locator('[data-message-id]')).toHaveCount(2);
  // Each opened card shows its reply's work trace directly, without a nested Worked disclosure.
  await expect(build.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(review.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await readOlder();
  await expect(build.locator('[data-message-id="build-check"]')).toBeVisible();
  await expect(build.locator('[data-message-id="build-check"]')).toContainText(
    'I checked the build configuration.',
  );
  await expect(build.locator('[data-message-id="build-result"]')).toBeVisible();
  await expect(build).not.toContainText('Both comments are addressed.');
  await expect(review.locator('[data-message-id="review-check"]')).toBeVisible();
  await expect(review.locator('[data-message-id="review-result"]')).toBeVisible();
  await expect(review.locator('[data-message-id="review-result"]')).toContainText(
    'Both comments are addressed.',
  );
  await expect(review).not.toContainText('The output includes both changes.');
  for (const messageId of [
    'response-question',
    'response-hook',
    'build-check',
    'build-result',
    'response-review',
    'review-check',
    'review-result',
    'last-wake',
    'last-answer',
  ]) {
    await expect(transcript.locator(`[data-message-id="${messageId}"]`)).toHaveCount(1);
  }
  await expect(buildUpdateRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(reviewUpdateRow.locator('[data-message-role="event"]')).toBeVisible();
  const buildSource = rail.locator('[data-message-id="response-hook"]');
  const reviewSource = rail.locator('[data-message-id="response-review"]');
  const buildDetails = buildSource.getByTestId('automated-wake-details');
  const reviewDetails = reviewSource.getByTestId('automated-wake-details');
  // Each opened card shows its own source body directly; no nested source disclosure remains.
  await expect(rail.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await readOlder();
  await expect(buildDetails).toBeVisible();
  await expect(buildDetails).toContainText('Build completed.');
  await expect(buildDetails).not.toContainText('Review completed.');
  await expect(reviewDetails).toBeVisible();
  await expect(reviewDetails).toContainText('Review completed.');
  await expect(reviewDetails).not.toContainText('Build completed.');
  await expect(build.locator('[data-message-id="build-result"]')).toBeVisible();
  await expect(review.locator('[data-message-id="review-result"]')).toBeVisible();
  // Only the ordinary first turn keeps its Worked disclosure.
  await expect(transcript.locator('[data-testid="response-group-disclosure"]:visible')).toHaveCount(
    1,
  );
  await expect(lastUpdateRow.getByTestId('response-group-disclosure')).toHaveCount(0);
  await expect(transcript.locator('[data-message-id="last-answer"]')).toHaveCount(1);
  await info.attach('independent-wake-sources.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await component.update({ props: { fullTranscript: true } });
  await expect(updates).toHaveCount(0);
  await expect(transcript.locator('[data-message-id="build-check"]')).toBeVisible();
  await expect(transcript.locator('[data-message-id="review-result"]')).toBeVisible();
  await expect(transcript.locator('[data-message-id="last-answer"]')).toHaveCount(1);
});

test('a batched wake retains structured reports beside its original reply and work in a narrow rail', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const messages = condensedResponseHistory.map((message) =>
    message.id === 'response-progress'
      ? {
          ...message,
          contentBlocks: [
            {
              type: 'tool_use' as const,
              id: 'batched-read',
              name: 'view',
              input: { path: 'src/change.ts' },
            },
            ...message.contentBlocks!,
          ],
        }
      : message.id !== 'response-hook'
        ? message
        : {
            ...message,
            metadata: {
              type: 'event_notification',
              eventCount: 2,
              eventTypes: ['agent:reportToParent', 'agent:idle'],
              events: [
                {
                  type: 'agent:reportToParent',
                  timestamp: '2026-10-22T00:01:00.000Z',
                  data: { agentId: 'reviewer', agentName: 'Reviewer', report: 'The check passed.' },
                },
                {
                  type: 'agent:idle',
                  timestamp: '2026-10-22T00:01:01.000Z',
                  data: {
                    agentId: 'reviewer',
                    agentName: 'Reviewer',
                    completionReport: 'The review is finished.',
                  },
                },
              ],
            },
          },
  );
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 300,
      height: 760,
      theme: 'dark',
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: messages,
      liveMessages: messages,
    },
  });
  const updateRow = component.locator('[data-request-background-update="update-response-hook"]');
  const reviewRow = component.locator('[data-request-background-update="update-response-review"]');
  const updates = updateRow.getByTestId('request-background-toggle');
  await expect(updates).toHaveCount(0);
  await openUpdates(component);
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await updates.click();
  const wake = component.locator('[data-message-id="response-hook"]');
  const section = component.locator('[data-request-reply="update-response-hook"]');
  const review = component.locator('[data-request-reply="surfaced-update-response-review"]');
  await reviewRow.getByTestId('request-background-toggle').press('Enter');
  await expect(updateRow.locator('[data-message-role="event"]')).toBeVisible();
  // The opened card shows its reply's work trace directly; the closing answer surfaced below
  // the row keeps its trace behind its own Worked disclosure.
  await expect(section.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(section.locator('[data-tool-use-id="batched-read"]')).toBeVisible();
  await expect(reviewRow.getByTestId('request-background-result')).toHaveCount(0);
  await review.locator(REPLY_WORK_DISCLOSURE).click();
  await expect(review.locator('[data-tool-use-id="final-read"]')).toBeVisible();
  await expect(section.locator('[data-tool-use-id="final-read"]')).toHaveCount(0);
  // The card header names the sender; the opened card lists each structured report directly.
  await expect(updates).toHaveAccessibleName(/Reviewer/);
  await expect(wake.getByTestId('event-wakeup-summary')).toHaveCount(0);
  await expect(section).toContainText('The build passed; review is still running.');
  await expect(wake.getByTestId('event-wakeup-report')).toHaveText([
    'The check passed.',
    'The review is finished.',
  ]);
  await updates.press('Space');
  await expect(updates).toBeFocused();
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(wake).toHaveCount(0);
  await updates.press('Enter');
  await expect(wake.getByTestId('event-wakeup-report')).toHaveText([
    'The check passed.',
    'The review is finished.',
  ]);
  await expect(section).toContainText('The build passed; review is still running.');
  await expect(section.locator('[data-tool-use-id="batched-read"]')).toBeVisible();
  await expect(wake).toHaveCount(1);
  await info.attach('wake-section-narrow.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
