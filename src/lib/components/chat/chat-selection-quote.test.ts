import { describe, expect, it } from 'vitest';
import {
  CHAT_COMMENTABLE_ATTR,
  captureTranscriptSelection,
  computeQuotePopoverPosition,
  formatQuotedChatComment,
  isIndependentTextControl,
  isSelectionQuoteTriggerKey,
  normalizeQuotedSnippet,
} from './chat-selection-quote';

describe('normalizeQuotedSnippet', () => {
  it('trims outer whitespace on a single-line snippet', () => {
    expect(normalizeQuotedSnippet('  Use a shared helper.\u00a0 ')).toBe('Use a shared helper.');
  });

  it('returns null for empty or whitespace-only text', () => {
    expect(normalizeQuotedSnippet('')).toBeNull();
    expect(normalizeQuotedSnippet('   \n\t\u00a0\r\n  ')).toBeNull();
  });

  it('preserves meaningful line breaks, normalizes CRLF, strips outer blank lines, and collapses repeated blank lines', () => {
    expect(normalizeQuotedSnippet('\r\n\n  first line  \r\n\r\n\r\n  second line\t\n\n')).toBe(
      'first line\n\nsecond line',
    );
  });

  it('dedents uniform leading indentation while preserving relative code indentation', () => {
    const raw = '    if (ready) {\n      run();\n    }';
    expect(normalizeQuotedSnippet(raw)).toBe('if (ready) {\n  run();\n}');
  });
});

describe('formatQuotedChatComment', () => {
  it('formats a single-line snippet and comment with a blank line separator', () => {
    expect(formatQuotedChatComment('Keep the layout stable.', 'Can we add a test for this?')).toBe(
      '> Keep the layout stable.\n\nCan we add a test for this?',
    );
  });

  it('prefixes every line of a multi-line snippet and keeps internal blank lines inside one blockquote', () => {
    expect(formatQuotedChatComment('Line one\n\nLine two', 'First note\nSecond note')).toBe(
      '> Line one\n>\n> Line two\n\nFirst note\nSecond note',
    );
  });

  it('produces a trailing blank line when the user comment is empty', () => {
    expect(formatQuotedChatComment('Important detail', '   ')).toBe('> Important detail\n\n');
  });

  it('falls back to the trimmed comment when the snippet normalizes to empty', () => {
    expect(formatQuotedChatComment('   ', '  Just the comment  ')).toBe('Just the comment');
  });
});

describe('isSelectionQuoteTriggerKey', () => {
  const key = (overrides: Partial<KeyboardEvent> & { key: string }) => ({
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    ...overrides,
  });

  it('accepts printable characters including shifted symbols, digits, and non-ASCII text', () => {
    expect(isSelectionQuoteTriggerKey(key({ key: 'a' }))).toBe(true);
    expect(isSelectionQuoteTriggerKey(key({ key: 'W' }))).toBe(true);
    expect(isSelectionQuoteTriggerKey(key({ key: '?' }))).toBe(true);
    expect(isSelectionQuoteTriggerKey(key({ key: '/' }))).toBe(true);
    expect(isSelectionQuoteTriggerKey(key({ key: 'é' }))).toBe(true);
    expect(isSelectionQuoteTriggerKey(key({ key: '👍' }))).toBe(true);
  });

  it('rejects modifier chords, non-printable keys, bare space, composing events, and handled events', () => {
    expect(isSelectionQuoteTriggerKey(key({ key: ' ' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'Enter' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'Escape' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'Backspace' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'ArrowDown' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'Dead' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'Process' }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'c', ctrlKey: true }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'c', metaKey: true }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'a', altKey: true }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'a', defaultPrevented: true }))).toBe(false);
    expect(isSelectionQuoteTriggerKey(key({ key: 'a', isComposing: true }))).toBe(false);
  });
});

