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

/** The viewport area where `node` can paint: every clipping ancestor up to `host`, intersected. */
export function clipBoxOf(node: Element, host: Element, cache: Map<Element, ClipBox>): ClipBox {
  const parent = node.parentElement;
  if (!parent || node === host) return UNCLIPPED;
  const cached = cache.get(parent);
  if (cached) return cached;
  let box = clipBoxOf(parent, host, cache);
  const style = getComputedStyle(parent);
  if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
    const rect = parent.getBoundingClientRect();
    box = {
      top: Math.max(box.top, rect.top),
      right: Math.min(box.right, rect.right),
      bottom: Math.min(box.bottom, rect.bottom),
      left: Math.max(box.left, rect.left),
    };
  }
  cache.set(parent, box);
  return box;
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
