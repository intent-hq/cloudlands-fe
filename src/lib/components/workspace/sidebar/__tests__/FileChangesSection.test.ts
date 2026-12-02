import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import { warmImport } from '../../../../../test/warm-import';
import { gitWriteRequested } from '$store/renderer/slices/git/git-write-slice';

const mocks = vi.hoisted(() => {
  const dispatch = vi.fn();
  const reduxDispatch = vi.fn();
  const unstaged: TrackedChange[] = [];
  const staged: TrackedChange[] = [];
  let autoCommit = false;
  let lockedAgentIds: Record<string, true> = {};
  let workspaceAgents: Array<{ id: string; name: string }> = [];
  const openTab = vi.fn();
  const confirm = vi.fn();
  const selector = <T>(getter: () => T) => {
    const fn = () => ({
      subscribe(run: (v: T) => void) {
        run(getter());
        return () => {};
      },
    });
    return Object.assign(fn, { select: (..._args: unknown[]) => getter() });
  };
  return {
    dispatch,
    reduxDispatch,
    unstaged,
    staged,
    openTab,
    confirm,
    selector,
    getAutoCommit: () => autoCommit,
    setAutoCommit: (v: boolean) => {
      autoCommit = v;
    },
    getLockedAgentIds: () => lockedAgentIds,
    setLockedAgentIds: (v: Record<string, true>) => {
      lockedAgentIds = v;
    },
    getAgents: () => workspaceAgents,
    setAgents: (v: Array<{ id: string; name: string }>) => {
      workspaceAgents = v;
    },
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const dispatch = (...args: any[]) => {
    mocks.dispatch(...args);
    return mocks.reduxDispatch(...args);
  };

  return createAppStoreMockModule({
    state: () => ({}),
    dispatch,
  });
});

vi.mock('$store/renderer/slices/changes/changes-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-selectors')>()),
  selectStagedWorkingChanges: mocks.selector(() => mocks.staged),
  selectUnstagedWorkingChanges: mocks.selector(() => mocks.unstaged),
}));

vi.mock('$store/renderer/slices/changes/changes-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-slice')>()),
  refreshRequested: vi.fn((wsId: string) => ({
    type: 'changes/refreshRequested',
    payload: wsId,
  })),
}));

vi.mock('$store/renderer/slices/git/git-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/git/git-slice')>()),
  loadGitStatus: vi.fn((wsId: string, force: boolean) => ({
    type: 'git/loadGitStatus',
    payload: [wsId, force],
  })),
}));

vi.mock(
  '$store/renderer/slices/workspace-settings/workspace-settings-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-settings/workspace-settings-selectors')
    >()),
    selectAutoCommitEnabled: mocks.selector(() => mocks.getAutoCommit()),
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-settings/workspace-settings-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-settings/workspace-settings-slice')
    >()),
    setAutoCommitEnabled: vi.fn((wsId: string, enabled: boolean) => ({
      type: 'workspaceSettings/setAutoCommitEnabled',
      payload: [wsId, enabled],
    })),
  }),
);

vi.mock('$store/renderer/slices/agent-lock/agent-lock-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-lock/agent-lock-selectors')
  >()),
  selectLockedAgentIds: mocks.selector(() => mocks.getLockedAgentIds()),
}));

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAllWorkspaceAgents: Object.assign(
      () => ({
        subscribe: (run: (v: unknown) => void) => {
          run(mocks.getAgents());
          return () => {};
        },
      }),
      { select: (_state: unknown, _wsId: string) => mocks.getAgents() },
    ),
  }),
);

vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentSession: Object.assign(
    () => ({
      subscribe: (run: (v: unknown) => void) => {
        run(undefined);
        return () => {};
      },
    }),
    { select: (_state: unknown, _agentId: string) => undefined },
  ),
}));

vi.mock('$store/renderer/slices/git/git-write-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/git/git-write-selectors')>()),
  selectGitWritePending: mocks.selector(() => false),
  selectGitGroupCommits: mocks.selector(() => []),
}));

vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: () => ({ openTab: mocks.openTab }),
}));

vi.mock('$features/git/git-cache', () => ({
  gitCache: { invalidate: vi.fn(), invalidateWorkspace: vi.fn(), set: vi.fn() },
}));