describe('isIndependentTextControl', () => {
  it('returns true for native form controls, EditContext hosts, and non-contenteditable ARIA textboxes', () => {
    expect(isIndependentTextControl(document.createElement('input'))).toBe(true);
    expect(isIndependentTextControl(document.createElement('textarea'))).toBe(true);
    expect(isIndependentTextControl(document.createElement('select'))).toBe(true);

    const editContextHost = document.createElement('div');
    Object.defineProperty(editContextHost, 'editContext', { value: {}, configurable: true });
    const editContextChild = document.createElement('span');
    editContextHost.append(editContextChild);
    expect(isIndependentTextControl(editContextHost)).toBe(true);
    expect(isIndependentTextControl(editContextChild)).toBe(true);

    const monacoTextbox = document.createElement('div');
    monacoTextbox.setAttribute('role', 'textbox');
    monacoTextbox.setAttribute('aria-multiline', 'true');
    expect(isIndependentTextControl(monacoTextbox)).toBe(true);
  });

  it('returns false for contenteditable elements (including role=textbox editors) and plain elements', () => {
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.setAttribute('role', 'textbox');
    expect(isIndependentTextControl(editable)).toBe(false);
    expect(isIndependentTextControl(document.body)).toBe(false);
    expect(isIndependentTextControl(null)).toBe(false);
  });
});

