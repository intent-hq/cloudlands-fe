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

const key = Symbol('watch-tray');

export function provideWatchTray(context: WatchTrayContext): void {
  setContext(key, context);
}

export function useWatchTray(): WatchTrayContext | undefined {
  return getContext<WatchTrayContext | undefined>(key);
}
