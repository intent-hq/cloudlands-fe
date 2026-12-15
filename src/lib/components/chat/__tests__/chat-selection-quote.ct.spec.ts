import type { Locator } from '@playwright/test';
import type { AgentMessage } from '$shared/types';
import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import { failOnConsoleErrors } from '../../../../test/ct-console-errors';
import ChatPanelComposerGeometryHost from './ChatPanelComposerGeometryHost.svelte';

test.setTimeout(120_000);
failOnConsoleErrors(test);

const hooksConfig = {
  mockBackend: {
    'agent.getQueue': { success: true, queue: [] },
  },
};

const baseProps = {
  width: 660,
  height: 700,
  transcript: true,
  submissionSupport: true,
};

async function selectSubstring(locator: Locator, substring: string) {
  await locator.evaluate((root, target) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const value = node.textContent ?? '';
      const index = value.indexOf(target);
      if (index !== -1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + target.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return;
      }
    }
    throw new Error(`Substring not found in locator: ${target}`);
  }, substring);
}

for (const theme of ['light', 'dark'] as const) {
  test(`shows and focuses quote popover on text selection, inserts on Enter, and sends on second Enter (${theme})`, async ({
    mount,
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const component = await mount(ChatPanelComposerGeometryHost, {
      hooksConfig,
      props: { ...baseProps, theme },
    });
    await page.evaluate(() => document.fonts.ready);

    const assistantMessage = component.locator('[data-message-id="attention-assistant-11"]');
    await expect(assistantMessage).toBeVisible();
    const snippet = 'preserves the current behavior';
    await selectSubstring(assistantMessage, snippet);

    // Popover appears immediately upon selection with the comment input focused and highlight preserved.
    const popover = page.getByTestId('chat-selection-quote-popover');
    const quoteInput = page.getByTestId('chat-selection-quote-input');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('chat-selection-quote-preview')).toContainText(snippet);
    await expect(quoteInput).toHaveValue('');
    await expect(quoteInput).toBeFocused();
    expect(await page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false)).toBe(
      true,
    );

    await page.screenshot({ path: info.outputPath(`quote-popover-selected-${theme}.png`) });

    // Typing goes straight into the already-focused comment input.
    await page.keyboard.type('Can we tighten this check?');
    await expect(quoteInput).toHaveValue('Can we tighten this check?');
    await expect(quoteInput).toBeFocused();

    await page.screenshot({ path: info.outputPath(`quote-popover-${theme}.png`) });

    // First Enter places quote + comment into the composer and focuses it without sending.
    await page.keyboard.press('Enter');
    await expect(popover).toHaveCount(0);
    expect(await page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false)).toBe(
      false,
    );

    const editor = component.getByTestId('message-input').locator('.tiptap-editor');
    await expect(editor).toBeFocused();
    await expect(editor).toContainText(`> ${snippet}`);
    await expect(editor).toContainText('Can we tighten this check?');

    const sentRow = component
      .locator('[data-message-role="user"]')
      .filter({ hasText: 'Can we tighten this check?' });
    await expect(sentRow).toHaveCount(0);

    await page.screenshot({ path: info.outputPath(`quote-in-composer-${theme}.png`) });

    // Second Enter sends the quoted message immediately.
    await page.keyboard.press('Enter');
    await expect(sentRow).toBeVisible();
    await expect(sentRow.locator('blockquote')).toContainText(snippet);

    await page.screenshot({ path: info.outputPath(`quote-sent-${theme}.png`) });
  });
}

