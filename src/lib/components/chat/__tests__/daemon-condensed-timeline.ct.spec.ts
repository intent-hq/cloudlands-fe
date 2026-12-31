import { expect, test } from '../../../../test/ct-test';
import type { AgentMessage } from '$shared/types';
import type { CondensedTimelineItem } from '$shared/types/condensed-timeline';
import DaemonCondensedTimelineHost from './DaemonCondensedTimelineHost.svelte';

function makeMsg(
  id: string,
  seq: number,
  role: AgentMessage['role'],
  text: string,
  extra: Partial<AgentMessage> = {},
): AgentMessage {
  return {
    id,
    seq,
    role,
    timestamp: `2026-12-15T07:00:${String(seq % 60).padStart(2, '0')}Z`,
    contentBlocks: [{ id: `${id}:0`, type: 'text', text }],
    ...extra,
  } as AgentMessage;
}

test('daemon-condensed 1,000-wake stub renders with 0 upfront group RPCs and lazy-hydrates headers, section body, omittedActivity, omittedMessages, and truncated failure count', async ({
  mount,
}, info) => {
  const component = await mount(DaemonCondensedTimelineHost);

  // 1. Initial render: 1,000 updates collapsed, older condensed page + surfaced closing reply
  //    render via real ChatMessage (no "Loading..." placeholders), 0 group RPCs.
  const updatesToggle = component.getByTestId('request-background-more-toggle');
  await expect(updatesToggle).toContainText('1,000 updates');
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(component.getByText('Older condensed page reply renders cleanly.')).toBeVisible();
  await expect(
    component.getByText('All 1,000 checks completed and release is green.'),
  ).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  await expect(component.getByTestId('turn-failure-count')).toHaveText('25×');

  const initialRpcs = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(initialRpcs.headerCalls).toHaveLength(0);
  expect(initialRpcs.messageCalls).toHaveLength(0);

  // 2. Level-1 expand: clicking summary fetches headers page 1 (zero wake body RPCs yet).
  await updatesToggle.click();
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByText('Checks started on commit 2874fd89')).toBeVisible();
  await expect(component.getByText('Clippy failed on target')).toBeVisible();

  const afterHeaders = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterHeaders.headerCalls).toEqual([{ startSeq: 2, endSeq: 2001 }]);
  expect(afterHeaders.messageCalls).toHaveLength(0);

  // Header pagination ("Show more") fetches page 2.
  await component.getByTestId('daemon-updates-headers-load-more').click();
  await expect(component.getByText('Unit test suite passed')).toBeVisible();
  const afterMoreHeaders = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterMoreHeaders.headerCalls).toHaveLength(2);
  expect(afterMoreHeaders.headerCalls[1]).toMatchObject({ nextToken: 'headers-page-2' });

  // 3. Level-2 expand: clicking one update row fetches only that section's [1, 2] messages.
  await component.getByTestId('request-background-toggle').first().click();
  await expect(component.getByText('Monitoring PR #4390 checks.')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  const afterSectionBody = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterSectionBody.messageCalls).toEqual([{ startSeq: 2, endSeq: 3 }]);

  // 4. omittedMessages button hydrates earlier messages of oversized reply inline and can collapse cleanly.
  await component.getByTestId('reply-load-omitted-messages').click();
  await expect(component.getByText('Earlier omitted reply body.')).toBeVisible();
  await expect(component.getByText('Closing summary of the oversized reply.')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  const oversizedToggle = component
    .locator('[data-request-reply="reply-oversized"] button[aria-expanded]')
    .first();
  await expect(oversizedToggle).toHaveAttribute('aria-expanded', 'true');
  await oversizedToggle.click();
  await expect(oversizedToggle).toHaveAttribute('aria-expanded', 'false');

  // 5. omittedActivity hydrates when expanding "Worked for ..." on the surfaced reply.
  const workedButton = component
    .locator('[data-request-reply="surfaced-update-w1000"] button[aria-expanded="false"]')
    .first();
  await workedButton.click();
  await expect(component.getByText('make check')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);

  await info.attach('daemon-condensed-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('daemon-condensed live update renders below surfaced reply and New messages divider, and never leaves a dangling trailing divider', async ({
  mount,
}, info) => {
  const streamingMsg = makeMsg(
    'a-duo-live',
    6,
    'assistant',
    'The folded Duo layout, with Lull tabs in the right-edge strip, is ready.',
    { isStreaming: true },
  );
  const requestItem: CondensedTimelineItem = {
    kind: 'request',
    id: 'req-1',
    startSeq: 1,
    endSeq: 1,
    message: makeMsg('u-1', 1, 'user', 'Show each type of event once by default.'),
  };
  const replyItem: CondensedTimelineItem = {
    kind: 'reply',
    id: 'reply-2',
    startSeq: 2,
    endSeq: 2,
    inputMessageId: 'u-1',
    messages: [makeMsg('a-2', 2, 'assistant', 'I have asked the UI designer to mock this up.')],
  };
  const surfacedPr166: CondensedTimelineItem = {
    kind: 'reply',
    id: 'surfaced-update-pr166',
    startSeq: 4,
    endSeq: 4,
    surfacedFrom: 'update-pr166',
    surfacedReason: 'closing',
    messages: [makeMsg('a-pr166', 4, 'assistant', 'I merged #166, the side rail.')],
    workSummary: { durationMs: 60_000, toolCount: 3, thinkingCount: 1, messageCount: 2 },
  };
  const liveUpdates: CondensedTimelineItem = {
    kind: 'updates',
    id: 'updates-3',
    startSeq: 3,
    endSeq: 6,
    totalSectionCount: 2,
    visibleUpdateCount: 2,
    failureCount: 0,
    recentSenders: [
      { kind: 'agent', label: 'iOS app core', count: 1 },
      { kind: 'pr', label: 'panghy/lull #166', count: 1 },
    ],
    otherSenderCount: 0,
    firstTimestamp: '2026-12-15T07:00:03Z',
    lastTimestamp: '2026-12-15T07:01:06Z',
    surfacedSectionIds: ['update-pr166'],
    liveSection: {
      id: 'update-duo',
      inputMessageId: 'u-duo',
      startSeq: 5,
      endSeq: 6,
      sender: { kind: 'agent', label: 'iOS app core' },
      message: streamingMsg,
    },
  };

  const component = await mount(DaemonCondensedTimelineHost, {
    props: {
      customItems: [requestItem, replyItem, liveUpdates, surfacedPr166],
      dividerAnchorId: 'a-pr166',
      isStreaming: true,
    },
  });

  // 1. Live update preview must NOT render inside the collapsed 2 updates row above #166.
  await expect(component.getByTestId('request-background-streaming-preview')).toHaveCount(0);
  const updatesRow = component.locator('[data-daemon-updates-group]');
  const surfacedReply = component.locator('[data-surfaced-update-reply]');
  const divider = component.locator('[data-new-messages-divider]');
  const liveTail = component.locator('[data-request-live-tail]');

  await expect(updatesRow).toBeVisible();
  await expect(surfacedReply).toBeVisible();
  await expect(divider).toHaveCount(1);
  await expect(liveTail).toBeVisible();
  await expect(liveTail.getByTestId('turn-activity-detail')).toHaveText('iOS app core');
  await expect(liveTail).toContainText('The folded Duo layout');

  // Verify visual top-to-bottom order: updates -> surfaced reply -> New messages -> live tail.
  const [updatesBox, surfacedBox, dividerBox, tailBox] = await Promise.all([
    updatesRow.boundingBox(),
    surfacedReply.boundingBox(),
    divider.boundingBox(),
    liveTail.boundingBox(),
  ]);
  expect(updatesBox!.y).toBeLessThan(surfacedBox!.y);
  expect(surfacedBox!.y).toBeLessThan(dividerBox!.y);
  expect(dividerBox!.y).toBeLessThan(tailBox!.y);

  await info.attach('daemon-condensed-live-tail-below-divider.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  // 2. Opening the 2 updates row hides the bottom live tail and avoids a dangling trailing divider.
  await component.getByTestId('request-background-more-toggle').click();
  await expect(liveTail).toHaveCount(0);
  await expect(divider).toHaveCount(0);

  // Closing restores both in order.
  await component.getByTestId('request-background-more-toggle').click();
  await expect(liveTail).toBeVisible();
  await expect(divider).toHaveCount(1);

  // 3. Settling the streaming update without surfacing (folded into 2 updates) leaves no dangling divider.
  const foldedUpdates: CondensedTimelineItem = {
    ...liveUpdates,
    liveSection: undefined,
  };
  await component.update({
    props: {
      customItems: [requestItem, replyItem, foldedUpdates, surfacedPr166],
      dividerAnchorId: 'a-pr166',
      isStreaming: false,
    },
  });
  await expect(liveTail).toHaveCount(0);
  await expect(divider).toHaveCount(0);

  // 4. Settling and surfacing the second update places New messages between the two surfaced replies.
  const surfacedDuo: CondensedTimelineItem = {
    kind: 'reply',
    id: 'surfaced-update-duo',
    startSeq: 6,
    endSeq: 6,
    surfacedFrom: 'update-duo',
    surfacedReason: 'closing',
    messages: [makeMsg('a-duo-live', 6, 'assistant', 'The folded Duo layout is ready to review.')],
  };
  await component.update({
    props: {
      customItems: [
        requestItem,
        replyItem,
        { ...foldedUpdates, surfacedSectionIds: ['update-pr166', 'update-duo'] },
        surfacedPr166,
        surfacedDuo,
      ],
      dividerAnchorId: 'a-pr166',
      isStreaming: false,
    },
  });
  await expect(divider).toHaveCount(1);
  const [firstBox, midDividerBox, secondBox] = await Promise.all([
    component.locator('[data-request-reply="surfaced-update-pr166"]').boundingBox(),
    divider.boundingBox(),
    component.locator('[data-request-reply="surfaced-update-duo"]').boundingBox(),
  ]);
  expect(firstBox!.y).toBeLessThan(midDividerBox!.y);
  expect(midDividerBox!.y).toBeLessThan(secondBox!.y);
});

