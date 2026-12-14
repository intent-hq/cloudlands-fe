import { describe, it, expect } from 'vitest';
import {
  getGitHubPickOwner,
  getRecentRepoLabel,
  getRecentRepoIdentity,
  getRepoFolderName,
  getWorkspaceOwnedCheckoutPaths,
  isDaemonManagedRepoPath,
  matchesRecentRepoSearch,
  type GitHubPickSelection,
  type RecentRepoEntry,
} from '../recent-repo-display';

const localRepo = (path: string, overrides: Partial<RecentRepoEntry> = {}): RecentRepoEntry => ({
  path,
  type: 'local',
  name: 'monorepo',
  owner: 'intent-hq',
  ...overrides,
});

describe('getRepoFolderName', () => {
  it('returns the last POSIX path segment', () => {
    expect(getRepoFolderName('/Users/clem/code/intent')).toBe('intent');
  });

  it('returns the last Windows path segment', () => {
    expect(getRepoFolderName('C:\\Users\\clem\\code\\intent')).toBe('intent');
  });

  it('ignores trailing separators', () => {
    expect(getRepoFolderName('/Users/clem/code/intent/')).toBe('intent');
  });

  it('returns empty string for an empty path', () => {
    expect(getRepoFolderName('')).toBe('');
  });
});

describe('getRecentRepoLabel', () => {
  it('leads with the folder name and dims owner/repo for local repos', () => {
    expect(getRecentRepoLabel(localRepo('/Users/clem/code/intent'))).toEqual({
      primary: 'intent',
      suffix: 'intent-hq/monorepo',
    });
  });

  it('distinguishes two clones of the same GitHub repo', () => {
    const a = getRecentRepoLabel(localRepo('/Users/clem/code/intent'));
    const b = getRecentRepoLabel(localRepo('/Users/clem/code/monorepo-2'));
    expect(a.primary).toBe('intent');
    expect(b.primary).toBe('monorepo-2');
    expect(a.suffix).toBe(b.suffix);
  });

  it('shows only the folder name when owner is unknown', () => {
    expect(getRecentRepoLabel(localRepo('/Users/clem/code/intent', { owner: undefined }))).toEqual({
      primary: 'intent',
      suffix: undefined,
    });
  });

  it('falls back to the repo name when the path has no segments', () => {
    expect(getRecentRepoLabel(localRepo('', { owner: undefined })).primary).toBe('monorepo');
  });

  it('keeps the owner / name rendering for GitHub repos', () => {
    expect(
      getRecentRepoLabel({ path: '', type: 'github', name: 'monorepo', owner: 'intent-hq' }),
    ).toEqual({ ownerPrefix: 'intent-hq', primary: 'monorepo' });
  });
});

describe('matchesRecentRepoSearch', () => {
  const repo = localRepo('/Users/clem/code/intent');

  it('matches everything for an empty search', () => {
    expect(matchesRecentRepoSearch(repo, '')).toBe(true);
    expect(matchesRecentRepoSearch(repo, '   ')).toBe(true);
  });

  it('matches the folder name', () => {
    expect(matchesRecentRepoSearch(repo, 'intent')).toBe(true);
  });

  it('matches a folder name that differs from the repo name', () => {
    expect(matchesRecentRepoSearch(localRepo('/Users/clem/code/monorepo-2'), 'monorepo-2')).toBe(
      true,
    );
  });

  it('matches repo name, path, owner and owner/name', () => {
    expect(matchesRecentRepoSearch(repo, 'MONOREPO')).toBe(true);
    expect(matchesRecentRepoSearch(repo, '/code/')).toBe(true);
    expect(matchesRecentRepoSearch(repo, 'intent-hq')).toBe(true);
    expect(matchesRecentRepoSearch(repo, 'intent-hq/monorepo')).toBe(true);
  });

  it('does not match unrelated terms', () => {
    expect(matchesRecentRepoSearch(repo, 'zzz')).toBe(false);
  });
});

describe('isDaemonManagedRepoPath', () => {
  it('detects repo-cache checkouts', () => {
    expect(isDaemonManagedRepoPath('/Users/clem/Workspaces/.repo-cache/intent-hq/monorepo')).toBe(
      true,
    );
  });

  it('detects legacy clone checkouts', () => {
    expect(isDaemonManagedRepoPath('/Users/clem/Workspaces/.clones/monorepo')).toBe(true);
  });

  it('normalizes Windows separators', () => {
    expect(isDaemonManagedRepoPath('C:\\Workspaces\\.repo-cache\\intent-hq\\monorepo')).toBe(true);
  });

  it('leaves user-local repos alone', () => {
    expect(isDaemonManagedRepoPath('/Users/clem/code/monorepo')).toBe(false);
    expect(isDaemonManagedRepoPath('/Users/clem/code/repo-cache-tools')).toBe(false);
  });
});

