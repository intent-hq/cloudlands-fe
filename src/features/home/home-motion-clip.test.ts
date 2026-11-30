import { describe, expect, it, vi } from 'vitest';
import { clipBoxOf, clipInset, createClipCache } from './home-motion-clip';

const list = { top: 128, right: 1168, bottom: 588, left: 244 };
const row = (top: number) => ({ top, right: 1168, bottom: top + 48, left: 244 });

describe('clipInset', () => {
  it('hides a row scrolled above the list, under the search bar', () => {
    expect(clipInset(row(60), list)).toBeNull();
  });

  it('hides a row below the list', () => {
    expect(clipInset(row(600), list)).toBeNull();
  });

  it('cuts a row that straddles the top edge of the list', () => {
    expect(clipInset(row(108), list)).toBe('inset(20px 0px 0px 0px)');
  });

  it('cuts a row that straddles the bottom edge of the list', () => {
    expect(clipInset(row(560), list)).toBe('inset(0px 0px 20px 0px)');
  });

  it('leaves a fully visible row whole', () => {
    expect(clipInset(row(300), list)).toBe('inset(0px 0px 0px 0px)');
  });
});

type Rect = { top: number; right: number; bottom: number; left: number };

function box(style: Partial<CSSStyleDeclaration>, rect: Rect, children: HTMLElement[] = []) {
  const element = document.createElement('div');
  Object.assign(element.style, style);
  const read = vi.fn(
    () => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top }) as DOMRect,
  );
  element.getBoundingClientRect = read;
  element.append(...children);
  return { element, read };
}

describe('clipBoxOf', () => {
  const screen = { top: 0, right: 1200, bottom: 800, left: 0 };

  it('intersects nested scrollers and ignores ancestors above the host', () => {
    const rowA = box({}, row(300));
    const inner = box(
      { overflowX: 'hidden', overflowY: 'hidden' },
      { top: 200, right: 1000, bottom: 700, left: 300 },
      [rowA.element],
    );
    const list = box({ overflowY: 'auto' }, list_(), [inner.element]);
    const outside = box(
      { overflowX: 'hidden', overflowY: 'hidden' },
      { top: 500, right: 600, bottom: 600, left: 500 },
      [list.element],
    );
    document.body.append(outside.element);
    expect(clipBoxOf(rowA.element, list.element, createClipCache())).toEqual({
      top: 200,
      right: 1000,
      bottom: 588,
      left: 300,
    });
    expect(outside.read).not.toHaveBeenCalled();
    outside.element.remove();
  });

  it('applies the host overflow and clips only the axes that overflow', () => {
    const rowA = box({}, row(300));
    const host = box(
      { overflowX: 'clip', overflowY: 'visible' },
      { top: 200, right: 900, bottom: 400, left: 300 },
      [rowA.element],
    );
    document.body.append(host.element);
    expect(clipBoxOf(rowA.element, host.element, createClipCache())).toEqual({
      top: -Infinity,
      right: 900,
      bottom: Infinity,
      left: 300,
    });
    host.element.remove();
  });

  it('starts below a sticky header that precedes the row in its scroller', () => {
    const rowA = box({}, row(140));
    const items = box({}, { ...screen }, [rowA.element]);
    const header = box({ position: 'sticky' }, { top: 128, right: 1168, bottom: 160, left: 244 });
    const section = box({}, { ...screen }, [header.element, items.element]);
    const list = box({ overflowY: 'auto' }, list_(), [section.element]);
    document.body.append(list.element);
    expect(clipBoxOf(rowA.element, list.element, createClipCache()).top).toBe(160);
    list.element.remove();
  });

  it('measures each ancestor once for rows that share it', () => {
    const rowA = box({}, row(200));
    const rowB = box({}, row(248));
    const list = box({ overflowY: 'auto' }, list_(), [rowA.element, rowB.element]);
    document.body.append(list.element);
    const cache = createClipCache();
    clipBoxOf(rowA.element, list.element, cache);
    clipBoxOf(rowB.element, list.element, cache);
    expect(list.read).toHaveBeenCalledTimes(1);
    list.element.remove();
  });
});

function list_(): Rect {
  return { ...list };
}
