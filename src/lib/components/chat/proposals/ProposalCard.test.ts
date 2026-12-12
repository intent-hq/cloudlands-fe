/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Proposal } from '$shared/types/proposal';

const lifecycleSelectorState = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'applying' | 'applied' | 'undoing' | 'failed',
  error: null as string | null,
  errorCode: null as string | null,
  result: null as { workspaceId?: string } | null,
}));

const historySelectorState = vi.hoisted(() => ({
  settingsApplied: null as null | { appliedAt: number; reverseChanges: unknown[] },
  specialistApplied: null as null | { appliedAt: number; reverse: unknown },
}));

const navigationMocks = vi.hoisted(() => ({
  goto: vi.fn(),
  showWorkspace: vi.fn(async () => true),
  openCreated: vi.fn(async () => true),
  navigateToSettings: vi.fn(async () => {}),
}));

// The New Workspace modal's effective specialist (null = General), as the
// workspace-initializer selector would resolve it.
const newWorkspaceDefaultState = vi.hoisted(() => {
  const listeners = new Set<(value: string | null) => void>();
  return {
    specialist: null as string | null,
    agentByRepo: {} as Record<string, Record<string, unknown>>,
    listeners,
    setSpecialist(value: string | null) {
      this.specialist = value;
      for (const listener of listeners) listener(value);
    },
  };
});

// Whether the workspace-initializer slice has restored its persisted settings
// (settings.get is async, so a card can mount before it resolves).
// Settings > Providers enablement, as `selectEnabledProviders` would emit it.
const enabledProvidersState = vi.hoisted(() => {
  const listeners = new Set<(value: Record<string, boolean>) => void>();
  return {
    value: {} as Record<string, boolean>,
    listeners,
    set(value: Record<string, boolean>) {
      this.value = value;
      for (const listener of listeners) listener(value);
    },
  };
});

// New Workspace's provider defaults: the active provider, the daemon's
// default, provider readiness, and each provider's resolved default models.
const providerDefaultsState = vi.hoisted(() => {
  const ready = { available: true, authenticated: true };
  return {
    active: 'claude-code',
    defaultProvider: 'claude-code',
    availability: {
      hasAnyProvider: true,
      providers: { auggie: ready, claudeCode: ready, codex: ready },
    } as unknown,
    resolvedModels: {
      'claude-code': { implementor: 'claude-sonnet-4-5', 'ui-designer': 'claude-haiku-4-5' },
      codex: { implementor: 'gpt-5.5', 'ui-designer': 'gpt-5.5-mini' },
      auggie: { implementor: 'auggie-fixture' },
    } as Record<string, Record<string, string>>,
    // Loaded provider model catalogs (provider-models cache).
    modelsCache: {} as Record<string, { models: { value: string }[] }>,
    modelsCacheListeners: new Set<(value: Record<string, unknown>) => void>(),
    loadModels(value: Record<string, { models: { value: string }[] }>) {
      this.modelsCache = value;
      for (const listener of this.modelsCacheListeners) listener(value);
    },
  };
});

const workspaceInitializerHydratedState = vi.hoisted(() => {
  const listeners = new Set<(value: boolean) => void>();
  return {
    hydrated: true,
    listeners,
    setHydrated(value: boolean) {
      this.hydrated = value;
      for (const listener of listeners) listener(value);
    },
  };
});

// The specialist catalog, which also loads asynchronously.
const specialistsState = vi.hoisted(() => {
  type SpecialistRow = { id: string; name?: string; codingAgent?: string };
  const listeners = new Set<(value: SpecialistRow[]) => void>();
  const initial: SpecialistRow[] = [];
  return {
    specialists: initial,
    orchestratorId: null as string | null,
    listeners,
    setSpecialists(value: SpecialistRow[]) {
      this.specialists = value;
      for (const listener of listeners) listener(value);
    },
  };
});

const electronBridgeMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

// Start on reads the remote-machine store; its behavior is covered by proposal-start-on.ct.spec.ts.
vi.mock('./ProposalStartOn.svelte', async () => ({
  default: (await import('./__tests__/MockProposalStartOn.svelte')).default,
}));
// The Model row reuses New Workspace's ModelPicker, covered by its own tests.
vi.mock('$lib/components/chat/input/ModelPicker.svelte', async () => ({
  default: (await import('./__tests__/MockModelPicker.svelte')).default,
}));
vi.mock('$lib/electron-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/electron-bridge')>()),
  invoke: electronBridgeMocks.invoke,
}));

const prBranchLookupState = vi.hoisted(() => {
  type Entry = { status: 'loading' | 'succeeded' | 'failed'; branch?: string; error?: string };
  const lookupEntries: Record<string, Entry | undefined> = {};
  const subscribers = new Set<(value: Record<string, Entry | undefined>) => void>();
  const dispatch = vi.fn();

  function emit() {
    for (const subscriber of subscribers) subscriber(lookupEntries);
  }

  function reset() {
    for (const key of Object.keys(lookupEntries)) delete lookupEntries[key];
    subscribers.clear();
    dispatch.mockClear();
  }

  function selectPrBranchLookupEntries() {
    return {
      subscribe(run: (value: Record<string, Entry | undefined>) => void) {
        subscribers.add(run);
        run(lookupEntries);
        return () => {
          subscribers.delete(run);
        };
      },
    };
  }

  return { dispatch, lookupEntries, emit, reset, selectPrBranchLookupEntries };
});

