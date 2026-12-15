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
  /**
   * Register the active tab's banner. Returns its unregister function, a no-op
   * once a newer registration replaced it.
   */
  register: (banner: Snippet) => () => void;
}

/** Create and set the panel banner context (called by Panel.svelte). */
export function createPanelBannerContext(): {
  context: PanelBannerContext;
  banner: { readonly current: Snippet | null };
} {
  let current = $state.raw<{ banner: Snippet } | null>(null);
  // Effect teardowns read $state as it was before the current flush, so the
  // owner check uses a plain variable: a deactivated tab's late cleanup must
  // not clear the banner the newly active tab registered in the same flush.
  let owner: { banner: Snippet } | null = null;

  const context: PanelBannerContext = {
    register(banner: Snippet) {
      const entry = { banner };
      owner = entry;
      current = entry;
      return () => {
        if (owner !== entry) return;
        owner = null;
        current = null;
      };
    },
  };

  setContext(PANEL_BANNER_CONTEXT_KEY, context);

  return {
    context,
    banner: {
      get current() {
        return current?.banner ?? null;
      },
    },
  };
}

/** Get the panel banner context (null outside a panel). */
export function getPanelBannerContext(): PanelBannerContext | null {
  return getContext<PanelBannerContext>(PANEL_BANNER_CONTEXT_KEY) ?? null;
}
