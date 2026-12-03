/**
 * @vitest-environment jsdom
 *
 * BranchSelector regression tests (P3 FE audit / 4C-4): branch lists come from
 * the daemon only — `git.getBranches` for local repos, `github.branches.list`
 * (via `appClient.integrations.githubBranches`) for URL-only GitHub repos.
 * A fetch failure renders an explicit error/auth state and NEVER the old
 * fabricated ['main','master',...] fallback.
 */
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { waitForLayerExit } from '../../../../../test/layer-exit';
import { flushSync } from 'svelte';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const {
  mockGetBranches,
  mockBranchStatus,
  mockGithubBranches,
  mockGithubBranchesCached,
  mockToastError,
  mockSettingsGet,
  debugFlags,
  savedBranchByRepo,
  connectionFixture,
} = vi.hoisted(() => ({
  mockGetBranches: vi.fn(),
  mockBranchStatus: vi.fn(async () => null),
  mockGithubBranches: vi.fn(),
  mockGithubBranchesCached: vi.fn(),
  mockToastError: vi.fn(),
  mockSettingsGet: vi.fn(),
  // Mutable knobs for the module-level mocks below. Tests arm form
  // persistence + a saved branch; both are reset in beforeEach.
  debugFlags: {} as Record<string, boolean>,
  savedBranchByRepo: {} as Record<string, string>,
  connectionFixture: {
    state: {
      connections: { hasReceivedList: true, windowBackendId: 'host-a' },
      daemonHealth: { health: 'healthy', connectionGeneration: 1 },
      workspaceEvents: { subscriptionGeneration: 1 },
    },
    emit: () => {},
  },
}));

vi.mock('$lib/client', () => ({
  appClient: {
    git: { getBranches: mockGetBranches, branchStatus: mockBranchStatus },
    settings: { get: mockSettingsGet },
    integrations: {
      githubBranches: mockGithubBranches,
      githubBranchesCached: mockGithubBranchesCached,
    },
  },
}));

vi.mock('$lib/components/ui/toast', () => ({
  toast: { error: mockToastError, success: vi.fn(), warning: vi.fn(), message: vi.fn() },
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const module = createAppStoreMockModule({
    state: () => connectionFixture.state,
    dedupeEmits: true,
    // Mirror the real reducer: persisting a branch updates the saved map
    // (this is exactly the clobbering the reconciliation fix guards against).
    dispatch: (action: { type?: string; payload?: [string, string] }) => {
      if (action?.type === 'workspaceInitializer/setBranchForRepo' && action.payload) {
        const [repoPath, branch] = action.payload;
        savedBranchByRepo[repoPath] = branch;
      }
    },
  });
  connectionFixture.emit = module.store.emitState;
  return module;
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => {
    const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
    const store = createAppStoreMock({ state: {} });
    return {
      // Return the shared mutable map so dispatched saves are visible to the
      // component's `$branchByRepo$` reads without a store re-emit.
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
      >()),
      selectWorkspaceInitializerBranchByRepo: store.createSelector(() => savedBranchByRepo),
    };
  },
);

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const store = createAppStoreMock({ state: {} });
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace/workspace-selectors')
    >()),
    selectWorkspaceItems: store.createSelector(() => []),
  };
});

// The connected person owns the host, so nothing gates a settings read.
vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('$store/renderer/slices/principal/principal-selectors')>();
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const store = createAppStoreMock({ state: {} });
  return {
    ...actual,
    selectHostRole: store.createSelector(() => 'owner'),
    selectPrincipalActionContext: store.createSelector(() => 'host-a:owner'),
  };
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-slice')
    >()),
    setWorkspaceInitializerBranchForRepo: (repoPath: string, branch: string) => ({
      type: 'workspaceInitializer/setBranchForRepo',
      payload: [repoPath, branch],
    }),
  }),
);

// Debug toggles (branch caching, form persistence, simulated delays) default
// off; tests opt in via `debugFlags`.
vi.mock('$lib/config/debug', () => ({
  debugConfig: { get: (key: string) => debugFlags[key] ?? false },
}));
vi.mock('$lib/utils/performance', () => ({
  performanceMonitor: { start: vi.fn(), end: vi.fn() },
}));

import { m } from '$shared/paraglide/messages.js';
import BranchSelector from '../BranchSelector.svelte';
import { pushEscapeLayer } from '$lib/utils/escapeLayers';

/** Open the dropdown by clicking the select trigger (first button rendered). */
async function openDropdown(container: HTMLElement) {
  const trigger = container.querySelector('button');
  expect(trigger).toBeTruthy();
  await fireEvent.click(trigger!);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox')));
}