test('supports copy, search from selection, bare Enter/click submit, preview click, Escape, Tab, and stacking', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: baseProps,
  });
  await page.evaluate(() => document.fonts.ready);

  const assistantMessage = component.locator('[data-message-id="attention-assistant-11"]');
  await expect(assistantMessage).toBeVisible();
  const editor = component.getByTestId('message-input').locator('.tiptap-editor');
  const popover = page.getByTestId('chat-selection-quote-popover');
  const quoteInput = page.getByTestId('chat-selection-quote-input');
  const quoteSubmit = page.getByTestId('chat-selection-quote-submit');

  // Copy with no selection inside the focused comment input copies the highlighted chat snippet.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await editor.click();
  await page.keyboard.press('Control+v');
  await expect(editor).toContainText('preserves the current behavior');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Copy with text selected inside the comment input copies that comment text instead.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('comment copy check');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await editor.click();
  await page.keyboard.press('Control+v');
  await expect(editor).toContainText('comment copy check');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Pressing Find while the quote popover is focused closes it and opens search seeded with the snippet.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.press('Control+f');
  await expect(popover).toHaveCount(0);
  const searchInput = component.locator('[role="search"] input');
  await expect(searchInput).toBeFocused();
  await expect(searchInput).toHaveValue('preserves the current behavior');
  await page.keyboard.press('Escape');
  await assistantMessage.scrollIntoViewIfNeeded();

  // Pressing Enter immediately without typing inserts the bare quote into the composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(popover).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Clicking the submit button inserts the bare quote into the composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(popover).toBeVisible();
  await quoteSubmit.click();
  await expect(popover).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Clicking the quote preview keeps the textarea focused rather than focusing the dialog container.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.getByTestId('chat-selection-quote-preview').click();
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('Clicked preview');
  await expect(quoteInput).toHaveValue('Clicked preview');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(editor).toHaveText('');

  // Tabbing inside the popover moves to its submit button; tabbing out cancels cleanly.
  await selectSubstring(assistantMessage, 'verify the transcript layout');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('Tab test');
  await expect(quoteInput).toHaveValue('Tab test');
  await page.keyboard.press('Tab');
  await expect(quoteSubmit).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popover).toHaveCount(0);
  await expect(editor).toHaveText('');

  // Tabbing to the submit button and activating with Space inserts the quote into the composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('Submit via Space');
  await page.keyboard.press('Tab');
  await expect(quoteSubmit).toBeFocused();
  await page.keyboard.press('Space');
  await expect(popover).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await expect(editor).toContainText('Submit via Space');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Slash starts quoting when text is selected instead of merely focusing the empty composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('/explain this');
  await expect(quoteInput).toHaveValue('/explain this');
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();

  // Stacking a second highlighted quote appends below the first and preserves it.
  await editor.evaluate((el) => (el as HTMLElement).blur());
  const secondSnippet = 'verify the transcript layout';
  await selectSubstring(assistantMessage, secondSnippet);
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('Also check this');
  await page.keyboard.press('Enter');

  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await expect(editor).toContainText('/explain this');
  await expect(editor).toContainText(`> ${secondSnippet}`);
  await expect(editor).toContainText('Also check this');
});

