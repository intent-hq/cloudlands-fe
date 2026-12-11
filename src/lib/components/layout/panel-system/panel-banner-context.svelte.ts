/**
 * Panel Banner Context
 *
 * Lets tab content (a chat's AgentStatusBar) show a banner above its
 * surrounding Panel's header, so a status bar sits above the panel selector
 * like the workspace home banner. Content registers while it is the active tab
 * and unregisters on deactivate/destroy.
 */

import { getContext, setContext } from 'svelte';
import type { Snippet } from 'svelte';

const PANEL_BANNER_CONTEXT_KEY = Symbol('panel-banner-context');

export interface PanelBannerContext {
  /** Register the active tab's banner. */
  register: (banner: Snippet) => void;
  /** Unregister; a no-op unless `banner` is the currently registered one. */
  unregister: (banner: Snippet) => void;
}

/** Create and set the panel banner context (called by Panel.svelte). */
export function createPanelBannerContext(): {
  context: PanelBannerContext;
  banner: { readonly current: Snippet | null };
} {
  let current = $state.raw<Snippet | null>(null);

  const context: PanelBannerContext = {
    register(newBanner: Snippet) {
      current = newBanner;
    },
    unregister(oldBanner: Snippet) {
      // Identity-checked so a late cleanup from a deactivated tab cannot
      // clobber the banner the newly active tab just registered.
      if (current === oldBanner) {
        current = null;
      }
    },
  };

  setContext(PANEL_BANNER_CONTEXT_KEY, context);

  return {
    context,
    banner: {
      get current() {
        return current;
      },
    },
  };
}

/** Get the panel banner context (null outside a panel). */
export function getPanelBannerContext(): PanelBannerContext | null {
  return getContext<PanelBannerContext>(PANEL_BANNER_CONTEXT_KEY) ?? null;
}
