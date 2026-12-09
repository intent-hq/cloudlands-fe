import { describe, expect, it } from 'vitest';
import {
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

  it('captures a non-empty selection inside the transcript root', () => {
    const transcript = document.createElement('div');
    const paragraph = document.createElement('p');
    paragraph.textContent = 'Highlight this exact snippet.';
    transcript.append(paragraph);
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
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.textContent = 'Editing a previous message';
    transcript.append(editable);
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
