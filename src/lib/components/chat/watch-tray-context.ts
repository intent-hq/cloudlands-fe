import { getContext, setContext } from 'svelte';

/**
 * Provided by the composer watch tray. Watch items rendered inside it draw as full-width
 * list rows instead of pills, anchor their detail card to the tray, and report open
 * details so the tray stays open while one is showing.
 */
export interface WatchTrayContext {
  anchor: () => HTMLElement | null;
  detailOpenChange: (watchId: string, open: boolean) => void;
  /** Close the tray, e.g. after a row navigated to something in the transcript. */
  close: () => void;
}

/** A mouse resting this long on a category opens its list; passing over the tray does nothing. */
export const WATCH_TRAY_HOVER_OPEN_DELAY_MS = 300;
/** A list the pointer opened closes this long after the pointer leaves the tray. */
export const WATCH_TRAY_HOVER_CLOSE_GRACE_MS = 250;
/** While a list is open, a pointer heading up into it crosses other categories this fast. */
export const WATCH_TRAY_HOVER_AIM_MS = 120;

const key = Symbol('watch-tray');

export function provideWatchTray(context: WatchTrayContext): void {
  setContext(key, context);
}

export function useWatchTray(): WatchTrayContext | undefined {
  return getContext<WatchTrayContext | undefined>(key);
}
