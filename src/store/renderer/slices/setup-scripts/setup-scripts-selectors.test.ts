import { describe, expect, it } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { Workspace, WorkspaceId } from '$shared/types';
import { WorkspaceStatusEnum } from '$shared/types';
import type { StoreState } from '../../types';
import { initialState as workspaceInitialState } from '../workspace/workspace-slice';
import { initialState as setupScriptsInitialState } from './setup-scripts-slice';
import type { SetupScriptsState } from './setup-scripts-types';
import { selectIsSetupScriptBannerDismissed } from './setup-scripts-selectors';

function makeWorkspace(id: string, overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: id as WorkspaceId,
    title: id,
    branch: 'main',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    status: WorkspaceStatusEnum.Active,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeState(
  workspaces: Workspace[],
  setupScripts: Partial<SetupScriptsState> = {},
): StoreState {
  return {
    workspace: {
      ...workspaceInitialState,
      workspaces: createCollection<Workspace, 'id'>('id', workspaces),
    },
    setupScripts: {
      ...setupScriptsInitialState,
      ...setupScripts,
    },
  } as StoreState;
}

describe('selectIsSetupScriptBannerDismissed', () => {
  it('hides across different worktrees of the same dismissed repository, but not other repos', () => {
    const state = makeState(
      [
        makeWorkspace('ws-a1', {
          repositoryPath: '/Users/alice/repo-a',
          worktreePath: '/Users/alice/worktrees/ws-a1',
        }),
        makeWorkspace('ws-a2', {
          repositoryPath: '/Users/alice/repo-a/',
          worktreePath: '/Users/alice/worktrees/ws-a2',
        }),
        makeWorkspace('ws-b1', {
          repositoryPath: '/Users/alice/repo-b',
          worktreePath: '/Users/alice/worktrees/ws-b1',
        }),
      ],
      {
        bannerDismissedByRepoPath: { '/Users/alice/repo-a': true },
      },
    );

    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-a1')).toBe(true);
    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-a2')).toBe(true);
    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-b1')).toBe(false);
  });

  it('matches plain-folder workspaces by their folder path and honors local pending dismissals', () => {
    const state = makeState(
      [
        makeWorkspace('ws-folder', {
          plainFolder: true,
          repositoryPath: '/Users/alice/notes',
        }),
        makeWorkspace('ws-other-folder', {
          plainFolder: true,
          repositoryPath: '/Users/alice/scratch',
        }),
      ],
      {
        bannerDismissedLocallyByRepoPath: { '/Users/alice/notes': true },
      },
    );

    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-folder')).toBe(true);
    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-other-folder')).toBe(false);
  });

  it('falls back to workspace-scoped dismissal when no repo or folder path is present', () => {
    const state = makeState([makeWorkspace('ws-bare')], {
      bannerDismissedByWorkspaceId: { 'ws-bare': true },
    });

    expect(selectIsSetupScriptBannerDismissed.select(state, 'ws-bare')).toBe(true);
  });
});
