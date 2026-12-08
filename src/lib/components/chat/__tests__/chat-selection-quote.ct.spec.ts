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
  test(`highlights a chat snippet, types a comment, inserts quote on Enter, and sends on second Enter (${theme})`, async ({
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

    await page.keyboard.type('Can we tighten this check?');

    const popover = page.getByTestId('chat-selection-quote-popover');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('chat-selection-quote-preview')).toContainText(snippet);
    await expect(page.getByTestId('chat-selection-quote-input')).toHaveValue(
      'Can we tighten this check?',
    );
    await expect(page.getByTestId('chat-selection-quote-input')).toBeFocused();

    await page.screenshot({ path: info.outputPath(`quote-popover-${theme}.png`) });

    // First Enter places quote + comment into the composer and focuses it without sending.
    await page.keyboard.press('Enter');
    await expect(popover).toHaveCount(0);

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

test('cancels on Escape, ignores modifier shortcuts, and stacks multiple quoted comments', async ({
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

  // Modifier chords and bare Space do not open the quote popover.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('chat-selection-quote-popover')).toHaveCount(0);

  // Escape cancels without modifying the composer.
  await page.keyboard.type('Discard me');
  await expect(page.getByTestId('chat-selection-quote-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('chat-selection-quote-popover')).toHaveCount(0);
  await expect(editor).toHaveText('');

  // Tabbing inside the popover moves to its submit button; tabbing out cancels cleanly and yields keys.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await page.keyboard.type('Tab test');
  await expect(page.getByTestId('chat-selection-quote-popover')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('chat-selection-quote-submit')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('chat-selection-quote-popover')).toHaveCount(0);
  await expect(editor).toHaveText('');

  // Tabbing to the submit button and activating with Space inserts the quote into the composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await page.keyboard.type('Submit via Space');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('chat-selection-quote-submit')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('chat-selection-quote-popover')).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await expect(editor).toContainText('Submit via Space');
  await editor.fill('');
  await editor.evaluate((el) => (el as HTMLElement).blur());

  // Slash starts quoting when text is selected instead of merely focusing the empty composer.
  await selectSubstring(assistantMessage, 'preserves the current behavior');
  await page.keyboard.type('/explain this');
  await expect(page.getByTestId('chat-selection-quote-input')).toHaveValue('/explain this');
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();

  // Stacking a second highlighted quote appends below the first and preserves it.
  await editor.evaluate((el) => (el as HTMLElement).blur());
  const secondSnippet = 'verify the transcript layout';
  await selectSubstring(assistantMessage, secondSnippet);
  await page.keyboard.type('Also check this');
  await page.keyboard.press('Enter');

  await expect(editor).toBeFocused();
  await expect(editor).toContainText('> preserves the current behavior');
  await expect(editor).toContainText('/explain this');
  await expect(editor).toContainText(`> ${secondSnippet}`);
  await expect(editor).toContainText('Also check this');
});
