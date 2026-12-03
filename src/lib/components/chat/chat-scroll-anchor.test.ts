import { afterEach, describe, expect, it } from 'vitest';
import { restoreScrollAnchor } from '../../utils/smartScroll';
import { captureChatReadingAnchor } from './chat-scroll-anchor';

function readingViewport() {
  const container = document.createElement('div');
  let prefix = 0;
  Object.defineProperties(container, {
    clientHeight: { value: 600 },
    scrollHeight: { get: () => 650 + prefix },
  });
  container.getBoundingClientRect = () => rect(0, 600);
  document.body.append(container);

  function row(
    attribute: string,
    value: string,
    top: number,
    parent: HTMLElement = container,
    pinned = false,
  ) {
    const element = document.createElement('div');
    element.setAttribute(attribute, value);
    element.getBoundingClientRect = () =>
      rect(pinned ? top : top + prefix - container.scrollTop, 40);
    parent.append(element);
    return element;
  }

  return { container, row, prepend: () => (prefix += 72) };
}

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: 100, width: 100, height } as DOMRect;
}

afterEach(() => document.body.replaceChildren());

describe('captureChatReadingAnchor', () => {
  it('keeps a known human reply in place when a leading orphan folds into older automatic context', () => {
    const { container, row, prepend } = readingViewport();
    const leading = row('data-live-request-section', 'leading', 0);
    const orphan = row('data-message-id', 'leading-orphan', 20, leading);
    const known = row('data-live-request-section', 'known', 80);
    const prompt = row('data-message-id', 'human', 80, known, true);
    prompt.setAttribute('data-request-prompt', '');
    prompt.setAttribute('data-request-prompt-sticky', '');
    const reply = row('data-message-id', 'known-answer', 140, known);
    const offset = reply.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, true);
    orphan.remove();
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(anchor.message?.id).toBe('known-answer');
    expect(container.scrollTop).toBe(72);
    expect(reply.getBoundingClientRect().top).toBe(offset);
  });

  it('preserves an authored reply after the reader scrolls up in a short conversation', () => {
    const { container, row, prepend } = readingViewport();
    const reply = row('data-message-id', 'answer', 140);
    const offset = reply.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, true);
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(container.scrollTop).toBe(72);
    expect(reply.getBoundingClientRect().top).toBe(offset);
  });

  it('preserves the answer while the current prompt and its lazy wrapper stay pinned', () => {
    const { container, row, prepend } = readingViewport();
    const prompt = row('data-message-id', 'prompt', 0, container, true);
    prompt.setAttribute('data-request-prompt', '');
    prompt.setAttribute('data-request-prompt-sticky', '');
    row('data-lazy-turn-key', 'prompt-lazy', 0, prompt, true);
    const reply = row('data-message-id', 'answer', 140);
    const offset = reply.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, true);
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(anchor.element).toBe(reply);
    expect(container.scrollTop).toBe(72);
    expect(reply.getBoundingClientRect().top).toBe(offset);
    expect(prompt.getBoundingClientRect().top).toBe(0);
  });

  it('preserves an earlier user bubble when its answer is outside the viewport', () => {
    const { container, row, prepend } = readingViewport();
    const prompt = row('data-message-id', 'earlier-request', 20);
    prompt.setAttribute('data-request-prompt', '');
    row('data-message-id', 'offscreen-answer', 620);
    const offset = prompt.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, true);
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(anchor.element).toBe(prompt);
    expect(container.scrollTop).toBe(72);
    expect(prompt.getBoundingClientRect().top).toBe(offset);
  });

  it('preserves a quiet update disclosure when its sources are folded', () => {
    const { container, row, prepend } = readingViewport();
    const updates = row('data-request-background-group', 'updates', 20);
    const offset = updates.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, true);
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(container.scrollTop).toBe(72);
    expect(updates.getBoundingClientRect().top).toBe(offset);
  });

  it('preserves a raw message after the reader releases bottom following', () => {
    const { container, row, prepend } = readingViewport();
    const message = row('data-message-id', 'raw-message', 20);
    const offset = message.getBoundingClientRect().top;

    const anchor = captureChatReadingAnchor(container, false);
    prepend();
    restoreScrollAnchor(container, anchor);

    expect(container.scrollTop).toBe(72);
    expect(message.getBoundingClientRect().top).toBe(offset);
  });
});
