import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import type { Locator } from '@playwright/experimental-ct-svelte';
import type { AgentMessage } from '$shared/types';
import type { CondensedTimelineItem } from '$shared/types/condensed-timeline';
import { QUESTION_RESOURCE_MIME_TYPE } from '$shared/types/question-resource';
import ChatViewportFillHost from './ChatViewportFillHost.svelte';

// Updates collapse into one summary row; its per-update rows exist only once it opens.
async function openUpdates(root: Locator) {
  const more = root.getByTestId('request-background-more-toggle');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toBeFocused();
}

const message = (
  id: string,
  role: AgentMessage['role'],
  text: string,
  metadata?: AgentMessage['metadata'],
): AgentMessage => ({
  id,
  role,
  timestamp: '2026-11-06T12:00:00.000Z',
  contentBlocks: [{ type: 'text', text }],
  ...(metadata ? { metadata } : {}),
});

const sourceMessages = (): AgentMessage[] => [
  message('live-human', 'user', 'Clean up the live chat panel.', { fromPrincipalId: 'local-user' }),
  {
    ...message('live-work', 'assistant', ''),
    contentBlocks: [{ type: 'thinking', text: 'Inspect the actual chat renderer.' }],
  },
  message('live-answer', 'assistant', 'The first reply stays readable.'),
  message('live-wake-one', 'user', 'The first check is ready.', {
    type: 'hook_wake',
    hookId: 'first-check',
    hookName: 'First check',
    reason: 'dispatched',
    hookStillActive: false,
  }),
  message('live-update-one', 'assistant', 'First original update body.'),
  message('live-wake-two', 'user', 'The second check is ready.', {
    type: 'hook_wake',
    hookId: 'second-check',
    hookName: 'Second check',
    reason: 'dispatched',
    hookStillActive: false,
  }),
  message('live-update-two', 'assistant', 'Second original update body.'),
];

test('internal lifecycle notices stay out of compact summaries while reports and script results stay readable', async ({
  mount,
}, info) => {
  const agentId = 'agent-838bf4fd-584d-43a9-9fcc-89e136744b35';
  const bookkeeping = message(
    'internal-bookkeeping',
    'user',
    `[WORKSPACE EVENTS] Child agent Review conversation (${agentId}) completed. NOTE: this wake consumed your one-shot watch on this agent — the watch is now retired.`,
    {
      type: 'event_notification',
      eventTypes: ['agent:idle'],
      events: [{ type: 'agent:idle', data: { agentId, agentName: 'Review conversation' } }],
    },
  );
  const initial = [
    message('internal-human', 'user', 'Show useful outcomes.', { fromPrincipalId: 'human' }),
    message('internal-answer', 'assistant', 'The conversation stays readable.'),
    bookkeeping,
  ];
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: initial, condensed: true, height: 900 },
  });
  const toggle = component.getByTestId('request-background-toggle');
  // A single update has no row of its own; its summary row is its only disclosure.
  const summary = component.getByTestId('request-background-more-toggle');
  await expect(summary).toBeHidden();
  await component.update({ props: { openMessageId: bookkeeping.id } });
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveCount(0);
  await expect(component.locator(`[data-message-id="${bookkeeping.id}"]`)).toHaveCount(1);
  await summary.click();
  await expect(summary).toBeHidden();
  const report = message(
    'useful-agent-report',
    'user',
    `[WORKSPACE EVENTS] Child agent Review conversation (${agentId}) completed. Report: Search and scrolling are verified.`,
    {
      type: 'event_notification',
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          data: {
            agentId,
            agentName: 'Review conversation',
            completionReport: 'Search and scrolling are verified.',
          },
        },
      ],
    },
  );
  const script = message(
    'useful-script-result',
    'user',
    'Script Refresh synced frontend dependencies completed.',
    {
      type: 'script_monitor_wake',
      source: 'system',
      scriptName: 'Refresh synced frontend dependencies',
      scriptId: 'script-deps',
      runId: 'run-deps',
      monitorId: 'monitor-deps',
      workspaceId: 'viewport-fill',
      reason: 'finished',
      result: { outcome: 'succeeded', exitCode: 0, stoppedAt: '2026-11-06T12:01:00Z' },
    },
  );
  const messages = [...initial, report, script];
  await component.update({ props: { liveMessages: messages, openMessageId: undefined } });
  // The two useful updates list under their summary; the bookkeeping notice stays out.
  await expect(summary).toContainText('2 updates');
  await openUpdates(component);
  await expect(toggle).toHaveCount(2);
  // Mixed senders: each row names its sender beside the update's own first line.
  await expect(component.getByTestId('request-background-sender')).toHaveText([
    'Review conversation',
    'Refresh synced frontend dependencies',
  ]);
  await expect(component.getByTestId('request-background-preview')).toHaveText([
    'Search and scrolling are verified.',
    'Finished successfully',
  ]);
  for (const button of await toggle.all()) {
    await expect(button).not.toContainText('[WORKSPACE EVENTS]');
    await expect(button).not.toHaveAccessibleName(/one-shot watch|WORKSPACE EVENTS|agent-838bf4fd/);
  }
  await info.attach('useful-updates-without-lifecycle-bookkeeping.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  for (const source of [report, script]) {
    const row = component.locator(`[data-request-background-update="update-${source.id}"]`);
    await row.getByTestId('request-background-toggle').press('Enter');
    await expect(component.locator(`[data-message-id="${source.id}"]`)).toHaveCount(1);
  }
  await component.update({ props: { openMessageId: bookkeeping.id } });
  await expect(component.locator(`[data-message-id="${bookkeeping.id}"]`)).toHaveCount(1);
  await component.update({ props: { condensed: false } });
  for (const source of messages)
    await expect(component.locator(`[data-message-id="${source.id}"]`)).toHaveCount(1);
});

