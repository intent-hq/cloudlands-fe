import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 *
 * Regression tests (intent-hq/monorepo#2678) at the CompactWorkspaceInitializer
 * level, with the REAL InitialAgentPicker rendered: a valid persisted model
 * override survives workspace-initializer hydration and is submitted as
 * `initialAgent.model`; an in-session pick survives late hydration
 * (the applyAgentSettings re-application must not overwrite it).
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  CompactWorkspaceInitializationSubmission,
  CompactWorkspaceInitializerFormState,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-types';
import { createWorkspaceInitializationDispatchAdapter } from './workspace-initialization-dispatch.test-helper';

const mocks = vi.hoisted(() => {
  function writable<T>(initial: T) {
    let value = initial;
    const subs = new Set<(v: T) => void>();
    return {
      subscribe(run: (v: T) => void) {
        subs.add(run);
        run(value);
        return () => subs.delete(run);
      },
      set(v: T) {
        value = v;
        for (const run of subs) run(v);
      },
    };
  }
  const readable = <T>(value: T) => ({
    subscribe(run: (v: T) => void) {
      run(value);
      return () => {};
    },
  });
  return {
    writable,
    readable,
    principalState: {} as Record<string, unknown>,
    dispatch: vi.fn(),
    goto: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    hydrated$: writable(false),
    selectedModel$: writable(''),
    configuredModels$: writable<Record<string, string>>({}),
    defaultReasoningEffort$: writable(''),
    compactFormState$: writable<unknown>(null),
    lastSubmittedAgent$: writable<unknown>(null),
    initializationOutcome$: writable<
      | Partial<
          import('$store/renderer/slices/workspace-initializer/workspace-initializer-types').WorkspaceInitializationOutcome
        >
      | undefined
    >(undefined),
    agentByRepo: {} as Record<string, unknown>,
    // Never resolves: provider availability stays unknown, so it is never
    // clearing evidence — the provider-models catalog below decides validity.
    getProviderAvailability: vi.fn(() => new Promise(() => {})),
  };
});

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: mocks.goto,
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const { initialState, providerCatalogLoaded, providerCatalogReducer } =
    await import('$store/renderer/slices/provider-catalog/provider-catalog-slice');
  const { MOCK_PROVIDER_CATALOG } =
    await import('../../../../test/fixtures/provider-catalog.fixture');
  const providerCatalog = providerCatalogReducer(
    initialState,
    providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
  );
  return createAppStoreMockModule({
    state: () => ({
      ...mocks.principalState,
      providerCatalog,
      providerSettings: { enabledProviders: {} },
      model: { defaultProviderId: 'auggie' },
      // The auggie catalog KNOWS opus4.6 — the restored override is valid.
      providerModels: {
        byProviderId: {
          auggie: {
            models: ['fable-5', 'opus4.6', 'user-picked-model'].map((value) => ({
              value,
              effortLevels: ['low', 'high'],
            })),
            fetchedAt: '2026-08-15T00:00:00.000Z',
          },
        },
        clearEpoch: 0,
      },
      hardwareConsole: { pttRecording: false, voiceTranscribing: false },
      workspaceCreateProgress: { byProgressId: {} },
    }),
    dispatch: mocks.dispatch,
  });
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
    >()),
    selectWorkspaceInitializerAgentForRepo: {
      select: (_state: unknown, repoKey: string) => mocks.agentByRepo[repoKey] ?? null,
    },
    selectWorkspaceInitializerGitAvailability: () => ({
      subscribe(run: (value: boolean) => void) {
        run(true);
        return () => {};
      },
    }),
    selectWorkspaceInitializerHydrated: () => mocks.hydrated$,
    selectCompactWorkspaceInitializerFormState: () => mocks.compactFormState$,
    selectWorkspaceInitializerLastSelectedRepo: () => mocks.readable(null),
    selectWorkspaceInitializerLastSubmittedAgent: () => mocks.lastSubmittedAgent$,
    selectWorkspaceInitializerRecentRepos: () => mocks.readable([]),
    selectWorkspaceInitializerRecentSpecialistIds: () => mocks.readable([]),
    selectWorkspaceInitializerPendingGitHubPrefill: () => mocks.readable(null),
    selectWorkspaceInitializerDefaultParentPath: () => mocks.readable(''),
    selectWorkspaceInitializerDraftAuthority: () =>
      mocks.readable({ restore: undefined, clear: undefined }),
    selectWorkspaceInitializationOutcomeForConsumer: () => mocks.initializationOutcome$,
    selectWorkspaceInitializationResume: { select: () => undefined },
  }),
);

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectAvailableModels: () => mocks.readable([]),
  selectAvailableModelsProviderId: () => mocks.readable(''),
  selectSelectedModel: () => mocks.selectedModel$,
  selectProviderModels: () => mocks.configuredModels$,
  selectDefaultReasoningEffort: () => mocks.defaultReasoningEffort$,
  selectModelEffortLevels: { select: () => undefined },
}));

