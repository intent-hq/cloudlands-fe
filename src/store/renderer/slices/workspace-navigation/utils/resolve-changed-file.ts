import { reconcileGitStatusChanges } from '$features/file-tracking/git-status-reconciliation';
import {
  ChangeStage,
  type FileChangeStatus,
  type TrackedChange,
} from '$features/file-tracking/types';
import type { GitRootRow } from '$features/git-roots/git-roots-service';
import { GitFileStatus, type FileStatus } from '$shared/types';

export interface BranchNumstatEntry {
  filePath: string;
  additions: number;
  deletions: number;
}

export interface ResolvedDiffTarget {
  change: TrackedChange;
  filePath: string;
  branchBaseRef?: string;
  branchBaseCommitSha?: string;
  gitRootId?: string;
  gitRootPath?: string;
}

export interface SecondaryGitRootMatch {
  root: GitRootRow;
  relativePath: string;
  absolutePath: string;
}

const WINDOWS_DRIVE_PATTERN = /^[a-z]:\//i;

function normalizeSlashes(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function normalizeDriveCase(path: string): string {
  return WINDOWS_DRIVE_PATTERN.test(path) ? path[0].toLowerCase() + path.slice(1) : path;
}

function isAbsoluteSlashPath(path: string): boolean {
  return path.startsWith('/') || WINDOWS_DRIVE_PATTERN.test(path);
}

function normalizeRelativePath(raw: string): string | null {
  const segments = normalizeSlashes(raw)
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) return null;
  return segments.join('/');
}