test('a generated script update keeps identifiers in its original details and never rewrites an authored result', async ({
  mount,
}, info) => {
  const scriptId = '3d39076e-a077-4e65-a066-bdecc3777fee';
  const runId = '382de0b3-6718-40ff-b569-238b3b496c24';
  const monitorId = 'ab4f0fcb-5a27-4b22-bd4a-35bed4bf92be';
  const scriptName = 'Verify visible conversation turns';
  const raw = `Script ${scriptName} (${scriptId}) run ${runId}: finished. Monitoring ended. Read available output with ws.script.output("${scriptId}"). Result: {"outcome":"failed","exitCode":1}.`;
  const messages = [
    message('script-human', 'user', 'Show the verification result.', {
      fromPrincipalId: 'local-user',
    }),
    message('script-answer', 'assistant', 'The conversation is ready to review.'),
    message('script-wake', 'user', raw, {
      type: 'script_monitor_wake',
      source: 'system',
      scriptName,
      scriptId,
      runId,
      monitorId,
      workspaceId: 'viewport-fill',
      reason: 'finished',
      result: { outcome: 'failed', exitCode: 1, stoppedAt: '2026-11-06T12:01:00Z' },
    }),
  ];
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: messages, condensed: true, height: 900 },
  });
  // A single update has no row of its own: the summary row names the script and opens its body.
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  const toggle = component.getByTestId('request-background-more-toggle');
  await expect(toggle).toContainText(scriptName);
  await expect(toggle).toHaveAccessibleName(/Verify visible conversation turns.*fail/i);
  for (const id of [scriptId, runId, monitorId]) await expect(toggle).not.toContainText(id);
  await toggle.focus();
  await toggle.press('Enter');
  const original = component.locator('[data-message-id="script-wake"]');
  // The opened body shows the raw source directly; the summary keeps the failed status.
  await expect(original.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await expect(original.getByTestId('automated-wake-details')).toBeVisible();
  await expect(original.getByTestId('automated-wake-details')).toHaveText(raw);
  await expect(toggle).toHaveAccessibleName(/Verify visible conversation turns.*fail/i);
  await expect(toggle).toBeFocused();
  const scriptWork = component
    .locator('[data-request-reply="update-script-wake"]')
    .getByTestId('response-group-disclosure');
  await expect(scriptWork).toHaveCount(0);
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(original).toHaveCount(0);

  // An authored result takes precedence without stripping its intentional reference.
  const authored = `Saved verification result for ${scriptId}.`;
  await component.update({
    props: {
      liveMessages: [...messages, message('script-authored-result', 'assistant', authored)],
    },
  });
  await expect(toggle).not.toContainText(authored);
  await expect(toggle).toHaveAccessibleName(/Verify visible conversation turns.*fail/i);
  await expect(toggle).toBeFocused();
  await info.attach('descriptive-script-wake-collapsed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await toggle.press('Enter');
  await expect(original.getByTestId('automated-wake-details')).toBeVisible();
  await expect(scriptWork).toHaveCount(0);
  await expect(toggle).not.toContainText('0s');
  await component.update({ props: { openMessageId: 'script-wake' } });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // The opened body shows the source directly; it has no nested work disclosure.
  await expect(scriptWork).toHaveCount(0);
  await expect(original.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await expect(original.getByTestId('automated-wake-details')).toHaveText(raw);
  // The authored result is the request's closing answer, surfaced below the update it answers.
  const scriptRow = component.locator('[data-request-background-update="update-script-wake"]');
  await expect(scriptRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(
    component
      .locator('[data-request-reply="surfaced-update-script-wake"]')
      .locator('[data-message-id="script-authored-result"]'),
  ).toContainText(authored);
});

test('PR updates retain their delivered cause and original source independently of later replies', async ({
  mount,
}, info) => {
  const repo = 'intent-hq/intent';
  const changes = [
    {
      id: 'pr-comment',
      number: 232,
      delta: '+1 conversation comment (5 total)',
      label: '#232 got a new comment',
    },
    {
      id: 'pr-same-checks',
      number: 232,
      delta: 'all checks passed (4)',
      label: '#232 checks completed',
    },
    {
      id: 'pr-checks',
      number: 990,
      delta: 'all checks completed: 6 passed, 1 skipped (optional)',
      label: '#990 checks completed',
    },
    {
      id: 'pr-restarted',
      number: 1003,
      delta: 'check typecheck: passed → pending',
      label: '#1003 checks restarted',
    },
    { id: 'pr-snapshot', number: 404, delta: '', label: undefined },
  ];
  const sources = changes.map((change) => {
    const body = [
      change.delta
        ? `1 change detected on "Review the changes" (https://github.com/${repo}/pull/${change.number}):\n- ${change.delta}`
        : 'Status refreshed.',
      '',
      'Where the PR stands now:',
      '- conversation comments: 18',
      '- checks: 6 passed, 0 failed, 0 pending (of 6)',
    ].join('\n');
    const raw = `[PR monitor ${repo}#${change.number}] ${body}`;
    return {
      ...change,
      body,
      raw,
      message: message(change.id, 'user', raw, {
        type: 'pr_monitor_wake',
        repo,
        prNumber: change.number,
        reason: 'changed',
        monitorId: `monitor-${change.number}`,
        url: `https://github.com/${repo}/pull/${change.number}`,
      }),
    };
  });
  const messages = [
    message('pr-events-human', 'user', 'Watch these pull requests.', {
      fromPrincipalId: 'local-user',
    }),
    message('pr-events-answer', 'assistant', 'I will watch for changes.'),
    ...sources.flatMap((source) => [
      source.message,
      message(
        `${source.id}-reply`,
        'assistant',
        `Later response for ${source.id}: checks restarted and another comment arrived.`,
      ),
    ]),
  ];
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: messages, condensed: true, height: 900 },
  });
  await component.getByTestId('request-background-more-toggle').press('Enter');
  const toggles = component.getByTestId('request-background-toggle');
  // Every delivery keeps its own row, including consecutive ones for #232.
  await expect(toggles).toHaveCount(5);
  const groupedRow = component.locator('[data-request-background-update="update-pr-same-checks"]');
  const grouped = groupedRow.getByTestId('request-background-toggle');
  const commentRow = component.locator('[data-request-background-update="update-pr-comment"]');
  await expect(commentRow.getByTestId('request-background-preview')).toHaveText(
    '#232 got a new comment',
  );
  await expect(grouped).toHaveAccessibleName(new RegExp(`${repo}.*232`));
  await expect(grouped.getByTestId('request-background-preview')).toHaveText(
    '#232 checks completed',
  );
  const originalGroup = await grouped.elementHandle();
  await component.update({
    props: {
      liveMessages: messages.map((entry) =>
        entry.id === 'pr-comment-reply'
          ? message(
              entry.id,
              'assistant',
              'Checks completed successfully; this is a newer reply, not the delivered event.',
            )
          : entry,
      ),
    },
  });
  expect(await originalGroup!.evaluate((node) => node.isConnected)).toBe(true);
  // A newer reply never relabels either delivered cause.
  await expect(grouped.getByTestId('request-background-preview')).toHaveText(
    '#232 checks completed',
  );
  await expect(commentRow.getByTestId('request-background-preview')).toHaveText(
    '#232 got a new comment',
  );
  for (const source of sources) {
    const row = component.locator(`[data-request-background-update="update-${source.id}"]`);
    const toggle = row.getByTestId('request-background-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    // The last reply closes the request, so it sits below the updates instead of in its row.
    const closing = source === sources.at(-1);
    const run = closing
      ? component.locator(`[data-request-reply="surfaced-update-${source.id}"]`)
      : row.locator(`[data-request-reply="update-${source.id}"]`);
    // The opened card shows the reply and its cause directly, without a nested work disclosure.
    if (!closing) await expect(run.getByTestId('response-group-disclosure')).toHaveCount(0);
    else await expect(row.getByTestId('request-background-result')).toHaveCount(0);
    await expect(run.locator(`[data-message-id="${source.id}-reply"]`)).toBeVisible();
    const originalSource = row.locator(`[data-message-id="${source.id}"]`);
    // The opened card shows the delivered cause directly under its header.
    await expect(originalSource.getByTestId('automated-wake-toggle')).toHaveCount(0);
    const originalDetails = originalSource.getByTestId('automated-wake-details');
    await expect(originalDetails).toBeVisible();
    if (source.delta) await expect(originalDetails).toContainText(source.delta);
    await expect(originalDetails).toContainText('Where the PR stands now:');
    await expect(originalDetails).toContainText('conversation comments: 18');
    await expect(originalDetails).toContainText('checks: 6 passed, 0 failed, 0 pending (of 6)');
    await expect(run.locator(`[data-message-id="${source.id}-reply"]`)).toHaveCount(1);
    for (const other of sources.filter((entry) => entry.id !== source.id))
      await expect(run.locator(`[data-message-id="${other.id}-reply"]`)).toHaveCount(0);
    await toggle.press('Space');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(component.locator(`[data-message-id="${source.id}"]`)).toHaveCount(0);
  }
  await info.attach('delivered-pr-causes.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('an unnamed system trigger retains its original card alongside its own result', async ({
  mount,
}, info) => {
  const triggerText = 'Desktop permission expired; control is not active. Reason: expired.';
  const triggerTitle = 'Desktop permission expired';
  const messages = [
    message('trigger-human', 'user', 'Show the live conversation.', {
      fromPrincipalId: 'local-user',
    }),
    message('trigger-answer', 'assistant', 'The preview is ready.'),
    message('trigger-permission', 'user', triggerText, { source: 'system' }),
  ];
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: messages, condensed: true, height: 900 },
  });
  // A single update has no row of its own: the summary row names the trigger and opens its body.
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  const toggle = component.getByTestId('request-background-more-toggle');
  await expect(toggle.getByTestId('turn-activity-detail')).toHaveText(triggerTitle);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const original = await toggle.elementHandle();
  await info.attach('trigger-result-collapsed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await toggle.focus();
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle.getByTestId('turn-activity-detail')).toHaveText(triggerTitle);
  await expect(component.locator('[data-request-reply="update-trigger-permission"]')).toHaveCount(
    0,
  );
  await expect(component.locator('[data-message-id="trigger-permission"]')).toContainText(
    triggerText,
  );
  await expect(component.getByTestId('request-background-result')).toHaveCount(0);
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);

  await component.update({
    props: {
      liveMessages: [
        ...messages,
        message('trigger-result', 'assistant', 'The live conversation is open.'),
      ],
    },
  });
  // The result is the request's closing answer, surfaced below the row; the row keeps its trigger.
  await expect(component.getByTestId('request-background-result')).toHaveCount(0);
  await expect(component.locator('[data-message-id="trigger-permission"]')).toContainText(
    triggerText,
  );
  await expect(
    component
      .locator('[data-request-reply="surfaced-update-trigger-permission"]')
      .locator('[data-message-id="trigger-result"]'),
  ).toContainText('The live conversation is open.');
  await expect(toggle.getByTestId('turn-activity-detail')).toHaveText(triggerTitle);
  await info.attach('trigger-result-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  await expect(
    component.locator('[data-request-background-update] [data-message-role="event"]'),
  ).toHaveCount(0);
});

test('a system interruption remains an announcement while identical authored text keeps its message role', async ({
  mount,
}) => {
  const interruption =
    'The previous turn was interrupted because the harness shut down. Continuing below.';
  const system = message('system-interruption', 'system', interruption);
  system.contentBlocks![0].meta = { kind: 'interruption' };
  const otherSystemText = 'The session context was updated.';
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [
        message('interruption-human', 'user', interruption, { fromPrincipalId: 'local-user' }),
        message('interruption-authored', 'assistant', interruption),
        system,
        message('other-system-context', 'system', otherSystemText),
      ],
      condensed: true,
      height: 900,
      width: 720,
    },
  });

  // Notice styling follows the source role; matching prose must never acquire system authority.
  const notice = component.locator('[data-message-id="system-interruption"]');
  await expect(notice.getByRole('alert')).toHaveText(interruption);
  const otherSystem = component.locator('[data-message-id="other-system-context"]');
  await expect(otherSystem.getByRole('alert')).toHaveText(otherSystemText);
  const human = component.locator('[data-message-id="interruption-human"]');
  await expect(human.getByTestId('user-message-surface')).toContainText(interruption);
  const authored = component.locator('[data-message-id="interruption-authored"]');
  await expect(authored.locator('[data-assistant-prose]')).toContainText(interruption);
  await expect(human.getByRole('alert')).toHaveCount(0);
  await expect(authored.getByRole('alert')).toHaveCount(0);
  await expect(component.locator('[data-chat-notice]')).toHaveCount(2);

  await component.update({ props: { condensed: false } });
  await expect(notice.getByRole('alert')).toHaveText(interruption);
  // Raw mode retains its typed-notice admission; generic system context is live-only.
  await expect(otherSystem).toHaveCount(0);
  await expect(human.getByTestId('user-message-surface')).toContainText(interruption);
  await expect(authored.locator('[data-assistant-prose]')).toContainText(interruption);
  await expect(component.locator('[data-chat-notice]')).toHaveCount(1);

  await component.update({ props: { condensed: true } });
  await expect(notice.getByRole('alert')).toHaveText(interruption);
  await expect(otherSystem.getByRole('alert')).toHaveText(otherSystemText);
  await expect(human.getByTestId('user-message-surface')).toContainText(interruption);
  await expect(authored.locator('[data-assistant-prose]')).toContainText(interruption);
  await expect(component.locator('[data-chat-notice]')).toHaveCount(2);
});