vi.mock(
  '$store/renderer/slices/provider-settings/provider-settings-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-settings/provider-settings-selectors')
    >()),
    selectActiveProviderId: () => mocks.readable('auggie'),
    selectEnabledProviders: () => mocks.readable({}),
  }),
);

vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: Object.assign(
    () =>
      mocks.readable([
        { id: 'spec-writer', name: 'Coordinator', description: '', resolvedModel: 'fable-5' },
      ]),
    {
      select: vi.fn(() => [
        { id: 'spec-writer', name: 'Coordinator', description: '', resolvedModel: 'fable-5' },
      ]),
    },
  ),
  selectCustomSpecialistsLoaded: () => mocks.readable(true),
  selectFileSpecialistsLoaded: () => mocks.readable(true),
  selectUserOverrides: { select: vi.fn(() => ({ modelOverrides: {} })) },
  selectEffectiveBehaviorPrompt: { select: vi.fn(() => undefined) },
  selectEffectiveModel: { select: vi.fn(() => undefined) },
  selectEffectiveCodingAgent: { select: vi.fn(() => undefined) },
  selectOrchestratorSpecialist: Object.assign(
    () =>
      mocks.readable({
        id: 'spec-writer',
        name: 'Coordinator',
        description: '',
        role: 'orchestrator',
        teamAgents: ['implementor', 'verifier'],
        icon: 'coordinator',
      }),
    {
      select: vi.fn(() => ({
        id: 'spec-writer',
        name: 'Coordinator',
        description: '',
        role: 'orchestrator',
        teamAgents: ['implementor', 'verifier'],
        icon: 'coordinator',
      })),
    },
  ),
  filterModalPickableSpecialists: (specialists: Array<{ role?: string }>) =>
    specialists.filter((s) => s.role !== 'internal'),
}));

vi.mock('$store/renderer/slices/github-auth/github-auth-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-selectors')
  >()),
  selectGitHubAuthIsAuthenticated: () => mocks.readable(true),
}));

vi.mock('$features/providers/provider-availability.client', () => ({
  getProviderAvailability: mocks.getProviderAvailability,
}));

vi.mock('$lib/utils/workspace-navigation', () => ({
  navigateToSettings: vi.fn(),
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
  getLastUsedSetupScript: vi.fn(() => undefined),
  recordLastUsedSetupScript: vi.fn(),
}));

vi.mock('$lib/config/debug', () => ({
  debugConfig: { get: vi.fn(() => false) },
}));

vi.mock('$lib/client', () => ({
  appClient: {
    git: { pull: vi.fn(async () => ({ success: true })) },
    drafts: {
      get: vi.fn(async () => null),
      set: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    },
    specialists: {
      list: vi.fn(async () => [
        { id: 'spec-writer', name: 'Coordinator', description: '', resolvedModel: 'fable-5' },
      ]),
    },
    agents: { setReasoningEffort: vi.fn(async () => ({ ok: true })) },
  },
}));

vi.mock('$lib/client/live/live-prompt-enhancement', () => ({
  enhancePrompt: vi.fn(async (p: string) => ({ enhanced: p })),
  isEnhancePromptAvailable: vi.fn(() => false),
  EnhancePromptUnavailableError: class extends Error {},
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

vi.mock('$features/agent/components/auggie-avatar/AuggieAvatar.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

// The REAL InitialAgentPicker is rendered; only its inner ModelPicker and
// dropdown are mocked (same boundaries as InitialAgentPicker.test.ts).
vi.mock('$lib/components/chat/input/ModelPicker.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockModelPicker.svelte')).default,
}));

