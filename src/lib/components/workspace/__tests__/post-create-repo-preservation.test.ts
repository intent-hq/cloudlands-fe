import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 *
 * Regression test (intent-hq/monorepo#2148): after a successful create,
 * `clearForm()` must preserve the repo selection (repoPath/repoType/
 * githubUrl/branch/isNewRepo/isValidPath/scope) in the persisted form state
 * so the next new-workspace form re-opens on the same repo, while still
 * clearing per-create state (remoteSetup). Agent prefs stay preserved, and
 * the last-used setup script is restored for the preserved repo.
 */
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DraftAttachment } from '$lib/client/app-client';
import type {
  CompactWorkspaceInitializerFormState,
  WorkspaceInitializerDraftRestore,
  WorkspaceInitializationOutcome,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-types';
import { createWorkspaceDraftDispatchAdapter } from './workspace-draft-dispatch.test-helper';
import { createWorkspaceInitializationDispatchAdapter } from './workspace-initialization-dispatch.test-helper';

const admittedFixture = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
beforeEach(() => {
  admittedFixture.state = withLegacyPrincipal({});
});

const mocks = vi.hoisted(() => {
  const readable = <T>(getter: () => T) => ({
    subscribe(run: (value: T) => void) {
      run(getter());
      return () => {};
    },
  });
  function writable<T>(initial: T) {
    let value = initial;
    const subscribers = new Set<(value: T) => void>();
    return {
      subscribe(run: (value: T) => void) {
        subscribers.add(run);
        run(value);
        return () => subscribers.delete(run);
      },
      set(next: T) {
        value = next;
        for (const run of subscribers) run(next);
      },
    };
  }
  return {
    readable,
    dispatch: vi.fn(),
    goto: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    draftGet: vi.fn(),
    draftSet: vi.fn(),
    draftClear: vi.fn(),
    persistedDraft: null as {
      text: string;
      attachments?: DraftAttachment[];
      updatedAt: string;
    } | null,
    getLastUsedSetupScript: vi.fn(() => undefined),
    recordLastUsedSetupScript: vi.fn(),
    draftRestore$: writable<WorkspaceInitializerDraftRestore | undefined>(undefined),
    initializationOutcome$: writable<Partial<WorkspaceInitializationOutcome> | undefined>(
      undefined,
    ),
    // Per-test persisted form state returned by the selector mock (read
    // synchronously at component init as `savedState`).
    savedFormState: null as unknown,
  };
});

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: mocks.goto,
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({ ...admittedFixture.state }),
    dispatch: mocks.dispatch,
  });
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
    >()),
    selectWorkspaceInitializerAgentForRepo: { select: () => null },
    selectWorkspaceInitializerGitAvailability: () => ({
      subscribe(run: (value: boolean) => void) {
        run(true);
        return () => {};
      },
    }),
    selectWorkspaceInitializerHydrated: () => mocks.readable(() => false),
    selectCompactWorkspaceInitializerFormState: () => mocks.readable(() => mocks.savedFormState),
    selectWorkspaceInitializerLastSelectedRepo: () => mocks.readable(() => null),
    selectWorkspaceInitializerLastSubmittedAgent: () => mocks.readable(() => null),
    selectWorkspaceInitializerRecentRepos: () => mocks.readable(() => []),
    selectWorkspaceInitializerPendingGitHubPrefill: () => mocks.readable(() => null),
    selectWorkspaceInitializerDefaultParentPath: () => mocks.readable(() => ''),
    selectWorkspaceInitializerDraftAuthority: () => ({
      subscribe(run: (value: { restore: WorkspaceInitializerDraftRestore | undefined }) => void) {
        return mocks.draftRestore$.subscribe((restore) => run({ restore }));
      },
    }),
    selectWorkspaceInitializationOutcomeForConsumer: () => mocks.initializationOutcome$,
    selectWorkspaceInitializationResume: { select: () => undefined },
  }),
);

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectAvailableModels: () => mocks.readable(() => []),
  selectSelectedModel: () => mocks.readable(() => undefined),
}));