test('every human turn shows its full user bubble and final agent result without opening history', async ({
  mount,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [
        message(
          'earlier-human',
          'user',
          'Keep this entire earlier request visible.\nAnd its second paragraph.',
          {
            fromPrincipalId: 'local-user',
          },
        ),
        message('earlier-progress', 'assistant', 'I am inspecting the earlier request.'),
        message('earlier-result', 'assistant', 'The earlier result stays readable.'),
        message('latest-human', 'user', 'Now handle the next request.', {
          fromPrincipalId: 'local-user',
        }),
        message('latest-result', 'assistant', 'The latest result stays readable.'),
      ],
      condensed: true,
      height: 820,
    },
  });

  // Earlier turns remain a conversation: only intermediate work may be folded.
  for (const id of ['earlier-human', 'latest-human']) {
    const prompt = component.locator(`[data-request-prompt][data-message-id="${id}"]`);
    await expect(prompt.getByTestId('user-message-surface')).toBeVisible();
    await expect(prompt.getByTestId('user-message-surface')).toHaveAttribute(
      'data-conversation-role',
      'user',
    );
  }
  await expect(component.locator('[data-message-id="earlier-human"]')).toContainText(
    'And its second paragraph.',
  );
  await expect(
    component.getByText('The earlier result stays readable.', { exact: true }),
  ).toBeVisible();
  await expect(
    component.getByText('The latest result stays readable.', { exact: true }),
  ).toBeVisible();
  await expect(
    component.getByText('I am inspecting the earlier request.', { exact: true }),
  ).toBeHidden();
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(component.getByTestId('response-group-disclosure').first()).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('a tall earlier prompt cannot cover a later turn answer while scrolling', async ({
  mount,
}, info) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [
        message(
          'tall-earlier-human',
          'user',
          Array.from({ length: 12 }, (_, index) => `Earlier requirement ${index + 1}.`).join('\n'),
          { fromPrincipalId: 'local-user' },
        ),
        message('tall-earlier-result', 'assistant', 'The earlier requirements are handled.'),
        message('short-next-human', 'user', 'Explain the next result.', {
          fromPrincipalId: 'local-user',
        }),
        message(
          'short-next-result',
          'assistant',
          Array.from(
            { length: 30 },
            (_, index) => `Later answer paragraph ${index + 1}. This belongs to the next request.`,
          ).join('\n\n'),
        ),
      ],
      condensed: true,
      height: 700,
      width: 1040,
    },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const earlier = component.locator('[data-request-prompt][data-message-id="tall-earlier-human"]');
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  await expect(earlier.getByTestId('user-message-surface')).toBeInViewport();
  await expect(earlier).toContainText('Earlier requirement 12.');
  await wheelUntilScrolled(viewport, {
    deltaY: await viewport.evaluate((node) => node.scrollHeight),
  });
  await expect
    .poll(() =>
      viewport.evaluate((node) => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)),
    )
    .toBeLessThan(3);
  // The pinned prompt overlay names the current request once its inline prompt scrolls away.
  const latest = component.getByTestId('pinned-user-prompt');
  await expect(latest).toBeVisible();
  await expect(latest).toContainText('Explain the next result.');
  // A bounding box alone misses text covered by an older sticky bubble. The
  // first readable text line below the current prompt must receive the hit.
  const answerProbe = async () =>
    component.locator('[data-message-id="short-next-result"]').evaluate((node) => {
      const viewport = node.closest('[data-testid="chat-transcript-scroll-viewport"]')!;
      const clip = viewport.getBoundingClientRect();
      const prompt = document
        .querySelector('[data-testid="pinned-user-prompt"]')!
        .getBoundingClientRect();
      // Plain prose can be one preformatted paragraph taller than the viewport.
      // Use a real visible text line rather than requiring the entire block to fit.
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let textNode: Node | null;
      while ((textNode = walker.nextNode())) {
        for (const match of (textNode.textContent ?? '').matchAll(
          /Later answer paragraph \d+\. This belongs to the next request\./g,
        )) {
          const range = document.createRange();
          range.setStart(textNode, match.index!);
          range.setEnd(textNode, match.index! + match[0].length);
          const box = [...range.getClientRects()].find(
            (line) =>
              line.height > 0 &&
              line.top >= Math.max(clip.top, prompt.bottom) &&
              line.bottom <= clip.bottom,
          );
          if (!box) continue;
          const hit = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
          return {
            unobscured: !!hit && textNode.parentElement!.contains(hit),
            text: match[0],
            line: box.toJSON(),
            prompt: prompt.toJSON(),
            viewport: clip.toJSON(),
            hit: hit?.outerHTML.slice(0, 400),
            hitMessageId: hit?.closest('[data-message-id]')?.getAttribute('data-message-id'),
          };
        }
      }
      return { unobscured: false, reason: 'no readable text line' };
    });
  await info.attach('live-request-tall-earlier-prompt.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await info.attach('live-request-tall-earlier-prompt-probe.json', {
    body: JSON.stringify(await answerProbe(), null, 2),
    contentType: 'application/json',
  });
  await expect.poll(async () => (await answerProbe()).unobscured).toBe(true);
  await expect(earlier).not.toBeInViewport();
});

test('the actual chat panel uses the request layout from ordinary live messages', async ({
  mount,
}, info) => {
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: sourceMessages(), condensed: true, height: 820 },
  });

  await expect(component.locator('[data-live-request-conversation]')).toBeVisible();
  await expect(component.locator('[data-request-prompt]')).toContainText(
    'Clean up the live chat panel.',
  );
  await expect(
    component.getByText('The first reply stays readable.', { exact: true }),
  ).toBeVisible();
  const updates = component.getByTestId('request-background-toggle');
  const firstRow = component.locator('[data-request-background-update="update-live-wake-one"]');
  const secondRow = component.locator('[data-request-background-update="update-live-wake-two"]');
  const first = firstRow.getByTestId('request-background-toggle');
  const second = secondRow.getByTestId('request-background-toggle');
  // Two updates collapse into one summary row led by the latest title; opening it lists both, oldest first.
  await expect(updates).toHaveCount(0);
  await expect(component.getByTestId('request-background-more-toggle')).toContainText(
    'Second check',
  );
  await openUpdates(component);
  await expect(updates).toHaveCount(2);
  // Rows lead with their sender; the update's own first line follows.
  await expect(component.getByTestId('request-background-source')).toHaveText([
    /^First check\b/,
    /^Second check\b/,
  ]);
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toHaveAccessibleName(/First check/);
  await expect(second).toHaveAccessibleName(/Second check/);
  await expect(first.getByTestId('request-background-source')).toHaveText(/^First check\b/);
  await expect(second.getByTestId('request-background-source')).toHaveText(/^Second check\b/);
  await expect(component.getByText('First original update body.', { exact: true })).toBeHidden();
  // The second reply closes the request, so it stays readable below the folded rows.
  const closingAnswer = component.locator('[data-request-reply="surfaced-update-live-wake-two"]');
  await expect(closingAnswer.locator('[data-message-id="live-update-two"]')).toBeVisible();
  await expect(first).not.toContainText('Second original update body.');
  await expect(component.getByTestId('request-background-preview')).toHaveText([
    'The first check is ready.',
    'The second check is ready.',
  ]);
  await expect(component.getByTestId('request-status')).toHaveCount(0);
  const originalFirst = await first.elementHandle();
  const originalSecond = await second.elementHandle();
  await info.attach('live-request-collapsed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  await first.focus();
  await first.press('Enter');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(first).toBeFocused();
  await expect(firstRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(secondRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await expect(firstRow.getByText('First original update body.', { exact: true })).toBeVisible();
  await expect(firstRow.getByText('Second original update body.', { exact: true })).toHaveCount(0);
  await expect(secondRow).not.toHaveAttribute('data-request-background-item', '');
  await expect(component.locator('[data-message-id="live-wake-two"]')).toHaveCount(0);
  await second.press('Space');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(second).toBeFocused();
  // The first update keeps its own reply; the closing reply stays surfaced below the rows.
  const firstResult = component.getByRole('region', { name: /^Result First check\b/ });
  await expect(firstResult.getByRole('heading', { name: /^First check\b/ })).toBeVisible();
  await expect(firstResult.locator('[data-message-id="live-update-one"]')).toHaveCount(1);
  await expect(firstResult.locator('[data-message-id="live-update-two"]')).toHaveCount(0);
  await expect(secondRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(closingAnswer.locator('[data-message-id="live-update-two"]')).toHaveCount(1);
  for (const row of [firstRow, secondRow])
    await expect(row.locator('[data-message-role="event"]')).toBeVisible();
  await expect(component.getByText('First original update body.', { exact: true })).toBeVisible();
  await expect(component.getByText('Second original update body.', { exact: true })).toBeVisible();
  await expect(component.locator('[data-message-id="live-wake-one"]')).toHaveCount(1);
  await expect(component.locator('[data-message-id="live-update-one"]')).toHaveCount(1);
  await info.attach('live-request-background-rail.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await first.press('Space');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toBeFocused();
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(secondRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(
    closingAnswer.getByText('Second original update body.', { exact: true }),
  ).toBeVisible();
  expect(await originalFirst!.evaluate((node) => node.isConnected)).toBe(true);
  expect(await originalSecond!.evaluate((node) => node.isConnected)).toBe(true);
});

test('an image-only older request keeps its user bubble and original attachment', async ({
  mount,
}) => {
  const image: AgentMessage = {
    ...message('image-only-human', 'user', '', { fromPrincipalId: 'local-user' }),
    contentBlocks: [{ type: 'image', attachmentId: 'layout-image', mimeType: 'image/png' }],
  };
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: [image, ...sourceMessages()], condensed: true, height: 820 },
  });
  const prompt = component.locator('[data-message-id="image-only-human"]');
  await expect(prompt.getByTestId('user-message-surface')).toBeVisible();
  await expect(prompt.getByTestId('chat-message-image-placeholder')).toBeVisible();
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
});

test('current prose and tool details stay inside the collapsed work trace', async ({ mount }) => {
  const streaming: AgentMessage = {
    ...message('current-live-work', 'assistant', ''),
    isStreaming: true,
    contentBlocks: [
      { type: 'text', text: 'I am checking the current layout.' },
      {
        type: 'tool_use',
        id: 'current-layout-tool',
        name: 'view',
        input: { path: 'src/layout.ts' },
      },
    ],
  };
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: [sourceMessages()[0], streaming], condensed: true, height: 820 },
  });
  const work = component.getByTestId('response-group-disclosure').first();
  const prose = component
    .locator('[data-message-id="current-live-work"]')
    .getByText('I am checking the current layout.', { exact: true });
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  // Collapsed, one continuous work clip peeks at the newest live row.
  const clip = component.locator('[data-live-work-clip]');
  const tool = component.locator('[data-tool-use-id="current-layout-tool"]');
  await expect(clip).toHaveAttribute('data-clipped', '');
  await expect(tool).toBeInViewport();
  await work.focus();
  await work.press('Enter');
  // Opened, the same clip stays mounted and unclipped with the prose and tool readable.
  await expect(clip).not.toHaveAttribute('data-clipped');
  await expect(prose).toBeVisible();
  await expect(tool).toBeVisible();
  await work.press('Space');
  await expect(clip).toHaveAttribute('data-clipped', '');
  await expect(work).toBeFocused();
});

