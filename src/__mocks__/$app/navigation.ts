import { onMount } from 'svelte';
import { vi } from 'vitest';
import type { BeforeNavigate } from '@sveltejs/kit';

const beforeNavigateCallbacks = new Set<(navigation: BeforeNavigate) => void>();

// Every SvelteKit navigation helper has a default (src/test/app-navigation-mock.test.ts),
// so tests that spread this mock keep working when a component adopts one.
export const afterNavigate = vi.fn();
export const onNavigate = vi.fn();
export const disableScrollHandling = vi.fn();
export const pushState = vi.fn();
export const replaceState = vi.fn();
export const invalidate = vi.fn(async () => {});
export const invalidateAll = vi.fn(async () => {});
export const refreshAll = vi.fn(async () => {});
export const preloadCode = vi.fn(async () => {});
export const preloadData = vi.fn(async () => ({ type: 'loaded', status: 200, data: {} }));

/** Registers for the mounted component's lifetime, like SvelteKit. */
export const beforeNavigate = vi.fn((callback: (navigation: BeforeNavigate) => void) => {
  onMount(() => {
    beforeNavigateCallbacks.add(callback);
    return () => beforeNavigateCallbacks.delete(callback);
  });
});

/**
 * Like SvelteKit's `goto`, the window ends up on the route. Code that acts
 * once navigation lands (the workspace jump helper opens the tab only when
 * the window is on the target workspace) observes a real arrival.
 */
export const goto = vi.fn(
  async (url: string | URL, options: { replaceState?: boolean; state?: App.PageState } = {}) => {
    if (typeof window === 'undefined') return;
    const from = new URL(window.location.href);
    const to = new URL(String(url), from);
    let cancelled = false;
    const navigation = {
      from: { url: from, params: {}, route: { id: null } },
      to: { url: to, params: {}, route: { id: null } },
      type: 'goto',
      willUnload: false,
      complete: Promise.resolve(),
      cancel: () => {
        cancelled = true;
      },
    } as unknown as BeforeNavigate;
    for (const callback of [...beforeNavigateCallbacks]) callback(navigation);
    if (cancelled) return;
    window.history[options.replaceState ? 'replaceState' : 'pushState'](
      options.state ?? {},
      '',
      to.href,
    );
  },
);
