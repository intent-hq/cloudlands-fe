/**
 * @vitest-environment jsdom
 *
 * The form picker footer offers one entry per source: "Add codebase" (folders),
 * "Add GitHub repo" and "Add GitLab repo". An orchestrator backend offers no
 * folder source and lists no local entries; `repoCreate: 1` adds Clone/Create.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const readable = <T>(getter: () => T) => ({
    subscribe(run: (v: T) => void) {
      run(getter());
      const notify = () => run(getter());
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  });
  const selector = <T>(getter: () => T) => {
    const fn = () => readable(getter);
    return Object.assign(fn, { select: () => getter() });
  };
  const state = {
    recentRepos: [] as Array<{
      path: string;
      type: 'local' | 'github';
      githubUrl?: string;
      name: string;
      owner?: string;
      repositoryIdentity?: import('$shared/types/repository-context').RepositoryTarget | null;
    }>,
  };
  return {
    authenticated: false,
    cloneVisible: true,
    hostMember: false,
    navigateToSettings: vi.fn(async () => {}),
    selector,
    state,
    listeners,
    appState: {} as Record<string, unknown>,
    dispatch: vi.fn(),
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => mocks.appState,
    dispatch: (action) => {
      mocks.dispatch(action);
      if (action.type === 'wi/recent') {
        mocks.state.recentRepos = action.payload;
        for (const notify of mocks.listeners) notify();
      }
    },
  });
});

vi.mock('$store/renderer/slices/github-auth/github-auth-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-slice')
  >()),
  initializeGitHubAuth: () => ({ type: 'githubAuth/initialize' }),
  startGitHubAuth: () => ({ type: 'githubAuth/start' }),
  cancelGitHubAuth: () => ({ type: 'githubAuth/cancel' }),
  clearGitHubAuthError: () => ({ type: 'githubAuth/clearError' }),
}));
vi.mock('$store/renderer/slices/github-auth/github-auth-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-selectors')
  >()),
  selectGitHubAuthIsAuthenticated: mocks.selector(() => mocks.authenticated),
  selectGitHubAuthIsAuthenticating: mocks.selector(() => false),
  selectGitHubAuthDeviceFlow: mocks.selector(() => null),
  selectGitHubAuthError: mocks.selector(() => null),
  selectGitHubAuthRequiresDaemonAuth: mocks.selector(() => false),
}));
vi.mock('$store/renderer/slices/github-repos/github-repos-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-repos/github-repos-slice')
  >()),
  loadGithubRepos: () => ({ type: 'githubRepos/load' }),
}));
vi.mock('$store/renderer/slices/github-repos/github-repos-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-repos/github-repos-selectors')
  >()),
  selectGithubRepos: mocks.selector(() => []),
  selectGithubReposError: mocks.selector(() => null),
  selectGithubReposLoaded: mocks.selector(() => true),
  selectGithubReposLoading: mocks.selector(() => false),
}));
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
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/github-repo-search/github-repo-search-selectors')
    >()),
    selectGithubRepoSearchLastQuery: mocks.selector(() => ''),
    selectGithubRepoSearchLoading: mocks.selector(() => false),
    selectGithubRepoSearchResults: mocks.selector(() => []),
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
    >()),
    selectWorkspaceInitializerDismissedRecentRepoKeys: mocks.selector(() => ({})),
    selectWorkspaceInitializerHydrated: mocks.selector(() => true),
    selectWorkspaceInitializerDefaultParentPath: mocks.selector(() => ''),
    selectWorkspaceInitializerRecentRepos: mocks.selector(() => mocks.state.recentRepos),
    selectWorkspaceInitializerRemoteSetups: mocks.selector(() => []),
    selectWorkspaceInitializerRecentRepoRefresh: mocks.selector(() => ({ status: 'ready' })),
    selectWorkspaceInitializerDirectoryStatusCheck: mocks.selector(() => undefined),
  }),
);
vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-slice')
    >()),
    setWorkspaceInitializerDefaultParentPath: (path: string) => ({
      type: 'wi/parent',
      payload: path,
    }),
    setWorkspaceInitializerLastSelectedRepo: (repo: unknown) => ({
      type: 'wi/last',
      payload: repo,
    }),
    setWorkspaceInitializerRecentRepos: (repos: unknown) => ({ type: 'wi/recent', payload: repos }),
    setWorkspaceInitializerRemoteSetups: (s: unknown) => ({ type: 'wi/remote', payload: s }),
    workspaceInitializerRecentReposRefreshRequested: (...payload: unknown[]) => ({
      type: 'wi/refreshRequested',
      payload,
    }),
    workspaceInitializerRecentReposRefreshReleased: (...payload: unknown[]) => ({
      type: 'wi/refreshReleased',
      payload,
    }),
    workspaceInitializerDirectoryStatusRequested: (...payload: unknown[]) => ({
      type: 'wi/directoryRequested',
      payload,
    }),
    workspaceInitializerDirectoryStatusReleased: (...payload: unknown[]) => ({
      type: 'wi/directoryReleased',
      payload,
    }),
  }),
);
vi.mock('$store/renderer/slices/workspace/workspace-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/workspace/workspace-slice')>()),
  replaceWorkspaceList: (workspaces: unknown) => ({
    type: 'workspace/replace',
    payload: workspaces,
  }),
}));
vi.mock('$store/renderer/slices/workspace/utils/workspace.client', () => ({
  workspaceClient: { list: vi.fn(async () => ({ ok: true, data: [] })) },
}));
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceItems: mocks.selector(() => []),
}));
vi.mock('$store/renderer/slices/feature-codes/feature-codes-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/feature-codes/feature-codes-selectors')
  >()),
  selectIsFeatureEnabled: mocks.selector(() => false),
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: vi.fn(async () => ({ success: true, data: [] })),
  shell: { open: vi.fn(async () => {}) },
}));
vi.mock('$lib/config/debug', () => ({
  debugConfig: { get: (key: string) => key === 'enableFormPersistence' },
}));
vi.mock('$lib/utils/performance', () => ({
  performanceMonitor: { start: vi.fn(), end: vi.fn() },
}));
vi.mock('svelte-fa', async () => {
  const MockFa = (await import('../../../ui/__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa, Fa: MockFa };
});
vi.mock('$features/onboarding/messages/DirectoryPickerModal.svelte', async () => ({
  default: (await import('./mocks/MockComponent.svelte')).default,
}));
vi.mock('$lib/components/workspace/initializer/AddRemoteSetupModal.svelte', async () => ({
  default: (await import('./mocks/MockComponent.svelte')).default,
}));

vi.mock('$store/renderer/slices/workspace-initializer/plain-folder-selectors', async (orig) => ({
  ...(await orig<object>()),
  selectCloneSourceVisible: mocks.selector(() => mocks.cloneVisible),
}));
vi.mock('$store/renderer/slices/user-preferences/user-preferences-selectors', async (orig) => ({
  ...(await orig<object>()),
}));
vi.mock('$store/renderer/slices/host-execution/host-execution-selectors', async (orig) => ({
  ...(await orig<object>()),
  selectIsHostMember: mocks.selector(() => mocks.hostMember),
}));
vi.mock('$lib/utils/workspace-navigation', async (orig) => ({
  ...(await orig<object>()),
  navigateToSettings: mocks.navigateToSettings,
}));
vi.mock('$lib/components/workspace/initializer/github-repo-create.client', () => ({
  githubRepoCreateClient: {
    owners: vi.fn(async () => [
      { id: 'octo', label: 'octo', kind: 'user' },
      { id: 'octo-org', label: 'octo-org', kind: 'group' },
    ]),
    checkName: vi.fn(async () => 'available'),
    create: vi.fn(async () => ({ owner: 'octo', name: 'fresh' })),
  },
}));

import RepoSelector from '../RepoSelector.svelte';
import { githubRepoCreateClient } from '../github-repo-create.client';
import {
  withBackendDaemonMode,
  withHostPrincipal,
  withLegacyPrincipal,
} from '../../../../../test/fixtures/principal-state';
import type { StoreState } from '$store/renderer/types';
import { warmImport } from '../../../../../test/warm-import';

warmImport(() => import('../../../ui/__tests__/mocks/Fa.svelte'));
warmImport(() => import('./mocks/MockComponent.svelte'));

const gitlab = {
  authenticated: true,
  instanceBaseUrl: 'https://gitlab.example.test',
  scopeKey: 'scope',
  query: '',
  page: { status: 'ready', items: [], hasMore: false },
  copy: {},
  onSearch: vi.fn(),
  onMore: vi.fn(),
  onSelect: vi.fn(),
};

function withRepoCreate(state: StoreState): StoreState {
  const snapshot = state.principal.snapshot!;
  return {
    ...state,
    principal: {
      ...state.principal,
      snapshot: { ...snapshot, capabilities: { ...snapshot.capabilities, repoCreate: 1 } },
    },
  } as StoreState;
}

async function openPicker(props: Record<string, unknown> = {}) {
  const rendered = render(RepoSelector, { props: { rowLabel: 'Codebase', ...props } });
  await fireEvent.click(rendered.container.querySelector('button')!);
  await screen.findByTestId('recent-repositories');
  return rendered;
}

const tabNames = () => screen.queryAllByRole('tab').map((tab) => tab.textContent?.trim());

beforeEach(() => {
  mocks.appState = withLegacyPrincipal({});
  mocks.authenticated = true;
  mocks.cloneVisible = true;
  mocks.hostMember = false;
  mocks.state.recentRepos = [
    { path: '/home/me/notes', type: 'local', name: 'notes' },
    {
      path: 'octo/alpha',
      type: 'github',
      githubUrl: 'https://github.com/octo/alpha',
      name: 'alpha',
      owner: 'octo',
    },
  ];
  vi.mocked(githubRepoCreateClient.create).mockClear();
});

describe('RepoSelector add sources', () => {
  afterEach(() => cleanup());

  it('splits the footer into folder and forge entries', async () => {
    await openPicker({ gitlab });
    expect(screen.getByTestId('repo-form-add').textContent).toContain('Add codebase');
    expect(screen.getByTestId('repo-form-add-github').textContent).toContain('Add GitHub repo');
    expect(screen.getByTestId('repo-form-add-gitlab').textContent).toContain('Add GitLab repo');
  });

  it('opens the folder entry without a Clone tab', async () => {
    await openPicker();
    await fireEvent.click(screen.getByTestId('repo-form-add'));
    expect(tabNames()).toEqual(['Existing folder', 'New']);
  });

  it('opens the GitHub entry on its clone field, with no tabs when creation is unsupported', async () => {
    await openPicker();
    await fireEvent.click(screen.getByTestId('repo-form-add-github'));
    expect(screen.getByRole('heading', { name: 'Add GitHub repo' })).toBeTruthy();
    expect(screen.getByPlaceholderText('owner/repo')).toBeTruthy();
    expect(tabNames()).toEqual([]);
  });

  it('hides the GitLab entry without an authenticated GitLab', async () => {
    await openPicker({ gitlab: { ...gitlab, authenticated: false } });
    expect(screen.queryByTestId('repo-form-add-gitlab')).toBeNull();
  });

  it('offers Clone and Create with repoCreate, and selects the created repository', async () => {
    mocks.appState = withRepoCreate(withLegacyPrincipal({}));
    const onchange = vi.fn();
    await openPicker({ onchange });
    await fireEvent.click(screen.getByTestId('repo-form-add-github'));
    expect(tabNames()).toEqual(['Clone', 'Create']);
    await fireEvent.click(screen.getByRole('tab', { name: 'Create' }));
    await waitFor(() =>
      expect(screen.getByTestId('repo-create-owner').textContent).toContain('octo'),
    );
    await fireEvent.input(screen.getByTestId('repo-create-name'), { target: { value: 'fresh' } });
    await waitFor(() => expect(screen.getByText('Name is available')).toBeTruthy());
    await fireEvent.click(screen.getByTestId('repo-create-submit'));
    await waitFor(() =>
      expect(githubRepoCreateClient.create).toHaveBeenCalledWith({
        owner: 'octo',
        name: 'fresh',
        private: true,
      }),
    );
    await waitFor(() =>
      expect(onchange.mock.calls.at(-1)?.[0].detail).toMatchObject({
        type: 'github',
        path: 'octo/fresh',
        githubUrl: 'https://github.com/octo/fresh',
      }),
    );
  });

  it('offers Clone only to a host member, since creation uses the owner credential', async () => {
    mocks.appState = withRepoCreate(withHostPrincipal({}, 'member'));
    mocks.hostMember = true;
    await openPicker();
    await fireEvent.click(screen.getByTestId('repo-form-add-github'));
    expect(tabNames()).toEqual([]);
  });

  it('offers no GitLab Create without a create source from the checkout owner', async () => {
    mocks.appState = withRepoCreate(withLegacyPrincipal({}));
    await openPicker({ gitlab });
    await fireEvent.click(screen.getByTestId('repo-form-add-gitlab'));
    expect(tabNames()).toEqual([]);
  });

  describe('on an orchestrator', () => {
    beforeEach(() => {
      mocks.appState = withBackendDaemonMode(withLegacyPrincipal({}), 'orchestrator');
    });

    it('offers forge sources only', async () => {
      mocks.authenticated = false;
      mocks.cloneVisible = false;
      await openPicker({ gitlab });
      expect(screen.queryByTestId('repo-form-add')).toBeNull();
      expect(screen.getByTestId('repo-form-add-gitlab')).toBeTruthy();
      expect(screen.queryByTestId('repo-form-add-github')).toBeNull();
    });

    it('keeps GitHub when nothing is connected, so the user can sign in', async () => {
      mocks.authenticated = false;
      mocks.cloneVisible = false;
      await openPicker();
      expect(screen.queryByTestId('repo-form-add')).toBeNull();
      expect(screen.getByTestId('repo-form-add-github')).toBeTruthy();
    });

    it('lists no local folders', async () => {
      await openPicker();
      const list = screen.getByTestId('recent-repositories');
      expect(list.textContent).toContain('alpha');
      expect(list.textContent).not.toContain('notes');
    });

    it('ignores a request to open the folder tabs', async () => {
      const { component } = await openPicker();
      (component as unknown as { openOnLocalTab(): void }).openOnLocalTab();
      await Promise.resolve();
      expect(screen.queryByRole('tab', { name: 'Existing folder' })).toBeNull();
    });
  });
});