test('the live work clock counts from the request submission across view loads and remounts', async ({
  mount,
}) => {
  const submittedAt = new Date(Date.now() - 125_000).toISOString();
  const messages: AgentMessage[] = [
    { ...sourceMessages()[0], timestamp: submittedAt },
    {
      ...message('timed-live-reply', 'assistant', 'The live reply remains readable.'),
      timestamp: submittedAt,
      isStreaming: true,
    },
  ];
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      // A renderer that opens a running turn first sees its stream now.
      streamingStartedAt: Date.now(),
      condensed: true,
      height: 820,
    },
  });
  const work = component.getByTestId('response-group-disclosure').first();
  const prose = component
    .locator('[data-message-id="timed-live-reply"]')
    .getByText('The live reply remains readable.', { exact: true });
  // Collapsed, the live work clip peeks at the reply; opened, the same clip is unclipped.
  const clip = component.locator('[data-live-work-clip]');
  await expect(work).toHaveAccessibleName(/Working [23]m/);
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect(clip).toHaveAttribute('data-clipped', '');
  await component.update({ props: { condensed: false } });
  await expect(component.locator('[data-live-request-conversation]')).toHaveCount(0);
  await component.update({ props: { condensed: true } });
  await expect(work).toHaveAccessibleName(/Working [23]m/);
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect(clip).toHaveAttribute('data-clipped', '');
  await work.press('Enter');
  await expect(clip).not.toHaveAttribute('data-clipped');
  await expect(prose).toBeVisible();
  await work.press('Space');
  await expect(clip).toHaveAttribute('data-clipped', '');
  await expect(work).toBeFocused();
});

test('the live work clock runs when the daemon clock is ahead of the renderer', async ({
  mount,
}) => {
  // The daemon stamps the request two minutes in the renderer's future.
  const stampedAt = new Date(Date.now() + 120_000).toISOString();
  const messages: AgentMessage[] = [
    { ...sourceMessages()[0], timestamp: stampedAt },
    {
      ...message('skewed-live-reply', 'assistant', 'The live reply remains readable.'),
      timestamp: stampedAt,
      isStreaming: true,
    },
  ];
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      // A stream that started before this request must not lend it earlier time.
      streamingStartedAt: Date.now() - 65_000,
      condensed: true,
      height: 820,
    },
  });
  // It counts from when the renderer first saw the request, not from zero or the stream.
  await expect(component.getByTestId('response-group-disclosure').first()).toHaveAccessibleName(
    /Working [1-9]s/,
  );
});

for (const steer of [false, true])
  test(`a finished request keeps its answer and Worked row while a new request starts${steer ? ' over a stale stream flag' : ''}`, async ({
    mount,
    page,
  }) => {
    const askedAt = Date.now() - 200_000;
    const at = (ms: number) => new Date(ms).toISOString();
    const turn = { turnStartedAt: at(askedAt), turnEndedAt: at(askedAt + 180_000) };
    const finished: AgentMessage[] = [
      { ...message('done-ask', 'user', 'Check the build.'), timestamp: at(askedAt) },
      {
        ...message('done-work', 'assistant', ''),
        timestamp: at(askedAt + 60_000),
        contentBlocks: [{ type: 'thinking', text: 'Run each build step.' }],
        metadata: turn,
      },
      {
        ...message('done-answer', 'assistant', 'All three build steps pass.'),
        timestamp: at(askedAt + 180_000),
        metadata: turn,
      },
    ];
    const component = await mount(ChatViewportFillHost, {
      props: { liveMessages: finished, condensed: true, height: 820 },
    });
    const previous = component.locator('[data-live-request-section]').first();
    const answer = previous.getByText('All three build steps pass.', { exact: true });
    await expect(previous.getByTestId('response-group-disclosure')).toHaveAccessibleName(
      /Worked for 3m/,
    );
    await expect(answer).toBeVisible();

    // Every frame from the send until the new turn's first chunk.
    const frames = page.evaluate(
      () =>
        new Promise<{ working: boolean; clipped: boolean; answer: boolean }[]>((resolve) => {
          const samples: { working: boolean; clipped: boolean; answer: boolean }[] = [];
          const end = performance.now() + 1500;
          const sample = () => {
            const section = document.querySelector('[data-live-request-section]');
            const disclosure = section?.querySelector('[data-testid="response-group-disclosure"]');
            const answer = section?.querySelector('[data-message-id="done-answer"]');
            samples.push({
              working: /Working/.test(
                disclosure?.getAttribute('aria-label') ?? disclosure?.textContent ?? '',
              ),
              clipped: !!answer?.closest('[data-live-work-clip][data-clipped]'),
              answer: !!answer && answer.getClientRects().length > 0,
            });
            if (performance.now() < end) requestAnimationFrame(sample);
            else resolve(samples);
          };
          requestAnimationFrame(sample);
        }),
    );
    await component.update({
      props: {
        liveMessages: [
          // A steer can land before the previous answer's stream flag clears.
          ...finished.map((source) =>
            steer && source.id === 'done-answer' ? { ...source, isStreaming: true } : source,
          ),
          { ...message('next-ask', 'user', 'Now ship it.'), timestamp: at(Date.now()) },
        ],
        streamingStartedAt: Date.now(),
      },
    });
    const next = component.locator('[data-live-request-section]').nth(1);
    await expect(next.getByTestId('response-group-disclosure')).toHaveAccessibleName(/Working/);
    const samples = await frames;
    expect(samples.length).toBeGreaterThan(10);
    expect(samples.filter((frame) => frame.working || frame.clipped || !frame.answer)).toEqual([]);
    await expect(previous.getByTestId('response-group-disclosure')).toHaveAccessibleName(
      /Worked for 3m/,
    );
    await expect(answer).toBeVisible();
  });

