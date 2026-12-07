export interface WorkspaceRootPathFields {
  worktreePath?: unknown;
  repositoryPath?: unknown;
  path?: unknown;
}

/**
 * Resolve a workspace's checkout root directory in canonical precedence
 * (`worktreePath` > `repositoryPath` > `path`), skipping empty or whitespace strings.
 */
export function resolveWorkspaceRootPath(
  workspace: WorkspaceRootPathFields | null | undefined,
): string | undefined {
  if (!workspace) return undefined;
  for (const candidate of [workspace.worktreePath, workspace.repositoryPath, workspace.path]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return undefined;
}