vi.mock(
  '$store/renderer/slices/provider-settings/provider-settings-selectors',
  async (importOriginal) => {
    const { createMockSelector } =
      await import('$store/renderer/utils/test-helpers/selector-runtime');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/provider-settings/provider-settings-selectors')
      >()),
      selectActiveProviderId: createMockSelector('auggie'),
      selectEnabledProviders: createMockSelector({}),
    };
  },
);

vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: Object.assign(
    () =>
      mocks.readable(() => [
        { id: 'spec-writer', name: 'Coordinator', description: '', role: 'orchestrator' },
        { id: 'developer', name: 'Developer', description: '' },
      ]),
    {
      select: vi.fn(() => []),
    },
  ),
  selectCustomSpecialistsLoaded: () => mocks.readable(() => true),
  selectFileSpecialistsLoaded: () => mocks.readable(() => true),
  selectEffectiveBehaviorPrompt: { select: vi.fn(() => undefined) },
  selectEffectiveModel: { select: vi.fn(() => undefined) },
  selectEffectiveCodingAgent: { select: vi.fn(() => undefined) },
  selectUserOverrides: { select: vi.fn(() => ({ modelOverrides: {} })) },
  selectOrchestratorSpecialist: Object.assign(
    () =>
      mocks.readable(() => ({
        id: 'spec-writer',
        name: 'Coordinator',
        description: '',
        role: 'orchestrator',
      })),
    {
      select: vi.fn(() => ({
        id: 'spec-writer',
        name: 'Coordinator',
        description: '',
        role: 'orchestrator',
      })),
    },
  ),
}));

vi.mock('$features/setup-scripts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/setup-scripts')>()),
  SETUP_SCRIPT_TEMPLATES: [],
  getTemplateContent: vi.fn(() => ''),
  chooseDefaultSetupScript: vi.fn(() => ({ content: '', name: 'Custom', source: 'custom' })),
  fetchRepoConfigSetupScript: vi.fn(async () => null),
  fetchGitHubRepoConfigSetupScript: vi.fn(async () => null),
  probeRepoConfigSetupScript: vi.fn(),
  repoIdentityKey: vi.fn((identity: { path: string | null }) => identity.path),
  createRepoConfigProbeScheduler: vi.fn(() => ({
    onSelectionChange: vi.fn(),
    settled: vi.fn(async () => {}),
    dispose: vi.fn(),
  })),
  resolveSetupScriptParam: vi.fn(() => undefined),
  REPO_CONFIG_SCRIPT_NAME: 'Repo config',
}));

vi.mock('$features/setup-scripts/last-used', () => ({
  getLastUsedSetupScript: mocks.getLastUsedSetupScript,
  recordLastUsedSetupScript: mocks.recordLastUsedSetupScript,
}));

vi.mock('$lib/config/debug', () => ({
  debugConfig: { get: vi.fn(() => false) },
}));

vi.mock('$lib/client', () => ({
  appClient: {
    git: { pull: vi.fn(async () => ({ success: true })) },
    drafts: {
      get: mocks.draftGet,
      set: mocks.draftSet,
      clear: mocks.draftClear,
    },
  },
}));

vi.mock('$lib/client/live/live-prompt-enhancement', () => ({
  enhancePrompt: vi.fn(async (p: string) => ({ enhanced: p })),
  isEnhancePromptAvailable: vi.fn(() => true),
}));

vi.mock('$lib/utils/workspace-validation', () => ({
  getGitErrorMessage: (message: string) => message,
  parseGitHubUrl: vi.fn(() => null),
  validateBranchName: vi.fn(() => ({ valid: true })),
  validateInitialPrompt: vi.fn(() => ({ valid: true })),
  validateRepoPath: vi.fn(async () => ({ valid: true })),
}));

vi.mock('$store/renderer/slices/workspace/utils/workspace.client', () => ({
  workspaceClient: { create: mocks.create, update: mocks.update },
}));