describe('getGitHubPickOwner', () => {
  const parseGitHubUrl = (input: string) => {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(input.trim());
    return match ? { owner: match[1], repo: match[2] } : null;
  };
  const owner = (selection: GitHubPickSelection) => getGitHubPickOwner(selection, parseGitHubUrl);

  it('resolves the owner from a confirmed GitHub URL', () => {
    expect(
      owner({
        selectedValue: 'intent-hq/intent',
        selectedRepoType: 'github',
        confirmedGithubUrl: 'https://github.com/intent-hq/intent.git',
      }),
    ).toBe('intent-hq');
  });

  it('prefers the confirmed URL over the shorthand value', () => {
    expect(
      owner({
        selectedValue: 'stale-owner/intent',
        selectedRepoType: 'github',
        confirmedGithubUrl: 'https://github.com/intent-hq/intent',
      }),
    ).toBe('intent-hq');
  });

  it('falls back to the owner/repo shorthand for a restored GitHub pick', () => {
    expect(owner({ selectedValue: 'intent-hq/intent', selectedRepoType: 'github' })).toBe(
      'intent-hq',
    );
    expect(
      owner({
        selectedValue: 'intent-hq/intent',
        selectedRepoType: 'github',
        confirmedGithubUrl: '',
      }),
    ).toBe('intent-hq');
  });

  it('resolves the owner from a full GitHub URL value when nothing is confirmed', () => {
    expect(
      owner({ selectedValue: 'https://github.com/intent-hq/intent', selectedRepoType: 'github' }),
    ).toBe('intent-hq');
    expect(
      owner({
        selectedValue: 'https://github.com/intent-hq/intent.git',
        selectedRepoType: 'github',
        confirmedGithubUrl: '',
      }),
    ).toBe('intent-hq');
  });

  it('resolves the owner from an SSH value when the parser accepts it', () => {
    const parseSsh = (input: string) => {
      const match = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(input);
      return match ? { owner: match[1], repo: match[2] } : parseGitHubUrl(input);
    };
    expect(
      getGitHubPickOwner(
        { selectedValue: 'git@github.com:intent-hq/intent.git', selectedRepoType: 'github' },
        parseSsh,
      ),
    ).toBe('intent-hq');
  });

  it('returns nothing for a non-GitHub URL value', () => {
    expect(
      owner({ selectedValue: 'https://gitlab.com/intent-hq/intent', selectedRepoType: 'github' }),
    ).toBeUndefined();
  });

  it('ignores a local path even when a segment looks like an owner', () => {
    expect(owner({ selectedValue: 'intent-hq/intent', selectedRepoType: 'local' })).toBeUndefined();
    expect(
      owner({ selectedValue: '/Users/clem/code/intent-hq/intent', selectedRepoType: 'local' }),
    ).toBeUndefined();
  });

  it('ignores a stale confirmed URL once the pick is local', () => {
    expect(
      owner({
        selectedValue: '/Users/clem/code/intent',
        selectedRepoType: 'local',
        confirmedGithubUrl: 'https://github.com/intent-hq/intent',
      }),
    ).toBeUndefined();
  });

  it('never treats Windows or absolute paths as shorthand', () => {
    expect(
      owner({ selectedValue: 'C:\\code\\intent', selectedRepoType: 'github' }),
    ).toBeUndefined();
    expect(owner({ selectedValue: 'C:/intent', selectedRepoType: 'github' })).toBeUndefined();
    expect(
      owner({ selectedValue: '/intent-hq/intent', selectedRepoType: 'github' }),
    ).toBeUndefined();
    expect(owner({ selectedValue: 'a/b/c', selectedRepoType: 'github' })).toBeUndefined();
  });

  it('returns nothing for the empty and new-repo states', () => {
    expect(owner({ selectedValue: '', selectedRepoType: 'github' })).toBeUndefined();
    expect(
      owner({ selectedValue: '/Users/clem/code/new-repo', selectedRepoType: 'new' }),
    ).toBeUndefined();
  });
});

