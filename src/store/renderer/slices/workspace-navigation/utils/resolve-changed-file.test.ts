import { describe, expect, it } from 'vitest';
import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import type { GitRootRow } from '$features/git-roots/git-roots-service';
import { GitFileStatus, type FileStatus } from '$shared/types';
import {
  buildBranchDiffTarget,
  findSecondaryRootWorkingChange,
  findWorkingTreeChange,
  matchSecondaryGitRoot,
  normalizeWorkspaceFilePath,
} from './resolve-changed-file';

describe('normalizeWorkspaceFilePath', () => {
  it('normalizes relative paths, slashes, and leading dot segments', () => {
    expect(normalizeWorkspaceFilePath('src/a.ts', '/repo/ws')).toBe('src/a.ts');
    expect(normalizeWorkspaceFilePath('./src/a.ts', '/repo/ws')).toBe('src/a.ts');
    expect(normalizeWorkspaceFilePath('././src//nested\\a.ts', '/repo/ws')).toBe('src/nested/a.ts');
  });

  it('relativizes absolute paths inside the workspace root', () => {
    expect(normalizeWorkspaceFilePath('/repo/ws/src/a.ts', '/repo/ws')).toBe('src/a.ts');
    expect(normalizeWorkspaceFilePath('/repo/ws/src/a.ts', '/repo/ws/')).toBe('src/a.ts');
    expect(normalizeWorkspaceFilePath('C:\\repo\\ws\\src\\a.ts', 'c:/repo/ws')).toBe('src/a.ts');
  });

  it('rejects paths outside the workspace root, traversal, home paths, and empty paths', () => {
    expect(normalizeWorkspaceFilePath('/other/repo/src/a.ts', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('/repo/ws-other/src/a.ts', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('/repo/ws', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('~/src/a.ts', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('../secret.ts', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('src/../secret.ts', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('', '/repo/ws')).toBeNull();
    expect(normalizeWorkspaceFilePath('   ', '/repo/ws')).toBeNull();
  });
});

describe('matchSecondaryGitRoot', () => {
  const makeRoot = (id: string, path: string): GitRootRow => ({
    id,
    workspaceId: 'ws-1',
    path,
    source: 'auto',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  });

  it('matches workspace-relative and absolute paths under a secondary root', () => {
    const feRoot = makeRoot('root-fe', '/repo/ws/packages/cloudlands-fe');
    expect(
      matchSecondaryGitRoot('packages/cloudlands-fe/src/app.ts', '/repo/ws', [feRoot]),
    ).toEqual({
      root: feRoot,
      relativePath: 'src/app.ts',
      absolutePath: '/repo/ws/packages/cloudlands-fe/src/app.ts',
    });
    expect(
      matchSecondaryGitRoot('/repo/ws/packages/cloudlands-fe/src/app.ts', '/repo/ws', [feRoot]),
    ).toEqual({
      root: feRoot,
      relativePath: 'src/app.ts',
      absolutePath: '/repo/ws/packages/cloudlands-fe/src/app.ts',
    });
  });

  it('picks the deepest nested secondary root when roots overlap', () => {
    const parent = makeRoot('root-parent', '/repo/ws/packages');
    const nested = makeRoot('root-nested', '/repo/ws/packages/cloudlands-fe');
    const match = matchSecondaryGitRoot('packages/cloudlands-fe/src/a.ts', '/repo/ws', [
      parent,
      nested,
    ]);
    expect(match?.root.id).toBe('root-nested');
    expect(match?.relativePath).toBe('src/a.ts');
  });

  it('returns null for the root directory itself or files outside secondary roots', () => {
    const feRoot = makeRoot('root-fe', '/repo/ws/packages/cloudlands-fe');
    expect(matchSecondaryGitRoot('packages/cloudlands-fe', '/repo/ws', [feRoot])).toBeNull();
    expect(
      matchSecondaryGitRoot('packages/cloudlands-fe-extra/a.ts', '/repo/ws', [feRoot]),
    ).toBeNull();
    expect(matchSecondaryGitRoot('docs/readme.md', '/repo/ws', [feRoot])).toBeNull();
  });
});

describe('findWorkingTreeChange', () => {
  const unstagedStatus: FileStatus = {
    path: 'src/a.ts',
    status: GitFileStatus.Modified,
    staged: false,
  };
  const stagedStatus: FileStatus = {
    path: 'src/a.ts',
    status: GitFileStatus.Modified,
    staged: true,
  };
  const trackedUnstaged: TrackedChange = {
    id: 'tracked-1',
    file: 'src/a.ts',
    relativePath: 'src/a.ts',
    stage: ChangeStage.Unstaged,
    status: 'modified',
    stats: { additions: 5, deletions: 2 },
    attribution: { timestamp: 100 },
  };

  it('matches live git status and enriches with tracked attribution', () => {
    const match = findWorkingTreeChange('src/a.ts', [unstagedStatus], [trackedUnstaged]);
    expect(match).toMatchObject({
      id: 'tracked-1',
      relativePath: 'src/a.ts',
      stage: ChangeStage.Unstaged,
      stats: { additions: 5, deletions: 2 },
    });
  });

  it('prefers unstaged over staged when both exist for the same file', () => {
    const match = findWorkingTreeChange('src/a.ts', [stagedStatus, unstagedStatus], []);
    expect(match?.stage).toBe(ChangeStage.Unstaged);
  });

  it('matches staged-only files when no unstaged change exists', () => {
    const match = findWorkingTreeChange('src/a.ts', [stagedStatus], []);
    expect(match?.stage).toBe(ChangeStage.Staged);
  });

  it('does not fall back to stale Redux changes when live status is an authoritative empty list', () => {
    expect(findWorkingTreeChange('src/a.ts', [], [trackedUnstaged])).toBeNull();
  });

  it('falls back to Redux working-tree changes when live status is unavailable', () => {
    const trackedStaged: TrackedChange = {
      ...trackedUnstaged,
      id: 'tracked-staged',
      stage: ChangeStage.Staged,
    };
    const match = findWorkingTreeChange('src/a.ts', null, [trackedStaged, trackedUnstaged]);
    expect(match?.id).toBe('tracked-1');
    expect(match?.stage).toBe(ChangeStage.Unstaged);
  });

  it('requires exact normalized path match rather than loose suffix matching', () => {
    const otherFile: FileStatus = {
      path: 'other/a.ts',
      status: GitFileStatus.Modified,
      staged: false,
    };
    expect(findWorkingTreeChange('a.ts', [otherFile], [])).toBeNull();
    expect(findWorkingTreeChange('nested/other/a.ts', [otherFile], [])).toBeNull();
  });
});

describe('findSecondaryRootWorkingChange', () => {
  const root: GitRootRow = {
    id: 'root-fe',
    workspaceId: 'ws-1',
    path: '/repo/ws/packages/cloudlands-fe',
    source: 'auto',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  it('builds a root-scoped change preferring unstaged over staged', () => {
    const result = findSecondaryRootWorkingChange(
      root,
      'src/a.ts',
      '/repo/ws/packages/cloudlands-fe/src/a.ts',
      [
        { path: 'src/a.ts', status: GitFileStatus.Modified, staged: true },
        { path: 'src/a.ts', status: GitFileStatus.Modified, staged: false },
      ],
    );
    expect(result).toMatchObject({
      gitRootId: 'root-fe',
      gitRootPath: '/repo/ws/packages/cloudlands-fe',
      filePath: '/repo/ws/packages/cloudlands-fe/src/a.ts',
      change: {
        file: '/repo/ws/packages/cloudlands-fe/src/a.ts',
        relativePath: 'src/a.ts',
        stage: ChangeStage.Unstaged,
        status: 'modified',
      },
    });
  });

  it('skips untracked non-gitlink files in secondary roots', () => {
    expect(
      findSecondaryRootWorkingChange(
        root,
        'src/new.ts',
        '/repo/ws/packages/cloudlands-fe/src/new.ts',
        [{ path: 'src/new.ts', status: GitFileStatus.Untracked, staged: false }],
      ),
    ).toBeNull();
  });
});

describe('buildBranchDiffTarget', () => {
  it('returns a committed branch-base diff target when numstat contains the file', () => {
    const target = buildBranchDiffTarget(
      'src/a.ts',
      [{ filePath: 'src/a.ts', additions: 12, deletions: 4 }],
      { baseRef: 'main', baseCommitSha: 'abc123' },
    );
    expect(target).toMatchObject({
      filePath: 'src/a.ts',
      branchBaseRef: 'main',
      branchBaseCommitSha: 'abc123',
      change: {
        file: 'src/a.ts',
        relativePath: 'src/a.ts',
        stage: ChangeStage.Committed,
        status: 'modified',
        stats: { additions: 12, deletions: 4 },
      },
    });
    expect(target?.change.commitHash).toBeUndefined();
  });

  it('accepts zero-line numstat entries for empty added or renamed files', () => {
    const target = buildBranchDiffTarget(
      'src/empty.ts',
      [{ filePath: 'src/empty.ts', additions: 0, deletions: 0 }],
      { baseRef: 'main' },
    );
    expect(target?.filePath).toBe('src/empty.ts');
  });

  it('returns null when numstat does not contain the file or base info is absent', () => {
    expect(buildBranchDiffTarget('src/a.ts', [], { baseRef: 'main' })).toBeNull();
    expect(
      buildBranchDiffTarget(
        'src/a.ts',
        [{ filePath: 'src/other.ts', additions: 1, deletions: 0 }],
        { baseRef: 'main' },
      ),
    ).toBeNull();
    expect(
      buildBranchDiffTarget('src/a.ts', [{ filePath: 'src/a.ts', additions: 1, deletions: 0 }], {}),
    ).toBeNull();
  });
});