vi.mock('svelte-fa', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

import CompactWorkspaceInitializer from '../CompactWorkspaceInitializer.svelte';
import { getLocale, overwriteGetLocale } from '$shared/paraglide/runtime.js';
import { m } from '$shared/paraglide/messages.js';

const originalGetLocale = getLocale;
import { warmImport } from '../../../../test/warm-import';

const PREFILL_KEY = 'workspace-prefill';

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

function submittedInitialAgent() {
  expect(mocks.create).toHaveBeenCalledTimes(1);
  return mocks.create.mock.calls[0][0].initialAgent;
}

warmImport(() => import('./mocks/MockRichTextarea.svelte'));
warmImport(() => import('../initializer/__tests__/mocks/MockComponent.svelte'));
warmImport(() => import('../initializer/__tests__/mocks/MockModelPicker.svelte'));

const SAVED_AGENT_STATE: CompactWorkspaceInitializerFormState = {
  repoPath: '',
  repoType: 'local',
  githubUrl: '',
  branch: '',
  isNewRepo: false,
  isValidPath: false,
  scope: '',
  selectedSpecialist: 'spec-writer',
  selectedModel: 'opus4.6',
  modelWasOverridden: true,
  isTeamMode: true,
  selectedProvider: 'auggie',
};

describe('initializer model-override persistence (monorepo#2678)', () => {
  beforeEach(() => {
    mocks.principalState = withLegacyPrincipal({});
    vi.clearAllMocks();
    mocks.dispatch.mockImplementation(
      createWorkspaceInitializationDispatchAdapter({
        create: mocks.create,
        setOutcome: (outcome) => mocks.initializationOutcome$.set(outcome),
      }),
    );
    mocks.initializationOutcome$.set(undefined);
    sessionStorage.clear();
    mocks.hydrated$.set(false);
    mocks.selectedModel$.set('');
    mocks.configuredModels$.set({});
    mocks.defaultReasoningEffort$.set('');
    mocks.compactFormState$.set(null);
    mocks.lastSubmittedAgent$.set(null);
    mocks.agentByRepo = {};
  });

  afterEach(() => {
    overwriteGetLocale(originalGetLocale);
    cleanup();
    sessionStorage.clear();
  });

  it('submits a valid restored override as initialAgent.model after hydration', async () => {
    mockCreateSuccess();
    mocks.compactFormState$.set(SAVED_AGENT_STATE);
    mocks.hydrated$.set(true);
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
      props: { isExpanded: true },
    });
    // The restored override must survive hydration (visible in the picker)…
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('opus4.6'),
    );

    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    // …and be submitted as the initial agent's model.
    expect(submittedInitialAgent()).toMatchObject({
      name: 'Coordinator',
      nameExplicitlySet: false,
      specialist: 'spec-writer',
      rememberSpecialist: true,
      model: 'opus4.6',
      provider: 'auggie',
    });
  });

  it.each([
    ['ja', 'エージェント'],
    ['es', 'Agente'],
  ] as const)('omits the generated General name in %s', async (locale, label) => {
    overwriteGetLocale(() => locale);
    expect(m.workspace_fileChanges_agent_label()).toBe(label);
    mockCreateSuccess();
    mocks.compactFormState$.set({
      ...SAVED_AGENT_STATE,
      selectedSpecialist: null,
      isTeamMode: false,
    });
    mocks.hydrated$.set(true);
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
        autoCreate: true,
      }),
    );
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).not.toHaveProperty('name');
    expect(submittedInitialAgent()).toMatchObject({
      nameExplicitlySet: false,
      rememberSpecialist: true,
      specialist: undefined,
      provider: 'auggie',
      model: 'opus4.6',
    });
  });

  it('keeps an in-session pick when hydration lands late and is submitted', async () => {
    mockCreateSuccess();
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
      }),
    );

    const { component } = render(CompactWorkspaceInitializer, {
      props: { isExpanded: true },
    });
    await component.applyPrefill();

    // User picks a model while hydration is still pending.
    await fireEvent.click(screen.getAllByTestId('pick-model')[0]);
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('user-picked-model'),
    );

    // Late hydration re-applies persisted agent settings (opus4.6) — the
    // repo is already set, so the lastSubmittedAgent branch applies. The
    // in-session pick must survive.
    mocks.lastSubmittedAgent$.set(SAVED_AGENT_STATE);
    mocks.hydrated$.set(true);
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('user-picked-model'),
    );

    const createButton = screen.getByRole('button', { name: /create/i });
    await fireEvent.click(createButton);
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    expect(submittedInitialAgent()).toMatchObject({ model: 'user-picked-model' });
  });

  it.each(['high', ''])(
    'keeps an effort-only edit (%j) and its model context over late hydration',
    async (effort) => {
      mockCreateSuccess();
      const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
      await fireEvent.click(
        screen.getAllByTestId(effort ? 'pick-reasoning' : 'clear-reasoning')[0],
      );
      mocks.compactFormState$.set({ ...SAVED_AGENT_STATE, selectedReasoningEffort: 'low' });
      mocks.hydrated$.set(true);
      await waitFor(() =>
        expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe(effort),
      );
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('');
      sessionStorage.setItem(
        PREFILL_KEY,
        JSON.stringify({
          repoPath: '/tmp/test-repo',
          branch: 'main',
          prompt: 'Keep my effort',
          autoCreate: true,
        }),
      );
      await component.applyPrefill();
      await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
      expect(submittedInitialAgent()).toMatchObject({
        provider: 'auggie',
        model: undefined,
        reasoningEffort: effort,
        metadata: { workMode: 'single' },
      });
    },
  );

  it('does not resurrect last-submitted effort when a newer saved form has no override', async () => {
    mocks.compactFormState$.set({ ...SAVED_AGENT_STATE, selectedReasoningEffort: undefined });
    mocks.lastSubmittedAgent$.set({ ...SAVED_AGENT_STATE, selectedReasoningEffort: 'high' });
    mocks.hydrated$.set(true);
    render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await waitFor(() => expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe(''));
  });

  it('shows late Settings effort and leaves creation-time default resolution to the daemon', async () => {
    mockCreateSuccess();
    mocks.hydrated$.set(true);
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    mocks.selectedModel$.set('fable-5');
    mocks.configuredModels$.set({ auggie: 'fable-5' });
    mocks.defaultReasoningEffort$.set('high');
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe('high'),
    );
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Use the configured default',
        autoCreate: true,
      }),
    );
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({
      provider: 'auggie',
      model: undefined,
      prompt: 'Use the configured default',
    });
    expect(submittedInitialAgent()).not.toHaveProperty('reasoningEffort');
    const persisted = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === 'workspaceInitializer/setCompactFormState')
      .at(-1)?.payload[0];
    expect(persisted.selectedReasoningEffort).toBeUndefined();
  });

  it('remembers the saved provider together with an explicit model and effort', async () => {
    mockCreateSuccess();
    mocks.compactFormState$.set({
      ...SAVED_AGENT_STATE,
      selectedProvider: 'codex',
      selectedModel: 'gpt-fixture',
      selectedReasoningEffort: 'high',
    });
    mocks.hydrated$.set(true);
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('gpt-fixture'),
    );
    expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe('high');
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Use the saved provider',
        autoCreate: true,
      }),
    );
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({
      provider: 'codex',
      model: 'gpt-fixture',
      reasoningEffort: 'high',
    });
  });

  it('retains an effort with its provider/model after create, close, and remount', async () => {
    mockCreateSuccess();
    mocks.compactFormState$.set({ ...SAVED_AGENT_STATE, selectedReasoningEffort: 'high' });
    mocks.hydrated$.set(true);
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({
        repoPath: '/tmp/test-repo',
        branch: 'main',
        prompt: 'Build the thing',
        autoCreate: true,
      }),
    );
    const view = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await view.component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({
      provider: 'auggie',
      model: 'opus4.6',
      reasoningEffort: 'high',
      prompt: 'Build the thing',
    });
    const persisted = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === 'workspaceInitializer/setCompactFormState')
      .at(-1)?.payload[0];
    expect(persisted).toMatchObject({
      selectedProvider: 'auggie',
      selectedModel: 'opus4.6',
      selectedReasoningEffort: 'high',
    });
    await view.rerender({ isExpanded: false });
    await view.rerender({ isExpanded: true });
    expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe('high');
    view.unmount();
    mocks.compactFormState$.set(JSON.parse(JSON.stringify(persisted)));
    render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-reasoning')[0].textContent).toBe('high'),
    );
    expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('opus4.6');
  });
});