describe('captureTranscriptSelection', () => {
  function withRects(range: Range, rect: DOMRect): Range {
    range.getClientRects = () => [rect] as unknown as DOMRectList;
    range.getBoundingClientRect = () => rect;
    return range;
  }

  it('captures a non-empty selection inside a commentable region of the transcript root', () => {
    const transcript = document.createElement('div');
    const message = document.createElement('div');
    message.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    const paragraph = document.createElement('p');
    paragraph.textContent = 'Highlight this exact snippet.';
    message.append(paragraph);
    transcript.append(message);
    document.body.append(transcript);

    const range = withRects(document.createRange(), new DOMRect(40, 120, 180, 20));
    range.setStart(paragraph.firstChild!, 10);
    range.setEnd(paragraph.firstChild!, 28);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const captured = captureTranscriptSelection(transcript, document);
    expect(captured?.text).toBe('this exact snippet');
    expect(captured?.rawText).toBe('this exact snippet');
    expect(captured?.ranges).toHaveLength(1);
    expect(captured?.anchorRect).toEqual({
      left: 40,
      top: 120,
      right: 220,
      bottom: 140,
      width: 180,
      height: 20,
    });

    selection.removeAllRanges();
    transcript.remove();
  });

  it('ignores selections outside the transcript root', () => {
    const transcript = document.createElement('div');
    const outside = document.createElement('p');
    outside.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    outside.textContent = 'Outside chat';
    document.body.append(transcript, outside);

    const range = withRects(document.createRange(), new DOMRect(10, 10, 80, 18));
    range.selectNodeContents(outside);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    selection.removeAllRanges();
    transcript.remove();
    outside.remove();
  });

  it('ignores selections inside an editable descendant of the transcript (inline message edit)', () => {
    const transcript = document.createElement('div');
    const wrapper = document.createElement('div');
    wrapper.setAttribute(CHAT_COMMENTABLE_ATTR, 'user');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.textContent = 'Editing a previous message';
    wrapper.append(editable);
    transcript.append(wrapper);
    document.body.append(transcript);

    const range = withRects(document.createRange(), new DOMRect(20, 40, 140, 20));
    range.selectNodeContents(editable);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    selection.removeAllRanges();
    transcript.remove();
  });

  it('ignores selections that only cover non-commentable UI chrome in the transcript', () => {
    const transcript = document.createElement('div');
    const worked = document.createElement('button');
    worked.textContent = 'Worked for 12s';
    const updates = document.createElement('button');
    updates.textContent = '9 updates';
    transcript.append(worked, updates);
    document.body.append(transcript);

    const selection = document.getSelection()!;

    const workedRange = withRects(document.createRange(), new DOMRect(20, 40, 120, 20));
    workedRange.selectNodeContents(worked);
    selection.removeAllRanges();
    selection.addRange(workedRange);
    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    const bothRange = withRects(document.createRange(), new DOMRect(20, 40, 200, 40));
    bothRange.setStart(worked.firstChild!, 0);
    bothRange.setEnd(updates.firstChild!, updates.textContent.length);
    selection.removeAllRanges();
    selection.addRange(bothRange);
    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    selection.removeAllRanges();
    transcript.remove();
  });

  it('ignores selections inside a nested data-chat-commentable="false" opt-out', () => {
    const transcript = document.createElement('div');
    const container = document.createElement('div');
    container.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    const label = document.createElement('div');
    label.setAttribute(CHAT_COMMENTABLE_ATTR, 'false');
    label.textContent = 'Generated commit message';
    const body = document.createElement('div');
    body.textContent = 'fix: restrict selection quoting';
    container.append(label, body);
    transcript.append(container);
    document.body.append(transcript);

    const selection = document.getSelection()!;
    const labelRange = withRects(document.createRange(), new DOMRect(20, 40, 160, 18));
    labelRange.selectNodeContents(label);
    selection.removeAllRanges();
    selection.addRange(labelRange);
    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    const bodyRange = withRects(document.createRange(), new DOMRect(20, 60, 180, 18));
    bodyRange.selectNodeContents(body);
    selection.removeAllRanges();
    selection.addRange(bodyRange);
    expect(captureTranscriptSelection(transcript, document)?.text).toBe(
      'fix: restrict selection quoting',
    );

    selection.removeAllRanges();
    transcript.remove();
  });

  it('allows mixed selections that span UI chrome and commentable agent or user text', () => {
    const transcript = document.createElement('div');
    const chromeBefore = document.createElement('div');
    chromeBefore.textContent = 'Worked for 5s';
    const reply = document.createElement('div');
    reply.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    reply.textContent = 'The test suite passes.';
    const chromeAfter = document.createElement('div');
    chromeAfter.textContent = '2 files changed';
    transcript.append(chromeBefore, reply, chromeAfter);
    document.body.append(transcript);

    const selection = document.getSelection()!;

    // Chrome -> commentable text
    const partialRange = withRects(document.createRange(), new DOMRect(20, 40, 200, 40));
    partialRange.setStart(chromeBefore.firstChild!, 0);
    partialRange.setEnd(reply.firstChild!, 8);
    selection.removeAllRanges();
    selection.addRange(partialRange);
    expect(captureTranscriptSelection(transcript, document)).not.toBeNull();

    // Chrome -> across entire commentable message -> chrome
    const spanningRange = withRects(document.createRange(), new DOMRect(20, 40, 200, 60));
    spanningRange.setStart(chromeBefore.firstChild!, 0);
    spanningRange.setEnd(chromeAfter.firstChild!, chromeAfter.textContent.length);
    selection.removeAllRanges();
    selection.addRange(spanningRange);
    expect(captureTranscriptSelection(transcript, document)).not.toBeNull();

    selection.removeAllRanges();
    transcript.remove();
  });

  it('ignores selections that only touch offset 0 or whitespace of a commentable node', () => {
    const transcript = document.createElement('div');
    const chrome = document.createElement('div');
    chrome.textContent = 'Worked for 5s';
    const reply = document.createElement('div');
    reply.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    reply.textContent = '   Actual reply text.';
    transcript.append(chrome, reply);
    document.body.append(transcript);

    const selection = document.getSelection()!;

    // Ends at offset 0 of the commentable text node (zero characters selected from reply)
    const zeroOffsetRange = withRects(document.createRange(), new DOMRect(20, 40, 120, 20));
    zeroOffsetRange.setStart(chrome.firstChild!, 0);
    zeroOffsetRange.setEnd(reply.firstChild!, 0);
    selection.removeAllRanges();
    selection.addRange(zeroOffsetRange);
    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    // Ends after only leading whitespace of the commentable text node
    const whitespaceOnlyRange = withRects(document.createRange(), new DOMRect(20, 40, 120, 20));
    whitespaceOnlyRange.setStart(chrome.firstChild!, 0);
    whitespaceOnlyRange.setEnd(reply.firstChild!, 3);
    selection.removeAllRanges();
    selection.addRange(whitespaceOnlyRange);
    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    selection.removeAllRanges();
    transcript.remove();
  });

  it('ignores selections whose only enclosed commentable content is inside a hidden subtree', () => {
    const transcript = document.createElement('div');
    const chromeBefore = document.createElement('div');
    chromeBefore.textContent = 'Worked for 5s';
    const hiddenMessage = document.createElement('div');
    hiddenMessage.hidden = true;
    const hiddenReply = document.createElement('div');
    hiddenReply.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    hiddenReply.textContent = 'Collapsed intermediate step.';
    hiddenMessage.append(hiddenReply);
    const chromeAfter = document.createElement('div');
    chromeAfter.textContent = '9 updates';
    transcript.append(chromeBefore, hiddenMessage, chromeAfter);
    document.body.append(transcript);

    const selection = document.getSelection()!;
    const range = withRects(document.createRange(), new DOMRect(20, 40, 200, 40));
    range.setStart(chromeBefore.firstChild!, 0);
    range.setEnd(chromeAfter.firstChild!, chromeAfter.textContent.length);
    selection.removeAllRanges();
    selection.addRange(range);

    expect(captureTranscriptSelection(transcript, document)).toBeNull();

    selection.removeAllRanges();
    transcript.remove();
  });

  it('handles direct Text children of a ShadowRoot for commentable and editable checks', () => {
    const transcript = document.createElement('div');
    const host = document.createElement('div');
    host.setAttribute(CHAT_COMMENTABLE_ATTR, 'assistant');
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowText = document.createTextNode('Direct shadow text output');
    shadow.append(shadowText);
    transcript.append(host);
    document.body.append(transcript);

    const range = withRects(document.createRange(), new DOMRect(20, 40, 160, 20));
    range.setStart(shadowText, 0);
    range.setEnd(shadowText, shadowText.length);
    // jsdom's Selection.addRange ignores ranges rooted in a ShadowRoot, so provide
    // a Selection-shaped facade over the real ShadowRoot Range.
    const shadowSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: shadowText,
      focusNode: shadowText,
      getRangeAt: () => range,
      toString: () => shadowText.data,
    } as unknown as Selection;
    const shadowDoc = {
      getSelection: () => shadowSelection,
      createTreeWalker: document.createTreeWalker.bind(document),
    } as unknown as Document;

    expect(captureTranscriptSelection(transcript, shadowDoc)?.text).toBe(
      'Direct shadow text output',
    );

    host.setAttribute('contenteditable', 'true');
    expect(captureTranscriptSelection(transcript, shadowDoc)).toBeNull();

    transcript.remove();
  });
});

