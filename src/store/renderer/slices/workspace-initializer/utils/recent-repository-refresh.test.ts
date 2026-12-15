import { describe, expect, it } from 'vitest';
import type { Workspace } from '$shared/types';
import type { KnownRepo } from '$shared/types/known-repo';
import type { RepositoryTarget } from '$shared/types/repository-context';
import {
  aggregateRecentRepositories,
  knownRepositoryOrigins,
  recentRepositoryOriginPaths,
} from './recent-repository-refresh';

const wsId = (id: string) => id as Workspace['id'];

const ownedCheckout = (overrides: Partial<Workspace> = {}) =>
  ({
    id: 'ws-owned',
    repositoryPath: '/workspaces/gamma',
    worktreePath: '/workspaces/gamma',
    repositoryName: 'gamma',
    repositoryOwner: 'octo',
    lastActivity: '2026-02-01T00:00:00Z',
    updatedAt: '2026-02-01T00:00:00Z',
    ...overrides,
  }) as Workspace;

const localCopy = {
  ...ownedCheckout({ id: wsId('ws-local'), repositoryPath: '/src/local', repositoryName: 'local' }),
  worktreePath: '/worktrees/local',
};

/** `localCopy` with overrides, typed through `ownedCheckout`'s cast. */
const localCheckout = (overrides: Record<string, unknown>) =>
  ownedCheckout({ ...localCopy, ...overrides } as Partial<Workspace>);

describe('recentRepositoryOriginPaths', () => {
  it('bounds probes to local, non-daemon-managed repository paths', () => {
    const remote = ownedCheckout({
      id: wsId('ws-remote'),
      repositoryPath: '/remote/repo',
      worktreePath: '/remote/worktree',
      isRemote: true,
    });
    const registry = [
      { path: '/registry/local', name: 'local' },
      { path: '/workspaces/.repo-cache/octo/managed', name: 'managed' },
      { path: 'octo/known', name: 'known', githubUrl: 'https://github.com/octo/known' },
    ] as KnownRepo[];

    const unknownOrigin = localCheckout({
      id: 'ws-plain',
      repositoryPath: '/src/plain',
      repositoryOwner: undefined,
    });

    expect(recentRepositoryOriginPaths([remote, unknownOrigin], registry)).toEqual([
      '/src/plain',
      '/registry/local',
    ]);
  });

  it('still probes a path whose rows disagree on, or lack, the owner and repo', () => {
    const moved = localCheckout({ id: 'ws-moved', repositoryOwner: 'other' });
    const unnamed = localCheckout({ id: 'ws-unnamed', repositoryOwner: undefined });

    expect(recentRepositoryOriginPaths([localCopy, moved], [])).toEqual(['/src/local']);
    expect(recentRepositoryOriginPaths([localCopy, unnamed], [])).toEqual(['/src/local']);
    expect(knownRepositoryOrigins([localCopy, moved]).has('/src/local')).toBe(false);
    expect(knownRepositoryOrigins([localCopy, unnamed]).has('/src/local')).toBe(false);
  });

  it('does not probe a path whose workspace row already names its GitHub owner and repo', () => {
    expect(recentRepositoryOriginPaths([localCopy], [])).toEqual([]);
    expect(knownRepositoryOrigins([localCopy]).get('/src/local')).toEqual({
      provider: 'github',
      instanceBaseUrl: 'https://github.com',
      projectPath: 'octo/local',
    });
  });
});