describe('initializer remembers the agent setup per repository', () => {
  // Global last-used setup: team mode with an auggie model override.
  const GLOBAL = SAVED_AGENT_STATE;
  // Setup last used in /tmp/repo-a: single agent (General) on another provider.
  const REPO_A = {
    isTeamMode: false,
    selectedSpecialist: null,
    selectedProvider: 'codex',
    selectedModel: 'gpt-fixture',
    modelWasOverridden: true,
    selectedReasoningEffort: 'high',
  };

  function prefill(repoPath: string, autoCreate = false) {
    sessionStorage.setItem(
      PREFILL_KEY,
      JSON.stringify({ repoPath, branch: 'main', prompt: 'Do the work', autoCreate }),
    );
  }

  function initializationSubmission(): CompactWorkspaceInitializationSubmission {
    const action = mocks.dispatch.mock.calls
      .map(([dispatched]) => dispatched)
      .find(
        (dispatched) =>
          dispatched.asyncActionType === 'workspaceInitializer/initializationSubmitted',
      );
    return action.payload.submission;
  }

  beforeEach(() => {
    mocks.principalState = withLegacyPrincipal({});
    vi.clearAllMocks();
    mocks.dispatch.mockImplementation(
      createWorkspaceInitializationDispatchAdapter({
        create: mocks.create,
        setOutcome: (outcome) => mocks.initializationOutcome$.set(outcome),
      }),
    );
    mocks.initializationOutcome$.set(undefined);
    sessionStorage.clear();
    mocks.selectedModel$.set('');
    mocks.configuredModels$.set({});
    mocks.defaultReasoningEffort$.set('');
    mocks.compactFormState$.set(GLOBAL);
    mocks.lastSubmittedAgent$.set(GLOBAL);
    mocks.agentByRepo = { 'local:/tmp/repo-a': REPO_A };
    mocks.hydrated$.set(true);
    mockCreateSuccess();
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
  });

  it("creates with the repository's remembered setup and asks to remember it for that repository", async () => {
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    prefill('/tmp/repo-a', true);
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));

    expect(submittedInitialAgent()).toMatchObject({
      specialist: undefined,
      provider: 'codex',
      model: 'gpt-fixture',
      reasoningEffort: 'high',
      metadata: { workMode: 'single' },
    });
    expect(initializationSubmission()).toMatchObject({
      rememberAgentRepoKey: 'local:/tmp/repo-a',
      agent: {
        isTeamMode: false,
        selectedSpecialist: null,
        selectedProvider: 'codex',
        selectedModel: 'gpt-fixture',
        selectedReasoningEffort: 'high',
      },
    });
  });

  it('falls back to the global last-used setup after switching to a repository without one', async () => {
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    prefill('/tmp/repo-a');
    await component.applyPrefill();
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('gpt-fixture'),
    );

    prefill('/tmp/repo-b', true);
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({
      specialist: 'spec-writer',
      provider: 'auggie',
      model: 'opus4.6',
      metadata: { workMode: 'team' },
    });
    expect(initializationSubmission().rememberAgentRepoKey).toBe('local:/tmp/repo-b');
  });

  it('keeps an explicit in-session model pick when the repository changes', async () => {
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    await fireEvent.click(screen.getAllByTestId('pick-model')[0]);
    await waitFor(() =>
      expect(screen.getAllByTestId('picker-selected')[0].textContent).toBe('user-picked-model'),
    );

    prefill('/tmp/repo-a', true);
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({ model: 'user-picked-model' });
  });

  it('keeps an explicit in-session agent mode pick when the repository changes', async () => {
    const { component } = render(CompactWorkspaceInitializer, { props: { isExpanded: true } });
    // The form opens in team mode (global setup); the user picks a single agent.
    const agentTrigger = screen.getByRole('button', { name: /^Initial agent\b/ });
    expect(agentTrigger.textContent).toContain('Coordinator');
    await fireEvent.click(agentTrigger);
    await fireEvent.pointerUp(await screen.findByRole('option', { name: /^None/ }), {
      button: 0,
      pointerType: 'mouse',
    });
    await waitFor(() => expect(agentTrigger.textContent).toContain('None'));

    mocks.agentByRepo = { 'local:/tmp/repo-a': { ...REPO_A, isTeamMode: true } };
    prefill('/tmp/repo-a', true);
    await component.applyPrefill();
    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/workspace/ws-created'));
    expect(submittedInitialAgent()).toMatchObject({ metadata: { workMode: 'single' } });
  });
});
