import { SvelteMap } from 'svelte/reactivity';

/**
 * Browser tabs whose page can fill the screen itself (Intent OS without tab
 * windows), so the tab right-click menu can offer Full screen too.
 */
const pages = new SvelteMap<string, () => void>();

export function registerPageFullScreen(tabId: string, enter: () => void): () => void {
  pages.set(tabId, enter);
  return () => {
    if (pages.get(tabId) === enter) pages.delete(tabId);
  };
}

export function pageFullScreenFor(tabId: string): (() => void) | undefined {
  return pages.get(tabId);
}
