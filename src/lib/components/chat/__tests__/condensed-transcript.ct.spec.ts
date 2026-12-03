import {
  expect,
  expectMotionToSettle,
  test,
  wheelUntilScrolled,
  pauseClock,
} from '../../../../test/ct-test';
import type { Locator, MountResult } from '@playwright/experimental-ct-svelte';
import CondensedTranscriptHost from './CondensedTranscriptHost.svelte';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';
import CondensedHistoryGapHost from './CondensedHistoryGapHost.svelte';
import type { AgentMessage } from '$shared/types';
import {
  condensedEventHistory as eventHistory,
  condensedEventQueue,
  condensedResponseHistory,
  condensedNextResponse,
} from '../condensed-transcript.preview-fixtures';

// A reply's own work disclosure controls its response body; authored groups inside the body do not.
const REPLY_WORK_DISCLOSURE =
  '[data-testid="response-group-disclosure"][aria-controls^="conversation-response-"]';

function backgroundRow(root: Locator, messageId: string) {
  return root.locator(`[data-request-background-update="update-${messageId}"]`);
}

function backgroundToggle(root: Locator, messageId: string) {
  return backgroundRow(root, messageId).getByTestId('request-background-toggle');
}

// Two or more updates fold into a stack led by the newest; open it to reach older rows.
async function openUpdateStack(root: Locator) {
  const more = root.getByTestId('request-background-more-toggle');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toBeFocused();
}

test.setTimeout(120_000);

function workedDetailsMessages(following = false): AgentMessage[] {
  return [
    {
      id: 'sticky-worked-question',
      role: 'user',
      timestamp: '2026-10-22T12:00:00Z',
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [
        { type: 'text', text: 'Review the full implementation and explain the result.' },
      ],
    },
    {
      id: 'sticky-worked-answer',
      role: 'assistant',
      timestamp: '2026-10-22T12:01:00Z',
      metadata: { duration_ms: 60_000 },
      contentBlocks: [
        ...Array.from({ length: 36 }, (_, index) => [
          {
            type: 'text' as const,
            id: `sticky-prose-${index}`,
            text: `Review step ${index + 1}: checked the implementation and its surrounding behavior.`,
          },
          {
            type: 'tool_use' as const,
            id: `sticky-tool-${index}`,
            name: 'view',
            input: { path: `src/module-${index}.ts` },
          },
        ]).flat(),
        { type: 'text', id: 'sticky-final', text: 'The reviewed changes are ready.' },
      ],
    },
    ...(following
      ? [
          {
            id: 'sticky-next-question',
            role: 'user' as const,
            timestamp: '2026-10-22T12:02:00Z',
            metadata: { fromPrincipalId: 'local-user' },
            contentBlocks: [{ type: 'text' as const, text: 'Explain the next part in detail.' }],
          },
          {
            id: 'sticky-next-answer',
            role: 'assistant' as const,
            timestamp: '2026-10-22T12:03:00Z',
            contentBlocks: [
              {
                type: 'text' as const,
                text: Array.from(
                  { length: 35 },
                  (_, index) =>
                    `Following answer paragraph ${index + 1}. This belongs to a later human question.`,
                ).join('\n\n'),
              },
            ],
          },
        ]
      : []),
  ];
}

test('the request and Worked stay pinned with expanded details at panel zoom', async ({
  mount,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      cardSeamMessages: workedDetailsMessages(true),
      fullTranscript: false,
      height: 600,
      zoom: 1.25,
    },
  });
  // Failure intent: an older human turn must retain its full bubble and final
  // answer without opening a title-only history row. Only its work folds.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(
    component.locator('[data-request-prompt] [data-testid="user-message-surface"]'),
  ).toHaveCount(2);
  await expect(component.getByText('The reviewed changes are ready.')).toBeVisible();
  const worked = component.getByTestId('response-group-disclosure').first();
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  await expect(worked).toHaveAccessibleName(/^Worked for\s*[\d\shmd]*$/);
  await worked.click();
  await expect(worked).toHaveAttribute('aria-expanded', 'true');
  const firstDetail = component.getByText(
    'Review step 1: checked the implementation and its surrounding behavior.',
  );
  await expect(firstDetail).toBeInViewport();
  const workedRow = component
    .getByTestId('response-group')
    .first()
    .locator('[data-operational-disclosure-row]');
  await expect
    .poll(async () => {
      // Measure the row edge: the button's text line sits inside the row.
      const header = await workedRow.boundingBox();
      const detail = await firstDetail.boundingBox();
      return header && detail ? (detail.y - header.y - header.height) / 1.25 : Infinity;
    })
    .toBeLessThanOrEqual(16);
  await wheelUntilScrolled(viewport, { deltaY: 600 });
  await expect(component.getByTestId('pinned-user-prompt')).toHaveCount(0);
  const prompt = component.locator(
    '[data-request-prompt][data-message-id="sticky-worked-question"]',
  );
  await expect(prompt).toBeInViewport();
  await expect(worked).toBeInViewport();
  await expect
    .poll(async () => {
      const anchor = await prompt.boundingBox();
      const clip = await viewport.boundingBox();
      return anchor && clip ? Math.abs(anchor.y - clip.y) / 1.25 : Infinity;
    })
    .toBeLessThanOrEqual(16);
  await info.attach('sticky-worked-open.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await worked.click();
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
  await expect(worked).toBeFocused();
  await expect(component.getByText('The reviewed changes are ready.')).toBeInViewport();
  await expect(
    component.getByText('Review step 1: checked the implementation and its surrounding behavior.'),
  ).toBeHidden();
  await info.attach('sticky-worked-collapsed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`Worked expands and collapses its mounted answer with ${reducedMotion} motion`, async ({
    mount,
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: { cardSeamMessages: workedDetailsMessages(), fullTranscript: false, height: 700 },
    });
    const worked = component.getByTestId('response-group-disclosure').first();
    const answer = component.getByText('The reviewed changes are ready.');
    await expect(answer).toBeVisible();
    const original = await answer.elementHandle();
    const id = await worked.getAttribute('aria-controls');
    const body = component.locator(`[id="${id}"]`);
    const initial = await body.evaluate((node) => node.getBoundingClientRect().height);
    await worked.focus();
    await page.keyboard.press('Enter');
    await expect(worked).toHaveAttribute('aria-expanded', 'true');
    await expect
      .poll(() => body.evaluate((node) => node.getBoundingClientRect().height))
      .toBeGreaterThan(initial + 100);
    await page.keyboard.press('Space');
    await expect(worked).toHaveAttribute('aria-expanded', 'false');
    await expect(worked).toBeFocused();
    await expect
      .poll(() => body.evaluate((node) => node.getBoundingClientRect().height))
      .toBeLessThan(initial + 1);
    expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
    await expect(answer).toBeInViewport();
  });
}