vi.mock('$lib/components/workspace/initializer/RepoAndBranchPicker.svelte', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/MockRepoAndBranchPicker.svelte'))
    .default,
}));
vi.mock('$lib/components/chat/SpecialistDropdown.svelte', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/MockSpecialistDropdown.svelte'))
    .default,
}));
vi.mock(
  '$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors')
    >()),
    selectProposalAppliedState: vi.fn(() => ({
      subscribe: (run: (value: typeof historySelectorState.settingsApplied) => void) => {
        run(historySelectorState.settingsApplied);
        return () => {};
      },
    })),
  }),
);
vi.mock(
  '$store/renderer/slices/specialist-proposal-history/specialist-proposal-history-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/specialist-proposal-history/specialist-proposal-history-selectors')
    >()),
    selectSpecialistProposalAppliedState: vi.fn(() => ({
      subscribe: (run: (value: typeof historySelectorState.specialistApplied) => void) => {
        run(historySelectorState.specialistApplied);
        return () => {};
      },
    })),
  }),
);
vi.mock(
  '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors')
    >()),
    selectProposalStatus: vi.fn(() => ({
      subscribe: (run: (value: typeof lifecycleSelectorState.status) => void) => {
        run(lifecycleSelectorState.status);
        return () => {};
      },
    })),
    selectProposalError: vi.fn(() => ({
      subscribe: (run: (value: typeof lifecycleSelectorState.error) => void) => {
        run(lifecycleSelectorState.error);
        return () => {};
      },
    })),
    selectProposalErrorCode: vi.fn(() => ({
      subscribe: (run: (value: typeof lifecycleSelectorState.errorCode) => void) => {
        run(lifecycleSelectorState.errorCode);
        return () => {};
      },
    })),
    selectProposalResult: vi.fn(() => ({
      subscribe: (run: (value: typeof lifecycleSelectorState.result) => void) => {
        run(lifecycleSelectorState.result);
        return () => {};
      },
    })),
  }),
);
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: navigationMocks.goto,
}));
vi.mock('$lib/utils/show-workspace', () => ({
  openAndShowWorkspace: navigationMocks.showWorkspace,
}));
vi.mock('./open-created-workspace', () => ({
  openCreatedWorkspace: navigationMocks.openCreated,
}));
vi.mock(
  '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-selectors')
    >()),
    selectPrBranchLookupEntries: prBranchLookupState.selectPrBranchLookupEntries,
  }),
);
vi.mock(
  '$store/renderer/slices/provider-models/provider-models-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-models/provider-models-selectors')
    >()),
    selectProviderModelsCacheMap: () => ({
      subscribe: (run: (value: Record<string, unknown>) => void) => {
        run(providerDefaultsState.modelsCache);
        providerDefaultsState.modelsCacheListeners.add(run);
        return () => providerDefaultsState.modelsCacheListeners.delete(run);
      },
    }),
  }),
);
vi.mock(
  '$store/renderer/slices/provider-catalog/provider-catalog-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-catalog/provider-catalog-selectors')
    >()),
    selectProviderDisplayName: {
      select: vi.fn((_state: unknown, provider: string) =>
        provider === 'claude-code' ? 'Claude Code' : undefined,
      ),
    },
    selectProviderCatalogEntries: () => ({
      subscribe: (run: (value: { id: string; displayName: string }[]) => void) => {
        run([
          { id: 'auggie', displayName: 'Auggie' },
          { id: 'codex', displayName: 'Codex' },
          { id: 'claude-code', displayName: 'Claude Code' },
        ]);
        return () => {};
      },
    }),
    selectProviderCatalogProfiles: () => ({
      subscribe: (run: (value: unknown[]) => void) => {
        run([]);
        return () => {};
      },
    }),
    selectEffectiveDefaultProviderId: () => ({
      subscribe: (run: (value: string) => void) => {
        run(providerDefaultsState.defaultProvider);
        return () => {};
      },
    }),
  }),
);
vi.mock('$lib/utils/workspace-navigation', () => ({
  navigateToSettings: navigationMocks.navigateToSettings,
}));
vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
    >()),
    selectWorkspaceInitializerAgentByRepo: {
      select: vi.fn(() => newWorkspaceDefaultState.agentByRepo),
    },
    selectNewWorkspaceDefaultSpecialist: Object.assign(
      vi.fn(() => ({
        subscribe: (run: (value: string | null) => void) => {
          run(newWorkspaceDefaultState.specialist);
          newWorkspaceDefaultState.listeners.add(run);
          return () => newWorkspaceDefaultState.listeners.delete(run);
        },
      })),
      { select: vi.fn(() => newWorkspaceDefaultState.specialist) },
    ),
    selectWorkspaceInitializerHydrated: Object.assign(
      vi.fn(() => ({
        subscribe: (run: (value: boolean) => void) => {
          run(workspaceInitializerHydratedState.hydrated);
          workspaceInitializerHydratedState.listeners.add(run);
          return () => workspaceInitializerHydratedState.listeners.delete(run);
        },
      })),
      { select: vi.fn(() => workspaceInitializerHydratedState.hydrated) },
    ),
  }),
);
vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: Object.assign(
    vi.fn(() => ({
      subscribe: (run: (value: { id: string }[]) => void) => {
        run(specialistsState.specialists);
        specialistsState.listeners.add(run);
        return () => specialistsState.listeners.delete(run);
      },
    })),
    { select: vi.fn(() => specialistsState.specialists) },
  ),
  selectOrchestratorSpecialist: {
    select: vi.fn(() =>
      specialistsState.orchestratorId ? { id: specialistsState.orchestratorId } : null,
    ),
  },
}));
vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectProviderModels: () => ({
    subscribe: (run: (value: Record<string, string>) => void) => {
      run({});
      return () => {};
    },
  }),
  selectSelectedModel: () => ({
    subscribe: (run: (value: string | undefined) => void) => {
      run(undefined);
      return () => {};
    },
  }),
  selectModelDisplayName: {
    select: vi.fn((_state: unknown, provider: string, model: string) =>
      provider === 'claude-code' && model === 'claude-opus-4-5' ? 'Opus 4.5' : undefined,
    ),
  },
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
      selectEnabledProviders: createMockSelector(() => ({
        subscribe: (run: (value: Record<string, boolean>) => void) => {
          run(enabledProvidersState.value);
          enabledProvidersState.listeners.add(run);
          return () => enabledProvidersState.listeners.delete(run);
        },
      })),
      selectActiveProviderId: createMockSelector(() => providerDefaultsState.active),
    };
  },
);
vi.mock('$features/providers/provider-availability.client', () => ({
  getProviderAvailability: vi.fn(async () => providerDefaultsState.availability),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    specialists: {
      list: vi.fn(async (provider: string) =>
        Object.entries(providerDefaultsState.resolvedModels[provider] ?? {}).map(
          ([id, resolvedModel]) => ({ id, resolvedModel }),
        ),
      ),
    },
  },
}));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: prBranchLookupState.dispatch,
  }),
);

import {
  getPrBranchLookupKey,
  prBranchLookupStarted,
} from '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-slice';
import ProposalCard from './ProposalCard.svelte';
import { warmImport } from '../../../../test/warm-import';

const originalElectronAPI = window.electronAPI;

// Presence of window.electronAPI gates canUseElectronPrLookup(); the actual
// IPC call goes through the mocked $lib/electron-bridge invoke.
function setElectronEnv() {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: { invoke: vi.fn() },
  });
}

function clearElectronAPI() {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

function getBranchPicker(): HTMLElement {
  const picker = screen
    .getAllByTestId('mock-repo-and-branch-picker')
    .find((item) => item.getAttribute('data-field') === 'branch');
  if (!picker) throw new Error('Branch picker not found');
  return picker;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

async function flushAsyncWork() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  lifecycleSelectorState.status = 'idle';
  lifecycleSelectorState.error = null;
  lifecycleSelectorState.errorCode = null;
  lifecycleSelectorState.result = null;
  historySelectorState.settingsApplied = null;
  historySelectorState.specialistApplied = null;
  newWorkspaceDefaultState.specialist = null;
  newWorkspaceDefaultState.agentByRepo = {};
  newWorkspaceDefaultState.listeners.clear();
  workspaceInitializerHydratedState.hydrated = true;
  workspaceInitializerHydratedState.listeners.clear();
  specialistsState.specialists = [];
  specialistsState.orchestratorId = null;
  specialistsState.listeners.clear();
  navigationMocks.goto.mockReset();
  electronBridgeMocks.invoke.mockReset();
  prBranchLookupState.reset();
  providerDefaultsState.active = 'claude-code';
  providerDefaultsState.defaultProvider = 'claude-code';
  providerDefaultsState.modelsCache = {};
  providerDefaultsState.modelsCacheListeners.clear();
  enabledProvidersState.value = {};
  enabledProvidersState.listeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: originalElectronAPI,
  });
});

function makeProposal(
  fields: Proposal['preview']['fields'],
  preview: Partial<Proposal['preview']> = {},
): Proposal {
  return {
    kind: 'bulk-op',
    payload: {},
    preview: {
      title: 'Change settings',
      fields,
      ...preview,
    },
  };
}

function makeSpecialistProposal(): Proposal {
  return {
    kind: 'specialist-edit',
    payload: { operation: 'edit', id: 'review-buddy' },
    preview: {
      title: 'Edit specialist: Review Buddy',
      summary: 'Review and edit the specialist fields before applying.',
      fields: [{ key: 'name', label: 'Name', before: 'Reviewer', after: 'Review Buddy' }],
    },
  };
}

