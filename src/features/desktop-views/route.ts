import { replaceState } from '$app/navigation';
import type { Page } from '@sveltejs/kit';
import { routeForView, type DesktopViewId } from '$shared/desktop-views';

export function syncDesktopViewRoute(page: Page, id: DesktopViewId | undefined) {
  if (id === undefined) return;
  const url = new URL(window.location.href);
  const route = url.pathname + url.search + url.hash;
  const next = routeForView(route, id);
  if (next !== route) replaceState(next, page.state);
}