test('live append retains the same quiet group and full-transcript mode restores every source', async ({
  mount,
}, info) => {
  const messages = sourceMessages();
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: messages, condensed: true, height: 820 },
  });
  const group = component.locator('[data-request-background-group]');
  const updates = component.getByTestId('request-background-toggle');
  const first = component
    .locator('[data-request-background-update="update-live-wake-one"]')
    .getByTestId('request-background-toggle');
  const second = component
    .locator('[data-request-background-update="update-live-wake-two"]')
    .getByTestId('request-background-toggle');
  // Both updates start collapsed into the summary row.
  await expect(first).toHaveCount(0);
  await openUpdates(component);
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await second.press('Enter');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  const original = await second.elementHandle();
  const originalGroup = await group.getAttribute('data-request-background-group');
  const pending = [
    ...messages,
    message('live-wake-three', 'user', 'One more check is ready.', {
      type: 'hook_wake',
      hookId: 'third-check',
      hookName: 'Third check',
      reason: 'dispatched',
      hookStillActive: false,
    }),
  ];
  const thirdRow = component.locator('[data-request-background-update="update-live-wake-three"]');
  const third = thirdRow.getByTestId('request-background-toggle');
  const loading = component.getByRole('status', { name: 'Loading', exact: true });
  const streamingPreview = component.getByTestId('request-background-streaming-preview');
  const startedAt = Date.now();
  await component.update({
    props: { liveMessages: pending, streamingStartedAt: startedAt },
  });
  await expect(third).toHaveAttribute('aria-busy', 'true');
  // The open list keeps every row; only the live third update is busy.
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(first).not.toHaveAttribute('aria-busy', 'true');
  await expect(second).not.toHaveAttribute('aria-busy', 'true');
  await expect(
    component.locator('[data-testid="request-background-toggle"][aria-busy="true"]'),
  ).toHaveCount(1);
  await expect(loading).toHaveCount(1);
  // Before its reply arrives, the running update's live peek holds no reply text.
  await expect(thirdRow.getByTestId('request-background-streaming-preview')).not.toContainText(
    'Third original update body.',
  );
  const originalThird = await third.elementHandle();
  await third.press('Enter');
  await expect(third).toBeFocused();
  await expect(third).toHaveAttribute('aria-expanded', 'true');
  // The opened pending card shows its trigger directly, without a nested work disclosure.
  await expect(thirdRow.getByTestId('response-group-disclosure')).toHaveCount(0);
  await expect(thirdRow.locator('[data-message-id="live-wake-three"]')).toBeVisible();
  await expect(streamingPreview).toHaveCount(0);
  // The opened card's header owns the working state.
  await expect(third).toHaveAttribute('aria-busy', 'true');
  await expect(component.locator('[data-message-id="live-wake-three"]')).toHaveCount(1);
  await third.press('Space');
  await expect(third).toHaveAttribute('aria-expanded', 'false');
  await expect(loading).toHaveCount(1);
  // Closed but still running, the row keeps its live peek in place of the opened body.
  await expect(thirdRow.getByTestId('request-background-streaming-preview')).toBeVisible();
  await expect(thirdRow.getByTestId('request-background-result')).toHaveCount(0);
  const thirdReply: AgentMessage = {
    ...message('live-update-three', 'assistant', 'Third original update body.'),
    isStreaming: true,
  };
  const appended = [...pending, thirdReply];
  await component.update({ props: { liveMessages: appended } });
  await expect(thirdRow.locator('[data-live-work-clip]')).toContainText(
    'Third original update body.',
  );
  await expect(thirdRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(loading).toHaveCount(1);
  await third.press('Enter');
  await expect(streamingPreview).toHaveCount(0);
  await expect(third).toHaveAttribute('aria-busy', 'true');
  await expect(component.locator('[data-message-id="live-update-three"]')).toHaveCount(1);
  await expect(component.locator('[data-message-id="live-wake-three"]')).toHaveCount(1);
  await expect(thirdRow.getByTestId('request-background-result')).toBeVisible();
  await third.press('Space');
  await expect(third).toBeFocused();
  await expect(loading).toHaveCount(1);
  await expect(thirdRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(thirdRow.getByTestId('request-background-streaming-preview')).toContainText(
    'Third original update body.',
  );
  expect(await originalThird!.evaluate((node) => node.isConnected)).toBe(true);
  // The open list still shows every update, oldest first.
  await expect(updates).toHaveCount(3);
  // Rows lead with their sender; the update's own first line follows.
  await expect(component.getByTestId('request-background-source')).toHaveText([
    /^First check\b/,
    /^Second check\b/,
    /^Third check\b/,
  ]);
  await expect(second).not.toContainText('Third original update body.');
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(group).toHaveAttribute('data-request-background-group', originalGroup!);
  await info.attach('three-update-card.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  const fourthPending = [
    ...pending,
    { ...thirdReply, isStreaming: false },
    message('live-wake-four', 'user', 'The final check is ready.', {
      type: 'hook_wake',
      hookId: 'fourth-check',
      hookName: 'Fourth check',
      reason: 'dispatched',
      hookStillActive: false,
    }),
  ];
  await component.update({ props: { liveMessages: fourthPending } });
  const fourthRow = component.locator('[data-request-background-update="update-live-wake-four"]');
  const fourth = fourthRow.getByTestId('request-background-toggle');
  const originalFourth = await fourth.elementHandle();
  await expect(fourth).toHaveAttribute('aria-busy', 'true');
  await expect(third).toHaveAttribute('aria-expanded', 'false');
  await expect(second).not.toHaveAttribute('aria-busy', 'true');
  await expect(
    component.locator('[data-testid="request-background-toggle"][aria-busy="true"]'),
  ).toHaveCount(1);
  await expect(thirdRow.getByTestId('request-background-streaming-preview')).toHaveCount(0);
  // Before its reply arrives, the running update's live peek holds no reply text.
  await expect(fourthRow.getByTestId('request-background-streaming-preview')).not.toContainText(
    'Fourth original update body.',
  );
  await expect(loading).toHaveCount(1);
  const fourthReply: AgentMessage = {
    ...message('live-update-four', 'assistant', 'Fourth original update body.'),
    isStreaming: true,
  };
  await component.update({ props: { liveMessages: [...fourthPending, fourthReply] } });
  await expect(fourthRow.locator('[data-live-work-clip]')).toContainText(
    'Fourth original update body.',
  );
  await expect(fourthRow.getByTestId('request-background-result')).toHaveCount(0);
  await expect(loading).toHaveCount(1);
  // A new update joins the open list without folding it.
  const more = component.getByTestId('request-background-more-toggle');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  // Rows lead with their sender; the update's own first line follows.
  await expect(component.getByTestId('request-background-source')).toHaveText([
    /^First check\b/,
    /^Second check\b/,
    /^Third check\b/,
    /^Fourth check\b/,
  ]);
  await expect(first).toBeVisible();
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await fourth.focus();
  await component.update({
    props: {
      liveMessages: [...fourthPending, { ...fourthReply, isStreaming: false }],
      streamingComplete: true,
    },
  });
  await expect(
    component.locator('[data-testid="request-background-toggle"][aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(streamingPreview).toHaveCount(0);
  await expect(loading).toHaveCount(0);
  await expect(fourth).toBeFocused();
  await expect(fourth).toHaveAttribute('aria-expanded', 'false');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  expect(await originalFourth!.evaluate((node) => node.isConnected)).toBe(true);
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  await info.attach('three-update-card-with-older-history.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  const nextHuman = message('live-next-human', 'user', 'Now handle my next request.', {
    fromPrincipalId: 'local-user',
  });
  await component.update({
    props: {
      liveMessages: [...fourthPending, fourthReply, nextHuman],
      streamingComplete: false,
      streamingStartedAt: startedAt + 1,
    },
  });
  const ordinaryPending = component.locator('[data-request-reply="pending-reply-live-next-human"]');
  await expect(ordinaryPending.getByTestId('response-group-disclosure')).toBeVisible();
  await expect(ordinaryPending.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(
    1,
  );
  await expect(loading).toHaveCount(1);
  await expect(
    component.locator('[data-testid="request-background-toggle"][aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(streamingPreview).toHaveCount(0);
  await expect(fourthRow.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(0);
  await expect(component.locator('[data-message-id="live-update-four"]')).toHaveCount(0);
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  await component.update({
    props: {
      liveMessages: [...fourthPending, { ...fourthReply, isStreaming: false }, nextHuman],
      streamingComplete: true,
    },
  });
  await expect(loading).toHaveCount(0);
  await expect(ordinaryPending).toHaveCount(0);
  await expect(streamingPreview).toHaveCount(0);
  await expect(
    component.locator('[data-testid="request-background-toggle"][aria-busy="true"]'),
  ).toHaveCount(0);

  await component.update({ props: { condensed: false } });
  await expect(component.locator('[data-live-request-conversation]')).toHaveCount(0);
  for (const text of ['First', 'Second', 'Third', 'Fourth'])
    await expect(
      component.getByText(`${text} original update body.`, { exact: true }),
    ).toBeVisible();
  await component.update({ props: { condensed: true } });
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByText('Second original update body.', { exact: true })).toBeVisible();
  // Older-row reveal state persists with the owning group across raw-mode remounts.
  await expect(first).toHaveAttribute('aria-expanded', 'false');
});

test('opening an original live update reveals its owning disclosure', async ({ mount }) => {
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: sourceMessages(), condensed: true, height: 820, focused: true },
  });
  const firstRow = component.locator('[data-request-background-update="update-live-wake-one"]');
  const first = firstRow.getByTestId('request-background-toggle');
  const second = component
    .locator('[data-request-background-update="update-live-wake-two"]')
    .getByTestId('request-background-toggle');
  // The reader opens the update list and the second update.
  await expect(first).toHaveCount(0);
  await openUpdates(component);
  await second.press('Enter');
  await second.press('ControlOrMeta+f');
  const findBar = component.getByRole('search', { name: 'Find in panel' });
  const input = findBar.getByRole('textbox');
  await input.fill('The first check is ready.');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRow.locator('[data-message-role="event"]')).toBeVisible();
  await expect(firstRow.getByTestId('automated-wake-details')).toContainText(
    'The first check is ready.',
  );
  await input.press('Escape');
  // Closing search restores only what search opened; the reader's list stays open.
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(firstRow.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(second).toHaveAttribute('aria-expanded', 'true');

  await second.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('The first check is ready.');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await first.press('Space');
  await first.press('Enter');
  await findBar.getByRole('textbox').press('Escape');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRow.locator('[data-message-role="event"]')).toBeVisible();
  await first.press('Space');

  await component.update({ props: { openMessageId: 'live-update-one' } });
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(
    component.getByText('First original update body.', { exact: true }),
  ).toBeInViewport();
});

test('older replies stay readable and message links reveal their quiet update details', async ({
  mount,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [
        ...sourceMessages(),
        message('new-live-human', 'user', 'Now check the latest request.', {
          fromPrincipalId: 'local-user',
        }),
        message('new-live-answer', 'assistant', 'The current reply remains in view.'),
      ],
      condensed: true,
      height: 820,
    },
  });
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(component.getByTestId('request-status')).toHaveCount(0);
  await expect(component.locator('[data-message-id="live-human"]')).toContainText(
    'Clean up the live chat panel.',
  );
  await expect(
    component.getByText('The first reply stays readable.', { exact: true }),
  ).toBeVisible();
  await expect(
    component.getByText('The current reply remains in view.', { exact: true }),
  ).toBeVisible();
  await component.update({ props: { openMessageId: 'live-update-one' } });
  await expect(
    component
      .locator('[data-request-background-update="update-live-wake-one"]')
      .getByTestId('request-background-toggle'),
  ).toHaveAttribute('aria-expanded', 'true');
  await expect(
    component.getByText('First original update body.', { exact: true }),
  ).toBeInViewport();
});

const pendingQuestion = (): AgentMessage => ({
  ...message('live-pending-question', 'assistant', 'Choose which edit to keep.'),
  contentBlocks: [
    { type: 'text', text: 'Choose which edit to keep.' },
    {
      type: 'resource',
      resource: {
        uri: 'intent://question/live-edit',
        mimeType: QUESTION_RESOURCE_MIME_TYPE,
        text: JSON.stringify({
          attachmentId: 'tar-live-edit',
          header: 'Conflicting edit',
          question: 'Keep yours or allow the agent to overwrite it?',
          options: [{ label: 'Keep my edit' }, { label: 'Allow overwrite' }],
        }),
      },
    },
  ],
});

test('scrolling through history shows full user bubbles and the result for each earlier turn', async ({
  mount,
}, info) => {
  const history = Array.from({ length: 8 }, (_, index) => [
    message(`compact-human-${index}`, 'user', `Earlier request ${index + 1}.`, {
      fromPrincipalId: 'local-user',
    }),
    message(`compact-answer-${index}`, 'assistant', `Original earlier reply ${index + 1}.`),
  ]).flat();
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [...history, ...sourceMessages()],
      condensed: true,
      height: 820,
      width: 1040,
    },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const prompt = component.locator('[data-request-prompt][data-message-id="live-human"]');
  await expect(
    component.getByText('The first reply stays readable.', { exact: true }),
  ).toBeVisible();
  await expect(prompt).toBeInViewport();
  await info.attach('live-request-current-in-focus.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  // History exposes the same user-message surface and final replies as the latest turn.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(component.locator('[data-request-prompt]')).toHaveCount(9);
  for (const index of [0, 1]) {
    const earlier = component.locator(`[data-message-id="compact-human-${index}"]`);
    await expect(earlier.getByTestId('user-message-surface')).toBeInViewport();
    await expect(earlier).toContainText(`Earlier request ${index + 1}.`);
    await expect(
      component.getByText(`Original earlier reply ${index + 1}.`, { exact: true }),
    ).toBeInViewport();
  }
  await info.attach('live-request-visible-history.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('an authoritative pending question stays outside quiet groups with one reachable wizard', async ({
  mount,
}) => {
  const question = pendingQuestion();
  const messages = [...sourceMessages(), question];
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 820,
    },
  });
  const decision = component.getByTestId('request-needs-input');
  await expect(decision).toBeVisible();
  await expect(decision.getByText('Keep my edit', { exact: true })).toBeVisible();
  await expect(decision.getByText('Allow overwrite', { exact: true })).toBeVisible();
  await expect(component.locator('[data-question-wizard]')).toHaveCount(1);
  await expect(
    component.locator('[data-request-background-group] [data-question-wizard]'),
  ).toHaveCount(0);
  // The quiet updates stay collapsed in their summary row beside the pending question.
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  await expect(component.getByTestId('request-background-more-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await decision.getByText('Keep my edit', { exact: true }).click();
  await expect(component.getByTestId('message-input').locator('.tiptap-editor')).toBeVisible();

  await component.update({
    props: {
      pendingQuestionMessageId: '',
      liveMessages: [
        ...messages,
        message('live-question-answer', 'user', 'Keep my edit.', { fromPrincipalId: 'local-user' }),
      ],
    },
  });
  await expect(component.getByTestId('request-needs-input')).toHaveCount(0);
  await expect(
    component.locator('[data-request-prompt]').filter({ hasText: 'Keep my edit.' }),
  ).toBeVisible();
});

