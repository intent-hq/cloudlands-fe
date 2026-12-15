import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 *
 * Regression test (#6229): when `defaultToSidebarRepository` clears a persisted
 * workspace-owned checkout path (and `skipIsolation: true`) for a non-GitHub
 * imported workspace group, mount hydration of `$compactFormState$` and
 * `$lastSelectedRepo$` must not immediately restore the cleared owned path or
 * `skipIsolation: true`.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SidebarRepository } from '../initializer/sidebar-repository-default';
import type { Workspace } from '$shared/types';

const IMPORTED_PATH = '/Users/me/intent/workspaces/ws-imported/private-ios';
const wsId = (id: string) => id as Workspace['id'];

const admittedFixture = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
beforeEach(() => {
  admittedFixture.state = withLegacyPrincipal({
    hardwareConsole: { pttRecording: false, voiceTranscribing: false },
  });
});

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  goto: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  formState: null as Record<string, unknown> | null,
  lastSelectedRepo: null as Record<string, unknown> | null,
  sidebarRepo: undefined as SidebarRepository | undefined,
  workspaceList: [] as Workspace[],
}));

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

vi.mock('$features/home/home-workspaces-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/home/home-workspaces-selectors')>()),
  selectHomeWorkspaceRepository: {
    select: () => mocks.sidebarRepo,
  },
}));

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace/workspace-selectors')
    >()),
    selectWorkspaceItems: createMockSelector(() => mocks.workspaceList),
  };
});

vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => {
    const { createMockSelector } =
      await import('$store/renderer/utils/test-helpers/selector-runtime');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
      >()),
      selectWorkspaceInitializerAgentForRepo: { select: () => null },
      selectWorkspaceInitializerGitAvailability: createMockSelector(true),
      selectWorkspaceInitializerHydrated: createMockSelector(true),
      selectCompactWorkspaceInitializerFormState: createMockSelector(() => mocks.formState),
      selectWorkspaceInitializerDefaultParentPath: createMockSelector(''),
      selectWorkspaceInitializerLastSelectedRepo: createMockSelector(() => mocks.lastSelectedRepo),
      selectWorkspaceInitializerLastSubmittedAgent: createMockSelector(null),
      selectWorkspaceInitializerRecentRepos: createMockSelector([]),
      selectWorkspaceInitializerPendingGitHubPrefill: createMockSelector(null),
      selectWorkspaceInitializerDraftAuthority: createMockSelector({
        restore: undefined,
        clear: undefined,
      }),
      selectWorkspaceInitializationOutcomeForConsumer: createMockSelector(undefined),
      selectWorkspaceInitializationResume: { select: () => undefined },
    };
  },
);

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
    selectAvailableModels: createMockSelector([]),
    selectSelectedModel: createMockSelector(undefined),
  };
});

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

vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/specialists/specialists-selectors')
    >()),
    selectSpecialists: createMockSelector([]),
    selectCustomSpecialistsLoaded: createMockSelector(true),
    selectFileSpecialistsLoaded: createMockSelector(true),
    selectEffectiveBehaviorPrompt: { select: vi.fn(() => undefined) },
    selectEffectiveModel: { select: vi.fn(() => undefined) },
    selectEffectiveCodingAgent: { select: vi.fn(() => undefined) },
    selectUserOverrides: { select: vi.fn(() => ({ modelOverrides: {} })) },
    selectOrchestratorSpecialist: createMockSelector({
      id: 'spec-writer',
      name: 'Coordinator',
      description: '',
      role: 'orchestrator',
    }),
  };
});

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

vi.mock('$lib/config/debug', () => ({
  debugConfig: { get: vi.fn((key: string) => key === 'enableFormPersistence') },
}));

vi.mock('$lib/client', () => ({
  appClient: { git: { pull: vi.fn(async () => ({ success: true })) } },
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
  default: (await import('./mocks/MockRepoAndBranchPicker.svelte')).default,
}));

vi.mock('$lib/components/chat/AttachmentPreview.svelte', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('svelte-fa', async () => ({
  default: (await import('../initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

import CompactWorkspaceInitializer from '../CompactWorkspaceInitializer.svelte';
import { warmImport } from '../../../../test/warm-import';

warmImport(() => import('./mocks/MockRichTextarea.svelte'));
warmImport(() => import('../initializer/__tests__/mocks/MockComponent.svelte'));

describe('CompactWorkspaceInitializer hydration guards owned checkouts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    const importedWorkspace = {
      id: wsId('ws-imported'),
      repositoryPath: IMPORTED_PATH,
      checkoutMode: 'direct' as const,
    } as Workspace;
    mocks.workspaceList = [importedWorkspace];
    mocks.sidebarRepo = {
      isGithub: false,
      name: 'private-ios',
      repoPath: IMPORTED_PATH,
      workspaces: [importedWorkspace],
    };
    mocks.formState = {
      repoPath: IMPORTED_PATH,
      repoType: 'local',
      skipIsolation: true,
      branch: 'main',
      isValidPath: true,
    };
    mocks.lastSelectedRepo = {
      path: IMPORTED_PATH,
      type: 'local',
      isValidPath: true,
    };
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
  });

  it('keeps an owned non-GitHub checkout cleared after mount hydration of compactFormState and lastSelectedRepo', async () => {
    render(CompactWorkspaceInitializer, {
      props: { isExpanded: true, defaultToSidebarRepository: true },
    });

    await waitFor(() => {
      expect(screen.getByTestId('picker-repo-path').textContent).toBe('');
      expect(screen.getByTestId('picker-skip-isolation').textContent).toBe('false');
    });
  });

  it('does not hydrate a stale workspace-owned checkout from lastSelectedRepo when compactFormState is absent', async () => {
    mocks.formState = null;

    render(CompactWorkspaceInitializer, {
      props: { isExpanded: true, defaultToSidebarRepository: true },
    });

    await waitFor(() => {
      expect(screen.getByTestId('picker-repo-path').textContent).toBe('');
      expect(screen.getByTestId('picker-skip-isolation').textContent).toBe('false');
    });
  });
});