async function selectAcrossLocators(
  startLocator: Locator,
  endLocator: Locator,
  endSnippet: string,
) {
  const startHandle = await startLocator.elementHandle();
  const endHandle = await endLocator.elementHandle();
  if (!startHandle || !endHandle) {
    throw new Error('Could not resolve locators for cross-element selection');
  }
  await startLocator.page().evaluate(
    ({ startEl, endEl, target }) => {
      const startWalker = document.createTreeWalker(startEl, NodeFilter.SHOW_TEXT);
      const startNode = startWalker.nextNode();
      if (!startNode) throw new Error('Start element has no text node');

      const endWalker = document.createTreeWalker(endEl, NodeFilter.SHOW_TEXT);
      let endNode: Node | null = null;
      let endOffset = 0;
      let node: Node | null;
      while ((node = endWalker.nextNode())) {
        const value = node.textContent ?? '';
        const index = value.indexOf(target);
        if (index !== -1) {
          endNode = node;
          endOffset = index + target.length;
          break;
        }
      }
      if (!endNode) throw new Error(`End substring not found: ${target}`);

      const range = document.createRange();
      range.setStart(startNode, 0);
      range.setEnd(endNode, endOffset);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    { startEl: startHandle, endEl: endHandle, target: endSnippet },
  );
  await startHandle.dispose();
  await endHandle.dispose();
}

test('ignores UI chrome selections ("Worked for", "2 updates", collapsed tool rows) while allowing user messages, agent outputs, and mixed selections', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const baseTime = Date.parse('2026-08-23T12:00:00.000Z');
  const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();
  const turn = { turnStartedAt: at(0), turnEndedAt: at(12_000) };

  const messages: AgentMessage[] = [
    {
      id: 'scope-user-1',
      role: 'user',
      timestamp: at(0),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: 'Check the build and watch the pull requests.' }],
    },
    {
      id: 'scope-assistant-1',
      role: 'assistant',
      timestamp: at(12_000),
      metadata: turn,
      contentBlocks: [
        {
          type: 'tool_use',
          id: 'scope-tool-1',
          name: 'bash',
          input: { command: 'pnpm test:unit' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'scope-tool-1',
          content: 'stdout: all 42 unit tests passed cleanly',
        },
        {
          type: 'tool_use',
          id: 'scope-tool-2',
          name: 'custom_probe',
          input: { target: 'selection-scope' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'scope-tool-2',
          content: { status: 'raw payload value' },
        },
        {
          type: 'text',
          text: 'All checks are green and ready for review.',
        },
      ],
    },
    {
      id: 'scope-wake-1',
      role: 'user',
      timestamp: at(20_000),
      metadata: {
        type: 'pr_monitor_wake',
        repo: 'intent-hq/cloudlands-fe',
        prNumber: 101,
        reason: 'changed',
        monitorId: 'monitor-101',
        url: 'https://github.com/intent-hq/cloudlands-fe/pull/101',
      },
      contentBlocks: [
        {
          type: 'text',
          text: '[PR monitor intent-hq/cloudlands-fe#101] Checks updated: 4 passed.',
        },
      ],
    },
    {
      id: 'scope-wake-1-reply',
      role: 'assistant',
      timestamp: at(25_000),
      contentBlocks: [{ type: 'text', text: 'PR #101 checks passed.' }],
    },
    {
      id: 'scope-wake-2',
      role: 'user',
      timestamp: at(30_000),
      metadata: {
        type: 'pr_monitor_wake',
        repo: 'intent-hq/cloudlands-fe',
        prNumber: 102,
        reason: 'changed',
        monitorId: 'monitor-102',
        url: 'https://github.com/intent-hq/cloudlands-fe/pull/102',
      },
      contentBlocks: [
        {
          type: 'text',
          text: '[PR monitor intent-hq/cloudlands-fe#102] Review approved.',
        },
      ],
    },
    {
      id: 'scope-wake-2-reply',
      role: 'assistant',
      timestamp: at(35_000),
      contentBlocks: [{ type: 'text', text: 'PR #102 was approved.' }],
    },
  ];

  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: {
      width: 660,
      height: 700,
      fullTranscript: false,
      submissionSupport: true,
      messages,
    },
  });
  await page.evaluate(() => document.fonts.ready);

  const popover = page.getByTestId('chat-selection-quote-popover');
  const quotePreview = page.getByTestId('chat-selection-quote-preview');

  const workedButton = component.getByTestId('response-group-disclosure').first();
  await expect(workedButton).toBeVisible();
  await expect(workedButton).toContainText('Worked for');

  const updatesButton = component.getByTestId('request-background-more-toggle');
  await expect(updatesButton).toBeVisible();
  await expect(updatesButton).toContainText('2 updates');

  // Selecting only "Worked for" UI chrome does NOT open the comment popover.
  await selectSubstring(workedButton, 'Worked for');
  await expect(popover).toHaveCount(0);
  expect(await page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false)).toBe(
    false,
  );

  // Selecting only "2 updates" UI chrome does NOT open the comment popover.
  await selectSubstring(updatesButton, '2 updates');
  await expect(popover).toHaveCount(0);
  expect(await page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false)).toBe(
    false,
  );

  // Selecting user message text DOES open the comment popover.
  const userMessage = component.locator('[data-message-id="scope-user-1"]');
  await selectSubstring(userMessage, 'watch the pull requests');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('watch the pull requests');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Selecting assistant output text DOES open the comment popover.
  const assistantMessage = component.locator('[data-message-id="scope-assistant-1"]');
  await selectSubstring(assistantMessage, 'ready for review');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('ready for review');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // A mixed selection starting on "Worked for" and ending inside assistant text IS allowed.
  await selectAcrossLocators(workedButton, assistantMessage, 'All checks are green');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('All checks are green');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Expanding "Worked for": collapsed tool summary row is NOT commentable, expanded tool output IS,
  // and generated ToolDetails headings (e.g. "Input" / "Result") are NOT commentable.
  await workedButton.click();
  const toolSummary = component.getByTestId('tool-call-summary').first();
  await expect(toolSummary).toBeVisible();
  await toolSummary.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(popover).toHaveCount(0);
  expect(await page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false)).toBe(
    false,
  );

  await component.getByTestId('tool-call-disclosure').first().click();
  await expect(assistantMessage.getByText('all 42 unit tests passed cleanly')).toBeVisible();
  await selectSubstring(assistantMessage, 'all 42 unit tests passed cleanly');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('all 42 unit tests passed cleanly');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Raw tool details (e.g. custom tool): generated "Input" / "Result" headings stay non-commentable
  // while the payload text inside <pre> is commentable.
  const rawToolDisclosure = component.getByTestId('tool-call-disclosure').nth(1);
  await expect(rawToolDisclosure).toBeVisible();
  await rawToolDisclosure.click();
  const inputHeading = assistantMessage.locator('[data-tool-detail-section="input"] > div').first();
  const outputHeading = assistantMessage
    .locator('[data-tool-detail-section="output"] > div')
    .first();
  await expect(inputHeading).toBeVisible();
  await expect(outputHeading).toBeVisible();
  for (const heading of [inputHeading, outputHeading]) {
    await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await expect(popover).toHaveCount(0);
  }

  const resultPayload = assistantMessage.locator('[data-tool-detail-section="output"] pre').first();
  await expect(resultPayload).toBeVisible();
  await selectSubstring(resultPayload, 'raw payload value');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('raw payload value');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
});

