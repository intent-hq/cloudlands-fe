import type { PanelBannerContext } from '../../panel-banner-context.svelte';

/** The surrounding Panel's banner context, so tests can register banners themselves. */
export const contextRef: { current: PanelBannerContext | null } = { current: null };
