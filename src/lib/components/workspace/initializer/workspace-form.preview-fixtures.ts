import { takeEvery } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { setupSelectedRepositoryForm } from './selected-repository-form.test-fixtures';
import { setupPreviewProviders } from '$lib/components/settings/provider-selector.preview';
import {
  setupModelPickerPreviewHandler,
  setupProviderSelectorPreviewHandlers,
} from '../../../../test/catalog-preview-ipc';
import { mockInvoke, overrideMockIpcHandler } from '$shared/ipc-mock-router';
import { store } from '$store/renderer/store';
import { setupStartOnPreview, startOnPreviewMachine } from './start-on.preview-fixtures';
import {
  workspaceInitializationSubmitted,
  hydrateWorkspaceInitializer,
  setCompactWorkspaceInitializerFormState,
  setWorkspaceInitializerLastSelectedRepo,
  setWorkspaceInitializerRecentRepos,
  setWorkspaceInitializerBranchForRepo,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
import {
  selectCompactWorkspaceInitializerFormState,
  selectWorkspaceInitializerLastSelectedRepo,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors';

import { PROVIDERS_CHANNELS, WORKSPACE_CHANNELS } from '$shared/ipc/channels';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { WORKSPACE_PREFILL_KEY } from '$store/renderer/slices/deep-links/utils/deep-link-workspace';
import { prefillForParent } from '$features/workspace-lineage/workspace-lineage';
import { createModalPrefillRequested } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
import { installMockElectronBridge } from '../../../../test/ct-mock-electron-bridge';
import { workspaceInitializationSaga } from '$store/renderer/slices/workspace-initializer/sagas/workspace-initialization-saga';
import { modelReloadSaga } from '$store/renderer/slices/model/sagas/model-reload-saga';

type WorkspaceFormScenario =
  | 'default'
  | 'long'
  | 'empty'
  | 'config-error'
  | 'orchestration'
  | 'many-repos'
  | 'remote-attachments'
  | 'selection-recovery'
  | 'selection-access-error'
  | 'opening-cold'
  | 'opening-saved'
  | 'opening-stale'
  | 'opening-error'
  | 'opening-empty'
  | 'opening-warm'
  | 'opening-hydration'
  | 'opening-late-prefill'
  | 'parent-chip'
  | 'parent-chip-long'
  | 'parent-chip-submit';

/** The workspace "New workspace from this" starts from in the parent-chip states. */
function previewParentWorkspace(long: boolean): Workspace {
  return {
    id: WorkspaceId('preview-parent-workspace'),
    title: long
      ? 'Plan how workspaces started from one another are recorded, shown and navigated'
      : 'Plan workspace lineage',
    branch: long ? 'feat/workspace-lineage-recording-and-navigation' : 'feat/workspace-lineage',
    repositoryPath: '/fixture/intent',
    status: WorkspaceStatus.Active,
    changesets: [],
    timeline: [],
    conversationInfo: [],
    createdAt: '2026-11-30T09:00:00Z',
    updatedAt: '2026-11-30T09:00:00Z',
  };
}

declare global {
  interface Window {
    /** Set before mount: parent-chip states hold branch lists from the start. */
    __workspaceFormHoldParentBranchesAtStart?: boolean;
    /** Parent-chip states: branch lists served so far (a held list counts once released). */
    __workspaceFormParentBranchLists?: number;
    /** `parent-chip-submit`: every daemon request the real create saga sent, in order. */
    __workspaceFormDaemonRequests?: Array<{ method: string; params: unknown }>;
  }
}

/**
 * The real creation saga against a scripted daemon that records each request. The
 * `workspace.create` answer is an error, so the form stays open and the preview never
 * navigates to a workspace that does not exist.
 */
function setupRecordedCreate(): () => void {
  const restores: Array<() => void> = [];
  const requests: Array<{ method: string; params: unknown }> = [];
  window.__workspaceFormDaemonRequests = requests;
  // The dialog's own reads stay quiet; anything else is recorded and refused.
  const reads: Record<string, unknown> = {
    'host.toolAvailability': { tools: { git: { available: true } } },
    'drafts.get': null,
    'drafts.set': null,
    'specialist.list': { specialists: [] },
  };
  const restoreBridge = installMockElectronBridge((method, params) => {
    if (method in reads) return reads[method];
    if (method === 'specialist.get') {
      const { id } = params as { id: string };
      return { specialist: { id, name: 'Developer' } };
    }
    requests.push({ method, params });
    throw new Error(`The workspace-form preview does not create workspaces (${method})`);
  });
  restores.push(
    overrideMockIpcHandler('file:getDirectoryStatus', () => ({
      success: true,
      data: { exists: true, isDirectory: true, isGitRepo: true },
    })),
  );
  const stopSaga = store.runSaga(workspaceInitializationSaga);
  return () => {
    stopSaga();
    restores.forEach((restore) => restore());
    restoreBridge();
    delete window.__workspaceFormDaemonRequests;
  };
}

/**
 * "New workspace from this": a daemon with workspace lineage and the same `workspace-prefill`
 * entry the Home and workspace menus write (parent chip and the parent's repository; the base
 * branch stays the repository's default). The dialog reads it when it opens.
 */
function setupParentChipPrefill(long: boolean): () => void {
  admitLegacyPrincipal('owner', { workspaceLineage: 1 });
  const parent = previewParentWorkspace(long);
  const originalBranches = appClient.git.getBranches;
  const originalStatus = appClient.git.branchStatus;
  // The parent's checkout is on its feature branch and the form saved another branch for the
  // repository: a parent prefill must still pick the default, `main`.
  const repository = parent.repositoryPath ?? '';
  // `__workspaceFormHoldParentBranchesAtStart` holds branch lists until
  // `workspace-form:release-parent-branches`, so a test can act before one arrives.
  let held: Promise<void> | null = null;
  let releaseHeld = () => {};
  const holdBranches = () => {
    held = new Promise((resolve) => (releaseHeld = resolve));
  };
  const releaseBranches = () => {
    held = null;
    releaseHeld();
  };
  window.__workspaceFormParentBranchLists = 0;
  if (window.__workspaceFormHoldParentBranchesAtStart) holdBranches();
  appClient.git.getBranches = async () => {
    if (held) await held;
    window.__workspaceFormParentBranchLists = (window.__workspaceFormParentBranchLists ?? 0) + 1;
    return {
      branches: ['main', parent.branch, 'saved/topic'],
      remoteBranches: [],
      currentBranch: parent.branch,
      defaultBranch: 'main',
    };
  };
  store.dispatch(setWorkspaceInitializerBranchForRepo(repository, 'saved/topic'));
  appClient.git.branchStatus = async (_repository, branch) => ({
    branch,
    currentBranch: parent.branch,
    isCurrentBranch: branch === parent.branch,
    ahead: 0,
    behind: 0,
    hasUncommittedChanges: false,
  });
  sessionStorage.setItem(WORKSPACE_PREFILL_KEY, JSON.stringify(prefillForParent(parent)));
  // "New workspace from this" again while the dialog is open: the menu writes the prefill and
  // asks the open dialog to re-read it.
  const reopenFromParent = () => {
    sessionStorage.setItem(WORKSPACE_PREFILL_KEY, JSON.stringify(prefillForParent(parent)));
    store.dispatch(createModalPrefillRequested());
  };
  // Any later prefill (a deep link): `detail` is the `workspace-prefill` entry.
  const laterPrefill = (event: Event) => {
    sessionStorage.setItem(WORKSPACE_PREFILL_KEY, JSON.stringify((event as CustomEvent).detail));
    store.dispatch(createModalPrefillRequested());
  };
  window.addEventListener('workspace-form:reopen-from-parent', reopenFromParent);
  window.addEventListener('workspace-form:prefill', laterPrefill);
  window.addEventListener('workspace-form:release-parent-branches', releaseBranches);
  return () => {
    window.removeEventListener('workspace-form:reopen-from-parent', reopenFromParent);
    window.removeEventListener('workspace-form:prefill', laterPrefill);
    window.removeEventListener('workspace-form:release-parent-branches', releaseBranches);
    releaseBranches();
    store.dispatch(setWorkspaceInitializerBranchForRepo(repository, ''));
    sessionStorage.removeItem(WORKSPACE_PREFILL_KEY);
    appClient.git.getBranches = originalBranches;
    appClient.git.branchStatus = originalStatus;
  };
}

export function setupWorkspaceFormPreview(
  scenario: WorkspaceFormScenario,
  onOpenExternal?: (url: string) => void,
  onBranchRequest?: (request: { repository: string; status: string }) => void,
  onSubmission?: (submission: { repoPath: string; branch: string; prompt: string }) => void,
) {
  const restores: Array<() => void> = [];
  const opening = scenario.startsWith('opening-');
  restores.push(
    overrideMockIpcHandler('shell:openExternal', (params) => {
      if (
        typeof params !== 'object' ||
        params === null ||
        !('url' in params) ||
        typeof params.url !== 'string'
      ) {
        throw new TypeError('Expected an external URL in the workspace form preview');
      }
      onOpenExternal?.(params.url);
      return { success: true };
    }),
  );
  const previousForm = selectCompactWorkspaceInitializerFormState.select(store.state);
  store.dispatch(setCompactWorkspaceInitializerFormState(null));
  restores.push(() => store.dispatch(setCompactWorkspaceInitializerFormState(previousForm)));
  restores.push(
    setupSelectedRepositoryForm(
      scenario === 'config-error' ? 'gitlab' : 'github',
      scenario !== 'config-error',
      { deferHydration: opening },
    ),
  );
  if (opening || scenario === 'selection-recovery' || scenario === 'selection-access-error') {
    // Observe the form action only. This fixture never starts the creation saga.
    restores.push(
      store.runSaga(function* () {
        yield* takeEvery(workspaceInitializationSubmitted, function* (action) {
          const submission = action.payload.submission;
          if (submission.entrypoint === 'compact') {
            const { repoPath, branch, prompt } = submission;
            onSubmission?.({ repoPath, branch, prompt });
          }
        });
      }),
    );
  }
  if (scenario === 'opening-late-prefill') {
    const originalBranches = appClient.git.getBranches;
    const originalStatus = appClient.git.branchStatus;
    appClient.git.getBranches = async (repository) => {
      onBranchRequest?.({ repository, status: 'loading' });
      const result = {
        branches: ['trunk', 'release/next'],
        remoteBranches: [],
        currentBranch: 'release/next',
        defaultBranch: 'trunk',
      };
      onBranchRequest?.({ repository, status: 'ready' });
      return result;
    };
    appClient.git.branchStatus = async (_repository, branch) => ({
      branch,
      currentBranch: 'release/next',
      isCurrentBranch: branch === 'release/next',
      ahead: 0,
      behind: 0,
      hasUncommittedChanges: false,
    });
    store.dispatch(
      hydrateWorkspaceInitializer({
        compactFormState: {
          repoType: 'local',
          repoPath: '/fixture/prefill',
          githubUrl: '',
          branch: '',
          isValidPath: true,
          selectedSpecialist: 'developer',
          isTeamMode: false,
          selectedProvider: 'codex',
          selectedModel: 'gpt-5.4',
          modelWasOverridden: true,
        },
        branchByRepo: {},
      }),
    );
    restores.push(() => {
      appClient.git.getBranches = originalBranches;
      appClient.git.branchStatus = originalStatus;
    });
  } else if (opening) {
    const previousInitializer = store.state.workspaceInitializer;
    const originalBranches = appClient.integrations.githubBranches;
    const originalCached = appClient.integrations.githubBranchesCached;
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const releaseBranches = () => release?.();
    window.addEventListener('workspace-form:release-branches', releaseBranches);
    let requestCount = 0;
    appClient.integrations.githubBranchesCached = async () =>
      scenario === 'opening-warm'
        ? { cached: true, branches: ['cached-default'], defaultBranch: 'cached-default' }
        : { cached: false, branches: [] };
    appClient.integrations.githubBranches = async (owner, repo) => {
      const repository = `${owner}/${repo}`;
      const attempt = ++requestCount;
      onBranchRequest?.({ repository, status: 'loading' });
      await pending;
      if (scenario === 'opening-error' && attempt === 1) {
        onBranchRequest?.({ repository, status: 'error' });
        throw new Error('network unavailable in opening fixture');
      }
      if (scenario === 'opening-empty') {
        onBranchRequest?.({ repository, status: 'empty' });
        return { branches: [], defaultBranch: '' };
      }
      onBranchRequest?.({ repository, status: attempt > 1 ? 'retry-ready' : 'ready' });
      return {
        branches: scenario === 'opening-stale' ? ['trunk'] : ['trunk', 'main'],
        defaultBranch: 'trunk',
      };
    };
    const agentSettings = {
      selectedSpecialist: 'developer',
      isTeamMode: false,
      selectedProvider: 'codex',
      selectedModel: 'gpt-5.4',
      modelWasOverridden: true,
    };
    const remembered = scenario !== 'opening-cold' && scenario !== 'opening-warm';
    // Use the production hydration action, held until after mount in the late case.
    // This isolates the form's hydration consumer, not settings transport or persistence.
    const finishHydration = () =>
      store.dispatch(
        hydrateWorkspaceInitializer({
          compactFormState:
            scenario === 'opening-hydration'
              ? agentSettings
              : {
                  ...agentSettings,
                  repoType: 'github',
                  repoPath: 'intent-hq/intent',
                  githubUrl: 'https://github.com/intent-hq/intent',
                  branch: '',
                  isValidPath: true,
                },
          lastSelectedRepo: {
            type: 'github',
            path: 'intent-hq/intent',
            githubUrl: 'https://github.com/intent-hq/intent',
            isValidPath: true,
          },
          branchByRepo: remembered ? { 'intent-hq/intent': 'main' } : {},
          recentRepos: [],
        }),
      );
    if (scenario === 'opening-hydration') {
      window.addEventListener('workspace-form:release-hydration', finishHydration, { once: true });
    } else {
      finishHydration();
    }
    restores.push(() => {
      window.removeEventListener('workspace-form:release-branches', releaseBranches);
      window.removeEventListener('workspace-form:release-hydration', finishHydration);
      releaseBranches();
      appClient.integrations.githubBranches = originalBranches;
      appClient.integrations.githubBranchesCached = originalCached;
      store.dispatch(
        hydrateWorkspaceInitializer({
          branchByRepo: previousInitializer.branchByRepo,
          lastSelectedRepo: previousInitializer.lastSelectedRepo,
        }),
      );
    });
  }
  if (scenario === 'selection-recovery' || scenario === 'selection-access-error') {
    const originalBranches = appClient.integrations.githubBranches;
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const releaseBranches = () => release?.();
    window.addEventListener('workspace-form:release-branches', releaseBranches);
    appClient.integrations.githubBranches = async (owner, repo) => {
      const repository = `${owner}/${repo}`;
      onBranchRequest?.({ repository, status: 'loading' });
      if (scenario === 'selection-access-error') {
        onBranchRequest?.({ repository, status: 'no-access' });
        throw new Error('404 Repository not found');
      }
      if (repository === 'fixture-owner/new-app') {
        await pending;
        onBranchRequest?.({ repository, status: 'ready' });
        return { branches: ['develop', 'feature/new-app'], defaultBranch: 'develop' };
      }
      const result = await originalBranches(owner, repo);
      onBranchRequest?.({ repository, status: 'ready' });
      return result;
    };
    restores.push(() => {
      window.removeEventListener('workspace-form:release-branches', releaseBranches);
      appClient.integrations.githubBranches = originalBranches;
      releaseBranches();
    });
  }
  restores.push(setupPreviewProviders());
  const unavailable = { available: false };
  restores.push(
    setupProviderSelectorPreviewHandlers({
      hasAnyProvider: true,
      hiddenProviders: [],
      providers: {
        codex: { available: true, authenticated: true },
        claudeCode: { available: true, authenticated: true },
        auggie: unavailable,
        cortex: unavailable,
        mock: unavailable,
        opencode: unavailable,
        pi: unavailable,
        droid: unavailable,
        grok: unavailable,
        unsloth: unavailable,
      },
    }),
  );
  restores.push(
    setupModelPickerPreviewHandler('codex', [
      { value: 'gpt-5.4', label: 'GPT-5.4', effortLevels: ['low', 'medium', 'high'] },
      { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    ]),
  );
  restores.push(
    setupModelPickerPreviewHandler('claude-code', [
      { value: 'claude-opus-4-6', label: 'Opus 4.6' },
    ]),
  );
  restores.push(
    overrideMockIpcHandler('system:check-git', () => ({
      success: true,
      data: { available: true, version: '2.50.0' },
    })),
  );
  const bridge = window.electronAPI;
  const previousInvoke = bridge?.invoke;
  if (bridge && previousInvoke) {
    bridge.invoke = (channel, ...args) =>
      channel === PROVIDERS_CHANNELS.GET_MODELS
        ? mockInvoke(channel, ...args)
        : previousInvoke.call(bridge, channel, ...args);
    restores.push(() => {
      bridge.invoke = previousInvoke;
    });
  }
  restores.push(store.runSaga(modelReloadSaga));
  if (scenario === 'empty') {
    const previousLastRepo = selectWorkspaceInitializerLastSelectedRepo.select(store.state);
    store.dispatch(setWorkspaceInitializerLastSelectedRepo(null));
    store.dispatch(setWorkspaceInitializerRecentRepos([]));
    restores.push(() => store.dispatch(setWorkspaceInitializerLastSelectedRepo(previousLastRepo)));
    restores.push(
      overrideMockIpcHandler(WORKSPACE_CHANNELS.GET_RECENT_REPOSITORIES, () => ({
        success: true,
        data: [],
      })),
    );
  }
  if (scenario === 'remote-attachments') {
    restores.push(
      setupStartOnPreview([startOnPreviewMachine('d-mac', 'Mac mini', 'connected', ['gpt-5.4'])], {
        remoteBackend: false,
      }),
    );
  }
  if (scenario === 'many-repos') {
    const repositories = Array.from({ length: 12 }, (_, index) => {
      const name = `history-repo-${String(index + 1).padStart(2, '0')}`;
      return {
        path: `fixture-owner/${name}`,
        name,
        owner: 'fixture-owner',
        githubUrl: `https://github.com/fixture-owner/${name}`,
        addedAt: '2026-09-01T00:00:00Z',
        lastUsedAt: new Date(Date.UTC(2026, 9, index + 1)).toISOString(),
      };
    });
    restores.push(
      overrideMockIpcHandler(WORKSPACE_CHANNELS.GET_RECENT_REPOSITORIES, () => ({
        success: true,
        data: [...repositories, repositories[5]],
      })),
    );
  }
  if (scenario !== 'config-error' && !opening) {
    const name =
      scenario === 'long'
        ? 'a-deliberately-long-repository-name-for-workspace-navigation'
        : 'intent';
    store.dispatch(
      setCompactWorkspaceInitializerFormState({
        repoType: scenario === 'empty' ? 'local' : 'github',
        repoPath: scenario === 'empty' ? '' : `intent-hq/${name}`,
        githubUrl: scenario === 'empty' ? '' : `https://github.com/intent-hq/${name}`,
        branch:
          scenario === 'empty'
            ? ''
            : scenario === 'long'
              ? 'feature/a-long-branch-name-for-the-new-workspace-form'
              : 'trunk',
        isValidPath: scenario !== 'empty',
        selectedSpecialist: scenario === 'orchestration' ? 'spec-writer' : 'developer',
        isTeamMode: scenario === 'orchestration',
        selectedProvider: 'codex',
        selectedModel: 'gpt-5.4',
        modelWasOverridden: true,
        ...(scenario === 'remote-attachments' ? { startOnMachineId: 'd-mac' } : {}),
      }),
    );
  }

  if (scenario.startsWith('parent-chip')) {
    restores.push(setupParentChipPrefill(scenario === 'parent-chip-long'));
  }
  if (scenario === 'parent-chip-submit') restores.push(setupRecordedCreate());

  return () => restores.reverse().forEach((restore) => restore());
}
