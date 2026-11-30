<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { setupRecentRepositoriesPreview } from './recent-repositories.preview-fixtures';

  function setupFixture() {
    return setupRecentRepositoriesPreview();
  }

  type Scenario = 'regular' | 'create' | 'orchestrator';

  export const preview = definePreview<{ scenario?: Scenario }>({
    id: 'repo-picker-sources',
    title: 'Codebase picker sources',
    defaultState: 'regular',
    states: {
      regular: { props: { scenario: 'regular' } },
      create: { props: { scenario: 'create' } },
      orchestrator: { props: { scenario: 'orchestrator' } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { store as appStore } from '$store/renderer/store';
  import { setGitHubAuthState } from '$store/renderer/slices/github-auth/github-auth-slice';
  import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
  import { installMockElectronBridge } from '../../../../test/ct-mock-electron-bridge';
  import RepoSelector, { type RepoChangeDetail } from './RepoSelector.svelte';
  import { checkoutPickerCopy } from './gitlab-checkout-presentation';
  import type { GitLabProjectPickerProps } from './gitlab-picker-types';

  let { scenario = 'regular' }: { scenario?: Scenario } = $props();

  const cleanup = setupFixture();
  const githubBefore = appStore.state.githubAuth;
  // svelte-ignore state_referenced_locally -- one named fixture per mount
  admitLegacyPrincipal(
    'owner',
    scenario === 'regular' ? {} : { repoCreate: 1 },
    scenario === 'orchestrator' ? 'orchestrator' : undefined,
  );
  appStore.dispatch(
    setGitHubAuthState({
      isAuthenticated: true,
      requiresDaemonAuth: false,
      user: null,
      needsScopeUpdate: false,
      oauthUrl: null,
    }),
  );
  const calls: Array<{ method: string; params: unknown }> = $state([]);
  const restoreBridge = installMockElectronBridge({
    'github.repos.owners': () => ({
      owners: [
        { login: 'fixture-owner', kind: 'user' },
        { login: 'fixture-org', kind: 'organization' },
      ],
    }),
    'github.repos.get': (params) => {
      const { repo } = params as { owner: string; repo: string };
      return { repo: repo === 'app' ? { owner: 'fixture-owner', name: 'app' } : null };
    },
    'github.repos.create': (params) => {
      calls.push({ method: 'github.repos.create', params });
      const { owner, name } = params as { owner: string; name: string };
      return { repo: { owner, name, defaultBranch: 'main' } };
    },
    'github.repos.list': () => ({ repos: [], nextToken: null }),
    'github.repos.search': () => ({ repos: [], nextToken: null }),
  });
  onDestroy(() => {
    restoreBridge();
    cleanup();
    appStore.dispatch(setGitHubAuthState(githubBefore));
  });

  let selection = $state<RepoChangeDetail | null>(null);
  const gitlab: GitLabProjectPickerProps = {
    authenticated: true,
    instanceBaseUrl: 'https://gitlab.com',
    scopeKey: 'fixture-scope',
    query: '',
    page: { status: 'ready', items: [], hasMore: false },
    copy: checkoutPickerCopy('projects'),
    onSearch: () => {},
    onMore: () => {},
    onSelect: () => {},
  };
</script>

<section class="w-full min-w-0 p-4" data-testid="repo-picker-sources-fixture">
  <RepoSelector
    rowLabel="Codebase"
    {gitlab}
    triggerAriaLabel="Choose fixture codebase"
    onchange={(event) => (selection = event.detail)}
  />
  <output class="sr-only" data-testid="repo-selection">{JSON.stringify(selection)}</output>
  <output class="sr-only" data-testid="repo-create-calls">{JSON.stringify(calls)}</output>
</section>
