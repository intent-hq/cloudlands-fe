// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createProximityHover,
  nearestItemIndex,
  proximityItem,
  type ItemRect,
} from './proximity-hover.svelte';

const rects: ItemRect[] = [
  { top: 16, left: 8, width: 100, height: 24 },
  { top: 48, left: 8, width: 100, height: 24 },
];

describe('nearestItemIndex', () => {
  it('selects the closest row from the gap between rows', () => {
    expect(nearestItemIndex({ x: 20, y: 43 }, rects)).toBe(0);
    expect(nearestItemIndex({ x: 20, y: 45 }, rects)).toBe(1);
  });

  it('selects the first row while the pointer is in container padding', () => {
    expect(nearestItemIndex({ x: 20, y: 4 }, rects)).toBe(0);
  });

  it('returns null for an empty item list', () => {
    expect(nearestItemIndex({ x: 0, y: 0 }, [])).toBeNull();
  });
});

describe('createProximityHover', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('measures registered items, tracks pointer sessions, and allows keyboard override', async () => {
    const container = document.createElement('div');
    const first = document.createElement('div');
    const second = document.createElement('div');
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 50,
      width: 140,
      height: 100,
    } as DOMRect);
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue({
      top: 116,
      left: 58,
      width: 100,
      height: 24,
    } as DOMRect);
    vi.spyOn(second, 'getBoundingClientRect').mockReturnValue({
      top: 148,
      left: 58,
      width: 100,
      height: 24,
    } as DOMRect);

    const hover = createProximityHover(container);
    const firstAction = proximityItem(first, { hover, index: 0 });
    const secondAction = proximityItem(second, { hover, index: 1 });
    await Promise.resolve();
    expect(hover.itemRects).toEqual(rects);

    container.dispatchEvent(new Event('pointerenter'));
    container.dispatchEvent(new MouseEvent('pointermove', { clientX: 70, clientY: 151 }));
    expect(hover.sessionId).toBe(1);
    expect(hover.activeIndex).toBe(1);

    hover.setActiveIndex(0);
    expect(hover.activeIndex).toBe(0);
    container.dispatchEvent(new Event('pointerleave'));
    expect(hover.activeIndex).toBeNull();

    firstAction?.destroy?.();
    secondAction?.destroy?.();
    hover.destroy();
  });

  it('batches registrations into one measurement after the current task', async () => {
    const container = document.createElement('div');
    const items = Array.from({ length: 3 }, () => document.createElement('div'));
    const spies = items.map((item, index) =>
      vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
        top: index * 10,
        left: 0,
        width: 10,
        height: 10,
      } as DOMRect),
    );

    const hover = createProximityHover(container);
    const actions = items.map((item, index) => proximityItem(item, { hover, index }));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();

    await Promise.resolve();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(hover.itemRects).toHaveLength(3);

    actions[2]?.destroy?.();
    await Promise.resolve();
    expect(hover.itemRects[2]).toBeUndefined();
    expect(spies[0]).toHaveBeenCalledTimes(2);

    actions[0]?.destroy?.();
    hover.destroy();
    await Promise.resolve();
    expect(spies[1]).toHaveBeenCalledTimes(2);
  });

  async function measureWithComputedSize(
    containerRect: { width: number; height: number },
    computed: { width: string; height: string },
  ) {
    const container = document.createElement('div');
    const item = document.createElement('div');
    vi.stubGlobal('getComputedStyle', (element: Element) =>
      element === container
        ? { boxSizing: 'border-box', width: computed.width, height: computed.height }
        : { boxSizing: 'border-box', width: '', height: '' },
    );
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 50,
      ...containerRect,
    } as DOMRect);
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
      top: 110,
      left: 55,
      width: 50,
      height: 20,
    } as DOMRect);
    const hover = createProximityHover(container);
    const action = proximityItem(item, { hover, index: 0 });
    await Promise.resolve();
    const rect = hover.itemRects[0];
    action?.destroy?.();
    hover.destroy();
    return rect;
  }

  it('ignores sub-pixel drift between computed size and rect on an untransformed container', async () => {
    // Chromium serializes computed lengths to 3 decimals; the rect keeps 175.96875.
    expect(
      await measureWithComputedSize(
        { width: 175.96875, height: 200.96875 },
        { width: '175.969px', height: '200.969px' },
      ),
    ).toEqual({ top: 10, left: 5, width: 50, height: 20 });
  });

  it('still unscales rects under a genuine ancestor transform', async () => {
    expect(
      await measureWithComputedSize(
        { width: 100, height: 200 },
        { width: '200px', height: '400px' },
      ),
    ).toEqual({ top: 20, left: 10, width: 100, height: 40 });
  });

  it.each(['a-first', 'b-first'] as const)(
    'retains both rectangles when two keyed rows swap indexes (%s)',
    async (order) => {
      const container = document.createElement('div');
      const rowA = document.createElement('div');
      const rowB = document.createElement('div');
      let swapped = false;

      vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        left: 0,
        width: 200,
        height: 60,
      } as DOMRect);
      vi.spyOn(rowA, 'getBoundingClientRect').mockImplementation(
        () => ({ top: swapped ? 30 : 0, left: 0, width: 200, height: 30 }) as DOMRect,
      );
      vi.spyOn(rowB, 'getBoundingClientRect').mockImplementation(
        () => ({ top: swapped ? 0 : 30, left: 0, width: 200, height: 30 }) as DOMRect,
      );

      const hover = createProximityHover(container);
      const actionA = proximityItem(rowA, { hover, index: 0 });
      const actionB = proximityItem(rowB, { hover, index: 1 });
      await Promise.resolve();
      expect(hover.itemRects).toEqual([
        { top: 0, left: 0, width: 200, height: 30 },
        { top: 30, left: 0, width: 200, height: 30 },
      ]);

      swapped = true;
      if (order === 'a-first') {
        actionA?.update?.({ hover, index: 1 });
        actionB?.update?.({ hover, index: 0 });
      } else {
        actionB?.update?.({ hover, index: 0 });
        actionA?.update?.({ hover, index: 1 });
      }
      await Promise.resolve();

      expect(hover.itemRects).toEqual([
        { top: 0, left: 0, width: 200, height: 30 },
        { top: 30, left: 0, width: 200, height: 30 },
      ]);

      actionA?.destroy?.();
      actionB?.destroy?.();
      hover.destroy();
    },
  );
});
