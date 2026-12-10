import { expect, test } from '../../../../test/ct-test';
import MarkdownViewer from '../MarkdownViewer.svelte';
import CodeBlock from '../../editor/CodeBlock.svelte';

test('preserves pointer text selection in MarkdownViewer across streaming updates and turn end', async ({
  mount,
  page,
}) => {
  const paragraphOne = 'The first paragraph stays completely readable while tokens stream below.';
  const paragraphTwoStart = 'The active paragraph keeps accumulating';
  const component = await mount(MarkdownViewer, {
    props: {
      content: `${paragraphOne}\n\n${paragraphTwoStart}`,
      isStreaming: true,
    },
  });

  await expect(component.locator('p')).toHaveCount(2);

  // Drag-select words inside the currently streaming paragraph.
  const activeBounds = await component
    .locator('p')
    .nth(1)
    .evaluate((element) => {
      const text = element.firstChild as Text;
      const start = text.data.indexOf('active paragraph');
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 'active paragraph'.length);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    });

  await page.mouse.move(activeBounds.left + 1, activeBounds.y);
  await page.mouse.down();
  await page.mouse.move(activeBounds.right - 1, activeBounds.y, { steps: 6 });

  // Stream another chunk while the user is still dragging.
  await component.update({
    props: {
      content: `${paragraphOne}\n\n${paragraphTwoStart} more words during drag`,
      isStreaming: true,
    },
  });
  await expect(component.locator('p').nth(1)).toContainText('more words during drag');
  await page.mouse.up();

  const selectedDuringStream = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selectedDuringStream).toContain('active paragraph');

  // Stream several additional chunks and a new paragraph after release.
  await component.update({
    props: {
      content: `${paragraphOne}\n\n${paragraphTwoStart} more words during drag and after release.\n\nA third paragraph joins at the end.`,
      isStreaming: true,
    },
  });
  await expect(component.locator('p')).toHaveCount(3);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe(
    selectedDuringStream,
  );

  // Finish the turn: selection must survive isStreaming true -> false.
  await component.update({
    props: {
      content: `${paragraphOne}\n\n${paragraphTwoStart} more words during drag and after release.\n\nA third paragraph joins at the end.`,
      isStreaming: false,
    },
  });
  await expect(component).toHaveClass(/static-content/);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe(
    selectedDuringStream,
  );
});

test('keeps cross-paragraph selection intact when inline markdown closes during streaming', async ({
  mount,
  page,
}) => {
  const component = await mount(MarkdownViewer, {
    props: {
      content: 'First paragraph here.\n\nRead **important det',
      isStreaming: true,
    },
  });

  await expect(component.locator('p')).toHaveCount(2);

  await component.evaluate((root) => {
    const paragraphs = root.querySelectorAll('p');
    const firstText = paragraphs[0]!.firstChild as Text;
    const secondText = paragraphs[1]!.firstChild as Text;
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(firstText, 3);
    range.setEnd(secondText, secondText.data.indexOf('important d') + 'important d'.length);
    selection.removeAllRanges();
    selection.addRange(range);
  });

  await component.update({
    props: {
      content: 'First paragraph here.\n\nRead **important detail** now.',
      isStreaming: true,
    },
  });
  await expect(component.locator('strong')).toHaveText('important detail');

  const afterClose = await page.evaluate(() => {
    const sel = window.getSelection();
    return {
      isCollapsed: sel?.isCollapsed ?? true,
      text: sel?.toString() ?? '',
    };
  });
  expect(afterClose.isCollapsed).toBe(false);
  expect(afterClose.text).toContain('st paragraph here.');
  expect(afterClose.text).toContain('Read important');
});

test('preserves text selection in CodeBlock while new lines stream and highlight', async ({
  mount,
  page,
}) => {
  const firstLine = 'const answer = 42;';
  const component = await mount(CodeBlock, {
    props: { code: firstLine, language: 'javascript' },
  });
  await expect(component.locator('.code-line').first().locator('[class*="hljs-"]')).not.toHaveCount(
    0,
  );

  const textBounds = await component
    .locator('.code-line')
    .first()
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    });

  await page.mouse.move(textBounds.left + 1, textBounds.y);
  await page.mouse.down();
  await page.mouse.move(textBounds.right - 1, textBounds.y, { steps: 6 });
  await page.mouse.up();

  const initialSelection = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(initialSelection).toContain('answer');

  await component.update({
    props: {
      code: `${firstLine}\nconst streamed = true;\nconsole.log(streamed);`,
      language: 'javascript',
    },
  });
  await expect(component.locator('.code-line')).toHaveCount(3);
  await expect(component.locator('.code-line').nth(2).locator('[class*="hljs-"]')).not.toHaveCount(
    0,
  );
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe(initialSelection);
});
