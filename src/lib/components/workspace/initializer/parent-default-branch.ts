/**
 * "New workspace from this" starts from the repository's default branch, ahead of the branch
 * picker's saved or checked-out branch. The default applies once, when the parent's branch
 * list arrives; an explicit branch from a prefill or the user always wins.
 */
export interface ParentDefaultBranch {
  /** A prefill arrived: arm for a parent prefill without a branch; any other prefill cancels. */
  prefill(entry: { repoPath?: string; branch?: string; parent: boolean }): void;
  /** The user picked a branch. */
  cancel(): void;
  /** A branch list for `repoPath` arrived: the default to select, or null. Applies once. */
  take(repoPath: string, defaultBranch: string): string | null;
}

export function createParentDefaultBranch(): ParentDefaultBranch {
  let armedRepo: string | null = null;
  return {
    prefill({ repoPath, branch, parent }) {
      armedRepo = parent && repoPath && !branch ? repoPath : null;
    },
    cancel() {
      armedRepo = null;
    },
    take(repoPath, defaultBranch) {
      if (armedRepo !== repoPath || !defaultBranch) return null;
      armedRepo = null;
      return defaultBranch;
    },
  };
}