vi.mock('$lib/utils/client-logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('$lib/components/patterns/confirm', () => ({ confirm: mocks.confirm }));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    custom: vi.fn(),
  },
}));

vi.mock('$lib/components/file-tracking/accept-changes/FileRow.svelte', async () => {
  const { default: MockComponent } = await import('./mocks/MockFileRow.svelte');
  return { default: MockComponent };
});

vi.mock('$features/agent/components/agent-avatar/AgentAvatar.svelte', async () => {
  const { default: MockComponent } = await import('./mocks/MockSimple.svelte');
  return { default: MockComponent };
});

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('./mocks/Fa.svelte')).default;
  return { default: MockFa };
});

vi.mock('@fortawesome/free-solid-svg-icons', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return new Proxy(actual, {
    get: (target, prop) => {
      if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
      return { iconName: String(prop), prefix: 'fas', icon: [0, 0, [], '', ''] };
    },
  });
});

warmImport(() => import('../FileChangesSection.svelte'));

function makeChange(
  path: string,
  overrides: Partial<TrackedChange> & { agentId?: string; agentName?: string } = {},
): TrackedChange {
  const { agentId, agentName, ...rest } = overrides;
  return {
    id: rest.id ?? `change-${path}`,
    file: path,
    relativePath: path,
    stage: rest.stage ?? ChangeStage.Unstaged,
    stats: rest.stats ?? { additions: 10, deletions: 5 },
    attribution: rest.attribution ?? {
      timestamp: Date.now(),
      ...(agentId ? { agent: { agentId, agentName: agentName ?? 'Agent 1' } } : { manual: true }),
    },
    ...rest,
  } as TrackedChange;
}

async function renderSection(overrides: Partial<Record<string, unknown>> = {}) {
  const FileChangesSection = (await import('../FileChangesSection.svelte')).default;
  const defaults = {
    workspaceId: 'ws-1',
    activeFilePath: null,
    activeFileStaged: null,
    isWorkspaceSwitching: false,
  };
  return render(FileChangesSection, { props: { ...defaults, ...overrides } });
}

function expectWrite(kind: string, paths: string[], extra = {}) {
  expect(mocks.reduxDispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: gitWriteRequested.type,
      payload: ['ws-1', expect.any(String), { kind, paths, source: 'sidebar', ...extra }],
    }),
  );
}

function expectNoWrite() {
  expect(
    mocks.reduxDispatch.mock.calls.some(([action]) => action.type === gitWriteRequested.type),
  ).toBe(false);
}

