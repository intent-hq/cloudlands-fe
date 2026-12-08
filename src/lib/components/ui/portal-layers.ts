import type { Snippet } from 'svelte';

/**
 * Semantic stacking layers backed by `--layer-*` tokens in `src/lib/styles/tokens.css`.
 * Ordered strictly so floating menus/popovers (`40`, `41`) always paint below modals (`50`),
 * while lightboxes (`51`), tooltips (`70`), and drag overlays (`80`) sit above modals.
 *
 * @internal
 */
export const PORTAL_LAYER_Z_INDEX = {
  chrome: 'var(--layer-chrome)',
  'connection-overlay': 'var(--layer-connection-overlay)',
  toast: 'var(--layer-toast)',
  popover: 'var(--layer-popover)',
  'popover-submenu': 'calc(var(--layer-popover) + 1)',
  modal: 'var(--layer-modal)',
  lightbox: 'calc(var(--layer-modal) + 1)',
  tooltip: 'var(--layer-tooltip)',
  'drag-overlay': 'var(--layer-drag-overlay)',
} as const;

export type PortalLayer = keyof typeof PORTAL_LAYER_Z_INDEX;

export interface PortalProps {
  target?: string | HTMLElement;
  layer?: PortalLayer;
  children: Snippet;
}

export function resolvePortalLayerZIndex(layer: PortalLayer): string {
  if (!Object.hasOwn(PORTAL_LAYER_Z_INDEX, layer)) {
    throw new Error(`Invalid Portal layer: ${String(layer)}`);
  }
  return PORTAL_LAYER_Z_INDEX[layer];
}