// Enough earlier turns that the pending question leaves a 620px panel scrolled to the top.
const questionAfterLongHistory = () => {
  const history = Array.from({ length: 12 }, (_, index) => [
    message(`tray-human-${index}`, 'user', `Earlier request ${index + 1}.`, {
      fromPrincipalId: 'local-user',
    }),
    message(`tray-answer-${index}`, 'assistant', `Original earlier reply ${index + 1}.`),
  ]).flat();
  const question = pendingQuestion();
  return { question, messages: [...history, ...sourceMessages(), question] };
};

const questionTray = (component: Locator) => ({
  wizard: component.locator('[data-question-wizard]'),
  tab: component.locator('[data-testid="watch-tray-category"][data-watch-category="questions"]'),
  rows: component
    .locator('[data-testid="watch-tray-panel"][data-watch-category="questions"]')
    .getByTestId('watch-tray-row'),
});

/** Scroll the inline question away, then open its tray list with the keyboard. */
async function openQuestionsTrayOffscreen(component: Locator) {
  const { wizard, tab, rows } = questionTray(component);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  await expect(wizard).not.toBeInViewport();
  await tab.focus();
  await tab.press('Enter');
  await expect(tab).toHaveAttribute('aria-expanded', 'true');
  await expect(rows).toHaveCount(1);
}

async function activateQuestionRow(component: Locator) {
  const { rows } = questionTray(component);
  await expect(async () => {
    await rows.focus();
    await expect(rows).toBeFocused({ timeout: 500 });
  }).toPass();
  await rows.press('Enter');
  await expect(component.getByTestId('watch-tray')).toHaveAttribute('data-open', 'false');
}