vi.mock('$lib/electron-bridge', () => ({
  isElectron: vi.fn(() => true),
  invoke: vi.fn(async (channel: string) => {
    if (channel === 'system:check-git') {
      return { success: true, data: { available: true, version: '2.44.0' } };
    }
    return { success: true, data: null };
  }),
  listen: vi.fn(async () => () => {}),
  listenSync: vi.fn(() => () => {}),
  emit: vi.fn(async () => {}),
}));

vi.mock('$lib/components/ui/RichTextarea.svelte', async () => ({
  default: (await import('./mocks/MockRichTextarea.svelte')).default,
}));

vi.mock('$lib/components/modals/PullConflictDialog.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('$lib/components/modals/SetupScriptModal.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('$lib/components/workspace/initializer/InitialAgentPicker.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('$lib/components/workspace/initializer/IssueSuggestions.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
  preloadIssues: vi.fn(),
}));

vi.mock('$lib/components/workspace/initializer/RepoAndBranchPicker.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('$lib/components/chat/AttachmentPreview.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('svelte-fa', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

import CompactWorkspaceInitializer from '../CompactWorkspaceInitializer.svelte';
import { warmImport } from '../../../../test/warm-import';

const PREFILL_KEY = 'workspace-prefill';
const SET_COMPACT_FORM_STATE = 'workspaceInitializer/setCompactFormState';

function mockCreateSuccess() {
  mocks.create.mockResolvedValue({
    ok: true,
    data: {
      workspace: {
        id: 'ws-created',
        title: 'Created workspace',
        path: '/tmp/ws-created',
        repositoryPath: '/tmp/test-repo',
        worktreePath: '/tmp/ws-created',
        status: 'Active',
      },
      initialAgent: { id: 'agent-created' },
    },
  });
}

/** The form state persisted by clearForm() — the last setCompactFormState dispatch. */
function lastPersistedFormState(): CompactWorkspaceInitializerFormState {
  const persisted = mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter((action) => action.type === SET_COMPACT_FORM_STATE);
  expect(persisted.length).toBeGreaterThan(0);
  return persisted[persisted.length - 1].payload[0];
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('./mocks/MockRichTextarea.svelte'));
warmImport(() => import('../initializer/__tests__/mocks/MockComponent.svelte'));

describe('post-create repo-field preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const initialize = createWorkspaceInitializationDispatchAdapter({
      create: mocks.create,
      setOutcome: (outcome) => mocks.initializationOutcome$.set(outcome),
    });
    const drafts = createWorkspaceDraftDispatchAdapter({
      get: mocks.draftGet,
      set: mocks.draftSet,
      clear: mocks.draftClear,
      setRestore: (restore) => mocks.draftRestore$.set(restore),
    });
    mocks.dispatch.mockImplementation((action) => (drafts(action) ? action : initialize(action)));
    sessionStorage.clear();
    mocks.draftRestore$.set(undefined);
    mocks.initializationOutcome$.set(undefined);
    mocks.savedFormState = null;
    mocks.persistedDraft = null;
    mocks.goto.mockReset();
    mocks.draftGet.mockImplementation(async () => mocks.persistedDraft);
    mocks.draftSet.mockImplementation(async (_workspaceId, _agentId, text: string) => {
      mocks.persistedDraft = text ? { text, updatedAt: '2026-09-21T00:00:00Z' } : null;
    });
    mocks.draftClear.mockImplementation(async () => {
      mocks.persistedDraft = null;
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    sessionStorage.clear();
  });

  it('clears the submitted prompt before navigation can unmount the form', async () => {
    mockCreateSuccess();
    let finishNavigation!: () => void;
    mocks.goto.mockImplementation(
      () => new Promise<void>((resolve) => (finishNavigation = resolve)),
    );
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Submitted prompt',
        autoCreate: true,
      }),
    );
    const { component, getByRole } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    try {
      await waitFor(() => expect(mocks.goto).toHaveBeenCalled());
      expect(mocks.draftClear).toHaveBeenCalledWith('__new-workspace__', '__initializer__');
      expect(getByRole('textbox').textContent?.trim()).toBe('');
    } finally {
      finishNavigation?.();
    }
  });

  it('does not resurrect a submitted draft when closing immediately after success', async () => {
    vi.useFakeTimers();
    mockCreateSuccess();
    let draftAtNavigation: typeof mocks.persistedDraft | undefined;
    mocks.goto.mockImplementation(async () => {
      window.dispatchEvent(new Event('beforeunload'));
      draftAtNavigation = mocks.persistedDraft;
    });
    let unmountForm!: () => void;
    const oncreate = vi.fn(() => unmountForm());
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Submitted prompt',
        autoCreate: true,
      }),
    );
    const { component, unmount } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false, oncreate },
    });
    unmountForm = unmount;
    await component.applyPrefill();
    await vi.waitFor(() => expect(oncreate).toHaveBeenCalled(), { interval: 1 });
    expect(draftAtNavigation).toBeNull();
    expect(mocks.persistedDraft).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.persistedDraft).toBeNull();

    const reopened = render(CompactWorkspaceInitializer, { props: { isExpanded: false } });
    await vi.advanceTimersByTimeAsync(300);
    expect(reopened.getByRole('textbox').textContent?.trim()).toBe('');
  });

  it('keeps the prompt for retry when workspace creation fails', async () => {
    mocks.create.mockResolvedValue({ ok: false, error: 'Create failed' });
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Keep this draft',
        autoCreate: true,
      }),
    );
    const { component, getByRole, unmount } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(getByRole('textbox').getAttribute('data-disabled')).toBe('false'));
    expect(getByRole('textbox').textContent).toContain('Keep this draft');
    expect(mocks.draftClear).not.toHaveBeenCalled();
    expect(mocks.goto).not.toHaveBeenCalled();
    unmount();
    expect(mocks.persistedDraft?.text).toBe('Keep this draft');
  });

  it.each(['after creation', 'before creation'])(
    'ignores stale restore work when drafts.get resolves %s',
    async (restoreTiming) => {
      vi.useFakeTimers();
      mockCreateSuccess();
      let resolveRestore!: (draft: NonNullable<typeof mocks.persistedDraft>) => void;
      mocks.draftGet.mockImplementationOnce(
        () => new Promise((resolve) => (resolveRestore = resolve)),
      );
      let finishNavigation!: () => void;
      mocks.goto.mockImplementation(
        () => new Promise<void>((resolve) => (finishNavigation = resolve)),
      );
      const { component, getByRole, unmount } = render(CompactWorkspaceInitializer, {
        props: { isExpanded: false },
      });
      const staleDraft = {
        text: 'Old persisted prompt',
        updatedAt: '2026-09-21T00:00:00Z',
        attachments: [
          {
            id: 'old-image',
            type: 'file',
            label: 'old.png',
            imageData: 'aGVsbG8=',
            imageMimeType: 'image/png',
          },
        ],
      };
      try {
        if (restoreTiming === 'before creation') {
          resolveRestore({ ...staleDraft, attachments: [] });
          await vi.advanceTimersByTimeAsync(0);
          // The restore's delayed editor update is still queued at 50ms.
        }
        sessionStorage.setItem(
          PREFILL_KEY,
          JSON.stringify({
            repoPath: '/tmp/test-repo',
            branch: 'main',
            prompt: 'Submitted prompt',
            autoCreate: true,
          }),
        );
        await component.applyPrefill();
        await vi.waitFor(() => expect(mocks.goto).toHaveBeenCalledOnce(), { interval: 1 });
        expect(mocks.draftClear).toHaveBeenCalled();
        mocks.draftSet.mockClear();
        if (restoreTiming === 'after creation') resolveRestore(staleDraft);
        await vi.advanceTimersByTimeAsync(300);
        expect(getByRole('textbox').textContent?.trim()).toBe('');
        unmount();
        expect(mocks.draftSet).not.toHaveBeenCalled();
        expect(mocks.persistedDraft).toBeNull();
      } finally {
        finishNavigation?.();
      }
    },
  );

  it('preserves the local repo selection and agent prefs in the persisted form state', async () => {
    mockCreateSuccess();
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
        autoCreate: true,
      }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    const formState = lastPersistedFormState();
    expect(formState).toMatchObject({
      repoPath: '/tmp/test-repo',
      repoType: 'local',
      githubUrl: '',
      branch: 'main',
      isNewRepo: false,
      isValidPath: true,
      scope: '',
    });
    // Agent prefs — always preserved (first-launch default: single Developer)
    expect(formState.selectedSpecialist).toBe('developer');
    expect(formState.isTeamMode).toBe(false);
    // No scope selected → no scopeRepoPath
    expect(formState.scopeRepoPath).toBeUndefined();
  });

  it('round-trips a preserved GitHub selection (repoType github + githubUrl)', async () => {
    mockCreateSuccess();
    mocks.savedFormState = {
      repoPath: '/tmp/clones/acme-app',
      repoType: 'github',
      githubUrl: 'https://github.com/acme/app',
      branch: 'main',
      isNewRepo: false,
      isValidPath: true,
      scope: 'packages/app',
      scopeRepoPath: '/tmp/clones/acme-app',
    } satisfies CompactWorkspaceInitializerFormState;
    // Prefill with prompt only — no repoPath, so the restored GitHub
    // selection is not overridden.
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({ prompt: 'Build the thing', autoCreate: true }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    expect(lastPersistedFormState()).toMatchObject({
      repoPath: '/tmp/clones/acme-app',
      repoType: 'github',
      githubUrl: 'https://github.com/acme/app',
      branch: 'main',
      isValidPath: true,
      scope: 'packages/app',
      scopeRepoPath: '/tmp/clones/acme-app',
    });

    // Setup-script restoration keys GitHub repos by path + source URL
    expect(mocks.getLastUsedSetupScript).toHaveBeenCalledWith(
      '/tmp/clones/acme-app',
      'https://github.com/acme/app',
    );
  });

  it('clears remoteSetup in the persisted form state (stale remote state must not leak)', async () => {
    mockCreateSuccess();
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
        autoCreate: true,
        environmentType: 'remote',
        sshConfig: { host: 'remote-host', port: 22, username: 'dev' },
      }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    const formState = lastPersistedFormState();
    expect(formState.remoteSetup).toBeNull();
    // Repo selection is still preserved alongside the cleared remote state
    expect(formState.repoPath).toBe('/tmp/test-repo');
  });

  it('resets a remote selection to defaults (unusable without its cleared remoteSetup)', async () => {
    mockCreateSuccess();
    // A restored remote selection: submission depends on remoteSetup
    // (workspacePath/environmentConfig), which clearForm always nulls, so
    // preserving repoType 'remote' would leave a valid-looking broken form.
    mocks.savedFormState = {
      repoPath: '/remote/workspace/app',
      repoType: 'remote',
      githubUrl: '',
      branch: 'main',
      isNewRepo: false,
      isValidPath: true,
      scope: '',
      remoteSetup: {
        type: 'remote',
        host: 'remote-host',
        port: 22,
        username: 'dev',
        workspacePath: '/remote/workspace/app',
      },
    } satisfies CompactWorkspaceInitializerFormState;
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({ prompt: 'Build the thing', autoCreate: true }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    expect(lastPersistedFormState()).toMatchObject({
      repoPath: '',
      repoType: 'local',
      githubUrl: '',
      branch: '',
      isNewRepo: false,
      isValidPath: false,
      scope: '',
      remoteSetup: null,
    });
  });

  it('restores the last used setup script for the preserved local repo', async () => {
    mockCreateSuccess();
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
        autoCreate: true,
      }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: false },
    });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    // Local repos key last-used by path only (no source URL)
    expect(mocks.getLastUsedSetupScript).toHaveBeenCalledWith('/tmp/test-repo', undefined);
  });
});
