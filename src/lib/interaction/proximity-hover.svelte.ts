import type { Action } from 'svelte/action';

/** Layout geometry relative to the proximity container's padding box. */
export interface ItemRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Pointer coordinates in the same local coordinate space as {@link ItemRect}. */
export interface PointerPosition {
  x: number;
  y: number;
}

export type ProximityAxis = 'x' | 'y' | 'xy';

export interface ProximityHoverOptions {
  /** Axis used to resolve the nearest item. Defaults to vertical lists. */
  axis?: ProximityAxis;
}

export interface ProximityHover {
  readonly activeIndex: number | null;
  readonly itemRects: readonly (ItemRect | undefined)[];
  readonly pointerPosition: PointerPosition | null;
  /** Increments on pointer entry so visual consumers can start a fresh layout session. */
  readonly sessionId: number;
  /** Re-measures all registered items synchronously. */
  measure(): void;
  /** Overrides the pointer-derived index for keyboard navigation. */
  setActiveIndex(index: number | null): void;
  /**
   * Registers an item at its ordered list index; measurement is batched to a microtask.
   * Pass `expected` with `element: null` to clear only if that element still owns `index`.
   */
  registerItem(index: number, element: HTMLElement | null, expected?: HTMLElement): void;
  /** Removes listeners and observers owned by this helper. */
  destroy(): void;
}

export interface ProximityItemOptions {
  hover: ProximityHover;
  index: number;
}

function distanceToInterval(position: number, start: number, size: number): number {
  const end = start + size;
  if (position < start) return start - position;
  if (position > end) return position - end;
  return 0;
}

/** Returns the nearest measured item, including when the pointer is in a gap or padding. */
export function nearestItemIndex(
  pointer: PointerPosition,
  itemRects: readonly (ItemRect | undefined)[],
  axis: ProximityAxis = 'y',
): number | null {
  let nearest: number | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < itemRects.length; index += 1) {
    const rect = itemRects[index];
    if (!rect) continue;
    const dx = distanceToInterval(pointer.x, rect.left, rect.width);
    const dy = distanceToInterval(pointer.y, rect.top, rect.height);
    const distance = axis === 'x' ? dx : axis === 'y' ? dy : Math.hypot(dx, dy);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }

  return nearest;
}

/**
 * Creates ephemeral pointer-proximity state for one list container.
 * Registered items are measured independently of feature or application state.
 */