describe('computeQuotePopoverPosition', () => {
  const bounds = { left: 100, top: 60, right: 700, bottom: 560 };

  it('places the popover below the selection when room is available', () => {
    const pos = computeQuotePopoverPosition(
      { left: 160, top: 200, right: 320, bottom: 220, width: 160, height: 20 },
      bounds,
      96,
    );
    expect(pos.placement).toBe('below');
    expect(pos.top).toBe(228);
    expect(pos.left).toBe(160);
    expect(pos.width).toBe(340);
  });

  it('flips above the selection when placing below would overflow the bottom bound', () => {
    const pos = computeQuotePopoverPosition(
      { left: 160, top: 490, right: 320, bottom: 510, width: 160, height: 20 },
      bounds,
      96,
    );
    expect(pos.placement).toBe('above');
    expect(pos.top).toBe(386);
  });

  it('clamps horizontally and narrows cleanly in a tight panel', () => {
    const narrowBounds = { left: 20, top: 0, right: 300, bottom: 400 };
    const pos = computeQuotePopoverPosition(
      { left: 240, top: 100, right: 290, bottom: 120, width: 50, height: 20 },
      narrowBounds,
      88,
    );
    expect(pos.width).toBe(256);
    expect(pos.left).toBe(32);
  });

  it('clamps vertically inside bounds when the anchor is scrolled above or below the viewport', () => {
    const aboveViewport = computeQuotePopoverPosition(
      { left: 160, top: -200, right: 320, bottom: -180, width: 160, height: 20 },
      bounds,
      96,
    );
    expect(aboveViewport.top).toBe(72);

    const belowViewport = computeQuotePopoverPosition(
      { left: 160, top: 900, right: 320, bottom: 920, width: 160, height: 20 },
      bounds,
      96,
    );
    expect(belowViewport.top).toBe(452);
  });
});
