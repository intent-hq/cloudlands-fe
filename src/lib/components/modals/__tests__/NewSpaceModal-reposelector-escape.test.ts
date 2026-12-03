/**
 * Regression test: RepoSelector dropdown open inside NewSpaceModal.
 *
 * Bug (headline of the escape-stack migration): with the repo dropdown open
 * inside the New Workspace dialog, a single Escape press closed BOTH the
 * dropdown and the dialog. With the escape-layer stack, Escape #1 closes only
 * the dropdown (topmost layer) and Escape #2 closes the dialog.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';

const context = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
beforeEach(() => {
  context.state = withLegacyPrincipal({});
});

// Stub the heavy initializer (Redux store, navigation, etc.) — the real app
// renders RepoSelector inside it; here RepoSelector is rendered alongside the
// modal, preserving the layer order (modal first, dropdown on top).
vi.mock('$lib/components/workspace/CompactWorkspaceInitializer.svelte', async () => ({
  default: (await import('./mocks/MockCompactWorkspaceInitializer.svelte')).default,
}));

// ── RepoSelector dependencies ──────────────────────────────────────────────
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => context.state });
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => {
    const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
    const store = createAppStoreMock({ state: {} });
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
      >()),
      selectWorkspaceInitializerHydrated: store.createSelector(() => true),
      selectWorkspaceInitializerDefaultParentPath: store.createSelector(() => ''),
      selectWorkspaceInitializerDirectoryStatusCheck: store.createSelector(() => undefined),
      selectWorkspaceInitializerRecentRepos: store.createSelector(() => []),
      selectWorkspaceInitializerRecentRepoRefresh: store.createSelector(() => undefined),
      selectWorkspaceInitializerDismissedRecentRepoKeys: store.createSelector(() => []),
      selectWorkspaceInitializerRemoteSetups: store.createSelector(() => []),
    };
  },
);

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-slice')
    >()),
    dismissWorkspaceInitializerRecentRepo: (repo: unknown) => ({
      type: 'workspaceInitializer/dismissRecentRepo',
      payload: [repo],
    }),
    setWorkspaceInitializerDefaultParentPath: (path: string) => ({
      type: 'workspaceInitializer/setDefaultParentPath',
      payload: path,
    }),
    setWorkspaceInitializerLastSelectedRepo: (repo: unknown) => ({
      type: 'workspaceInitializer/setLastSelectedRepo',
      payload: repo,
    }),
    setWorkspaceInitializerRecentRepos: (repos: unknown) => ({
      type: 'workspaceInitializer/setRecentRepos',
      payload: repos,
    }),
    setWorkspaceInitializerRemoteSetups: (setups: unknown) => ({
      type: 'workspaceInitializer/setRemoteSetups',
      payload: setups,
    }),
    workspaceInitializerDirectoryStatusRequested: (...payload: unknown[]) => ({
      type: 'workspaceInitializer/directoryStatusRequested',
      payload,
    }),
    workspaceInitializerDirectoryStatusReleased: (...payload: unknown[]) => ({
      type: 'workspaceInitializer/directoryStatusReleased',
      payload,
    }),
    workspaceInitializerRecentReposRefreshRequested: (...payload: unknown[]) => ({
      type: 'workspaceInitializer/recentReposRefreshRequested',
      payload,
    }),
    workspaceInitializerRecentReposRefreshReleased: (...payload: unknown[]) => ({
      type: 'workspaceInitializer/recentReposRefreshReleased',
      payload,
    }),
  }),
);

vi.mock('$store/renderer/slices/workspace/workspace-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/workspace/workspace-slice')>()),
  replaceWorkspaceList: (workspaces: unknown) => ({
    type: 'workspace/replaceWorkspaceList',
    payload: workspaces,
  }),
}));

vi.mock('$store/renderer/slices/workspace/utils/workspace.client', () => ({
  workspaceClient: { list: vi.fn(async () => ({ ok: true, data: [] })) },
}));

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

vi.mock('$store/renderer/slices/feature-codes/feature-codes-selectors', async (importOriginal) => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const store = createAppStoreMock({ state: {} });
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/feature-codes/feature-codes-selectors')
    >()),
    selectIsFeatureEnabled: store.createSelector(() => false),
  };
});

// GitHub autocomplete sources on RepoSelector's "Clone" tab — signed out
// here, so no suggestions render and the Escape ordering stays isolated.
vi.mock('$store/renderer/slices/github-auth/github-auth-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-slice')
  >()),
  initializeGitHubAuth: () => ({ type: 'githubAuth/initialize' }),
  startGitHubAuth: () => ({ type: 'githubAuth/start' }),
  cancelGitHubAuth: () => ({ type: 'githubAuth/cancel' }),
  clearGitHubAuthError: () => ({ type: 'githubAuth/clearError' }),
}));
vi.mock('$store/renderer/slices/github-auth/github-auth-selectors', async (importOriginal) => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const store = createAppStoreMock({ state: {} });
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/github-auth/github-auth-selectors')
    >()),
    selectGitHubAuthIsAuthenticated: store.createSelector(() => false),
    selectGitHubAuthIsAuthenticating: store.createSelector(() => false),
    selectGitHubAuthDeviceFlow: store.createSelector(() => null),
    selectGitHubAuthError: store.createSelector(() => null),
    selectGitHubAuthRequiresDaemonAuth: store.createSelector(() => false),
  };
});
vi.mock('$store/renderer/slices/github-repos/github-repos-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-repos/github-repos-slice')
  >()),
  loadGithubRepos: () => ({ type: 'githubRepos/load' }),
}));
vi.mock('$store/renderer/slices/github-repos/github-repos-selectors', async (importOriginal) => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const store = createAppStoreMock({ state: {} });
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/github-repos/github-repos-selectors')
    >()),
    selectGithubRepos: store.createSelector(() => []),
    selectGithubReposError: store.createSelector(() => null),
    selectGithubReposLoaded: store.createSelector(() => true),
    selectGithubReposLoading: store.createSelector(() => false),
  };
});
vi.mock(
  '$store/renderer/slices/github-repo-search/github-repo-search-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/github-repo-search/github-repo-search-slice')
    >()),
    searchGithubRepos: (query: string) => ({ type: 'githubRepoSearch/search', payload: [query] }),
  }),
);
vi.mock(
  '$store/renderer/slices/github-repo-search/github-repo-search-selectors',
  async (importOriginal) => {
    const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
    const store = createAppStoreMock({ state: {} });
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/github-repo-search/github-repo-search-selectors')
      >()),
      selectGithubRepoSearchLastQuery: store.createSelector(() => ''),
      selectGithubRepoSearchLoading: store.createSelector(() => false),
      selectGithubRepoSearchResults: store.createSelector(() => []),
    };
  },
);

vi.mock('$lib/electron-bridge', () => ({
  invoke: vi.fn(async () => ({ success: true, data: [] })),
}));

vi.mock('$lib/config/debug', () => ({ debugConfig: { get: () => false } }));
vi.mock('$lib/utils/performance', () => ({
  performanceMonitor: { start: vi.fn(), end: vi.fn() },
}));

vi.mock('$features/onboarding/messages/DirectoryPickerModal.svelte', async () => ({
  default: (await import('../../workspace/initializer/__tests__/mocks/MockComponent.svelte'))
    .default,
}));
vi.mock('$lib/components/workspace/initializer/AddRemoteSetupModal.svelte', async () => ({
  default: (await import('../../workspace/initializer/__tests__/mocks/MockComponent.svelte'))
    .default,
}));

import NewSpaceModal from '../NewSpaceModal.svelte';
import RepoSelector from '../../workspace/initializer/RepoSelector.svelte';
import { warmImport } from '../../../../test/warm-import';

const DROPDOWN_HEADING = 'What should we work on?';

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('./mocks/MockCompactWorkspaceInitializer.svelte'));
warmImport(() => import('../../workspace/initializer/__tests__/mocks/MockComponent.svelte'));

describe('NewSpaceModal + RepoSelector dropdown Escape ordering', () => {
  afterEach(() => {
    cleanup();
  });

  it('Escape #1 closes only the dropdown, Escape #2 closes the dialog', async () => {
    const modalOnClose = vi.fn();

    // Modal opens first (registers its escape layer first)
    render(NewSpaceModal, { props: { open: true, onClose: modalOnClose } });
    await waitFor(() => {
      expect(screen.getByText('New Workspace')).toBeTruthy();
    });

    // RepoSelector dropdown opens on top (registers its escape layer second)
    const { container } = render(RepoSelector, { props: {} });
    const trigger = container.querySelector('button');
    expect(trigger).toBeTruthy();
    await fireEvent.click(trigger!);
    await waitFor(() => {
      expect(screen.getByText(DROPDOWN_HEADING)).toBeTruthy();
    });

    // Escape #1: closes only the dropdown — the dialog stays open
    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByText(DROPDOWN_HEADING)).toBeFalsy();
    });
    expect(modalOnClose).not.toHaveBeenCalled();
    expect(screen.getByText('New Workspace')).toBeTruthy();

    // Escape #2: closes the dialog
    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByText('New Workspace')).toBeFalsy();
    });
    expect(modalOnClose).toHaveBeenCalledTimes(1);
  });
});