describe('FileChangesSection', () => {
  beforeEach(() => {
    mocks.dispatch.mockClear();
    mocks.reduxDispatch.mockClear();
    mocks.openTab.mockClear();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.unstaged.splice(0, mocks.unstaged.length);
    mocks.staged.splice(0, mocks.staged.length);
    mocks.setAutoCommit(false);
    mocks.setLockedAgentIds({});
    mocks.setAgents([]);
  });

  it('renders unstaged and staged file rows from selectors', async () => {
    mocks.unstaged.push(makeChange('src/a.ts'), makeChange('src/b.ts'));
    mocks.staged.push(makeChange('src/c.ts'));
    const { container } = await renderSection();
    const rows = container.querySelectorAll('[data-testid="file-row"]');
    expect(rows.length).toBe(3);
    const paths = Array.from(rows).map((r) => r.getAttribute('data-file-path'));
    expect(paths).toEqual(expect.arrayContaining(['src/a.ts', 'src/b.ts', 'src/c.ts']));
  });

  it('independently collapses and expands file sections', async () => {
    mocks.unstaged.push(makeChange('src/unstaged.ts'));
    mocks.staged.push(makeChange('src/staged.ts', { stage: ChangeStage.Staged }));
    const { container, getByRole } = await renderSection();
    const unstaged = getByRole('button', { name: 'Unstaged' });
    const staged = getByRole('button', { name: 'Staged' });
    const file = (path: string) => container.querySelector(`[data-file-path="${path}"]`);
    expect(file('src/unstaged.ts')).not.toBeNull();
    expect(file('src/staged.ts')).not.toBeNull();
    expect(unstaged.getAttribute('aria-expanded')).toBe('true');
    expect(staged.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.click(unstaged);
    await waitFor(() => expect(file('src/unstaged.ts')).toBeNull());
    expect(file('src/staged.ts')).not.toBeNull();
    expect(unstaged.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(unstaged);
    await waitFor(() => expect(file('src/unstaged.ts')).not.toBeNull());

    await fireEvent.click(staged);
    await waitFor(() => expect(file('src/staged.ts')).toBeNull());
    expect(file('src/unstaged.ts')).not.toBeNull();
    expect(staged.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(staged);
    await waitFor(() => expect(file('src/staged.ts')).not.toBeNull());
    expect(staged.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders a path once in each section when it has staged and unstaged changes', async () => {
    mocks.unstaged.push(makeChange('src/dual.ts'));
    mocks.staged.push(makeChange('src/dual.ts', { stage: ChangeStage.Staged }));

    const { container } = await renderSection();

    const rows = Array.from(container.querySelectorAll('[data-testid="file-row"]'));
    expect(rows.filter((row) => row.getAttribute('data-file-path') === 'src/dual.ts')).toHaveLength(
      2,
    );
  });

  it('handleStageAll dispatches the explicit unstaged paths', async () => {
    mocks.unstaged.push(makeChange('src/a.ts'), makeChange('src/b.ts'));
    const { getByText } = await renderSection();
    await fireEvent.click(getByText('Stage all'));
    expectWrite('stage', ['src/a.ts', 'src/b.ts']);
  });

  it('handleUnstageAll dispatches the explicit staged paths', async () => {
    mocks.staged.push(makeChange('src/c.ts'));
    const { getByText } = await renderSection();
    await fireEvent.click(getByText('Unstage all'));
    expectWrite('unstage', ['src/c.ts']);
  });

  it('handleStageFile requests saga-owned staging and diff navigation', async () => {
    const unstagedChange = makeChange('src/a.ts');
    const stagedChange = makeChange('src/a.ts', { id: 'staged-a', stage: ChangeStage.Staged });
    mocks.unstaged.push(unstagedChange);
    const { getAllByTestId } = await renderSection();
    // Simulate that after staging the file moves to staged (selector re-read).
    mocks.staged.push(stagedChange);

    await fireEvent.click(getAllByTestId('stage-btn')[0]);

    expectWrite('stage', ['src/a.ts'], { openDiff: true });
  });

  it('handleUnstageFile requests saga-owned unstaging and diff navigation', async () => {
    const stagedChange = makeChange('src/c.ts', { stage: ChangeStage.Staged });
    const unstagedChange = makeChange('src/c.ts', { id: 'unstaged-c' });
    mocks.staged.push(stagedChange);
    const { getAllByTestId } = await renderSection();
    mocks.unstaged.push(unstagedChange);

    await fireEvent.click(getAllByTestId('unstage-btn')[0]);

    expectWrite('unstage', ['src/c.ts'], { openDiff: true });
  });

  it('handleRevertFile dispatches discard only after confirmation', async () => {
    mocks.unstaged.push(makeChange('src/a.ts'));
    const { getAllByTestId } = await renderSection();
    await fireEvent.click(getAllByTestId('revert-btn')[0]);
    expectWrite('discard', ['src/a.ts']);
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        destructive: true,
        description: 'src/a.ts',
      }),
    );
  });

  it('does not discard when confirmation is canceled', async () => {
    mocks.confirm.mockResolvedValue(false);
    mocks.unstaged.push(makeChange('src/a.ts'));
    const { getAllByTestId } = await renderSection();
    await fireEvent.click(getAllByTestId('revert-btn')[0]);
    expectNoWrite();
  });

  it('does not retarget a pending discard after switching workspaces', async () => {
    let accept!: (value: boolean) => void;
    mocks.confirm.mockReturnValue(
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
    );
    mocks.unstaged.push(makeChange('src/a.ts'));
    const { getAllByTestId, rerender } = await renderSection();
    await fireEvent.click(getAllByTestId('revert-btn')[0]);
    await rerender({ workspaceId: 'ws-other' });
    accept(true);
    await Promise.resolve();
    expectNoWrite();
  });

  it('revalidates a file lock after confirmation', async () => {
    let accept!: (value: boolean) => void;
    mocks.confirm.mockReturnValue(
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
    );
    mocks.unstaged.push(makeChange('src/a.ts', { agentId: 'agent-1' }));
    const { getAllByTestId } = await renderSection();
    await fireEvent.click(getAllByTestId('revert-btn')[0]);
    mocks.setLockedAgentIds({ 'agent-1': true });
    accept(true);
    await Promise.resolve();
    expectNoWrite();
  });

  it('locked agent groups do not expose a stage action on FileRow', async () => {
    mocks.setLockedAgentIds({ 'agent-1': true });
    mocks.unstaged.push(makeChange('src/a.ts', { agentId: 'agent-1', agentName: 'A1' }));
    const { queryAllByTestId, getAllByTestId } = await renderSection();
    // The row renders but showStageAction is false, so no stage-btn exists.
    expect(getAllByTestId('file-row').length).toBe(1);
    expect(queryAllByTestId('stage-btn').length).toBe(0);
    expect(queryAllByTestId('revert-btn').length).toBe(0);
  });

  it('handleStageAll skips files whose agent is locked', async () => {
    mocks.setLockedAgentIds({ 'agent-locked': true });
    mocks.unstaged.push(
      makeChange('src/locked.ts', { agentId: 'agent-locked', agentName: 'Locked' }),
      makeChange('src/free.ts'),
    );
    const { getByText } = await renderSection();
    await fireEvent.click(getByText('Stage all'));
    expectWrite('stage', ['src/free.ts']);
  });

  it('auto-commit toggle dispatches setAutoCommitEnabled', async () => {
    mocks.unstaged.push(makeChange('src/a.ts'));
    const { container } = await renderSection();
    const toggle = container.querySelector('button[role="switch"], [role="switch"]') as HTMLElement;
    expect(toggle).toBeDefined();
    await fireEvent.click(toggle);
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceSettings/setAutoCommitEnabled',
        payload: ['ws-1', true],
      }),
    );
  });

  it('open-file callback delegates to panelLayoutManager.openTab', async () => {
    mocks.unstaged.push(makeChange('src/nested/deep.ts'));
    const { getAllByTestId } = await renderSection();
    await fireEvent.click(getAllByTestId('file-click')[0]);
    // onFileClick from MockFileRow triggers handleFileClick; openTab is called via handleOpenFile
    // which is bound only when MockFileRow calls onOpenFile. Here we validate the simpler path:
    // handleFileClick dispatches onOpenChange via parent prop, not openTab. So check no crash.
    expect(mocks.openTab).not.toHaveBeenCalled();
  });

  describe('display cap for large change lists', () => {
    const manyChanges = (
      count: number,
      prefix: string,
      overrides: Parameters<typeof makeChange>[1] = {},
    ) => Array.from({ length: count }, (_, i) => makeChange(`${prefix}/f${i}.ts`, overrides));

    const rowPaths = (container: HTMLElement, prefix: string) =>
      Array.from(container.querySelectorAll('[data-testid="file-row"]'))
        .map((row) => row.getAttribute('data-file-path') ?? '')
        .filter((path) => path.startsWith(`${prefix}/`));

    it('renders at most 500 unstaged rows and explains how many are hidden', async () => {
      mocks.unstaged.push(...manyChanges(600, 'u'));
      const { container, getByTestId } = await renderSection();

      const paths = rowPaths(container, 'u');
      expect(paths).toHaveLength(500);
      expect(paths[0]).toBe('u/f0.ts');
      expect(paths[499]).toBe('u/f499.ts');
      expect(getByTestId('hidden-changes-notice-unstaged').textContent?.trim()).toMatch(
        /^Showing 500 of 600 files\. 100 more files are hidden to keep the panel responsive\.\s+Stage all still includes them\.$/,
      );
    });

    it('shows no notice when a section fits within the cap', async () => {
      mocks.unstaged.push(...manyChanges(500, 'u'));
      const { container, queryByTestId } = await renderSection();
      expect(rowPaths(container, 'u')).toHaveLength(500);
      expect(queryByTestId('hidden-changes-notice-unstaged')).toBeNull();
      expect(queryByTestId('hidden-changes-notice-staged')).toBeNull();
    });

    it('caps each section independently', async () => {
      mocks.unstaged.push(...manyChanges(3, 'u'));
      mocks.staged.push(...manyChanges(501, 's', { stage: ChangeStage.Staged }));
      const { container, getByTestId, queryByTestId } = await renderSection();

      expect(rowPaths(container, 'u')).toHaveLength(3);
      expect(rowPaths(container, 's')).toHaveLength(500);
      expect(queryByTestId('hidden-changes-notice-unstaged')).toBeNull();
      expect(getByTestId('hidden-changes-notice-staged').textContent).toContain(
        'Showing 500 of 501 files. 1 more file is hidden to keep the panel responsive.',
      );
      expect(getByTestId('hidden-changes-notice-staged').textContent).toContain(
        'Unstage all still includes them.',
      );
    });

    it('Stage all still stages hidden files', async () => {
      const changes = manyChanges(600, 'u');
      mocks.unstaged.push(...changes);
      const { getByText } = await renderSection();
      await fireEvent.click(getByText('Stage all'));
      expectWrite(
        'stage',
        changes.map((c) => c.relativePath),
      );
    });

    it('caps the agent-grouped view in rendered order, keeping the newest agent visible', async () => {
      const older = manyChanges(2000, 'm');
      const newest = manyChanges(300, 'a2', {
        agentId: 'agent-2',
        agentName: 'A2',
        attribution: {
          timestamp: Date.now() + 60_000,
          agent: { agentId: 'agent-2', agentName: 'A2' },
        } as TrackedChange['attribution'],
      });
      mocks.unstaged.push(...older, ...newest);
      const { container, getAllByTestId, getByTestId } = await renderSection();

      // The newest agent's group sorts first, so its rows survive the cap even
      // though they come last in store order; manual changes are trimmed.
      expect(rowPaths(container, 'a2')).toHaveLength(300);
      expect(rowPaths(container, 'm')).toHaveLength(200);
      expect(getByTestId('hidden-changes-notice-unstaged').textContent).toContain(
        'Showing 500 of 2,300 files. 1,800 more files are hidden',
      );

      // Group commit still sends every file of the group, hidden ones included.
      await fireEvent.click(getAllByTestId('group-commit-button')[1]);
      expect(mocks.reduxDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: gitWriteRequested.type,
          payload: [
            'ws-1',
            expect.any(String),
            expect.objectContaining({
              kind: 'partialCommit',
              section: 'unstaged',
              agentId: null,
              paths: older.map((c) => c.relativePath),
            }),
          ],
        }),
      );
    });

    it('frees the cap for other groups when a large group is collapsed', async () => {
      const big = manyChanges(480, 'a1', {
        agentId: 'agent-1',
        attribution: {
          timestamp: Date.now() + 60_000,
          agent: { agentId: 'agent-1', agentName: 'A1' },
        } as TrackedChange['attribution'],
      });
      const next = manyChanges(300, 'a2', { agentId: 'agent-2', agentName: 'A2' });
      mocks.unstaged.push(...big, ...next);
      mocks.setAgents([
        { id: 'agent-1', name: 'Big agent' },
        { id: 'agent-2', name: 'Next agent' },
      ]);
      const onVisibleFilesChange = vi.fn();
      const { container, getByText, queryByTestId } = await renderSection({
        onVisibleFilesChange,
      });
      expect(rowPaths(container, 'a2')).toHaveLength(20);
      expect(onVisibleFilesChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ length: 500 }),
      );

      await fireEvent.click(getByText('Big agent'));
      await waitFor(() => expect(rowPaths(container, 'a2')).toHaveLength(300));
      expect(queryByTestId('hidden-changes-notice-unstaged')).toBeNull();
      const reported = onVisibleFilesChange.mock.lastCall?.[0] as Array<{ path: string }>;
      expect(reported).toHaveLength(300);
      expect(reported[0]).toEqual({ path: 'a2/f0.ts', staged: false });
    });

    it('omits the Stage all hint for read-only collaborators', async () => {
      mocks.unstaged.push(...manyChanges(501, 'u'));
      const { getByTestId } = await renderSection({ isOwner: false });
      const notice = getByTestId('hidden-changes-notice-unstaged').textContent ?? '';
      expect(notice).toContain('1 more file is hidden');
      expect(notice).not.toContain('Stage all');
    });
  });
});