/** A promise the test resolves manually (to hold the fresh GitHub API list open). */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('BranchSelector (daemon-backed branch listing, no fabricated fallbacks)', () => {
  beforeEach(() => {
    mockGetBranches.mockReset();
    mockBranchStatus.mockReset().mockResolvedValue(null);
    mockGithubBranches.mockReset();
    mockGithubBranchesCached.mockReset();
    mockToastError.mockReset();
    mockSettingsGet.mockReset().mockResolvedValue({ path: 'workspace.any', value: true });
    for (const key of Object.keys(debugFlags)) delete debugFlags[key];
    for (const key of Object.keys(savedBranchByRepo)) delete savedBranchByRepo[key];
    // Default: cold cache — the cached-first path is a no-op unless a test arms it.
    mockGithubBranchesCached.mockResolvedValue({ cached: false, branches: [] });
    connectionFixture.state = {
      connections: { hasReceivedList: true, windowBackendId: 'host-a' },
      daemonHealth: { health: 'healthy', connectionGeneration: 1 },
      workspaceEvents: { subscriptionGeneration: 1 },
    };
  });

  describe('branch replies belong to the connected host and repository', () => {
    const listing = (branch: string, remoteBranches: string[] = []) => ({
      branches: [branch],
      remoteBranches,
      defaultBranch: branch,
      currentBranch: branch,
    });
    const settle = async (milliseconds = 0) => {
      await vi.advanceTimersByTimeAsync(milliseconds);
      flushSync();
    };
    const switchHost = (host = 'host-b', health = 'healthy') => {
      connectionFixture.state = {
        connections: { hasReceivedList: true, windowBackendId: host },
        daemonHealth: {
          health,
          connectionGeneration: connectionFixture.state.daemonHealth.connectionGeneration + 1,
        },
        workspaceEvents: {
          subscriptionGeneration:
            connectionFixture.state.workspaceEvents.subscriptionGeneration + 1,
        },
      };
      connectionFixture.emit();
      flushSync();
    };

    beforeEach(() => {
      vi.useFakeTimers();
      debugFlags.enableBranchCaching = true;
      debugFlags.enableFormPersistence = true;
    });

    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it.each(['during debounce', 'after current response'])(
      'rejects host A listing %s after switching to host B',
      async (timing) => {
        const old = deferred<ReturnType<typeof listing>>();
        const requests: string[] = [];
        mockGetBranches.mockImplementation(() => {
          const host = connectionFixture.state.connections.windowBackendId;
          requests.push(host);
          return host === 'host-a' ? old.promise : Promise.resolve(listing('host-b-main'));
        });
        const onchange = vi.fn();
        const onBranchesLoaded = vi.fn();
        const { container, rerender } = render(BranchSelector, {
          props: { repoPath: '/tmp/repo', repoType: 'local', onchange, onBranchesLoaded },
        });
        flushSync();
        await settle(150);
        expect(requests).toEqual(['host-a']);
        switchHost();
        if (timing === 'after current response') await settle(150);
        const changesBeforeOldReply = onchange.mock.calls.length;
        const notificationsBeforeOldReply = onBranchesLoaded.mock.calls.length;
        old.resolve(listing('host-a-main'));
        await settle();
        expect.soft(onchange).toHaveBeenCalledTimes(changesBeforeOldReply);
        expect.soft(onBranchesLoaded).toHaveBeenCalledTimes(notificationsBeforeOldReply);
        expect.soft(savedBranchByRepo['/tmp/repo']).not.toBe('host-a-main');
        if (timing === 'during debounce') await settle(150);
        expect.soft(requests).toEqual(['host-a', 'host-b']);
        expect
          .soft(onchange.mock.calls.map(([event]) => event.detail.branch))
          .toEqual(['host-b-main']);
        expect.soft(container.querySelector('button')?.textContent).toContain('host-b-main');
        // Returning to the repository exercises the observable cache result.
        await rerender({ repoPath: '' });
        await rerender({ repoPath: '/tmp/repo' });
        await settle(150);
        expect.soft(requests).toEqual(['host-a', 'host-b']);
        expect.soft(onBranchesLoaded.mock.lastCall?.[0].branches).toEqual(['host-b-main']);
        // Selecting a branch never saves it; New space saves the branch only on create.
        expect(savedBranchByRepo['/tmp/repo']).toBeUndefined();
      },
    );

    it.each(['cleared', 'changed', 'unavailable'])(
      'drops a pending listing when its repository is %s',
      async (change) => {
        const old = deferred<ReturnType<typeof listing>>();
        mockGetBranches.mockReturnValueOnce(old.promise).mockResolvedValue(listing('new-main'));
        const onchange = vi.fn();
        const onBranchesLoaded = vi.fn();
        const { rerender } = render(BranchSelector, {
          props: { repoPath: '/tmp/repo', repoType: 'local', onchange, onBranchesLoaded },
        });
        flushSync();
        await settle(150);
        if (change === 'unavailable') switchHost('host-a', 'down');
        else await rerender({ repoPath: change === 'cleared' ? '' : '/tmp/other' });
        old.resolve(listing('old-main'));
        await settle();
        expect.soft(onchange).not.toHaveBeenCalled();
        expect.soft(onBranchesLoaded).not.toHaveBeenCalled();
        expect.soft(Object.values(savedBranchByRepo)).not.toContain('old-main');
        await settle(150);
        expect(mockGetBranches).toHaveBeenCalledTimes(change === 'changed' ? 2 : 1);
        if (change === 'changed') {
          expect(mockGetBranches).toHaveBeenLastCalledWith('/tmp/other', true);
          expect(onchange.mock.lastCall?.[0].detail.branch).toBe('new-main');
          expect(savedBranchByRepo['/tmp/other']).toBeUndefined();
        }
      },
    );

    it('does not begin a branch read while the connection is unavailable', async () => {
      connectionFixture.state.daemonHealth.health = 'down';
      mockGetBranches.mockResolvedValue(listing('connected-main'));
      render(BranchSelector, { props: { repoPath: '/tmp/repo', repoType: 'local' } });
      flushSync();
      await settle(150);
      expect.soft(mockGetBranches).not.toHaveBeenCalled();
      switchHost();
      await settle(150);
      expect(mockGetBranches).toHaveBeenCalledTimes(1);
      expect(document.querySelector('button')?.textContent).toContain('connected-main');
      expect(savedBranchByRepo['/tmp/repo']).toBeUndefined();
    });

    it('rejects the previous connection generation when the same host reconnects', async () => {
      const old = deferred<ReturnType<typeof listing>>();
      mockGetBranches
        .mockReturnValueOnce(old.promise)
        .mockResolvedValue(listing('reconnected-main'));
      const onchange = vi.fn();
      render(BranchSelector, { props: { repoPath: '/tmp/repo', repoType: 'local', onchange } });
      flushSync();
      await settle(150);
      switchHost('host-a');
      old.resolve(listing('old-generation'));
      await settle(150);
      expect.soft(mockGetBranches).toHaveBeenCalledTimes(2);
      expect
        .soft(onchange.mock.calls.map(([event]) => event.detail.branch))
        .toEqual(['reconnected-main']);
      expect(savedBranchByRepo['/tmp/repo']).toBeUndefined();
    });

    it('ignores a previous-host remote listing while the new host remote request is pending', async () => {
      const remoteToggle = () =>
        Array.from(document.querySelectorAll('button')).find(
          (button) =>
            button.textContent?.trim() === m.workspace_branchSelector_remoteBranches_label(),
        )!;
      const oldRemote = deferred<ReturnType<typeof listing>>();
      const currentRemote = deferred<ReturnType<typeof listing>>();
      mockGetBranches
        .mockResolvedValueOnce(listing('a-main'))
        .mockReturnValueOnce(oldRemote.promise)
        .mockResolvedValueOnce(listing('b-main'))
        .mockReturnValueOnce(currentRemote.promise);
      const { container, rerender } = render(BranchSelector, {
        props: { repoPath: '/tmp/repo', repoType: 'local' },
      });
      flushSync();
      await settle(150);
      await fireEvent.click(container.querySelector('button')!);
      await settle(20);
      await fireEvent.click(remoteToggle());
      await settle();
      expect(mockGetBranches).toHaveBeenCalledTimes(2);
      await fireEvent.keyDown(screen.getByPlaceholderText('Search or enter branch name...'), {
        key: 'Escape',
      });
      switchHost();
      await settle(150);
      await fireEvent.click(container.querySelector('button')!);
      await settle(20);
      await fireEvent.click(remoteToggle());
      await settle();
      expect.soft(mockGetBranches).toHaveBeenCalledTimes(4);
      oldRemote.resolve(listing('a-main', ['origin/a-only']));
      await settle();
      expect.soft(screen.queryByText('origin/a-only')).toBeNull();
      expect.soft(screen.queryByText(m.ui_combobox_loadingOptions_message())).not.toBeNull();
      currentRemote.resolve(listing('b-main', ['origin/b-only']));
      await settle();
      expect.soft(screen.queryByText('origin/b-only')).not.toBeNull();
      await fireEvent.keyDown(screen.getByPlaceholderText('Search or enter branch name...'), {
        key: 'Escape',
      });
      await rerender({ repoPath: '' });
      await rerender({ repoPath: '/tmp/repo' });
      await settle(150);
      await fireEvent.click(container.querySelector('button')!);
      await settle(20);
      await fireEvent.click(remoteToggle());
      expect.soft(screen.queryByText('origin/a-only')).toBeNull();
      expect(screen.queryByText('origin/b-only')).not.toBeNull();
    });
  });

  it('local repo: renders an error state and no fake branches when git.getBranches fails', async () => {
    mockGetBranches.mockResolvedValue(null); // live seam folds errors to null
    const onchange = vi.fn();
    const { container } = render(BranchSelector, {
      props: { repoPath: '/tmp/repo', repoType: 'local', onchange },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    await openDropdown(container);
    // "Failed to fetch branches" maps to the friendly enter-manually message.
    await waitFor(() =>
      expect(
        screen.getByText('Network error. Check connection or enter branch manually.'),
      ).toBeTruthy(),
    );

    // The old fabricated ['main','master','develop',...] list must never render.
    expect(screen.queryByText('master')).toBeNull();
    expect(screen.queryByText('develop')).toBeNull();
    expect(onchange).not.toHaveBeenCalled();

    const manualInput = screen.getByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(manualInput, { target: { value: 'manual-recovery' } });
    await fireEvent.keyDown(manualInput, { key: 'Enter' });
    expect(onchange).toHaveBeenCalledOnce();
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'manual-recovery', explicit: true });
  });

  it('local repo: auto-selects the daemon-reported non-main current branch', async () => {
    mockGetBranches.mockResolvedValue({
      branches: ['master'],
      remoteBranches: [],
      defaultBranch: 'master',
      currentBranch: 'master',
    });
    const onchange = vi.fn();

    render(BranchSelector, {
      props: { repoPath: '/tmp/non-main-repo', repoType: 'local', value: '', onchange },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/non-main-repo', true));
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'master' });
  });

  it('local repo: an explicit branch pick is reported but not saved as the repo preference', async () => {
    debugFlags.enableFormPersistence = true;
    mockGetBranches.mockResolvedValue({
      branches: ['main', 'feature'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'main',
    });
    const onchange = vi.fn();
    const { container } = render(BranchSelector, {
      props: { repoPath: '/tmp/repo', repoType: 'local', value: '', onchange },
    });
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    await openDropdown(container);
    await fireEvent.pointerUp(await screen.findByRole('option', { name: /^feature/ }), {
      pointerType: 'mouse',
    });
    expect(onchange.mock.lastCall?.[0].detail).toEqual({ branch: 'feature', explicit: true });
    // New space saves the branch for the repo only when a workspace is created.
    expect(savedBranchByRepo['/tmp/repo']).toBeUndefined();
  });

  it('Escape dismisses the whole picker without dismissing its parent or accepting composition', async () => {
    mockGetBranches.mockResolvedValue({ branches: ['main'], currentBranch: 'main' });
    const closeParent = vi.fn();
    const release = pushEscapeLayer(closeParent);
    try {
      const { container } = render(BranchSelector, {
        props: { repoPath: '/tmp/repo', repoType: 'local' },
      });
      await openDropdown(container);
      const input = screen.getByRole('combobox');
      await fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
      expect(screen.getByRole('dialog')).toBeTruthy();
      await fireEvent.keyDown(input, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(closeParent).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(container.querySelector('button'));
    } finally {
      release();
    }
  });

  it('local repo: a branch listing that settles after typing keeps the filter so Enter commits it', async () => {
    const listing = deferred<{
      branches: string[];
      remoteBranches: string[];
      defaultBranch: string;
      currentBranch: string;
    }>();
    mockGetBranches.mockReturnValue(listing.promise);
    const onchange = vi.fn();
    const { container } = render(BranchSelector, {
      props: { repoPath: '/tmp/repo', repoType: 'local', value: '', onchange },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feature/task-29' } });

    // The pending fetch lands after the user typed: its auto-selection must not
    // wipe the filter (#5329).
    listing.resolve({
      branches: ['main', 'feature/task-29'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'main',
    });
    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(1));
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'main' });
    expect((searchInput as HTMLInputElement).value).toBe('feature/task-29');

    await fireEvent.keyDown(searchInput, { key: 'Enter' });
    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(2));
    expect(onchange.mock.calls[1][0].detail).toEqual({ branch: 'feature/task-29', explicit: true });
  });

  it('local repo: enabling isolation keeps the menu open and restores branch selection', async () => {
    mockGetBranches.mockResolvedValue({
      branches: ['main'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'main',
    });
    const onSkipIsolationChange = vi.fn();
    const { container, rerender } = render(BranchSelector, {
      props: {
        repoPath: '/tmp/repo',
        repoType: 'local',
        value: 'main',
        skipIsolation: true,
        onSkipIsolationChange,
      },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    const trigger = container.querySelector('button')!;
    await fireEvent.click(trigger);
    const toggle = await screen.findByRole('switch', {
      name: m.workspace_branchSelector_isolation_label({ isolationLabel: 'worktree' }),
    });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    await fireEvent.click(toggle);
    await waitFor(() => expect(onSkipIsolationChange).toHaveBeenCalledWith(false));
    await rerender({ skipIsolation: false });
    await screen.findByRole('combobox');
    expect(document.activeElement).toBe(toggle);
  });

  it('local repo: the isolation switch always offers a worktree and reads no setting', async () => {
    mockGetBranches.mockResolvedValue({
      branches: ['main'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'main',
    });
    const { container } = render(BranchSelector, {
      props: {
        repoPath: '/tmp/repo',
        repoType: 'local',
        value: 'main',
        skipIsolation: true,
        onSkipIsolationChange: vi.fn(),
      },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    await fireEvent.click(container.querySelector('button')!);
    await screen.findByRole('switch', {
      name: m.workspace_branchSelector_isolation_label({ isolationLabel: 'worktree' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    expect(
      screen.getByRole('switch', {
        name: m.workspace_branchSelector_isolation_label({ isolationLabel: 'worktree' }),
      }),
    ).toBeTruthy();
    expect(mockSettingsGet).not.toHaveBeenCalled();
  });

  it('local repo: turning isolation off works in the folder on its current branch without switching', async () => {
    mockGetBranches.mockResolvedValue({
      branches: ['main', 'feature/x'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'feature/x',
    });
    const onSkipIsolationChange = vi.fn();
    const onchange = vi.fn();
    const { container, rerender } = render(BranchSelector, {
      props: {
        repoPath: '/tmp/repo',
        repoType: 'local',
        value: 'main',
        skipIsolation: false,
        rowLabel: 'Branch',
        onSkipIsolationChange,
        onchange,
      },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    await fireEvent.click(container.querySelector('button')!);
    const toggle = await screen.findByRole('switch', {
      name: m.workspace_branchSelector_isolation_label({ isolationLabel: 'worktree' }),
    });
    expect((toggle as HTMLButtonElement).getAttribute('aria-checked')).toBe('true');

    await fireEvent.click(toggle);
    await waitFor(() => expect(onSkipIsolationChange).toHaveBeenLastCalledWith(true));
    // Direct mode takes the folder's checked-out branch as-is; the git client
    // exposes no checkout here, so any branch switch would throw.
    await waitFor(() =>
      expect(onchange.mock.calls.at(-1)?.[0].detail).toEqual({
        branch: 'feature/x',
        explicit: true,
      }),
    );
    await rerender({ skipIsolation: true, value: 'feature/x' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(await screen.findByText(m.workspace_branchSelector_folderBranch_label())).toBeTruthy();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  // Isolation off works in the folder on its current branch, whichever control
  // turned it off (the folder-picker git switch or this selector).
  it('local repo: isolation turned off elsewhere selects the folder’s current branch', async () => {
    mockGetBranches.mockResolvedValue({
      branches: ['main', 'feature'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'feature',
    });
    const onchange = vi.fn();
    const onSkipIsolationChange = vi.fn();
    const { rerender } = render(BranchSelector, {
      props: {
        repoPath: '/tmp/repo',
        repoType: 'local',
        value: 'main',
        skipIsolation: false,
        onchange,
        onSkipIsolationChange,
      },
    });
    await waitFor(() => expect(mockGetBranches).toHaveBeenCalledWith('/tmp/repo', true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onchange.mock.lastCall?.[0].detail.branch).not.toBe('feature');

    await rerender({ skipIsolation: true });
    await waitFor(() =>
      expect(onchange.mock.lastCall?.[0].detail).toEqual({ branch: 'feature', explicit: true }),
    );
    expect(onSkipIsolationChange).not.toHaveBeenCalled();
  });

  it.each([
    ['explicit', true],
    ['persisted', false],
  ])('local repo: keeps a valid %s branch authoritative', async (_, explicit) => {
    debugFlags.enableFormPersistence = !explicit;
    savedBranchByRepo['/tmp/non-main-repo'] = explicit ? '' : 'release';
    mockGetBranches.mockResolvedValue({
      branches: ['master', 'release'],
      remoteBranches: [],
      defaultBranch: 'master',
      currentBranch: 'master',
    });
    const onchange = vi.fn();

    render(BranchSelector, {
      props: {
        repoPath: '/tmp/non-main-repo',
        repoType: 'local',
        value: explicit ? 'release' : '',
        onchange,
      },
    });

    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'release' });
  });

  it('GitHub-URL repo: lists daemon branches and auto-selects the default branch', async () => {
    mockGithubBranches.mockResolvedValue({
      branches: ['dev', 'feat/x'],
      defaultBranch: 'dev',
    });
    const onchange = vi.fn();
    render(BranchSelector, {
      props: {
        repoPath: 'octo/intent',
        repoType: 'github',
        githubUrl: 'https://github.com/octo/intent',
        onchange,
      },
    });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'dev' });
  });

  it('GitHub-URL repo: failure renders the error state, never fabricated branches', async () => {
    mockGithubBranches.mockRejectedValue(new Error('rate limit exceeded'));
    const onchange = vi.fn();
    const { container } = render(BranchSelector, {
      props: {
        repoPath: 'octo/intent',
        repoType: 'github',
        githubUrl: 'https://github.com/octo/intent',
        onchange,
      },
    });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalled());
    await openDropdown(container);
    await waitFor(() =>
      expect(
        screen.getByText('GitHub API rate limit exceeded. Please wait or enter branch manually.'),
      ).toBeTruthy(),
    );
    expect(screen.getByText('You can still type a branch name manually above.')).toBeTruthy();
    expect(screen.queryByText('main')).toBeNull();
    expect(onchange).not.toHaveBeenCalled();
  });

  it('trigger shows an inline intent mark with an sr-only label while branches load', async () => {
    let resolveBranches!: (value: unknown) => void;
    mockGetBranches.mockReturnValue(new Promise((resolve) => (resolveBranches = resolve)));
    const { container } = render(BranchSelector, {
      props: { repoPath: '/tmp/repo', repoType: 'local' },
    });

    const trigger = container.querySelector('button');
    expect(trigger).toBeTruthy();
    // The loader appears as soon as the (debounced) fetch is scheduled — it must
    // cover the debounce delay before git.getBranches is actually called.
    await waitFor(() =>
      expect(trigger!.querySelector('[data-slot="intent-mark-loader"]')).toBeTruthy(),
    );
    if (mockGetBranches.mock.calls.length === 0) {
      // Still inside the debounce window: the loader is already visible.
      expect(trigger!.querySelector('[data-slot="intent-mark-loader"]')).toBeTruthy();
    }

    // The intent mark replaces the old pulse skeleton and persists while the fetch is in flight.
    await waitFor(() => expect(mockGetBranches).toHaveBeenCalled());
    expect(trigger!.querySelector('[data-slot="intent-mark-loader"]')).toBeTruthy();
    expect(trigger!.querySelector('.animate-pulse')).toBeNull();
    // Accessible loading label.
    expect(screen.getByText('Waiting for branch selection...')).toBeTruthy();

    resolveBranches(null);
  });

  it('GitHub-URL repo: "GitHub is not configured." maps to the connect-GitHub auth state', async () => {
    mockGithubBranches.mockRejectedValue(new Error('GitHub is not configured.'));
    render(BranchSelector, {
      props: {
        repoPath: 'octo/intent',
        repoType: 'github',
        githubUrl: 'https://github.com/octo/intent',
      },
    });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalled());
    // The trigger itself surfaces the auth hint (no dropdown needed).
    await waitFor(() => expect(screen.getByText('Connect GitHub')).toBeTruthy());
  });

  describe('toasts branch fetch failures', () => {
    it('GitHub-URL repo: a rate-limit rejection toasts the rate-limit message once', async () => {
      mockGithubBranches.mockRejectedValue(new Error('rate limit exceeded'));
      render(BranchSelector, {
        props: {
          repoPath: 'octo/intent',
          repoType: 'github',
          githubUrl: 'https://github.com/octo/intent',
        },
      });

      await waitFor(() => expect(mockToastError).toHaveBeenCalled());
      expect(mockToastError).toHaveBeenCalledTimes(1);
      expect(mockToastError).toHaveBeenCalledWith(m.workspace_branchSelector_rateLimit_error());
    });

    it('local repo: a git.getBranches failure toasts the network message once', async () => {
      mockGetBranches.mockResolvedValue(null);
      render(BranchSelector, { props: { repoPath: '/tmp/repo', repoType: 'local' } });

      await waitFor(() => expect(mockToastError).toHaveBeenCalled());
      expect(mockToastError).toHaveBeenCalledTimes(1);
      expect(mockToastError).toHaveBeenCalledWith(m.workspace_branchSelector_network_error());
    });

    it('GitHub-URL repo: a not-found rejection toasts the no-access message once', async () => {
      mockGithubBranches.mockRejectedValue(new Error('Repository not found'));
      render(BranchSelector, {
        props: {
          repoPath: 'octo/intent',
          repoType: 'github',
          githubUrl: 'https://github.com/octo/intent',
        },
      });

      await waitFor(() => expect(mockToastError).toHaveBeenCalled());
      expect(mockToastError).toHaveBeenCalledTimes(1);
      expect(mockToastError).toHaveBeenCalledWith(m.workspace_branchSelector_noAccess_error());
    });

    it('GitHub-URL repo: the not-configured auth state does not toast', async () => {
      mockGithubBranches.mockRejectedValue(new Error('GitHub is not configured.'));
      render(BranchSelector, {
        props: {
          repoPath: 'octo/intent',
          repoType: 'github',
          githubUrl: 'https://github.com/octo/intent',
        },
      });

      await waitFor(() => expect(screen.getByText('Connect GitHub')).toBeTruthy());
      expect(mockToastError).not.toHaveBeenCalled();
    });
  });
});

describe('BranchSelector (cached-first GitHub load, github.branches.listCached §5.27)', () => {
  beforeEach(() => {
    mockGetBranches.mockReset();
    mockGithubBranches.mockReset();
    mockGithubBranchesCached.mockReset();
    for (const key of Object.keys(debugFlags)) delete debugFlags[key];
    for (const key of Object.keys(savedBranchByRepo)) delete savedBranchByRepo[key];
  });

  const githubProps = {
    repoPath: 'octo/intent',
    repoType: 'github' as const,
    githubUrl: 'https://github.com/octo/intent',
  };

  it.each(['main', 'trunk'])(
    'selects the reported default %s outside the first page, including a component cache hit',
    async (defaultBranch) => {
      debugFlags.enableBranchCaching = true;
      mockGithubBranchesCached.mockResolvedValue({ cached: false, branches: [] });
      mockGithubBranches.mockResolvedValue({ branches: ['app-review', 'feat/x'], defaultBranch });
      const onchange = vi.fn();
      const { rerender } = render(BranchSelector, { props: { ...githubProps, onchange } });

      await waitFor(() => expect(onchange).toHaveBeenCalledTimes(1));
      expect(onchange.mock.lastCall![0].detail.branch).toBe(defaultBranch);
      // Revisit the repository with no incoming selection: the component's
      // cache holds a page, not the complete set of branches either.
      await rerender({ repoPath: '', githubUrl: undefined });
      await rerender(githubProps);
      await waitFor(() => expect(onchange).toHaveBeenCalledTimes(2));
      expect(onchange.mock.lastCall![0].detail.branch).toBe(defaultBranch);
      expect(mockGithubBranches).toHaveBeenCalledTimes(1);
    },
  );

  it('reconciles an echoed app-review selection to main outside the fresh first page', async () => {
    debugFlags.enableFormPersistence = true;
    mockGithubBranchesCached.mockResolvedValue({ cached: true, branches: ['app-review'] });
    const fresh = deferred<{ branches: string[]; defaultBranch: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const onBranchesLoaded = vi.fn();
    const { rerender } = render(BranchSelector, {
      props: { ...githubProps, onchange, onBranchesLoaded },
    });

    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(1));
    expect(onchange.mock.lastCall![0].detail.branch).toBe('app-review');
    await rerender({ value: 'app-review' });
    fresh.resolve({ branches: ['app-review', 'feat/x'], defaultBranch: 'main' });
    await waitFor(() =>
      expect(onBranchesLoaded).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultBranch: 'main' }),
      ),
    );
    expect(onchange.mock.lastCall![0].detail.branch).toBe('main');
    expect(savedBranchByRepo[githubProps.repoPath]).toBeUndefined();
  });

  it.each([
    { cachedDefault: undefined, freshDefault: 'main' },
    { cachedDefault: 'aaa-feature', freshDefault: 'main' },
    { cachedDefault: undefined, freshDefault: 'trunk' },
  ])(
    'reconciles a parent-echoed cached default $cachedDefault to $freshDefault',
    async ({ cachedDefault, freshDefault }) => {
      debugFlags.enableFormPersistence = true;
      const branches = ['aaa-feature', freshDefault];
      mockGithubBranchesCached.mockResolvedValue({
        cached: true,
        branches,
        defaultBranch: cachedDefault,
      });
      const fresh = deferred<{ branches: string[]; defaultBranch: string }>();
      mockGithubBranches.mockReturnValue(fresh.promise);
      const onchange = vi.fn();
      const onBranchesLoaded = vi.fn();
      const { rerender } = render(BranchSelector, {
        props: { ...githubProps, onchange, onBranchesLoaded },
      });

      await waitFor(() => expect(onchange).toHaveBeenCalled());
      expect(onchange.mock.lastCall![0].detail.branch).toBe('aaa-feature');
      // The clone dialog feeds every onchange back into value, including
      // automatic selections. A nonempty value is not proof of user intent.
      await rerender({ value: onchange.mock.lastCall![0].detail.branch });

      fresh.resolve({ branches, defaultBranch: freshDefault });
      await waitFor(() =>
        expect(onBranchesLoaded).toHaveBeenLastCalledWith(
          expect.objectContaining({ defaultBranch: freshDefault }),
        ),
      );
      expect(onchange.mock.lastCall![0].detail.branch).toBe(freshDefault);
      expect(savedBranchByRepo[githubProps.repoPath]).toBeUndefined();
    },
  );

  it.each(['aaa-feature', 'release'])(
    'preserves an explicit choice of %s while the fresh default loads',
    async (pickedBranch) => {
      const branches = ['aaa-feature', 'main', 'release'];
      mockGithubBranchesCached.mockResolvedValue({ cached: true, branches });
      const fresh = deferred<{ branches: string[]; defaultBranch: string }>();
      mockGithubBranches.mockReturnValue(fresh.promise);
      const onchange = vi.fn();
      const onBranchesLoaded = vi.fn();
      const { container, rerender } = render(BranchSelector, {
        props: { ...githubProps, onchange, onBranchesLoaded },
      });

      await waitFor(() => expect(onchange).toHaveBeenCalled());
      await rerender({ value: onchange.mock.lastCall![0].detail.branch });
      await openDropdown(container);
      const choice = await screen.findByRole('option', { name: new RegExp(pickedBranch) });
      await fireEvent.pointerUp(choice, { pointerType: 'mouse' });
      expect(onchange.mock.lastCall![0].detail.branch).toBe(pickedBranch);
      await rerender({ value: onchange.mock.lastCall![0].detail.branch });

      fresh.resolve({ branches, defaultBranch: 'main' });
      await waitFor(() =>
        expect(onBranchesLoaded).toHaveBeenLastCalledWith(
          expect.objectContaining({ defaultBranch: 'main' }),
        ),
      );
      expect(onchange.mock.lastCall![0].detail.branch).toBe(pickedBranch);
    },
  );

  it('warm cache: renders cached branches and selects the default before the fresh list arrives', async () => {
    mockGithubBranchesCached.mockResolvedValue({
      cached: true,
      branches: ['dev', 'feat/x'],
      defaultBranch: 'dev',
    });
    const fresh = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const { container } = render(BranchSelector, { props: { ...githubProps, onchange } });

    await waitFor(() => expect(mockGithubBranchesCached).toHaveBeenCalledWith('octo', 'intent'));
    // Cached hit paints instantly: default branch selected, trigger loader gone —
    // all while the authoritative GitHub API request is still in flight.
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'dev' });
    expect(container.querySelector('[data-slot="intent-mark-loader"]')).toBeNull();

    // Fresh list arrives with an extra branch: the list reconciles and the
    // still-existing selection is kept (no second onchange).
    fresh.resolve({ branches: ['dev', 'feat/x', 'extra'], defaultBranch: 'dev' });
    await openDropdown(container);
    await waitFor(() => expect(screen.getByText('extra')).toBeTruthy());
    expect(onchange).toHaveBeenCalledTimes(1);
  });

  it('preserves an explicit value supplied before the cached paint', async () => {
    const branches = ['aaa-feature', 'main', 'release'];
    mockGithubBranchesCached.mockResolvedValue({ cached: true, branches });
    const fresh = deferred<{ branches: string[]; defaultBranch: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const onBranchesLoaded = vi.fn();
    render(BranchSelector, {
      props: { ...githubProps, value: 'release', onchange, onBranchesLoaded },
    });

    await waitFor(() => expect(onchange).toHaveBeenCalled());
    fresh.resolve({ branches, defaultBranch: 'main' });
    await waitFor(() =>
      expect(onBranchesLoaded).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultBranch: 'main' }),
      ),
    );
    expect(onchange.mock.lastCall![0].detail.branch).toBe('release');
  });

  it('ls-remote fallback: a cache miss with populated branches paints before the fresh list arrives', async () => {
    // PROTOCOL §5.27: on a cache miss the daemon falls back to one
    // `git ls-remote` round trip — cached: false but branches populated.
    mockGithubBranchesCached.mockResolvedValue({
      cached: false,
      branches: ['dev', 'feat/x'],
      defaultBranch: 'dev',
      source: 'ls-remote',
    });
    const fresh = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const { container } = render(BranchSelector, { props: { ...githubProps, onchange } });

    await waitFor(() => expect(mockGithubBranchesCached).toHaveBeenCalledWith('octo', 'intent'));
    // Fallback paints like a warm cache: default branch selected, trigger
    // loader gone — all while the authoritative GitHub API request is still
    // in flight.
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'dev' });
    expect(container.querySelector('[data-slot="intent-mark-loader"]')).toBeNull();

    // The authoritative list still wins when it settles: the extra branch
    // appears and the still-existing selection is kept (no second onchange).
    fresh.resolve({ branches: ['dev', 'feat/x', 'extra'], defaultBranch: 'dev' });
    await openDropdown(container);
    await waitFor(() => expect(screen.getByText('extra')).toBeTruthy());
    expect(onchange).toHaveBeenCalledTimes(1);
  });

  it('empty cold cache: keeps the loading skeleton until the GitHub API responds (behavior unchanged)', async () => {
    mockGithubBranchesCached.mockResolvedValue({ cached: false, branches: [] });
    const fresh = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const { container } = render(BranchSelector, { props: { ...githubProps, onchange } });

    await waitFor(() => expect(mockGithubBranchesCached).toHaveBeenCalledWith('octo', 'intent'));
    // Cold cache: still loading (inline trigger loader), nothing selected.
    await waitFor(() =>
      expect(container.querySelector('[data-slot="intent-mark-loader"]')).toBeTruthy(),
    );
    expect(onchange).not.toHaveBeenCalled();

    fresh.resolve({ branches: ['dev', 'feat/x'], defaultBranch: 'dev' });
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'dev' });
    await waitFor(() =>
      expect(container.querySelector('[data-slot="intent-mark-loader"]')).toBeNull(),
    );
  });

  it('vanished branch: a cached selection missing from the fresh list switches to the default branch', async () => {
    // Cached default 'old' gets selected first; the fresh list no longer has it.
    mockGithubBranchesCached.mockResolvedValue({
      cached: true,
      branches: ['old', 'dev'],
      defaultBranch: 'old',
    });
    const fresh = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    render(BranchSelector, { props: { ...githubProps, onchange } });

    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'old' });

    fresh.resolve({ branches: ['dev', 'feat/x'], defaultBranch: 'dev' });
    // Never leave a vanished branch selected: selection flips to the fresh
    // default branch and the parent is notified.
    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(2));
    expect(onchange.mock.calls[1][0].detail).toEqual({ branch: 'dev' });
  });

  it.each([
    { refreshedCache: ['aaa-feature', 'main'], savedBranch: '', expectedBranch: 'main' },
    { refreshedCache: [], savedBranch: '', expectedBranch: 'main' },
    { refreshedCache: ['aaa-feature', 'main'], savedBranch: 'release', expectedBranch: 'release' },
  ])(
    'refresh preserves selection provenance with cache $refreshedCache and saved branch $savedBranch',
    async ({ refreshedCache, savedBranch, expectedBranch }) => {
      debugFlags.enableFormPersistence = true;
      savedBranchByRepo[githubProps.repoPath] = savedBranch;
      mockGithubBranchesCached
        .mockResolvedValueOnce({ cached: true, branches: ['aaa-feature', 'main'] })
        .mockResolvedValueOnce({ cached: refreshedCache.length > 0, branches: refreshedCache });
      const first = deferred<{ branches: string[]; defaultBranch: string }>();
      const refreshed = deferred<{ branches: string[]; defaultBranch: string }>();
      mockGithubBranches.mockReturnValueOnce(first.promise).mockReturnValueOnce(refreshed.promise);
      const onchange = vi.fn();
      const onBranchesLoaded = vi.fn();
      const { container, rerender } = render(BranchSelector, {
        props: { ...githubProps, onchange, onBranchesLoaded },
      });

      await waitFor(() => expect(onchange).toHaveBeenCalled());
      expect(onchange.mock.lastCall![0].detail.branch).toBe('aaa-feature');
      await rerender({ value: onchange.mock.lastCall![0].detail.branch });
      await openDropdown(container);
      const refreshButton = await screen.findByRole('button', {
        name: m.workspace_branchSelector_refreshBranches_ariaLabel(),
      });
      expect(refreshButton).toBeTruthy();
      await fireEvent.click(refreshButton!);
      await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledTimes(2));

      first.resolve({ branches: ['obsolete'], defaultBranch: 'obsolete' });
      refreshed.resolve({ branches: ['aaa-feature', 'main', 'release'], defaultBranch: 'main' });
      await waitFor(() =>
        expect(onBranchesLoaded).toHaveBeenLastCalledWith(
          expect.objectContaining({ defaultBranch: 'main' }),
        ),
      );
      expect(onchange.mock.lastCall![0].detail.branch).toBe(expectedBranch);
      // The saved preference is read, never rewritten by the picker.
      expect(savedBranchByRepo[githubProps.repoPath]).toBe(savedBranch);
    },
  );

  it('refresh during in-flight fetch: the superseded fetch cannot surface its error or clobber the refresh results', async () => {
    mockGithubBranchesCached.mockResolvedValue({
      cached: true,
      branches: ['dev', 'feat/x'],
      defaultBranch: 'dev',
    });
    const fresh1 = deferred<{ branches: string[]; defaultBranch?: string }>();
    const fresh2 = deferred<{ branches: string[]; defaultBranch?: string }>();
    const rejectable = fresh1.promise.then((v) => {
      if (v === null) throw new Error('rate limit exceeded');
      return v;
    });
    mockGithubBranches.mockReturnValueOnce(rejectable).mockReturnValueOnce(fresh2.promise);
    const onchange = vi.fn();
    const { container } = render(BranchSelector, { props: { ...githubProps, onchange } });

    // Warm cache paints instantly, re-enabling the refresh button while the
    // authoritative request is still in flight.
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    await openDropdown(container);
    const refreshButton = await screen.findByRole('button', {
      name: m.workspace_branchSelector_refreshBranches_ariaLabel(),
    });
    expect(refreshButton).toBeTruthy();
    await fireEvent.click(refreshButton!);
    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledTimes(2));

    // The superseded first fetch fails — its error must never render because
    // the refresh's fetch owns the state now.
    fresh1.resolve(null as never);
    fresh2.resolve({ branches: ['dev', 'feat/x', 'extra'], defaultBranch: 'dev' });
    await waitFor(() => expect(screen.getByText('extra')).toBeTruthy());
    expect(
      screen.queryByText('GitHub API rate limit exceeded. Please wait or enter branch manually.'),
    ).toBeNull();
  });

  it('a repo switch discards the previous repo’s pending saved preference', async () => {
    debugFlags.enableFormPersistence = true;
    savedBranchByRepo[githubProps.repoPath] = 'release';
    mockGithubBranchesCached.mockResolvedValue({ cached: true, branches: ['aaa-feature'] });
    const first = deferred<{ branches: string[]; defaultBranch: string }>();
    const second = deferred<{ branches: string[]; defaultBranch: string }>();
    mockGithubBranches.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onchange = vi.fn();
    const onBranchesLoaded = vi.fn();
    const { rerender } = render(BranchSelector, {
      props: { ...githubProps, onchange, onBranchesLoaded },
    });

    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(1));
    await rerender({ value: onchange.mock.lastCall![0].detail.branch });
    await rerender({
      repoPath: 'octo/other',
      githubUrl: 'https://github.com/octo/other',
      value: '',
    });
    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(2));
    await rerender({ value: onchange.mock.lastCall![0].detail.branch });

    first.resolve({ branches: ['aaa-feature', 'release'], defaultBranch: 'release' });
    second.resolve({ branches: ['aaa-feature', 'main', 'release'], defaultBranch: 'main' });
    await waitFor(() =>
      expect(onBranchesLoaded).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultBranch: 'main' }),
      ),
    );
    expect(onchange.mock.lastCall![0].detail.branch).toBe('main');
    expect(savedBranchByRepo['octo/other']).toBeUndefined();
  });

  it('stale cache: the saved branch missing from the cache is re-selected once the fresh list has it', async () => {
    // The user's saved branch exists on GitHub but is absent from the stale
    // local cache. The cached paint auto-selects the default without touching
    // the saved value; reconciliation must still find the saved branch and
    // switch back to it.
    debugFlags.enableFormPersistence = true;
    savedBranchByRepo['octo/intent'] = 'feat/saved';
    mockGithubBranchesCached.mockResolvedValue({
      cached: true,
      branches: ['dev', 'feat/x'],
      defaultBranch: 'dev',
    });
    const fresh = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockReturnValue(fresh.promise);
    const onchange = vi.fn();
    const { rerender } = render(BranchSelector, { props: { ...githubProps, onchange } });

    // Cached paint: saved branch not in the cached list → default selected,
    // and the saved preference is left as it was.
    await waitFor(() => expect(onchange).toHaveBeenCalled());
    expect(onchange.mock.calls[0][0].detail).toEqual({ branch: 'dev' });
    expect(savedBranchByRepo['octo/intent']).toBe('feat/saved');
    await rerender({ value: onchange.mock.lastCall![0].detail.branch });

    fresh.resolve({ branches: ['dev', 'feat/x', 'feat/saved'], defaultBranch: 'dev' });
    await waitFor(() => expect(onchange).toHaveBeenCalledTimes(2));
    expect(onchange.mock.calls[1][0].detail).toEqual({ branch: 'feat/saved' });
  });
});