function stripTrailingSlashes(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function relativizeAgainstRoot(absPath: string, root: string): string | null {
  const normRoot = stripTrailingSlashes(normalizeSlashes(root));
  if (!normRoot) return null;
  const cmpPath = normalizeDriveCase(absPath);
  const cmpRoot = normalizeDriveCase(normRoot);
  const prefix = cmpRoot === '/' ? '/' : `${cmpRoot}/`;
  if (!cmpPath.startsWith(prefix)) return null;
  return normalizeRelativePath(absPath.slice(prefix.length));
}

export function normalizeWorkspaceFilePath(
  rawPath: string,
  workspaceRoot?: string | null,
): string | null {
  if (!rawPath || !rawPath.trim()) return null;
  const slashPath = normalizeSlashes(rawPath);
  if (slashPath === '~' || slashPath.startsWith('~/')) return null;
  if (isAbsoluteSlashPath(slashPath)) {
    return workspaceRoot ? relativizeAgainstRoot(slashPath, workspaceRoot) : null;
  }
  return normalizeRelativePath(slashPath);
}

export function matchSecondaryGitRoot(
  rawPath: string,
  workspaceRoot: string | null | undefined,
  gitRoots: readonly GitRootRow[],
): SecondaryGitRootMatch | null {
  if (!rawPath || !rawPath.trim() || gitRoots.length === 0) return null;
  const slashPath = normalizeSlashes(rawPath);
  if (slashPath === '~' || slashPath.startsWith('~/')) return null;

  let absolutePath: string;
  if (isAbsoluteSlashPath(slashPath)) {
    absolutePath = slashPath;
  } else {
    if (!workspaceRoot) return null;
    const relative = normalizeRelativePath(slashPath);
    if (!relative) return null;
    absolutePath = `${stripTrailingSlashes(normalizeSlashes(workspaceRoot))}/${relative}`;
  }

  let best: SecondaryGitRootMatch | null = null;
  let bestRootLength = -1;
  for (const root of gitRoots) {
    if (!root.path) continue;
    const normRoot = stripTrailingSlashes(normalizeSlashes(root.path));
    const relativePath = relativizeAgainstRoot(absolutePath, normRoot);
    if (!relativePath) continue;
    if (normRoot.length > bestRootLength) {
      bestRootLength = normRoot.length;
      best = {
        root,
        relativePath,
        absolutePath: `${stripTrailingSlashes(root.path)}/${relativePath}`,
      };
    }
  }
  return best;
}

function statusFromGitChar(status: GitFileStatus): FileChangeStatus {
  switch (status) {
    case GitFileStatus.Added:
    case GitFileStatus.Copied:
    case GitFileStatus.Untracked:
      return 'added';
    case GitFileStatus.Deleted:
      return 'deleted';
    case GitFileStatus.Renamed:
      return 'renamed';
    default:
      return 'modified';
  }
}

export function findWorkingTreeChange(
  relativePath: string,
  statusFiles: readonly FileStatus[] | null | undefined,
  trackedChanges: readonly TrackedChange[],
): TrackedChange | null {
  if (statusFiles != null) {
    const matches = statusFiles.filter((file) => normalizeRelativePath(file.path) === relativePath);
    if (matches.length === 0) return null;
    const chosen = matches.find((file) => !file.staged) ?? matches[0];
    return reconcileGitStatusChanges([chosen], [...trackedChanges])[0] ?? null;
  }

  const active = trackedChanges.filter(
    (change) =>
      (change.stage === ChangeStage.Unstaged || change.stage === ChangeStage.Staged) &&
      normalizeRelativePath(change.relativePath || change.file) === relativePath,
  );
  if (active.length === 0) return null;
  return active.find((change) => change.stage === ChangeStage.Unstaged) ?? active[0];
}

export function findSecondaryRootWorkingChange(
  root: GitRootRow,
  relativePath: string,
  absolutePath: string,
  statusFiles: readonly FileStatus[] | null | undefined,
): ResolvedDiffTarget | null {
  if (!statusFiles?.length) return null;
  const matches = statusFiles.filter(
    (file) =>
      normalizeRelativePath(file.path) === relativePath &&
      !(file.status === GitFileStatus.Untracked && !file.staged && file.mode !== '160000'),
  );
  if (matches.length === 0) return null;
  const file = matches.find((entry) => !entry.staged) ?? matches[0];
  const stage = file.staged ? ChangeStage.Staged : ChangeStage.Unstaged;
  const change: TrackedChange = {
    id: `root-${root.id}-${file.staged ? 'staged' : 'unstaged'}-${file.path}`,
    file: absolutePath,
    relativePath: file.path,
    status: statusFromGitChar(file.status),
    stage,
    stats: { additions: 0, deletions: 0 },
    attribution: { manual: true, timestamp: Date.now() },
    ...(file.mode === '160000'
      ? {
          gitlink: {
            mode: file.mode,
            ...(file.oldSha !== undefined ? { oldSha: file.oldSha } : {}),
            ...(file.newSha !== undefined ? { newSha: file.newSha } : {}),
          },
        }
      : {}),
  };
  return {
    change,
    filePath: absolutePath,
    gitRootId: root.id,
    gitRootPath: root.path,
  };
}

export function buildBranchDiffTarget(
  relativePath: string,
  numstatEntries: readonly BranchNumstatEntry[],
  base: { baseRef?: string | null; baseCommitSha?: string | null },
): ResolvedDiffTarget | null {
  const branchBaseRef = base.baseRef || undefined;
  const branchBaseCommitSha = base.baseCommitSha || undefined;
  if (!branchBaseRef && !branchBaseCommitSha) return null;

  const entry = numstatEntries.find(
    (item) =>
      typeof item?.filePath === 'string' && normalizeRelativePath(item.filePath) === relativePath,
  );
  if (!entry) return null;

  return {
    filePath: relativePath,
    branchBaseRef,
    branchBaseCommitSha,
    change: {
      id: `branch-diff:${relativePath}`,
      file: relativePath,
      relativePath,
      status: 'modified',
      stage: ChangeStage.Committed,
      stats: {
        additions: Number.isFinite(entry.additions) ? entry.additions : 0,
        deletions: Number.isFinite(entry.deletions) ? entry.deletions : 0,
      },
      attribution: { manual: false, timestamp: Date.now() },
    },
  };
}