test('allows commenting on suggested prompts while rejecting shortcut hints', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: {
      width: 660,
      height: 700,
      suggestions: true,
      submissionSupport: true,
    },
  });
  await page.evaluate(() => document.fonts.ready);

  const popover = page.getByTestId('chat-selection-quote-popover');
  const quotePreview = page.getByTestId('chat-selection-quote-preview');
  const promptText = component.locator('[data-suggested-prompt-text]').first();
  await expect(promptText).toBeVisible();
  await expect(promptText).toContainText('Review the layout.');

  // Selecting suggested prompt text opens the comment popover without sending the prompt.
  await selectSubstring(promptText, 'Review the layout.');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('Review the layout.');
  await expect(component.locator('[data-message-role="user"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Selecting only a shortcut hint (<kbd>) does NOT open the comment popover.
  const hint = component.locator('[data-suggested-prompt-hint]').first();
  if ((await hint.count()) > 0) {
    await hint.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await expect(popover).toHaveCount(0);
  }
});

test('allows commenting on agent discussion-request reason text while ignoring its notice title', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: {
      width: 660,
      height: 700,
      historyNotice: 'discussion-request',
      submissionSupport: true,
    },
  });
  await page.evaluate(() => document.fonts.ready);

  const popover = page.getByTestId('chat-selection-quote-popover');
  const quotePreview = page.getByTestId('chat-selection-quote-preview');
  const noticeLabel = component.locator('[data-chat-notice-label]').first();
  const noticeReason = component.locator('[data-chat-notice-reason]').first();
  await expect(noticeReason).toBeVisible();

  await noticeLabel.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(popover).toHaveCount(0);

  await selectSubstring(noticeReason, 'Native accessibility checks');
  await expect(popover).toBeVisible();
  await expect(quotePreview).toContainText('Native accessibility checks');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
});