describe('BranchSelector (server-side prefix search, github.branches.list prefix §5.27)', () => {
  beforeEach(() => {
    mockGetBranches.mockReset();
    mockGithubBranches.mockReset();
    mockGithubBranchesCached.mockReset();
    for (const key of Object.keys(debugFlags)) delete debugFlags[key];
    for (const key of Object.keys(savedBranchByRepo)) delete savedBranchByRepo[key];
    mockGithubBranchesCached.mockResolvedValue({ cached: false, branches: [] });
  });

  const githubProps = {
    repoPath: 'octo/intent',
    repoType: 'github' as const,
    githubUrl: 'https://github.com/octo/intent',
  };

  it('typing a search prefix asks the daemon for matching branches and merges them into the list', async () => {
    // First page has no feat/beyond-page — it only exists server-side.
    // Default 'dev' (not 'main') so the trigger text never collides with the
    // filtered-out assertion below.
    mockGithubBranches.mockImplementation(async (_owner, _repo, prefix?: string) =>
      prefix
        ? { branches: ['feat/beyond-page', 'feat/x'], defaultBranch: undefined }
        : { branches: ['main', 'dev', 'feat/x'], defaultBranch: 'dev' },
    );
    const { container } = render(BranchSelector, { props: githubProps });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });

    // Debounced search fires the prefix-filtered daemon request…
    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent', 'feat'));
    // …and the beyond-first-page branch becomes selectable.
    await waitFor(() => expect(screen.getByText('feat/beyond-page')).toBeTruthy());
    expect(screen.getByText('feat/x')).toBeTruthy();
    // The non-matching first-page branch is filtered out of the view.
    expect(screen.queryByText('main')).toBeNull();
  });

  it('clearing the search restores the unfiltered first-page listing', async () => {
    mockGithubBranches.mockImplementation(async (_owner, _repo, prefix?: string) =>
      prefix
        ? { branches: ['feat/beyond-page'], defaultBranch: undefined }
        : { branches: ['main', 'dev'], defaultBranch: 'dev' },
    );
    const { container } = render(BranchSelector, { props: githubProps });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });
    await waitFor(() => expect(screen.getByText('feat/beyond-page')).toBeTruthy());

    await fireEvent.input(searchInput, { target: { value: '' } });
    // Back to the first-page view: search results dropped, no extra daemon call
    // for the empty prefix. ('dev' also renders in the trigger as the selected
    // default, so assert on 'main' — list-only.)
    await waitFor(() => expect(screen.queryByText('feat/beyond-page')).toBeNull());
    expect(screen.getByText('main')).toBeTruthy();
    expect(mockGithubBranches).not.toHaveBeenCalledWith('octo', 'intent', '');
  });

  it('shorthand repoPath with an empty githubUrl still resolves owner/repo for the prefix search', async () => {
    // fetchBranches treats an empty githubUrl as absent and reconstructs it
    // from the owner/repo shorthand — the prefix search must do the same.
    mockGithubBranches.mockImplementation(async (_owner, _repo, prefix?: string) =>
      prefix
        ? { branches: ['feat/beyond-page'], defaultBranch: undefined }
        : { branches: ['main', 'dev'], defaultBranch: 'dev' },
    );
    const { container } = render(BranchSelector, {
      props: { repoPath: 'octo/intent', repoType: 'github' as const, githubUrl: '' },
    });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent', 'feat'));
    await waitFor(() => expect(screen.getByText('feat/beyond-page')).toBeTruthy());
  });

  it('selecting a branch mid-search clears the debounced filter for the next dropdown open', async () => {
    mockGithubBranches.mockImplementation(async (_owner, _repo, prefix?: string) =>
      prefix
        ? { branches: ['feat/beyond-page'], defaultBranch: undefined }
        : { branches: ['main', 'dev'], defaultBranch: 'dev' },
    );
    const { container } = render(BranchSelector, { props: githubProps });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });
    const match = await screen.findByText('feat/beyond-page');

    // Selecting the searched branch must reset the WHOLE search (searchValue
    // AND its debounced mirror + server results), not just the visible input.
    // 'main' rendering proves the debounced 'feat' filter is gone; a single
    // 'feat/beyond-page' occurrence is the trigger's selected-branch label —
    // the search-result list entry must be dropped.
    await fireEvent.pointerUp(match, { pointerType: 'mouse' });
    // Reopen only after the closing dropdown has finished its exit.
    await waitForLayerExit(searchInput);
    await openDropdown(container);
    await waitFor(() => expect(screen.getByText('main')).toBeTruthy());
    expect(screen.getAllByText('feat/beyond-page')).toHaveLength(1);
  });

  it('a new prefix drops the previous prefix results while its request is in flight', async () => {
    // 'release-x' locally contains 'e', so if the stale 'feat' results
    // lingered they would stay selectable under the new prefix.
    const slow = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockImplementation((_owner, _repo, prefix?: string) => {
      if (prefix === 'feat')
        return Promise.resolve({ branches: ['feat-e-beyond'], defaultBranch: undefined });
      if (prefix === 'e') return slow.promise;
      return Promise.resolve({ branches: ['main', 'dev'], defaultBranch: 'dev' });
    });
    const { container } = render(BranchSelector, { props: githubProps });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });
    await waitFor(() => expect(screen.getByText('feat-e-beyond')).toBeTruthy());

    // New prefix: the old beyond-page result must disappear immediately even
    // though it locally matches 'e' — only the loaded first page may match
    // until the new request settles.
    await fireEvent.input(searchInput, { target: { value: 'e' } });
    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent', 'e'));
    await waitFor(() => expect(screen.queryByText('feat-e-beyond')).toBeNull());

    slow.resolve({ branches: ['epic/beyond-page'], defaultBranch: undefined });
    await waitFor(() => expect(screen.getByText('epic/beyond-page')).toBeTruthy());
  });

  it('an out-of-order older response never overwrites the newer prefix results', async () => {
    // The requestId !== githubSearchRequestId guard: arm two deferred
    // requests for successive prefixes and resolve them in REVERSE order —
    // the late first response must be discarded, not rendered.
    const first = deferred<{ branches: string[]; defaultBranch?: string }>();
    const second = deferred<{ branches: string[]; defaultBranch?: string }>();
    mockGithubBranches.mockImplementation((_owner, _repo, prefix?: string) => {
      if (prefix === 'rel') return first.promise;
      if (prefix === 'release') return second.promise;
      return Promise.resolve({ branches: ['main', 'dev'], defaultBranch: 'dev' });
    });
    const { container } = render(BranchSelector, { props: githubProps });

    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent'));
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'rel' } });
    await waitFor(() => expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent', 'rel'));
    await fireEvent.input(searchInput, { target: { value: 'release' } });
    await waitFor(() =>
      expect(mockGithubBranches).toHaveBeenCalledWith('octo', 'intent', 'release'),
    );

    // Newer request settles first…
    second.resolve({ branches: ['release/beyond-page'], defaultBranch: undefined });
    await waitFor(() => expect(screen.getByText('release/beyond-page')).toBeTruthy());

    // …then the stale 'rel' response lands late. Its branch locally contains
    // 'release', so if the guard failed it WOULD render alongside/instead.
    first.resolve({ branches: ['rel-stale-release-hit'], defaultBranch: undefined });
    await waitFor(() => expect(screen.getByText('release/beyond-page')).toBeTruthy());
    expect(screen.queryByText('rel-stale-release-hit')).toBeNull();
  });

  it('local repo: typing in the search never issues a GitHub prefix request', async () => {
    // Empty branch list keeps the local-only "remote branches" section (whose
    // svelte-fa numeric size crashes under jsdom) out of the render tree; the
    // search input renders regardless.
    mockGetBranches.mockResolvedValue({
      branches: [],
      remoteBranches: [],
      defaultBranch: '',
      currentBranch: '',
    });
    const { container } = render(BranchSelector, {
      props: { repoPath: '/tmp/repo', repoType: 'local' as const },
    });

    await waitFor(() => expect(mockGetBranches).toHaveBeenCalled());
    await openDropdown(container);
    const searchInput = await screen.findByPlaceholderText('Search or enter branch name...');
    await fireEvent.input(searchInput, { target: { value: 'feat' } });

    // Let the 100ms search debounce (and the effect behind it) settle.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(mockGithubBranches).not.toHaveBeenCalled();
  });
});