test('automatic response hydration does not replay disclosure height motion', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const messages = workedDetailsMessages();
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      cardSeamMessages: messages,
      liveMessages: messages,
      liveStreaming: false,
      transcriptReady: true,
      fullTranscript: false,
      height: 700,
    },
  });
  const worked = component.getByTestId('response-group-disclosure').first();
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
  await expect(component.getByText('The reviewed changes are ready.')).toBeVisible();
  const detailsId = await worked.getAttribute('aria-controls');
  const body = component.locator(`[id="${detailsId}"]`);
  const probe = await body.evaluateHandle((node) => {
    const content = node.firstElementChild;
    if (!(content instanceof HTMLElement)) throw new Error('Response content is missing');
    const capture = {
      running: true,
      frame: 0,
      samples: [] as { body: number; content: number }[],
    };
    const sample = () => {
      if (!capture.running || !node.isConnected) return;
      capture.samples.push({
        body: node.getBoundingClientRect().height,
        content: content.getBoundingClientRect().height,
      });
      capture.frame = requestAnimationFrame(sample);
    };
    capture.frame = requestAnimationFrame(sample);
    return capture;
  });
  const hydrated = messages.map((message) => ({
    ...message,
    contentBlocks: message.contentBlocks?.map((block) =>
      block.id === 'sticky-final'
        ? {
            ...block,
            text: Array.from(
              { length: 12 },
              (_, index) => `Loaded answer paragraph ${index + 1}. The result is now available.`,
            ).join('\n\n'),
          }
        : block,
    ),
  }));
  await component.update({ props: { liveMessages: hydrated } });
  await expect(
    component.getByText('Loaded answer paragraph 12. The result is now available.'),
  ).toBeVisible();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const samples = await probe.evaluate((capture) => {
    capture.running = false;
    cancelAnimationFrame(capture.frame);
    return capture.samples;
  });
  await probe.dispose();
  await info.attach('automatic-response-heights.json', {
    body: JSON.stringify(samples),
    contentType: 'application/json',
  });
  expect(samples.length).toBeGreaterThan(0);
  // Loading must expose the answer at its natural height in every frame.
  // A disclosure tween here clips new text and fights the scroll anchor.
  expect(
    Math.max(...samples.map((sample) => Math.abs(sample.content - sample.body))),
  ).toBeLessThanOrEqual(1);
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
});

async function settledSeekViewport(component: MountResult<typeof CondensedHistoryGapHost>) {
  // Spacer attachment can precede the initial forward join and anchor writes.
  // Start the gesture only after the live tail and its geometry have settled.
  await expect(component.getByText('The latest answer is ready.')).toBeVisible();
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.getByTestId('chat-virtual-scrollback-spacer')).toBeAttached();
  await expectMotionToSettle(viewport);
  return viewport;
}

