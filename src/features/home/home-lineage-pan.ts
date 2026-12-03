/**
 * Pan rules for Home's Lineage canvas. The canvas never scrolls: the trees move by a pan offset
 * that keeps them within EDGE of the viewport.
 */

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

/** A press on a card pans only after it moves this far, so a press without movement clicks. */
const PAN_THRESHOLD = 4;

/** The pan that keeps `world` reachable in `viewport`, with `edge` px of margin on every side. */
export function clampLineagePan(next: Point, viewport: Size, world: Size, edge: number): Point {
  const minX = Math.min(edge, viewport.width - world.width - edge);
  const minY = Math.min(edge, viewport.height - world.height - edge);
  return {
    x: Math.min(edge, Math.max(next.x, minX)),
    y: Math.min(edge, Math.max(next.y, minY)),
  };
}

/**
 * Focus can scroll the overflow-hidden canvas (Tab, `focus()`, `scrollIntoView`). The scroll
 * moves into the pan, so the trees stay where the browser put them and the scroll returns to 0.
 */
export function foldLineageScroll(pan: Point, scroll: { left: number; top: number }): Point {
  return { x: pan.x - scroll.left, y: pan.y - scroll.top };
}

/**
 * Whether a press pans yet: a press on the background pans at once; a press on a card pans
 * once it moves past PAN_THRESHOLD. A pan that starts on a card swallows its closing click,
 * so the card is not selected and the click does not count toward a double click.
 */
export function lineagePressPans(
  press: { onCard: boolean; start: Point },
  pointer: Point,
): { pans: boolean; swallowClick: boolean } {
  if (!press.onCard) return { pans: true, swallowClick: false };
  const pans = Math.hypot(pointer.x - press.start.x, pointer.y - press.start.y) >= PAN_THRESHOLD;
  return { pans, swallowClick: pans };
}
