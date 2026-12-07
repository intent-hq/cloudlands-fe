import { describe, expect, it } from 'vitest';
import { getWorkspaceRootPath } from './workspace-root-path';

describe('getWorkspaceRootPath', () => {
  it('prefers worktreePath over repositoryPath and path', () => {
    expect(
      getWorkspaceRootPath({
        worktreePath: '/wt/ws-1',
        repositoryPath: '/repo/ws-1',
        path: '/legacy/ws-1',
      }),
    ).toBe('/wt/ws-1');
  });

  it('falls back to repositoryPath when worktreePath is absent or empty', () => {
    expect(getWorkspaceRootPath({ repositoryPath: '/plain/folder' })).toBe('/plain/folder');
    expect(
      getWorkspaceRootPath({
        worktreePath: '',
        repositoryPath: '/plain/folder',
        path: '/legacy/path',
      }),
    ).toBe('/plain/folder');
    expect(
      getWorkspaceRootPath({
        worktreePath: '   ',
        repositoryPath: '/plain/folder',
      }),
    ).toBe('/plain/folder');
  });

  it('falls back to path when both worktreePath and repositoryPath are absent or empty', () => {
    expect(
      getWorkspaceRootPath({
        worktreePath: '',
        repositoryPath: '  ',
        path: '/legacy/path',
      }),
    ).toBe('/legacy/path');
  });

  it('returns undefined when no non-empty string path is present', () => {
    expect(getWorkspaceRootPath(null)).toBeUndefined();
    expect(getWorkspaceRootPath(undefined)).toBeUndefined();
    expect(getWorkspaceRootPath({})).toBeUndefined();
    expect(getWorkspaceRootPath({ worktreePath: '', repositoryPath: '  ', path: 42 })).toBe(
      undefined,
    );
  });
});
