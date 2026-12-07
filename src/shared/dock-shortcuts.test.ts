import { describe, expect, it } from 'vitest';
import { dockCandidateScore } from './dock-shortcuts';

describe('dockCandidateScore', () => {
  it('matches local file:// URLs against repositoryPath when worktreePath is absent or empty', () => {
    const context = {
      id: 'ctx-1',
      action: 'focus' as const,
      backendId: 'local',
      url: 'file:///Users/clement/Documents/grandma-memorial/hymn.mp3',
    };

    expect(
      dockCandidateScore(context, {
        repositoryPath: '/Users/clement/Documents/grandma-memorial',
      }),
    ).toBe(2);

    expect(
      dockCandidateScore(context, {
        worktreePath: '',
        repositoryPath: '/Users/clement/Documents/grandma-memorial/',
      }),
    ).toBe(2);
  });

  it('does not match local file:// URLs outside the workspace root', () => {
    expect(
      dockCandidateScore(
        {
          id: 'ctx-2',
          action: 'focus',
          backendId: 'local',
          url: 'file:///Users/clement/Documents/other/hymn.mp3',
        },
        { repositoryPath: '/Users/clement/Documents/grandma-memorial' },
      ),
    ).toBe(0);
  });
});