test('shows initial agent request alongside live reply and keeps live reply visible when expanding a live updates group', async ({
  mount,
}, info) => {
  const initialBrief = makeMsg(
    'u-initial',
    0,
    'user',
    'Implement the scoring engine: benchmark-relative scoring for future challenges.',
    {
      metadata: {
        type: 'agent_message',
        fromAgentId: 'agent-spec-pm',
        fromAgentName: 'Spec PM',
      },
    },
  );
  const initialReply = makeMsg(
    'a-initial',
    1,
    'assistant',
    'Starting scoring engine implementation with benchmark-relative scoring.',
  );
  const laterUpdateInput = makeMsg(
    'u-followup',
    2,
    'user',
    'Please also include relative drawdown diagnostics in the scoring output.',
    {
      metadata: {
        type: 'agent_message',
        fromAgentId: 'agent-spec-pm',
        fromAgentName: 'Spec PM',
      },
    },
  );
  const liveFollowupReply = makeMsg(
    'a-followup-live',
    3,
    'assistant',
    'Adding relative drawdown alongside absolute metrics with zero-baseline guards.',
    { isStreaming: true },
  );

  const items: CondensedTimelineItem[] = [
    {
      kind: 'request',
      id: 'request-u-initial',
      startSeq: 0,
      endSeq: 0,
      message: initialBrief,
      fromAgent: true,
    },
    {
      kind: 'reply',
      id: 'reply-a-initial',
      startSeq: 1,
      endSeq: 1,
      inputMessageId: 'u-initial',
      messages: [initialReply],
    },
    {
      kind: 'updates',
      id: 'updates-u-followup',
      startSeq: 2,
      endSeq: 2,
      totalSectionCount: 1,
      visibleUpdateCount: 1,
      failureCount: 0,
      recentSenders: [{ kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm', count: 1 }],
      otherSenderCount: 0,
      firstTimestamp: '2026-12-15T07:00:02Z',
      lastTimestamp: '2026-12-15T07:00:02Z',
      singleSection: {
        id: 'update-u-followup',
        inputMessageId: 'u-followup',
        startSeq: 2,
        endSeq: 2,
        kind: 'agent',
        sender: { kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm' },
        preview: 'Please also include relative drawdown diagnostics',
        timestamp: '2026-12-15T07:00:02Z',
        hasFailure: false,
        hasReply: false,
        replySurfaced: false,
        isBookkeeping: false,
        messageCount: 1,
      },
      liveSection: {
        id: 'update-u-followup',
        inputMessageId: 'u-followup',
        startSeq: 2,
        endSeq: 3,
        sender: { kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm' },
        message: liveFollowupReply,
      },
    },
  ];

  const component = await mount(DaemonCondensedTimelineHost, {
    props: {
      customItems: items,
      customGroupMessages: {
        '2:2': [laterUpdateInput],
      },
      isStreaming: true,
    },
  });

  // 1. Initial agent brief and its reply are both visible without expanding anything.
  await expect(component.getByTestId('request-agent-sender')).toContainText('Spec PM');
  await expect(
    component.getByText(
      'Implement the scoring engine: benchmark-relative scoring for future challenges.',
    ),
  ).toBeVisible();
  await expect(
    component.getByText('Starting scoring engine implementation with benchmark-relative scoring.'),
  ).toBeVisible();

  // 2. Collapsed later live update shows the live streaming preview below the 1 update pill.
  const updatesToggle = component.getByTestId('request-background-more-toggle');
  await expect(updatesToggle).toContainText('1 update');
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(
    component.getByText(
      'Adding relative drawdown alongside absolute metrics with zero-baseline guards.',
    ),
  ).toBeVisible();

  // 3. Expanding the live update keeps BOTH the trigger message AND the live streaming reply visible.
  await updatesToggle.click();
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(
    component.getByText('Please also include relative drawdown diagnostics in the scoring output.'),
  ).toBeVisible();
  await expect(
    component.getByText(
      'Adding relative drawdown alongside absolute metrics with zero-baseline guards.',
    ),
  ).toBeVisible();

  await info.attach('initial-agent-request-and-expanded-live-update.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('multi-update DaemonUpdatesGroup keeps live reply visible when opened before and after expanding the live row', async ({
  mount,
}) => {
  const earlierInput = makeMsg('u-prev', 2, 'user', 'Earlier check completed.');
  const liveInput = makeMsg('u-live', 4, 'user', 'Verify the scoring diagnostics.');
  const liveReply = makeMsg(
    'a-live',
    5,
    'assistant',
    'Running scoring diagnostics across all buckets now.',
    { isStreaming: true },
  );

  const items: CondensedTimelineItem[] = [
    {
      kind: 'updates',
      id: 'updates-multi-live',
      startSeq: 2,
      endSeq: 4,
      totalSectionCount: 2,
      visibleUpdateCount: 2,
      failureCount: 0,
      recentSenders: [{ kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm', count: 2 }],
      otherSenderCount: 0,
      firstTimestamp: '2026-12-15T07:00:02Z',
      lastTimestamp: '2026-12-15T07:00:04Z',
      liveSection: {
        id: 'update-u-live',
        inputMessageId: 'u-live',
        startSeq: 4,
        endSeq: 5,
        sender: { kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm' },
        message: liveReply,
      },
    },
  ];

  const component = await mount(DaemonCondensedTimelineHost, {
    props: {
      customItems: items,
      customGroupHeaders: {
        '2:4': [
          {
            id: 'update-u-prev',
            inputMessageId: 'u-prev',
            startSeq: 2,
            endSeq: 3,
            kind: 'agent',
            sender: { kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm' },
            preview: 'Earlier check completed.',
            timestamp: '2026-12-15T07:00:02Z',
            hasFailure: false,
            hasReply: true,
            replySurfaced: false,
            isBookkeeping: false,
            messageCount: 2,
          },
          {
            id: 'update-u-live',
            inputMessageId: 'u-live',
            startSeq: 4,
            endSeq: 4,
            kind: 'agent',
            sender: { kind: 'agent', label: 'Spec PM', agentId: 'agent-spec-pm' },
            preview: 'Verify the scoring diagnostics.',
            timestamp: '2026-12-15T07:00:04Z',
            hasFailure: false,
            hasReply: false,
            replySurfaced: false,
            isBookkeeping: false,
            messageCount: 1,
          },
        ],
      },
      customGroupMessages: {
        '2:3': [earlierInput],
        '4:4': [liveInput],
      },
      isStreaming: true,
    },
  });

  // 1. Open the 2-updates group: live reply stays visible under the collapsed live row.
  await component.getByTestId('request-background-more-toggle').click();
  await expect(
    component.getByText('Running scoring diagnostics across all buckets now.'),
  ).toBeVisible();

  // 2. Expand the live row: both the trigger message and the live reply are visible together.
  await component.getByTestId('request-background-toggle').nth(1).click();
  await expect(
    component.getByTestId('user-message-surface').getByText('Verify the scoring diagnostics.'),
  ).toBeVisible();
  await expect(
    component.getByText('Running scoring diagnostics across all buckets now.'),
  ).toBeVisible();
});