test('a pending question scrolled out of view stays reachable from the watch tray', async ({
  mount,
}, info) => {
  const { question, messages } = questionAfterLongHistory();
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { wizard, tab, rows } = questionTray(component);
  await expect(wizard).toBeInViewport();
  await expect(tab).toBeVisible();

  await openQuestionsTrayOffscreen(component);
  await expect(rows).toContainText('Keep yours or allow the agent to overwrite it?');
  await info.attach('live-request-questions-tray.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  await activateQuestionRow(component);
  await expect(wizard).toBeInViewport();
  // The keyboard lands in the question, so it can be answered without a pointer.
  await expect
    .poll(() => wizard.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  // Landing there answers nothing.
  await expect(wizard.locator('[aria-checked="true"]')).toHaveCount(0);

  await component.update({
    props: {
      pendingQuestionMessageId: '',
      liveMessages: [
        ...messages,
        message('tray-question-answer', 'user', 'Keep my edit.', { fromPrincipalId: 'local-user' }),
      ],
    },
  });
  await expect(tab).toHaveCount(0);
});

test('a hidden pending question reopens with keyboard focus from the watch tray', async ({
  mount,
}) => {
  const { question, messages } = questionAfterLongHistory();
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { wizard } = questionTray(component);
  const card = component.getByTestId('question-wizard-card');
  await expect(card).toBeInViewport();
  await wizard.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(card).toHaveCount(0);

  await openQuestionsTrayOffscreen(component);
  await activateQuestionRow(component);
  await expect(card).toBeInViewport();
  await expect
    .poll(() => wizard.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
});

test('Questions tray opens the selected step and preserves out-of-order answers', async ({
  mount,
}, info) => {
  const { question, messages } = questionAfterLongHistory();
  question.contentBlocks?.push({
    type: 'resource',
    resource: {
      uri: 'intent://question/second',
      mimeType: QUESTION_RESOURCE_MIME_TYPE,
      text: JSON.stringify({
        attachmentId: 'second',
        header: 'Color',
        question: 'Which color?',
        options: [{ label: 'Blue' }, { label: 'Green' }],
      }),
    },
  });
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { wizard, tab, rows } = questionTray(component);
  await wizard.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(wizard.getByText(/Click to expand/i)).toBeVisible();
  await tab.click();
  await rows.filter({ hasText: 'Which color?' }).click();
  await expect(wizard.getByText('Which color?')).toBeInViewport();
  await component.screenshot({
    animations: 'disabled',
    path: info.outputPath('second-question.png'),
  });
  await wizard.getByText('Blue', { exact: true }).click();
  await expect(wizard.getByText('Keep my edit', { exact: true })).toBeVisible();
  await tab.press('Enter');
  await expect(rows).toHaveCount(2);
  await tab.press('ArrowUp');
  await expect(rows.last()).toBeFocused();
  await rows.last().press('Enter');
  await expect(wizard.locator('[aria-checked="true"]')).toContainText('Blue');
  await tab.press('Enter');
  await expect(rows).toHaveCount(2);
  await tab.press('ArrowUp');
  await rows.last().press('ArrowUp');
  await expect(rows.first()).toBeFocused();
  await rows.first().press('Enter');
  await expect(wizard.getByText('Keep my edit', { exact: true })).toBeVisible();
});

test('a pending question absent from the daemon-condensed timeline falls back to the composer instead of leaving a dead tray row', async ({
  mount,
}) => {
  const { question, messages } = questionAfterLongHistory();
  const detachedItems: CondensedTimelineItem[] = [
    {
      kind: 'request',
      id: 'req-tray-human-0',
      startSeq: 0,
      endSeq: 0,
      message: messages[0],
    },
    {
      kind: 'reply',
      id: 'reply-tray-answer-0',
      startSeq: 1,
      endSeq: 1,
      inputMessageId: messages[0].id,
      messages: [messages[1]],
    },
  ];
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      daemonCondensedItems: detachedItems,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { tab } = questionTray(component);
  const composerWizard = component
    .getByTestId('question-composer')
    .locator('[data-question-wizard]');
  await expect(composerWizard).toBeVisible();
  await expect(composerWizard.getByText('Keep my edit', { exact: true })).toBeVisible();
  await expect(tab).toHaveCount(0);

  // Once the daemon-condensed timeline includes the question message again, it moves back inline.
  await component.update({
    props: {
      daemonCondensedItems: [
        ...detachedItems,
        {
          kind: 'reply',
          id: `reply-${question.id}`,
          startSeq: 2,
          endSeq: 2,
          messages: [question],
        },
      ],
    },
  });
  await expect(composerWizard).toHaveCount(0);
  await expect(
    component.getByTestId('request-needs-input').locator('[data-question-wizard]'),
  ).toBeVisible();
  await expect(tab).toBeVisible();
});

test('clicking a Questions tray row whose inline card disappeared recovers in the composer on the selected step and logs a warning', async ({
  mount,
  page,
}) => {
  const { question, messages } = questionAfterLongHistory();
  question.contentBlocks?.push({
    type: 'resource',
    resource: {
      uri: 'intent://question/second',
      mimeType: QUESTION_RESOURCE_MIME_TYPE,
      text: JSON.stringify({
        attachmentId: 'second',
        header: 'Color',
        question: 'Which color?',
        options: [{ label: 'Blue' }, { label: 'Green' }],
      }),
    },
  });
  const warnings: string[] = [];
  page.on('console', (entry) => {
    if (entry.type() === 'warning') warnings.push(entry.text());
  });
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { tab, rows } = questionTray(component);
  const inlineWizard = component
    .getByTestId('request-needs-input')
    .locator('[data-question-wizard]');
  await expect(inlineWizard).toBeVisible();
  await expect(tab).toBeVisible();

  // Simulate the inline card vanishing from the transcript DOM while the tray still lists it.
  await inlineWizard.evaluate((node) => node.remove());
  await expect(component.locator('[data-question-wizard]')).toHaveCount(0);

  await tab.click();
  await rows.filter({ hasText: 'Which color?' }).click();

  const composerWizard = component
    .getByTestId('question-composer')
    .locator('[data-question-wizard]');
  await expect(composerWizard).toBeVisible();
  await expect(composerWizard.getByText('Which color?')).toBeVisible();
  await expect(composerWizard.getByText('Blue', { exact: true })).toBeVisible();
  await expect
    .poll(() => composerWizard.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await expect(tab).toHaveCount(0);
  expect(
    warnings.some((text) =>
      text.includes('Inline pending question card not reachable from the tray'),
    ),
  ).toBe(true);
});

test('clicking a Questions tray row whose hidden inline card became unreachable reopens in the composer', async ({
  mount,
  page,
}) => {
  const { question, messages } = questionAfterLongHistory();
  const warnings: string[] = [];
  page.on('console', (entry) => {
    if (entry.type() === 'warning') warnings.push(entry.text());
  });
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      pendingQuestionMessageId: question.id,
      condensed: true,
      height: 620,
    },
  });
  const { tab, rows } = questionTray(component);
  const inlineSection = component.getByTestId('request-needs-input');
  const inlineWizard = inlineSection.locator('[data-question-wizard]');
  await expect(inlineWizard).toBeVisible();

  await inlineWizard.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(inlineWizard.getByText(/Click to expand/i)).toBeVisible();

  // Hide the inline message host so the collapsed card is no longer visible in the transcript.
  await inlineSection.evaluate((node) => node.setAttribute('hidden', ''));
  await expect(inlineWizard).toBeHidden();

  await tab.click();
  await rows.first().click();

  const composerWizard = component
    .getByTestId('question-composer')
    .locator('[data-question-wizard]');
  await expect(composerWizard).toBeVisible();
  await expect(composerWizard.getByText('Keep my edit', { exact: true })).toBeVisible();
  await expect
    .poll(() => composerWizard.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await expect(tab).toHaveCount(0);
  expect(
    warnings.some((text) =>
      text.includes('Inline pending question card not reachable from the tray'),
    ),
  ).toBe(true);
});

test('inline decision choices stay open while the user has an unfinished composer draft', async ({
  mount,
}) => {
  const messages = sourceMessages();
  const component = await mount(ChatViewportFillHost, {
    props: { liveMessages: messages, condensed: true, height: 820 },
  });
  const editor = component.getByTestId('message-input').locator('.tiptap-editor');
  await editor.fill('Keep my unfinished draft.');
  const question = pendingQuestion();
  await component.update({
    props: {
      liveMessages: [...messages, question],
      pendingQuestionMessageId: question.id,
    },
  });
  await expect(
    component.getByTestId('request-needs-input').getByText('Keep my edit', { exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveText('Keep my unfinished draft.');
});

test('a narrow dark live panel keeps inline decisions and choices inside the content column', async ({
  mount,
  page,
}, info) => {
  await page.setViewportSize({ width: 420, height: 820 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const question = pendingQuestion();
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [...sourceMessages(), question],
      pendingQuestionMessageId: question.id,
      condensed: true,
      width: 380,
      height: 780,
      theme: 'dark',
    },
  });
  const decision = component.getByTestId('request-needs-input');
  await expect(decision).toBeVisible();
  const keep = decision.getByRole('radio', { name: 'Keep my edit', exact: true });
  await keep.focus();
  await keep.press('Space');
  await expect(keep).toHaveAttribute('aria-checked', 'true');
  const fit = await decision.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const panel = node.closest('.chat-panel-container')!.getBoundingClientRect();
    return (
      box.left >= panel.left && box.right <= panel.right && node.scrollWidth <= node.clientWidth
    );
  });
  expect(fit).toBe(true);
  await info.attach('live-request-decision-narrow-dark.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

const fileEditReply = (id: string, text: string): AgentMessage => ({
  ...message(id, 'assistant', text),
  contentBlocks: [
    {
      type: 'tool_use',
      id: `${id}-save`,
      name: 'save_file',
      input: { path: 'src/live-result.ts', content: `export const result = '${id}';` },
    },
    { type: 'text', text },
  ],
});

for (const repeatedPath of [false, true]) {
  test(`live file changes remain reachable with ${repeatedPath ? 'a redundant aggregate' : 'one assistant reply'}`, async ({
    mount,
  }, info) => {
    const messages = [
      ...(repeatedPath
        ? [
            message('earlier-file-request', 'user', 'Make the first edit.'),
            fileEditReply('earlier-file-reply', 'The first edit is saved.'),
          ]
        : []),
      message('live-file-request', 'user', 'Save the result.'),
      fileEditReply('live-file-reply', 'The result is saved.'),
    ];
    const component = await mount(ChatViewportFillHost, {
      props: { liveMessages: messages, condensed: true, captureFollowupActions: true, height: 820 },
    });
    const source = component.locator('[data-after-assistant-message="live-file-reply"]');
    const changes = source.getByTestId('file-changes-surface');
    await expect(changes).toHaveCount(1);
    await expect(
      changes.getByRole('button', { name: '1 file changed', exact: true }),
    ).toBeVisible();
    // Failure intent: an earlier human turn keeps its result and file summary
    // visible. Dedup removes only the redundant aggregate, not either source.
    const expectedSources = repeatedPath
      ? ['earlier-file-reply', 'live-file-reply']
      : ['live-file-reply'];
    const expectSourceSummaries = async () => {
      await expect(component.getByTestId('file-changes-surface')).toHaveCount(
        expectedSources.length,
      );
      for (const messageId of expectedSources) {
        const summary = component
          .locator(`[data-after-assistant-message="${messageId}"]`)
          .getByTestId('file-changes-surface');
        await expect(summary).toHaveCount(1);
        await expect(
          summary.getByRole('button', { name: '1 file changed', exact: true }),
        ).toBeVisible();
      }
    };
    await expectSourceSummaries();
    if (repeatedPath)
      await expect(component.locator('[data-message-id="earlier-file-reply"]')).toContainText(
        'The first edit is saved.',
      );
    await changes.getByRole('button').click();
    await expect
      .poll(async () =>
        JSON.parse((await component.getByTestId('followup-actions').textContent()) ?? '[]'),
      )
      .toEqual([
        {
          type: 'workspaceNavigation/openWorkspaceChatChanges',
          payload: [
            'viewport-fill',
            [
              expect.objectContaining({
                filePath: 'src/live-result.ts',
                toolCallId: 'live-file-reply-save',
              }),
            ],
            '1 file changed',
            expect.objectContaining({
              messageId: 'live-file-reply',
              agentId: 'primary',
              turnNumber: repeatedPath ? 2 : 1,
              isAggregate: false,
            }),
          ],
        },
      ]);
    await info.attach(`live-file-changes-${repeatedPath ? 'redundant' : 'single'}.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await component.update({ props: { condensed: false } });
    await expectSourceSummaries();
    await component.update({ props: { condensed: true } });
    await expectSourceSummaries();
  });
}

test('live auto-commit rows retain original turn endpoints and commit navigation', async ({
  mount,
}, info) => {
  const messages = [
    message('commit-first-request', 'user', 'Save the first edit.'),
    message('commit-first-progress', 'assistant', 'Inspect the first edit.'),
    message('commit-first-final', 'assistant', 'The first edit is saved.'),
    message('commit-second-request', 'user', 'Save the second edit.'),
    message('commit-second-final', 'assistant', 'The second edit is saved.'),
  ];
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: messages,
      condensed: true,
      captureFollowupActions: true,
      autoCommitStatuses: [
        {
          state: 'committed',
          hash: '1111111111111111111111111111111111111111',
          message: 'First canonical commit',
          fileCount: 1,
        },
        {
          state: 'committed',
          hash: '2222222222222222222222222222222222222222',
          message: 'Second canonical commit',
          fileCount: 2,
        },
      ],
      height: 820,
    },
  });
  const current = component.locator('[data-message-id="commit-second-final"]');
  await expect(
    current.getByRole('button', { name: 'Second canonical commit', exact: true }),
  ).toBeVisible();
  const older = component.locator('[data-message-id="commit-first-final"]');
  await expect(
    older.getByRole('button', { name: 'First canonical commit', exact: true }),
  ).toBeVisible();
  await expect(
    component
      .locator('[data-message-id="commit-first-progress"]')
      .getByRole('button', { name: 'First canonical commit', exact: true }),
  ).toHaveCount(0);
  await expect(
    component.getByRole('button', { name: 'First canonical commit', exact: true }),
  ).toHaveCount(1);
  await current.getByRole('button', { name: 'Second canonical commit', exact: true }).click();
  await expect
    .poll(async () =>
      JSON.parse((await component.getByTestId('followup-actions').textContent()) ?? '[]'),
    )
    .toEqual([
      {
        type: 'workspaceNavigation/openWorkspaceCommitChangeset',
        payload: [
          'viewport-fill',
          '2222222222222222222222222222222222222222',
          'Second canonical commit',
        ],
      },
    ]);
  await info.attach('live-auto-commit-turns.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const status of [
  { state: 'committing' as const, label: 'Auto-committing…' },
  {
    state: 'hook-failure' as const,
    status: 'waking-agent' as const,
    retryCount: 2,
    label: 'Pre-commit hooks failed',
  },
  {
    state: 'hook-failure' as const,
    status: 'retries-exhausted' as const,
    retryCount: 3,
    label: 'Auto-commit failed',
  },
]) {
  test(`live auto-commit preserves ${status.state === 'hook-failure' ? status.status : status.state} status`, async ({
    mount,
  }) => {
    const { label, ...canonicalStatus } = status;
    const component = await mount(ChatViewportFillHost, {
      props: {
        liveMessages: [
          message('commit-status-request', 'user', 'Save this change.'),
          message('commit-status-reply', 'assistant', 'The edit is ready.'),
        ],
        condensed: true,
        autoCommitStatuses: [canonicalStatus],
        height: 820,
      },
    });
    await expect(component.locator('[data-message-id="commit-status-reply"]')).toContainText(label);
    await expect(component.getByTestId('request-status')).toHaveCount(0);
  });
}

// Failure cases: an interrupted human answer disappears inside a collapsed wake;
// opening update details duplicates it; later wake-authored answers escape grouping.
test('an interrupted human answer remains visible beside quiet updates', async ({
  mount,
}, info) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [
        message('ownership-human', 'user', 'These are not my real workspaces.'),
        message('ownership-hook', 'user', 'Check finished.', {
          type: 'hook_wake',
          hookId: 'ownership-hook',
          hookName: 'Workspace check',
        }),
        message('ownership-agent', 'user', 'Workspace report.', {
          type: 'agent_message',
          fromAgentId: 'ownership-agent',
          fromAgentName: 'Workspace helper',
        }),
        message('ownership-answer', 'assistant', 'Your real workspaces are open now.'),
      ],
      condensed: true,
      height: 820,
    },
  });
  const answer = component.getByText('Your real workspaces are open now.', { exact: true });
  await expect(answer).toBeVisible();
  await expect(
    component.locator('[data-request-background-group] [data-message-id="ownership-answer"]'),
  ).toHaveCount(0);
  for (const toggle of await component.getByTestId('request-background-toggle').all()) {
    await toggle.press('Enter');
  }
  await expect(answer).toHaveCount(1);
  await expect(answer).toBeVisible();
  await info.attach('interrupted-human-answer.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('cross-workspace and Assistant updates stay named across provider_returned and keep clickable links when opened', async ({
  mount,
}, info) => {
  const remoteAgentId = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';
  const chiefAgentId = 'agent-11111111-2222-3333-4444-555555555555';
  const fromAgentName = 'Builder, workspace amber-falcon "Fix login"';
  const priorMessages: AgentMessage[] = [
    message('cw-human', 'user', 'Track the isolated test runner.', {
      fromPrincipalId: 'local-user',
    }),
    message('cw-initial', 'assistant', 'Monitoring the runner.'),
    message('cw-prior-hook', 'user', 'Earlier check completed.', {
      type: 'hook_wake',
      hookId: 'prior-check',
      hookName: 'Prior check',
      reason: 'dispatched',
      hookStillActive: false,
    }),
    message('cw-prior-answer', 'assistant', 'Previous run finished and links are ready.'),
  ];
  const lineageMessage = message(
    'cw-lineage',
    'user',
    `[MESSAGE FROM AGENT ${fromAgentName} (${remoteAgentId})]\n\nPlease kill the runner PID 471388.`,
    {
      type: 'lineage_message',
      fromAgentId: remoteAgentId,
      fromAgentName,
      fromWorkspaceId: 'amber-falcon',
      senderVerified: true,
    },
  );
  const returnedNotice: AgentMessage = {
    id: 'cw-provider-returned',
    role: 'system',
    timestamp: '2026-11-06T12:01:00.000Z',
    contentBlocks: [
      {
        type: 'text',
        text: 'Quota on claude-code has reset. Switched back from backup.',
      },
    ],
    metadata: {
      type: 'provider_returned',
      fromProvider: 'claude-code@backup',
      toProvider: 'claude-code',
      model: 'opus',
      reason: 'quota-reset',
    },
  };
  const streamingWork: AgentMessage = {
    id: 'cw-streaming-reply',
    role: 'assistant',
    timestamp: '2026-11-06T12:01:05.000Z',
    isStreaming: true,
    contentBlocks: [
      {
        type: 'text',
        text: 'The runner (471388) is untouched. Retrying with the exact runner PID.',
      },
      {
        type: 'tool_use',
        id: 'kill-tool',
        name: 'Bash',
        input: { command: 'kill -9 471388' },
      },
    ],
  };

  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [...priorMessages, lineageMessage, returnedNotice, streamingWork],
      condensed: true,
      lastSeen: 'cw-prior-answer',
      streamingStartedAt: Date.now() - 16_000,
      lineageSenderVerified: true,
      extraWorkspaces: [{ id: 'amber-falcon', title: 'Fix login redirect loop' }],
      height: 820,
    },
  });

  // Below the prior surfaced answer and New messages, the live tail names the cross-workspace sender
  // and keeps the quota-reset notice + trigger attached instead of showing bare Working.
  const liveTail = component.locator('[data-request-live-tail]');
  await expect(liveTail).toBeVisible();
  await expect(liveTail.getByTestId('turn-activity-detail')).toHaveText(
    'Builder (Fix login redirect loop)',
  );
  await expect(liveTail).toContainText('Retrying with the exact runner PID.');
  // The collapsed updates summary names the verified sender cleanly, never the raw daemon string.
  const summary = component.getByTestId('request-background-more-toggle');
  await expect(summary).toContainText('Builder (Fix login redirect loop)');
  await expect(summary).not.toContainText('workspace amber-falcon');
  await info.attach('condensed-lineage-live-tail.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  // Once settled, add an Assistant (chief_message) update and verify both show clean rows and links.
  const settledReply: AgentMessage = {
    ...message('cw-streaming-reply', 'assistant', 'Killed runner PID 471388 cleanly.'),
    timestamp: '2026-11-06T12:01:05.000Z',
  };
  const chiefMessage: AgentMessage = {
    ...message(
      'cw-chief',
      'user',
      `[MESSAGE FROM AGENT Chief of Staff (${chiefAgentId})]\n\nSummarize the cleanup for the status update.`,
      {
        type: 'chief_message',
        fromAgentId: chiefAgentId,
        fromAgentName: 'Chief of Staff',
        fromWorkspaceId: '__chief__',
        sourceMessageId: 'chief-source-1',
        sourceUrl: `intent://local/__chief__/agent/${chiefAgentId}/message/chief-source-1`,
      },
    ),
    timestamp: '2026-11-06T12:02:00.000Z',
  };
  const chiefReply: AgentMessage = {
    ...message('cw-chief-reply', 'assistant', 'Cleanup complete and verified.'),
    timestamp: '2026-11-06T12:02:05.000Z',
  };

  await component.update({
    props: {
      liveMessages: [
        ...priorMessages,
        lineageMessage,
        returnedNotice,
        settledReply,
        chiefMessage,
        chiefReply,
      ],
      streamingComplete: true,
    },
  });

  await expect(liveTail).toHaveCount(0);
  await expect(summary).toContainText('3 updates');
  await expect(summary).toContainText('Assistant');
  await expect(summary).toContainText('Builder (Fix login redirect loop)');
  await openUpdates(component);

  const lineageRow = component.locator('[data-request-background-update="update-cw-lineage"]');
  const chiefRow = component.locator('[data-request-background-update="update-cw-chief"]');
  await expect(lineageRow.getByTestId('request-background-sender')).toHaveText(
    'Builder (Fix login redirect loop)',
  );
  await expect(lineageRow.getByTestId('request-background-preview')).toHaveText(
    'Please kill the runner PID 471388.',
  );
  await expect(chiefRow.getByTestId('request-background-sender')).toHaveText('Assistant');
  await expect(chiefRow.getByTestId('request-background-preview')).toHaveText(
    'Summarize the cleanup for the status update.',
  );

  // Opening each update preserves the clickable cross-workspace workspace chip and Assistant source link.
  await lineageRow.getByTestId('request-background-toggle').press('Enter');
  await expect(lineageRow.getByTestId('agent-message-workspace')).toContainText(
    'Fix login redirect loop',
  );
  await expect(lineageRow.getByTestId('agent-message-disclosure-toggle')).toHaveCount(0);
  await expect(lineageRow).toContainText('Please kill the runner PID 471388.');
  await expect(lineageRow.locator('[data-message-id="cw-provider-returned"]')).toBeVisible();

  await chiefRow.getByTestId('request-background-toggle').press('Enter');
  await expect(chiefRow.getByTestId('agent-message-attribution')).toHaveAttribute(
    'href',
    `intent://local/__chief__/agent/${chiefAgentId}/message/chief-source-1`,
  );
  await expect(chiefRow.getByTestId('agent-message-disclosure-toggle')).toHaveCount(0);
  await expect(chiefRow).toContainText('Summarize the cleanup for the status update.');
  await info.attach('condensed-lineage-and-chief-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('mid-turn automatic wakes after tool-only work never trigger duplicate each keys', async ({
  mount,
  page,
}, info) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const human = message('dup-human', 'user', 'Redesign the Intent workspace view.', {
    fromPrincipalId: 'local-user',
  });
  const workOnly: AgentMessage = {
    ...message('dup-work', 'assistant', ''),
    contentBlocks: [
      { type: 'thinking', text: 'Inspecting the workspace layout before editing.' },
      {
        type: 'tool_use',
        id: 'dup-tool-1',
        name: 'Read',
        input: { path: 'WorkspaceLayout.svelte' },
      },
    ],
  };
  const midTurnWake = message('dup-wake', 'user', 'Sub-agent finished layout audit.', {
    type: 'hook_wake',
    hookId: 'audit-hook',
    hookName: 'Layout audit',
    reason: 'dispatched',
    hookStillActive: false,
  });
  const finalAnswer = message(
    'dup-answer',
    'assistant',
    'The workspace view redesign is ready to review.',
  );

  // Path 1: pending placeholder -> tool-only reply -> mid-turn wake while streaming -> final answer.
  const startedAt = Date.now();
  const component = await mount(ChatViewportFillHost, {
    props: {
      liveMessages: [human],
      condensed: true,
      streamingStartedAt: startedAt,
      streamingComplete: false,
      height: 820,
      focused: true,
    },
  });
  await expect(component.locator('[data-request-reply="pending-reply-dup-human"]')).toBeVisible();

  await component.update({
    props: {
      liveMessages: [human, workOnly],
      streamingComplete: false,
    },
  });
  await expect(component.locator('[data-request-reply="reply-dup-work"]')).toBeVisible();

  await component.update({
    props: {
      liveMessages: [human, workOnly, midTurnWake],
      streamingComplete: false,
    },
  });
  await expect(component.locator('[data-request-reply="reply-dup-work"]')).toBeVisible();
  await expect(component.locator('[data-request-reply="pending-reply-dup-human"]')).toBeVisible();

  await component.update({
    props: {
      liveMessages: [human, workOnly, midTurnWake, finalAnswer],
      streamingComplete: true,
    },
  });
  await expect(
    component.getByText('The workspace view redesign is ready to review.', { exact: true }),
  ).toBeVisible();
  await expect(component.locator('[data-request-reply="reply-dup-answer"]')).toBeVisible();

  // Path 2: settled tool-only reply -> mid-turn wake + answer in one update (no streaming placeholder).
  const secondHuman = message('dup2-human', 'user', 'Check the second turn too.', {
    fromPrincipalId: 'local-user',
  });
  const secondWork: AgentMessage = {
    ...message('dup2-work', 'assistant', ''),
    contentBlocks: [{ type: 'thinking', text: 'Checking second turn.' }],
  };
  const secondWake = message('dup2-wake', 'user', 'Background build finished.', {
    type: 'hook_wake',
    hookId: 'build-hook',
    hookName: 'Build check',
    reason: 'dispatched',
    hookStillActive: false,
  });
  const secondAnswer = message('dup2-answer', 'assistant', 'Second turn completed cleanly.');

  await component.update({
    props: {
      liveMessages: [human, workOnly, midTurnWake, finalAnswer, secondHuman, secondWork],
      streamingComplete: true,
    },
  });
  await expect(component.locator('[data-request-reply="reply-dup2-work"]')).toBeVisible();

  await component.update({
    props: {
      liveMessages: [
        human,
        workOnly,
        midTurnWake,
        finalAnswer,
        secondHuman,
        secondWork,
        secondWake,
        secondAnswer,
      ],
      streamingComplete: true,
    },
  });
  await expect(
    component.getByText('Second turn completed cleanly.', { exact: true }),
  ).toBeVisible();
  expect(pageErrors).toEqual([]);

  await info.attach('mid-turn-wake-no-duplicate-key.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
