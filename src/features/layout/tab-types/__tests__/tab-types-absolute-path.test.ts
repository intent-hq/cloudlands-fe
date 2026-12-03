/**
 * Regression tests for intent-hq/monorepo#1567: the sibling change/diff tab
 * types must not double-join Windows-absolute paths (drive-letter or UNC)
 * under the workspace root. Mirrors the FileTabType.test.ts pattern: assert
 * the exact path each component emits for a Windows-absolute in-root input,
 * plus the unchanged Unix behavior (relative joins, `/abs` passthrough).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

const { createMockSelector, dispatchMock, mockReduxState, resetMockReduxState } = vi.hoisted(() => {
  const mockReduxState = {
    workspace: {
      id: 'ws-1',
      worktreePath: '/repo',
      repositoryPath: '/repo',
    } as { id: string; worktreePath: string; repositoryPath: string },
    ftChanges: [] as unknown[],
    ftCommits: [] as unknown[],
    activityChanges: [] as unknown[],
    gitRoots: [] as unknown[],
    secondaryRootGit: {
      status: {
        branch: 'main',
        ahead: 0,
        behind: 0,
        diverged: false,
        files: [{ path: 'src/root.ts', status: 'M', staged: false }],
        hasUncommittedChanges: true,
        hasUntrackedFiles: false,
      },
      commits: [],
      commitFiles: {},
      loading: false,
      error: null,
    },
  };

  function resetMockReduxState() {
    mockReduxState.workspace = {
      id: 'ws-1',
      worktreePath: '/repo',
      repositoryPath: '/repo',
    };
    mockReduxState.ftChanges = [];
    mockReduxState.ftCommits = [];
    mockReduxState.activityChanges = [];
    mockReduxState.gitRoots = [];
  }

  function isReadable(
    value: unknown,
  ): value is { subscribe: (run: (value: unknown) => void) => () => void } {
    return !!value && typeof value === 'object' && 'subscribe' in value;
  }

  function createMockSelector<T>(getter: (...args: unknown[]) => T) {
    const selector = (...args: unknown[]) => ({
      subscribe(run: (value: T) => void) {
        const argValues = [...args];
        const update = () => run(getter(...argValues));
        const subscriptions = args.flatMap((arg, index) =>
          isReadable(arg)
            ? [
                arg.subscribe((value) => {
                  argValues[index] = value;
                  update();
                }),
              ]
            : [],
        );

        if (subscriptions.length === 0) update();

        return () => {
          subscriptions.forEach((unsubscribe) => unsubscribe());
        };
      },
    });

    selector.select = (_state: unknown, ...args: unknown[]) => getter(...args);
    selector.effect = (..._args: unknown[]) => undefined;
    selector.withStore = () => selector;
    return selector;
  }

  const dispatchMock = vi.fn((action: unknown) => action);

  return { createMockSelector, dispatchMock, mockReduxState, resetMockReduxState };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => ({}),
    dispatch: dispatchMock,
  });
});

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectActiveWorkspace: createMockSelector(() => mockReduxState.workspace),
  selectWorkspaceById: createMockSelector((wsId: unknown) =>
    wsId === mockReduxState.workspace.id ? mockReduxState.workspace : undefined,
  ),
}));

vi.mock('$store/renderer/slices/changes/changes-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-selectors')>()),
  selectFileTrackingChanges: createMockSelector(() => mockReduxState.ftChanges),
  selectFileTrackingCommits: createMockSelector(() => mockReduxState.ftCommits),
  selectFileTrackingOlderCommits: createMockSelector(() => []),
  selectFileTrackingLoading: createMockSelector(() => false),
  selectFileTrackingBoundarySha: createMockSelector(() => null),
}));

vi.mock('$store/renderer/slices/git-roots/git-roots-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/git-roots/git-roots-selectors')
  >()),
  selectGitRoots: createMockSelector(() => mockReduxState.gitRoots),
}));

vi.mock('$store/renderer/slices/git/git-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/git/git-selectors')>()),
  selectGitRead: createMockSelector(() => undefined),
  emptySecondaryRootState: {
    status: null,
    commits: [],
    commitFiles: {},
    loading: false,
    error: null,
  },
  selectSecondaryRootGitRoots: createMockSelector(() => ({
    'root-9': mockReduxState.secondaryRootGit,
  })),
}));

vi.mock('$store/renderer/slices/ui-layout/ui-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/ui-layout/ui-layout-selectors')
  >()),
  selectLineWrapping: createMockSelector(() => false),
  selectFoldUnchanged: createMockSelector(() => false),
  selectDiffSideBySide: createMockSelector(() => false),
}));

vi.mock('$store/renderer/slices/ui-layout/ui-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/ui-layout/ui-layout-slice')>()),
  toggleLineWrapping: () => ({ type: 'uiLayout/toggleLineWrapping', payload: [] }),
  toggleFoldUnchanged: () => ({ type: 'uiLayout/toggleFoldUnchanged', payload: [] }),
  toggleDiffSideBySide: () => ({ type: 'uiLayout/toggleDiffSideBySide', payload: [] }),
}));

vi.mock('$store/renderer/slices/panel-layout/panel-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-slice')
  >()),
  openTab: (...args: unknown[]) => ({ type: 'panelLayout/openTab', payload: args }),
  openTabInAdjacentOrSplit: (...args: unknown[]) => ({
    type: 'panelLayout/openTabInAdjacentOrSplit',
    payload: args,
  }),
}));

vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectFocusedPanelId: createMockSelector(() => null),
}));

vi.mock('$store/renderer/slices/files/files-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/files/files-selectors')>()),
  selectOriginalFileContent: createMockSelector(() => null),
}));

vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')
    >()),
    selectCodeFontFamilyCSS: createMockSelector(() => 'monospace'),
  }),
);

vi.mock('$store/renderer/slices/theme/theme-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/theme/theme-selectors')>()),
  selectIsDarkTheme: createMockSelector(() => false),
}));

vi.mock('$store/renderer/slices/app-layout/app-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/app-layout/app-layout-slice')>()),
  requestPanelFocus: (...args: unknown[]) => ({
    type: 'appLayout/requestPanelFocus',
    payload: args,
  }),
  openAgentTabRequested: (...args: unknown[]) => ({
    type: 'appLayout/openAgentTabRequested',
    payload: args,
  }),
}));

vi.mock(
  '$store/renderer/slices/workspace-navigation/workspace-navigation-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-navigation/workspace-navigation-slice')
    >()),
    openWorkspaceNote: (...args: unknown[]) => ({
      type: 'workspaceNavigation/openWorkspaceNote',
      payload: args,
    }),
  }),
);

vi.mock('$store/renderer/slices/changes/changes-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-slice')>()),
  refreshRequested: (...args: unknown[]) => ({ type: 'changes/refreshRequested', payload: args }),
}));

vi.mock('$store/renderer/slices/git/git-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/git/git-slice')>()),
  gitReadRequested: (...args: unknown[]) => ({ type: 'git/readRequested', payload: args }),
  releaseGitRead: (...args: unknown[]) => ({ type: 'git/releaseRead', payload: args }),
  loadGitStatus: (...args: unknown[]) => ({ type: 'git/loadGitStatus', payload: args }),
  loadSecondaryRootGit: (...args: unknown[]) => ({
    type: 'git/loadSecondaryRoot',
    payload: args,
  }),
}));

vi.mock('$features/git/git.client', () => ({
  gitClient: {
    getStatus: vi.fn(async () => ({
      ok: true,
      data: {
        branch: 'main',
        ahead: 0,
        behind: 0,
        diverged: false,
        files: [{ path: 'src/root.ts', status: 'M', staged: false }],
        hasUncommittedChanges: true,
        hasUntrackedFiles: false,
      },
    })),
    getHistory: vi.fn(async () => ({ ok: true, data: { items: [] } })),
    stageHunk: vi.fn(async () => ({ ok: true })),
    unstageHunk: vi.fn(async () => ({ ok: true })),
  },
}));

vi.mock('$lib/client', () => ({
  appClient: { git: { commitDetails: vi.fn(async () => null) } },
}));

vi.mock('$features/git/git-cache', () => ({
  gitCache: { invalidateWorkspace: vi.fn() },
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('$features/file-tracking/change-converters', () => ({
  eventToTrackedChange: () => mockReduxState.activityChanges,
}));

vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('$features/file-tracking/components/diff', async () => ({
  TrackedChangeDiffViewer: (await import('./mocks/MockTrackedChangeDiffViewer.svelte')).default,
}));

vi.mock('$lib/components/chat/ChatChangesPanel.svelte', async () => ({
  default: (await import('./mocks/MockChatChangesPanel.svelte')).default,
}));

vi.mock('$features/external-editors/components/OpenComboButton.svelte', async () => ({
  default: (await import('./mocks/MockOpenComboButton.svelte')).default,
}));

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa };
});

import MockTabTypeHeaderHarness from './mocks/MockTabTypeHeaderHarness.svelte';
import { gitWriteRequested } from '$store/renderer/slices/git/git-write-slice';
import ActivityChangesTabType from '../ActivityChangesTabType.svelte';
import DiffTabType from '../DiffTabType.svelte';
import LocalChangesTabType from '../LocalChangesTabType.svelte';
import ChatChangesTabType from '../ChatChangesTabType.svelte';
import ChangesTabType from '../ChangesTabType.svelte';

async function findOpenComboButton() {
  await fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }));
  return screen.findByTestId('open-combo-button');
}

function setWindowsWorkspace() {
  mockReduxState.workspace = {
    id: 'ws-1',
    worktreePath: 'C:/repo',
    repositoryPath: 'C:/repo',
  };
}

function setUncWorkspace() {
  mockReduxState.workspace = {
    id: 'ws-1',
    worktreePath: '//server/share/repo',
    repositoryPath: '//server/share/repo',
  };
}

function makeTrackedChange(path: string, stage: string) {
  return {
    id: `change-${stage}-${path}`,
    file: path,
    relativePath: path,
    status: 'modified',
    stage,
    stats: { additions: 1, deletions: 1 },
    attribution: { timestamp: 0 },
    content: { oldContent: 'a', newContent: 'b', diff: '@@ -1 +1 @@\n-a\n+b' },
  };
}

async function findChangePaths(): Promise<string[]> {
  await screen.findByTestId('chat-changes-panel');
  return screen.getAllByTestId('chat-change').map((el) => el.getAttribute('data-file-path') ?? '');
}

describe('tab-type absolute path joins (intent-hq/monorepo#1567)', () => {
  beforeEach(() => {
    resetMockReduxState();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe('ActivityChangesTabType', () => {
    function renderActivity(changePath: string) {
      mockReduxState.activityChanges = [makeTrackedChange(changePath, 'committed')];
      return render(MockTabTypeHeaderHarness, {
        props: {
          component: ActivityChangesTabType,
          tab: {
            id: 'tab-activity',
            type: 'activity-changes',
            title: 'Activity',
            closable: true,
            data: { event: { id: 'ev-1', type: 'file:changed', timestamp: 0, data: {} } },
          },
          workspaceId: 'ws-1',
        },
      });
    }

    it('passes a Windows-absolute in-root path through without double-joining', async () => {
      setWindowsWorkspace();
      renderActivity('C:/repo/src/x.ts');

      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('C:/repo/src/x.ts');
    });

    it('still joins relative paths and passes Unix-absolute paths through', async () => {
      renderActivity('src/x.ts');
      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('/repo/src/x.ts');
    });

    it('passes a UNC in-root path through without double-joining', async () => {
      setUncWorkspace();
      renderActivity('\\\\server\\share\\repo\\src\\x.ts');

      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('\\\\server\\share\\repo\\src\\x.ts');
    });
  });

  describe('DiffTabType', () => {
    function renderDiff(diffPath: string) {
      return render(MockTabTypeHeaderHarness, {
        props: {
          component: DiffTabType,
          tab: {
            id: 'tab-diff',
            type: 'diff',
            title: 'Diff',
            closable: true,
            diffPath,
            data: {},
          },
          workspaceId: 'ws-1',
        },
      });
    }

    it('passes a Windows-absolute in-root path through without double-joining', async () => {
      setWindowsWorkspace();
      renderDiff('C:/repo/src/x.ts');

      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('C:/repo/src/x.ts');
    });

    it('forwards secondary-root scope and keeps hunk mutations disabled', async () => {
      render(MockTabTypeHeaderHarness, {
        props: {
          component: DiffTabType,
          tab: {
            id: 'tab-diff-root',
            type: 'diff',
            title: 'root.ts',
            closable: true,
            diffPath: 'src/root.ts',
            data: {
              gitRootId: 'root-9',
              gitRootPath: '/repo/packages/sub',
              change: makeTrackedChange('src/root.ts', 'unstaged'),
            },
          },
          workspaceId: 'ws-1',
        },
      });
      const viewer = await screen.findByTestId('tracked-change-diff-viewer');
      expect(viewer.getAttribute('data-git-root-id')).toBe('root-9');
      expect(viewer.getAttribute('data-git-root-path')).toBe('/repo/packages/sub');
      expect(screen.queryByTestId('stage-hunk')).toBeNull();
      expect(screen.queryByTestId('unstage-hunk')).toBeNull();
    });

    it('keeps the supplied secondary-root change over a primary store match with the same trailing path', async () => {
      // The primary store only knows the primary root; its suffix match on
      // `src/root.ts` must not replace the root-scoped change for the tab.
      mockReduxState.ftChanges = [
        { ...makeTrackedChange('src/root.ts', 'staged'), file: '/repo/src/root.ts' },
      ];
      render(MockTabTypeHeaderHarness, {
        props: {
          component: DiffTabType,
          tab: {
            id: 'tab-diff-root',
            type: 'diff',
            title: 'root.ts',
            closable: true,
            diffPath: '/repo/packages/sub/src/root.ts',
            data: {
              gitRootId: 'root-9',
              gitRootPath: '/repo/packages/sub',
              change: {
                ...makeTrackedChange('src/root.ts', 'unstaged'),
                file: '/repo/packages/sub/src/root.ts',
              },
            },
          },
          workspaceId: 'ws-1',
        },
      });
      const viewer = await screen.findByTestId('tracked-change-diff-viewer');
      expect(viewer.getAttribute('data-file')).toBe('/repo/packages/sub/src/root.ts');
    });

    it('still joins relative paths under the workspace root', async () => {
      renderDiff('src/x.ts');
      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('/repo/src/x.ts');
    });

    it('passes a UNC in-root path through without double-joining', async () => {
      setUncWorkspace();
      renderDiff('\\\\server\\share\\repo\\src\\x.ts');

      const openButton = await findOpenComboButton();
      expect(openButton.getAttribute('data-file-path')).toBe('\\\\server\\share\\repo\\src\\x.ts');
    });

    it.each([
      ['unstaged', 'stage-hunk'],
      ['staged', 'unstage-hunk'],
    ])('captures the workspace and patch in the %s hunk intent', async (stage, testId) => {
      mockReduxState.ftChanges = [makeTrackedChange('src/x.ts', stage)];
      renderDiff('src/x.ts');

      await fireEvent.click(await screen.findByTestId(testId));
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            {
              kind: stage === 'unstaged' ? 'stageHunk' : 'unstageHunk',
              filePath: 'src/x.ts',
              hunkPatch: '@@ patch',
              source: 'diff',
            },
          ],
        }),
      );
    });
  });

  describe('LocalChangesTabType', () => {
    function renderLocalChanges(unstagedPath: string, stagedPath: string, commitPath: string) {
      mockReduxState.ftChanges = [
        makeTrackedChange(unstagedPath, 'unstaged'),
        makeTrackedChange(stagedPath, 'staged'),
      ];
      mockReduxState.ftCommits = [
        {
          hash: 'abc123',
          message: 'commit message',
          timestamp: 0,
          files: [{ path: commitPath, additions: 1, deletions: 1 }],
        },
      ];
      return render(LocalChangesTabType, {
        props: {
          tab: { id: 'tab-local', type: 'local-changes', title: 'Local', closable: true },
          workspaceId: 'ws-1',
          isActive: true,
        },
      });
    }

    it('passes Windows-absolute in-root paths through at all three join sites', async () => {
      setWindowsWorkspace();
      renderLocalChanges('C:/repo/src/a.ts', 'C:/repo/src/b.ts', 'C:/repo/src/c.ts');

      expect(await findChangePaths()).toEqual([
        'C:/repo/src/a.ts',
        'C:/repo/src/b.ts',
        'C:/repo/src/c.ts',
      ]);
    });

    it('still joins relative paths under the workspace root', async () => {
      renderLocalChanges('src/a.ts', 'src/b.ts', 'src/c.ts');

      expect(await findChangePaths()).toEqual([
        '/repo/src/a.ts',
        '/repo/src/b.ts',
        '/repo/src/c.ts',
      ]);
    });

    it('rebinds local changes to the new workspace without changing an already dispatched write', async () => {
      const view = renderLocalChanges('src/a.ts', 'src/b.ts', 'src/c.ts');
      await screen.findByTestId('chat-changes-panel');
      await fireEvent.click(screen.getAllByTestId('stage-button')[0]);
      const first = dispatchMock.mock.calls
        .map(([action]) => action as ReturnType<typeof gitWriteRequested>)
        .find((action) => action.type === gitWriteRequested.type)!;
      mockReduxState.workspace = { id: 'ws-2', worktreePath: '/other', repositoryPath: '/other' };
      mockReduxState.ftChanges = [makeTrackedChange('different.ts', 'unstaged')];
      mockReduxState.ftCommits = [];
      await view.rerender({ workspaceId: 'ws-2' });
      await vi.waitFor(async () =>
        expect(await findChangePaths()).toEqual(['/other/different.ts']),
      );
      await fireEvent.click(screen.getAllByTestId('stage-button')[0]);
      expect(first.payload).toEqual([
        'ws-1',
        expect.any(String),
        { kind: 'stage', paths: ['src/a.ts'], source: 'localChanges' },
      ]);
      expect(dispatchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-2',
            expect.any(String),
            { kind: 'stage', paths: ['different.ts'], source: 'localChanges' },
          ],
        }),
      );
    });

    it('passes UNC in-root paths through at all three join sites', async () => {
      setUncWorkspace();
      renderLocalChanges(
        '\\\\server\\share\\repo\\src\\a.ts',
        '\\\\server\\share\\repo\\src\\b.ts',
        '\\\\server\\share\\repo\\src\\c.ts',
      );

      expect(await findChangePaths()).toEqual([
        '\\\\server\\share\\repo\\src\\a.ts',
        '\\\\server\\share\\repo\\src\\b.ts',
        '\\\\server\\share\\repo\\src\\c.ts',
      ]);
    });

    it('sends repo-relative paths on the wire for backslash-form Windows absolutes', async () => {
      setWindowsWorkspace();
      renderLocalChanges('C:\\repo\\src\\a.ts', 'C:\\repo\\src\\b.ts', 'C:\\repo\\src\\c.ts');

      await screen.findByTestId('chat-changes-panel');
      const [stageButton] = screen.getAllByTestId('stage-button');
      const [, unstageButton] = screen.getAllByTestId('unstage-button');
      const [revertButton] = screen.getAllByTestId('revert-button');

      await fireEvent.click(stageButton);
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            { kind: 'stage', paths: ['src/a.ts'], source: 'localChanges' },
          ],
        }),
      );

      await fireEvent.click(unstageButton);
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            { kind: 'unstage', paths: ['src/b.ts'], source: 'localChanges' },
          ],
        }),
      );

      await fireEvent.click(revertButton);
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            { kind: 'discard', paths: ['src/a.ts'], source: 'localChanges' },
          ],
        }),
      );
    });

    it('sends repo-relative paths on the wire for forward-slash Windows absolutes', async () => {
      setWindowsWorkspace();
      renderLocalChanges('C:/repo/src/a.ts', 'C:/repo/src/b.ts', 'C:/repo/src/c.ts');

      await screen.findByTestId('chat-changes-panel');
      const [stageButton] = screen.getAllByTestId('stage-button');

      await fireEvent.click(stageButton);
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            { kind: 'stage', paths: ['src/a.ts'], source: 'localChanges' },
          ],
        }),
      );
    });

    it('loads secondary-root paths and forwards the read-only root scope', async () => {
      mockReduxState.gitRoots = [
        { id: 'root-9', path: '/repo/packages/sub', registeredCommitSha: 'bound111' },
      ];
      render(LocalChangesTabType, {
        props: {
          tab: {
            id: 'tab-local-root',
            type: 'local-changes',
            title: 'Local',
            closable: true,
            data: { gitRootId: 'root-9' },
          },
          workspaceId: 'ws-1',
          isActive: true,
        },
      });

      const panel = await screen.findByTestId('chat-changes-panel');
      await vi.waitFor(async () =>
        expect(await findChangePaths()).toEqual(['/repo/packages/sub/src/root.ts']),
      );
      expect(panel.getAttribute('data-git-root-id')).toBe('root-9');
      expect(panel.getAttribute('data-git-root-path')).toBe('/repo/packages/sub');
      expect(panel.getAttribute('data-show-staging-controls')).toBe('false');
    });

    it('renders secondary-root working-tree line counts without mutation controls', async () => {
      mockReduxState.gitRoots = [{ id: 'root-9', path: '/repo/packages/sub' }];
      mockReduxState.secondaryRootGit.status.files = [
        { path: 'src/root.ts', status: 'M', staged: false, additions: 7, deletions: 3 } as never,
      ];
      render(LocalChangesTabType, {
        props: {
          tab: {
            id: 'tab-local-root',
            type: 'local-changes',
            title: 'Local',
            closable: true,
            data: { gitRootId: 'root-9' },
          },
          workspaceId: 'ws-1',
          isActive: true,
        },
      });
      const row = await screen.findByTestId('chat-change');
      expect(row.getAttribute('data-additions')).toBe('7');
      expect(row.getAttribute('data-deletions')).toBe('3');
      expect(
        (await screen.findByTestId('chat-changes-panel')).getAttribute(
          'data-show-staging-controls',
        ),
      ).toBe('false');
    });
  });

  describe('ChatChangesTabType', () => {
    function renderChatChanges(filePath: string) {
      return render(ChatChangesTabType, {
        props: {
          tab: {
            id: 'tab-chat',
            type: 'chat-changes',
            title: 'Chat',
            closable: true,
            data: {
              changes: [{ filePath, toolCallId: 'tc-1', action: 'modify' }],
            },
          },
          workspaceId: 'ws-1',
        },
      });
    }

    it('passes a Windows-absolute in-root path through without double-joining', async () => {
      setWindowsWorkspace();
      renderChatChanges('C:/repo/src/x.ts');

      expect(await findChangePaths()).toEqual(['C:/repo/src/x.ts']);
    });

    it('still joins relative paths under the workspace root', async () => {
      renderChatChanges('src/x.ts');
      expect(await findChangePaths()).toEqual(['/repo/src/x.ts']);
    });

    it('passes a UNC in-root path through without double-joining', async () => {
      setUncWorkspace();
      renderChatChanges('\\\\server\\share\\repo\\src\\x.ts');

      expect(await findChangePaths()).toEqual(['\\\\server\\share\\repo\\src\\x.ts']);
    });
  });

  describe('ChangesTabType', () => {
    it('releases the old request and captures new root/workspace identity for the same hash', async () => {
      const tab = {
        id: 'tab-changes',
        type: 'changes',
        title: 'Changes',
        closable: true,
        data: { commitHash: 'same-hash', gitRootId: 'root-a' },
      };
      const view = render(ChangesTabType, {
        props: { tab, workspaceId: 'ws-1', isActive: true },
      });
      await vi.waitFor(() =>
        expect(dispatchMock).toHaveBeenCalledWith({
          type: 'git/readRequested',
          payload: [
            'ws-1',
            expect.any(String),
            expect.any(String),
            {
              kind: 'commitDetails',
              commitHash: 'same-hash',
              gitRootId: 'root-a',
            },
          ],
        }),
      );
      const first = dispatchMock.mock.calls
        .map(([action]) => action as any)
        .find((action) => action.type === 'git/readRequested');
      await view.rerender({
        tab: { ...tab, data: { ...tab.data, gitRootId: 'root-b' } },
        workspaceId: 'ws-2',
      });
      await vi.waitFor(() =>
        expect(dispatchMock).toHaveBeenCalledWith({
          type: 'git/readRequested',
          payload: [
            'ws-2',
            first.payload[1],
            expect.any(String),
            {
              kind: 'commitDetails',
              commitHash: 'same-hash',
              gitRootId: 'root-b',
            },
          ],
        }),
      );
      expect(dispatchMock).toHaveBeenCalledWith({
        type: 'git/releaseRead',
        payload: first.payload.slice(0, 3),
      });
      const requests = dispatchMock.mock.calls
        .map(([action]) => action as any)
        .filter((action) => action.type === 'git/readRequested');
      expect(requests[1].payload[2]).not.toBe(first.payload[2]);
      view.unmount();
      expect(dispatchMock).toHaveBeenCalledWith({
        type: 'git/releaseRead',
        payload: requests[1].payload.slice(0, 3),
      });
    });

    it('does not reuse primary-root commit files for a secondary root with the same hash', async () => {
      mockReduxState.ftCommits = [
        {
          hash: 'same-hash',
          files: [{ path: 'primary-only.ts', additions: 1, deletions: 0 }],
        },
      ];
      render(ChangesTabType, {
        props: {
          tab: {
            id: 'tab-root',
            type: 'changes',
            title: 'Changes',
            closable: true,
            data: { commitHash: 'same-hash', gitRootId: 'root-b' },
          },
          workspaceId: 'ws-1',
          isActive: true,
        },
      });
      await vi.waitFor(() =>
        expect(dispatchMock).toHaveBeenCalledWith({
          type: 'git/readRequested',
          payload: [
            'ws-1',
            expect.any(String),
            expect.any(String),
            {
              kind: 'commitDetails',
              commitHash: 'same-hash',
              gitRootId: 'root-b',
            },
          ],
        }),
      );
      expect(screen.queryByTestId('chat-change')).toBeNull();
    });

    function renderChanges(commitFilePath: string) {
      mockReduxState.ftCommits = [
        {
          hash: 'abc123',
          message: 'commit message',
          timestamp: 0,
          files: [{ path: commitFilePath, additions: 1, deletions: 1 }],
        },
      ];
      return render(ChangesTabType, {
        props: {
          tab: {
            id: 'tab-changes',
            type: 'changes',
            title: 'Changes',
            closable: true,
            data: { commitHash: 'abc123', commitMessage: 'commit message' },
          },
          workspaceId: 'ws-1',
          isActive: true,
        },
      });
    }

    it('passes a Windows-absolute in-root path through without double-joining', async () => {
      setWindowsWorkspace();
      renderChanges('C:/repo/src/x.ts');

      expect(await findChangePaths()).toEqual(['C:/repo/src/x.ts']);
    });

    it('still joins relative paths under the workspace root', async () => {
      renderChanges('src/x.ts');
      expect(await findChangePaths()).toEqual(['/repo/src/x.ts']);
    });

    it('passes a UNC in-root path through without double-joining', async () => {
      setUncWorkspace();
      renderChanges('\\\\server\\share\\repo\\src\\x.ts');

      expect(await findChangePaths()).toEqual(['\\\\server\\share\\repo\\src\\x.ts']);
    });
  });
});