test('pauses auto-scroll and survives workspace updates, streaming tokens, and new messages while typing in the comment box', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const baseTime = Date.parse('2026-08-23T12:00:00.000Z');
  const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();
  const filler = (label: string) =>
    `${label}: ${Array.from({ length: 6 }, (_, i) => `Detail sentence ${i + 1} keeping the transcript tall enough to scroll cleanly.`).join(' ')}`;

  const initialMessages: AgentMessage[] = [
    {
      id: 'stream-user-1',
      role: 'user',
      timestamp: at(0),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: filler('Initial request') }],
    },
    {
      id: 'stream-assistant-1',
      role: 'assistant',
      timestamp: at(5_000),
      contentBlocks: [{ type: 'text', text: filler('Earlier response') }],
    },
    {
      id: 'stream-user-2',
      role: 'user',
      timestamp: at(10_000),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: filler('Follow-up request') }],
    },
    {
      id: 'stream-assistant-live',
      role: 'assistant',
      timestamp: at(15_000),
      isStreaming: true,
      contentBlocks: [
        {
          type: 'text',
          text: `${filler('Streaming intro')} We should verify the cache key before writing the entry.`,
        },
      ],
    },
  ];

  const hostProps = {
    width: 660,
    height: 460,
    fullTranscript: true,
    streaming: true,
    queueLifecycle: true,
    submissionSupport: true,
    messages: initialMessages,
  };

  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: hostProps,
  });
  await page.evaluate(() => document.fonts.ready);

  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const liveMessage = component.locator('[data-message-id="stream-assistant-live"]');
  await expect(liveMessage).toBeVisible();

  // Wait for initial follow-to-bottom to settle at the bottom of the transcript.
  await expect
    .poll(async () =>
      viewport.evaluate((el) => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)),
    )
    .toBeLessThanOrEqual(4);

  const snippet = 'verify the cache key';
  await selectSubstring(liveMessage, snippet);

  const popover = page.getByTestId('chat-selection-quote-popover');
  const quoteInput = page.getByTestId('chat-selection-quote-input');
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('First half');
  await expect(quoteInput).toHaveValue('First half');

  const scrollTopBeforeStream = await viewport.evaluate((el) => el.scrollTop);
  const popoverBoxBefore = await popover.boundingBox();
  expect(popoverBoxBefore).not.toBeNull();

  // 1. Workspace metadata updates (activity / displayStatus) must NOT dismiss the popover.
  // 2. Streaming additional tokens into the quoted message and appending tall new messages
  //    below must NOT scroll the viewport away, blur the input, or drop the highlight.
  const streamedMessages: AgentMessage[] = [
    ...initialMessages.slice(0, 3),
    {
      id: 'stream-assistant-live',
      role: 'assistant',
      timestamp: at(15_000),
      isStreaming: false,
      contentBlocks: [
        {
          type: 'text',
          text: `${filler('Streaming intro')} We should **verify the cache key** before writing the entry. Additional streamed conclusion text.`,
        },
      ],
    },
    {
      id: 'stream-assistant-next-1',
      role: 'assistant',
      timestamp: at(20_000),
      contentBlocks: [{ type: 'text', text: filler('New message one while typing') }],
    },
    {
      id: 'stream-assistant-next-2',
      role: 'assistant',
      timestamp: at(25_000),
      contentBlocks: [{ type: 'text', text: filler('New message two while typing') }],
    },
  ];

  await page.evaluate((nextMessages) => {
    window.__queueLifecycle?.emit('workspace:activity-changed', { activity: 'agent_running' });
    window.__queueLifecycle?.emit('workspace:displayStatus-changed', { displayStatus: 'working' });
    window.__queueLifecycle?.replaceTranscript(nextMessages);
  }, streamedMessages);

  await component.update({
    props: {
      ...hostProps,
      streaming: false,
    },
  });

  await expect(component.locator('[data-message-id="stream-assistant-next-2"]')).toBeAttached();
  // Popover survived workspace updates, markdown DOM replacement, and new messages.
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();
  await expect(quoteInput).toHaveValue('First half');

  // Auto-scroll stayed paused while the comment box is open (viewport did not jump to the new bottom).
  const scrollMetricsDuringComment = await viewport.evaluate((el) => ({
    scrollTop: el.scrollTop,
    distanceFromBottom: Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop),
  }));
  expect(
    Math.abs(scrollMetricsDuringComment.scrollTop - scrollTopBeforeStream),
  ).toBeLessThanOrEqual(24);
  expect(scrollMetricsDuringComment.distanceFromBottom).toBeGreaterThan(80);

  // Highlight survived the streaming-to-markdown DOM replacement via re-anchoring.
  await expect
    .poll(() => page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false))
    .toBe(true);

  // Continue typing and commit the quote into the composer.
  await page.keyboard.type(' and second half');
  await expect(quoteInput).toHaveValue('First half and second half');
  await page.keyboard.press('Enter');

  await expect(popover).toHaveCount(0);
  const editor = component.getByTestId('message-input').locator('.tiptap-editor');
  await expect(editor).toBeFocused();
  await expect(editor).toContainText(`> ${snippet}`);
  await expect(editor).toContainText('First half and second half');

  // Closing the comment box after new messages arrived below keeps the reader at their paused
  // scroll position instead of yanking them to the bottom.
  const metricsAfterCommit = await viewport.evaluate((el) => ({
    scrollTop: el.scrollTop,
    distanceFromBottom: Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop),
  }));
  expect(Math.abs(metricsAfterCommit.scrollTop - scrollTopBeforeStream)).toBeLessThanOrEqual(24);
  expect(metricsAfterCommit.distanceFromBottom).toBeGreaterThan(80);

  // Scrolling back to the bottom and selecting text when nothing new arrives keeps bottom position
  // intact, and manually wheeling UP while the comment box is open still stays scrolled up on Escape.
  await viewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const latestMessage = component.locator('[data-message-id="stream-assistant-next-2"]');
  await selectSubstring(latestMessage, 'New message two while typing');
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();

  const viewportBox = await viewport.boundingBox();
  const secondPopoverBox = await popover.boundingBox();
  expect(viewportBox).not.toBeNull();
  expect(secondPopoverBox).not.toBeNull();
  const wheelX =
    secondPopoverBox!.x - viewportBox!.x > 24
      ? viewportBox!.x + 12
      : viewportBox!.x + viewportBox!.width - 12;
  const wheelY =
    secondPopoverBox!.y - viewportBox!.y > 24
      ? viewportBox!.y + 12
      : viewportBox!.y + viewportBox!.height - 12;
  await wheelUntilScrolled(viewport, { deltaY: -180, pointer: { x: wheelX, y: wheelY } });
  await expect
    .poll(async () =>
      viewport.evaluate((el) => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)),
    )
    .toBeGreaterThan(40);

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  const distanceAfterManualScrollUp = await viewport.evaluate((el) =>
    Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop),
  );
  expect(distanceAfterManualScrollUp).toBeGreaterThan(40);
});

