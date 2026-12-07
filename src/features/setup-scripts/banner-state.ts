import { normalizePath } from '$lib/utils/path-utils';

// i18n-ignore (daemon setting path, not user-facing)
export const SETUP_SCRIPT_BANNER_SETTINGS_PATH = 'setupScriptBanner.state';

export type SetupScriptBannerBag = Record<string, unknown>;

export interface SetupScriptBannerTarget {
  repositoryPath?: string;
  worktreePath?: string;
  path?: string;
}

/**
 * Canonical repo/folder key for a workspace's setup-script banner dismissal.
 * Prefers `repositoryPath` so all worktrees of a repo (and plain-folder
 * workspaces, which store the folder path in `repositoryPath`) share one entry.
 * Falls back to `worktreePath` or `path` when `repositoryPath` is absent.
 */
export function setupScriptBannerTargetKey(
  workspace: SetupScriptBannerTarget | null | undefined,
): string | null {
  const raw =
    workspace?.repositoryPath?.trim() || workspace?.worktreePath?.trim() || workspace?.path?.trim();
  if (!raw) return null;
  const normalized = normalizePath(raw);
  return normalized || null;
}

/** Parse `dismissedByRepoPath` from a daemon `setupScriptBanner.state` bag. */
export function readDismissedSetupScriptBannerRepoPaths(value: unknown): Record<string, true> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const raw = (value as SetupScriptBannerBag).dismissedByRepoPath;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, true> = {};
  for (const [key, dismissed] of Object.entries(raw)) {
    if (dismissed !== true) continue;
    const trimmed = key.trim();
    if (!trimmed) continue;
    const normalized = normalizePath(trimmed);
    if (normalized) result[normalized] = true;
  }
  return result;
}

/** Return a new bag with `repoPath` recorded as dismissed, preserving unknown keys. */
export function withDismissedSetupScriptBannerRepoPath(
  bag: SetupScriptBannerBag,
  repoPath: string,
): SetupScriptBannerBag {
  const trimmed = repoPath.trim();
  const dismissedByRepoPath = readDismissedSetupScriptBannerRepoPaths(bag);
  if (trimmed) {
    const normalized = normalizePath(trimmed);
    if (normalized) dismissedByRepoPath[normalized] = true;
  }
  return {
    ...bag,
    dismissedByRepoPath,
  };
}
