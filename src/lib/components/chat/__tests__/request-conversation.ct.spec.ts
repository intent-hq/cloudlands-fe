import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import RequestConversationHost from './RequestConversationHost.svelte';
import ChatViewportFillHost from './ChatViewportFillHost.svelte';
import { createRequestConversationPreview } from '../request-conversation.preview-fixtures';

test('ChatPanel accepts explicit request rendering inputs and retains the full-transcript fallback', async ({
  mount,
}) => {
  const component = await mount(ChatViewportFillHost, {
    props: {
      requestPresentation: createRequestConversationPreview('default'),
      condensed: true,
      height: 820,
    },
  });
  await expect(component.locator('[data-request-conversation]')).toBeVisible();
  await expect(component.locator('[data-request-turn="capture"]')).toHaveAttribute(
    'data-request-state',
    'in-progress',
  );
  await expect(
    component.getByText('The split button is done and already merged into your app.'),
  ).toBeVisible();
  await expect(component.getByTestId('request-watching-tray')).toBeVisible();
  await component.update({ props: { condensed: false } });
  await expect(component.locator('[data-request-conversation]')).toHaveCount(0);
  await expect(component.getByTestId('chat-transcript-scroll-viewport')).toBeVisible();
});

test('quiet updates open independently while the meaningful reply stays visible', async ({
  mount,
}, info) => {
  const presentation = createRequestConversationPreview('default');
  // Separate sources retain independent disclosure; consecutive updates from one source group.
  const typecheckWake = presentation.items.find((item) => item.id === 'quiet-typecheck');
  if (typecheckWake?.kind === 'wake') typecheckWake.message.metadata!.fromAgentId = 'typecheck';
  const component = await mount(RequestConversationHost, { props: { presentation } });
  const review = component.locator('[data-request-background-update="quiet-review"]');
  const typecheck = component.locator('[data-request-background-update="quiet-typecheck"]');
  const first = review.getByTestId('request-background-toggle');
  const second = typecheck.getByTestId('request-background-toggle');
  // Both updates collapse into one summary row; opening it lists each with its own disclosure.
  const summary = component.getByTestId('request-background-more-toggle');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  await expect(summary).toContainText('2 updates');
  await summary.press('Enter');
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(2);
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toHaveAccessibleName(/Export agent/);
  await expect(second).toHaveAccessibleName(/Export agent/);
  // One sender: the summary names it, so each row shows the update's own first line.
  await expect(component.getByTestId('request-background-sender')).toHaveCount(0);
  await expect(first.getByTestId('request-background-preview')).toHaveText(
    'Review fixes in, 49 checks pass. Waiting on its type check.',
  );
  await expect(second.getByTestId('request-background-preview')).toHaveText(
    'Export agent is waiting on its type check',
  );
  await expect(
    component.getByText('The split button is done and already merged into your app.'),
  ).toBeVisible();
  await expect(component.locator('[data-request-background-item]')).toHaveCount(0);
  await expect(component.locator('[data-request-prompt]:visible')).toHaveCount(1);
  await first.focus();
  await first.press('Enter');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(review.locator('[data-message-role="event"]')).toBeVisible();
  await expect(typecheck.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await expect(component.locator('[data-message-id="quiet-review"]')).toHaveCount(1);
  await expect(typecheck).not.toHaveAttribute('data-request-background-item', '');
  await expect(component.locator('[data-message-id="quiet-typecheck"]')).toHaveCount(0);
  await second.press('Space');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(component.locator('[data-request-background-item]')).toHaveCount(2);
  await expect(typecheck.locator('[data-message-role="event"]')).toBeVisible();
  await expect(
    component
      .locator('[data-message-id="quiet-typecheck"]')
      .getByText('Export agent is waiting on its type check', { exact: true }),
  ).toBeVisible();
  await first.press('Space');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toBeFocused();
  await expect(review.locator('[data-message-role="event"]')).toHaveCount(0);
  await expect(typecheck.locator('[data-message-role="event"]')).toBeVisible();
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  const originalSecond = await second.elementHandle();
  const appended = structuredClone(presentation);
  appended.items.push({
    kind: 'wake',
    id: 'next-quiet',
    requestId: 'capture',
    state: 'status',
    source: 'Export agent',
    timestamp: '2026-11-06T12:02:13.000Z',
    summary: 'Still waiting on the type check.',
    message: {
      id: 'next-quiet',
      role: 'user',
      timestamp: '2026-11-06T12:02:13.000Z',
      metadata: { type: 'agent_message', fromAgentId: 'next-export' },
      contentBlocks: [{ type: 'text', text: 'A quiet check-in.' }],
    },
  });
  appended.items.splice(3, 0, appended.items.pop()!);
  await component.update({ props: { presentation: appended } });
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(3);
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  expect(await originalSecond!.evaluate((node) => node.isConnected)).toBe(true);
  const next = component.locator('[data-request-background-update="next-quiet"]');
  const nextToggle = next.getByTestId('request-background-toggle');
  await expect(nextToggle).toHaveAttribute('aria-expanded', 'false');
  await nextToggle.press('Enter');
  await expect(nextToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(next.locator('[data-message-role="event"]')).toBeVisible();
  await expect(
    component
      .locator('[data-message-id="next-quiet"]')
      .getByText('Still waiting on the type check.', { exact: true }),
  ).toBeVisible();
  await expect(
    component.getByText('The split button is done and already merged into your app.'),
  ).toBeVisible();
  await nextToggle.press('Space');
  await expect(nextToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(nextToggle).toBeFocused();
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await info.attach('request-default.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('a decision stays expanded and its inline choices call the supplied action once', async ({
  mount,
}, info) => {
  const choices: string[] = [];
  const component = await mount(RequestConversationHost, {
    props: {
      presentation: createRequestConversationPreview('waiting-on-you'),
      onChoice: (choice) => {
        choices.push(choice.choiceId);
      },
    },
  });
  await expect(
    component.getByTestId('request-status').filter({ hasText: 'Waiting on you' }),
  ).toBeVisible();
  const decision = component.getByTestId('request-needs-input');
  await expect(
    decision.getByText('Keep yours, or let it overwrite?', { exact: false }),
  ).toBeVisible();
  const keep = decision.getByRole('button', { name: 'Keep my edit', exact: true });
  await keep.focus();
  await keep.press('Enter');
  await expect.poll(() => choices).toEqual(['keep']);
  await info.attach('request-decision.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('late decisions stay under their older request until the user follows the jump chip', async ({
  mount,
}) => {
  const component = await mount(RequestConversationHost, {
    props: { presentation: createRequestConversationPreview('late-update') },
  });
  const older = component.locator('[data-request-turn="shortcuts"]');
  const current = component.locator('[data-request-turn="capture"]');
  await expect(older.getByTestId('request-turn-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(older.getByTestId('request-update-badge')).toBeVisible();
  await expect(current.getByTestId('request-needs-input')).toHaveCount(0);
  await component.getByTestId('request-jump-chip').click();
  await expect(older.getByTestId('request-turn-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(older.getByTestId('request-needs-input')).toBeVisible();
  await expect(older.getByTestId('request-needs-input')).toBeInViewport();
  await expect(older.getByRole('button', { name: 'Keep my edit', exact: true })).toBeFocused();
});

test('absorbed wake-ups are visible only in their reply work trace', async ({ mount }) => {
  const presentation = createRequestConversationPreview('absorbed');
  const wake = presentation.items.find((item) => item.kind === 'wake' && item.state === 'absorbed');
  if (!wake) throw new Error('The absorbed preview must include its mid-reply wake.');
  presentation.items = presentation.items.filter((item) => item.id !== wake.id);
  const opening = presentation.items.find((item) => item.kind === 'reply');
  if (opening?.kind === 'reply') {
    opening.isStreaming = true;
    opening.messages = opening.messages.map((message) => ({ ...message, isStreaming: true }));
  }
  const component = await mount(RequestConversationHost, {
    props: { presentation },
  });
  const reply = component.locator('[data-request-reply="opening-reply"]');
  const source = reply.locator('[data-message-id="opening-answer"]');
  const answer = source.getByText('I’ll restart your app once both land.', { exact: false });
  await expect(reply).toBeVisible();
  await expect(source).toHaveCount(1);
  // The streaming reply's work stays in the clipped live peek until its trace opens.
  const clip = reply.locator('[data-live-work-clip]');
  await expect(clip).toHaveAttribute('data-clipped', '');
  const originalReply = await reply.elementHandle();
  const original = await source.elementHandle();
  const withWake = structuredClone(presentation);
  withWake.items.push(wake);
  await component.update({ props: { presentation: withWake } });
  expect(await originalReply!.evaluate((node) => node.isConnected)).toBe(true);
  expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(reply).toHaveCount(1);
  await expect(source).toHaveCount(1);
  await expect(clip).toHaveAttribute('data-clipped', '');
  // The absorbed wake lives only in this reply's work trace (the clipped live peek),
  // never as a separate update row.
  await expect(clip.locator('[data-request-absorbed-wake]')).toHaveCount(1);
  await expect(component.getByTestId('request-background-toggle')).toHaveCount(0);
  const trace = reply.getByTestId('response-group-disclosure').first();
  await trace.click();
  await expect(reply.locator('[data-request-absorbed-wake]')).toBeVisible();
  await expect(clip).not.toHaveAttribute('data-clipped');
  await expect(answer).toBeVisible();
  await expect(answer).toHaveCount(1);
  await trace.click();
  await expect(clip).toHaveAttribute('data-clipped', '');
  await expect(clip.locator('[data-request-absorbed-wake]')).toHaveCount(1);
});

test('narrow decisions remain readable and keyboard reachable in the dark theme', async ({
  mount,
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const presentation = createRequestConversationPreview('waiting-on-you');
  const pending = presentation.items.find(
    (item) => item.kind === 'wake' && item.state === 'needs-input',
  );
  const overwriteLabel = 'Let the export agent overwrite the existing dock click-through behavior';
  if (pending?.kind === 'wake' && pending.state === 'needs-input') {
    pending.choices = [
      { id: 'keep', label: 'Keep my edit' },
      { id: 'overwrite', label: overwriteLabel },
    ];
  }
  const component = await mount(RequestConversationHost, {
    props: {
      presentation,
      width: 320,
      height: 720,
      theme: 'dark',
    },
  });
  const decision = component.getByTestId('request-needs-input');
  const overwrite = decision.getByRole('button', { name: overwriteLabel, exact: true });
  await expect(overwrite).toBeInViewport();
  await overwrite.focus();
  await expect(overwrite).toBeFocused();
  const overflow = await component.evaluate((node) => node.scrollWidth > node.clientWidth + 1);
  expect(overflow).toBe(false);
  await info.attach('request-narrow-dark.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('only important current-request arrivals show New below while reading above', async ({
  mount,
}) => {
  const presentation = createRequestConversationPreview('long');
  const component = await mount(RequestConversationHost, { props: { presentation, height: 520 } });
  const viewport = component.getByTestId('request-preview-scroll');
  await wheelUntilScrolled(viewport, { deltaY: -4000 });
  await expect
    .poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeGreaterThan(32);
  const quiet = structuredClone(presentation);
  const source = createRequestConversationPreview('default').items.find(
    (item) => item.kind === 'wake' && item.state === 'status',
  )!;
  quiet.items.push(source);
  await component.update({ props: { presentation: quiet } });
  await expect(component.getByTestId('request-new-below')).toHaveCount(0);
  const important = structuredClone(quiet);
  const resolution = createRequestConversationPreview('default').items.find(
    (item) => item.kind === 'wake' && item.state === 'resolves',
  )!;
  important.items.push(resolution);
  await component.update({ props: { presentation: important } });
  await expect(component.getByTestId('request-new-below')).toBeVisible();
  await component.getByTestId('request-new-below').click();
  await expect(
    component.getByText('The split button is done and already merged into your app.'),
  ).toBeInViewport();
  await expect(component.getByTestId('request-new-below')).toHaveCount(0);
});
