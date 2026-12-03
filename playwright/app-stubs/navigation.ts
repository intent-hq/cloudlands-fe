/**
 * Browser-safe stub for the SvelteKit `$app/navigation` module, used by the
 * Playwright CT build (playwright-ct.config.ts aliases `$app` here). The
 * vitest mocks in src/__mocks__/$app depend on `vi` and cannot run in the
 * CT browser bundle.
 */
import { onMount } from 'svelte';
import type { BeforeNavigate } from '@sveltejs/kit';

const beforeNavigateCallbacks = new Set<(navigation: BeforeNavigate) => void>();

/** Model arrival without invoking a router that would unmount the CT preview. */
export const goto = async (
  url: string | URL,
  options: { replaceState?: boolean; state?: App.PageState } = {},
): Promise<void> => {
  if (typeof window === 'undefined') return;
  const target = new URL(url, window.location.href);
  if (target.origin !== window.location.origin) {
    throw new Error('Component-test navigation must stay on the same origin');
  }
  let cancelled = false;
  const navigation = {
    from: { url: new URL(window.location.href), params: {}, route: { id: null } },
    to: { url: target, params: {}, route: { id: null } },
    type: 'goto',
    willUnload: false,
    complete: Promise.resolve(),
    cancel: () => {
      cancelled = true;
    },
  } as unknown as BeforeNavigate;
  for (const callback of [...beforeNavigateCallbacks]) callback(navigation);
  if (cancelled) return;
  const method = options.replaceState ? 'replaceState' : 'pushState';
  window.history[method](options.state ?? {}, '', target.href);
};
export const invalidate = async (): Promise<void> => {};
export const invalidateAll = async (): Promise<void> => {};
export const afterNavigate = (): void => {};
/** Registers for the mounted component's lifetime, like SvelteKit. */
export const beforeNavigate = (callback: (navigation: BeforeNavigate) => void): void => {
  onMount(() => {
    beforeNavigateCallbacks.add(callback);
    return () => beforeNavigateCallbacks.delete(callback);
  });
};
export const onNavigate = (): void => {};
export const preloadData = async (): Promise<void> => {};
export const preloadCode = async (): Promise<void> => {};
