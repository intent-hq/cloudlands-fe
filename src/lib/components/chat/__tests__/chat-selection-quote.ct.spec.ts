import type { Locator } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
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
