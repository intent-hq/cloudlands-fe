/**
 * The Apps buttons of this renderer. When the launcher opens from outside
 * (the Intent OS top bar), it opens on the first button the user can see;
 * without one (no workspace is shown), the host shows it at the top of the
 * window.
 */
export interface LauncherAnchor {
  element: () => HTMLElement | null;
  open: () => void;
}

const anchors = new Set<LauncherAnchor>();

export function registerLauncherAnchor(anchor: LauncherAnchor): () => void {
  anchors.add(anchor);
  return () => anchors.delete(anchor);
}

/** Shown on screen: laid out, visible and not in an inert subtree. */
export function isShownAnchorElement(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  if (element.closest('[inert]')) return false;
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }
  return element.getClientRects().length > 0;
}

/** Open on a shown Apps button; false when none is shown. */
export function openOnShownAnchor(): boolean {
  for (const anchor of anchors) {
    if (isShownAnchorElement(anchor.element())) {
      anchor.open();
      return true;
    }
  }
  return false;
}
