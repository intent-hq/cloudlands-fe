import { describe, expect, it } from 'vitest';
import { resolveWorkspaceRootPath } from './workspace-root-path';

describe('resolveWorkspaceRootPath', () => {
  it('prefers worktreePath over repositoryPath and path', () => {
    expect(
      resolveWorkspaceRootPath({
        worktreePath: '/wt/ws-1',
        repositoryPath: '/repo/ws-1',
        path: '/legacy/ws-1',
      }),
    ).toBe('/wt/ws-1');
  });

  it('falls back to repositoryPath when worktreePath is absent or empty', () => {
    expect(resolveWorkspaceRootPath({ repositoryPath: '/plain/folder' })).toBe('/plain/folder');
    expect(
      resolveWorkspaceRootPath({
        worktreePath: '',
        repositoryPath: '/plain/folder',
        path: '/legacy/path',
      }),
    ).toBe('/plain/folder');
    expect(
      resolveWorkspaceRootPath({
        worktreePath: '   ',
        repositoryPath: '/plain/folder',
      }),
    ).toBe('/plain/folder');
  });

  it('falls back to path when both worktreePath and repositoryPath are absent or empty', () => {
    expect(
      resolveWorkspaceRootPath({
        worktreePath: '',
        repositoryPath: '  ',
        path: '/legacy/path',
      }),
    ).toBe('/legacy/path');
  });

  it('returns undefined when no non-empty string path is present', () => {
    expect(resolveWorkspaceRootPath(null)).toBeUndefined();
    expect(resolveWorkspaceRootPath(undefined)).toBeUndefined();
    expect(resolveWorkspaceRootPath({})).toBeUndefined();
    expect(resolveWorkspaceRootPath({ worktreePath: '', repositoryPath: '  ', path: 42 })).toBe(
      undefined,
    );
  });
});
