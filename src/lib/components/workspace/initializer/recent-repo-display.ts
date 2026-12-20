import type { RepositoryTarget } from '$shared/types/repository-context';
import { parseGitLabProjectLink } from '$shared/utils/gitlab-resource-link';

/**
 * Pure helpers for rendering and filtering the RepoSelector "Recent" list.
 *
 * Local repos are keyed by their checkout path, so two clones of the same
 * GitHub repo share an "owner / name" label. These helpers lead with the
 * folder name for local entries and keep "owner/repo" as a dimmed suffix,
 * matching the repo trigger's `name (owner/repo)` format.
 */

export interface RecentRepoEntry {
  path: string;
  type: 'local' | 'github';
  name: string;
  owner?: string;
  githubUrl?: string;
  /** Null marks legacy workspace metadata without an observed forge URL. */
  repositoryIdentity?: RepositoryTarget | null;
}

/** A saved URL or explicit producer identity, never the selected forge or owner/name alone. */
export function getRecentRepoIdentity(
  repo: RecentRepoEntry,
  gitlabInstance?: string,
): RepositoryTarget | null {
  if (repo.repositoryIdentity === null) return null;
  if (repo.repositoryIdentity) {
    const { provider, instanceBaseUrl, projectPath } = repo.repositoryIdentity;
    const parsed = getRecentRepoIdentity(
      { ...repo, repositoryIdentity: undefined, githubUrl: `${instanceBaseUrl}/${projectPath}` },
      provider === 'gitlab' ? instanceBaseUrl : undefined,
    );
    return parsed?.provider === provider ? parsed : null;
  }
  const url = repo.githubUrl;
  if (!url) return null;
  const github =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  if (github && !github.slice(1).some((part) => part === '.' || part === '..'))
    return {
      provider: 'github',
      instanceBaseUrl: 'https://github.com',
      projectPath: `${github[1]}/${github[2]}`,
    };
  return gitlabInstance
    ? parseGitLabProjectLink(url.replace(/\.git\/?$/, ''), gitlabInstance)
    : null;
}

/** Where a known repo entry starts a workspace from: a local path, a Labs plain folder, or a forge. */
export type RecentRepoSource = 'local' | 'folder' | 'github' | 'gitlab';

export function getRecentRepoSource(
  repo: RecentRepoEntry & { plainFolder?: true },
  gitlabInstance?: string,
): RecentRepoSource {
  if (repo.type === 'local') return repo.plainFolder ? 'folder' : 'local';
  return getRecentRepoIdentity(repo, gitlabInstance)?.provider === 'gitlab' ? 'gitlab' : 'github';
}

export interface RecentRepoLabel {
  /** Dimmed "owner /" prefix, GitHub entries only */
  ownerPrefix?: string;
  /** Main label: folder name for local entries, repo name for GitHub entries */
  primary: string;
  /** Dimmed "(owner/repo)" suffix, local entries with a known GitHub origin */
  suffix?: string;
}

/** Last path segment of a repo path, tolerating both POSIX and Windows separators. */
export function getRepoFolderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Derive the Recent-list label parts for a repo entry.
 * GitHub entries keep the existing "owner / name" rendering.
 */
export function getRecentRepoLabel(repo: RecentRepoEntry): RecentRepoLabel {
  if (repo.type !== 'local') {
    return { ownerPrefix: repo.owner, primary: repo.name };
  }

  const folderName = getRepoFolderName(repo.path) || repo.name;
  const suffix = repo.owner ? `${repo.owner}/${repo.name}` : undefined;
  return { primary: folderName, suffix };
}

/**
 * Hover tooltip for a Recent-list entry: the full checkout path for local
 * entries, nothing for (path-less) GitHub entries.
 */
export function getRecentRepoTooltip(repo: RecentRepoEntry): string | undefined {
  return repo.type === 'local' && repo.path ? repo.path : undefined;
}

/**
 * Path segments owned by the daemon rather than the user: the legacy clone
 * directory and the repo cache (`<workspaces_root>/.repo-cache/<owner>/<repo>`,
 * docs/PROTOCOL.md). Repos living there are not copyable local repos.
 */
const DAEMON_MANAGED_PATH_SEGMENTS = ['/.clones/', '/.repo-cache/'];

/** Whether a repo path lives inside a daemon-managed directory. */
export function isDaemonManagedRepoPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  return DAEMON_MANAGED_PATH_SEGMENTS.some((segment) => normalized.includes(segment));
}

export interface WorkspaceCheckoutPaths {
  id?: string;
  repositoryPath?: string;
  worktreePath?: string;
  checkoutMode?: 'cow' | 'worktree' | 'direct';
  skipWorktree?: boolean;
  plainFolder?: boolean;
}

function normalizeCheckoutPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '');
}