async function expectEarlierContent(component: MountResult<typeof CondensedHistoryGapHost>) {
  for (const text of ['An earlier human question.', 'The earlier answer is available.']) {
    await expect
      .poll(
        () =>
          component.getByText(text, { exact: true }).evaluateAll((nodes) =>
            nodes.some((node) => {
              const rect = node.getBoundingClientRect();
              // The question may be in the pinned prompt; answers must remain
              // within their transcript viewport. Ignore hidden accessible copies.
              const viewport = node.closest('[data-testid="chat-transcript-scroll-viewport"]');
              const clip = viewport?.getBoundingClientRect() ?? {
                top: 0,
                bottom: window.innerHeight,
                left: 0,
                right: window.innerWidth,
              };
              return (
                rect.width > 1 &&
                rect.height > 1 &&
                rect.top < clip.bottom &&
                rect.bottom > clip.top &&
                rect.left < clip.right &&
                rect.right > clip.left
              );
            }),
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
  }
}

test('condensed history resumes forward prefetch after reversing above an already observed gap', async ({
  mount,
  page,
}, info) => {
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: { longHistory: true, humanInGap: true, height: 700, pagesReleased: 0 },
  });
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const gap = component.getByTestId('chat-history-forward-edge');
  const requests = () =>
    component.evaluate((root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]'));
  // The forward edge follows the long resident answer; approach it to begin loading.
  await wheelUntilScrolled(viewport, {
    deltaY: await viewport.evaluate((node) => node.scrollHeight),
  });
  await expect.poll(async () => (await requests()).length).toBe(1);
  await expect(component.getByTestId('chat-history-gap-load-button')).toHaveCount(0);
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((node) => node.scrollHeight)),
  });
  // Admit the older answer before positioning its lower edge. Its initial
  // offscreen LazyTurn placeholder does not have the final text height.
  await expect
    .poll(() =>
      component
        .locator('[data-message-id="gap-earlier-answer"]')
        .last()
        .evaluate((row) => row.getBoundingClientRect().height),
    )
    .toBeGreaterThan(await viewport.evaluate((node) => node.clientHeight));
  // Keep the gap inside the observer's prefetch area but outside the visible
  // viewport. Reversing here does not create another intersection edge.
  await viewport.evaluate((node) => {
    const gap = node.querySelector('[data-testid="chat-history-forward-edge"]')!;
    node.scrollTop += gap.getBoundingClientRect().top - node.getBoundingClientRect().bottom - 120;
  });
  await component.update({ props: { pagesReleased: 1 } });
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- Observe that releasing a page does not start another fetch before fresh downward input.
  await page.waitForTimeout(700);
  expect((await requests()).length).toBe(1);
  const distance = await gap.evaluate((node) => {
    const viewport = node.closest('[data-testid="chat-transcript-scroll-viewport"]')!;
    return node.getBoundingClientRect().top - viewport.getBoundingClientRect().bottom;
  });
  expect(distance).toBeGreaterThan(0);
  expect(distance).toBeLessThan(200);
  const scrollBefore = await viewport.evaluate((node) => node.scrollTop);
  await wheelUntilScrolled(viewport, { deltaY: 20, attemptTimeout: 5000 });
  await expect.poll(async () => (await requests()).length).toBe(2);
  await expect
    .poll(() =>
      viewport.evaluate((node, start) => Math.abs(node.scrollTop - start - 20), scrollBefore),
    )
    .toBeLessThan(2);
  // The live tail remains hidden until attachment. Keep the resident answer's identity.
  await expect(component.locator('[data-message-id="gap-final-answer"]')).toHaveCount(0);
  const answer = component.locator('[data-message-id="gap-earlier-answer"] p').first();
  const node = await answer.elementHandle();
  await info.attach('forward-prefetch.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await component.update({ props: { pagesReleased: 2 } });
  await expect(gap).toHaveCount(0);
  await expect(
    component.locator('[data-request-prompt][data-message-id="gap-middle-input"]'),
  ).toBeVisible();
  // A newly loaded human boundary must not fold away the earlier reply.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(
    component.locator('[data-message-id="gap-middle-input"]').getByTestId('user-message-surface'),
  ).toBeVisible();
  await expect(component.locator('[data-message-id="gap-earlier-answer"]')).toBeVisible();
  expect(await node!.evaluate((row) => row.isConnected)).toBe(true);
  expect((await requests()).length).toBe(2);
  await expect(component.getByTestId('chat-history-gap-load-button')).toHaveCount(0);
  await info.attach('forward-prefetch-settled.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('condensed history gap joins chronological replies while keeping wake sections independent', async ({
  mount,
}, info) => {
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
  });
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  await expect(backgroundToggle(component, 'gap-tail-input')).toHaveAccessibleName(/Hook/);
  await expect
    .poll(() =>
      component.evaluate(
        (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
      ),
    )
    .toBe(2);
  const updates = backgroundToggle(component, 'gap-tail-input');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(1);
  await expect(updates).toHaveAccessibleName(/Hook/);
  await expect(component.locator('[data-message-id="gap-earlier-answer"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-middle-answer"]')).toHaveCount(0);
  const requests = await component.evaluate((root) =>
    JSON.parse(root.getAttribute('data-gap-requests') ?? '[]'),
  );
  expect(requests).toEqual([
    [
      'chat-panel-operational-agent',
      50,
      null,
      'gap-earlier-answer',
      null,
      'chat-panel-operational-geometry',
    ],
    [
      'chat-panel-operational-agent',
      50,
      'gap-forward',
      null,
      null,
      'chat-panel-operational-geometry',
    ],
  ]);
  // A resident DOM row can still sit outside the transcript viewport while
  // page anchoring settles. Verify readable content before capturing it.
  await updates.scrollIntoViewIfNeeded();
  await expect(updates).toBeInViewport();
  await info.attach('joined-history-response.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await openUpdateStack(component);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(2);
  await backgroundToggle(component, 'gap-middle-input').press('Enter');
  await updates.press('Space');
  await expect(backgroundToggle(component, 'gap-middle-input')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(updates).toHaveAttribute('aria-expanded', 'true');
  const rail = component.locator('[data-request-background-item]');
  await expect(rail).toHaveCount(2);
  const middleItem = backgroundRow(component, 'gap-middle-input');
  const tailItem = backgroundRow(component, 'gap-tail-input');
  await expect(middleItem.locator('[data-message-id="gap-middle-input"]')).toHaveCount(1);
  await expect(tailItem.locator('[data-message-id="gap-tail-input"]')).toHaveCount(1);
  await expect(middleItem.locator('[data-message-id="gap-middle-answer"]')).toBeVisible();
  await expect(tailItem.getByTestId('request-background-trigger').locator('time')).toBeVisible();
  // The opened tail card shows its reply's work trace directly.
  await expect(tailItem.getByTestId('response-group-disclosure')).toHaveCount(0);
  await expect(tailItem.locator('[data-tool-use-id="gap-last-tool"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-earlier-answer"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-middle-answer"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-final-answer"]')).toContainText(
    'The latest answer is ready.',
  );
  await info.attach('joined-history-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('condensed history gap stays joined when an unloaded prefix cursor stops advancing', async ({
  mount,
  page,
}, info) => {
  await page.clock.install();
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: { startOrdinal: 100 },
  });
  await expect
    .poll(() =>
      component.evaluate(
        (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
      ),
    )
    .toBe(4);
  // Two pages repair the gap. An anchored older page establishes its cursor;
  // the next page repeats it, so automatic loading stops without reopening the gap.
  const requests = await component.evaluate((root) =>
    JSON.parse(root.getAttribute('data-gap-requests') ?? '[]'),
  );
  expect(requests.slice(2)).toEqual([
    [
      'chat-panel-operational-agent',
      50,
      null,
      'gap-earlier-answer',
      null,
      'chat-panel-operational-geometry',
    ],
    [
      'chat-panel-operational-agent',
      50,
      'gap-backward',
      null,
      null,
      'chat-panel-operational-geometry',
    ],
  ]);
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  const updates = backgroundToggle(component, 'gap-tail-input');
  // Both joined updates fold into one stack led by the newest.
  await expect(component.locator('[data-request-background-group]')).toHaveCount(1);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(1);
  await expect(component.getByTestId('request-background-more-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(component.locator('[data-message-id="gap-earlier-answer"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-middle-answer"]')).toHaveCount(0);
  await expect(updates).toHaveAccessibleName(/Hook/);
  await pauseClock(page);
  await component.update({ props: { height: 820 } });
  await page.clock.runFor(1500);
  expect(
    await component.evaluate(
      (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
    ),
  ).toBe(4);
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  await info.attach('compact-live-end.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('condensed history gap keeps the visible answer mounted as older pages join', async ({
  mount,
  page,
}) => {
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: { pagesReleased: 0 },
  });
  // The resident answer is visible while the live tail is still detached.
  await expect(component.locator('[data-message-id="gap-final-answer"]')).toHaveCount(0);
  const answer = component
    .locator('[data-message-id="gap-earlier-answer"]')
    .getByText('An earlier automatic status update.', { exact: true });
  await expect(answer).toBeVisible();
  const original = await answer.elementHandle();
  expect(original).not.toBeNull();
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await component.update({ props: { pagesReleased: 1 } });
  await expect
    .poll(() =>
      component.evaluate(
        (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
      ),
    )
    .toBe(2);
  await component.update({ props: { pagesReleased: 2 } });
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  // Replacing an unchanged answer restarts message hydration and produces a
  // visible flash for every raw page in a long automatic response.
  expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    'An earlier automatic status update.',
  );
  await expect(answer).toBeInViewport();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
});

test('condensed history gap preserves a real human boundary found while loading', async ({
  mount,
}, info) => {
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: { humanInGap: true },
  });
  await expect(component.getByText('A new human question inside the gap.')).toBeVisible();
  await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
  // Failure intent: discovering a human request keeps both its full user
  // bubble and the earlier authored result visible without a history toggle.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(
    component
      .locator('[data-request-prompt][data-message-id="gap-middle-input"]')
      .getByTestId('user-message-surface'),
  ).toBeVisible();
  await expect(component.locator('[data-message-id="gap-earlier-answer"]')).toBeVisible();
  await expect(component.locator('[data-message-id="gap-middle-answer"]')).toBeVisible();
  const updates = backgroundToggle(component, 'gap-tail-input');
  await expect(updates).toHaveAttribute('aria-expanded', 'false');
  await expect(updates).toHaveAccessibleName(/Hook/);
  await updates.click();
  await expect(component.locator('[data-message-id="gap-final-answer"]')).toContainText(
    'The latest answer is ready.',
  );
  await info.attach('loaded-human-boundary.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('full transcript scrollback lands on earlier content after a fast upward seek', async ({
  mount,
}, info) => {
  const component = await mount(CondensedHistoryGapHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: { startOrdinal: 100, fastSeek: true, fullTranscript: true },
  });
  const viewport = await settledSeekViewport(component);
  await wheelUntilScrolled(viewport, {
    deltaY: -(await viewport.evaluate((element) => element.scrollHeight)),
  });
  await expect
    .poll(() =>
      component.evaluate((root) =>
        JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').some(
          (args: Array<string | number | null>) => typeof args[4] === 'number',
        ),
      ),
    )
    .toBe(true);
  // Loading older rows alone is insufficient: the reader must land on them.
  await expectEarlierContent(component);
  await info.attach('upward-scrollback-content.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const seekFailure of ['error', 'unsupported'] as const) {
  test(`full transcript scrollback falls back after a fast ${seekFailure} seek`, async ({
    mount,
  }) => {
    const component = await mount(CondensedHistoryGapHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: { startOrdinal: 100, fastSeek: true, seekFailure, fullTranscript: true },
    });
    const viewport = await settledSeekViewport(component);
    await wheelUntilScrolled(viewport, {
      deltaY: -(await viewport.evaluate((element) => element.scrollHeight)),
    });
    // Distinguish a missed gesture from a seek whose rejection needs fallback.
    await expect
      .poll(() =>
        component.evaluate((root) =>
          JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').some(
            (args: Array<string | number | null>) => typeof args[4] === 'number',
          ),
        ),
      )
      .toBe(true);
    // Failure retains a non-null old segment ordinal. It must not count as a landing.
    await expect
      .poll(() =>
        component.evaluate((root) => {
          const requests: Array<Array<string | number | null>> = JSON.parse(
            root.getAttribute('data-gap-requests') ?? '[]',
          );
          const seek = requests.findIndex((args) => typeof args[4] === 'number');
          return seek >= 0 && requests.slice(seek + 1).some((args) => args[4] === null);
        }),
      )
      .toBe(true);
    await expectEarlierContent(component);
  });
}