test('keeps the quoted progress message visible in condensed mode when newer tool calls and messages arrive', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const baseTime = Date.parse('2026-08-23T12:00:00.000Z');
  const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();

  const initialMessages: AgentMessage[] = [
    {
      id: 'cond-user-1',
      role: 'user',
      timestamp: at(0),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: 'Investigate the slow query.' }],
    },
    {
      id: 'cond-assistant-progress',
      role: 'assistant',
      timestamp: at(4_000),
      isStreaming: true,
      contentBlocks: [
        {
          type: 'text',
          text: 'Inspecting the index definitions before changing the query planner.',
        },
      ],
    },
  ];

  const condensedHostProps = {
    width: 660,
    height: 520,
    fullTranscript: false,
    streaming: true,
    queueLifecycle: true,
    submissionSupport: true,
    messages: initialMessages,
  };

  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: condensedHostProps,
  });
  await page.evaluate(() => document.fonts.ready);

  const progressMessage = component.locator('[data-message-id="cond-assistant-progress"]');
  await expect(progressMessage).toBeVisible();
  const snippet = 'index definitions';
  await selectSubstring(progressMessage, snippet);

  const popover = page.getByTestId('chat-selection-quote-popover');
  const quoteInput = page.getByTestId('chat-selection-quote-input');
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();
  await page.keyboard.type('Check composite index too');

  // A newer tool turn and assistant message arrive and streaming finishes — condensed mode
  // collapses `ConversationResponseSegment` and would normally hide and empty
  // `cond-assistant-progress`, which must wait until the comment box closes.
  const updatedMessages: AgentMessage[] = [
    initialMessages[0],
    {
      ...initialMessages[1],
      isStreaming: false,
    },
    {
      id: 'cond-assistant-tools',
      role: 'assistant',
      timestamp: at(8_000),
      contentBlocks: [
        {
          type: 'tool_use',
          id: 'cond-tool-1',
          name: 'bash',
          input: { command: 'explain query' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'cond-tool-1',
          content: 'Index scan confirmed',
        },
        {
          type: 'text',
          text: 'The composite index is ready and cuts latency in half.',
        },
      ],
    },
  ];

  await page.evaluate((nextMessages) => {
    window.__queueLifecycle?.emit('workspace:activity-changed', { activity: 'idle' });
    window.__queueLifecycle?.replaceTranscript(nextMessages);
  }, updatedMessages);

  await component.update({
    props: {
      ...condensedHostProps,
      streaming: false,
    },
  });

  await expect(component.locator('[data-message-id="cond-assistant-tools"]')).toBeVisible();
  await expect(progressMessage).toBeVisible();
  await expect(progressMessage).toContainText(snippet);
  await expect(popover).toBeVisible();
  await expect(quoteInput).toBeFocused();
  await expect(quoteInput).toHaveValue('Check composite index too');
  await expect
    .poll(() => page.evaluate(() => CSS.highlights?.has('chat-quote-selection') ?? false))
    .toBe(true);

  await page.keyboard.press('Enter');
  await expect(popover).toHaveCount(0);
  const editor = component.getByTestId('message-input').locator('.tiptap-editor');
  await expect(editor).toBeFocused();
  await expect(editor).toContainText(`> ${snippet}`);
  await expect(editor).toContainText('Check composite index too');
});