describe('BranchSelector (uncommitted-changes indicator gated on skipIsolation, intent-hq/intent#3945)', () => {
  beforeEach(() => {
    mockGetBranches.mockReset();
    mockBranchStatus.mockReset();
    mockGithubBranches.mockReset();
    mockGithubBranchesCached.mockReset();
    for (const key of Object.keys(debugFlags)) delete debugFlags[key];
    for (const key of Object.keys(savedBranchByRepo)) delete savedBranchByRepo[key];
    mockGithubBranchesCached.mockResolvedValue({ cached: false, branches: [] });
    // Local repo where the auto-selected default IS the current branch, so the
    // uncommitted-changes flag reported by the daemon applies to the selection.
    mockGetBranches.mockResolvedValue({
      branches: ['main'],
      remoteBranches: [],
      defaultBranch: 'main',
      currentBranch: 'main',
    });
  });

  const localProps = {
    repoPath: '/tmp/repo',
    repoType: 'local' as const,
    showUncommittedIndicator: true,
  };

  /** The trigger warning status dot. */
  function uncommittedDot(root: ParentNode) {
    return root.querySelector('.bg-warning');
  }

  it('shows the trigger indicator with uncommitted changes on the current branch', async () => {
    mockBranchStatus.mockResolvedValue({ behind: 0, hasUncommittedChanges: true });
    const { container } = render(BranchSelector, {
      props: { ...localProps, skipIsolation: false },
    });

    await waitFor(() => expect(mockBranchStatus).toHaveBeenCalledWith('/tmp/repo', 'main'));
    // Trigger dot appears once the status settles (isolated checkout planned →
    // uncommitted working-directory changes really are left behind).
    await waitFor(() => expect(uncommittedDot(container)).toBeTruthy());
  });

  it('hides the trigger indicator when skipIsolation is on', async () => {
    // Identical daemon-reported status — only skipIsolation differs. Working
    // directly on the current branch DOES include uncommitted changes, so the
    // warning would be misleading.
    mockBranchStatus.mockResolvedValue({ behind: 0, hasUncommittedChanges: true });
    const { container } = render(BranchSelector, {
      props: { ...localProps, skipIsolation: true },
    });

    await waitFor(() => expect(mockBranchStatus).toHaveBeenCalledWith('/tmp/repo', 'main'));
    // Let the settled status render before asserting absence.
    await waitFor(() => expect(screen.getByText('main')).toBeTruthy());
    expect(uncommittedDot(container)).toBeNull();
  });

  it('keeps direct mode on the current branch when the remote has newer commits', async () => {
    mockBranchStatus.mockResolvedValue({ behind: 2, hasUncommittedChanges: true });
    const { container } = render(BranchSelector, {
      props: { ...localProps, skipIsolation: true },
    });

    await waitFor(() => expect(mockBranchStatus).toHaveBeenCalledWith('/tmp/repo', 'main'));
    await fireEvent.click(container.querySelector('button')!);
    const menu = await screen.findByRole('dialog');
    expect(menu.textContent).toContain('main');
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
