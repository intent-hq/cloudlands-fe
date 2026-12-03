export interface ClipBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const UNCLIPPED: ClipBox = {
  top: -Infinity,
  right: Infinity,
  bottom: Infinity,
  left: -Infinity,
};

export interface ClipCache {
  inner: Map<Element, ClipBox>;
  sticky: Map<Element, Element | null>;
}

export function createClipCache(): ClipCache {
  return { inner: new Map(), sticky: new Map() };
}

/** The nearest earlier sibling that is `position: sticky`; it paints over everything after it. */
function stickyBefore(element: Element, cache: ClipCache): Element | null {
  const previous = element.previousElementSibling;
  if (!previous) return null;
  if (cache.sticky.has(previous)) return cache.sticky.get(previous) ?? null;
  const sticky =
    getComputedStyle(previous).position === 'sticky' ? previous : stickyBefore(previous, cache);
  cache.sticky.set(previous, sticky);
  return sticky;
}

/** The area where children of `element` can paint, from `element` up to `host`. */
function innerBox(element: Element, host: Element, cache: ClipCache): ClipBox {
  const cached = cache.inner.get(element);
  if (cached) return cached;
  let box = clipBoxOf(element, host, cache);
  const style = getComputedStyle(element);
  const clipsX = style.overflowX !== 'visible';
  const clipsY = style.overflowY !== 'visible';
  if (clipsX || clipsY) {
    const rect = element.getBoundingClientRect();
    box = {
      top: clipsY ? Math.max(box.top, rect.top) : box.top,
      right: clipsX ? Math.min(box.right, rect.right) : box.right,
      bottom: clipsY ? Math.min(box.bottom, rect.bottom) : box.bottom,
      left: clipsX ? Math.max(box.left, rect.left) : box.left,
    };
  }
  cache.inner.set(element, box);
  return box;
}

/**
 * The viewport area where `node` is seen: every clipping ancestor up to `host`, below any
 * sticky header that comes before it (a header covers the rows scrolled under it).
 */
export function clipBoxOf(node: Element, host: Element, cache: ClipCache): ClipBox {
  const parent = node.parentElement;
  if (!parent || node === host) return UNCLIPPED;
  const box = innerBox(parent, host, cache);
  const sticky = stickyBefore(node, cache);
  if (!sticky) return box;
  return { ...box, top: Math.max(box.top, sticky.getBoundingClientRect().bottom) };
}

/** A `clip-path` that keeps `rect` inside `clip`, or null when no part of it is visible. */
export function clipInset(rect: ClipBox, clip: ClipBox): string | null {
  if (
    rect.bottom <= clip.top ||
    rect.top >= clip.bottom ||
    rect.right <= clip.left ||
    rect.left >= clip.right
  )
    return null;
  const top = Math.max(0, clip.top - rect.top);
  const right = Math.max(0, rect.right - clip.right);
  const bottom = Math.max(0, rect.bottom - clip.bottom);
  const left = Math.max(0, clip.left - rect.left);
  return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}
