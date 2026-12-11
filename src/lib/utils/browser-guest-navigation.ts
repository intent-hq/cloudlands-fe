/**
 * A workspace guest's `browser.navigateTab` that the daemon refused (-32003,
 * `guestBrowserTabs: 1`): the URL is outside what guests may open in a
 * shared tab. The navigation saga rejects with this so the mirrored tab can
 * show the refusal inline instead of a toast.
 */
export class GuestNavigationRefusedError extends Error {
  constructor(readonly url: string) {
    super('browser.navigateTab refused for this guest');
    this.name = 'GuestNavigationRefusedError';
  }
}

export function isGuestNavigationRefused(error: unknown): error is GuestNavigationRefusedError {
  return error instanceof GuestNavigationRefusedError;
}
