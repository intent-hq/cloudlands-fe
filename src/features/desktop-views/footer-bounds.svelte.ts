import { setContext } from 'svelte';

export function provideFooterBounds() {
  // Only the visible workspace owns the footer, even when other tabs stay mounted.
  type FooterBounds = () => { height: number; width: number };
  let benchFooter = $state<FooterBounds | undefined>();
  setContext('bench-footer-bounds', (bounds: FooterBounds) => {
    benchFooter = bounds;
    return () => {
      if (benchFooter === bounds) benchFooter = undefined;
    };
  });
  return () => benchFooter?.();
}
