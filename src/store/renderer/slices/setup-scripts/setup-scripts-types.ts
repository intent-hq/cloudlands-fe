/**
 * Setup Scripts Types
 *
 * Safe to import from any process (renderer, main, shared, preload).
 */

export type SetupScriptsState = {
  /** Whether the daemon's `setupScriptBanner.state` has settled for this connection. */
  bannerStateHydrated: boolean;
  /** Daemon-persisted repo/folder keys (normalized paths) where the banner is dismissed. */
  bannerDismissedByRepoPath: Record<string, true>;
  /** Optimistic / session-fallback dismissed repo/folder keys (normalized paths). */
  bannerDismissedLocallyByRepoPath: Record<string, true>;
  /** Session-only fallback for workspaces without a repo or folder path. */
  bannerDismissedByWorkspaceId: Record<string, true>;
};