function makeWorkspaceProposal(
  preview: Partial<Proposal['preview']> = {},
  params: Record<string, unknown> = {},
): Proposal {
  return {
    kind: 'workspace-create',
    payload: { operation: 'workspace.create', params },
    preview: {
      title: 'Create workspace: Review PR #647',
      ...preview,
    },
  };
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../../workspace/sidebar/__tests__/mocks/MockRepoAndBranchPicker.svelte'));
warmImport(() => import('../../workspace/sidebar/__tests__/mocks/MockSpecialistDropdown.svelte'));
warmImport(() => import('./__tests__/MockModelPicker.svelte'));

describe('ProposalCard', () => {
  it('renders lifecycle progress, disabled controls, and aria-live status', () => {
    lifecycleSelectorState.status = 'applying';
    render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Workspace title' }]),
      },
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Applying…');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('button', { name: 'Applying…' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Not now' }).hasAttribute('disabled')).toBe(true);
  });

  it('renders applied proposals as completed instead of actionable', () => {
    lifecycleSelectorState.status = 'applied';
    const onApply = vi.fn();
    const onDiscard = vi.fn();
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Workspace title' }]),
        onApply,
        onDiscard,
      },
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Applied.');
    expect(status.className).toContain('text-success');
    expect(container.querySelector('[data-lifecycle-status="applied"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Title' })).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it('uses the editorial type ramp without raw palette colors', () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Workspace title' }]),
      },
    });

    expect(screen.getByRole('heading', { name: 'Apply these changes?' }).className).toContain(
      'type-title',
    );
    expect(container.innerHTML).not.toMatch(/(?:green|emerald)-[0-9]/);
  });

  it('shows Retry only on failed lifecycle and retries apply', async () => {
    lifecycleSelectorState.status = 'failed';
    lifecycleSelectorState.error = 'Nope';
    const onApply = vi.fn();
    render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Workspace title' }]),
        onApply,
      },
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Action failed: Nope');
    expect(status.getAttribute('aria-live')).toBe('assertive');
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        editedFields: { title: 'Workspace title' },
        selectedBulkItemIds: [],
      }),
    );
  });

  it('shows a muted placeholder for an empty editable field and focuses an input on click', async () => {
    render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: '' }]),
      },
    });

    const row = screen.getByRole('button', { name: 'Edit Title' });
    const placeholder = screen.getByText('Add title…');

    expect(row.getAttribute('tabindex')).toBe('0');
    expect(placeholder.className).toContain('text-muted-foreground');

    await fireEvent.click(row);

    const input = screen.getByRole('textbox');
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('commits typed inline input on Enter and dispatches proposalapply with the edited value', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Workspace title' }]),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    await fireEvent.click(screen.getByRole('button', { name: 'Edit Title' }));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'Updated workspace' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(event?.detail.editedFields.title).toBe('Updated workspace');
  });

  it('reverts displayed value on Escape and does not change fieldValues', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'title', label: 'Title', value: 'Original title' }]),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    await fireEvent.click(screen.getByRole('button', { name: 'Edit Title' }));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'Changed title' } });
    await fireEvent.keyDown(input, { key: 'Escape' });
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(screen.getByText('Original title')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(event?.detail.editedFields.title).toBe('Original title');
  });

  it('does not focus or edit non-editable fields', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([
          { key: 'repositoryPath', label: 'Repository path', value: '/repo/x', editable: false },
        ]),
      },
    });

    const field = container.querySelector('[data-proposal-field="repositoryPath"]') as HTMLElement;

    expect(field.getAttribute('tabindex')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Repository path' })).toBeNull();

    await fireEvent.click(field);

    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('renders a custom applyLabel for Layout B proposals and falls back to Apply', () => {
    const { unmount } = render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'defaultModel', label: 'Default model', value: 'sonnet' }], {
          applyLabel: 'Save changes',
        }),
      },
    });

    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Save changes' }).getAttribute('aria-keyshortcuts'),
    ).toBe('Enter');

    unmount();

    render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'defaultModel', label: 'Default model', value: 'opus' }]),
      },
    });

    expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy();
  });

  it('keeps Layout A button copy hardcoded even when applyLabel is set', () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({ applyLabel: 'Archive' }),
      },
    });

    expect(screen.getByRole('button', { name: /Create workspace/ })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Create workspace/ }).getAttribute('aria-keyshortcuts'),
    ).toBe('Enter');
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });

  it('renders the same secondary action for workspace and settings proposals', () => {
    const { unmount } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(),
      },
    });
    const workspaceDismiss = screen.getByRole('button', { name: 'Not now' });

    unmount();

    render(ProposalCard, {
      props: {
        proposal: makeProposal([{ key: 'defaultModel', label: 'Default model', value: 'opus' }]),
      },
    });

    expect(workspaceDismiss.getAttribute('data-slot')).toBe('button');
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });

  it('renders workspace metadata controls with the shared label and control row structure', () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'main',
            specialist: 'spec-writer',
          },
        }),
      },
    });

    const rows = Array.from(container.querySelectorAll('[data-row="metadata"]'));

    expect(rows).toHaveLength(3);
    expect(
      rows.map((row) => row.querySelector('[data-metadata-label]')?.textContent?.trim()),
    ).toEqual(['Project', 'Initial agent', 'Model']);
    for (const row of rows) {
      expect(row.querySelector('[data-metadata-label]')?.className).toContain(
        'text-muted-foreground',
      );
      expect(row.getAttribute('role')).toBe('group');
      expect(row.getAttribute('aria-labelledby')).toBeTruthy();
    }
    expect(screen.getByTestId('proposal-repo-picker').closest('[data-row="metadata"]')).toBe(
      rows[0],
    );
    expect(screen.getByTestId('proposal-branch-picker').closest('[data-row="metadata"]')).toBe(
      rows[0],
    );
    expect(screen.getByTestId('proposal-specialist-dropdown')).toBe(rows[1]);
    expect(screen.getByTestId('proposal-model-row')).toBe(rows[2]);
    const pickerMocks = screen.getAllByTestId('mock-repo-and-branch-picker');
    expect(pickerMocks.map((picker) => picker.getAttribute('data-field'))).toEqual([
      'repo',
      'branch',
    ]);
    expect(pickerMocks.map((picker) => picker.getAttribute('data-presentation'))).toEqual([
      'metadata',
      'metadata',
    ]);
    expect(screen.getByTestId('mock-specialist-dropdown').getAttribute('data-variant')).toBe(
      'bare',
    );
  });

  it('renders Layout B before and after values in one row with an arrow between them', () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeProposal([
          {
            key: 'defaultModel',
            label: 'Default model',
            before: 'claude-3-5-sonnet-latest',
            after: 'claude-sonnet-4-20250514',
          },
        ]),
      },
    });

    const row = container.querySelector(
      '[data-proposal-before-after-row="defaultModel"]',
    ) as HTMLElement;
    const text = row.textContent ?? '';

    expect(row).toBeTruthy();
    expect(row.className).not.toContain('grid');
    expect(text.indexOf('claude-3-5-sonnet-latest')).toBeLessThan(text.indexOf('→'));
    expect(text.indexOf('→')).toBeLessThan(text.indexOf('claude-sonnet-4-20250514'));
  });

  it('routes specialist-edit proposals to the specialist change card', () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeSpecialistProposal(),
      },
    });

    expect(screen.getByText('Edit specialist: Review Buddy')).toBeTruthy();
    expect(
      container.querySelector('[data-proposal-before-after-row="name"]')?.textContent,
    ).toContain('Reviewer → Review Buddy');
    expect(container.textContent).not.toContain('specialist edit');
  });

  // Undo reachability (intent-hq/intent#3965): an applied proposal routed
  // through ProposalCard must surface the Undo affordance from its history
  // entry and forward onUndo with the proposal id.
  it('offers Undo on an applied specialist proposal and forwards onUndo', async () => {
    historySelectorState.specialistApplied = { appliedAt: Date.now(), reverse: {} };
    const proposal = { ...makeSpecialistProposal(), applyToolCallId: 'tool-specialist-edit' };
    const onUndo = vi.fn();
    render(ProposalCard, { props: { proposal, onUndo } });

    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(onUndo).toHaveBeenCalledWith('tool-specialist-edit');
  });

  it('offers Undo on an applied settings proposal and forwards onUndo', async () => {
    historySelectorState.settingsApplied = { appliedAt: Date.now(), reverseChanges: [] };
    const proposal: Proposal = {
      kind: 'settings-change',
      applyToolCallId: 'tool-settings-change',
      payload: { changes: [{ path: 'theme.activePresetId', value: 'dracula' }] },
      preview: { title: 'Theme preset: Dracula' },
    };
    const onUndo = vi.fn();
    render(ProposalCard, { props: { proposal, onUndo } });

    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(onUndo).toHaveBeenCalledWith('tool-settings-change');
  });

  it('renders workspace initialPrompt as an always-visible textarea and applies typed edits', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: '',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'main',
            specialist: 'spec-writer',
          },
        }),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    const prompt = screen.getByPlaceholderText(
      'What would you like to work on?',
    ) as HTMLTextAreaElement;
    expect(prompt).toBeTruthy();
    expect(screen.getByTestId('proposal-repo-picker')).toBeTruthy();
    expect(screen.getByTestId('proposal-branch-picker')).toBeTruthy();
    expect(screen.getByTestId('proposal-specialist-dropdown')).toBeTruthy();
    expect(screen.queryByText('Initial prompt')).toBeNull();
    expect(screen.queryByText('Title:')).toBeNull();
    expect(screen.queryByText('Status message:')).toBeNull();

    await fireEvent.input(prompt, { target: { value: 'Review and summarize PR #647' } });
    await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));

    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(event?.detail.editedFields.initialPrompt).toBe('Review and summarize PR #647');
    expect(event?.detail.editedFields.repoPath).toBe('/repo/x');
    expect(event?.detail.editedFields.branch).toBe('main');
    expect(event?.detail.editedFields.specialist).toBe('spec-writer');
  });

  it('renders Chief-style workspace-create params without hydrated preview fields', () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            repository: 'example-org/example-repo',
            initialMessage: 'Review and summarize PR #647',
            specialist: 'implementor',
          },
        ),
      },
    });

    const prompt = screen.getByPlaceholderText(
      'What would you like to work on?',
    ) as HTMLTextAreaElement;
    const [repoPicker, branchPicker] = screen.getAllByTestId('mock-repo-and-branch-picker');

    expect(prompt.value).toBe('Review and summarize PR #647');
    expect(repoPicker.textContent).toContain('github');
    expect(repoPicker.textContent).toContain('https://github.com/example-org/example-repo');
    expect(branchPicker.textContent).toContain('main');
    expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('implementor');
  });

  it('hydrates exact Chief workspace-create PR payload from params when preview fields are missing', () => {
    render(ProposalCard, {
      props: {
        proposal: {
          kind: 'workspace-create',
          payload: {
            operation: 'workspace.create',
            params: {
              prUrl: 'https://github.com/example-org/example-repo/pull/648',
              repositoryName: 'example-repo',
              repositoryOwner: 'example-org',
              specialist: 'pr-reviewer',
              initialMessage: 'Review PR #648 ...',
            },
          },
          preview: {
            title: 'Create workspace: Review PR #648',
          },
        },
      },
    });

    const [repoPicker, branchPicker] = screen.getAllByTestId('mock-repo-and-branch-picker');
    const repoRow = screen.getByTestId('proposal-repo-picker');

    expect(repoRow.textContent).toContain('example-org/example-repo');
    expect(repoPicker.textContent).toContain('github');
    expect(branchPicker.textContent).toContain('main');
    expect(screen.queryByText('Select a repository')).toBeNull();
    expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('pr-reviewer');
  });

  it('performs the PR source branch lookup via IPC and displays the result', async () => {
    setElectronEnv();
    electronBridgeMocks.invoke.mockResolvedValue({
      success: true,
      data: { sourceBranch: 'install-local-package' },
    });

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            initialMessage: 'Review PR #648',
          },
        ),
      },
    });

    const request = { owner: 'example-org', repo: 'example-repo', prNumber: 648 };
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    const startedAction = prBranchLookupStarted(payload);
    await waitFor(() => expect(prBranchLookupState.dispatch).toHaveBeenCalledWith(startedAction));
    await waitFor(() =>
      expect(electronBridgeMocks.invoke).toHaveBeenCalledWith('git-tracking:get-pull-request', {
        owner: 'example-org',
        repo: 'example-repo',
        number: 648,
      }),
    );

    prBranchLookupState.lookupEntries[payload.key] = {
      status: 'succeeded',
      branch: 'install-local-package',
    };
    prBranchLookupState.emit();

    await waitFor(() => expect(getBranchPicker().textContent).toContain('install-local-package'));
  });

  it('prevents creating a PR workspace until branch detection finishes', async () => {
    setElectronEnv();
    const lookup = deferred<{ success: boolean; data: { sourceBranch: string } }>();
    electronBridgeMocks.invoke.mockReturnValue(lookup.promise);
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            initialMessage: 'Review PR #648',
          },
        ),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    const request = { owner: 'example-org', repo: 'example-repo', prNumber: 648 };
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    await waitFor(() =>
      expect(prBranchLookupState.dispatch).toHaveBeenCalledWith(prBranchLookupStarted(payload)),
    );

    const button = await screen.findByRole('button', { name: /Detecting branch/ });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Detecting PR branch…');

    await fireEvent.click(button);
    expect(applyListener).not.toHaveBeenCalled();

    lookup.resolve({ success: true, data: { sourceBranch: 'install-local-package' } });
    prBranchLookupState.lookupEntries[payload.key] = {
      status: 'succeeded',
      branch: 'install-local-package',
    };
    prBranchLookupState.emit();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Create workspace/ })).toBeTruthy(),
    );
  });

  it('does not overwrite a user-edited branch when the PR branch lookup resolves late', async () => {
    setElectronEnv();
    const lookup = deferred<{ success: boolean; data: { sourceBranch: string } }>();
    electronBridgeMocks.invoke.mockReturnValue(lookup.promise);

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            initialMessage: 'Review PR #648',
          },
        ),
      },
    });

    const request = { owner: 'example-org', repo: 'example-repo', prNumber: 648 };
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    await waitFor(() =>
      expect(prBranchLookupState.dispatch).toHaveBeenCalledWith(prBranchLookupStarted(payload)),
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Mock branch change' }));

    lookup.resolve({ success: true, data: { sourceBranch: 'install-local-package' } });
    prBranchLookupState.lookupEntries[payload.key] = {
      status: 'succeeded',
      branch: 'install-local-package',
    };
    prBranchLookupState.emit();
    await flushAsyncWork();

    expect(getBranchPicker().textContent).toContain('mock-branch');
    expect(getBranchPicker().textContent).not.toContain('install-local-package');
  });

  it('does not fetch a PR branch when no PR URL is available', async () => {
    setElectronEnv();

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({}, { repository: 'example-org/example-repo' }),
      },
    });

    await flushAsyncWork();

    expect(electronBridgeMocks.invoke).not.toHaveBeenCalled();
    expect(prBranchLookupState.dispatch).not.toHaveBeenCalled();
  });

  it('does not fetch a PR branch when an explicit branch is already provided', async () => {
    setElectronEnv();

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            branch: 'feature/foo',
          },
        ),
      },
    });

    await flushAsyncWork();

    expect(electronBridgeMocks.invoke).not.toHaveBeenCalled();
    expect(prBranchLookupState.dispatch).not.toHaveBeenCalled();
    expect(getBranchPicker().textContent).toContain('feature/foo');
  });

  it('keeps the fallback branch without errors when electronAPI is unavailable', async () => {
    clearElectronAPI();

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
          },
        ),
      },
    });

    await flushAsyncWork();

    expect(getBranchPicker().textContent).toContain('main');
    expect(prBranchLookupState.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Create workspace/ }).hasAttribute('disabled')).toBe(
      false,
    );
  });

  it('renders a subtle branch fallback hint when the PR branch lookup fails', async () => {
    setElectronEnv();
    electronBridgeMocks.invoke.mockResolvedValue({ success: false, error: 'rate limited' });

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            initialMessage: 'Review PR #648',
          },
        ),
      },
    });

    const request = { owner: 'example-org', repo: 'example-repo', prNumber: 648 };
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    await waitFor(() =>
      expect(prBranchLookupState.dispatch).toHaveBeenCalledWith(prBranchLookupStarted(payload)),
    );

    prBranchLookupState.lookupEntries[payload.key] = {
      status: 'failed',
      error: 'rate limited',
    };
    prBranchLookupState.emit();

    expect((await screen.findByTestId('proposal-branch-lookup-failure')).textContent).toContain(
      "Couldn't auto-detect base branch; using default",
    );
  });

  it('emits workspace picker changes on Apply instead of rendering title/status chips', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Start here',
            repoPath: '/repo/original',
            branch: 'main',
            specialist: 'spec-writer',
          },
        }),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    expect(screen.getAllByTestId('mock-repo-and-branch-picker')).toHaveLength(2);
    expect(screen.getByTestId('mock-specialist-dropdown')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit Title' })).toBeNull();
    expect(screen.queryByText('Status message:')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Mock repo change' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Mock branch change' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));
    await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));

    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(event?.detail.editedFields.repoPath).toBe('/repo/mock');
    expect(event?.detail.editedFields.branch).toBe('mock-branch');
    expect(event?.detail.editedFields.scope).toBe('src');
    expect(event?.detail.editedFields.specialist).toBe('ui-designer');
  });

  it('renders sibling mode with editable allowed fields and locked repository metadata', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Investigate follow-up',
            initialPrompt: 'Inspect the separate issue.',
            repoPath: '/repo/current',
            repoType: 'local',
            branch: 'feature/dependency',
            specialist: 'planner',
          },
        }),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    const title = screen.getByTestId('proposal-workspace-title') as HTMLInputElement;
    const prompt = screen.getByPlaceholderText('What would you like to work on?');
    expect(title.value).toBe('Investigate follow-up');
    expect(screen.getByTestId('proposal-repo-locked').textContent).toContain('/repo/current');
    expect(screen.queryByTestId('proposal-repo-picker')).toBeNull();
    expect(screen.getByTestId('proposal-branch-picker')).toBeTruthy();

    await fireEvent.input(title, { target: { value: 'Edited follow-up' } });
    await fireEvent.input(prompt, { target: { value: 'Use the findings from this workspace.' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Mock branch change' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));
    await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));

    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(event?.detail.editedFields).toEqual({
      title: 'Edited follow-up',
      initialPrompt: 'Use the findings from this workspace.',
      branch: 'mock-branch',
      specialist: 'ui-designer',
      agentPick: { provider: 'claude-code' },
    });
  });

  describe('specialist default from the New Workspace modal', () => {
    function renderWithoutSpecialist(preview: Record<string, unknown> = {}) {
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
              ...preview,
            },
          }),
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      return { applyListener };
    }

    it('preselects the modal specialist when the proposal names none and applies it', async () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      const { applyListener } = renderWithoutSpecialist();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');

      await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
      const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
      expect(event?.detail.editedFields.specialist).toBe('coordinator');
    });

    it('preselects a single-agent modal specialist when the proposal names none', () => {
      newWorkspaceDefaultState.specialist = 'implementor';
      renderWithoutSpecialist();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('implementor');
    });

    it('falls back to General when the modal has no remembered specialist', () => {
      newWorkspaceDefaultState.specialist = null;
      renderWithoutSpecialist();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('general');
    });

    it('applies the modal default to Chief-style params proposals without a specialist', () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal(
            {},
            {
              repository: 'example-org/example-repo',
              initialMessage: 'Review and summarize PR #647',
            },
          ),
        },
      });

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');
    });

    it('leaves an explicitly named specialist unaffected by the modal default', () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      renderWithoutSpecialist({ specialist: 'planner' });

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('planner');
    });

    it('keeps an explicit General (null) specialist instead of the modal default', () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      renderWithoutSpecialist({ specialist: null });

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('general');
    });

    it('restores a draft specialist over the modal default', () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
            },
          }),
          initialDraft: {
            fieldValues: {},
            selectedBulkItemIds: [],
            workspace: {
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              branch: 'main',
              specialist: 'ui-designer',
            },
          },
        },
      });

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('ui-designer');
    });

    it('reads the modal default once: later modal changes leave the selection and draft alone', async () => {
      newWorkspaceDefaultState.specialist = 'coordinator';
      const onDraftChange = vi.fn();
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
            },
          }),
          onDraftChange,
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      await tick();
      const draftCallsAfterInit = onDraftChange.mock.calls.length;

      newWorkspaceDefaultState.setSpecialist('implementor');
      await tick();

      expect(newWorkspaceDefaultState.listeners.size).toBe(0);
      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');
      expect(onDraftChange.mock.calls.length).toBe(draftCallsAfterInit);

      await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
      const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
      expect(event?.detail.editedFields.specialist).toBe('coordinator');
    });

    it('re-resolves the modal default once initializer hydration settles', async () => {
      // Mounted while settings.get('workspaceInitializer.state') is still
      // pending: the selector resolves the first-launch default (General here).
      workspaceInitializerHydratedState.hydrated = false;
      newWorkspaceDefaultState.specialist = null;
      const { applyListener } = renderWithoutSpecialist();
      await tick();
      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('general');

      // Hydration releases the remembered team/single-agent selection.
      newWorkspaceDefaultState.specialist = 'coordinator';
      workspaceInitializerHydratedState.setHydrated(true);
      await tick();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');
      await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
      const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
      expect(event?.detail.editedFields.specialist).toBe('coordinator');
    });

    it('re-resolves the modal default when the specialist catalog loads', async () => {
      // A remembered id outside the not-yet-loaded catalog resolves to General;
      // once the catalog carries it, the card picks it up.
      newWorkspaceDefaultState.specialist = null;
      renderWithoutSpecialist();
      await tick();
      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('general');

      newWorkspaceDefaultState.specialist = 'implementor';
      specialistsState.setSpecialists([{ id: 'implementor' }]);
      await tick();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('implementor');
    });

    it('does not let late hydration override an explicit specialist, a restored draft, or a user edit', async () => {
      workspaceInitializerHydratedState.hydrated = false;
      newWorkspaceDefaultState.specialist = null;

      const explicit = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Explicit',
              initialPrompt: 'Go',
              repoPath: '/repo/current',
              branch: 'main',
              specialist: 'planner',
            },
          }),
        },
      });
      const restored = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Restored',
              initialPrompt: 'Go',
              repoPath: '/repo/current',
              branch: 'main',
            },
          }),
          initialDraft: {
            fieldValues: {},
            selectedBulkItemIds: [],
            workspace: { title: 'Restored', initialPrompt: 'Go', branch: 'main', specialist: null },
          },
        },
      });
      const edited = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Edited',
              initialPrompt: 'Go',
              repoPath: '/repo/current',
              branch: 'main',
            },
          }),
        },
      });
      await tick();
      const dropdownOf = (result: { container: HTMLElement }) => {
        const dropdown = result.container.querySelector('[data-testid="mock-specialist-dropdown"]');
        if (!dropdown) throw new Error('Specialist dropdown not found');
        return dropdown;
      };
      const editButton = Array.from(edited.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('Mock specialist change'),
      );
      if (!editButton) throw new Error('Mock specialist change button not found');
      await fireEvent.click(editButton);
      expect(dropdownOf(edited).textContent).toContain('ui-designer');

      newWorkspaceDefaultState.specialist = 'coordinator';
      workspaceInitializerHydratedState.setHydrated(true);
      await tick();

      expect(dropdownOf(explicit).textContent).toContain('planner');
      expect(dropdownOf(restored).textContent).toContain('general');
      expect(dropdownOf(edited).textContent).toContain('ui-designer');
    });
  });

  it('renders the localized sibling heading without changing the Chief heading', () => {
    const { unmount } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Investigate follow-up',
            repoPath: '/repo/current',
          },
        }),
      },
    });

    expect(screen.getByRole('heading', { name: 'Create a new workspace?' })).toBeTruthy();
    unmount();

    render(ProposalCard, { props: { proposal: makeWorkspaceProposal() } });
    expect(screen.getByRole('heading', { name: 'Create a new workspace?' })).toBeTruthy();
  });

  it('keeps the sibling repository locked while the branch remains selectable', () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Investigate follow-up',
            repoPath: '/repo/current',
            branch: 'main',
          },
        }),
      },
    });

    expect(screen.getByTestId('proposal-repo-locked').textContent).toContain('/repo/current');
    expect(screen.queryByTestId('proposal-repo-picker')).toBeNull();
    expect(getBranchPicker().getAttribute('data-presentation')).toBe('metadata');
  });

  it('shows the sibling shortcut hint only while a title or prompt editor has focus', async () => {
    const { unmount } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Investigate follow-up',
            initialPrompt: 'Inspect the separate issue.',
            repoPath: '/repo/current',
          },
        }),
      },
    });
    const title = screen.getByTestId('proposal-workspace-title');
    const prompt = screen.getByPlaceholderText('What would you like to work on?');
    const createButton = screen.getByRole('button', { name: /Create workspace/ });
    const shortcutHint = () => screen.queryByText(/^(?:⌘|Ctrl)\+↵$/);

    expect(shortcutHint()).toBeNull();
    await fireEvent.focus(title);
    expect(shortcutHint()).toBeTruthy();

    await fireEvent.blur(title, { relatedTarget: prompt });
    expect(shortcutHint()).toBeTruthy();
    await fireEvent.focus(prompt);
    expect(shortcutHint()).toBeTruthy();

    await fireEvent.blur(prompt, { relatedTarget: createButton });
    await fireEvent.focus(createButton);
    expect(shortcutHint()).toBeNull();
    unmount();

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Disabled follow-up',
            repoPath: '/repo/current',
          },
        }),
        disabled: true,
      },
    });
    await fireEvent.focus(screen.getByTestId('proposal-workspace-title'));
    expect(shortcutHint()).toBeNull();
  });

  it('keeps Ctrl+Enter workspace submission from the focused sibling prompt', async () => {
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Investigate follow-up',
            initialPrompt: 'Inspect the separate issue.',
            repoPath: '/repo/current',
          },
        }),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);
    const prompt = screen.getByPlaceholderText('What would you like to work on?');

    await fireEvent.focus(prompt);
    await fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(applyListener).not.toHaveBeenCalled();

    await fireEvent.keyDown(prompt, { key: 'Enter', ctrlKey: true });
    expect(applyListener).toHaveBeenCalledTimes(1);
  });

  it('discards sibling mode without applying workspace creation', async () => {
    const onApply = vi.fn();
    const onDiscard = vi.fn();
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Separate follow-up',
            repoPath: '/repo/current',
          },
        }),
        onApply,
        onDiscard,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(onApply).not.toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Discarded:/)).toBeTruthy();
  });

  it('uses workspace-specific wording for workspace-create while applying', () => {
    lifecycleSelectorState.status = 'applying';
    const { container } = render(ProposalCard, {
      props: { proposal: makeWorkspaceProposal() },
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Creating workspace…');
    expect(status?.textContent).not.toMatch(/proposal/i);
  });

  it('uses workspace-specific wording for workspace-create when it fails', () => {
    lifecycleSelectorState.status = 'failed';
    lifecycleSelectorState.error = 'Branch already exists';
    const { container } = render(ProposalCard, {
      props: { proposal: makeWorkspaceProposal() },
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Workspace creation failed: Branch already exists');
    expect(status?.textContent).not.toMatch(/proposal/i);
    expect(container.textContent).not.toMatch(/Action failed/i);
  });

  it('renders an Open workspace link instead of any proposal status text after successful create', async () => {
    lifecycleSelectorState.status = 'applied';
    lifecycleSelectorState.result = { workspaceId: 'ws-new' };
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            mode: 'sibling',
            title: 'Sibling follow-up',
            repoPath: '/repo/current',
          },
        }),
      },
    });

    const link = screen.getByTestId('proposal-open-created-workspace');
    expect(link.getAttribute('href')).toBe('/workspace/ws-new');
    expect(screen.getByRole('button', { name: 'Open workspace' })).toBeTruthy();

    // No generic applied status line, and no lingering Create workspace button.
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: /Create workspace/ })).toBeNull();
    expect(screen.queryByText(/proposal/i)).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }));
    // A proposal-created workspace may have no tab yet; the helper opens it.
    expect(navigationMocks.openCreated).toHaveBeenCalledWith('ws-new');
  });

  it('opens the daemon-recorded workspace when the local apply result has none', async () => {
    lifecycleSelectorState.status = 'applied';
    lifecycleSelectorState.result = null;
    render(ProposalCard, {
      props: { proposal: makeWorkspaceProposal(), resolvedCreatedWorkspaceId: 'ws-daemon' },
    });

    const link = screen.getByTestId('proposal-open-created-workspace');
    expect(link.getAttribute('href')).toBe('/workspace/ws-daemon');
    await fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }));
    expect(navigationMocks.openCreated).toHaveBeenCalledWith('ws-daemon');
  });

  it('renders the created workspace summary as non-editable (no form controls, no Discard button)', () => {
    lifecycleSelectorState.status = 'applied';
    lifecycleSelectorState.result = { workspaceId: 'ws-new' };
    const { container } = render(ProposalCard, {
      props: { proposal: makeWorkspaceProposal() },
    });

    // The done summary must replace the editable form entirely.
    expect(container.querySelector('[data-state="workspace-created"]')).not.toBeNull();
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('input')).toBeNull();
    expect(screen.queryByTestId('proposal-repo-picker')).toBeNull();
    expect(screen.queryByTestId('proposal-branch-picker')).toBeNull();
    expect(screen.queryByTestId('proposal-specialist-dropdown')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Applying/ })).toBeNull();
  });

  it('falls back to a neutral "Workspace created." note when no workspaceId is available', () => {
    lifecycleSelectorState.status = 'applied';
    lifecycleSelectorState.result = null;
    render(ProposalCard, {
      props: { proposal: makeWorkspaceProposal() },
    });

    expect(screen.getByTestId('proposal-workspace-created').textContent).toBe('Workspace created.');
    expect(screen.queryByTestId('proposal-open-created-workspace')).toBeNull();
    expect(screen.queryByText(/proposal/i)).toBeNull();
  });

  it('warns and preselects the default branch when the proposed base branch is missing, without blocking apply', async () => {
    // The mock picker reports branches [main, develop] + remote [release/1.0], default 'main'.
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'feature/does-not-exist',
          },
        }),
      },
    });
    const applyListener = vi.fn();
    container
      .querySelector('[data-proposal-kind]')
      ?.addEventListener('proposalapply', applyListener as EventListener);

    await fireEvent.click(screen.getByRole('button', { name: 'Mock branches loaded' }));

    // Warning keeps the proposed value visible and names the default fallback.
    const warning = screen.getByTestId('proposal-branch-mismatch-warning');
    expect(warning.textContent).toContain('feature/does-not-exist');
    expect(warning.textContent).toContain("'main'");
    // The picker was preselected to the default branch.
    expect(getBranchPicker().textContent).toContain('main');
    // The branch row is visually flagged.
    expect(screen.getByTestId('proposal-branch-picker').getAttribute('data-branch-warning')).toBe(
      'true',
    );

    // Apply is never blocked: Create workspace stays enabled and sends the default branch.
    const createButton = screen.getByRole('button', { name: /Create workspace/ });
    expect(createButton.hasAttribute('disabled')).toBe(false);
    await fireEvent.click(createButton);
    const event = applyListener.mock.calls[0]?.[0] as CustomEvent | undefined;
    expect(event?.detail.editedFields.branch).toBe('main');
  });

  it('does not warn when the proposed base branch exists locally or remotely', async () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'release/1.0',
          },
        }),
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Mock branches loaded' }));

    expect(screen.queryByTestId('proposal-branch-mismatch-warning')).toBeNull();
    expect(
      screen.getByTestId('proposal-branch-picker').getAttribute('data-branch-warning'),
    ).toBeNull();
    expect(getBranchPicker().textContent).toContain('release/1.0');
  });

  it('clears the missing-branch warning when the repository changes', async () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'feature/does-not-exist',
          },
        }),
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Mock branches loaded' }));
    expect(screen.getByTestId('proposal-branch-mismatch-warning')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Mock repo change' }));
    expect(screen.queryByTestId('proposal-branch-mismatch-warning')).toBeNull();
    expect(
      screen.getByTestId('proposal-branch-picker').getAttribute('data-branch-warning'),
    ).toBeNull();
  });

  it('clears the missing-branch warning once the user picks a branch', async () => {
    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'feature/does-not-exist',
          },
        }),
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Mock branches loaded' }));
    expect(screen.getByTestId('proposal-branch-mismatch-warning')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Mock branch change' }));
    expect(screen.queryByTestId('proposal-branch-mismatch-warning')).toBeNull();
  });

  it('directs the user to the Base branch field on a structured base-ref-unresolvable failure', async () => {
    // Primary detection path (monorepo#761): the daemon's structured
    // error.data.code, threaded into the lifecycle slice as errorCode. The
    // error prose deliberately does NOT match the legacy regex to prove the
    // code alone triggers the affordance.
    lifecycleSelectorState.status = 'failed';
    lifecycleSelectorState.error = 'Invalid params';
    lifecycleSelectorState.errorCode = 'base-ref-unresolvable';
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'nonexistent-branch',
          },
        }),
      },
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Workspace creation failed');
    expect(status?.textContent).toContain('Choose a different base branch above, then retry.');

    const branchRow = screen.getByTestId('proposal-branch-picker');
    expect(branchRow.getAttribute('data-branch-warning')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(branchRow));
  });

  it('directs the user to the Base branch field on a cannot-resolve-base-ref prose failure (older daemons)', async () => {
    // Fallback detection path: daemons that predate the structured code only
    // send the "cannot resolve base ref '<ref>'" prose, with no errorCode.
    lifecycleSelectorState.status = 'failed';
    lifecycleSelectorState.error = "cannot resolve base ref 'nonexistent-branch'";
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'nonexistent-branch',
          },
        }),
      },
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Workspace creation failed');
    expect(status?.textContent).toContain('Choose a different base branch above, then retry.');

    // The Base branch row is highlighted and receives focus instead of the status line.
    const branchRow = screen.getByTestId('proposal-branch-picker');
    expect(branchRow.getAttribute('data-branch-warning')).toBe('true');
    // The focus target carries an accessible name so screen readers announce it.
    expect(branchRow.getAttribute('role')).toBe('group');
    expect(branchRow.getAttribute('aria-label')).toBe('Base branch');
    await waitFor(() => expect(document.activeElement).toBe(branchRow));
  });

  it('associates the mismatch warning with the branch row and clears it when a PR branch lookup resolves', async () => {
    setElectronEnv();
    electronBridgeMocks.invoke.mockResolvedValue({
      success: true,
      data: { sourceBranch: 'pr-head-branch' },
    });

    render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal(
          {},
          {
            prUrl: 'https://github.com/example-org/example-repo/pull/648',
            initialMessage: 'Review PR #648',
            branch: 'feature/does-not-exist',
          },
        ),
      },
    });

    // The missing proposed branch is preselected to the default ('main').
    await fireEvent.click(screen.getByRole('button', { name: 'Mock branches loaded' }));
    const warning = screen.getByTestId('proposal-branch-mismatch-warning');
    const branchRow = screen.getByTestId('proposal-branch-picker');
    expect(branchRow.getAttribute('aria-describedby')).toBe(warning.getAttribute('id'));
    expect(warning.getAttribute('id')).toBeTruthy();

    // Preselecting 'main' arms the PR-branch lookup; once it resolves, the
    // PR head branch replaces the default and the stale warning is cleared.
    const request = { owner: 'example-org', repo: 'example-repo', prNumber: 648 };
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    await waitFor(() =>
      expect(prBranchLookupState.dispatch).toHaveBeenCalledWith(prBranchLookupStarted(payload)),
    );
    prBranchLookupState.lookupEntries[payload.key] = {
      status: 'succeeded',
      branch: 'pr-head-branch',
    };
    prBranchLookupState.emit();
    await flushAsyncWork();

    expect(getBranchPicker().textContent).toContain('pr-head-branch');
    expect(screen.queryByTestId('proposal-branch-mismatch-warning')).toBeNull();
  });

  it('keeps generic workspace-create failures on the status line without a branch affordance', () => {
    lifecycleSelectorState.status = 'failed';
    lifecycleSelectorState.error = 'daemon unavailable';
    const { container } = render(ProposalCard, {
      props: {
        proposal: makeWorkspaceProposal({
          workspaceCreate: {
            initialPrompt: 'Fix the bug',
            repoPath: '/repo/x',
            repoType: 'local',
            branch: 'main',
          },
        }),
      },
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Workspace creation failed: daemon unavailable');
    expect(status?.textContent).not.toContain('Choose a different base branch');
    expect(
      screen.getByTestId('proposal-branch-picker').getAttribute('data-branch-warning'),
    ).toBeNull();
  });

  describe('agent setup remembered for the repository', () => {
    const TEAM_OPUS_HIGH = {
      isTeamMode: true,
      selectedSpecialist: 'coordinator',
      selectedProvider: 'claude-code',
      selectedModel: 'claude-opus-4-5',
      modelWasOverridden: true,
      selectedReasoningEffort: 'high',
    };

    function renderSibling(workspaceCreate: Record<string, unknown> = {}) {
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
              ...workspaceCreate,
            },
          }),
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      const appliedFields = async () => {
        await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
        return (applyListener.mock.calls[0]?.[0] as CustomEvent).detail.editedFields;
      };
      return { appliedFields };
    }

    beforeEach(() => {
      newWorkspaceDefaultState.specialist = 'implementor';
      specialistsState.specialists = [{ id: 'coordinator' }, { id: 'implementor' }];
      specialistsState.orchestratorId = 'coordinator';
      // Distinct from the remembered provider, so the tests can tell them apart.
      providerDefaultsState.active = 'codex';
    });

    it("starts on the repository's remembered orchestration setup and applies its model and effort", async () => {
      newWorkspaceDefaultState.agentByRepo = { 'local:/repo/current': TEAM_OPUS_HIGH };
      const { appliedFields } = renderSibling();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');
      // The remembered setup applies without any caption under the agent picker.
      const agentRow = screen.getByTestId('proposal-specialist-dropdown');
      const rowLabel = agentRow.querySelector('[data-metadata-label]')?.textContent ?? '';
      const picker = screen.getByTestId('mock-specialist-dropdown').textContent ?? '';
      const squash = (text: string) => text.replace(/\s+/g, '');
      expect(squash(agentRow.textContent ?? '')).toBe(squash(rowLabel + picker));
      expect(await appliedFields()).toMatchObject({
        specialist: 'coordinator',
        agentPick: {
          provider: 'claude-code',
          model: 'claude-opus-4-5',
          reasoningEffort: 'high',
        },
      });
    });

    it('finds the setup remembered for the GitHub repository of the card', async () => {
      newWorkspaceDefaultState.agentByRepo = {
        'github:github.com/example-org/example-repo': {
          isTeamMode: false,
          selectedSpecialist: null,
          selectedReasoningEffort: 'low',
        },
      };
      const { appliedFields } = renderSibling({
        repoPath: '/elsewhere/clone',
        githubUrl: 'https://github.com/example-org/example-repo',
      });

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('general');
      expect((await appliedFields()).agentPick).toEqual({
        provider: 'codex',
        reasoningEffort: 'low',
      });
    });

    it('drops the remembered model and effort once the user picks another agent', async () => {
      newWorkspaceDefaultState.agentByRepo = { 'local:/repo/current': TEAM_OPUS_HIGH };
      const { appliedFields } = renderSibling();

      await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));
      const fields = await appliedFields();
      expect(fields.specialist).toBe('ui-designer');
      expect(fields.agentPick).toEqual({ provider: 'codex' });
    });

    it("keeps an agent named by the suggestion and adds none of the repository's setup", async () => {
      newWorkspaceDefaultState.agentByRepo = { 'local:/repo/current': TEAM_OPUS_HIGH };
      const { appliedFields } = renderSibling({ specialist: 'coordinator' });

      expect((await appliedFields()).agentPick).toEqual({ provider: 'codex' });
    });

    it('sends the remembered provider when no model was picked', async () => {
      newWorkspaceDefaultState.agentByRepo = {
        'local:/repo/current': {
          isTeamMode: false,
          selectedSpecialist: 'implementor',
          selectedProvider: 'claude-code',
          modelWasOverridden: false,
        },
      };
      const { appliedFields } = renderSibling();

      expect((await appliedFields()).agentPick).toEqual({ provider: 'claude-code' });
    });

    it('adopts none of a remembered setup whose provider is turned off', async () => {
      enabledProvidersState.set({ 'claude-code': false });
      newWorkspaceDefaultState.agentByRepo = { 'local:/repo/current': TEAM_OPUS_HIGH };
      const { appliedFields } = renderSibling();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('coordinator');
      const fields = await appliedFields();
      expect(fields.specialist).toBe('coordinator');
      expect(fields.agentPick).toEqual({ provider: 'codex' });
    });

    it('drops the remembered setup when its provider is turned off while the card is open', async () => {
      newWorkspaceDefaultState.agentByRepo = { 'local:/repo/current': TEAM_OPUS_HIGH };
      const { appliedFields } = renderSibling();

      enabledProvidersState.set({ 'claude-code': false });
      await tick();
      expect((await appliedFields()).agentPick).toEqual({ provider: 'codex' });
    });

    it('follows a repository change for the remembered setup after an explicit agent pick', async () => {
      newWorkspaceDefaultState.agentByRepo = {
        'local:/repo/current': TEAM_OPUS_HIGH,
      };
      specialistsState.specialists = [{ id: 'coordinator' }, { id: 'ui-designer' }];
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
            },
          }),
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      // Pick another agent, then a repository that remembers that agent.
      await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));
      newWorkspaceDefaultState.agentByRepo = {
        'local:/repo/current': TEAM_OPUS_HIGH,
        'local:/repo/mock': {
          ...TEAM_OPUS_HIGH,
          isTeamMode: false,
          selectedSpecialist: 'ui-designer',
          selectedReasoningEffort: 'low',
        },
      };
      await fireEvent.click(screen.getAllByRole('button', { name: 'Mock repo change' })[0]);
      await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
      const fields = (applyListener.mock.calls[0]?.[0] as CustomEvent).detail.editedFields;
      expect(fields.specialist).toBe('ui-designer');
      expect(fields.agentPick).toEqual({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        reasoningEffort: 'low',
      });
    });

    it('keeps the global default when the remembered agent no longer exists', async () => {
      newWorkspaceDefaultState.agentByRepo = {
        'local:/repo/current': { isTeamMode: false, selectedSpecialist: 'deleted-custom' },
      };
      const { appliedFields } = renderSibling();

      expect(screen.getByTestId('mock-specialist-dropdown').textContent).toContain('implementor');
      expect((await appliedFields()).agentPick).toEqual({ provider: 'codex' });
    });
  });

  describe('Model row', () => {
    const sibling = {
      mode: 'sibling' as const,
      title: 'Investigate follow-up',
      initialPrompt: 'Inspect the separate issue.',
      repoPath: '/repo/current',
      branch: 'main',
      specialist: 'implementor',
    };

    function renderCard(initialAgent: Record<string, unknown> = {}) {
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal(
            { workspaceCreate: sibling },
            { initialAgent: { prompt: 'Inspect the separate issue.', ...initialAgent } },
          ),
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      return async () => {
        await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
        const call = applyListener.mock.calls.at(-1)?.[0] as CustomEvent | undefined;
        return call?.detail.editedFields as Record<string, unknown> | undefined;
      };
    }

    const picker = () => screen.getByTestId('mock-model-picker');

    beforeEach(() => {
      specialistsState.specialists = [{ id: 'implementor' }, { id: 'ui-designer' }];
    });

    it("names New Workspace's default provider and model for the agent and sends that provider", async () => {
      const appliedFields = renderCard();

      await waitFor(() => expect(picker().dataset.defaultModel).toBe('claude-sonnet-4-5'));
      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '' });
      // The daemon resolves the same default model for that provider.
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it("shows the proposal's provider, model and effort and sends exactly them", async () => {
      const appliedFields = renderCard({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        reasoningEffort: 'low',
      });
      expect(picker().dataset).toMatchObject({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        effort: 'low',
      });
      expect((await appliedFields())?.agentPick).toEqual({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        reasoningEffort: 'low',
      });
    });

    it('keeps the shown provider and model with a picked effort', async () => {
      const appliedFields = renderCard({ provider: 'claude-code', model: 'claude-opus-4-5' });
      await fireEvent.click(screen.getByRole('button', { name: 'Mock pick high effort' }));
      expect((await appliedFields())?.agentPick).toEqual({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        reasoningEffort: 'high',
      });
    });

    it("starts a picked model on its own effort, not the proposal's", async () => {
      const appliedFields = renderCard({ provider: 'claude-code', reasoningEffort: 'max' });
      await fireEvent.click(screen.getByRole('button', { name: 'Mock pick Codex model' }));
      expect(picker().dataset.effort).toBe('');
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'codex', model: 'gpt-5.5' });
    });

    it('resets a picked model to the new agent’s default when another agent is picked', async () => {
      const appliedFields = renderCard();
      await fireEvent.click(screen.getByRole('button', { name: 'Mock pick Codex model' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));

      await waitFor(() => expect(picker().dataset.defaultModel).toBe('claude-haiku-4-5'));
      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it("drops the proposal's own model once another agent is picked", async () => {
      const appliedFields = renderCard({
        provider: 'codex',
        model: 'gpt-5.5',
        reasoningEffort: 'low',
      });
      await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));

      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '', effort: '' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it("skips a proposal's provider that is turned off", async () => {
      enabledProvidersState.set({ codex: false });
      const appliedFields = renderCard({ provider: 'codex', model: 'gpt-5.5' });

      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it("pairs a proposal's model with the provider that lists it", async () => {
      providerDefaultsState.modelsCache = { codex: { models: [{ value: 'gpt-5.5' }] } };
      const appliedFields = renderCard({ model: 'gpt-5.5' });

      expect(picker().dataset).toMatchObject({ provider: 'codex', model: 'gpt-5.5' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'codex', model: 'gpt-5.5' });
    });

    it("sends a proposal model with the default provider when it is one of the model's owners", async () => {
      providerDefaultsState.modelsCache = {
        codex: { models: [{ value: 'shared-model' }] },
        'claude-code': { models: [{ value: 'shared-model' }] },
      };
      const appliedFields = renderCard({ model: 'shared-model' });

      expect((await appliedFields())?.agentPick).toEqual({
        provider: 'claude-code',
        model: 'shared-model',
      });
    });

    it('drops a proposal model that several other providers list', async () => {
      providerDefaultsState.modelsCache = {
        codex: { models: [{ value: 'shared-model' }] },
        auggie: { models: [{ value: 'shared-model' }] },
      };
      const appliedFields = renderCard({ model: 'shared-model', reasoningEffort: 'high' });

      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '', effort: '' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it('never sends a proposal model before a loaded catalog lists it', async () => {
      const appliedFields = renderCard({ model: 'gpt-5.5' });

      expect(picker().dataset).toMatchObject({ provider: 'claude-code', model: '' });
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it("shows a proposal model once its provider's catalog loads", async () => {
      const appliedFields = renderCard({ model: 'gpt-5.5' });

      providerDefaultsState.loadModels({ codex: { models: [{ value: 'gpt-5.5' }] } });
      await waitFor(() =>
        expect(picker().dataset).toMatchObject({ provider: 'codex', model: 'gpt-5.5' }),
      );
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'codex', model: 'gpt-5.5' });
    });

    it('starts on the first available provider when the active one is turned off', async () => {
      enabledProvidersState.set({ 'claude-code': false });
      const appliedFields = renderCard();

      await waitFor(() => expect(picker().dataset.provider).toBe('auggie'));
      await waitFor(() => expect(picker().dataset.defaultModel).toBe('auggie-fixture'));
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'auggie' });
    });
  });

  describe("agent pinned to a provider that's turned off", () => {
    // The card sends the Model row's provider, so a refusal names that one.
    const REFUSAL =
      'workspace.create: provider "claude-code" (Claude Code) is not enabled — enable it in Settings > Providers, or choose an enabled provider or model.';

    function renderSibling(workspaceCreate: Record<string, unknown> = {}) {
      const { container } = render(ProposalCard, {
        props: {
          proposal: makeWorkspaceProposal({
            workspaceCreate: {
              mode: 'sibling',
              title: 'Investigate follow-up',
              initialPrompt: 'Inspect the separate issue.',
              repoPath: '/repo/current',
              branch: 'main',
              specialist: 'implementor',
              ...workspaceCreate,
            },
          }),
        },
      });
      const applyListener = vi.fn();
      container
        .querySelector('[data-proposal-kind]')
        ?.addEventListener('proposalapply', applyListener as EventListener);
      const applyButton = () => screen.getByRole('button', { name: /Create workspace|Retry/ });
      const appliedFields = async () => {
        await fireEvent.click(applyButton());
        const call = applyListener.mock.calls.at(-1)?.[0] as CustomEvent | undefined;
        return call?.detail.editedFields as Record<string, unknown> | undefined;
      };
      return { applyButton, appliedFields };
    }

    const picker = () => screen.getByTestId('mock-model-picker');
    const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    beforeEach(() => {
      specialistsState.specialists = [
        { id: 'implementor', name: 'Implementor', codingAgent: 'auggie' },
        { id: 'ui-designer', name: 'UI Designer' },
      ];
      enabledProvidersState.set({ auggie: false });
    });

    it("lands on an enabled provider's model with Apply ready and no alert", async () => {
      const { applyButton, appliedFields } = renderSibling();

      await waitFor(() => expect(picker().dataset.defaultModel).toBe('claude-sonnet-4-5'));
      expect(picker().dataset.provider).toBe('claude-code');
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
      expect((applyButton() as HTMLButtonElement).disabled).toBe(false);
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'claude-code' });
    });

    it('never lands on the pin when it is also the active provider', async () => {
      providerDefaultsState.active = 'auggie';
      const { appliedFields } = renderSibling();

      await waitFor(() => expect(picker().dataset.provider).toBe('codex'));
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'codex' });
    });

    it("sends the Model row's provider, model and effort for this workspace only", async () => {
      const { appliedFields } = renderSibling();

      await pick('Mock pick Codex model');
      expect(picker().dataset).toMatchObject({ provider: 'codex', model: 'gpt-5.5' });
      await pick('Mock pick high effort');
      expect(await appliedFields()).toMatchObject({
        specialist: 'implementor',
        agentPick: { provider: 'codex', model: 'gpt-5.5', reasoningEffort: 'high' },
      });
    });

    it('falls back to the default when a picked provider is turned off', async () => {
      const { applyButton, appliedFields } = renderSibling();

      await pick('Mock pick Claude model');
      enabledProvidersState.set({ auggie: false, 'claude-code': false });
      await waitFor(() => expect(picker().dataset.provider).toBe('codex'));
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
      expect((applyButton() as HTMLButtonElement).disabled).toBe(false);
      expect((await appliedFields())?.agentPick).toEqual({ provider: 'codex' });
    });

    it('shows the alert instead of the raw error when create refuses a turned-off provider', async () => {
      // Settings here still say Claude Code is on; the daemon disagreed.
      enabledProvidersState.set({});
      lifecycleSelectorState.status = 'failed';
      lifecycleSelectorState.error = REFUSAL;
      const { applyButton, appliedFields } = renderSibling();

      const alert = screen.getByTestId('proposal-provider-alert');
      expect(alert.textContent).toContain('Implementor');
      expect(alert.textContent).toContain('Claude Code');
      expect(screen.queryByText(/is not enabled/)).toBeNull();
      // Retry stays available: the provider may have been turned back on.
      expect((applyButton() as HTMLButtonElement).disabled).toBe(false);

      await pick('Mock pick Claude model');
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
      expect((await appliedFields())?.agentPick).toEqual({
        provider: 'claude-code',
        model: 'claude-opus-4-5',
      });
    });

    it('opens Settings > Providers from the refusal alert', async () => {
      enabledProvidersState.set({});
      lifecycleSelectorState.status = 'failed';
      lifecycleSelectorState.error = REFUSAL;
      renderSibling();

      await fireEvent.click(screen.getByTestId('proposal-provider-alert-settings'));
      expect(navigationMocks.navigateToSettings).toHaveBeenCalledWith({ tab: 'providers' });
    });

    it('drops the refusal alert once the row moves to another provider', async () => {
      enabledProvidersState.set({});
      lifecycleSelectorState.status = 'failed';
      lifecycleSelectorState.error = REFUSAL;
      renderSibling();

      expect(screen.getByTestId('proposal-provider-alert')).toBeTruthy();
      enabledProvidersState.set({ auggie: false, 'claude-code': false });
      await waitFor(() => expect(picker().dataset.provider).toBe('codex'));
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
    });

    it('drops the refusal alert once another agent is picked', async () => {
      enabledProvidersState.set({});
      lifecycleSelectorState.status = 'failed';
      lifecycleSelectorState.error = REFUSAL;
      renderSibling();

      await fireEvent.click(screen.getByRole('button', { name: 'Mock specialist change' }));
      expect(screen.queryByTestId('proposal-provider-alert')).toBeNull();
    });
  });
});
