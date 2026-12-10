/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearClickedFileLink,
  findClickableFileLinkElement,
  registerClickedFileLink,
  startFileLinkLoading,
} from '../pending-file-link';

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('pending-file-link', () => {
  it('marks the registered element loading while in flight and clears on stop', () => {
    const link = document.createElement('a');
    link.href = 'intent://local/file/src/app.ts';
    document.body.appendChild(link);

    registerClickedFileLink(link, 'ws-1', './src/app.ts');
    expect(link.hasAttribute('data-file-link-loading')).toBe(false);

    const stop = startFileLinkLoading('ws-1', 'src/app.ts');
    expect(link.getAttribute('data-file-link-loading')).toBe('true');
    expect(link.getAttribute('aria-busy')).toBe('true');

    stop();
    expect(link.hasAttribute('data-file-link-loading')).toBe(false);
    expect(link.hasAttribute('aria-busy')).toBe(false);
  });

  it('only marks the specific link that was clicked when two links target the same file', () => {
    const first = document.createElement('a');
    const second = document.createElement('a');
    document.body.append(first, second);

    registerClickedFileLink(second, 'ws-1', 'src/shared.ts');
    const stop = startFileLinkLoading('ws-1', 'src/shared.ts');

    expect(first.hasAttribute('data-file-link-loading')).toBe(false);
    expect(second.getAttribute('data-file-link-loading')).toBe('true');

    stop();
    expect(second.hasAttribute('data-file-link-loading')).toBe(false);
  });

  it('refcounts overlapping clicks on the same element until all resolve', () => {
    const link = document.createElement('a');
    document.body.appendChild(link);

    registerClickedFileLink(link, 'ws-1', 'src/a.ts');
    const stopFirst = startFileLinkLoading('ws-1', 'src/a.ts');

    registerClickedFileLink(link, 'ws-1', 'src/a.ts');
    const stopSecond = startFileLinkLoading('ws-1', 'src/a.ts');

    stopFirst();
    expect(link.getAttribute('data-file-link-loading')).toBe('true');

    // Calling stopFirst again must be a no-op.
    stopFirst();
    expect(link.getAttribute('data-file-link-loading')).toBe('true');

    stopSecond();
    expect(link.hasAttribute('data-file-link-loading')).toBe(false);
  });

  it('drops queued clicks cleared on synchronous fast paths', () => {
    const fastLink = document.createElement('code');
    document.body.appendChild(fastLink);

    registerClickedFileLink(fastLink, 'ws-1', 'src/fast.ts:100');
    clearClickedFileLink('ws-1', 'src/fast.ts');

    const stop = startFileLinkLoading('ws-1', 'src/fast.ts');
    expect(fastLink.hasAttribute('data-file-link-loading')).toBe(false);
    stop();
  });

  it('auto-clears after the safety timeout if stop is never invoked', () => {
    vi.useFakeTimers();
    const link = document.createElement('a');
    document.body.appendChild(link);

    registerClickedFileLink(link, 'ws-1', 'src/slow.ts');
    startFileLinkLoading('ws-1', 'src/slow.ts');
    expect(link.getAttribute('data-file-link-loading')).toBe('true');

    vi.advanceTimersByTime(30_000);
    expect(link.hasAttribute('data-file-link-loading')).toBe(false);
    expect(link.hasAttribute('aria-busy')).toBe(false);
  });

  it('finds the closest clickable file link container from nested event targets', () => {
    const anchor = document.createElement('a');
    const strong = document.createElement('strong');
    anchor.appendChild(strong);
    document.body.appendChild(anchor);

    expect(findClickableFileLinkElement(strong)).toBe(anchor);
  });
});