test('does not expand hidden work blocks or jump scroll when selecting text in a collapsed condensed message', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const baseTime = Date.parse('2026-08-23T13:00:00.000Z');
  const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();

  const fillerMessages: AgentMessage[] = Array.from({ length: 6 }, (_, index) => [
    {
      id: `collapsed-filler-user-${index}`,
      role: 'user' as const,
      timestamp: at(index * 10_000),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text' as const, text: `Earlier prompt ${index + 1}` }],
    },
    {
      id: `collapsed-filler-assistant-${index}`,
      role: 'assistant' as const,
      timestamp: at(index * 10_000 + 2_000),
      contentBlocks: [
        {
          type: 'text' as const,
          text: `Earlier completed response ${index + 1} with enough content to ensure the transcript viewport scrolls cleanly before the final condensed turn.`,
        },
      ],
    },
  ]).flat();

  const messages: AgentMessage[] = [
    ...fillerMessages,
    {
      id: 'collapsed-target-user',
      role: 'user',
      timestamp: at(80_000),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: 'Summarize the migration plan.' }],
    },
    {
      id: 'collapsed-target-assistant',
      role: 'assistant',
      timestamp: at(90_000),
      contentBlocks: [
        {
          type: 'thinking',
          thinking:
            'HIDDEN_THINKING_MARKER: Inspecting every migration step and verifying rollback safety across tables.\n'.repeat(
              8,
            ),
        },
        {
          type: 'text',
          text: 'HIDDEN_PROGRESS_MARKER: Checking schema constraints before drafting the answer.',
        },
        {
          type: 'tool_use',
          id: 'collapsed-tool-1',
          name: 'bash',
          input: { command: 'pnpm test:migrations --dry-run' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'collapsed-tool-1',
          content: 'HIDDEN_TOOL_RESULT_MARKER: All 14 dry-run checks succeeded.',
        },
        {
          type: 'text',
          text: 'The migration plan is ready and keeps zero-downtime compatibility across nodes.',
        },
      ],
    },
  ];

  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: {
      width: 660,
      height: 460,
      fullTranscript: false,
      streaming: false,
      submissionSupport: true,
      messages,
    },
  });
  await page.evaluate(() => document.fonts.ready);

  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const targetMessage = component.locator('[data-message-id="collapsed-target-assistant"]');
  await expect(targetMessage).toBeVisible();
  await expect(targetMessage).toContainText('zero-downtime compatibility');
  await expect(targetMessage).not.toContainText('HIDDEN_PROGRESS_MARKER');
  await expect(targetMessage).not.toContainText('HIDDEN_THINKING_MARKER');

  const before = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-transcript-scroll-viewport"]',
    )!;
    const msg = document.querySelector<HTMLElement>(
      '[data-message-id="collapsed-target-assistant"]',
    )!;
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      messageTop: msg.getBoundingClientRect().top,
    };
  });
  expect(before.scrollTop).toBeGreaterThan(0);

  await selectSubstring(targetMessage, 'zero-downtime compatibility');

  const popover = page.getByTestId('chat-selection-quote-popover');
  await expect(popover).toBeVisible();
  await expect(page.getByTestId('chat-selection-quote-input')).toBeFocused();
  await expect(targetMessage).not.toContainText('HIDDEN_PROGRESS_MARKER');
  await expect(targetMessage).not.toContainText('HIDDEN_THINKING_MARKER');

  const afterSelect = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-transcript-scroll-viewport"]',
    )!;
    const msg = document.querySelector<HTMLElement>(
      '[data-message-id="collapsed-target-assistant"]',
    )!;
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      messageTop: msg.getBoundingClientRect().top,
    };
  });

  expect(Math.abs(afterSelect.scrollHeight - before.scrollHeight)).toBeLessThanOrEqual(2);
  expect(Math.abs(afterSelect.scrollTop - before.scrollTop)).toBeLessThanOrEqual(2);
  expect(Math.abs(afterSelect.messageTop - before.messageTop)).toBeLessThanOrEqual(2);

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  const afterDismiss = await viewport.evaluate((scroller) => ({
    scrollTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
  }));
  expect(Math.abs(afterDismiss.scrollHeight - before.scrollHeight)).toBeLessThanOrEqual(2);
  expect(Math.abs(afterDismiss.scrollTop - before.scrollTop)).toBeLessThanOrEqual(2);
});

