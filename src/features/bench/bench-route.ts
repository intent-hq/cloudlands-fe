import { replaceState } from '$app/navigation';
import type { Page } from '@sveltejs/kit';

export function syncBenchRoute(page: Page, bench: boolean | undefined) {
  // Shallow replaceState updates browser history but keeps the original page.url.
  const url = new URL(window.location.href);
  if (bench === undefined || (url.searchParams.get('bench') === '1') === bench) return;
  if (bench) url.searchParams.set('bench', '1');
  else url.searchParams.delete('bench');
  replaceState(url, page.state);
}