export function createProximityHover(
  container: HTMLElement,
  options: ProximityHoverOptions = {},
): ProximityHover {
  const axis = options.axis ?? 'y';
  const items = new Map<number, HTMLElement>();
  let activeIndex = $state<number | null>(null);
  let itemRects = $state<(ItemRect | undefined)[]>([]);
  let pointerPosition = $state<PointerPosition | null>(null);
  let sessionId = $state(0);
  let frame: number | undefined;
  let scrollFrame: number | undefined;
  let lastScrollLeft = container.scrollLeft;
  let lastScrollTop = container.scrollTop;
  let measurePending = false;
  let destroyed = false;

  const updateActiveFromPointer = () => {
    if (pointerPosition) activeIndex = nearestItemIndex(pointerPosition, itemRects, axis);
  };

  const getContainerScale = (rect: DOMRect) => {
    const style = getComputedStyle(container);
    const pixels = (value: string) => Number.parseFloat(value) || 0;
    // offsetWidth/Height round fractional layout pixels, which would invent a
    // scale even on an untransformed menu. Use the resolved border-box dimensions.
    const borderBox = style.boxSizing === 'border-box';
    const width =
      Number.parseFloat(style.width) +
      (borderBox
        ? 0
        : pixels(style.paddingLeft) +
          pixels(style.paddingRight) +
          pixels(style.borderLeftWidth) +
          pixels(style.borderRightWidth));
    const height =
      Number.parseFloat(style.height) +
      (borderBox
        ? 0
        : pixels(style.paddingTop) +
          pixels(style.paddingBottom) +
          pixels(style.borderTopWidth) +
          pixels(style.borderBottomWidth));
    // Computed lengths serialize to a few decimals while rects keep the full
    // layout fraction, so an untransformed menu can read as scale 0.999998.
    // Snap that noise to 1; a real entrance scale is orders of magnitude larger.
    const snapUnit = (scale: number) => (Math.abs(scale - 1) < 1e-3 ? 1 : scale);
    return {
      x: snapUnit(width > 0 ? rect.width / width || 1 : 1),
      y: snapUnit(height > 0 ? rect.height / height || 1 : 1),
    };
  };

  const measure = () => {
    measurePending = false;
    const containerRect = container.getBoundingClientRect();
    // Rects are viewport pixels (including an ancestor's entrance scale); the
    // overlay and scroll offsets use local CSS pixels. Keep both in one space.
    const { x: scaleX, y: scaleY } = getContainerScale(containerRect);
    const next: (ItemRect | undefined)[] = [];
    for (const [index, element] of items) {
      const rect = element.getBoundingClientRect();
      next[index] = {
        top: (rect.top - containerRect.top) / scaleY - container.clientTop + container.scrollTop,
        left:
          (rect.left - containerRect.left) / scaleX - container.clientLeft + container.scrollLeft,
        width: rect.width / scaleX,
        height: rect.height / scaleY,
      };
    }
    itemRects = next;
    updateActiveFromPointer();
  };

  // Mounting a list registers every row in one render flush. Measuring per
  // registration forced a layout per row and was quadratic in row count.
  const scheduleMeasure = () => {
    if (measurePending) return;
    measurePending = true;
    queueMicrotask(() => {
      if (measurePending && !destroyed) measure();
    });
  };

  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => {
          measure();
        });
  observer?.observe(container);

  const handlePointerEnter = () => {
    sessionId += 1;
  };
  const handlePointerMove = (event: PointerEvent) => {
    const containerRect = container.getBoundingClientRect();
    const { x: scaleX, y: scaleY } = getContainerScale(containerRect);
    lastScrollLeft = container.scrollLeft;
    lastScrollTop = container.scrollTop;
    pointerPosition = {
      x:
        (event.clientX - containerRect.left) / scaleX - container.clientLeft + container.scrollLeft,
      y: (event.clientY - containerRect.top) / scaleY - container.clientTop + container.scrollTop,
    };
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      updateActiveFromPointer();
    });
  };
  const handlePointerLeave = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pointerPosition = null;
    activeIndex = null;
  };

  // Rects are local to the container, so its own scroll keeps them valid but moves
  // rows under a still pointer. A nested scroller moves rows without resizing
  // anything, so its scroll needs a fresh measurement.
  const handleScroll = (event: Event) => {
    if (event.target === container) {
      const dx = container.scrollLeft - lastScrollLeft;
      const dy = container.scrollTop - lastScrollTop;
      lastScrollLeft = container.scrollLeft;
      lastScrollTop = container.scrollTop;
      if (pointerPosition && (dx || dy)) {
        pointerPosition = { x: pointerPosition.x + dx, y: pointerPosition.y + dy };
        updateActiveFromPointer();
      }
      return;
    }
    if (scrollFrame !== undefined) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = undefined;
      if (!destroyed) measure();
    });
  };

  container.addEventListener('scroll', handleScroll, { capture: true, passive: true });
  container.addEventListener('pointerenter', handlePointerEnter);
  container.addEventListener('pointermove', handlePointerMove);
  container.addEventListener('pointerleave', handlePointerLeave);

  return {
    get activeIndex() {
      return activeIndex;
    },
    get itemRects() {
      return itemRects;
    },
    get pointerPosition() {
      return pointerPosition;
    },
    get sessionId() {
      return sessionId;
    },
    measure,
    setActiveIndex(index) {
      activeIndex = index;
    },
    registerItem(index, element, expected) {
      const previous = items.get(index);
      if (element) {
        if (previous === element) return;
        if (previous) observer?.unobserve?.(previous);
        items.set(index, element);
        observer?.observe(element);
      } else {
        if (!previous || (expected && previous !== expected)) return;
        observer?.unobserve?.(previous);
        items.delete(index);
      }
      scheduleMeasure();
    },
    destroy() {
      destroyed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
      observer?.disconnect();
      container.removeEventListener('scroll', handleScroll, { capture: true });
      container.removeEventListener('pointerenter', handlePointerEnter);
      container.removeEventListener('pointermove', handlePointerMove);
      container.removeEventListener('pointerleave', handlePointerLeave);
    },
  };
}

/** Svelte action that registers an ordered item with a proximity helper. */
export const proximityItem: Action<HTMLElement, ProximityItemOptions> = (node, options) => {
  let current = options;
  current.hover.registerItem(current.index, node);

  return {
    update(next) {
      if (next.hover !== current.hover || next.index !== current.index) {
        current.hover.registerItem(current.index, null, node);
        next.hover.registerItem(next.index, node);
      }
      current = next;
    },
    destroy() {
      current.hover.registerItem(current.index, null, node);
    },
  };
};