describe('aggregateRecentRepositories', () => {
  it('surfaces owned checkouts as forge picks and user sources as local copies', () => {
    expect(
      aggregateRecentRepositories([], [ownedCheckout(), localCopy], [], new Map()),
    ).toMatchObject([
      { path: 'octo/gamma', type: 'github', owner: 'octo', name: 'gamma' },
      { path: '/src/local', type: 'local', name: 'local' },
    ]);
  });

  it('excludes legacy imported Direct checkouts from local suggestions while keeping user-owned Direct repos', () => {
    const importedLegacy = ownedCheckout({
      id: wsId('ws-imported'),
      repositoryPath: '/Users/me/intent/workspaces/ws-imported/ios',
      worktreePath: undefined,
      checkoutMode: 'direct',
      repositoryOwner: 'intent-hq',
      repositoryName: 'ios',
      updatedAt: '2026-02-03T00:00:00Z',
    });
    const userNewRepo = ownedCheckout({
      id: wsId('ws-user-direct'),
      repositoryPath: '/Users/me/code/my-app',
      worktreePath: '/Users/me/code/my-app',
      checkoutMode: 'direct',
      repositoryOwner: undefined,
      repositoryName: 'my-app',
      updatedAt: '2026-02-02T00:00:00Z',
    });
    expect(
      aggregateRecentRepositories(
        [{ path: '/Users/me/intent/workspaces/ws-imported/ios', type: 'local', name: 'ios' }],
        [importedLegacy, userNewRepo],
        [],
        new Map(),
      ),
    ).toMatchObject([
      { path: 'intent-hq/ios', type: 'github', owner: 'intent-hq', name: 'ios' },
      { path: '/Users/me/code/my-app', type: 'local', name: 'my-app' },
    ]);
  });

  it('uses an observed GitLab origin as the owned checkout identity', () => {
    const identity: RepositoryTarget = {
      provider: 'gitlab',
      instanceBaseUrl: 'https://git.example.test:8443/Forge',
      projectPath: 'Team/Sub/Actual',
    };

    expect(
      aggregateRecentRepositories(
        [],
        [ownedCheckout()],
        [],
        new Map([['/workspaces/gamma', identity]]),
        identity.instanceBaseUrl,
      ),
    ).toEqual([
      {
        path: 'https://git.example.test:8443/Forge/Team/Sub/Actual',
        type: 'github',
        githubUrl: 'https://git.example.test:8443/Forge/Team/Sub/Actual',
        name: 'gamma',
        owner: 'octo',
        repositoryIdentity: identity,
        lastUsedAt: '2026-02-01T00:00:00.000Z',
      },
    ]);
  });

  it('deduplicates registry and workspace identities and orders sources by recency', () => {
    const registry = [
      {
        path: 'Octo/Gamma',
        name: 'Gamma',
        owner: 'Octo',
        githubUrl: 'https://github.com/Octo/Gamma',
        lastUsedAt: '2026-01-15T00:00:00Z',
      },
      {
        path: 'octo/beta',
        name: 'beta',
        owner: 'octo',
        githubUrl: 'https://github.com/octo/beta',
        lastUsedAt: '2026-01-01T00:00:00Z',
      },
    ] as KnownRepo[];
    const result = aggregateRecentRepositories(
      [
        {
          path: 'octo/omega',
          type: 'github',
          githubUrl: 'https://github.com/octo/omega',
          name: 'omega',
          owner: 'octo',
        },
      ],
      [ownedCheckout()],
      registry,
      new Map(),
    );

    expect(result.map((repo) => repo.path)).toEqual(['octo/gamma', 'octo/beta', 'octo/omega']);
    expect(result.filter((repo) => repo.name.toLowerCase() === 'gamma')).toHaveLength(1);
    expect(result[0]).toMatchObject({
      githubUrl: 'https://github.com/Octo/Gamma',
      repositoryIdentity: {
        provider: 'github',
        instanceBaseUrl: 'https://github.com',
        projectPath: 'Octo/Gamma',
      },
    });
  });

  it('excludes daemon-managed and workspace-owned paths from local history', () => {
    const result = aggregateRecentRepositories(
      [
        { path: '/workspaces/gamma', type: 'local', name: 'owned' },
        { path: '/workspaces/.repo-cache/octo/managed', type: 'local', name: 'managed' },
        { path: '/saved', type: 'local', name: 'saved' },
      ],
      [ownedCheckout()],
      [],
      new Map(),
    );

    expect(result.map((repo) => repo.path)).toEqual(['octo/gamma', '/saved']);
  });
});
