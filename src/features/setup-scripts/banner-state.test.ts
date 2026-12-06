import { describe, expect, it } from 'vitest';
import {
  readDismissedSetupScriptBannerRepoPaths,
  setupScriptBannerTargetKey,
  withDismissedSetupScriptBannerRepoPath,
} from './banner-state';

describe('setupScriptBannerTargetKey', () => {
  it('prefers repositoryPath so worktrees of the same repo share one key', () => {
    expect(
      setupScriptBannerTargetKey({
        repositoryPath: '/Users/alice/projects/intent/',
        worktreePath: '/Users/alice/intent/workspaces/ws-1/intent',
      }),
    ).toBe('/Users/alice/projects/intent');
  });

  it('uses repositoryPath for plain-folder workspaces and normalizes separators', () => {
    expect(
      setupScriptBannerTargetKey({
        repositoryPath: 'C:\\Users\\alice\\notes\\',
      }),
    ).toBe('C:/Users/alice/notes');
  });

  it('falls back to worktreePath then path when repositoryPath is absent', () => {
    expect(setupScriptBannerTargetKey({ worktreePath: '/tmp/folder/' })).toBe('/tmp/folder');
    expect(setupScriptBannerTargetKey({ path: '/tmp/legacy/' })).toBe('/tmp/legacy');
  });

  it('returns null when no path is present or only whitespace', () => {
    expect(setupScriptBannerTargetKey(null)).toBeNull();
    expect(setupScriptBannerTargetKey(undefined)).toBeNull();
    expect(setupScriptBannerTargetKey({})).toBeNull();
    expect(setupScriptBannerTargetKey({ repositoryPath: '   ' })).toBeNull();
  });
});

describe('readDismissedSetupScriptBannerRepoPaths', () => {
  it('returns an empty map for missing or malformed daemon bags', () => {
    expect(readDismissedSetupScriptBannerRepoPaths(null)).toEqual({});
    expect(readDismissedSetupScriptBannerRepoPaths(undefined)).toEqual({});
    expect(readDismissedSetupScriptBannerRepoPaths([])).toEqual({});
    expect(readDismissedSetupScriptBannerRepoPaths({ dismissedByRepoPath: 'bad' })).toEqual({});
    expect(readDismissedSetupScriptBannerRepoPaths({ dismissedByRepoPath: [] })).toEqual({});
  });

  it('keeps only true boolean entries and normalizes non-empty path keys', () => {
    expect(
      readDismissedSetupScriptBannerRepoPaths({
        dismissedByRepoPath: {
          '/Users/alice/repo-a/': true,
          'C:\\Users\\alice\\folder-b\\': true,
          '/Users/alice/not-dismissed': false,
          '/Users/alice/invalid': 'yes',
          '   ': true,
        },
      }),
    ).toEqual({
      '/Users/alice/repo-a': true,
      'C:/Users/alice/folder-b': true,
    });
  });
});

describe('withDismissedSetupScriptBannerRepoPath', () => {
  it('merges a newly dismissed normalized path while preserving existing entries and unknown keys', () => {
    const next = withDismissedSetupScriptBannerRepoPath(
      {
        futureFlag: 1,
        dismissedByRepoPath: {
          '/Users/alice/repo-a/': true,
        },
      },
      '/Users/alice/folder-b/',
    );

    expect(next).toEqual({
      futureFlag: 1,
      dismissedByRepoPath: {
        '/Users/alice/repo-a': true,
        '/Users/alice/folder-b': true,
      },
    });
  });
});