for (const failure of ['error', 'stalled'] as const) {
  test(`condensed history gap stops on ${failure} and allows an explicit retry`, async ({
    mount,
    page,
  }, info) => {
    const component = await mount(CondensedHistoryGapHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: { failure },
    });
    await expect
      .poll(() =>
        component.evaluate(
          (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
        ),
      )
      .toBe(2);
    await expect(component.getByTestId('chat-history-gap-load-button')).toBeVisible();
    await component.update({ props: { height: 820 } });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(
      await component.evaluate(
        (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
      ),
    ).toBe(2);
    await info.attach(`history-${failure}.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await component.getByTestId('chat-history-gap-load-button').click();
    await expect(component.getByTestId('chat-history-forward-edge')).toHaveCount(0);
    await expect(component.getByText('An earlier automatic status update.')).toBeVisible();
    expect(
      await component.evaluate(
        (root) => JSON.parse(root.getAttribute('data-gap-requests') ?? '[]').length,
      ),
    ).toBe(3);
    await info.attach(`history-${failure}-retry.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
  });
}

test('finishing text remains visible after compaction in the same response', async ({
  mount,
}, info) => {
  const messages = workedDetailsMessages().map((message) =>
    message.role === 'assistant'
      ? {
          ...message,
          contentBlocks: [
            {
              type: 'tool_use' as const,
              id: 'verify',
              name: 'view',
              input: { path: 'src/ChatPanel.svelte' },
            },
            {
              type: 'text' as const,
              text: 'Verified with repeated live scrolling and 18 browser cases.\n\nThe updated preview is open.',
            },
            { type: 'tool_use' as const, id: 'compact', name: 'compact', input: {} },
            { type: 'tool_result' as const, tool_use_id: 'compact', output: 'Compacted' },
          ],
        }
      : message,
  );
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      cardSeamMessages: messages,
      fullTranscript: false,
      transcriptReady: true,
      height: 650,
    },
  });
  const worked = component.getByTestId('response-group-disclosure');
  const conclusion = component
    .locator('[data-assistant-prose]')
    .filter({ hasText: 'The updated preview is open.' });
  await expect(conclusion).toBeVisible();
  await expect(conclusion).toContainText(
    'Verified with repeated live scrolling and 18 browser cases.',
  );
  await expect(conclusion).toHaveCount(1);
  await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);
  await worked.click();
  await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
  await expect(conclusion).toHaveCount(1);
  await worked.click();
  await expect(conclusion).toBeInViewport();
  await info.attach('finishing-text-after-compaction.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('wake boundaries split work durations and keep only the newest stretch working across midnight', async ({
  mount,
  page,
}, info) => {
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
  const response = component.locator('[data-request-reply="reply-response-initial"]');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(1);
  await expect(backgroundToggle(component, 'response-review')).toHaveAccessibleName(
    /intent-hq\/intent.*42/,
  );
  await openUpdateStack(component);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(2);
  await backgroundToggle(component, 'response-hook').press('Enter');
  await backgroundToggle(component, 'response-review').press('Space');
  const worked = response.getByTestId('response-group-disclosure').first();
  const followup = component.locator('[data-request-reply="update-response-review"]');
  await expect(component.getByTestId('turn-activity-duration')).toHaveCount(1);
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
  await expect(response.getByTestId('turn-activity-duration')).toHaveText('30s');
  await expect(component.getByText('All checks passed. Ready for your review.')).toBeVisible();
  await expect(component.getByText('The change is ready; checks are running.')).toBeVisible();
  await expect(component.locator('[data-message-id="response-progress"]')).toBeVisible();
  await expect(response.locator('[data-tool-use-id]')).toHaveCount(0);
  // The opened update card shows its reply's work trace directly, without a nested disclosure.
  await expect(followup.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(followup.locator('[data-tool-use-id="final-read"]')).toBeVisible();
  await info.attach('one-response.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await worked.focus();
  await page.keyboard.press('Enter');
  await expect(component.getByText('The change is ready; checks are running.')).toBeVisible();
  await expect(component.locator('[data-message-id="response-progress"]')).toBeVisible();
  await expect(response.locator('[data-tool-use-id]')).toHaveCount(1);
  await expect(followup.locator('[data-tool-use-id="final-read"]')).toBeVisible();
  await info.attach('one-response-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Space');
  await expect(worked).toBeFocused();
  await expect(worked).toHaveAttribute('aria-expanded', 'false');

  const continuation = {
    id: 'response-live-followup',
    role: 'assistant' as const,
    timestamp: '2026-10-22T00:04:00.000Z',
    isStreaming: true,
    contentBlocks: [
      {
        type: 'tool_use' as const,
        id: 'followup-tool',
        name: 'view',
        input: { path: 'src/followup.ts' },
      },
    ],
  };
  await component.update({
    props: { liveMessages: [...condensedResponseHistory, continuation], liveStreaming: true },
  });
  await expect(component.getByTestId('turn-activity-duration')).toHaveCount(1);
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
  const followupAnswer = followup
    .locator('[data-message-id="response-final"]')
    .getByText('All checks passed. Ready for your review.', { exact: true });
  await expect(
    response.getByText('The change is ready; checks are running.', { exact: true }),
  ).toBeVisible();
  await expect(worked).toHaveAttribute('aria-label', /^Worked/);
  // The live continuation stays in the opened card with its trace shown directly.
  await expect(followup.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(followup.locator('[data-tool-use-id="followup-tool"]')).toBeVisible();
  await expect(followupAnswer).toBeVisible();
  const completedHistory = [
    ...condensedResponseHistory,
    {
      ...continuation,
      isStreaming: false,
      metadata: { duration_ms: 5_000 },
      contentBlocks: [
        ...continuation.contentBlocks,
        { type: 'text' as const, text: 'Follow-up checks are complete.' },
      ],
    },
  ];
  await component.update({ props: { liveMessages: completedHistory, liveStreaming: false } });
  await expect(worked).toHaveAttribute('aria-expanded', 'false');
  await expect(followup.locator(REPLY_WORK_DISCLOSURE)).toHaveCount(0);
  await expect(followup.getByText('Follow-up checks are complete.')).toBeVisible();
  await expect(followup.locator('[data-tool-use-id="followup-tool"]')).toBeVisible();
  await expect(followupAnswer).toBeVisible();
  await info.attach('continued-response.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  await component.update({
    props: { liveMessages: [...completedHistory, ...condensedNextResponse] },
  });
  // A later request must leave earlier human bubbles, results and manual
  // work/update disclosure state intact rather than hiding the whole turn.
  await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
  await expect(
    component.locator('[data-request-prompt] [data-testid="user-message-surface"]'),
  ).toHaveCount(2);
  await expect(
    response.getByText('The change is ready; checks are running.', { exact: true }),
  ).toBeVisible();
  await expect(component.getByText('Follow-up checks are complete.')).toBeVisible();
  await expect(backgroundToggle(component, 'response-review')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(component.getByTestId('turn-activity-duration')).toHaveCount(2);
  await expect(component.getByText('The result includes both changes.')).toBeVisible();
  await component.update({ props: { fullTranscript: true } });
  await expect(component.getByTestId('turn-activity-duration')).toHaveCount(0);
  await expect(component.getByText('The change is ready; checks are running.')).toBeVisible();
  await expect(component.getByText('The build passed; review is still running.')).toBeVisible();
  await expect(component.locator('[data-conversation-role="event"]')).toHaveCount(2);
  await info.attach('source-transcript.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const navigation of ['search', 'deep-link'] as const) {
  test(`${navigation} reveals the background rail without opening unrelated work`, async ({
    mount,
    page,
  }, info) => {
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: {
        width: 560,
        height: 800,
        fullTranscript: false,
        transcriptReady: true,
        cardSeamMessages: [...condensedResponseHistory, ...condensedNextResponse],
      },
    });
    const reply = component.locator('[data-request-reply="update-response-hook"]');
    const events = backgroundToggle(component, 'response-hook');
    // Failure intent: search owns only background/work expansions. Earlier
    // human bubbles and their authored result already exist in the transcript.
    await expect(component.getByTestId('request-history-toggle')).toHaveCount(0);
    const prompt = component
      .locator('[data-request-prompt][data-message-id="response-question"]')
      .getByTestId('user-message-surface');
    await expect(prompt).toContainText('Finish the change and watch its checks.');
    const originalPrompt = await prompt.elementHandle();
    await expect(component.locator('[data-request-reply="reply-response-initial"]')).toContainText(
      'The change is ready; checks are running.',
    );
    // The older update starts folded inside the stack led by the newest.
    await expect(events).toHaveCount(0);
    await expect(reply).toHaveCount(0);
    if (navigation === 'search') {
      await component
        .getByTestId('chat-transcript-scroll-viewport')
        .click({ position: { x: 4, y: 4 } });
      await page.keyboard.press('ControlOrMeta+f');
      await component
        .getByRole('search', { name: 'Find in panel' })
        .getByRole('textbox')
        .fill('The build passed; review is still running.');
    } else {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('chat:open-message', {
            detail: {
              agentId: 'chat-panel-operational-agent',
              messageId: 'response-progress',
              query: 'The build passed; review is still running.',
              requestId: 'shared-response-link',
            },
          }),
        ),
      );
    }
    expect(await originalPrompt!.evaluate((node) => node.isConnected)).toBe(true);
    await expect(reply).toBeVisible();
    await expect(reply.getByTestId('response-group-disclosure')).toHaveCount(0);
    await expect(reply.locator('[data-message-id="response-progress"]')).toBeVisible();
    await expect(events).toHaveAttribute('aria-expanded', 'true');
    await expect(
      component
        .locator('[data-request-reply="reply-response-initial"]')
        .getByTestId('response-group-disclosure')
        .first(),
    ).toHaveAttribute('aria-expanded', 'false');
    await expect(component.locator('[data-message-id="response-initial"]')).toBeVisible();
    await expect(component.getByText('The build passed; review is still running.')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (kind) =>
            CSS.highlights
              ? [...CSS.highlights.keys()].some((key) =>
                  kind === 'search' ? key === 'current-search-result' : key.includes('deep-open'),
                )
              : false,
          navigation,
        ),
      )
      .toBe(true);
    await info.attach(`${navigation}-earlier-response.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    if (navigation === 'search') {
      await page.keyboard.press('Escape');
      await expect(reply).toHaveCount(0);
      // Closing search restores the folded stack.
      await expect(events).toHaveCount(0);
      expect(await originalPrompt!.evaluate((node) => node.isConnected)).toBe(true);
      await expect(
        component.locator('[data-request-reply="reply-response-initial"]'),
      ).toContainText('The change is ready; checks are running.');
    }
  });
}

for (const renderer of ['streaming', 'settled'] as const) {
  test(`${renderer}: reveal working details without losing the answer or keyboard focus`, async ({
    mount,
    page,
  }, info) => {
    const component = await mount(CondensedTranscriptHost, { props: { renderer } });
    const activity = component.getByTestId('response-group-disclosure');
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
    await expect(component.getByText('I found the existing implementation.')).toBeHidden();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);
    await info.attach('condensed.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });

    await activity.focus();
    await page.keyboard.press('Enter');
    await expect(activity).toHaveAttribute('aria-expanded', 'true');
    await expect(component.getByText('I found the existing implementation.')).toBeVisible();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
    await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
    await info.attach('details.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await page.keyboard.press('Space');
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(activity).toBeFocused();
  });
}

test('an earlier grouped answer stays expanded below its activity', async ({ mount }, info) => {
  const component = await mount(CondensedTranscriptHost, {
    props: {
      latest: false,
      contentOverride: [
        { type: 'text', text: '<group:Working>Read the source.' },
        { type: 'tool_use', id: 'grouped-read', name: 'view', input: { path: 'src/source.ts' } },
        { type: 'text', text: '</group><group:Result>Both answer parts stay visible.' },
        { type: 'text', text: 'The second part is ready too.</group>' },
      ],
    },
  });
  await expect(component.getByText('Both answer parts stay visible.')).toBeVisible();
  await expect(component.getByText('The second part is ready too.')).toBeVisible();
  await expect(component.getByTestId('response-group-disclosure').first()).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await info.attach('grouped-answer.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('live duration stays on one line and retains a manually opened disclosure at completion', async ({
  mount,
  page,
}, info) => {
  await page.clock.install();
  const component = await mount(CondensedTranscriptHost, { props: { live: true } });
  const activity = component.getByTestId('response-group-disclosure');
  await expect(activity).toHaveAttribute('aria-expanded', 'false');
  await expect(activity).toHaveAccessibleName(/^Working\s*[\d\shms]*$/);
  await pauseClock(page);
  const elapsed = component.getByTestId('turn-activity-duration');
  const duration = await elapsed.innerText();
  await page.clock.fastForward(2000);
  await expect(elapsed).not.toHaveText(duration);
  // Let disclosure motion and completion render before the final timer baseline.
  await page.clock.resume();
  await component.update({ props: { live: true, phase: 'next' } });
  await expect(activity).toHaveAccessibleName(/^Working\s*[\d\shms]*$/);
  await expect(activity).toHaveAttribute('aria-expanded', 'false');
  await activity.click();
  await component.update({ props: { live: false, phase: 'complete' } });
  await expect(activity).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
  await pauseClock(page);
  const finalDuration = await elapsed.innerText();
  await page.clock.fastForward(3000);
  await expect(elapsed).toHaveText(finalDuration);
  await info.attach('live-completed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('full transcript restores intermediate narration and survives a renderer remount', async ({
  mount,
}, info) => {
  const component = await mount(CondensedTranscriptHost);
  await component.update({ props: { raw: true } });
  await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await expect(component.getByTestId('turn-activity-step')).toHaveCount(0);
  await component.update({ props: { raw: true, generation: 1 } });
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await info.attach('full-transcript.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('a narrow dark conversation keeps its activity control and answer usable', async ({
  mount,
  page,
}, info) => {
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const component = await mount(CondensedTranscriptHost, { props: { theme: 'dark', width: 300 } });
  const activity = component.getByTestId('response-group-disclosure');
  await expect(activity).toBeInViewport();
  await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
  const overflows = await component.evaluate((root) => root.scrollWidth > root.clientWidth);
  expect(overflows).toBe(false);
  await activity.click();
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await info.attach('narrow-dark.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('automatic history stays inline while pending events use the pinned row', async ({
  mount,
  page,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: {
      mockBackend: { 'agent.getQueue': { success: true, queue: condensedEventQueue } },
    },
    props: {
      width: 560,
      height: 680,
      fullTranscript: false,
      transcriptReady: true,
      emptySubscriptions: true,
      cardSeamMessages: eventHistory,
      queueMessages: condensedEventQueue,
    },
  });
  const footer = component.getByTestId('event-subscriptions-card');
  const disclosure = footer.getByRole('button', { name: /needs attention/i });
  const details = footer.locator('[data-testid="watch-tray-panel"][data-watch-category="queued"]');
  await expect(footer).toBeVisible();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(disclosure).toHaveAccessibleName(/needs attention/i);
  await expect(component.locator('[data-conversation-role="user"]')).toHaveCount(1);
  await expect(component.locator('[data-request-reply="reply-answer"]')).toContainText(
    'The change is ready.',
  );
  await expect(backgroundToggle(component, 'agent-update')).toHaveAccessibleName(
    /Reviewer.*Review is complete\./,
  );
  await expect(component.getByText('Keep my draft in the queue.')).toBeVisible();
  const transcript = component.getByTestId('chat-transcript-scroll-viewport');
  await openUpdateStack(transcript);
  for (const id of ['hook-update', 'pr-update', 'agent-update']) {
    await backgroundToggle(transcript, id).press('Enter');
  }
  const hook = transcript.locator('[data-message-id="hook-update"]');
  const review = transcript.locator('[data-message-id="pr-update"]');
  await expect(hook).toBeVisible();
  await expect(review).toBeVisible();
  await expect(component.getByText('The change is ready.')).toBeVisible();
  // Opened cards show each source body directly under the card header.
  await expect(hook.getByText('The build completed.')).toBeVisible();
  await expect(review.getByText('All checks passed.')).toBeVisible();
  await expect(transcript.getByTestId('automated-wake-toggle')).toHaveCount(0);
  await expect(
    backgroundRow(component, 'hook-update').getByTestId('response-group-disclosure'),
  ).toHaveCount(0);
  await expect(
    backgroundRow(component, 'pr-update').getByTestId('response-group-disclosure'),
  ).toHaveCount(0);
  await expect(component.getByTestId('turn-activity-duration')).toHaveText('42s');
  await expect(component.getByTestId('event-subscriptions-history')).toHaveCount(0);
  await expect(component.getByText('The deployment check failed.')).toBeHidden();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(details).toBeVisible();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  const failedRow = details.locator('[data-testid="watch-tray-row"][data-attention="true"]');
  await expect(failedRow).toBeVisible();
  await expect(hook.getByText('The build completed.')).toBeVisible();
  await expect(review.getByText('All checks passed.')).toBeVisible();
  await info.attach('waiting-events.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await failedRow.press('Enter');
  const failedDetails = page.locator('[data-testid="watch-pill-details"]');
  await expect(failedDetails.getByText('The deployment check failed.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(failedRow).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(disclosure).toBeFocused();
  await expect(backgroundToggle(transcript, 'agent-update')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(hook.getByText('The build completed.')).toBeVisible();
  await expect(review.getByText('All checks passed.')).toBeVisible();
  const pinned = await footer.evaluate(
    (element) => !!element.closest('[data-testid="chat-composer-shell"]'),
  );
  expect(pinned).toBe(true);
});

test('full transcript keeps automatic inputs visibly distinct from human prompts', async ({
  mount,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 560,
      height: 800,
      fullTranscript: true,
      cardSeamMessages: eventHistory,
    },
  });
  await expect(component.locator('[data-conversation-role="event"]')).toHaveCount(3);
  await expect(component.locator('[data-conversation-role="user"]')).toHaveCount(1);
  await info.attach('expanded-events.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const navigation of ['search', 'deep-link', 'deep-link-without-query'] as const) {
  test(`${navigation} reveals automatic event history inline`, async ({ mount, page }, info) => {
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: {
        width: 560,
        height: 740,
        fullTranscript: false,
        transcriptReady: true,
        cardSeamMessages: eventHistory,
      },
    });
    const transcript = component.getByTestId('chat-transcript-scroll-viewport');
    const message = transcript.locator('[data-message-id="pr-update"]');
    const events = backgroundToggle(transcript, 'pr-update');
    // The middle update starts folded inside the stack led by the newest.
    await expect(events).toHaveCount(0);
    await expect(message).toHaveCount(0);
    if (navigation === 'search') {
      await component
        .getByTestId('chat-transcript-scroll-viewport')
        .click({ position: { x: 4, y: 4 } });
      await page.keyboard.press('ControlOrMeta+f');
      await component
        .getByRole('search', { name: 'Find in panel' })
        .getByRole('textbox')
        .fill('All checks passed.');
    } else {
      await page.evaluate(
        (query) =>
          window.dispatchEvent(
            new CustomEvent('chat:open-message', {
              detail: {
                agentId: 'chat-panel-operational-agent',
                messageId: 'pr-update',
                query,
                requestId: 'automatic-event-link',
              },
            }),
          ),
        navigation === 'deep-link' ? 'All checks passed.' : undefined,
      );
    }
    await expect(events).toHaveAttribute('aria-expanded', 'true');
    await expect(message.getByTestId('automated-wake-toggle')).toHaveCount(0);
    await expect(message.getByText('All checks passed.')).toBeVisible();
    await expect(component.locator('[data-message-id="pr-update"]')).toHaveCount(1);
    await expect(transcript.locator('[data-request-background-item]')).toHaveCount(1);
    // Unrelated updates stay closed.
    await expect(transcript.locator('[data-message-id="hook-update"]')).toHaveCount(0);
    await expect(transcript.locator('[data-message-id="agent-update"]')).toHaveCount(0);
    await expect(component.getByTestId('response-group-disclosure')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    if (navigation !== 'deep-link-without-query')
      await expect
        .poll(() =>
          page.evaluate((kind) => {
            const registry = CSS.highlights;
            return registry
              ? [...registry.keys()].some((key) =>
                  kind === 'search' ? key === 'current-search-result' : key.includes('deep-open'),
                )
              : false;
          }, navigation),
        )
        .toBe(true);
    await info.attach(`${navigation}-event.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    if (navigation === 'search') {
      const query = component.getByRole('search', { name: 'Find in panel' }).getByRole('textbox');
      await query.fill('');
      await expect(message).toHaveCount(0);
      // Clearing search restores the folded stack; the reader opens it to reach the update.
      await expect(events).toHaveCount(0);
      await openUpdateStack(transcript);
      await expect(events).toHaveAttribute('aria-expanded', 'false');
      await events.click();
      await expect(
        backgroundRow(component, 'pr-update').getByTestId('response-group-disclosure'),
      ).toHaveCount(0);
      await expect(message.getByText('All checks passed.')).toBeVisible();
      await query.fill('All checks passed.');
      await expect(message.getByText('All checks passed.')).toBeVisible();
      await query.fill('');
      // A reader-opened card stays open after search clears.
      await expect(events).toHaveAttribute('aria-expanded', 'true');
      await expect(message.getByText('All checks passed.')).toBeVisible();
    }
  });
}