test('does not jump to bottom when dismissing a quote after streaming grew content below', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const baseTime = Date.parse('2026-08-23T14:00:00.000Z');
  const at = (offsetMs: number) => new Date(baseTime + offsetMs).toISOString();

  const initialMessages: AgentMessage[] = [
    ...Array.from({ length: 5 }, (_, index) => [
      {
        id: `dismiss-filler-user-${index}`,
        role: 'user' as const,
        timestamp: at(index * 10_000),
        metadata: { fromPrincipalId: 'local-user' },
        contentBlocks: [{ type: 'text' as const, text: `Turn ${index + 1}` }],
      },
      {
        id: `dismiss-filler-assistant-${index}`,
        role: 'assistant' as const,
        timestamp: at(index * 10_000 + 2_000),
        contentBlocks: [
          {
            type: 'text' as const,
            text: `Completed answer ${index + 1} with enough lines to make the chat viewport scroll.`,
          },
        ],
      },
    ]).flat(),
    {
      id: 'dismiss-stream-user',
      role: 'user',
      timestamp: at(60_000),
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: 'Stream a long checklist.' }],
    },
    {
      id: 'dismiss-stream-assistant-1',
      role: 'assistant',
      timestamp: at(62_000),
      isStreaming: true,
      contentBlocks: [
        {
          type: 'text',
          text: 'Step one verifies the stable anchor while more output arrives below.',
        },
      ],
    },
  ];

  const component = await mount(ChatPanelComposerGeometryHost, {
    hooksConfig,
    props: {
      width: 660,
      height: 440,
      fullTranscript: true,
      streaming: true,
      queueLifecycle: true,
      submissionSupport: true,
      messages: initialMessages,
    },
  });
  await page.evaluate(() => document.fonts.ready);

  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const targetMessage = component.locator('[data-message-id="dismiss-stream-assistant-1"]');
  await expect(targetMessage).toBeVisible();

  await selectSubstring(targetMessage, 'stable anchor');
  const popover = page.getByTestId('chat-selection-quote-popover');
  await expect(popover).toBeVisible();

  const pausedScrollTop = await viewport.evaluate((el) => el.scrollTop);

  // Append several tall messages while the quote popover is open so the bottom grows far below.
  const streamedMessages: AgentMessage[] = [
    ...initialMessages.slice(0, -1),
    { ...initialMessages[initialMessages.length - 1], isStreaming: false },
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `dismiss-stream-tail-${index}`,
      role: 'assistant' as const,
      timestamp: at(65_000 + index * 2_000),
      isStreaming: index === 5,
      contentBlocks: [
        {
          type: 'text' as const,
          text: `Streamed follow-up paragraph ${index + 1}.\n\n`.repeat(3),
        },
      ],
    })),
  ];

  await page.evaluate((nextMessages) => {
    window.__queueLifecycle?.replaceTranscript(nextMessages);
  }, streamedMessages);

  await expect
    .poll(() =>
      viewport.evaluate((el) => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)),
    )
    .toBeGreaterThan(200);

  // Dismissing the popover must keep the user at their paused reading spot instead of snapping down.
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  const afterDismiss = await viewport.evaluate((el) => ({
    scrollTop: el.scrollTop,
    distanceFromBottom: Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop),
  }));
  expect(Math.abs(afterDismiss.scrollTop - pausedScrollTop)).toBeLessThanOrEqual(2);
  expect(afterDismiss.distanceFromBottom).toBeGreaterThan(200);
});