describe('getWorkspaceOwnedCheckoutPaths', () => {
  it('collects standalone checkouts where the repo is its own worktree', () => {
    const owned = getWorkspaceOwnedCheckoutPaths([
      { repositoryPath: '/ws/standalone', worktreePath: '/ws/standalone' },
      { repositoryPath: '/Users/clem/code/monorepo', worktreePath: '/ws/feature-branch' },
    ]);
    expect(owned).toEqual(new Set(['/ws/standalone']));
  });

  it('recognizes imported Direct checkouts both with and without worktreePath', () => {
    const owned = getWorkspaceOwnedCheckoutPaths([
      {
        id: 'ws-imported-legacy',
        repositoryPath: '/Users/clem/intent/workspaces/ws-imported-legacy/ios',
        checkoutMode: 'direct',
      },
      {
        id: 'ws-imported-new',
        repositoryPath: '/custom/worktrees/ws-imported-new/ios',
        worktreePath: '/custom/worktrees/ws-imported-new/ios',
        checkoutMode: 'direct',
      },
      {
        id: 'ws-cow',
        repositoryPath: '/Users/clem/intent/workspaces/ws-cow/app',
        worktreePath: '/Users/clem/intent/workspaces/ws-cow/app',
        checkoutMode: 'cow',
      },
    ]);
    expect(owned).toEqual(
      new Set([
        '/Users/clem/intent/workspaces/ws-imported-legacy/ios',
        '/custom/worktrees/ws-imported-new/ios',
        '/Users/clem/intent/workspaces/ws-cow/app',
      ]),
    );
  });

  it('does not classify user-owned Direct, skipWorktree, or plain-folder workspaces as owned', () => {
    const owned = getWorkspaceOwnedCheckoutPaths([
      {
        id: 'ws-new-repo',
        repositoryPath: '/Users/clem/code/my-new-app',
        worktreePath: '/Users/clem/code/my-new-app',
        checkoutMode: 'direct',
      },
      {
        id: 'ws-direct-user',
        repositoryPath: '/Users/clem/code/existing-app',
        worktreePath: '/Users/clem/code/existing-app',
        skipWorktree: true,
      },
      {
        id: 'ws-plain',
        repositoryPath: '/Users/clem/notes/ws-plain/folder',
        plainFolder: true,
      },
      {
        id: 'code',
        repositoryPath: '/Users/clem/code/monorepo',
        worktreePath: '/Users/clem/intent/workspaces/code/monorepo',
        checkoutMode: 'worktree',
      },
      {
        id: 'ws-cow-legacy',
        repositoryPath: '/Users/clem/code/my-cow-repo',
        worktreePath: '/Users/clem/intent/workspaces/ws-cow-legacy/my-cow-repo',
        checkoutMode: 'cow',
      },
    ]);
    expect(owned).toEqual(new Set());
  });

  it('ignores workspaces missing either path when not a daemon-owned Direct checkout', () => {
    expect(
      getWorkspaceOwnedCheckoutPaths([
        { repositoryPath: '/ws/only-repo' },
        { worktreePath: '/ws/only-worktree' },
        {},
      ]),
    ).toEqual(new Set());
  });

  it('returns an empty set for no workspaces', () => {
    expect(getWorkspaceOwnedCheckoutPaths([])).toEqual(new Set());
  });
});

describe('recent repository forge identity', () => {
  const entry = (githubUrl?: string): RecentRepoEntry => ({
    path: 'team/app',
    type: 'github',
    name: 'app',
    owner: 'team',
    githubUrl,
  });

  it('uses a saved canonical GitHub URL instead of the currently configured forge', () => {
    expect(
      getRecentRepoIdentity(entry('https://github.com/team/app.git'), 'https://gitlab.com'),
    ).toEqual({
      provider: 'github',
      instanceBaseUrl: 'https://github.com',
      projectPath: 'team/app',
    });
  });

  it('preserves a configured GitLab port, prefix and subgroup', () => {
    expect(
      getRecentRepoIdentity(
        entry('https://git.example.test:8443/Forge/Team/Sub/App'),
        'https://git.example.test:8443/Forge',
      ),
    ).toEqual({
      provider: 'gitlab',
      instanceBaseUrl: 'https://git.example.test:8443/Forge',
      projectPath: 'Team/Sub/App',
    });
  });

  it.each([
    undefined,
    'https://unconfigured.test/team/app',
    'https://git.example.test:8443/forge/team/app',
    'https://git.example.test:8443/Other/team/app',
    'https://github.com/team/../app',
    'https://github.com@unconfigured.test/team/app',
  ])('does not invent a forge from owner/name or an unqualified URL: %s', (url) => {
    expect(getRecentRepoIdentity(entry(url), 'https://git.example.test:8443/Forge')).toBeNull();
  });

  it('withholds a badge for the legacy synthetic GitHub projection after persistence', () => {
    const legacy = JSON.parse(
      JSON.stringify({ ...entry('https://github.com/team/app'), repositoryIdentity: null }),
    );
    expect(getRecentRepoIdentity(legacy)).toBeNull();
  });
});