test('delivered failures remain discoverable in background updates without an empty watching tray', async ({
  mount,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 320,
      height: 520,
      fullTranscript: false,
      transcriptReady: true,
      emptySubscriptions: true,
      cardSeamMessages: [
        ...eventHistory,
        {
          id: 'failed-worker',
          role: 'user',
          timestamp: '2026-10-22T12:01:00.000Z',
          metadata: {
            type: 'event_notification',
            eventCount: 1,
            eventTypes: ['agent:failed'],
            events: [
              {
                type: 'agent:failed',
                timestamp: '2026-10-22T12:01:00.000Z',
                data: { agentId: 'worker', agentName: 'Build verifier' },
              },
            ],
          },
          contentBlocks: [
            { type: 'text', text: '[WORKSPACE EVENTS]\nThe build verifier stopped.' },
          ],
        },
      ],
    },
  });
  const events = backgroundToggle(component, 'failed-worker');
  await expect(events).toHaveAttribute('aria-expanded', 'false');
  // The first authored answer separates the three earlier deliveries from
  // this later failure: the earlier three fold into a stack, the failure stands alone.
  await expect(component.locator('[data-request-background-group]')).toHaveCount(2);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(2);
  await expect(component.getByTestId('request-background-more-toggle')).toHaveCount(1);
  await openUpdateStack(component);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(4);
  await expect(events).toHaveAccessibleName(/Build verifier/);
  await events.click();
  const wake = component
    .getByTestId('chat-transcript-scroll-viewport')
    .locator('[data-message-id="failed-worker"]');
  await expect(
    backgroundRow(component, 'failed-worker').getByTestId('response-group-disclosure'),
  ).toHaveCount(0);
  // The card header is the only header: it names the failed worker, with no nested disclosure.
  await expect(wake.getByTestId('event-wakeup-summary')).toHaveCount(0);
  await expect(events).toHaveAttribute('aria-expanded', 'true');
  await expect(events).toHaveAccessibleName(/Build verifier.*failed/i);
  await expect(events).toBeFocused();
  await expect(events).toBeInViewport();
  await expect(component.getByTestId('event-subscriptions-card')).toBeHidden();
  await expect(wake.getByTestId('event-wakeup-details')).toHaveCount(1);
  await expect(component.locator('[data-message-id="failed-worker"]')).toHaveCount(1);
  await info.attach('failed-event.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