function isParentNamedAfterWorkspaceId(path: string, workspaceId: string | undefined): boolean {
  if (!workspaceId) return false;
  const segments = normalizeCheckoutPath(path).split('/').filter(Boolean);
  return segments.length >= 2 && segments[segments.length - 2] === workspaceId;
}

/**
 * Whether `workspace.repositoryPath` is a daemon-owned standalone checkout
 * (e.g. a cache-hydrated `cow`/`direct` clone or an imported `direct` checkout
 * under `<workspaces_root>/<workspaceId>/<repo-slug>`) rather than a user-owned
 * local repository (`isNewRepo`, `skipWorktree`, plain folder, or linked
 * worktree source repo).
 */
export function isWorkspaceOwnedCheckout(workspace: WorkspaceCheckoutPaths): boolean {
  const { id, repositoryPath, worktreePath, checkoutMode, skipWorktree, plainFolder } = workspace;
  if (!repositoryPath || skipWorktree || plainFolder) return false;

  const sameAsWorktree =
    !!worktreePath && normalizeCheckoutPath(repositoryPath) === normalizeCheckoutPath(worktreePath);

  if (
    isParentNamedAfterWorkspaceId(repositoryPath, id) &&
    (checkoutMode === 'direct' || checkoutMode === 'cow' || sameAsWorktree)
  ) {
    return true;
  }

  if (checkoutMode === 'direct') return false;

  return sameAsWorktree;
}

/**
 * Whether `path` points at a daemon-managed cache/clone directory or any
 * workspace-owned standalone checkout (comparing normalized paths).
 */
export function isOwnedOrDaemonManagedRepoPath(
  path: string | undefined,
  workspaces: WorkspaceCheckoutPaths[],
): boolean {
  if (!path) return false;
  if (isDaemonManagedRepoPath(path)) return true;
  const normalized = normalizeCheckoutPath(path);
  for (const workspace of workspaces) {
    if (
      workspace.repositoryPath &&
      isWorkspaceOwnedCheckout(workspace) &&
      normalizeCheckoutPath(workspace.repositoryPath) === normalized
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Repository paths that are workspace-owned standalone checkouts (GitHub picks
 * or imported workspaces provisioned under the workspaces root) — there is no
 * separate user-local repo to copy from.
 */
export function getWorkspaceOwnedCheckoutPaths(workspaces: WorkspaceCheckoutPaths[]): Set<string> {
  const owned = new Set<string>();
  for (const workspace of workspaces) {
    if (workspace.repositoryPath && isWorkspaceOwnedCheckout(workspace)) {
      owned.add(workspace.repositoryPath);
    }
  }
  return owned;
}

export interface GitHubPickSelection {
  /** Current trigger value: `owner/repo` shorthand for GitHub picks, a path otherwise */
  selectedValue: string;
  selectedRepoType: 'local' | 'github' | 'new';
  /** GitHub URL captured when the user explicitly confirmed a GitHub repo */
  confirmedGithubUrl?: string;
}

/**
 * Bare `owner/repo` shorthand guard shared with the trigger label: exactly one
 * slash and nothing that could be a local path (leading `/`, backslashes, drive
 * letters).
 */
function getShorthandOwner(value: string): string | undefined {
  if (value.includes('\\') || value.includes(':') || value.startsWith('/')) return undefined;
  const match = /^([^/]+)\/[^/]+$/.exec(value);
  return match?.[1];
}

/**
 * GitHub owner login for the current selection when — and only when — the pick
 * is a GitHub repo, for the trigger avatar. Local repos (even with a known
 * GitHub origin), new repos, and the empty state resolve to `undefined`.
 *
 * Without a confirmed URL the value itself is parsed: a restored pick may be a
 * full GitHub URL (`RepoAndBranchPicker` passes `githubUrl` through as the
 * value) or the bare `owner/repo` shorthand.
 */
export function getGitHubPickOwner(
  selection: GitHubPickSelection,
  parseGitHubUrl: (input: string) => { owner: string } | null,
): string | undefined {
  const { selectedValue, selectedRepoType, confirmedGithubUrl } = selection;
  if (selectedRepoType !== 'github' || !selectedValue) return undefined;

  if (confirmedGithubUrl) {
    const owner = parseGitHubUrl(confirmedGithubUrl)?.owner;
    if (owner) return owner;
  }

  return parseGitHubUrl(selectedValue)?.owner ?? getShorthandOwner(selectedValue);
}

/** Whether a Recent-list entry matches the search term (folder name included). */
export function matchesRecentRepoSearch(repo: RecentRepoEntry, searchTerm: string): boolean {
  const search = searchTerm.trim().toLowerCase();
  if (search === '') return true;

  const candidates = [
    repo.name,
    repo.path,
    getRepoFolderName(repo.path),
    repo.owner,
    repo.owner ? `${repo.owner}/${repo.name}` : undefined,
  ];

  return candidates.some((candidate) => candidate?.toLowerCase().includes(search) ?? false);
}
