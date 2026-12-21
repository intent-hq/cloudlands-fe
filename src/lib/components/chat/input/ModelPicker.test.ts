import { initialState as principalInitialState } from '$store/renderer/slices/principal/principal-slice';
import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';
import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { derived, get, readable, writable } from 'svelte/store';
import { runSaga, stdChannel, type Task } from 'redux-saga';
import type { ProviderModelsState } from '$store/renderer/slices/provider-models/provider-models-types';
import type { ProviderCatalogEntry } from '$store/renderer/slices/provider-catalog/provider-catalog-types';

const mockModelState = vi.hoisted(() => ({
  defaultProviderId: 'auggie',
  selectedModel: 'gpt5.4',
  availableModels: [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' }],
  // Provenance of the global catalog (model.availableModelsProviderId).
  // Defaults to the active provider used by most tests.
  availableModelsProviderId: 'auggie',
  loadError: null as string | null,
}));

// Seedable session-lifetime provider-models cache (providerModels slice state)
// exposed through the store mock, for the cache-hydration tests. Empty by
// default so every existing test keeps the uncached first-boot path.
const mockProviderModelsState = vi.hoisted((): ProviderModelsState => ({
  learnedNames: {},
  byProviderId: {} as Record<
    string,
    {
      models: { value: string; label: string; description?: string; isLegacyModel?: boolean }[];
      fetchedAt: string;
      warning?: string;
      stale?: boolean;
    }
  >,
  clearEpoch: 0,
  requests: { idField: 'providerId', ids: [], map: {}, refsCount: {} },
  observers: { idField: 'id', ids: [], map: {}, refsCount: {} },
}));

// Workspace ids whose catalog snapshot has not loaded yet (profiles pending).
const mockPendingWorkspaceCatalogs = vi.hoisted(() => ({ current: [] as string[] }));
// Named profile summaries served by `providers.catalog` (§5.54). Empty by
// default so every existing test keeps the profile-free picker.
const mockCatalogProfiles = vi.hoisted(() => ({
  current: [] as {
    id: string;
    providerRef: string;
    baseProviderId: string;
    name: string;
    remoteCompatible?: boolean;
    remoteIncompatibility?: { reason: string; keys: string[] };
  }[],
}));
// Catalog `defaultNames`: a renamed original configuration by base provider id.
const mockCatalogDefaultNames = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const mockDaemonAppOwned = vi.hoisted(() => ({ current: true }));
// providerSettings slice state (profile sign-in statuses, §5.54).
const mockProviderSettingsState = vi.hoisted(() => ({ current: undefined as unknown }));

// Caller-role slices read by the real `selectIsWorkspaceCollaborator` gate
// (guest window / collaborator seat / unsettled identity). Defaults to a
// settled owner window so every existing test keeps the unlocked path.
const mockRoleState = vi.hoisted(() => {
  const ownerWindow = () => ({
    workspace: {
      hasLoaded: true,
      workspaces: { idField: 'id', map: {}, ids: [] } as {
        idField: 'id';
        map: Record<string, { id: string; myRole?: 'owner' | 'collaborator' }>;
        ids: string[];
      },
    },
    connections: { windowBackendId: 'local', hasReceivedList: true },
    guestSessions: {
      sessions: { idField: 'id', map: {}, ids: [] } as {
        idField: 'id';
        map: Record<string, { id: string }>;
        ids: string[];
      },
      hasReceivedList: true,
      listUnavailable: false,
    },
  });
  return { current: ownerWindow(), reset: () => ownerWindow() };
});

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('../../ui/__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa };
});

vi.mock('@fortawesome/free-solid-svg-icons', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@fortawesome/free-solid-svg-icons')>()),
  faCheck: { iconName: 'check' },
  faSearch: { iconName: 'search' },
  faChevronDown: { iconName: 'chevron-down' },
  faChevronRight: { iconName: 'chevron-right' },
  faCircleNotch: { iconName: 'circle-notch' },
  faLock: { iconName: 'lock' },
  faPlus: { iconName: 'plus' },
  faLayerGroup: { iconName: 'layer-group' },
  faXmark: { iconName: 'xmark' },
  faRotateRight: { iconName: 'rotate-right' },
  faArrowsRotate: { iconName: 'arrows-rotate' },
  faExclamationTriangle: { iconName: 'exclamation-triangle' },
  faTriangleExclamation: { iconName: 'triangle-exclamation' },
  faSettings: { iconName: 'gear' },
}));

vi.mock('$lib/components/ui/button/button.svelte', async () => {
  const Button = (await import('../../ui/__tests__/mocks/button.svelte')).default;
  return { default: Button };
});

vi.mock('$features/agent/agent.client', () => ({
  agentClient: {
    setModel: vi.fn(() => Promise.resolve({ ok: true, data: { success: true } })),
  },
}));

vi.mock('$features/agent/browser', () => ({}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  // Seed a hydrated §5.38 catalog so the real provider-catalog selectors
  // (display names, id normalization, compound-id parsing) resolve.
  const { initialState, providerCatalogLoaded, providerCatalogReducer } =
    await import('$store/renderer/slices/provider-catalog/provider-catalog-slice');
  const { createCollection } = await import('@themislib/themis/utils/collections/collection-utils');
  const { MOCK_PROVIDER_CATALOG } =
    await import('../../../../test/fixtures/provider-catalog.fixture');
  const providerCatalog = providerCatalogReducer(
    initialState,
    providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
  );

  const module = createAppStoreMockModule({
    state: () => ({
      providerCatalog: {
        ...providerCatalog,
        profiles: createCollection('id', mockCatalogProfiles.current),
        defaultNames: mockCatalogDefaultNames.current,
        byWorkspaceId: Object.fromEntries(
          ['ws-1', 'A', 'B']
            .filter((workspaceId) => !mockPendingWorkspaceCatalogs.current.includes(workspaceId))
            .map((workspaceId) => [
              workspaceId,
              {
                catalog: { ...MOCK_PROVIDER_CATALOG, profiles: mockCatalogProfiles.current },
                settings: [
                  { path: 'model.defaultProvider', value: mockModelState.defaultProviderId },
                ],
                specialists: [],
                readiness: {},
              },
            ]),
        ),
      },
      // The effective default provider is settings-derived (never the first
      // catalog row) — mirror the mocked selectActiveProviderId default.
      providerSettings: (mockProviderSettingsState.current as object | undefined) ?? {
        enabledProviders: {},
      },
      model: { defaultProviderId: mockModelState.defaultProviderId },
      // Selector-channel memoization needs immutable snapshots like real Redux.
      providerModels: { ...mockProviderModelsState },
      agentModel: mutationState,
      agentSessions: {
        byAgentId: {
          'agent-1': {
            id: 'agent-1',
            workspaceId: 'ws-1',
            model: mockModelState.selectedModel,
            provider: mockModelState.defaultProviderId,
            ...get(mockAgentSession$),
            reasoningEffort: get(reasoningEffort$),
            ...mutationSession,
          },
        },
      },
      daemonHealth: {},
      // No exposed machines unless a test adds them (remote agents stay locked).
      remoteMachines: {
        supported: false,
        machines: {},
        localFingerprint: null,
        executorBackends: null,
        pending: {},
        failures: {},
        dismissedSetupFailures: {},
      },
      ...mockRoleState.current,
    }),
    dispatch: mockSvelteDispatch,
    // Match the production selector stream: observer actions must not emit an
    // unchanged provider catalog and recursively trigger the observation effect.
    dedupeEmits: true,
  });
  // Use the real catalog reducer/coordinator behind the component's mocked
  // unrelated selectors. Saga selectors read the same state as the readables.
  const { select } = await import('redux-saga/effects');
  const createSelector = module.store.createSelector;
  module.store.createSelector = (selectorFunc) => {
    const selector = createSelector(selectorFunc);
    selector.effect = function* (...args) {
      return yield select(selectorFunc, ...args);
    };
    return selector;
  };
  return module;
});

const providerWarnings$ = writable<Record<string, string>>({});
const providerStaleFlags$ = writable<Record<string, boolean>>({});
const providerWarningKinds$ = writable<Record<string, string>>({});
const reasoningEffort$ = writable<string | null | undefined>(undefined);
const agentModelEffortLevels$ = writable<string[] | undefined>(undefined);
const applyReasoningEffortMock = vi.hoisted(() => vi.fn(async () => true));
const reconcileAgentReasoningEffortMock = vi.hoisted(() => vi.fn(async () => true));
const mockSvelteDispatch = vi.hoisted(() =>
  vi.fn((action: { type?: string; payload?: unknown }) => {
    if (action.type?.startsWith('agentModel/')) {
      mutationState = agentModelReducer(
        mutationState,
        action as Parameters<typeof agentModelReducer>[1],
      );
      (mockAppStore as unknown as { emitState: () => void }).emitState();
    }
    if (action.type === 'agentSession/updateSession') {
      Object.assign(
        mutationSession,
        (action.payload as { fields: Record<string, unknown> }).fields,
      );
    }
    if (action.type?.startsWith('providerModels/') || action.type === 'hostExecution/invalidated') {
      Object.assign(
        mockProviderModelsState,
        providerModelsReducer(
          mockProviderModelsState,
          action as Parameters<typeof providerModelsReducer>[1],
        ),
      );
      (mockAppStore as unknown as { emitState: () => void }).emitState();
    }
    if (action.type === 'model/setLoadingStateForProvider' && Array.isArray(action.payload)) {
      const [payload] = action.payload as [
        {
          providerId: string;
          status: string;
          warning?: string;
          stale?: boolean;
          warningKind?: string;
        } & Record<string, unknown>,
      ];
      providerWarnings$.update((warnings) => {
        const { [payload.providerId]: _cleared, ...remaining } = warnings;
        if (payload.status === 'success' && payload.warning) {
          return { ...remaining, [payload.providerId]: payload.warning };
        }
        return remaining;
      });
      providerStaleFlags$.update((flags) => {
        const { [payload.providerId]: _cleared, ...remaining } = flags;
        if (payload.status === 'success' && payload.stale) {
          return { ...remaining, [payload.providerId]: true };
        }
        return remaining;
      });
      providerWarningKinds$.update((kinds) => {
        const { [payload.providerId]: _cleared, ...remaining } = kinds;
        if (payload.status === 'success' && payload.warning && payload.warningKind) {
          return { ...remaining, [payload.providerId]: payload.warningKind };
        }
        return remaining;
      });
    }
    catalogChannel?.put(action);
    return action;
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => {
    const { readable } = await import('svelte/store');
    const selectAgentSession = vi.fn(() => readable(undefined));
    selectAgentSession.select = vi.fn(() => undefined);
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
      >()),
      selectAgentSession,
    };
  },
);

vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => {
  const selectAgentSession = vi.fn(() => mockAgentSession$);
  selectAgentSession.select = vi.fn(() => undefined);
  const selectAgentReasoningEffort = vi.fn(() => reasoningEffort$);
  selectAgentReasoningEffort.select = vi.fn(() => get(reasoningEffort$));
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
    >()),
    selectAgentSession,
    selectAgentReasoningEffort,
    selectAgentProvider: {
      select: (
        state: { agentSessions: { byAgentId: Record<string, { provider: string }> } },
        id: string,
      ) => state.agentSessions.byAgentId[id]?.provider,
    },
  };
});

vi.mock('$features/agent/reasoning-effort', () => ({
  applyReasoningEffort: applyReasoningEffortMock,
  reconcileAgentReasoningEffort: reconcileAgentReasoningEffortMock,
  markReasoningEffortIntent: vi.fn(() => ++effortIntent),
}));
let effortIntent = 0;
const setReasoningEffortMock = vi.hoisted(() => vi.fn(async () => ({ success: true })));
vi.mock('$lib/client', () => ({
  appClient: { agents: { setReasoningEffort: setReasoningEffortMock } },
}));

vi.mock('$store/renderer/slices/agent-session/agent-session-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-slice')
  >()),
  updateSession: (agentId: string, fields: Record<string, unknown>) => ({
    type: 'agentSession/updateSession',
    payload: { agentId, fields },
  }),
}));

vi.mock('$store/renderer/slices/model/model-utils', () => ({
  getModelsForProvider: vi.fn(() =>
    Promise.resolve([{ value: 'model-1', label: 'Model 1', description: 'A model' }]),
  ),
  getModelsForProviderForLoadingState: vi.fn(),
}));

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectSelectedModel: () => readable(mockModelState.selectedModel),
  selectAvailableModels: () => readable(mockModelState.availableModels),
  selectAvailableModelsProviderId: () => readable(mockModelState.availableModelsProviderId),
  selectModelFallbackInfo: () => readable(null),
  selectModelPickerCollapsedGroups: () => readable([]),
  selectIsLoadingModels: () => readable(false),
  selectLoadError: () => readable(mockModelState.loadError),
  selectAllProviderWarnings: Object.assign(() => providerWarnings$, {
    select: () => get(providerWarnings$),
  }),
  selectAllProviderStaleFlags: Object.assign(() => providerStaleFlags$, {
    select: () => get(providerStaleFlags$),
  }),
  selectAllProviderWarningKinds: Object.assign(() => providerWarningKinds$, {
    select: () => get(providerWarningKinds$),
  }),
  selectAgentModelEffortLevels: Object.assign(() => agentModelEffortLevels$, {
    select: () => get(agentModelEffortLevels$),
  }),
}));

const hasCheckedOnce$ = writable(true);
const workspaceCatalogEpoch$ = writable(0);
const providerEntriesOverride$ = writable<ProviderCatalogEntry[] | null>(null);
const listedProviderIdsOverride$ = writable<string[] | null>(null);
vi.mock(
  '$store/renderer/slices/agent-availability/agent-availability-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/agent-availability/agent-availability-selectors')
    >()),
    selectHasCheckedOnce: () => hasCheckedOnce$,
  }),
);

// Daemon connection health ('healthy' | 'degraded' | 'down'); the D1(B)
// no-provider surface is suppressed while the daemon is down.
const daemonHealth$ = writable<'healthy' | 'degraded' | 'down'>('healthy');
vi.mock('$store/renderer/slices/daemon-health/daemon-health-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/daemon-health/daemon-health-selectors')
  >()),
  selectDaemonHealth: () => daemonHealth$,
  selectIsDaemonAppOwned: { select: () => mockDaemonAppOwned.current },
}));

const enabledProviderIds$ = writable(['auggie']);
const activeProviderId$ = writable('auggie');
// Mirrors `enabledProviderIds$` by default (available === enabled), so every
// existing test that only manipulates `enabledProviderIds$` keeps working
// unchanged. Tests exercising availability gating set this override to a
// distinct list (or `[]`) to diverge available from enabled.
const availableProviderOverride$ = writable<string[] | null>(null);
const availableEnabledProviderIds$ = derived(
  [enabledProviderIds$, availableProviderOverride$],
  ([enabled, override]) => override ?? enabled,
);
const mockAgentSession$ = writable<
  | {
      id: string;
      workspaceId: string;
      provider?: string;
      model?: string | null;
      nodeId?: string;
      nodeName?: string;
      placement?: { target: 'local' | 'remote'; checkout: 'isolated' };
    }
  | undefined
>(undefined);
// The host's projected on/off map (`selectEnabledProviders`, from
// `host.executionContext.enabledProviderIds`). Empty by default (host list
// unknown), so existing tests that only manipulate the enabled/available
// lists keep working unchanged.
const enabledProvidersMap$ = writable<Record<string, boolean>>({});
const providerOrder$ = writable<string[]>([]);
vi.mock(
  '$store/renderer/slices/provider-settings/provider-settings-selectors',
  async (importOriginal) => {
    const { createMockSelector } =
      await import('$store/renderer/utils/test-helpers/selector-runtime');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/provider-settings/provider-settings-selectors')
      >()),
      selectActiveProviderId: createMockSelector(() => activeProviderId$),
      selectEnabledProviders: createMockSelector(() => enabledProvidersMap$),
      selectProviderOrder: createMockSelector(() => providerOrder$),
      selectModelFetchProviderIds: createMockSelector(() =>
        derived(
          [hasCheckedOnce$, enabledProviderIds$, availableEnabledProviderIds$],
          ([checked, enabled, available]) => (checked ? available : enabled),
        ),
      ),
      selectAvailableEnabledProviderIds: createMockSelector(() => availableEnabledProviderIds$),
    };
  },
);

vi.mock('$shared/types/agent-session', () => ({
  getAgentProvider: vi.fn((session?: { provider?: string }) => session?.provider),
  isPendingAgentSession: vi.fn(
    (session: { isPending?: boolean; status?: string }) =>
      session?.isPending === true || session?.status === 'pending',
  ),
}));

vi.mock('$lib/utils/workspace-navigation', () => ({
  navigateToSettings: vi.fn(),
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

import {
  getModelsForProvider,
  getModelsForProviderForLoadingState,
} from '$store/renderer/slices/model/model-utils';
import { selectModel } from '$store/renderer/slices/model/model-slice';
import { store as mockAppStore } from '$store/renderer/store';
import {
  providerModelsCacheCleared,
  providerModelsLoaded,
  providerModelsReducer,
  providerModelsRequested,
  initialState as providerModelsInitialState,
} from '$store/renderer/slices/provider-models/provider-models-slice';
import { modelReloadSaga } from '$store/renderer/slices/model/sagas/model-reload-saga';
import { agentModelSaga } from '$store/renderer/slices/agent-model/sagas/agent-model-saga';
import { agentModelReducer } from '$store/renderer/slices/agent-model/agent-model-slice';
import { hostExecutionInvalidated } from '$store/renderer/slices/host-execution/host-execution-slice';
import ModelPicker from './ModelPicker.svelte';
import { warmImport } from '../../../../test/warm-import';

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../../ui/__tests__/mocks/Fa.svelte'));
warmImport(() => import('../../ui/__tests__/mocks/button.svelte'));

let catalogChannel: ReturnType<typeof stdChannel> | undefined;
let catalogTask: Task;
let mutationTask: Task;
let mutationState = agentModelReducer(undefined, { type: 'init' });
let mutationSession: Record<string, unknown> = {};
beforeEach(() => {
  mutationState = agentModelReducer(undefined, { type: 'init' });
  mutationSession = {};
  mockRoleState.current = withLegacyPrincipal(
    mockRoleState.reset(),
  ) as unknown as typeof mockRoleState.current;
  mockRoleState.current.workspace.workspaces = {
    idField: 'id',
    ids: ['ws-1'],
    map: { 'ws-1': { id: 'ws-1', myRole: 'owner' } },
  };
  catalogChannel = stdChannel();
  mutationTask = runSaga(
    { channel: catalogChannel, dispatch: mockSvelteDispatch, getState: () => mockAppStore.state },
    agentModelSaga,
  );
  catalogTask = runSaga(
    {
      channel: catalogChannel,
      dispatch: mockSvelteDispatch,
      getState: () => mockAppStore.state,
      context: {
        reduxStore: {
          getState: () => mockAppStore.state,
          subscribe: (listener: () => void) => mockAppStore.getReadableState().subscribe(listener),
        },
      },
    },
    modelReloadSaga,
  );
});

afterEach(() => {
  cleanup();
  catalogTask.cancel();
  mutationTask.cancel();
  catalogChannel = undefined;
  Object.assign(mockProviderModelsState, providerModelsInitialState);
  availableProviderOverride$.set(null);
  enabledProvidersMap$.set({});
  providerOrder$.set([]);
  mockModelState.availableModelsProviderId = 'auggie';
  mockModelState.defaultProviderId = 'auggie';
  daemonHealth$.set('healthy');
  providerStaleFlags$.set({});
  providerWarningKinds$.set({});
  mockProviderModelsState.byProviderId = {};
  mockProviderModelsState.clearEpoch = 0;
  mockRoleState.current = mockRoleState.reset();
  reasoningEffort$.set(undefined);
  agentModelEffortLevels$.set(undefined);
  workspaceCatalogEpoch$.set(0);
  providerEntriesOverride$.set(null);
  listedProviderIdsOverride$.set(null);
  mockCatalogProfiles.current = [];
  mockCatalogDefaultNames.current = {};
  mockDaemonAppOwned.current = true;
  mockProviderSettingsState.current = undefined;
});

describe('ModelPicker locked state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      {
        value: 'gpt5.4',
        label: 'GPT 5.4',
        description: 'Smart model',
      },
    ];
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('shows the locked model and can hide the redundant lock icon', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        providerId: 'auggie',
        isLocked: true,
        lockedTitle: 'Start a new agent to change provider or model.',
        showLockIconWhenLocked: false,
      },
    });

    const button = screen.getByRole('button');
    expect(button.textContent).toContain('GPT 5.4');
    expect(button.querySelector('[data-icon="lock"]')).toBeNull();
  });

  it('renders the provider icon in locked state', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        providerId: 'auggie',
        isLocked: true,
      },
    });

    const button = screen.getByRole('button');
    // ProviderIcon renders an outer <span> with class "inline-flex"
    const providerIcon = button.querySelector('span.inline-flex');
    expect(providerIcon).not.toBeNull();
  });

  it('renders the provider icon when locked with showLockIconWhenLocked=false', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        providerId: 'auggie',
        isLocked: true,
        showLockIconWhenLocked: false,
      },
    });

    const button = screen.getByRole('button');
    // ProviderIcon renders an outer <span> with class "inline-flex"
    const providerIcon = button.querySelector('span.inline-flex');
    expect(providerIcon).not.toBeNull();
    // Lock icon should NOT be present
    expect(button.querySelector('[data-icon="lock"]')).toBeNull();
  });

  it('uses the selectedModel prop on the first render', () => {
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.availableModels = [
      { value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' },
      { value: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5', description: 'Fast model' },
    ];

    render(ModelPicker, {
      props: {
        selectedModel: 'claude-sonnet-4.5',
        providerId: 'auggie',
        isLocked: true,
      },
    });

    expect(screen.getByRole('button').textContent).toContain('Claude Sonnet 4.5');
  });
});

describe('ModelPicker guest / collaborator lock', () => {
  const dispatchedTypes = () =>
    mockSvelteDispatch.mock.calls.map(([action]) => (action as { type?: string }).type);

  const hostCatalog = [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }];

  const HOST_PROFILE = {
    id: 'phost0000001',
    providerRef: 'codex@phost0000001',
    baseProviderId: 'codex',
    name: 'Host work',
  };

  const asGuestWindow = () => {
    mockRoleState.current.connections = { windowBackendId: 'host-1', hasReceivedList: true };
    mockRoleState.current.guestSessions.sessions = {
      idField: 'id',
      map: { 'host-1': { id: 'host-1' } },
      ids: ['host-1'],
    };
  };

  const withWorkspaceRole = (myRole: 'owner' | 'collaborator') => {
    mockRoleState.current.workspace.workspaces = {
      idField: 'id',
      map: { 'ws-1': { id: 'ws-1', myRole } },
      ids: ['ws-1'],
    };
  };

  const renderAgentPicker = (selectedModel = 'auggie:sonnet4.6') => {
    mockAgentSession$.update((session) => session && { ...session, model: selectedModel });
    return render(ModelPicker, {
      props: {
        selectedModel,
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        portal: false,
      },
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' },
    ];
    providerWarnings$.set({});
    hasCheckedOnce$.set(true);
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
    // The agent's provider is the guest's local active provider, so the
    // owner-window per-agent fetch rule (provider differs from the active
    // one and is unavailable) would not fire on its own.
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'auggie' ? { models: hostCatalog } : { models: [] },
    );
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    mockAgentSession$.set(undefined);
    hasCheckedOnce$.set(true);
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  it('guest window: renders disabled with the host catalog label and provider icon, no warning, no mutation', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    asGuestWindow();
    // Guest-local probes report no available provider (intent#5378).
    availableProviderOverride$.set([]);

    renderAgentPicker();

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie', {
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => {
      expect(button.textContent).toContain('Sonnet 4.6');
    });
    expect(button.querySelector('span.inline-flex')).not.toBeNull();

    await fireEvent.click(button);
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('No provider available')).toBeNull();
    expect(button.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  // The host's profiles (§5.54) are its administrator's private configuration:
  // whether or not the guest's catalog can resolve the agent's profile, the
  // locked chip names only the model, never the profile or "Removed profile".
  it.each([
    ['unknown to the guest', []],
    ['listed in the catalog', [{ ...HOST_PROFILE }]],
  ])("guest window: never shows the host's profile name when it is %s", async (_, profiles) => {
    asGuestWindow();
    availableProviderOverride$.set([]);
    mockCatalogProfiles.current = profiles;
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: HOST_PROFILE.providerRef,
    });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId.startsWith('codex')
        ? { models: [{ value: 'gpt-5', label: 'GPT-5', description: '' }] }
        : { models: [] },
    );

    renderAgentPicker('gpt-5');

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(button.textContent).toContain('GPT-5'));
    const labels = [
      button.textContent ?? '',
      ...[...button.querySelectorAll('[aria-label]')].map(
        (el) => el.getAttribute('aria-label') ?? '',
      ),
    ].join(' | ');
    expect(labels).not.toMatch(/Removed profile|Host work|Default/);
  });

  it('guest window: a model missing from the host catalog shows its bare id without auto-fallback', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    asGuestWindow();
    availableProviderOverride$.set([]);

    renderAgentPicker('auggie:opus-legacy');

    const button = screen.getByRole('button');
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie', {
        workspaceId: 'ws-1',
      });
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.textContent).toContain('opus-legacy');
    expect(button.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('remote agent: locks the model, names the machine and explains why, with no warning or mutation', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    // The backend's own providers say nothing about the machine.
    availableProviderOverride$.set([]);
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      nodeId: 'node-mac',
      nodeName: 'Mac mini',
      placement: { target: 'remote', checkout: 'isolated' },
    });

    renderAgentPicker();

    const button = screen.getByRole('button');
    // Focusable at full contrast so the explanation can be read (not `disabled`).
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => {
      expect(button.textContent).toContain('Sonnet 4.6');
    });
    expect(button.querySelector('[data-remote-model-machine]')?.textContent).toContain('Mac mini');
    expect(button.getAttribute('aria-label')).toContain('on Mac mini');

    await fireEvent.click(button);
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(button.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('local agent with placement target local keeps the unlocked picker', async () => {
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      placement: { target: 'local', checkout: 'isolated' },
    });

    renderAgentPicker();

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.querySelector('[data-remote-model-machine]')).toBeNull();
  });

  describe('remote agent on a backend that can switch its model', () => {
    const REMOTE_SESSION = {
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      nodeId: 'node-mac',
      nodeName: 'Mac mini',
      placement: { target: 'remote' as const, checkout: 'isolated' as const },
    };
    const WORK = {
      id: 'p-work',
      providerRef: 'codex@p-work',
      baseProviderId: 'codex',
      name: 'Work',
      remoteCompatible: false,
      remoteIncompatibility: { reason: 'account-folder', keys: ['CODEX_HOME'] },
    };
    const KEY = {
      id: 'p-key',
      providerRef: 'codex@p-key',
      baseProviderId: 'codex',
      name: 'Key',
      remoteCompatible: true,
    };
    const machineRow = (extra: Record<string, unknown> = {}) => ({
      id: 'node-mac',
      name: 'Mac mini',
      platform: { os: 'macos', arch: 'aarch64' },
      hosts: [],
      port: 7443,
      fingerprint: 'fp',
      state: 'connected',
      runningAgents: 1,
      addedAt: '2026-11-01T00:00:00Z',
      observedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      capabilities: {
        providers: [
          { id: 'codex', status: 'ready', models: ['gpt-5', 'gpt-machine-only'] },
          { id: 'claude-code', status: 'signed-out', models: ['opus'] },
        ],
      },
      ...extra,
    });
    const withMachine = (
      machine: Record<string, unknown> | null = machineRow(),
      { supported = true }: { supported?: boolean } = {},
    ) => {
      Object.assign(mockRoleState.current, {
        remoteMachines: {
          supported,
          machines: machine ? { 'node-mac': machine } : {},
          localFingerprint: null,
          executorBackends: null,
          pending: {},
          failures: {},
          dismissedSetupFailures: {},
        },
      });
    };

    beforeEach(() => {
      enabledProviderIds$.set(['auggie', 'codex', 'claude-code']);
      enabledProvidersMap$.set({ auggie: true, codex: true, 'claude-code': true });
      // The backend itself has no Codex or Claude Code: the machine's report decides.
      availableProviderOverride$.set(['auggie']);
      mockAgentSession$.set(REMOTE_SESSION);
      mockCatalogProfiles.current = [WORK, KEY];
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
        providerId === 'codex'
          ? { models: [{ value: 'gpt-5', label: 'GPT-5', description: 'Codex catalog' }] }
          : providerId === 'auggie'
            ? { models: hostCatalog }
            : { models: [] },
      );
    });

    describe("on the host's own local runner", () => {
      const RUNNER_NAME = 'This computer (isolated)';
      const runnerRow = (extra: Record<string, unknown> = {}) =>
        machineRow({ name: RUNNER_NAME, localRunner: true, ...extra });
      beforeEach(() => mockAgentSession$.set({ ...REMOTE_SESSION, nodeName: RUNNER_NAME }));

      it('shows no machine chip, and its own wording before the first report', async () => {
        withMachine(runnerRow({ capabilities: undefined, observedAt: undefined }));
        renderAgentPicker('gpt-5');
        const button = screen.getByRole('button');
        expect(button.querySelector('[data-remote-model-machine]')).toBeNull();

        await fireEvent.click(button);
        const missing = await screen.findByTestId('model-picker-remote-missing');
        expect(missing.textContent).not.toContain('(isolated)');
        // The host does not connect to itself.
        expect(missing.textContent).not.toContain('connects to this backend');
      });
    });

    it("lists only the machine's providers and models and switches on the machine", async () => {
      const { agentClient } = await import('$features/agent/agent.client');
      withMachine();
      renderAgentPicker('gpt-5');

      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-disabled')).toBeNull();
      await waitFor(() =>
        expect(button.querySelector('[data-remote-model-machine]')?.textContent).toContain(
          'Mac mini',
        ),
      );
      await fireEvent.click(button);

      const header = await screen.findByTestId('model-picker-remote-header');
      expect(header.textContent).toContain('Models on Mac mini');
      expect(header.textContent).toContain('macOS arm64');
      expect(header.textContent).toMatch(/Reported/);
      const rail = screen.getByTestId('model-provider-tabs');
      expect(rail.getAttribute('aria-label')).toBe('Providers on Mac mini');
      // Auggie runs on the backend but the machine never reported it.
      const labels = within(rail)
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label') ?? '');
      // Codex (Default and Key in its profile select) and Claude Code.
      expect(labels).toHaveLength(2);
      expect(labels.every((label) => !/Auggie/.test(label))).toBe(true);
      expect(labels.some((label) => /Claude Code.*not signed in/.test(label))).toBe(true);

      const machineOnly = await screen.findByRole('option', { name: /gpt-machine-only/ });
      expect(screen.getByRole('option', { name: /GPT-5/ })).toBeTruthy();
      await fireEvent.click(machineOnly);
      await waitFor(() =>
        expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
          'agent-1',
          'gpt-machine-only',
          'ws-1',
          'codex',
        ),
      );
    });

    it('hides a provider the machine offers but this backend never turned on', async () => {
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'codex', status: 'ready', models: ['gpt-5'] },
              { id: 'unsloth', status: 'unknown', models: ['unsloth/Qwen3-8B-GGUF'] },
            ],
          },
        }),
      );
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByRole('tab', { name: /Codex/ })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: /Unsloth/ })).toBeNull();
      expect(screen.queryByRole('option', { name: /Qwen3-8B/ })).toBeNull();
    });

    it('hides the default provider when the host has turned it off', async () => {
      // The host's list decides; the default provider is no longer turned on locally.
      mockModelState.defaultProviderId = 'codex';
      enabledProvidersMap$.set({ auggie: true, codex: false, 'claude-code': true });
      withMachine();
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByRole('tab', { name: /Claude Code/ })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: /Codex/ })).toBeNull();
      expect(screen.queryByRole('option', { name: /gpt-machine-only/ })).toBeNull();
    });

    it('hides a profile that cannot be sent to the machine and keeps one that can', async () => {
      withMachine();
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      await fireEvent.click(await screen.findByTestId('model-picker-profile-trigger'));
      const listboxes = await screen.findAllByRole('listbox');
      const listbox = listboxes[listboxes.length - 1];
      expect(within(listbox).getByRole('option', { name: 'Key' })).toBeTruthy();
      expect(within(listbox).queryByRole('option', { name: /Work/ })).toBeNull();
    });

    const withDefaultEnv = (env: unknown[]) => {
      mockProviderSettingsState.current = {
        enabledProviders: { auggie: true, codex: true, 'claude-code': true },
        profiles: {
          loadStatus: 'success',
          defaults: {
            'claude-code': { baseProviderId: 'claude-code', name: 'Default', env },
          },
        },
      };
    };

    it("keeps an API-key Default selectable when the machine isn't signed in", async () => {
      withMachine();
      withDefaultEnv([{ key: 'ANTHROPIC_API_KEY', kind: 'set', value: '********' }]);
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      await fireEvent.click(await screen.findByRole('tab', { name: /Claude Code/ }));
      const opus = await screen.findByRole('option', { name: /opus/i });
      expect(opus.hasAttribute('data-disabled')).toBe(false);
      expect(screen.queryByTestId('model-picker-remote-signed-out')).toBeNull();
    });

    it("hides a Default with nothing to send when the machine isn't signed in", async () => {
      withMachine();
      withDefaultEnv([]);
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByRole('tab', { name: /Codex/ })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: /Claude Code/ })).toBeNull();
    });

    it("never offers auto-pick when switching a running agent's model", async () => {
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'codex', status: 'signed-out', models: ['gpt-5'] },
              { id: 'claude-code', status: 'ready', models: ['opus'] },
            ],
          },
        }),
      );
      mockProviderSettingsState.current = {
        enabledProviders: { auggie: true, codex: true, 'claude-code': true },
        profiles: {
          loadStatus: 'success',
          defaults: { codex: { baseProviderId: 'codex', name: 'Default', env: [] } },
        },
      };
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      // agent.setModel never auto-picks: the plain Codex Default can't run there.
      expect(await screen.findByRole('tab', { name: /Key/ })).toBeTruthy();
      expect(screen.queryByTestId('model-picker-remote-auto-pick')).toBeNull();
      expect(screen.queryByRole('tab', { name: /Codex · Default/ })).toBeNull();
    });

    it('warns when the report is more than a day old', async () => {
      withMachine(
        machineRow({ observedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString() }),
      );
      renderAgentPicker('gpt-5');
      const button = screen.getByRole('button');
      await waitFor(() =>
        expect(button.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull(),
      );
      await fireEvent.click(button);
      const banner = await screen.findByTestId('model-picker-remote-stale');
      expect(banner.textContent).toContain('This list may be out of date');
      expect(banner.textContent).toContain('Mac mini last reported its models');
    });

    it('shows no backend models before the machine reports, and asks it again', async () => {
      withMachine(machineRow({ capabilities: undefined, observedAt: undefined }));
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));

      const missing = await screen.findByTestId('model-picker-remote-missing');
      expect(missing.textContent).toContain("Mac mini hasn't reported its models");
      expect(screen.queryByRole('option')).toBeNull();
      expect(screen.getByTestId('model-picker-remote-header').textContent).toContain(
        'No report yet',
      );
      await fireEvent.click(within(missing).getByRole('button', { name: /Check again/ }));
      expect(mockSvelteDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'remoteMachines/machineRefreshRequested',
          payload: ['node-mac'],
        }),
      );
    });

    it("lists the machines' models on an orchestrator, whose own catalog is empty", async () => {
      // Settings default model on intent-cache: no machine scope, and the
      // orchestrator answers models.list with nothing.
      withMachine(
        machineRow({
          capabilities: {
            providers: [{ id: 'claude-code', status: 'signed-in', models: ['opus', 'sonnet'] }],
          },
        }),
      );
      const principal = (mockRoleState.current as unknown as { principal: { snapshot: object } })
        .principal;
      principal.snapshot = { ...principal.snapshot, daemonMode: 'orchestrator' };
      availableProviderOverride$.set(['claude-code']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async () => ({
        models: [],
      }));
      render(ModelPicker, {
        props: {
          selectedModel: null,
          providerId: 'claude-code',
          showDefaultOption: false,
          updateGlobalStore: false,
          updateGlobalDefault: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByRole('option', { name: /opus/ })).toBeTruthy();
      expect(screen.getByRole('option', { name: /sonnet/ })).toBeTruthy();
    });

    it("lists an orchestrator runner's enabled providers in New Workspace", async () => {
      // intent-cache → intent1: Claude Code is the only provider turned on;
      // the runner also reports Unsloth, which the orchestrator never enabled.
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'claude-code', status: 'signed-in', models: ['opus', 'sonnet'] },
              { id: 'unsloth', status: 'unknown', models: ['unsloth/Qwen3-8B-GGUF'] },
            ],
          },
        }),
      );
      enabledProvidersMap$.set({ 'claude-code': true });
      const principal = (mockRoleState.current as unknown as { principal: { snapshot: object } })
        .principal;
      principal.snapshot = { ...principal.snapshot, daemonMode: 'orchestrator' };
      availableProviderOverride$.set(['claude-code']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async () => ({
        models: [],
      }));
      render(ModelPicker, {
        props: {
          selectedModel: undefined,
          providerId: 'unsloth',
          machineId: 'node-mac',
          showDefaultOption: true,
          updateGlobalStore: false,
          updateGlobalDefault: false,
          portal: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByTestId('model-picker-remote-header')).toBeTruthy();
      expect(await screen.findByRole('tab', { name: /Claude Code/ })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: /Unsloth/ })).toBeNull();
    });

    it('shows reasoning levels reported by a remote machine in a pre-creation picker (New Workspace)', async () => {
      withMachine(
        machineRow({
          name: 'intent1',
          capabilities: {
            providers: [
              {
                id: 'antigravity',
                status: 'signed-in',
                models: ['gemini-4-neon', 'plain-model'],
                modelLabels: { 'gemini-4-neon': 'Gemini 4 Neon', 'plain-model': 'Plain Model' },
                modelEffortLevels: { 'gemini-4-neon': ['low', 'medium', 'high'] },
              },
            ],
          },
        }),
      );
      enabledProvidersMap$.set({ antigravity: true });
      const principal = (mockRoleState.current as unknown as { principal: { snapshot: object } })
        .principal;
      principal.snapshot = { ...principal.snapshot, daemonMode: 'orchestrator' };
      availableProviderOverride$.set(['antigravity']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async () => ({
        models: [],
      }));
      const onReasoningChange = vi.fn(() => true);
      const onModelChange = vi.fn();
      render(ModelPicker, {
        props: {
          selectedModel: 'gemini-4-neon',
          providerId: 'antigravity',
          machineId: 'node-mac',
          showReasoning: true,
          reasoningEffort: 'medium',
          onReasoningChange,
          onModelChange,
          updateGlobalStore: false,
          updateGlobalDefault: false,
          portal: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByTestId('model-picker-remote-header')).toBeTruthy();
      expect(await screen.findByTestId('model-reasoning-section')).toBeTruthy();
      const selectTrigger = screen.getByTestId('effort-picker-trigger') as HTMLButtonElement;
      expect(selectTrigger.disabled).toBe(false);
      expect(selectTrigger.textContent?.trim()).toBe('Medium');

      await fireEvent.click(selectTrigger);
      const listboxes = await screen.findAllByRole('listbox');
      const listbox = listboxes[listboxes.length - 1];
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((o) => o.textContent?.trim()),
      ).toEqual(['Auto', 'Low', 'Medium', 'High']);
      await fireEvent.pointerUp(within(listbox).getByRole('option', { name: 'High' }), {
        pointerType: 'mouse',
      });
      expect(onReasoningChange).toHaveBeenCalledWith('high');

      // Switching to a model with no effort levels hides the reasoning footer.
      await fireEvent.click(await screen.findByRole('option', { name: 'Plain Model' }));
      await waitFor(() => expect(screen.queryByTestId('model-reasoning-section')).toBeNull());
    });

    it('shows remote machine reasoning levels even when the provider is unavailable on the local host', async () => {
      withMachine(
        machineRow({
          name: 'intent1',
          capabilities: {
            providers: [
              {
                id: 'antigravity',
                status: 'signed-in',
                models: ['gemini-4-neon'],
                modelLabels: { 'gemini-4-neon': 'Gemini 4 Neon' },
                modelEffortLevels: { 'gemini-4-neon': ['low', 'medium', 'high'] },
              },
            ],
          },
        }),
      );
      enabledProvidersMap$.set({ 'claude-code': true, antigravity: true });
      // Local host only has claude-code; antigravity lives only on intent1.
      availableProviderOverride$.set(['claude-code']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async () => ({
        models: [],
      }));
      render(ModelPicker, {
        props: {
          selectedModel: undefined,
          defaultModelId: 'gemini-4-neon',
          providerId: 'antigravity',
          fallbackProviderId: 'antigravity',
          machineId: 'node-mac',
          showReasoning: true,
          onReasoningChange: vi.fn(() => true),
          updateGlobalStore: false,
          updateGlobalDefault: false,
          portal: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByTestId('model-reasoning-section')).toBeTruthy();
      const selectTrigger = screen.getByTestId('effort-picker-trigger') as HTMLButtonElement;
      expect(selectTrigger.disabled).toBe(false);
    });

    it('uses remote machine effortLevels for an existing remote agent before live session effortLevels arrive', async () => {
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              {
                id: 'codex',
                status: 'ready',
                models: ['gpt-5'],
                modelLabels: { 'gpt-5': 'GPT-5' },
                modelEffortLevels: { 'gpt-5': ['low', 'medium', 'high', 'xhigh'] },
              },
            ],
          },
        }),
      );
      // Local backend catalog advertises a narrower set than the remote machine.
      agentModelEffortLevels$.set(['low', 'high']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
        providerId === 'codex'
          ? {
              models: [{ value: 'gpt-5', label: 'GPT-5', effortLevels: ['low', 'high'] }],
            }
          : { models: [] },
      );
      render(ModelPicker, {
        props: {
          selectedModel: 'gpt-5',
          workspaceId: 'ws-1',
          agentId: 'agent-1',
          showReasoning: true,
          updateGlobalStore: false,
          updateGlobalDefault: false,
          portal: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      expect(await screen.findByTestId('model-reasoning-section')).toBeTruthy();
      await fireEvent.click(screen.getByTestId('effort-picker-trigger'));
      const listboxes = await screen.findAllByRole('listbox');
      const listbox = listboxes[listboxes.length - 1];
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((o) => o.textContent?.trim()),
      ).toEqual(['Auto', 'Low', 'Medium', 'High', 'Extra high']);
    });

    it("never lists another machine's models in a machine's own picker", async () => {
      // On an orchestrator, an API-key Default on Mac mini whose list isn't in
      // yet must not borrow the models another machine reports.
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'codex', status: 'ready', models: ['gpt-5'] },
              { id: 'claude-code', status: 'signed-out', models: [], modelsStale: true },
            ],
          },
        }),
      );
      withDefaultEnv([{ key: 'ANTHROPIC_API_KEY', kind: 'set', value: '********' }]);
      const remote = (mockRoleState.current as unknown as { remoteMachines: { machines: object } })
        .remoteMachines;
      remote.machines = {
        ...remote.machines,
        'node-other': machineRow({
          id: 'node-other',
          name: 'Other box',
          capabilities: {
            providers: [{ id: 'claude-code', status: 'signed-in', models: ['opus-elsewhere'] }],
          },
        }),
      };
      const principal = (mockRoleState.current as unknown as { principal: { snapshot: object } })
        .principal;
      principal.snapshot = { ...principal.snapshot, daemonMode: 'orchestrator' };
      // An orchestrator offers its enabled providers; their catalogs are empty.
      availableProviderOverride$.set(['auggie', 'codex', 'claude-code']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async () => ({
        models: [],
      }));
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      await fireEvent.click(await screen.findByRole('tab', { name: /Claude Code/ }));
      expect(
        await screen.findByRole('option', { name: /Mac mini hasn't listed these models yet/ }),
      ).toBeTruthy();
      expect(screen.queryByRole('option', { name: /opus-elsewhere/ })).toBeNull();
    });

    it("keeps a tab saying the machine hasn't listed a provider's models yet", async () => {
      // The machine's first report after joining: models not listed yet.
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'codex', status: 'unknown', models: [], modelsStale: true },
              { id: 'claude-code', status: 'ready', models: ['opus'] },
            ],
          },
        }),
      );
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      // The agent's own provider (Codex) is the open tab.
      const pending = await screen.findByRole('option', {
        name: /Mac mini hasn't listed these models yet/,
      });
      expect(pending.hasAttribute('data-disabled')).toBe(true);
      expect(screen.queryByTestId('model-picker-remote-empty')).toBeNull();
    });

    it('explains a report with nothing this agent can use, and asks again', async () => {
      withMachine(
        machineRow({
          capabilities: {
            providers: [
              { id: 'codex', status: 'cli-missing', models: [] },
              { id: 'claude-code', status: 'cli-missing', models: [] },
            ],
          },
        }),
      );
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));

      const empty = await screen.findByTestId('model-picker-remote-empty');
      expect(empty.textContent).toContain('Nothing to choose on Mac mini');
      expect(empty.textContent).not.toContain('No models available');
      await fireEvent.click(within(empty).getByRole('button', { name: /Check again/ }));
      expect(mockSvelteDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'remoteMachines/machineRefreshRequested',
          payload: ['node-mac'],
        }),
      );
    });

    const CLOUD_SESSION = {
      ...REMOTE_SESSION,
      nodeName: 'Personal E2B',
      placement: { target: 'e2b' as const, checkout: 'isolated' as const, cloudMachineId: 'e2b' },
    };
    const cloudRow = (state: string) =>
      machineRow({
        name: 'Personal E2B · Coder',
        platform: undefined,
        capabilities: undefined,
        observedAt: undefined,
        cloud: {
          provider: 'northflank',
          cloudMachineId: 'e2b',
          sandboxId: 'intent-1c0e7b9ea4dc',
          state,
        },
      });
    const expectCloudEmpty = async (
      title: string,
      description: RegExp,
      headerState: 'Not running' | 'No report yet',
    ) => {
      renderAgentPicker('gpt-5');
      await fireEvent.click(screen.getByRole('button'));
      const missing = await screen.findByTestId('model-picker-remote-missing');
      expect(missing.textContent).toContain(title);
      expect(missing.textContent).toMatch(description);
      expect(missing.textContent).not.toContain('Personal E2B');
      expect(missing.textContent).not.toContain('connects to this backend');
      // remoteMachines.refresh can't reach a sandbox, and must not start one.
      expect(within(missing).queryByRole('button', { name: /Check again/ })).toBeNull();
      expect(screen.queryByTestId('model-picker-remote-refresh')).toBeNull();
      const header = screen.getByTestId('model-picker-remote-header');
      expect(header.textContent).toContain(headerState);
    };

    it("names a paused sandbox that isn't running, not its cloud entry", async () => {
      mockAgentSession$.set(CLOUD_SESSION);
      withMachine(cloudRow('paused'));
      await expectCloudEmpty(
        "Sandbox intent-1c0e7b9ea4dc isn't running",
        /next message resumes it/,
        'Not running',
      );
    });

    it('says an agent whose sandbox was deleted gets a new one with its next message', async () => {
      mockAgentSession$.set({ ...CLOUD_SESSION, nodeId: undefined });
      withMachine(null);
      await expectCloudEmpty(
        "This agent's sandbox isn't running",
        /next message starts a sandbox/,
        'Not running',
      );
    });

    it('says a stopping sandbox is replaced by the next message, not resumed', async () => {
      mockAgentSession$.set(CLOUD_SESSION);
      withMachine(cloudRow('stopping'));
      await expectCloudEmpty(
        "This agent's sandbox isn't running",
        /next message starts a sandbox/,
        'Not running',
      );
    });

    it("stays neutral when the sandbox runs or its row isn't loaded yet", async () => {
      mockAgentSession$.set(CLOUD_SESSION);
      withMachine(null);
      await expectCloudEmpty(
        'No models reported yet',
        /once this agent's sandbox reports them/,
        'No report yet',
      );
      cleanup();
      withMachine(cloudRow('running'));
      await expectCloudEmpty(
        'No models reported yet',
        /once this agent's sandbox reports them/,
        'No report yet',
      );
    });

    it('stays locked on an older backend whose profile rows lack remoteCompatible', async () => {
      withMachine();
      mockCatalogProfiles.current = [
        { id: 'p-old', providerRef: 'codex@p-old', baseProviderId: 'codex', name: 'Old' },
      ];
      renderAgentPicker('gpt-5');
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-disabled')).toBe('true');
    });

    it('stays locked and reads the profile list when the catalog cannot tell', async () => {
      withMachine();
      mockCatalogProfiles.current = [];
      renderAgentPicker('gpt-5');
      expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true');
      await waitFor(() => expect(dispatchedTypes()).toContain('providerProfiles/requested'));
    });

    it('does not read the admin-only profile list for a non-admin, and stays locked', async () => {
      withMachine();
      mockCatalogProfiles.current = [];
      // A host member who may use the picker but not administer the host.
      withWorkspaceRole('collaborator');
      const state = withLegacyPrincipal(mockRoleState.current);
      state.principal.snapshot!.capabilities.hostMembership = true;
      state.principal.snapshot!.principal.hostRole = 'member';
      state.principal.snapshot!.principal.isAdministrator = false;
      state.workspace.workspaces.map['ws-1'].canManage = true;
      state.workspace.loadedBackendId = state.connections.windowBackendId;
      state.workspace.capabilityContext = selectPrincipalActionContext.select(state);
      Object.assign(mockRoleState.current, state);
      renderAgentPicker('gpt-5');
      const button = screen.getByRole('button');
      expect(button.title).toContain("can't be changed while it runs on Mac mini");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(dispatchedTypes()).not.toContain('providerProfiles/requested');
    });

    it('unlocks once the profile list Default rows carry remoteCompatible', async () => {
      withMachine();
      mockCatalogProfiles.current = [];
      mockProviderSettingsState.current = {
        enabledProviders: { auggie: true, codex: true, 'claude-code': true },
        profiles: {
          loadStatus: 'success',
          defaults: {
            codex: { baseProviderId: 'codex', name: 'Default', env: [], remoteCompatible: true },
          },
        },
      };
      renderAgentPicker('gpt-5');
      expect(screen.getByRole('button').getAttribute('aria-disabled')).toBeNull();
    });

    it('stays locked without remote machines (no machine report to list)', async () => {
      withMachine(machineRow(), { supported: false });
      renderAgentPicker('gpt-5');
      expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true');
    });
  });

  it('guest window: an Antigravity agent reads the host catalog even without a local Antigravity install', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    asGuestWindow();
    availableProviderOverride$.set([]);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'antigravity' });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'antigravity'
        ? {
            models: [
              { value: 'antigravity:gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)' },
            ],
          }
        : { models: [] },
    );

    renderAgentPicker('antigravity:gemini-3.7-flash-high');

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('antigravity', {
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => {
      expect(button.textContent).toContain('Gemini 3.7 Flash (High)');
    });
    expect(button.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('collaborator seat in an owner window: renders disabled with the catalog label and no warning', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    withWorkspaceRole('collaborator');
    availableProviderOverride$.set([]);

    renderAgentPicker();

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
    await waitFor(() => {
      expect(button.textContent).toContain('Sonnet 4.6');
    });
    expect(button.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('unsettled window identity: locks (fails closed)', () => {
    mockRoleState.current.guestSessions.hasReceivedList = false;
    Object.assign(mockRoleState.current, { principal: principalInitialState });
    withWorkspaceRole('owner');

    renderAgentPicker();

    expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true);
  });

  it.each(['member', 'manager'] as const)(
    '%s can pick its specialist provider while host administration remains unavailable',
    async (role) => {
      withWorkspaceRole('collaborator');
      const state = withLegacyPrincipal(mockRoleState.current);
      state.principal.snapshot!.capabilities.hostMembership = true;
      state.principal.snapshot!.principal.hostRole = role === 'manager' ? 'guest' : 'member';
      state.principal.snapshot!.capabilities.workspaceGuestRoles = role === 'manager';
      state.principal.snapshot!.principal.isAdministrator = false;
      state.workspace.workspaces.map['ws-1'].myRole =
        role === 'manager' ? 'manager' : 'collaborator';
      state.workspace.workspaces.map['ws-1'].canManage = role === 'member';
      state.workspace.loadedBackendId = state.connections.windowBackendId;
      state.workspace.capabilityContext = selectPrincipalActionContext.select(state);
      Object.assign(mockRoleState.current, state);
      mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });
      activeProviderId$.set('claude-code');
      enabledProviderIds$.set(['claude-code', 'codex']);
      availableProviderOverride$.set(['claude-code', 'codex']);
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
        models: [
          {
            value: providerId === 'codex' ? 'review-model' : 'host-default-model',
            label: providerId === 'codex' ? 'Host reviewer' : 'Host default',
          },
        ],
      }));
      const { agentClient } = await import('$features/agent/agent.client');
      renderAgentPicker('review-model');
      const button = screen.getByRole('button');
      expect(button.hasAttribute('disabled')).toBe(false);
      await fireEvent.click(button);
      await screen.findByRole('option', { name: /Host reviewer/ });
      expect(screen.queryByTestId('model-provider-settings-button')).toBeNull();
      await fireEvent.click(screen.getByRole('option', { name: /Host reviewer/ }));
      await waitFor(() =>
        expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
          'agent-1',
          'review-model',
          'ws-1',
          'codex',
        ),
      );
      expect(dispatchedTypes()).not.toContain('model/selectModel');
      expect(screen.queryByText('Open provider settings')).toBeNull();
    },
  );

  it('owner window: the picker stays interactive', async () => {
    withWorkspaceRole('owner');

    renderAgentPicker();

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);

    await fireEvent.click(button);
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
  });

  const flipToCollaborator = async () => {
    withWorkspaceRole('collaborator');
    (mockAppStore as unknown as { emitState: () => void }).emitState();
    await waitFor(() => {
      expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true);
    });
  };

  const twoModelCatalog = () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'auggie'
        ? {
            models: [
              ...hostCatalog,
              { value: 'auggie:opus4.7', label: 'Opus 4.7', description: 'Smarter' },
            ],
          }
        : { models: [] },
    );
  };

  it('role flips to collaborator while a pick awaits confirmation: the confirmed pick is dropped', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    withWorkspaceRole('owner');
    twoModelCatalog();
    mockModelState.availableModels = hostCatalog;
    mockAgentSession$.update((session) => session && { ...session, model: 'auggie:sonnet4.6' });
    let resolveConfirm!: (confirmed: boolean) => void;
    const confirmModelChange = vi.fn(
      () => new Promise<boolean>((resolve) => (resolveConfirm = resolve)),
    );
    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:sonnet4.6',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        confirmModelChange,
        onModelChange,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Opus 4\.7/ }));
    await waitFor(() => {
      expect(confirmModelChange).toHaveBeenCalledWith('auggie:sonnet4.6', 'auggie:opus4.7', {
        from: 'Sonnet 4.6',
        to: 'Opus 4.7',
        fromProviderId: 'auggie',
        toProviderId: 'auggie',
      });
    });

    await flipToCollaborator();

    resolveConfirm(true);
    await new Promise((r) => setTimeout(r, 50));

    expect(onModelChange).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(screen.getByRole('button').textContent).toContain('Sonnet 4.6');
  });

  it('role flips to collaborator while a deferred update is queued: streaming end does not flush it', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    withWorkspaceRole('owner');
    twoModelCatalog();
    const props = {
      selectedModel: 'auggie:sonnet4.6',
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      updateGlobalStore: true,
      deferUpdate: true,
      portal: false,
    };
    const { rerender } = render(ModelPicker, { props });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Opus 4\.7/ }));
    await new Promise((r) => setTimeout(r, 0));
    // Deferred choices stay local until the backend accepts them.
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();

    await flipToCollaborator();

    await rerender({ ...props, deferUpdate: false });
    await new Promise((r) => setTimeout(r, 50));

    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('role flips to collaborator while setModel is in flight: reasoning reconciliation does not run', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    withWorkspaceRole('owner');
    twoModelCatalog();
    let resolveSetModel!: (result: { ok: true; data: { success: true } }) => void;
    vi.mocked(agentClient.setModel).mockImplementationOnce(
      () => new Promise((resolve) => (resolveSetModel = resolve)),
    );

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:sonnet4.6',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Opus 4\.7/ }));
    await waitFor(() => {
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledTimes(1);
    });

    await flipToCollaborator();

    resolveSetModel({ ok: true, data: { success: true } });
    await new Promise((r) => setTimeout(r, 50));

    expect(reconcileAgentReasoningEffortMock).not.toHaveBeenCalled();
    expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledTimes(1);
  });
});

describe('ModelPicker legacy Auggie models', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'current';
    mockModelState.availableModels = [{ value: 'current', label: 'Current model' }];
    mockModelState.availableModelsProviderId = 'auggie';
    mockModelState.loadError = null;
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [
        { value: 'current', label: 'Current model' },
        { value: 'legacy-opus', label: 'Opus 4.1', isLegacyModel: true },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('keeps current models visible and toggles the collapsed legacy subgroup', async () => {
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: { selectedModel: 'current', onModelChange, portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Current model/ })).toBeTruthy();
    const legacyToggle = await screen.findByRole('button', { name: 'Toggle legacy models' });
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('option', { name: /Opus 4.1/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Refresh Legacy models/ })).toBeNull();

    await fireEvent.click(legacyToggle);
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('true');
    const legacyOption = await screen.findByRole('option', { name: /Opus 4.1/ });
    await fireEvent.click(legacyOption);
    expect(onModelChange).toHaveBeenCalledWith('legacy-opus', {
      providerId: 'auggie',
      modelId: 'legacy-opus',
    });
  });

  it('supports keyboard expand and collapse on the legacy subgroup header', async () => {
    render(ModelPicker, { props: { selectedModel: 'current', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    const legacyToggle = await screen.findByRole('button', { name: 'Toggle legacy models' });
    await fireEvent.keyDown(legacyToggle, { key: 'Enter' });
    await waitFor(() => expect(legacyToggle.getAttribute('aria-expanded')).toBe('true'));
    expect(await screen.findByRole('option', { name: /Opus 4.1/ })).toBeTruthy();

    await fireEvent.keyDown(legacyToggle, { key: ' ' });
    await waitFor(() => expect(legacyToggle.getAttribute('aria-expanded')).toBe('false'));
    await waitFor(() => expect(screen.queryByRole('option', { name: /Opus 4.1/ })).toBeNull());
  });

  it('reveals matching legacy models during search and restores collapse when cleared', async () => {
    render(ModelPicker, { props: { selectedModel: 'current', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    const legacyToggle = await screen.findByRole('button', { name: 'Toggle legacy models' });
    const search = screen.getByRole('searchbox', { name: 'Search models...' });
    expect(screen.queryByRole('option', { name: /Opus 4.1/ })).toBeNull();

    await fireEvent.input(search, { target: { value: 'Legacy' } });
    expect(await screen.findByRole('option', { name: /Opus 4.1/ })).toBeTruthy();
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('true');
    expect(legacyToggle.getAttribute('aria-disabled')).toBe('true');
    expect(legacyToggle.hasAttribute('disabled')).toBe(false);
    await fireEvent.click(legacyToggle);

    await fireEvent.input(search, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /Opus 4.1/ })).toBeNull());
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('option', { name: /Current model/ })).toBeTruthy();
  });

  it('shows the legacy subgroup when every Auggie model is legacy', async () => {
    mockModelState.selectedModel = 'legacy-opus';
    mockModelState.availableModels = [];
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'legacy-opus', label: 'Opus 4.1', isLegacyModel: true }],
    });
    render(ModelPicker, { props: { selectedModel: 'legacy-opus', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Opus 4.1/ })).toBeTruthy();
    const legacyToggle = screen.getByRole('button', { name: 'Toggle legacy models' });
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('true');
    expect(legacyToggle.getAttribute('aria-disabled')).toBe('true');
    expect(legacyToggle.hasAttribute('disabled')).toBe(false);
  });

  it('restores an expanded subgroup after search clears', async () => {
    render(ModelPicker, { props: { selectedModel: 'current', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    const legacyToggle = await screen.findByRole('button', { name: 'Toggle legacy models' });
    const search = screen.getByRole('searchbox', { name: 'Search models...' });
    await fireEvent.click(legacyToggle);
    expect(legacyToggle.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.input(search, { target: { value: 'Opus' } });
    expect(legacyToggle.getAttribute('aria-disabled')).toBe('true');
    expect(legacyToggle.hasAttribute('disabled')).toBe(false);
    await fireEvent.input(search, { target: { value: '' } });

    expect(legacyToggle.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByRole('option', { name: /Opus 4.1/ })).toBeTruthy();
  });
});

describe('ModelPicker default pseudo-row filtering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'auggie:sonnet';
    mockModelState.availableModels = [];
    mockModelState.availableModelsProviderId = 'auggie';
    mockModelState.loadError = null;
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('never lists a default pseudo-row still served by an older daemon', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [
        { value: 'auggie:default', label: 'Default (recommended)' },
        { value: 'auggie:sonnet', label: 'Sonnet 4.6' },
        { value: 'auggie:opus', label: 'Opus 4.5' },
      ],
    });
    render(ModelPicker, { props: { selectedModel: 'auggie:sonnet', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Sonnet 4.6/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Opus 4.5/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Default \(recommended\)/ })).toBeNull();
  });

  it('cannot surface the default pseudo-row through search', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [
        { value: 'auggie:default', label: 'Default (recommended)' },
        { value: 'auggie:sonnet', label: 'Sonnet 4.6' },
      ],
    });
    render(ModelPicker, { props: { selectedModel: 'auggie:sonnet', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('option', { name: /Sonnet 4.6/ });
    const search = screen.getByRole('searchbox', { name: 'Search models...' });
    await fireEvent.input(search, { target: { value: 'Default' } });

    await waitFor(() =>
      expect(screen.queryByRole('option', { name: /Default \(recommended\)/ })).toBeNull(),
    );
  });

  it('keeps the default pseudo-row when it is the only row for the provider (D1)', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'auggie:default', label: 'Default (recommended)' }],
    });
    render(ModelPicker, { props: { selectedModel: 'auggie:default', portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Default \(recommended\)/ })).toBeTruthy();
  });
});

describe('ModelPicker combined reasoning mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'codex:gpt-5.6-sol';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      {
        value: 'codex:gpt-5.6-sol',
        label: 'GPT-5.6-Sol',
        description: 'Codex model',
        effortLevels: ['low', 'medium', 'high', 'max'],
      },
    ];
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [
        {
          value: 'codex:gpt-5.6-sol',
          label: 'GPT-5.6-Sol',
          description: 'Codex model',
          effortLevels: ['low', 'medium', 'high', 'max'],
        },
      ],
    });
    enabledProviderIds$.set(['codex']);
    activeProviderId$.set('codex');
    reasoningEffort$.set('medium');
    agentModelEffortLevels$.set(undefined);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  const effortTrigger = () => screen.getByTestId('effort-picker-trigger');

  async function openEffortSelect() {
    await fireEvent.click(effortTrigger());
    const listboxes = await screen.findAllByRole('listbox');
    return listboxes[listboxes.length - 1];
  }

  async function selectEffort(listbox: HTMLElement, name: string) {
    await fireEvent.pointerUp(within(listbox).getByRole('option', { name }), {
      pointerType: 'mouse',
    });
  }

  it('previews compatible shared effort while keeping Auto and independent model inheritance', async () => {
    const onReasoningChange = vi.fn();
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: {
        defaultModelId: 'codex:gpt-5.6-sol',
        showDefaultOption: true,
        showReasoning: true,
        reasoningEffort: null,
        defaultReasoningEffort: 'medium',
        onReasoningChange,
        onModelChange,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('effort-picker-trigger');
    const listbox = await openEffortSelect();
    expect(
      within(listbox)
        .getByRole('option', { name: 'Default (Medium)' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    await selectEffort(listbox, 'High');
    await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith('high'));
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('does not present incompatible shared effort as applied', async () => {
    const onReasoningChange = vi.fn();
    render(ModelPicker, {
      props: {
        defaultModelId: 'codex:gpt-5.6-sol',
        showDefaultOption: true,
        showReasoning: true,
        defaultReasoningEffort: 'xhigh',
        onReasoningChange,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    await screen.findByTestId('effort-picker-trigger');
    const listbox = await openEffortSelect();
    expect(
      within(listbox).getByRole('option', { name: 'Auto' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(within(listbox).queryByRole('option', { name: /Extra high/ })).toBeNull();
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  const triggerBranches: Array<{
    name: string;
    props: { size?: 'xs'; isLocked?: boolean };
  }> = [
    { name: 'regular', props: {} },
    { name: 'xs', props: { size: 'xs' } },
    { name: 'locked', props: { isLocked: true } },
    { name: 'locked xs', props: { isLocked: true, size: 'xs' } },
  ];

  it.each(triggerBranches)(
    'renders Auto, Off, and explicit effort gauges in the $name trigger',
    async ({ props }) => {
      const levels = ['none', 'low', 'medium', 'high'];
      const cases: Array<{
        effort: string | null;
        label: string;
        gaugeValue: number | null;
      }> = [
        { effort: null, label: 'Auto', gaugeValue: -1 },
        { effort: 'none', label: 'Off', gaugeValue: null },
        { effort: 'low', label: 'Low', gaugeValue: 1 },
        { effort: 'medium', label: 'Medium', gaugeValue: 2 },
        { effort: 'high', label: 'High', gaugeValue: 3 },
      ];

      for (const { effort, label, gaugeValue } of cases) {
        reasoningEffort$.set(effort);
        agentModelEffortLevels$.set(levels);
        render(ModelPicker, {
          props: {
            selectedModel: 'codex:gpt-5.6-sol',
            agentId: 'agent-1',
            workspaceId: 'ws-1',
            showReasoning: true,
            portal: false,
            ...props,
          },
        });

        const accessibleLabel = `GPT-5.6-Sol · ${label}`;
        const trigger = await waitFor(() => screen.getByRole('button', { name: accessibleLabel }));

        const gauge = screen.queryByTestId('model-reasoning-effort-gauge');
        if (gaugeValue === null) {
          expect(gauge).toBeNull();
        } else {
          expect(gauge?.dataset.gaugeValue).toBe(String(gaugeValue));
          expect(gauge?.dataset.gaugeSize).toBe('compact');
          expect(gauge?.dataset.gaugeCentered).toBe(String(effort === null));
          expect(gauge?.getAttribute('aria-hidden')).toBe('true');
        }

        expect(screen.queryByTestId('model-reasoning-strength')).toBeNull();
        expect(trigger.textContent).not.toContain(label);
        expect(applyReasoningEffortMock).not.toHaveBeenCalled();

        cleanup();
        document.body.innerHTML = '';
      }
    },
  );

  it.each([
    ['codex', 'claude-code', 'explicit'],
    ['claude-code', 'codex', 'explicit'],
    ['codex', 'claude-code', 'inherited'],
    ['claude-code', 'codex', 'inherited'],
    ['codex', 'claude-code', 'legacy'],
  ])('resolves %s reasoning with global %s for a %s selection', async (provider, global, mode) => {
    // Real models.list rows have bare IDs, including IDs shared by providers.
    const { wireModelsToProviderModels } = await import('$shared/models/wire-model-info');
    const levels = provider === 'codex' ? ['low', 'xhigh'] : ['low', 'high'];
    mockModelState.defaultProviderId = global;
    enabledProviderIds$.set([global, provider]);
    activeProviderId$.set(global);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models: wireModelsToProviderModels({
        providerId,
        models: [
          {
            id: 'shared-model',
            name: `${providerId} model`,
            effortLevels: providerId === provider ? levels : ['medium'],
          },
        ],
      }),
    }));
    const onReasoningChange = vi.fn(() => true);
    const selected = `${provider}:shared-model${mode === 'legacy' ? '/xhigh' : ''}`;
    render(ModelPicker, {
      props: {
        selectedModel: mode === 'inherited' ? undefined : selected,
        defaultModelId: mode === 'inherited' ? selected : undefined,
        showDefaultOption: true,
        showReasoning: true,
        onReasoningChange,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(
      await screen.findByRole('tab', { name: provider === 'codex' ? /Codex/ : /Claude Code/ }),
    );
    await screen.findByRole('option', { name: new RegExp(`${provider} model`) });
    const effort = await screen.findByTestId('effort-picker-trigger');
    expect((effort as HTMLButtonElement).disabled).toBe(false);
    const listbox = await openEffortSelect();
    expect(within(listbox).queryByRole('option', { name: 'Medium', exact: true })).toBeNull();
    await selectEffort(listbox, provider === 'codex' ? 'Extra high' : 'High');
    await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith(levels[1]));
  });

  it.each(['pointer', 'keyboard', 'modal'])(
    'keeps reasoning usable after a %s model pick',
    async (interaction) => {
      const models = [
        { value: 'codex:first', label: 'First model', effortLevels: ['low', 'high'] },
        { value: 'codex:second', label: 'Second model', effortLevels: ['medium', 'max'] },
      ];
      vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models });
      const onModelChange = vi.fn();
      const onReasoningChange = vi.fn(() => true);
      render(ModelPicker, {
        props: {
          selectedModel: 'codex:first',
          showReasoning: true,
          onModelChange,
          onReasoningChange,
          portal: false,
          modalAware: interaction === 'modal',
        },
      });
      const trigger = screen.getByRole('button');
      await fireEvent.click(trigger);
      const option = await screen.findByRole('option', { name: 'Second model' });
      if (interaction === 'keyboard') {
        const search = screen.getByRole('searchbox');
        await fireEvent.input(search, { target: { value: 'Second' } });
        await fireEvent.keyDown(search, { key: 'Enter' });
      } else {
        await fireEvent.click(option);
      }
      await waitFor(() =>
        expect(onModelChange).toHaveBeenCalledWith('codex:second', {
          providerId: 'codex',
          modelId: 'second',
        }),
      );
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      await selectEffort(await openEffortSelect(), 'Max');
      await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith('max'));
      await fireEvent.keyDown(effortTrigger(), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    },
  );

  it('hides the reasoning footer when the selected model has no effort levels', async () => {
    const models = [{ value: 'no-effort', label: 'No effort model' }];
    mockModelState.availableModels = models;
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models });

    render(ModelPicker, {
      props: {
        selectedModel: 'no-effort',
        portal: false,
        showReasoning: true,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(screen.queryByTestId('model-reasoning-section')).toBeNull();
  });

  it('shows a compact reasoning select and replaces the current strength with a gauge', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() => expect(trigger.textContent).toContain('GPT-5.6-Sol'));
    await waitFor(() => expect(screen.getByLabelText('GPT-5.6-Sol · Medium')).toBeTruthy());
    expect(trigger.textContent).not.toContain('Medium');
    expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeValue).toBe('1');
    expect(screen.queryByTestId('effort-gauge')).toBeNull();

    await fireEvent.click(trigger);

    const listbox = screen.getByRole('listbox');
    const popover = listbox.closest('[data-slot="dropdown-content"]') as HTMLElement;
    expect(popover).toBeTruthy();
    expect(popover.contains(screen.getByRole('searchbox', { name: 'Search models...' }))).toBe(
      true,
    );
    const modelOption = await screen.findByRole('option', { name: /GPT-5\.6-Sol/ });
    expect(modelOption.textContent).toContain('Codex model');
    expect(modelOption.textContent).not.toContain('Effort:');
    expect(modelOption.textContent).not.toContain('low · medium · high · max');
    expect(screen.getByTestId('model-reasoning-section')).toBeTruthy();
    const selectTrigger = effortTrigger() as HTMLButtonElement;
    expect(selectTrigger.disabled).toBe(false);
    expect(selectTrigger.textContent?.trim()).toBe('Medium');
    expect(selectTrigger.className).toContain('text-xs');
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('effort-gauge')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();

    const effortListbox = await openEffortSelect();
    expect(within(effortListbox).getAllByRole('option')).toHaveLength(5);
    expect(within(effortListbox).getByRole('option', { name: 'Auto' })).toBeTruthy();
    expect(screen.queryByTestId('effort-slider-tick')).toBeNull();
    expect(applyReasoningEffortMock).not.toHaveBeenCalled();
  });

  it('renders expanded Codex effort rows as one base model option', async () => {
    const expandedModels = [
      {
        value: 'codex:gpt-5.6-sol[low]',
        label: 'GPT-5.6-Sol',
        description: 'Low reasoning effort',
        effortLevels: ['low'],
      },
      {
        value: 'codex:gpt-5.6-sol[medium]',
        label: 'GPT-5.6-Sol',
        description: 'Balanced Codex model',
        effortLevels: ['medium'],
      },
      {
        value: 'codex:gpt-5.6-sol[ultra]',
        label: 'GPT-5.6-Sol (ultra)',
        description: 'Ultra reasoning effort',
        effortLevels: ['ultra'],
      },
    ];
    mockModelState.availableModels = expandedModels;
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: expandedModels });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findAllByRole('option', { name: /GPT-5\.6-Sol/ })).toHaveLength(1);
    expect((effortTrigger() as HTMLButtonElement).disabled).toBe(false);
  });

  it('can change the selected model effort while search hides that model', async () => {
    const onReasoningChange = vi.fn(() => true);
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        reasoningEffort: 'medium',
        onReasoningChange,
        onModelChange,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('option', { name: /GPT-5\.6-Sol/ });
    const search = screen.getByRole('searchbox');
    await fireEvent.input(search, { target: { value: 'not a model' } });
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await selectEffort(await openEffortSelect(), 'High');
    await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith('high'));
    expect(onModelChange).not.toHaveBeenCalled();
    expect(applyReasoningEffortMock).not.toHaveBeenCalled();
    expect((search as HTMLInputElement).value).toBe('not a model');
  });

  it('uses applyReasoningEffort when a reasoning level is selected', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect((effortTrigger() as HTMLButtonElement).disabled).toBe(false));
    const effortListbox = await openEffortSelect();
    await selectEffort(effortListbox, 'High');

    await waitFor(() => {
      expect(applyReasoningEffortMock).toHaveBeenCalledWith('agent-1', 'ws-1', 'high', 'medium', {
        canMutate: expect.any(Function),
        canSend: expect.any(Function),
      });
    });
  });

  it('uses controlled reasoning without requiring an agent session', async () => {
    const onReasoningChange = vi.fn(async () => true);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        reasoningEffort: 'high',
        onReasoningChange,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() => expect(screen.getByLabelText('GPT-5.6-Sol · High')).toBeTruthy());
    expect(trigger.textContent).not.toContain('High');
    expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeValue).toBe('2');
    expect(screen.queryByTestId('effort-gauge')).toBeNull();

    await fireEvent.click(trigger);
    expect((effortTrigger() as HTMLButtonElement).disabled).toBe(false);
    const effortListbox = await openEffortSelect();
    await selectEffort(effortListbox, 'Max');

    await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith('max'));
    expect(applyReasoningEffortMock).not.toHaveBeenCalled();
  });

  it('ignores a second effort commit while the first is in flight without disabling the trigger', async () => {
    let resolveChange!: (applied: boolean) => void;
    const onReasoningChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveChange = resolve;
        }),
    );

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        reasoningEffort: 'medium',
        onReasoningChange,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const selectTrigger = (await screen.findByTestId('effort-picker-trigger')) as HTMLButtonElement;
    await waitFor(() => expect(selectTrigger.disabled).toBe(false));
    await selectEffort(await openEffortSelect(), 'High');
    await waitFor(() => expect(onReasoningChange).toHaveBeenCalledWith('high'));

    // The in-flight window is announced, not enforced through the HTML
    // `disabled` attribute, so the focused trigger keeps focus (intent#4159).
    await waitFor(() => expect(selectTrigger.getAttribute('aria-busy')).toBe('true'));
    expect(selectTrigger.disabled).toBe(false);

    await selectEffort(await openEffortSelect(), 'Max');
    await waitFor(() => expect(selectTrigger.textContent?.trim()).toBe('Medium'));
    expect(onReasoningChange).toHaveBeenCalledTimes(1);

    resolveChange(true);
    await waitFor(() => expect(selectTrigger.hasAttribute('aria-busy')).toBe(false));
    expect(onReasoningChange).toHaveBeenCalledTimes(1);
  });

  it('labels an unsupported controlled effort without mutating it or inventing an option', async () => {
    const onReasoningChange = vi.fn();
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        reasoningEffort: 'xhigh',
        onReasoningChange,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() =>
      expect(screen.getByLabelText('GPT-5.6-Sol · Extra high (unavailable)')).toBeTruthy(),
    );
    expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeCentered).toBe('true');

    await fireEvent.click(trigger);
    await waitFor(() => expect((effortTrigger() as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('effort-gauge')).toBeNull();
    expect(trigger.textContent).not.toContain('Auto');
    expect(trigger.textContent).not.toContain('Default');
    expect(effortTrigger().textContent).toContain('unavailable');
    const effortListbox = await openEffortSelect();
    expect(within(effortListbox).getByRole('option', { name: 'Auto' })).toBeTruthy();
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it('keeps Auto null through effort picks and unsupported-model transitions', async () => {
    const levels = ['none', 'low', 'medium', 'high'];
    const models = [
      { value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', effortLevels: levels },
      { value: 'codex:fast', label: 'Fast model' },
    ];
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models });
    const onReasoningChange = vi.fn<(effort: string | null) => boolean>(() => true);
    const onModelChange = vi.fn();
    const view = render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        reasoningEffort: null,
        onReasoningChange,
        onModelChange,
        portal: false,
      },
    });
    const trigger = await screen.findByRole('button', { name: 'GPT-5.6-Sol · Auto' });
    await fireEvent.click(trigger);
    await screen.findByRole('option', { name: 'Fast model' });
    await selectEffort(await openEffortSelect(), 'Auto');
    expect(onReasoningChange).not.toHaveBeenCalled();

    for (const [label, value] of [
      ['High', 'high'],
      ['Auto', null],
      ['Off', 'none'],
      ['Auto', null],
    ] as const) {
      await selectEffort(await openEffortSelect(), label);
      await waitFor(() => expect(onReasoningChange).toHaveBeenLastCalledWith(value));
      await view.rerender({ reasoningEffort: onReasoningChange.mock.calls.at(-1)![0] });
      await waitFor(() => expect(screen.getByLabelText(`GPT-5.6-Sol · ${label}`)).toBeTruthy());
      const gauge = screen.queryByTestId('model-reasoning-effort-gauge');
      if (value === 'none') expect(gauge).toBeNull();
      else expect(gauge?.dataset.gaugeCentered).toBe(String(value === null));
    }
    expect(onReasoningChange.mock.calls).toEqual([['high'], [null], ['none'], [null]]);
    expect(onModelChange).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('option', { name: 'Fast model' }));
    await waitFor(() =>
      expect(onModelChange).toHaveBeenCalledExactlyOnceWith('codex:fast', {
        providerId: 'codex',
        modelId: 'fast',
      }),
    );
    expect(screen.queryByTestId('model-reasoning-effort-gauge')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByTestId('model-reasoning-section')).toBeNull();
    await fireEvent.click(screen.getByRole('option', { name: /GPT-5\.6-Sol/ }));
    await waitFor(() =>
      expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeCentered).toBe('true'),
    );
    expect(onModelChange.mock.calls).toEqual([
      ['codex:fast', { providerId: 'codex', modelId: 'fast' }],
      ['codex:gpt-5.6-sol', { providerId: 'codex', modelId: 'gpt-5.6-sol' }],
    ]);
    expect(onReasoningChange.mock.calls).toEqual([['high'], [null], ['none'], [null]]);
    expect(applyReasoningEffortMock).not.toHaveBeenCalled();
  });

  it('focuses search through the exported keyboard-shortcut entry point and resets on reopen', async () => {
    const { component } = render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        portal: false,
      },
    });
    component.open();
    const search = await screen.findByRole('searchbox');
    await waitFor(() => expect(document.activeElement).toBe(search));
    await fireEvent.input(search, { target: { value: 'missing fixture model' } });
    expect(screen.queryByRole('option')).toBeNull();
    await fireEvent.keyDown(search, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    component.open();
    const reopenedSearch = await screen.findByRole('searchbox');
    await waitFor(() => expect(document.activeElement).toBe(reopenedSearch));
    expect((reopenedSearch as HTMLInputElement).value).toBe('');
    expect(await screen.findByRole('option', { name: /GPT-5\.6-Sol/ })).toBeTruthy();
  });

  it('lets the canonical select own keyboard navigation, focus, and Escape', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const selectTrigger = (await screen.findByTestId('effort-picker-trigger')) as HTMLButtonElement;
    await waitFor(() => expect(selectTrigger.disabled).toBe(false));
    selectTrigger.focus();
    await fireEvent.keyDown(selectTrigger, { key: 'Enter' });
    const listboxes = screen.getAllByRole('listbox');
    expect(listboxes).toHaveLength(2);

    await fireEvent.keyDown(selectTrigger, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(1);
      expect(selectTrigger.getAttribute('aria-expanded')).toBe('false');
    });
    expect(document.activeElement).toBe(selectTrigger);

    await fireEvent.keyDown(selectTrigger, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('closes the open menu when the trigger is clicked again', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();

    await fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it.each([false, true])(
    'browses one provider with live arrow-key focus (reasoning=%s)',
    async (showReasoning) => {
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
        models:
          providerId === 'codex'
            ? [{ value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', description: 'Codex model' }]
            : [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Auggie model' }],
      }));
      enabledProviderIds$.set(['auggie', 'codex']);

      render(ModelPicker, {
        props: {
          selectedModel: 'codex:gpt-5.6-sol',
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          showReasoning,
          portal: false,
        },
      });

      await waitFor(() => {
        expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie', {
          workspaceId: 'ws-1',
        });
        expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
          workspaceId: 'ws-1',
        });
      });
      await fireEvent.click(screen.getByRole('button'));

      const codexTab = screen.getByRole('tab', { name: /Codex/ });
      const providerTabs = screen.getByTestId('model-provider-tabs');
      expect(within(providerTabs).getAllByRole('tab')).toHaveLength(2);
      expect(providerTabs.getAttribute('aria-orientation')).toBe('vertical');
      expect(codexTab.getAttribute('aria-selected')).toBe('true');
      expect(await screen.findByRole('option', { name: /GPT-5\.6-Sol/ })).toBeTruthy();
      expect(screen.queryByRole('option', { name: /GPT 5\.4/ })).toBeNull();

      await fireEvent.keyDown(codexTab, { key: 'ArrowLeft' });

      const auggieTab = screen.getByRole('tab', { name: /Auggie/ });
      expect(auggieTab.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(auggieTab);
      expect(await screen.findByRole('option', { name: /GPT 5\.4/ })).toBeTruthy();
      await waitFor(() =>
        expect(screen.queryByRole('option', { name: /GPT-5\.6-Sol/ })).toBeNull(),
      );
      await fireEvent.keyDown(auggieTab, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(codexTab);
      expect(codexTab.getAttribute('aria-selected')).toBe('true');
      await fireEvent.keyDown(codexTab, { key: 'Home' });
      expect(document.activeElement).toBe(auggieTab);
      await fireEvent.keyDown(auggieTab, { key: 'End' });
      expect(document.activeElement).toBe(codexTab);
      await fireEvent.keyDown(codexTab, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(auggieTab);
    },
  );

  it('opens provider settings from the control after the provider tabs', async () => {
    const { navigateToSettings } = await import('$lib/utils/workspace-navigation');
    vi.mocked(navigateToSettings).mockResolvedValue(undefined);
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const settingsButton = screen.getByTestId('model-provider-settings-button');
    expect(settingsButton).toBeTruthy();

    await fireEvent.click(settingsButton);

    expect(vi.mocked(navigateToSettings)).toHaveBeenCalledWith({
      tab: 'accounts',
      hash: 'providers',
    });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('keeps a new workspace refresh pending when the old workspace reply arrives', async () => {
    type Result = { models: { value: string; label: string }[] };
    const releases: Record<string, (result: Result) => void> = {};
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      async (_provider, options) => {
        const origin = options?.workspaceId ?? 'direct';
        if (options?.forceRefresh)
          return new Promise<Result>((resolve) => {
            releases[origin] = resolve;
          });
        return { models: [{ value: 'codex:gpt-5.6-sol', label: `Catalog ${origin}` }] };
      },
    );
    const props = {
      selectedModel: 'codex:gpt-5.6-sol',
      providerId: 'codex',
      workspaceId: 'A',
      portal: false,
    };
    const { rerender } = render(ModelPicker, { props });
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Catalog A/ })).toBeTruthy();
    expect(
      vi
        .mocked(getModelsForProviderForLoadingState)
        .mock.calls.filter(([id, options]) => id === 'codex' && !options?.forceRefresh),
    ).toHaveLength(1);
    await fireEvent.click(screen.getByTestId('model-provider-refresh-button'));
    await waitFor(() => expect(releases.A).toBeDefined());
    await rerender({ ...props, workspaceId: 'B' });
    expect(await screen.findByRole('option', { name: /Catalog B/ })).toBeTruthy();
    await fireEvent.click(screen.getByTestId('model-provider-refresh-button'));
    await waitFor(() => expect(releases.B).toBeDefined());
    releases.A({ models: [{ value: 'codex:gpt-5.6-sol', label: 'Stale A' }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId('model-provider-refresh-button').getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(screen.queryByRole('option', { name: /Stale A/ })).toBeNull();
    releases.B({ models: [{ value: 'codex:gpt-5.6-sol', label: 'Fresh B' }] });
    expect(await screen.findByRole('option', { name: /Fresh B/ })).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByTestId('model-provider-refresh-button').getAttribute('aria-busy'),
      ).not.toBe('true'),
    );
  });

  it('force-refreshes and replaces the active provider list from the tab row', async () => {
    let resolveRefresh!: (result: {
      models: { value: string; label: string; description: string }[];
    }) => void;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      async (providerId, options) => {
        if (providerId === 'codex' && options?.forceRefresh) {
          return new Promise((resolve) => {
            resolveRefresh = resolve;
          });
        }
        return {
          models:
            providerId === 'codex'
              ? [{ value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', description: 'Codex model' }]
              : [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Auggie model' }],
        };
      },
    );
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5\.6-Sol/ })).toBeTruthy();

    const refreshButton = screen.getByTestId('model-provider-refresh-button');
    vi.mocked(getModelsForProviderForLoadingState).mockClear();
    await fireEvent.click(refreshButton);

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        forceRefresh: true,
        workspaceId: 'ws-1',
      });
    });
    expect(refreshButton.getAttribute('aria-disabled')).toBe('true');
    expect(refreshButton.getAttribute('aria-busy')).toBe('true');
    await fireEvent.click(refreshButton);
    expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledTimes(1);

    resolveRefresh({
      models: [{ value: 'codex:gpt-6-codex', label: 'GPT-6 Codex', description: 'Smarter' }],
    });

    expect(await screen.findByRole('option', { name: /GPT-6 Codex/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('option', { name: /GPT-5\.6-Sol/ })).toBeNull());
    await waitFor(() => expect(refreshButton.hasAttribute('aria-disabled')).toBe(false));
  });

  it('keeps the selected model on refresh failure and permits retry', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      async (providerId, options) => {
        if (options?.forceRefresh) throw new Error('Fixture catalog unavailable');
        return {
          models:
            providerId === 'codex' ? [{ value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol' }] : [],
        };
      },
    );
    enabledProviderIds$.set(['codex']);
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        showReasoning: true,
        onModelChange,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    const row = await screen.findByRole('option', { name: /GPT-5\.6-Sol/ });
    const refresh = screen.getByTestId('model-provider-refresh-button');
    await fireEvent.click(refresh);
    await waitFor(() => expect(refresh.getAttribute('aria-busy')).toBe('false'));
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByText(/Fixture catalog unavailable/).length).toBeGreaterThan(0);
    expect(onModelChange).not.toHaveBeenCalled();
    await fireEvent.click(refresh);
    await waitFor(() =>
      expect(
        vi
          .mocked(getModelsForProviderForLoadingState)
          .mock.calls.filter(([, options]) => options?.forceRefresh),
      ).toHaveLength(2),
    );
  });

  it('keeps a force-refreshed provider ahead of overlapping catalog fetches', async () => {
    mockProviderModelsState.byWorkspaceId = {
      'ws-1': {
        codex: {
          models: [
            { value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', description: 'Cached model' },
          ],
          fetchedAt: new Date().toISOString(),
        },
      },
    };
    let resolveCatalog!: (result: {
      models: { value: string; label: string; description: string }[];
    }) => void;
    let resolveRefresh!: (result: {
      models: { value: string; label: string; description: string }[];
    }) => void;
    const catalogResult = new Promise<{
      models: { value: string; label: string; description: string }[];
    }>((resolve) => {
      resolveCatalog = resolve;
    });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      async (providerId, options) => {
        if (providerId === 'codex') {
          if (options?.forceRefresh) {
            return new Promise((resolve) => {
              resolveRefresh = resolve;
            });
          }
          return catalogResult;
        }
        return { models: [] };
      },
    );
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    // Cached membership does not revalidate itself; explicitly read before
    // forcing refresh to exercise overlapping catalog requests.
    mockAppStore.dispatch(providerModelsRequested('codex', 'background', 'ws-1'));
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5\.6-Sol/ })).toBeTruthy();

    await fireEvent.click(screen.getByTestId('model-provider-refresh-button'));
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        forceRefresh: true,
        workspaceId: 'ws-1',
      });
    });

    enabledProviderIds$.set(['auggie', 'codex', 'claude-code']);
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('claude-code', {
        workspaceId: 'ws-1',
      });
    });
    expect(
      vi
        .mocked(getModelsForProviderForLoadingState)
        .mock.calls.filter(
          ([providerId, options]) => providerId === 'codex' && !options?.forceRefresh,
        ),
    ).toHaveLength(1);

    resolveRefresh({
      models: [{ value: 'codex:gpt-6-codex', label: 'GPT-6 Codex', description: 'Forced' }],
    });
    expect(await screen.findByRole('option', { name: /GPT-6 Codex/ })).toBeTruthy();

    resolveCatalog({
      models: [{ value: 'codex:catalog-model', label: 'Catalog Refetch', description: 'Stale' }],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByRole('option', { name: /GPT-6 Codex/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Catalog Refetch/ })).toBeNull();
    const codexCacheWrites = mockSvelteDispatch.mock.calls.filter(
      ([action]) =>
        action?.type === 'providerModels/providerModelsLoaded' &&
        (action.payload as [string, unknown])[0] === 'codex',
    );
    expect(codexCacheWrites).toHaveLength(1);
    expect(
      (codexCacheWrites[0][0].payload as [string, { models: { value: string }[] }])[1].models,
    ).toEqual([{ value: 'codex:gpt-6-codex', label: 'GPT-6 Codex', description: 'Forced' }]);
  });

  it('uses session effort levels when the selected catalog model has no levels', async () => {
    agentModelEffortLevels$.set(['low', 'medium', 'high']);
    mockModelState.availableModels = [
      { value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', description: 'Codex model' },
    ];
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'codex:gpt-5.6-sol', label: 'GPT-5.6-Sol', description: 'Codex model' }],
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() => expect(trigger.textContent).toContain('GPT-5.6-Sol'));
    expect(trigger.textContent).not.toContain('Medium');
    expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeValue).toBe('1');

    await fireEvent.click(trigger);
    expect(await screen.findByTestId('model-reasoning-section')).toBeTruthy();
    const selectTrigger = effortTrigger() as HTMLButtonElement;
    expect(selectTrigger.disabled).toBe(false);
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('false');

    const effortListbox = await openEffortSelect();
    expect(within(effortListbox).getAllByRole('option')).toHaveLength(4);
  });

  it('shows Auto for the provider-default state without guessing a concrete strength', async () => {
    reasoningEffort$.set(null);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() => expect(trigger.textContent).toContain('GPT-5.6-Sol'));
    await waitFor(() => expect(screen.getByLabelText('GPT-5.6-Sol · Auto')).toBeTruthy());
    expect(trigger.textContent).not.toContain('Auto');
    expect(screen.getByTestId('model-reasoning-effort-gauge').dataset.gaugeCentered).toBe('true');
    expect(trigger.textContent).not.toContain('Default');
    expect(screen.queryByTestId('effort-gauge')).toBeNull();

    await fireEvent.click(trigger);
    const selectTrigger = effortTrigger() as HTMLButtonElement;
    await waitFor(() => expect(selectTrigger.disabled).toBe(false));
    expect(selectTrigger.textContent?.trim()).toBe('Auto');
    expect(selectTrigger.className).toContain('text-xs');
    expect(screen.queryByTestId('effort-gauge')).toBeNull();
  });

  it('shows explicit none as Off in the composer, accessibility label, and select', async () => {
    reasoningEffort$.set('none');
    agentModelEffortLevels$.set(['none', 'low', 'ultra']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5.6-sol',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    const trigger = screen.getByRole('button');
    await waitFor(() => screen.getByLabelText('GPT-5.6-Sol · Off'));
    expect(trigger.textContent).not.toContain('Off');
    expect(screen.queryByTestId('model-reasoning-strength')).toBeNull();
    expect(screen.queryByTestId('model-reasoning-effort-gauge')).toBeNull();

    await fireEvent.click(trigger);
    const selectTrigger = await screen.findByTestId('effort-picker-trigger');
    expect(selectTrigger.textContent?.trim()).toBe('Off');
    expect(selectTrigger.getAttribute('aria-label')).toContain('Off');
    const gauge = screen.getByTestId('effort-gauge');
    expect(screen.getByTestId('model-reasoning-section').contains(gauge)).toBe(true);
    expect(gauge.dataset.gaugeValue).toBe('0');
    const listbox = await openEffortSelect();
    expect(
      within(listbox)
        .getAllByRole('option')
        .map((option) => option.textContent?.replace('✓', '').trim()),
    ).toEqual(['Auto', 'Off', 'Low', 'ultra']);
    expect(applyReasoningEffortMock).not.toHaveBeenCalled();
    await selectEffort(listbox, 'Auto');
    expect(screen.queryByTestId('effort-gauge')).toBeNull();

    await waitFor(() => {
      expect(applyReasoningEffortMock).toHaveBeenCalledWith('agent-1', 'ws-1', null, 'none', {
        canMutate: expect.any(Function),
        canSend: expect.any(Function),
      });
    });
  });
});

describe('ModelPicker multi-provider mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' },
    ];
    providerWarnings$.set({});
    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'model-1', label: 'Model 1', description: 'A model' },
    ]);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models: await vi.mocked(getModelsForProvider)(providerId),
    }));
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('fetches models for all enabled providers on mount', async () => {
    enabledProviderIds$.set(['auggie', 'claude-code']);

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
      },
    });

    // Wait for the debounced $effect to fire the fetches.
    await waitFor(() => {
      expect(getModelsForProvider).toHaveBeenCalledWith('auggie');
      expect(getModelsForProvider).toHaveBeenCalledWith('claude-code');
    });
  });

  it('cancels the debounced provider fetch when unmounted', async () => {
    vi.useFakeTimers();
    try {
      const view = render(ModelPicker, { props: { selectedModel: 'gpt5.4' } });
      await tick();
      view.unmount();
      await vi.advanceTimersByTimeAsync(100);

      expect(getModelsForProviderForLoadingState).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the active provider models while another provider is still loading', async () => {
    let resolveCodex:
      | ((result: { models: { value: string; label: string; description: string }[] }) => void)
      | undefined;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation((providerId) => {
      if (providerId === 'auggie') {
        return Promise.resolve({
          models: [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' }],
        });
      }

      if (providerId === 'codex') {
        return new Promise((resolve) => {
          resolveCodex = resolve;
        });
      }

      return Promise.resolve({ models: [] });
    });
    enabledProviderIds$.set(['auggie', 'codex']);
    activeProviderId$.set('auggie');

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie');
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex');
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /GPT 5\.4/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    expect(screen.getByText('Loading OpenAI Codex models…')).toBeTruthy();
    expect(screen.queryByText('No models available')).toBeNull();

    resolveCodex?.({
      models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
    });

    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
  });

  it('passes forceRefresh: true when the per-group refresh button is clicked', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' }],
    });
    enabledProviderIds$.set(['auggie']);

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const refreshButton = await screen.findByRole('button', {
      name: /Refresh .* models/,
    });

    vi.mocked(getModelsForProviderForLoadingState).mockClear();
    await fireEvent.click(refreshButton);

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie', {
        forceRefresh: true,
      });
    });
  });

  it('retries once per current provider when silent fallback sees unavailable models', async () => {
    const modelsByProvider = {
      auggie: [] as { value: string; label: string; description: string }[],
      codex: [{ value: 'codex:model-1', label: 'Codex Model 1', description: 'A model' }],
    };
    vi.mocked(getModelsForProvider).mockImplementation((providerId) =>
      Promise.resolve(modelsByProvider[providerId as keyof typeof modelsByProvider] ?? []),
    );

    enabledProviderIds$.set(['auggie', 'codex']);

    const { rerender } = render(ModelPicker, {
      props: {
        selectedModel: 'auggie:missing-model',
        silentFallback: true,
      },
    });

    await waitFor(() => {
      expect(
        vi.mocked(getModelsForProvider).mock.calls.filter(([provider]) => provider === 'auggie'),
      ).toHaveLength(2);
    });
    expect(
      vi.mocked(getModelsForProvider).mock.calls.filter(([provider]) => provider === 'codex'),
    ).toHaveLength(1);

    vi.mocked(getModelsForProvider).mockClear();
    modelsByProvider.auggie = [
      { value: 'auggie:model-1', label: 'Auggie Model 1', description: 'A model' },
    ];
    modelsByProvider.codex = [];
    // Only real invalidation, not membership churn, refreshes settled catalogs.
    mockAppStore.dispatch(providerModelsCacheCleared());

    await rerender({
      selectedModel: 'codex:missing-model',
      silentFallback: true,
    });

    await waitFor(() => {
      expect(
        vi.mocked(getModelsForProvider).mock.calls.filter(([provider]) => provider === 'codex'),
      ).toHaveLength(2);
    });
    expect(
      vi.mocked(getModelsForProvider).mock.calls.filter(([provider]) => provider === 'auggie'),
    ).toHaveLength(1);
  });

  it.each(['silentRetry', 'retry'] as const)(
    'keeps a terminal error after a failed silent fallback and recovers via %s',
    async (recoveryMode) => {
      mockModelState.availableModels = [];
      enabledProviderIds$.set(['auggie', 'codex']);
      let rejectSilent!: (reason: Error) => void;
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation((providerId) =>
        providerId !== 'auggie' ||
        vi.mocked(getModelsForProviderForLoadingState).mock.calls.filter(([id]) => id === 'auggie')
          .length === 1
          ? Promise.reject(new Error('background catalog unavailable'))
          : new Promise((_resolve, reject) => {
              rejectSilent = reject;
            }),
      );
      const onModelChange = vi.fn();
      render(ModelPicker, {
        props: {
          selectedModel: 'auggie:missing-model',
          silentFallback: true,
          showDefaultOption: true,
          onModelChange,
          portal: false,
        },
      });
      await waitFor(() => expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(3));
      const trigger = screen.getByRole('button');
      await fireEvent.click(trigger);
      let search = screen.getByRole('searchbox', { name: 'Search models...' });
      // The silent attempt must not replace the last actionable error with
      // a loading skeleton or remove the inheritance option while in flight.
      expect(screen.getByRole('option', { name: /Default model/ })).toBeTruthy();
      expect(screen.getByText(/background catalog unavailable/)).toBeTruthy();
      expect(onModelChange).not.toHaveBeenCalled();
      rejectSilent(new Error('silent catalog unavailable'));
      const { notify } = await import('$lib/components/patterns/notify');
      await waitFor(() => expect(notify.warning).toHaveBeenCalledOnce());
      const refresh = screen.getByTestId('model-provider-refresh-button');
      await waitFor(() => expect(refresh.hasAttribute('aria-disabled')).toBe(false));
      expect(screen.queryByRole('option')).toBeNull();
      expect(screen.getByText(/background catalog unavailable/)).toBeTruthy();
      expect(screen.queryByText(/silent catalog unavailable/)).toBeNull();
      // Searching an entirely failed catalog must keep the actionable error,
      // not replace it with generic no-results copy.
      await fireEvent.input(search, { target: { value: 'missing-model' } });
      expect(screen.getByText(/background catalog unavailable/)).toBeTruthy();
      await fireEvent.keyDown(search, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      await fireEvent.click(trigger);
      search = screen.getByRole('searchbox', { name: 'Search models...' });
      await waitFor(() => expect(document.activeElement).toBe(search));
      expect(
        screen.getByTestId('model-provider-refresh-button').hasAttribute('aria-disabled'),
      ).toBe(false);

      const models = [{ value: 'auggie:recovered', label: 'Recovered model' }];
      if (recoveryMode === 'silentRetry') {
        vi.mocked(getModelsForProviderForLoadingState).mockResolvedValueOnce({ models });
        mockAppStore.dispatch(providerModelsRequested('auggie', 'silentRetry'));
      } else {
        vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
          models: providerId === 'auggie' ? models : [],
        }));
        await fireEvent.click(screen.getByTestId('model-provider-refresh-button'));
        await waitFor(() => expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(4));
      }
      await waitFor(() =>
        expect(onModelChange).toHaveBeenCalledWith('auggie:recovered', {
          providerId: 'auggie',
          modelId: 'recovered',
        }),
      );
      await fireEvent.input(search, { target: { value: '' } });
      expect(await screen.findByRole('option', { name: /Recovered model/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(4);
    },
  );

  it('keeps another provider selectable through a failed silent fallback', async () => {
    mockModelState.availableModels = [];
    enabledProviderIds$.set(['auggie', 'codex']);
    let rejectSilent!: (reason: Error) => void;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation((providerId) => {
      if (providerId !== 'auggie')
        return Promise.resolve({ models: [{ value: 'codex:working', label: 'Working model' }] });
      if (
        vi.mocked(getModelsForProviderForLoadingState).mock.calls.filter(([id]) => id === 'auggie')
          .length === 1
      )
        return Promise.reject(new Error('background catalog unavailable'));
      return new Promise((_resolve, reject) => {
        rejectSilent = reject;
      });
    });
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:missing-model',
        silentFallback: true,
        showDefaultOption: true,
        onModelChange,
        portal: false,
      },
    });
    await waitFor(() => expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(3));
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.keyDown(screen.getByRole('tab', { name: /Auggie/ }), { key: 'ArrowDown' });
    const codexTab = screen.getByRole('tab', { name: /Codex/ });
    expect(codexTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(codexTab);
    expect(
      (await screen.findByRole('option', { name: /Working model/ })).getAttribute('aria-disabled'),
    ).not.toBe('true');
    rejectSilent(new Error('silent catalog unavailable'));
    const { notify } = await import('$lib/components/patterns/notify');
    await waitFor(() => expect(notify.warning).toHaveBeenCalledOnce());
    expect(screen.getByRole('option', { name: /Default model/ })).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search models...' });
    await fireEvent.input(search, { target: { value: 'unmatched-model' } });
    expect(await screen.findByText(/No results for/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await fireEvent.input(search, { target: { value: '' } });
    await fireEvent.click(screen.getByRole('option', { name: /Working model/ }));
    expect(onModelChange).toHaveBeenCalledWith('codex:working', {
      providerId: 'codex',
      modelId: 'working',
    });
    expect(vi.mocked(getModelsForProviderForLoadingState).mock.calls).toEqual([
      ['auggie'],
      ['codex'],
      ['auggie'],
    ]);
  });

  it.each([false, true])(
    'waits for every provider to settle before replacing groups and preserves cached success (%s)',
    async (hasCachedModels) => {
      mockModelState.availableModels = [];
      enabledProviderIds$.set(['auggie', 'codex']);
      if (hasCachedModels) {
        mockProviderModelsState.byProviderId = {
          codex: {
            models: [{ value: 'codex:cached', label: 'Cached model' }],
            fetchedAt: new Date().toISOString(),
          },
        };
      }
      let rejectPending!: (reason: Error) => void;
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation((providerId) =>
        providerId === 'auggie'
          ? Promise.reject(new Error('background catalog unavailable'))
          : new Promise((_resolve, reject) => {
              rejectPending = reject;
            }),
      );
      const onModelChange = vi.fn();
      render(ModelPicker, {
        props: { showDefaultOption: true, onModelChange, portal: false },
      });
      // A cached provider is already settled; explicitly refresh it to retain
      // coverage of cached options surviving a pending/failed refresh.
      if (hasCachedModels) mockAppStore.dispatch(providerModelsRequested('codex', 'refresh'));
      await waitFor(() => expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(2));
      await fireEvent.click(screen.getByRole('button'));
      expect(
        await screen.findByRole('option', { name: /background catalog unavailable/ }),
      ).toBeTruthy();
      expect(screen.getByRole('option', { name: /Default model/ })).toBeTruthy();
      // A settled provider can retry independently while another is still loading.
      expect(
        screen.getByTestId('model-provider-refresh-button').hasAttribute('aria-disabled'),
      ).toBe(false);

      rejectPending(new Error('second catalog unavailable'));
      await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
      if (hasCachedModels) {
        await fireEvent.click(await screen.findByRole('option', { name: /Cached model/ }));
        expect(onModelChange).toHaveBeenCalledWith('codex:cached', {
          providerId: 'codex',
          modelId: 'cached',
        });
      } else {
        expect(await screen.findByRole('button', { name: 'Details' })).toBeTruthy();
        expect(screen.queryByRole('option')).toBeNull();
        expect(onModelChange).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['warning', 'error', 'stale'] as const)(
    'shows diagnostic Details and retries only the affected workspace provider after %s',
    async (failure) => {
      const diagnostic = `Codex: adapter exited before reporting models: exit status: 254\nnpm error ENOENT: ${'/Users/clement/.npm/_npx/'.repeat(20)}package.json`;
      const cachedModels = [{ value: 'codex:cached', label: 'Cached Codex model' }];
      const otherModels = [{ value: 'other-model', label: 'Other provider model' }];
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (provider) => {
        if (provider !== 'codex') return { models: otherModels };
        if (failure === 'error') throw new Error(diagnostic);
        return {
          models: failure === 'stale' ? cachedModels : [],
          warning: diagnostic,
          stale: failure === 'stale',
        };
      });
      enabledProviderIds$.set(['auggie', 'codex']);
      render(ModelPicker, {
        props: {
          workspaceId: 'ws-1',
          providerId: 'codex',
          selectedModel: 'codex:cached',
          showDefaultOption: true,
          silentFallback: false,
          portal: false,
        },
      });
      await waitFor(() =>
        expect(getModelsForProviderForLoadingState).toHaveBeenCalledWith('codex', {
          workspaceId: 'ws-1',
        }),
      );
      const trigger = screen.getByRole('button');
      await fireEvent.click(trigger);
      await fireEvent.click(await screen.findByRole('tab', { name: /Codex/ }));
      expect(await screen.findByText(/Codex: Failed to load models/)).toBeTruthy();
      // An adapter crash is not a missing CLI: no install prompt (no warningKind).
      expect(screen.queryByText('Showing default model list.')).toBeNull();
      expect(screen.queryByText(/Install Codex CLI to see all your available models/)).toBeNull();
      await fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
      const dialog = await screen.findByRole('dialog', { name: /Codex/ });
      expect(dialog.textContent).toContain(diagnostic);
      await fireEvent.click(
        within(dialog).getByRole('button', { name: 'Close dialog', exact: true }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await fireEvent.click(trigger);
      await fireEvent.click(await screen.findByRole('tab', { name: /Codex/ }));
      if (failure === 'stale')
        expect(screen.getByRole('option', { name: /Cached Codex model/ })).toBeTruthy();
      vi.mocked(getModelsForProviderForLoadingState).mockClear();
      let rejectRetry!: (error: Error) => void;
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectRetry = reject;
          }),
      );
      const refresh = screen.getByTestId('model-provider-refresh-button');
      await fireEvent.click(refresh);
      await waitFor(() =>
        expect(getModelsForProviderForLoadingState).toHaveBeenCalledExactlyOnceWith('codex', {
          forceRefresh: true,
          workspaceId: 'ws-1',
        }),
      );
      // Only the refresh icon reports the retry; the issue returns once it settles.
      expect(refresh.getAttribute('aria-busy')).toBe('true');
      expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
      rejectRetry(new Error('Still unavailable'));
      expect(await screen.findByRole('button', { name: 'Details' })).toBeTruthy();
      expect(refresh.hasAttribute('aria-disabled')).toBe(false);
      vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: cachedModels });
      await fireEvent.click(refresh);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Details' })).toBeNull());
      expect(await screen.findByRole('option', { name: /Cached Codex model/ })).toBeTruthy();
      expect(
        vi
          .mocked(getModelsForProviderForLoadingState)
          .mock.calls.every(([provider]) => provider === 'codex'),
      ).toBe(true);
    },
  );

  it('keeps working provider models selectable while showing a failed provider warning', async () => {
    vi.mocked(getModelsForProvider).mockImplementation((providerId) => {
      if (providerId === 'codex') {
        return Promise.reject(new Error('Codex: CLI not found'));
      }

      return Promise.resolve([
        { value: 'sonnet4.6', label: 'Sonnet 4.6', description: 'Smart model' },
      ]);
    });
    enabledProviderIds$.set(['auggie', 'codex']);
    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        onModelChange,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProvider)).toHaveBeenCalledWith('codex');
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    expect(screen.getAllByText(/OpenAI Codex: CLI not found/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/developers\.openai\.com\/codex/).length).toBeGreaterThan(0);

    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    await fireEvent.click(screen.getByRole('option', { name: /Sonnet 4\.6/ }));

    expect(onModelChange).toHaveBeenCalledWith('sonnet4.6', {
      providerId: 'auggie',
      modelId: 'sonnet4.6',
    });
  });

  it('surfaces an empty-with-warning provider as a visible disabled row instead of hiding the group', async () => {
    // Client-mapped form of the PROTOCOL §5.30 degraded response
    // `{ models: [], source: 'static', warning }` — the wire request/envelope
    // for that shape is asserted in model-catalog-bridge-seeder.test.ts.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'opencode') {
        return { models: [], warning: 'opencode: opencode binary not found' };
      }
      return { models: [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' }] };
    });
    enabledProviderIds$.set(['auggie', 'opencode']);

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('opencode');
    });

    await fireEvent.click(screen.getByRole('button'));

    // Providers with models are unaffected…
    expect(await screen.findByRole('option', { name: /GPT 5\.4/ })).toBeTruthy();
    // …and browsing the empty provider still exposes its warning row.
    await fireEvent.click(screen.getByRole('tab', { name: /OpenCode/ }));
    expect(screen.getAllByText(/OpenCode binary not found/).length).toBeGreaterThan(0);
  });

  it('shows the Codex default-list notice only inside the open picker on the Codex tab', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
          warning: 'Codex not installed; using static model list',
          warningKind: 'cli-missing',
        };
      }

      return { models: [] };
    });
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });
    // Closed picker: no notice under the trigger.
    expect(screen.queryByText('Showing default model list.')).toBeNull();

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByText('Showing default model list.')).toBeTruthy();
    expect(screen.getByText(/Install Codex CLI to see all your available models/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Setup docs/ }).getAttribute('href')).toBe(
      'https://developers.openai.com/codex/cli#cli-setup',
    );
    // The notice replaces the generic warning row for the same fallback, so
    // the warning is not stated twice; refreshing stays available.
    expect(screen.queryByText(/Codex not installed; using static model list/)).toBeNull();
    expect(screen.getByTestId('model-provider-refresh-button').hasAttribute('aria-disabled')).toBe(
      false,
    );
  });

  it('hides the Codex default-list notice while another provider tab is browsed', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
          warning: 'Codex not installed; using static model list',
          warningKind: 'cli-missing',
        };
      }

      return {
        models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6', description: 'Smart model' }],
      };
    });
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });
    expect(screen.queryByText('Showing default model list.')).toBeNull();

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
    expect(screen.queryByText('Showing default model list.')).toBeNull();

    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    expect(await screen.findByText('Showing default model list.')).toBeTruthy();

    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    await waitFor(() => {
      expect(screen.queryByText('Showing default model list.')).toBeNull();
    });
  });

  it('suppresses the Codex install notice when a stale warning accompanies real models', async () => {
    // PROTOCOL §5.30/§6.7 degraded-but-cached response: the daemon serves the
    // last-known-good list with `stale: true` after a transient probe failure,
    // so the models on screen are real and the install prompt would be wrong.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
          warning: 'probe timed out; serving last known model list',
          stale: true,
        };
      }

      return { models: [] };
    });
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerStaleFlags$)).toEqual({ codex: true });
    });
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(screen.queryByText('Showing default model list.')).toBeNull();
    expect(screen.queryByText(/Install Codex CLI to see all your available models/)).toBeNull();
  });

  it('keeps the Codex install notice in the open picker when the warning arrives with no codex models', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [],
          warning: 'Install codex on the execution host and make it available on PATH, then retry.',
          warningKind: 'cli-missing',
        };
      }

      return { models: [] };
    });
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });
    expect(screen.queryByText('Showing default model list.')).toBeNull();

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Showing default model list.')).toBeTruthy();
    expect(screen.getByText(/Install Codex CLI to see all your available models/)).toBeTruthy();
  });

  it.each([
    [
      'adapter crash',
      'codex: adapter exited before reporting models: exit status: 254',
      undefined,
      /adapter exited before reporting models/,
    ],
    [
      'missing Node.js/npx',
      'Codex requires Node.js with npx to run the pinned codex-acp adapter.',
      'prerequisite-missing',
      /requires Node\.js with npx/,
    ],
    ['unknown kind', 'codex: something new went wrong', 'some-future-kind', /something new/],
  ] as const)(
    'shows the generic warning, not the Codex install notice, for a %s',
    async (_case, warning, warningKind, shown) => {
      vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
        providerId === 'codex'
          ? { models: [], warning, ...(warningKind ? { warningKind } : {}) }
          : { models: [] },
      );
      enabledProviderIds$.set(['codex']);

      render(ModelPicker, {
        props: {
          selectedModel: 'codex:gpt-5-codex',
          variant: 'default',
          portal: false,
        },
      });

      await waitFor(() => {
        expect(get(providerWarnings$)).toHaveProperty('codex');
      });
      await fireEvent.click(screen.getByRole('button'));
      expect((await screen.findAllByText(shown)).length).toBeGreaterThan(0);
      expect(screen.queryByText('Showing default model list.')).toBeNull();
      expect(screen.queryByText(/Install Codex CLI to see all your available models/)).toBeNull();
    },
  );

  it('shows Sign-in required with a Log in action for an auth-required Codex warning', async () => {
    const { providerLoginRequested } =
      await import('$store/renderer/slices/agent-availability/agent-availability-slice');
    const rawWarning =
      'codex: adapter returned an error: JSON-RPC error -32603: Internal error: {"details":"failed to load workspace requirements: cloud config: authentication failed (HTTP 401)"}';
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'codex'
        ? { models: [], warning: rawWarning, warningKind: 'auth-required' }
        : { models: [] },
    );
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });

    await fireEvent.click(screen.getByRole('button'));
    expect((await screen.findAllByText(/Sign-in required/)).length).toBeGreaterThan(0);
    const loginButton = await screen.findByTestId('model-picker-login-button');
    expect(loginButton.textContent).toContain('Log in');

    mockSvelteDispatch.mockClear();
    await fireEvent.click(loginButton);
    expect(mockSvelteDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: providerLoginRequested.type,
        payload: ['codex'],
      }),
    );
  });

  it('re-fetches an empty warning-only catalog when reopened after the 60s negative-cache window', async () => {
    const rawWarning = 'codex: authentication failed (HTTP 401)';
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'codex'
        ? { models: [], warning: rawWarning, warningKind: 'auth-required' }
        : { models: [] },
    );
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });

    // Age the cached empty warning past the daemon's 60s negative-cache window.
    const aged = new Date(Date.now() - 65_000).toISOString();
    mockProviderModelsState.byProviderId = {
      ...mockProviderModelsState.byProviderId,
      codex: {
        ...mockProviderModelsState.byProviderId.codex,
        fetchedAt: aged,
      },
    };
    (mockAppStore as unknown as { emitState: () => void }).emitState();

    mockSvelteDispatch.mockClear();
    await fireEvent.click(screen.getByRole('button'));
    await waitFor(() => {
      expect(mockSvelteDispatch).toHaveBeenCalledWith(
        providerModelsRequested('codex', 'background', undefined),
      );
    });
  });

  it('hides the Log in button when a later transport error overrides a cached auth-required warning', async () => {
    vi.mocked(getModelsForProviderForLoadingState)
      .mockResolvedValueOnce({
        models: [],
        warning: 'codex: authentication failed (HTTP 401)',
        warningKind: 'auth-required',
      })
      .mockRejectedValueOnce(new Error('Daemon unreachable'));
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });

    // Trigger a refresh that fails with a transport error (while old warning remains in cache).
    mockAppStore.dispatch(providerModelsRequested('codex', 'refresh'));
    await waitFor(() => {
      expect(mockProviderModelsState.requests.map.codex?.error).toBe('Daemon unreachable');
    });

    await fireEvent.click(screen.getByRole('button'));
    expect((await screen.findAllByText(/Daemon unreachable/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('model-picker-login-button')).toBeNull();
  });

  it('keeps stale models selectable and renders exactly one Log in button on an auth-required stale warning', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'codex'
        ? {
            models: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex' }],
            stale: true,
            warning: 'codex: authentication failed (HTTP 401)',
            warningKind: 'auth-required',
          }
        : { models: [] },
    );
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(await screen.findAllByTestId('model-picker-login-button')).toHaveLength(1);
  });

  it('hides the Log in button for non-owner host members on auth-required warnings', async () => {
    const state = withLegacyPrincipal(mockRoleState.current);
    state.principal.snapshot!.capabilities.hostMembership = true;
    state.principal.snapshot!.principal.hostRole = 'member';
    state.principal.snapshot!.principal.isAdministrator = false;
    Object.assign(mockRoleState.current, state);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === 'codex'
        ? {
            models: [],
            warning: 'codex: authentication failed (HTTP 401)',
            warningKind: 'auth-required',
          }
        : { models: [] },
    );
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(get(providerWarnings$)).toHaveProperty('codex');
    });

    await fireEvent.click(screen.getByRole('button'));
    expect((await screen.findAllByText(/Sign-in required/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('model-picker-login-button')).toBeNull();
  });

  it('does not show the Codex stale-list notice when no fallback warning is present', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
    });
    enabledProviderIds$.set(['codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        variant: 'default',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex');
    });
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(screen.queryByText('Showing default model list.')).toBeNull();
  });

  it('shows the real provider error when the only enabled provider fails', async () => {
    vi.mocked(getModelsForProvider).mockRejectedValue(new Error('Auggie: CLI not found'));
    enabledProviderIds$.set(['auggie']);

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProvider)).toHaveBeenCalledWith('auggie');
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByText('Augment Auggie: CLI not found')).toBeTruthy();
    expect(screen.getByText(/npm install -g @augmentcode\/auggie/)).toBeTruthy();
  });

  it('renders without error in unlocked mode', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        variant: 'outline',
      },
    });

    const container = document.body;
    expect(container).toBeTruthy();
    expect(container.querySelector('[data-icon="lock"]')).toBeNull();
    expect(screen.getByRole('button').className).toContain('border-border!');
  });

  it('shows default model text when no model is explicitly selected', () => {
    render(ModelPicker, {
      props: {},
    });

    const container = document.body;
    expect(container).toBeTruthy();
  });

  it('shows the selected model label in the trigger button', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        isLocked: true,
        providerId: 'auggie',
      },
    });

    const button = screen.getByRole('button');
    expect(button.textContent).toContain('GPT 5.4');
  });

  it('uses a two-unit gap between the trigger icon and model label', () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        providerId: 'auggie',
      },
    });

    const triggerContent = screen
      .getByRole('button')
      .querySelector('span.inline-flex.items-center');
    expect(triggerContent?.classList.contains('gap-2')).toBe(true);
  });

  it('keeps a just-picked local model through a transient undefined selectedModel prop', async () => {
    const { rerender } = render(ModelPicker, {
      props: {
        selectedModel: undefined,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('button').textContent).toContain('Default model');
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 1/ }));

    await waitFor(() => {
      expect(screen.getByRole('button').textContent).toContain('Model 1');
    });

    await rerender({ selectedModel: undefined, portal: false });

    expect(screen.getByRole('button').textContent).toContain('Model 1');
  });

  it('shows default model option when selectedModel is null (BE-persisted unset)', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: null,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('button').textContent).toContain('Default model');
    });
  });

  it('does not silently switch when the selected model is a compound default-provider ID matching a bare dropdown entry', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    vi.mocked(getModelsForProvider).mockImplementation((providerId) => {
      if (providerId === 'auggie') {
        return Promise.resolve([{ value: 'sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }]);
      }
      return Promise.resolve([]);
    });

    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');

    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:sonnet4.6',
        agentId: 'test-agent',
        onModelChange,
      },
    });

    // Wait for provider fetch to settle
    await waitFor(() => {
      expect(vi.mocked(getModelsForProvider)).toHaveBeenCalledWith('auggie');
    });
    // Give the $effect scheduler a chance to run auto-fallback if it were going to
    await new Promise((r) => setTimeout(r, 100));

    expect(onModelChange).not.toHaveBeenCalled();
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
  });

  it('never rewrites a <provider>:default selection mapped by D2 (no setModel, no fallback toast)', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    // Settled catalog with real rows but no isDefault row — the selection
    // renders via the D2 first-model mapping; the persisted value must not
    // be rewritten (filtering is display-only).
    vi.mocked(getModelsForProvider).mockImplementation((providerId) => {
      if (providerId === 'auggie') {
        return Promise.resolve([
          { value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' },
          { value: 'auggie:opus4.5', label: 'Opus 4.5', description: 'Smarter' },
        ]);
      }
      return Promise.resolve([]);
    });

    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');

    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:default',
        agentId: 'test-agent',
        onModelChange,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProvider)).toHaveBeenCalledWith('auggie');
    });
    // Give the $effect scheduler a chance to run auto-fallback if it were going to
    await new Promise((r) => setTimeout(r, 100));

    expect(onModelChange).not.toHaveBeenCalled();
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
  });

  it('still triggers fallback when a non-default-provider compound model ID is unavailable', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    vi.mocked(getModelsForProvider).mockImplementation((providerId) => {
      if (providerId === 'auggie') {
        return Promise.resolve([
          { value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' },
        ]);
      }
      if (providerId === 'opencode') {
        return Promise.resolve([
          { value: 'opencode:real-model', label: 'Real Model', description: 'Real' },
        ]);
      }
      return Promise.resolve([]);
    });

    enabledProviderIds$.set(['auggie', 'opencode']);
    // Active provider must match the selected model's provider so the
    // auto-fallback doesn't treat this as a provider switch.
    activeProviderId$.set('opencode');

    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'opencode:nonexistent-xyz',
        agentId: 'test-agent',
        onModelChange,
      },
    });

    await waitFor(() => {
      expect(onModelChange).toHaveBeenCalledWith('opencode:real-model', {
        providerId: 'opencode',
        modelId: 'real-model',
      });
    });
    expect(vi.mocked(notify.info)).toHaveBeenCalled();

    // Reset for other tests
    activeProviderId$.set('auggie');
  });

  it('remote agent: an unavailable model never auto-falls back (no toast, fallback info or setModel)', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProvider).mockImplementation((providerId) =>
      Promise.resolve(
        providerId === 'opencode'
          ? [{ value: 'opencode:real-model', label: 'Real Model', description: 'Real' }]
          : [],
      ),
    );
    enabledProviderIds$.set(['auggie', 'opencode']);
    activeProviderId$.set('opencode');
    // The backend's catalog says nothing about the machine's models.
    mockAgentSession$.set({
      id: 'test-agent',
      workspaceId: 'ws-1',
      provider: 'opencode',
      nodeId: 'node-mac',
      nodeName: 'Mac mini',
      placement: { target: 'remote', checkout: 'isolated' },
    });
    const onModelChange = vi.fn();

    try {
      render(ModelPicker, {
        props: { selectedModel: 'opencode:nonexistent-xyz', agentId: 'test-agent', onModelChange },
      });
      await waitFor(() => {
        expect(vi.mocked(getModelsForProvider)).toHaveBeenCalledWith('opencode');
      });
      await new Promise((r) => setTimeout(r, 150));

      expect(onModelChange).not.toHaveBeenCalled();
      expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
      expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
      expect(
        mockSvelteDispatch.mock.calls.map(([action]) => (action as { type?: string }).type),
      ).not.toContain('model/setModelFallbackInfo');
    } finally {
      mockAgentSession$.set(undefined);
      activeProviderId$.set('auggie');
    }
  });
});

describe('ModelPicker availability gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [];
    providerWarnings$.set({});
    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: [] });
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
    availableProviderOverride$.set(null);
    hasCheckedOnce$.set(true);
    daemonHealth$.set('healthy');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    availableProviderOverride$.set(null);
    hasCheckedOnce$.set(true);
    daemonHealth$.set('healthy');
  });

  it('preserves a cached agent model while its workspace registry refreshes', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const onModelChange = vi.fn();
    const onReasoningChange = vi.fn();
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6' }],
    });
    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        providerId: 'auggie',
        workspaceId: 'ws-1',
        agentId: 'test-agent',
        reasoningEffort: 'high',
        onModelChange,
        onReasoningChange,
        updateGlobalStore: true,
        portal: false,
      },
    });
    const trigger = await screen.findByRole('button');
    await waitFor(() => expect(trigger.textContent).toContain('Sonnet 4.6'));

    // Registry invalidation clears readiness before its replacement arrives,
    // while the last successful models.list result is still cached.
    hasCheckedOnce$.set(false);
    providerEntriesOverride$.set([]);
    workspaceCatalogEpoch$.update((epoch) => epoch + 1);
    await tick();
    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    await fireEvent.click(trigger);
    expect(screen.queryByRole('alert')).toBeNull();

    providerEntriesOverride$.set(null);
    hasCheckedOnce$.set(true);
    await waitFor(() => expect(screen.getByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy());
    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(agentClient.setModel).not.toHaveBeenCalled();
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it('requests its own workspace catalog again after invalidation while still mounted', async () => {
    render(ModelPicker, {
      props: { workspaceId: 'ws-1', providerId: 'auggie', portal: false },
    });
    await tick();
    const requests = () =>
      mockSvelteDispatch.mock.calls
        .filter(([action]) => action.type === 'providerCatalog/ensureWorkspaceCatalogRequested')
        .map(([action]) => action.payload);
    expect(requests()).toEqual([['ws-1']]);
    workspaceCatalogEpoch$.update((epoch) => epoch + 1);
    await tick();
    expect(requests()).toEqual([['ws-1'], ['ws-1']]);
  });

  it('does not show the no-provider failure notice or toast while availability has not been checked yet', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);

    render(ModelPicker, {
      props: { portal: false },
    });

    await screen.findByRole('button');

    expect(screen.queryByText('No provider available')).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it('loads enabled provider models while the availability check is still pending', async () => {
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6', description: 'Smart model' }],
    });

    render(ModelPicker, {
      props: { portal: false },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie');
    });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Sonnet 4.6')).toBeTruthy();
    expect(screen.queryByText('No models available')).toBeNull();
  });

  it('shows the no-provider state only inside the dropdown and fires a toast', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    availableProviderOverride$.set([]);

    render(ModelPicker, {
      props: { portal: false },
    });

    await waitFor(() => {
      expect(vi.mocked(notify.error)).toHaveBeenCalled();
    });
    expect(screen.queryByText('No provider available')).toBeNull();

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByText('No provider available')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
  });

  it('opens provider settings from the dropdown no-provider state', async () => {
    const { navigateToSettings } = await import('$lib/utils/workspace-navigation');
    vi.mocked(navigateToSettings).mockResolvedValue(undefined);
    availableProviderOverride$.set([]);

    render(ModelPicker, { props: { portal: false } });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Open Settings' }));

    expect(vi.mocked(navigateToSettings)).toHaveBeenCalledWith({
      tab: 'accounts',
      hash: 'providers',
    });
  });

  it('passes a stable toast id so no-provider toasts from multiple instances or re-fires collapse into one', async () => {
    // Regression (intent-hq/monorepo#1856): the per-instance dedupe flag does
    // not prevent stacking across mounted pickers or condition flickers — the
    // stable $lib/components/patterns/notify id is the authoritative dedupe.
    const { notify } = await import('$lib/components/patterns/notify');
    availableProviderOverride$.set([]);

    render(ModelPicker, { props: { portal: false } });
    render(ModelPicker, { props: { portal: false } });

    await waitFor(() => {
      expect(vi.mocked(notify.error).mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    // Flicker the condition false -> true to re-fire the toast. Wait for the
    // intermediate true state to be observable (both pickers drop the notice)
    // so the flicker registers before flipping back.
    availableProviderOverride$.set(['auggie']);
    await waitFor(() => {
      expect(screen.queryAllByText('No provider available')).toHaveLength(0);
    });
    availableProviderOverride$.set([]);

    const callsSoFar = vi.mocked(notify.error).mock.calls.length;
    await waitFor(() => {
      expect(vi.mocked(notify.error).mock.calls.length).toBeGreaterThan(callsSoFar);
    });

    for (const call of vi.mocked(notify.error).mock.calls) {
      expect((call[1] as { id?: string } | undefined)?.id).toBe('no-provider-available');
    }
  });

  it('gives the no-provider toast an action that opens provider settings', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    const { navigateToSettings } = await import('$lib/utils/workspace-navigation');
    vi.mocked(navigateToSettings).mockResolvedValue(undefined);
    availableProviderOverride$.set([]);

    render(ModelPicker, {
      props: { portal: false },
    });

    await waitFor(() => {
      expect(vi.mocked(notify.error)).toHaveBeenCalled();
    });

    const options = vi.mocked(notify.error).mock.calls[0][1] as
      { action?: { label: string; onClick: () => void } } | undefined;
    expect(options?.action?.label).toBe('Open Settings');

    options?.action?.onClick();

    expect(vi.mocked(navigateToSettings)).toHaveBeenCalledWith({
      tab: 'accounts',
      hash: 'providers',
    });
  });

  it('suppresses the no-provider notice and toast while the daemon is not yet connected (pre-connect probe failure)', async () => {
    // Regression (startup window): the mount-time ensureProvidersChecked can
    // run its bulk probe before the daemon socket is up — every probe fails,
    // hasCheckedOnce flips, and availableEnabledProviderIds is [] — which
    // must NOT fire the D1(B) toast/notice while daemon health is 'down'.
    const { notify } = await import('$lib/components/patterns/notify');
    daemonHealth$.set('down');
    hasCheckedOnce$.set(true);
    availableProviderOverride$.set([]);

    render(ModelPicker, {
      props: { portal: false },
    });

    await screen.findByRole('button');
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.queryByText('No provider available')).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();

    // Once the daemon connects, a still-empty availability map is a real
    // confirmed failure — the toast fires and the dropdown owns the visible state.
    daemonHealth$.set('healthy');

    await waitFor(() => {
      expect(vi.mocked(notify.error)).toHaveBeenCalled();
    });
    expect(screen.queryByText('No provider available')).toBeNull();
    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('No provider available')).toBeTruthy();
  });

  it('suppresses the no-provider notice and toast while daemon heartbeat health is degraded', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    daemonHealth$.set('degraded');
    hasCheckedOnce$.set(true);
    availableProviderOverride$.set([]);

    render(ModelPicker, {
      props: { portal: false },
    });

    await screen.findByRole('button');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.queryByText('No provider available')).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it('does not show the no-provider failure notice or toast when a provider is available', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart model' }],
    });

    render(ModelPicker, {
      props: { portal: false },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie');
    });

    expect(screen.queryByText('No provider available')).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it('excludes an enabled-but-unavailable provider from the rendered model list', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
        };
      }
      return { models: [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }] };
    });
    enabledProviderIds$.set(['auggie', 'codex']);
    availableProviderOverride$.set(['codex']);

    render(ModelPicker, {
      props: { selectedModel: 'codex:gpt-5-codex', portal: false },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex');
    });
    expect(vi.mocked(getModelsForProviderForLoadingState)).not.toHaveBeenCalledWith('auggie');

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Sonnet 4\.6/ })).toBeNull();
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it('dispatches ensureProvidersChecked on mount so availability is populated outside onboarding', async () => {
    const { ensureProvidersChecked } =
      await import('$store/renderer/slices/agent-availability/agent-availability-slice');

    render(ModelPicker, {
      props: { portal: false },
    });

    expect(
      mockSvelteDispatch.mock.calls.some(
        ([action]) => (action as { type?: string }).type === ensureProvidersChecked.type,
      ),
    ).toBe(true);
  });

  it('does not render stale models from another provider under the active provider group label', async () => {
    // Regression (mislabeled group): availability map still empty, active
    // provider switched to grok, but the globally-loaded catalog still holds
    // the previously loaded Auggie models. Those rows must NOT render under
    // a "Grok Build" group label.
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);
    enabledProviderIds$.set(['grok']);
    activeProviderId$.set('grok');
    mockModelState.availableModels = [
      { value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' },
    ];
    mockModelState.availableModelsProviderId = 'auggie';

    render(ModelPicker, {
      props: { portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(screen.queryByRole('option', { name: /GPT 5\.4/ })).toBeNull();
    expect(screen.queryByText('Grok Build')).toBeNull();

    // Reset for other tests
    activeProviderId$.set('auggie');
  });

  it('hides cached Auggie models when Auggie is neither installed nor enabled', async () => {
    listedProviderIdsOverride$.set(['codex']);
    availableProviderOverride$.set(['codex']);
    mockModelState.availableModels = [{ value: 'sonnet4.6', label: 'Sonnet 4.6' }];
    mockModelState.availableModelsProviderId = 'auggie';
    render(ModelPicker, { props: { portal: false } });
    await fireEvent.click(screen.getByRole('button'));
    expect(screen.queryByRole('option', { name: /Sonnet 4\.6/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Auggie/ })).toBeNull();
  });

  it('still renders an unavailable effective provider group when the catalog was loaded for it', async () => {
    // Positive control for the provenance gate: when the global catalog DOES
    // belong to the (unavailable) effective provider, the fallback group must
    // keep rendering so the selected model isn't orphaned.
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);
    enabledProviderIds$.set(['grok']);
    activeProviderId$.set('grok');
    mockModelState.availableModels = [
      { value: 'grok:grok-4', label: 'Grok 4', description: 'Smart model' },
    ];
    mockModelState.availableModelsProviderId = 'grok';

    render(ModelPicker, {
      props: { portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /Grok 4/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Grok Build/ }).getAttribute('aria-selected')).toBe(
      'true',
    );

    // Reset for other tests
    activeProviderId$.set('auggie');
  });
});

describe('ModelPicker selected-model loading state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'auggie:sonnet4.6';
    mockModelState.loadError = null;
    mockModelState.availableModels = [];
    mockModelState.availableModelsProviderId = '';
    providerWarnings$.set({});
    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: [] });
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
    availableProviderOverride$.set(null);
    hasCheckedOnce$.set(true);
    daemonHealth$.set('healthy');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    availableProviderOverride$.set(null);
    hasCheckedOnce$.set(true);
    mockModelState.availableModelsProviderId = 'auggie';
  });

  it('keeps the trigger quiet while availability hydrates, then shows the resolved model', async () => {
    // Regression (transient warning on refresh): with the availability list not
    // hydrated, fetchAllProviderModels([]) marks the catalog "loaded" while
    // empty — the selected model must read as still-loading, not unavailable.
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }],
    });

    render(ModelPicker, {
      props: { selectedModel: 'auggie:sonnet4.6', agentId: 'test-agent', portal: false },
    });

    const trigger = await screen.findByRole('button');
    await new Promise((r) => setTimeout(r, 100));

    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();

    // Availability hydrates and the provider's catalog resolves with the model.
    hasCheckedOnce$.set(true);
    availableProviderOverride$.set(['auggie']);

    await waitFor(() => {
      expect(trigger.textContent).toContain('Sonnet 4.6');
    });
    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('treats a bare selected model as available when its provider catalog uses a compound id', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'auggie:gpt5.6-sol', label: 'GPT 5.6', description: 'Smart' }],
    });

    render(ModelPicker, {
      props: { selectedModel: 'gpt5.6-sol', agentId: 'test-agent', portal: false },
    });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie');
    });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());

    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it.each(['error', 'empty-warning', 'stale'] as const)(
    'preserves the selected model and effort through a transient %s catalog and recovery',
    async (failure) => {
      const { agentClient } = await import('$features/agent/agent.client');
      const selectedModel = 'auggie:sonnet4.6';
      const onModelChange = vi.fn();
      const onReasoningChange = vi.fn();
      reasoningEffort$.set('high');
      if (failure === 'error') {
        vi.mocked(getModelsForProviderForLoadingState).mockRejectedValue(
          new Error('Temporary catalog failure'),
        );
      } else {
        vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
          models: failure === 'stale' ? [{ value: 'other', label: 'Older model' }] : [],
          warning: 'Temporary catalog failure',
          stale: failure === 'stale',
        });
      }
      render(ModelPicker, {
        props: {
          selectedModel,
          agentId: 'test-agent',
          workspaceId: 'ws-1',
          onModelChange,
          showReasoning: true,
          reasoningEffort: 'high',
          onReasoningChange,
          portal: false,
        },
      });
      const trigger = screen.getByRole('button');
      await waitFor(() =>
        expect(mockProviderModelsState.requestsByWorkspaceId?.['ws-1']?.map.auggie.status).toBe(
          failure === 'error' ? 'error' : 'success',
        ),
      );
      await tick();
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
      expect(onModelChange).not.toHaveBeenCalled();
      expect(agentClient.setModel).not.toHaveBeenCalled();
      expect(onReasoningChange).not.toHaveBeenCalled();
      await fireEvent.click(trigger);
      expect(screen.queryByText(/is no longer available/)).toBeNull();

      vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
        models: [{ value: selectedModel, label: 'Sonnet 4.6', effortLevels: ['low', 'high'] }],
      });
      if (failure === 'stale') {
        // The production reconnect seeder clears this cache; mounted observers recover.
        mockAppStore.dispatch(providerModelsCacheCleared());
      } else {
        await fireEvent.click(screen.getByRole('button', { name: /Refresh .* models/ }));
      }
      await waitFor(() => expect(trigger.textContent).toContain('Sonnet 4.6'));
      expect(await screen.findByRole('option', { name: /Sonnet 4.6/ })).toBeTruthy();
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(2);
      expect(getModelsForProviderForLoadingState).toHaveBeenLastCalledWith('auggie', {
        workspaceId: 'ws-1',
        ...(failure === 'stale' ? {} : { forceRefresh: true }),
      });
      expect(onModelChange).not.toHaveBeenCalled();
      expect(agentClient.setModel).not.toHaveBeenCalled();
      expect(onReasoningChange).not.toHaveBeenCalled();
      expect(get(reasoningEffort$)).toBe('high');
    },
  );

  it('keeps an inconclusive silent retry bounded without selecting its older fallback model', async () => {
    const onModelChange = vi.fn();
    vi.mocked(getModelsForProviderForLoadingState)
      .mockRejectedValueOnce(new Error('Temporary catalog failure'))
      .mockResolvedValue({
        models: [{ value: 'older', label: 'Older model' }],
        warning: 'Last-good catalog after probe failure',
        stale: true,
      });
    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:sonnet4.6',
        agentId: 'test-agent',
        workspaceId: 'ws-1',
        showDefaultOption: true,
        silentFallback: true,
        onModelChange,
        portal: false,
      },
    });
    await waitFor(() =>
      expect(mockProviderModelsState.byWorkspaceId?.['ws-1']?.auggie?.stale).toBe(true),
    );
    const trigger = screen.getByRole('button');
    await fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /Older model/ })).toBeTruthy();
    expect(screen.queryByText(/is no longer available/)).toBeNull();
    expect(onModelChange).not.toHaveBeenCalled();
    expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(2);
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6' }],
    });
    await fireEvent.click(screen.getByRole('button', { name: /Refresh .* models/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4.6/ })).toBeTruthy();
    expect(onModelChange).not.toHaveBeenCalled();
    expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(3);
  });

  it('shows the warning once the selected model provider has settled without the model', async () => {
    hasCheckedOnce$.set(false);
    availableProviderOverride$.set([]);
    // Empty catalog so the auto-fallback has no candidate and the warning stays.
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: [] });

    render(ModelPicker, {
      props: { selectedModel: 'auggie:sonnet4.6', agentId: 'test-agent', portal: false },
    });

    const trigger = await screen.findByRole('button');
    await new Promise((r) => setTimeout(r, 100));

    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();

    hasCheckedOnce$.set(true);
    availableProviderOverride$.set(['auggie']);

    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('never shows the warning while the selected model provider fetch is still in flight', async () => {
    let resolveFetch:
      | ((result: { models: { value: string; label: string; description: string }[] }) => void)
      | undefined;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    render(ModelPicker, {
      props: { selectedModel: 'auggie:sonnet4.6', agentId: 'test-agent', portal: false },
    });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie');
    });

    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();

    resolveFetch?.({ models: [] });

    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('ModelPicker unlocked agent provider handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'gpt5.4', label: 'GPT 5.4', description: 'Smart model' },
    ];
    providerWarnings$.set({});
    mockAgentSession$.set(undefined);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
        };
      }
      if (providerId === 'auggie') {
        return {
          models: [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }],
        };
      }
      return { models: [] };
    });
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    mockAgentSession$.set(undefined);
    activeProviderId$.set('auggie');
  });

  it('offers every enabled provider when the agent session provider differs from the active provider', async () => {
    enabledProviderIds$.set(['auggie', 'codex']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    // The agent's provider is visible…
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    // …and other enabled providers remain reachable through the rail.
    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
  });

  it('fetches and shows a newly enabled provider group live (unlocked, agent present)', async () => {
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:sonnet4.6',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /GPT-5 Codex/ })).toBeNull();

    // Toggling a provider ON in Settings reaches the picker as an update to
    // the enabled-provider-ids selector (settings:changed →
    // applySettingsChanges → loadEnabledProvidersFromStorage → selector; that
    // leg is asserted in daemon-events-bridge.client.test.ts). The picker must
    // refetch and show the new provider's group without a restart.
    enabledProviderIds$.set(['auggie', 'codex']);

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(await screen.findByRole('tab', { name: /Codex/ }));
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
  });

  it('fetches an enabled agent provider only once in unlocked mode (no duplicate wire fetch)', async () => {
    enabledProviderIds$.set(['auggie', 'codex']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();

    // The agent's provider is enabled, so its models are already covered by the
    // all-providers fetch — the per-agent fetch must not fire a duplicate call.
    const codexCalls = vi
      .mocked(getModelsForProviderForLoadingState)
      .mock.calls.filter(([pid]) => pid === 'codex');
    expect(codexCalls).toHaveLength(1);
  });

  it('group refresh in unlocked mode updates the group list via allProviderModels', async () => {
    enabledProviderIds$.set(['auggie', 'codex']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();

    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-6-codex', label: 'GPT-6 Codex', description: 'Smarter' }],
        };
      }
      return { models: [] };
    });

    await fireEvent.click(screen.getByTestId('model-provider-refresh-button'));

    // The refreshed list replaces the group (allProviderModels path); the
    // per-agent snapshot is not used for an enabled provider in unlocked mode.
    expect(await screen.findByRole('option', { name: /GPT-6 Codex/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('option', { name: /GPT-5 Codex/ })).toBeNull());
  });

  it('keeps the agent provider group visible when that provider was since disabled', async () => {
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    // The current provider can arrive after opening; select its tab once loaded
    // without requiring a close/reopen or orphaning the selected model.
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Codex/ }).getAttribute('aria-selected')).toBe('true');
    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
  });

  it('includes the disabled effective provider in reasoning provider tabs', async () => {
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        showReasoning: true,
        portal: false,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));

    expect(screen.getByRole('tab', { name: /Auggie/ })).toBeTruthy();
    const codexTab = await screen.findByRole('tab', { name: /Codex/ });
    expect(codexTab.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
  });

  it('retries the disabled agent provider fetch', async () => {
    let codexAttempts = 0;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        codexAttempts += 1;
        if (codexAttempts === 1) throw new Error('Codex unavailable');
        return {
          models: [{ value: 'codex:gpt-6-codex', label: 'GPT-6 Codex', description: 'Smarter' }],
        };
      }
      return { models: [] };
    });
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-6-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await waitFor(() => expect(codexAttempts).toBe(1));
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(codexAttempts).toBe(2));
    expect(await screen.findByRole('option', { name: /GPT-6 Codex/ })).toBeTruthy();
  });

  it('offers every enabled provider when providerId is explicitly passed', async () => {
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        providerId: 'codex',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
  });

  it('offers every enabled provider when providerId matches the active provider', async () => {
    enabledProviderIds$.set(['auggie', 'codex']);
    activeProviderId$.set('codex');
    mockModelState.availableModels = [
      { value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' },
    ];

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        providerId: 'codex',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /Auggie/ }));
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
  });
});

describe('ModelPicker disabled agent provider (intent#5737)', () => {
  const dispatchedTypes = () =>
    mockSvelteDispatch.mock.calls.map(([action]) => (action as { type?: string }).type);

  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'codex:gpt-5-codex';
    mockModelState.loadError = null;
    mockModelState.availableModels = [];
    providerWarnings$.set({});
    mockAgentSession$.set(undefined);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
        };
      }
      if (providerId === 'auggie') {
        return {
          models: [{ value: 'auggie:sonnet4.6', label: 'Sonnet 4.6', description: 'Smart' }],
        };
      }
      return { models: [] };
    });
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
    hasCheckedOnce$.set(true);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    mockAgentSession$.set(undefined);
    enabledProvidersMap$.set({});
    activeProviderId$.set('auggie');
  });

  it.each([
    ['codex', 'settings'],
    ['auggie', 'settings'],
    ['codex', 'specialist'],
    ['auggie', 'specialist'],
  ])('excludes cached disabled %s rows from a no-agent %s picker', async (provider, context) => {
    const onModelChange = vi.fn();
    activeProviderId$.set(provider);
    mockModelState.defaultProviderId = provider;
    mockModelState.availableModelsProviderId = provider;
    mockModelState.availableModels = [{ value: 'cached-model', label: 'Cached disabled model' }];
    enabledProviderIds$.set(['claude-code']);
    enabledProvidersMap$.set({ [provider]: false, 'claude-code': true });
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'replacement-model', label: 'Enabled replacement model' }],
    });
    render(ModelPicker, {
      props: {
        selectedModel: `${provider}:cached-model`,
        providerId: context === 'specialist' ? provider : undefined,
        updateGlobalDefault: context === 'settings',
        portal: false,
        onModelChange,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const replacement = await screen.findByRole('option', { name: /Enabled replacement model/ });
    expect(screen.queryByRole('option', { name: /Cached disabled model/ })).toBeNull();
    expect(
      screen.queryByRole('tab', { name: provider === 'codex' ? /Codex/ : /Auggie/ }),
    ).toBeNull();
    expect(onModelChange).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain(selectModel.type);
    await fireEvent.click(replacement);
    expect(onModelChange).toHaveBeenCalledWith('replacement-model', {
      providerId: 'claude-code',
      modelId: 'replacement-model',
    });
  });

  it('warns before any send when the agent provider is disabled in settings, without switching the model itself', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    // The provider is explicitly OFF in Settings > Agents (not merely
    // unavailable): the warning derives from settings alone, ahead of any
    // catalog fetch or daemon event.
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    expect(screen.queryByRole('status')).toBeNull();

    await fireEvent.click(trigger);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Codex/);
    expect(alert.textContent).toMatch(/disabled/i);
    // The disabled provider's group is not offered as a pick target…
    expect(screen.queryByRole('option', { name: /GPT-5 Codex/ })).toBeNull();
    // …while the still-enabled provider remains selectable.
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();

    // The daemon owns the re-home on the next send; the FE never routes around
    // the gate with agent.setModel, a session patch, or an auto-fallback toast.
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
  });

  it('does not offer a disabled default provider the available+enabled set still admits', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    // selectEnabledProviderIds always admits `model.defaultProvider`, so a
    // default provider disabled in Settings > Agents still reaches the picker
    // through the available+enabled list. The daemon refuses every turn on it
    // (and a disabled default has no re-home target), so its rows are a dead
    // end and must not be selectable — while the agent's own enabled provider
    // stays offered and raises no warning.
    enabledProviderIds$.set(['auggie', 'codex']);
    enabledProvidersMap$.set({ auggie: false, codex: true });
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const trigger = await screen.findByRole('button');
    await fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /GPT-5 Codex/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Sonnet 4\.6/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Auggie/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('warns while no catalog has resolved yet — the warning never waits behind a fetch', async () => {
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });
    // Every catalog fetch hangs: nothing about the disabled provider can be
    // learned from the network, only from settings.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(() => new Promise(() => {}));

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
  });

  it('attributes a bare model id shared by several catalogs to the agent provider, not the default one', async () => {
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });
    // Both catalogs list the same bare id; the default provider (auggie) is
    // enabled, but the agent still sends through codex.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex' || providerId === 'auggie') {
        return { models: [{ value: 'shared-model', label: 'Shared model', description: '' }] };
      }
      return { models: [] };
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'shared-model',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const trigger = await screen.findByRole('button');
    // The enabled default provider's catalog has loaded and owns the id too.
    await fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /Shared model/ })).toBeTruthy();
    await fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Escape' });

    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
  });

  it('announces the daemon re-home once when the session lands on another provider', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5-codex',
    });

    const props = {
      selectedModel: 'codex:gpt-5-codex',
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      portal: false,
    };
    const { rerender } = render(ModelPicker, { props });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    // The enabled provider's catalog has loaded (the picker offers it).
    await fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
    await fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Escape' });
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();

    // The daemon refused the disabled provider on send and re-homed the agent;
    // the agent-updated event refreshes the session's provider and model.
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      model: 'sonnet4.6',
    });
    await rerender({ ...props, selectedModel: 'auggie:sonnet4.6' });

    await waitFor(() => {
      expect(vi.mocked(notify.info)).toHaveBeenCalledTimes(1);
    });
    const [toast] = vi.mocked(notify.info).mock.calls[0] as [string, ...unknown[]];
    expect(toast).toMatch(/Sonnet 4\.6/);
    expect(dispatchedTypes()).toContain('model/setModelFallbackInfo');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();

    // Settled on the enabled provider: the warning clears.
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    });
  });

  it('announces the authoritative re-homed model without waiting for the parent prop', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    enabledProvidersMap$.set({ auggie: true, codex: false });
    // Catalog rows are bare for every provider, as the daemon serves them.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return { models: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', description: '' }] };
      }
      if (providerId === 'auggie') {
        return { models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6', description: '' }] };
      }
      return { models: [] };
    });
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5-codex',
    });

    const props = {
      selectedModel: 'gpt-5-codex',
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      portal: false,
      updateGlobalStore: true,
    };
    const { rerender } = render(ModelPicker, { props });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    await fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /Sonnet 4\.6/ })).toBeTruthy();
    await fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Escape' });

    // The session's provider/model pair refreshes first; the `selectedModel`
    // prop still carries the stale model for a few flushes.
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      model: 'sonnet4.6',
    });
    await tick();
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(notify.info)).toHaveBeenCalledTimes(1);
    expect(trigger.textContent).toContain('Sonnet 4.6');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');

    await rerender({ ...props, selectedModel: 'sonnet4.6' });

    await waitFor(() => {
      expect(vi.mocked(notify.info)).toHaveBeenCalledTimes(1);
    });
    const [toast] = vi.mocked(notify.info).mock.calls[0] as [string, ...unknown[]];
    // The disabled provider's catalog is never fetched, so the "from" side may
    // fall back to the model id; the "to" side is the re-homed model.
    expect(toast).toMatch(/gpt-5[- ]codex/i);
    expect(toast).toMatch(/Sonnet 4\.6/);
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
  });

  it('names the provider default, not the stale model, when the re-home lands on no pinned model', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const { notify } = await import('$lib/components/patterns/notify');
    enabledProvidersMap$.set({ auggie: true, codex: false });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return { models: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', description: '' }] };
      }
      if (providerId === 'auggie') {
        return { models: [{ value: 'sonnet4.6', label: 'Sonnet 4.6', description: '' }] };
      }
      return { models: [] };
    });
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5-codex',
    });

    const props = {
      selectedModel: 'gpt-5-codex',
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      portal: false,
    };
    const { rerender } = render(ModelPicker, { props });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });

    // The daemon re-homed onto the default provider with no pinned model: the
    // refreshed AgentLite row carries the new provider and omits `model`
    // (§5.5), while the `selectedModel` prop still holds the stale model.
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });
    await tick();
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();

    await rerender({ ...props, selectedModel: undefined });

    await waitFor(() => {
      expect(vi.mocked(notify.info)).toHaveBeenCalledTimes(1);
    });
    const [toast] = vi.mocked(notify.info).mock.calls[0] as [string, ...unknown[]];
    expect(toast).toMatch(/gpt-5[- ]codex/i);
    // The "to" side is the default label, never the model the agent left.
    expect(toast.replace(/^.*Switched to/i, '')).not.toMatch(/gpt-5[- ]codex/i);
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    });
  });

  it('does not announce a re-home the user picked themselves', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5-codex',
    });

    const props = {
      selectedModel: 'codex:gpt-5-codex',
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      portal: false,
    };
    const { rerender } = render(ModelPicker, { props });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });
    await fireEvent.click(trigger);
    await fireEvent.click(await screen.findByRole('option', { name: /Sonnet 4\.6/ }));

    // The pick settles in separate flushes: the prop first, the session later.
    await rerender({ ...props, selectedModel: 'auggie:sonnet4.6' });
    await tick();
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      model: 'sonnet4.6',
    });

    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('model/setModelFallbackInfo');
  });

  it('does not announce anything when the provider is simply re-enabled', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    enabledProvidersMap$.set({ auggie: true, codex: false });
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const trigger = await screen.findByRole('button');
    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).not.toBeNull();
    });

    enabledProvidersMap$.set({ auggie: true, codex: true });
    enabledProviderIds$.set(['auggie', 'codex']);

    await waitFor(() => {
      expect(trigger.querySelector('[data-icon="triangle-exclamation"]')).toBeNull();
    });
    expect(vi.mocked(notify.info)).not.toHaveBeenCalled();
    expect(dispatchedTypes()).not.toContain('model/setModelFallbackInfo');
  });
});

describe('ModelPicker global-default vs per-agent dispatch gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'model-1', label: 'Model 1', description: 'A model' },
    ];
    providerWarnings$.set({});
    mockAgentSession$.set(undefined);
    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'model-1', label: 'Model 1', description: 'A model' },
    ]);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models: await vi.mocked(getModelsForProvider)(providerId),
    }));
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    mockAgentSession$.set(undefined);
  });

  const pickModelOne = async () => {
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 1/ }));
    // handleModelSelect awaits a tick before dispatching — let it settle.
    await new Promise((r) => setTimeout(r, 0));
  };

  const dispatchedTypes = () =>
    mockSvelteDispatch.mock.calls.map(([action]) => (action as { type?: string }).type);

  it('spawn context (no flags): a pick dispatches neither selectModel nor any agent-session update', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: { onModelChange, portal: false },
    });

    await pickModelOne();

    expect(onModelChange).toHaveBeenCalledWith('model-1', {
      providerId: 'auggie',
      modelId: 'model-1',
    });
    expect(dispatchedTypes()).not.toContain(selectModel.type);
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('chat-input context (updateGlobalStore): a pick updates the agent but never the global default', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });

    render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
      },
    });

    await pickModelOne();

    await waitFor(() => {
      expect(dispatchedTypes()).toContain('agentSession/updateSession');
    });
    // Bare model id → the effective default provider ('auggie', the
    // settings-designated providers.active) rides along as the explicit
    // providerId on the wire call.
    expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
      'agent-1',
      'model-1',
      'ws-1',
      'auggie',
    );
    // The global default (selectModel → model.providerDefaults /
    // providers.active persistence) must never fire from the chat input.
    expect(dispatchedTypes()).not.toContain(selectModel.type);
  });

  it('reconciles the current effort against the picked model after the model update succeeds', async () => {
    reasoningEffort$.set('xhigh');
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });
    mockModelState.availableModels = [
      {
        value: 'model-1',
        label: 'Model 1',
        description: 'A model',
        effortLevels: ['low', 'high'],
      },
    ];
    vi.mocked(getModelsForProvider).mockResolvedValue(mockModelState.availableModels);

    render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
      },
    });

    await pickModelOne();

    await waitFor(() => {
      expect(setReasoningEffortMock).toHaveBeenCalledWith({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        reasoningEffort: 'high',
      });
    });
  });

  it('renders a saga-accepted selection in an open observer before its parent prop catches up', async () => {
    const { createAgentModelMutator } = await import('./agent-model-mutator');
    const { agentClient } = await import('$features/agent/agent.client');
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'auggie',
      model: 'gpt5.4',
    });
    const models = [
      { value: 'gpt5.4', label: 'GPT 5.4' },
      { value: 'model-1', label: 'Model 1' },
    ];
    mockModelState.availableModels = models;
    vi.mocked(getModelsForProvider).mockResolvedValue(models);
    const onModelChange = vi.fn();
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt5.4',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        showReasoning: true,
        portal: false,
        onModelChange,
      },
    });
    const trigger = screen.getByRole('button');
    await fireEvent.click(trigger);
    await screen.findByRole('option', { name: 'Model 1' });

    const observer = mockAppStore.getReadableState().subscribe(() => {
      const session = mockAppStore.state.agentSessions.byAgentId['agent-1'];
      if (session) mockAgentSession$.set(session);
    });
    try {
      const writer = createAgentModelMutator({ isLocked: () => false });
      await writer.selectModel('agent-1', 'model-1', 'ws-1', 'auggie');
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'model-1',
        'ws-1',
        'auggie',
      );
      await waitFor(() => expect(trigger.textContent).toContain('Model 1'));
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByRole('option', { name: 'Model 1' }).getAttribute('aria-selected')).toBe(
        'true',
      );
      expect(onModelChange).not.toHaveBeenCalled();
    } finally {
      observer();
    }
  });

  it('cross-provider pick (intent-hq/monorepo#1657): session on claude-code, bare default-provider model → explicit providerId on the wire', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    // Session provider differs from the default provider — the historical
    // failure: the daemon validated the bare id against claude-code and
    // rejected it. The FE must attribute the bare pick to the effective
    // default provider explicitly. The disabled claude-code group owns a
    // different id, so the picked 'model-1' row is unambiguously the default
    // provider's.
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'claude-code' });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models:
        providerId === 'claude-code'
          ? [{ value: 'claude-opus-4-8', label: 'Claude Opus 4.8', description: 'Opus' }]
          : [{ value: 'model-1', label: 'Model 1', description: 'A model' }],
    }));

    render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('tab', { name: /Auggie/ }));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 1/ }));
    await new Promise((r) => setTimeout(r, 0));

    await waitFor(() => {
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'model-1',
        'ws-1',
        'auggie',
      );
    });
  });

  it('guest window: bare pick from the per-agent provider group sends the agent provider, not the default provider', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const onModelChange = vi.fn();
    // Guest-window shape: the host's `settings.list` is administrator-only,
    // so `providers.enabled` never hydrates and the enabled set is only the
    // first-catalog-row default provider (auggie). The host agent runs on
    // claude-code, reached only via the per-agent fetch. A pick from that
    // group must carry `providerId: 'claude-code'` — attributing it to auggie
    // makes the daemon reject with "model … does not belong to provider auggie".
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'claude-code',
      model: 'claude-opus-4-8',
    });
    enabledProviderIds$.set(['auggie']);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models:
        providerId === 'claude-code'
          ? [
              { value: 'claude-opus-4-8', label: 'Claude Opus 4.8', description: 'Opus' },
              { value: 'claude-sonnet-4-8', label: 'Claude Sonnet 4.8', description: 'Sonnet' },
            ]
          : [{ value: 'model-1', label: 'Model 1', description: 'A model' }],
    }));

    render(ModelPicker, {
      props: {
        selectedModel: 'claude-opus-4-8',
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
        onModelChange,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('claude-code', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Claude Sonnet 4\.8/ }));
    await new Promise((r) => setTimeout(r, 0));

    expect(onModelChange).toHaveBeenCalledWith('claude-sonnet-4-8', {
      providerId: 'claude-code',
      modelId: 'claude-sonnet-4-8',
    });
    await waitFor(() => {
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'claude-sonnet-4-8',
        'ws-1',
        'claude-code',
      );
    });
  });

  it('bare pick from a non-default provider group resolves the owning provider (catalog ownership)', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    const onModelChange = vi.fn();
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });
    // Catalog rows are bare for every provider — the codex group owns the
    // bare 'gpt-5-codex' row, so a pick of it must attribute to codex, not
    // blanket-attribute to the default provider (auggie).
    enabledProviderIds$.set(['auggie', 'codex']);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models:
        providerId === 'codex'
          ? [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Codex model' }]
          : [{ value: 'model-1', label: 'Model 1', description: 'A model' }],
    }));

    render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
        onModelChange,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('codex', {
        workspaceId: 'ws-1',
      });
    });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    await fireEvent.click(await screen.findByRole('option', { name: /GPT-5 Codex/ }));
    await new Promise((r) => setTimeout(r, 0));

    expect(onModelChange).toHaveBeenCalledWith('gpt-5-codex', {
      providerId: 'codex',
      modelId: 'gpt-5-codex',
    });
    await waitFor(() => {
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'gpt-5-codex',
        'ws-1',
        'codex',
      );
    });
  });

  // Legacy boundary: compound `provider:model` ids no longer exist as catalog
  // rows, but persisted selections can still carry them — the prefix must win
  // provider attribution outright.
  it('compound model pick sends the compound prefix as the explicit providerId', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });
    mockModelState.availableModels = [
      { value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' },
    ];
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' },
    ]);

    render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /GPT-5 Codex/ }));
    await new Promise((r) => setTimeout(r, 0));

    await waitFor(() => {
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'gpt-5-codex',
        'ws-1',
        'codex',
      );
    });
  });

  it('picking "Default model" drops a deferred update queued during streaming', async () => {
    const { agentClient } = await import('$features/agent/agent.client');
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'auggie' });

    const { rerender } = render(ModelPicker, {
      props: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        updateGlobalStore: true,
        deferUpdate: true,
        showDefaultOption: true,
        portal: false,
      },
    });

    // Pick an explicit model while streaming — the backend update is deferred.
    await pickModelOne();
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();

    // Then pick "Default model" — this must clear the queued deferred update.
    await fireEvent.click(screen.getAllByRole('button')[0]);
    await fireEvent.click(await screen.findByRole('option', { name: /Default model/ }));
    await new Promise((r) => setTimeout(r, 0));

    // Streaming ends: the stale deferred update must not apply.
    await rerender({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      updateGlobalStore: true,
      deferUpdate: false,
      showDefaultOption: true,
      portal: false,
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('settings context (updateGlobalDefault): a pick dispatches the global selectModel', async () => {
    render(ModelPicker, {
      props: { updateGlobalDefault: true, portal: false },
    });

    await pickModelOne();

    await waitFor(() => {
      expect(dispatchedTypes()).toContain(selectModel.type);
    });
    const selectModelActions = mockSvelteDispatch.mock.calls
      .map(([action]) => action as { type?: string; payload?: unknown })
      .filter((action) => action.type === selectModel.type);
    expect(selectModelActions[0]?.payload).toEqual(['model-1', 'auggie']);
    expect(dispatchedTypes()).not.toContain('agentSession/updateSession');
  });
});

describe('ModelPicker confirmModelChange gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'model-1', label: 'Model 1', description: 'A model' },
    ];
    providerWarnings$.set({});
    mockAgentSession$.set(undefined);
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'model-1', label: 'Model 1', description: 'A model' },
      { value: 'model-2', label: 'Model 2', description: 'Another model' },
    ]);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models: await vi.mocked(getModelsForProvider)(providerId),
    }));
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('applies the pick when the gate resolves true', async () => {
    const onModelChange = vi.fn();
    const confirmModelChange = vi.fn().mockResolvedValue(true);

    render(ModelPicker, {
      props: { selectedModel: 'model-1', onModelChange, confirmModelChange, portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 2/ }));

    await waitFor(() => {
      expect(onModelChange).toHaveBeenCalledWith('model-2', {
        providerId: 'auggie',
        modelId: 'model-2',
      });
    });
    expect(confirmModelChange).toHaveBeenCalledWith('model-1', 'model-2', {
      from: 'Model 1',
      to: 'Model 2',
      fromProviderId: 'auggie',
      toProviderId: 'auggie',
    });
  });

  it('reverts the pick and skips onModelChange when the gate resolves false', async () => {
    const onModelChange = vi.fn();
    const confirmModelChange = vi.fn().mockResolvedValue(false);

    render(ModelPicker, {
      props: { selectedModel: 'model-1', onModelChange, confirmModelChange, portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 2/ }));

    await waitFor(() => {
      expect(confirmModelChange).toHaveBeenCalledWith('model-1', 'model-2', {
        from: 'Model 1',
        to: 'Model 2',
        fromProviderId: 'auggie',
        toProviderId: 'auggie',
      });
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(onModelChange).not.toHaveBeenCalled();
    // The trigger still shows the original model after the revert.
    const trigger = screen
      .getAllByRole('button')
      .find((b) => b.textContent?.includes('Model 1') || b.textContent?.includes('Model 2'));
    expect(trigger?.textContent).toContain('Model 1');
    expect(trigger?.textContent).not.toContain('Model 2');
  });

  it('gates switching from an explicit model to "Default model" and passes null as the target', async () => {
    const onModelChange = vi.fn();
    const confirmModelChange = vi.fn().mockResolvedValue(true);

    render(ModelPicker, {
      props: {
        selectedModel: 'model-1',
        onModelChange,
        confirmModelChange,
        portal: false,
        showDefaultOption: true,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Default model/ }));

    await waitFor(() => {
      expect(confirmModelChange).toHaveBeenCalledWith('model-1', null, {
        from: 'Model 1',
        to: 'Default model',
        fromProviderId: 'auggie',
        toProviderId: 'auggie',
      });
    });
    // Confirming applies the pick: the trigger now shows "Default model".
    await waitFor(() => {
      const trigger = screen
        .getAllByRole('button')
        .find(
          (b) => b.textContent?.includes('Default model') || b.textContent?.includes('Model 1'),
        );
      expect(trigger?.textContent).toContain('Default model');
    });
  });

  it('reverts an explicit-to-default pick when the gate resolves false', async () => {
    const onModelChange = vi.fn();
    const confirmModelChange = vi.fn().mockResolvedValue(false);

    render(ModelPicker, {
      props: {
        selectedModel: 'model-1',
        onModelChange,
        confirmModelChange,
        portal: false,
        showDefaultOption: true,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Default model/ }));

    await waitFor(() => {
      expect(confirmModelChange).toHaveBeenCalledWith('model-1', null, {
        from: 'Model 1',
        to: 'Default model',
        fromProviderId: 'auggie',
        toProviderId: 'auggie',
      });
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(onModelChange).not.toHaveBeenCalled();
    const trigger = screen
      .getAllByRole('button')
      .find((b) => b.textContent?.includes('Model 1') || b.textContent?.includes('Default model'));
    expect(trigger?.textContent).toContain('Model 1');
  });

  it('does not invoke the gate when re-selecting the current model', async () => {
    const onModelChange = vi.fn();
    const confirmModelChange = vi.fn().mockResolvedValue(true);

    render(ModelPicker, {
      props: { selectedModel: 'model-1', onModelChange, confirmModelChange, portal: false },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 1/ }));

    await new Promise((r) => setTimeout(r, 0));
    expect(confirmModelChange).not.toHaveBeenCalled();
    expect(onModelChange).toHaveBeenCalledWith('model-1', {
      providerId: 'auggie',
      modelId: 'model-1',
    });
  });
});

describe('ModelPicker specialist inherit state (default-option plumbing)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'gpt5.4';
    mockModelState.loadError = null;
    mockModelState.availableModels = [
      { value: 'model-1', label: 'Model 1', description: 'A model' },
    ];
    providerWarnings$.set({});
    mockAgentSession$.set(undefined);
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'model-1', label: 'Model 1', description: 'A model' },
      { value: 'model-2', label: 'Model 2', description: 'Another model' },
    ]);
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models: await vi.mocked(getModelsForProvider)(providerId),
    }));
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it.each(['Balanced', 'Fast', 'Deep'])(
    'searches and pins %s from the saga catalog, then restores inheritance without global writes',
    async (label) => {
      const models = [
        { value: 'balanced', label: 'Balanced', isDefault: true },
        { value: 'fast', label: 'Fast' },
        { value: 'deep', label: 'Deep' },
      ];
      enabledProviderIds$.set(['codex']);
      activeProviderId$.set('codex');
      mockModelState.defaultProviderId = 'codex';
      mockModelState.availableModels = [];
      mockModelState.availableModelsProviderId = 'codex';
      vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models });
      const onModelChange = vi.fn();
      render(ModelPicker, {
        props: {
          selectedModel: null,
          defaultModelId: 'balanced',
          showDefaultOption: true,
          onModelChange,
          portal: false,
        },
      });

      await fireEvent.click(await screen.findByRole('button', { name: 'Default (Balanced)' }));
      const inherited = await screen.findByRole('option', { name: /Default model/ });
      expect(inherited.getAttribute('aria-selected')).toBe('true');
      expect(onModelChange).not.toHaveBeenCalled();
      await fireEvent.input(screen.getByRole('searchbox', { name: 'Search models...' }), {
        target: { value: label },
      });
      await fireEvent.click(await screen.findByRole('option', { name: label }));
      await waitFor(() =>
        expect(onModelChange).toHaveBeenCalledExactlyOnceWith(label.toLowerCase(), {
          providerId: 'codex',
          modelId: label.toLowerCase(),
        }),
      );

      await fireEvent.click(screen.getByRole('button', { name: label }));
      await fireEvent.click(await screen.findByRole('option', { name: /Default model/ }));
      await waitFor(() => expect(onModelChange).toHaveBeenLastCalledWith(''));
      await fireEvent.click(await screen.findByRole('button', { name: 'Default (Balanced)' }));
      expect(
        (await screen.findByRole('option', { name: /Default model/ })).getAttribute(
          'aria-selected',
        ),
      ).toBe('true');
      expect(mockSvelteDispatch.mock.calls.map(([action]) => action.type)).not.toContain(
        selectModel.type,
      );
      const { agentClient } = await import('$features/agent/agent.client');
      expect(agentClient.setModel).not.toHaveBeenCalled();
    },
  );

  it('renders the inherit state with the daemon resolvedModel preview on the trigger (no explicit pin)', async () => {
    render(ModelPicker, {
      props: {
        // Inheriting: no explicit frontmatter model — daemon preview only.
        selectedModel: undefined,
        showDefaultOption: true,
        defaultModelId: 'model-1',
        defaultOptionLabel: 'Default',
        defaultOptionDescription: 'Use the global default model',
        formatDefaultModelLabel: (model: string) => `Default (${model})`,
        portal: false,
      },
    });

    await waitFor(() => {
      const trigger = screen.getAllByRole('button').find((b) => b.textContent?.includes('Default'));
      expect(trigger?.textContent).toContain('Default (Model 1)');
    });
  });

  it('renders the pinned state from an explicit model (preview ignored)', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'model-2',
        showDefaultOption: true,
        defaultModelId: 'model-1',
        formatDefaultModelLabel: (model: string) => `Default (${model})`,
        portal: false,
      },
    });

    await waitFor(() => {
      const trigger = screen.getAllByRole('button').find((b) => b.textContent?.includes('Model'));
      expect(trigger?.textContent).toContain('Model 2');
      expect(trigger?.textContent).not.toContain('Default');
    });
  });

  it('shows the custom inherit option label/description in the dropdown', async () => {
    render(ModelPicker, {
      props: {
        selectedModel: 'model-2',
        showDefaultOption: true,
        defaultOptionLabel: 'Default',
        defaultOptionDescription: 'Use the global default model',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));

    const inheritOption = await screen.findByRole('option', {
      name: /Use the global default model/,
    });
    expect(inheritOption.textContent).toContain('Default');
  });

  it('emits onModelChange("") when the inherit option is picked', async () => {
    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: 'model-2',
        onModelChange,
        showDefaultOption: true,
        defaultOptionLabel: 'Default',
        defaultOptionDescription: 'Use the global default model',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(
      await screen.findByRole('option', { name: /Use the global default model/ }),
    );

    await waitFor(() => {
      expect(onModelChange).toHaveBeenCalledWith('');
    });
  });

  it('emits the model id unchanged when a concrete model is picked (pin path)', async () => {
    const onModelChange = vi.fn();

    render(ModelPicker, {
      props: {
        selectedModel: undefined,
        onModelChange,
        showDefaultOption: true,
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Model 2/ }));

    await waitFor(() => {
      expect(onModelChange).toHaveBeenCalledWith('model-2', {
        providerId: 'auggie',
        modelId: 'model-2',
      });
    });
  });
});

describe('ModelPicker cache hydration and explicit revalidation', () => {
  it('uses live Antigravity labels and preserves exact compound ids without effort controls', async () => {
    enabledProviderIds$.set(['antigravity']);
    activeProviderId$.set('antigravity');
    const model = { value: 'antigravity:gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)' };
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({ models: [model] });
    const onModelChange = vi.fn();
    render(ModelPicker, { props: { selectedModel: undefined, onModelChange, portal: false } });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('option', { name: /Gemini 3.7 Flash \(High\)/ }));
    await waitFor(() =>
      expect(onModelChange).toHaveBeenCalledWith('antigravity:gemini-3.7-flash-high', {
        providerId: 'antigravity',
        modelId: 'gemini-3.7-flash-high',
      }),
    );
    expect(screen.queryByRole('slider')).toBeNull();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.selectedModel = 'sonnet4.6';
    mockModelState.loadError = null;
    // The global catalog does NOT contain the selected model — only the
    // seeded providerModels cache (or a settled fetch) can resolve its label.
    mockModelState.availableModels = [];
    enabledProviderIds$.set(['auggie']);
    activeProviderId$.set('auggie');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  function seedCache(workspaceId?: string) {
    const entries = {
      auggie: {
        models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
        fetchedAt: new Date().toISOString(),
      },
    };
    if (workspaceId) mockProviderModelsState.byWorkspaceId = { [workspaceId]: entries };
    else mockProviderModelsState.byProviderId = entries;
  }

  it('shows a learned label while discovery is pending without making it selectable or inferring effort', async () => {
    mockAppStore.dispatch(
      providerModelsLoaded(
        'auggie',
        {
          models: [
            {
              value: 'sonnet4.6',
              label: 'Remembered Sonnet',
              effortLevels: ['high'],
              isDefault: true,
            },
          ],
        },
        0,
      ),
    );
    mockAppStore.dispatch(providerModelsCacheCleared());
    let finish!: (value: { models: [] }) => void;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const onModelChange = vi.fn();
    render(ModelPicker, {
      selectedModel: 'sonnet4.6',
      providerId: 'auggie',
      showReasoning: true,
      onModelChange,
      portal: false,
    });
    const trigger = screen.getByRole('button');
    expect(trigger.textContent).toContain('Remembered Sonnet');
    await fireEvent.click(trigger);
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.queryByRole('option', { name: /Remembered Sonnet/ })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    finish({ models: [] });
    await waitFor(() =>
      expect(mockProviderModelsState.requests.map.auggie?.status).toBe('success'),
    );
    expect(trigger.textContent).toContain('Remembered Sonnet');
    expect(screen.queryByRole('option', { name: /Remembered Sonnet/ })).toBeNull();
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('renders the cached label without a remount fetch and keeps it during explicit refresh', async () => {
    seedCache('ws-1');
    // The explicit refresh never settles — only the cache can resolve the label.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(() => new Promise(() => {}));

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    const button = screen.getByRole('button');
    // Trigger label resolved on the very first render: pretty name, no
    // skeleton placeholder, no loading spinner.
    expect(button.textContent).toContain('Claude Sonnet 4.6');
    expect(button.querySelector('.animate-pulse')).toBeNull();
    expect(button.querySelector('[role="status"]')).toBeNull();

    await new Promise((r) => setTimeout(r, 100));
    expect(getModelsForProviderForLoadingState).not.toHaveBeenCalled();
    await fireEvent.click(button);
    await fireEvent.click(await screen.findByRole('button', { name: /Refresh .* models/ }));
    await waitFor(() => {
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledExactlyOnceWith('auggie', {
        forceRefresh: true,
        workspaceId: 'ws-1',
      });
    });
    await new Promise((r) => setTimeout(r, 0));
    // Still resolved while the user's explicit refresh is pending.
    expect(button.textContent).toContain('Claude Sonnet 4.6');
    expect(button.querySelector('.animate-pulse')).toBeNull();
    expect(button.querySelector('[role="status"]')).toBeNull();
  });

  it('keeps the skeleton on the uncached first-boot path while the fetch is pending', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(() => new Promise(() => {}));

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await new Promise((r) => setTimeout(r, 100));
    const button = screen.getByRole('button');
    expect(button.textContent).not.toContain('Claude Sonnet 4.6');
    expect(button.querySelector('.animate-pulse')).not.toBeNull();
  });

  it('writes successful fetch results through to the cache slice', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        portal: false,
      },
    });

    await waitFor(() => {
      const writeThrough = mockSvelteDispatch.mock.calls.find(
        ([action]) => action?.type === 'providerModels/providerModelsLoaded',
      );
      expect(writeThrough).toBeTruthy();
      const [providerId, entry] = writeThrough![0].payload as [
        string,
        { models: { value: string }[]; fetchedAt: string },
      ];
      expect(providerId).toBe('auggie');
      expect(entry.models).toEqual([
        { value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' },
      ]);
      expect(Number.isNaN(Date.parse(entry.fetchedAt))).toBe(false);
    });
  });

  it('writes force-refresh (↻) results through to the cache slice', async () => {
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const refreshButton = await screen.findByRole('button', { name: /Refresh .* models/ });

    mockSvelteDispatch.mockClear();
    vi.mocked(getModelsForProviderForLoadingState).mockClear();
    await fireEvent.click(refreshButton);

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith('auggie', {
        forceRefresh: true,
      });
      const writeThrough = mockSvelteDispatch.mock.calls.find(
        ([action]) => action?.type === 'providerModels/providerModelsLoaded',
      );
      expect(writeThrough).toBeTruthy();
      expect((writeThrough![0].payload as [string, unknown])[0]).toBe('auggie');
    });
  });

  it('refetches when the cache is cleared on reconnect even though provider ids are unchanged', async () => {
    seedCache();
    vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
      models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        portal: false,
      },
    });

    await new Promise((r) => setTimeout(r, 100));
    expect(getModelsForProviderForLoadingState).not.toHaveBeenCalled();

    // Backend reconnect: the seeder dispatches providerModelsCacheCleared and
    // the map goes empty (and the clear epoch bumps). The enabled-provider
    // ids are UNCHANGED; invalidation must bypass the membership guard.
    mockAppStore.dispatch(providerModelsCacheCleared());

    await waitFor(() => {
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledExactlyOnceWith('auggie');
    });
  });

  it('refreshes a mounted workspace picker after host-context invalidation with unchanged providers', async () => {
    vi.useFakeTimers();
    try {
      seedCache('ws-1');
      vi.mocked(getModelsForProviderForLoadingState).mockResolvedValue({
        models: [{ value: 'sonnet4.6', label: 'Current host Sonnet' }],
      });
      render(ModelPicker, {
        props: { selectedModel: 'sonnet4.6', workspaceId: 'ws-1', portal: false },
      });
      const trigger = screen.getByRole('button');
      expect(trigger.textContent).toContain('Claude Sonnet 4.6');
      await tick();
      // Complete the real membership debounce before invalidation, so an
      // initial observation cannot accidentally rescue the missing reload.
      await vi.advanceTimersByTimeAsync(50);
      expect(getModelsForProviderForLoadingState).not.toHaveBeenCalled();
      const observers = mockProviderModelsState.observers;
      mockAppStore.dispatch(hostExecutionInvalidated());
      await vi.advanceTimersByTimeAsync(0);
      await tick();
      expect(trigger.textContent).toContain('Current host Sonnet');
      expect(mockProviderModelsState.observers).toBe(observers);
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledExactlyOnceWith('auggie', {
        workspaceId: 'ws-1',
      });
      expect(trigger.querySelector('.animate-pulse')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces a held mounted workspace catalog after host-context invalidation without stale rows', async () => {
    const releases: Array<(value: { models: { value: string; label: string }[] }) => void> = [];
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(resolve);
        }),
    );
    render(ModelPicker, {
      props: { selectedModel: 'sonnet4.6', workspaceId: 'ws-1', portal: false },
    });
    const trigger = screen.getByRole('button');
    await waitFor(() => expect(releases).toHaveLength(1));
    const observers = mockProviderModelsState.observers;
    mockAppStore.dispatch(hostExecutionInvalidated());
    mockAppStore.dispatch(hostExecutionInvalidated());
    expect(releases).toHaveLength(1);
    releases[0]({ models: [{ value: 'sonnet4.6', label: 'Obsolete host Sonnet' }] });
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(trigger.textContent).not.toContain('Obsolete host Sonnet');
    expect(mockProviderModelsState.byWorkspaceId?.['ws-1']?.auggie).toBeUndefined();
    releases[1]({ models: [{ value: 'sonnet4.6', label: 'Current host Sonnet' }] });
    await waitFor(() => expect(trigger.textContent).toContain('Current host Sonnet'));
    expect(mockProviderModelsState.observers).toBe(observers);
    expect(getModelsForProviderForLoadingState).toHaveBeenCalledTimes(2);
    expect(trigger.querySelector('.animate-pulse')).toBeNull();
  });

  it('discards a pre-clear response entirely (no local state, no write-through)', async () => {
    // The epoch is captured when the fetch STARTS: a clear that lands
    // mid-flight bumps the state epoch, and the settle-time epoch check
    // drops the stale response before it reaches local component state OR
    // the cache write-through. The epoch is mutated here without an
    // emitState() (no reconnect-reaction refetch) to isolate the settle-time
    // guard itself.
    let resolveFetch!: (result: {
      models: { value: string; label: string; description?: string }[];
    }) => void;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        portal: false,
      },
    });

    await waitFor(() => expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalled());

    // Epoch bumps while the response is in flight; the late settle must be
    // fully discarded.
    mockProviderModelsState.clearEpoch = 1;
    resolveFetch({
      models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
    });
    await new Promise((r) => setTimeout(r, 50));

    // No cache write-through was dispatched for the stale response…
    expect(
      mockSvelteDispatch.mock.calls.find(
        ([action]) => action?.type === 'providerModels/providerModelsLoaded',
      ),
    ).toBeUndefined();
    // …and the stale rows never reached local state (the trigger label
    // would have resolved from allProviderModels).
    expect(screen.getByRole('button').textContent).not.toContain('Claude Sonnet 4.6');
  });

  it('refetches and discards the stale response when reconnect happens during initial load (empty cache)', async () => {
    // Reconnect DURING initial load: the cache is already empty, so the map
    // never transitions non-empty → empty — only the clear epoch (which
    // increments on every providerModelsCacheCleared) signals the reconnect.
    // The in-flight pre-reconnect response must be discarded and a
    // replacement fetch must start.
    const resolvers: ((result: {
      models: { value: string; label: string; description?: string }[];
    }) => void)[] = [];
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );

    render(ModelPicker, {
      props: {
        selectedModel: 'sonnet4.6',
        portal: false,
      },
    });

    // First fetch (epoch 0) is in flight against the pre-restart daemon.
    await waitFor(() => expect(resolvers).toHaveLength(1));

    // Backend reconnect: the seeder dispatches providerModelsCacheCleared.
    // The map stays {} (empty→empty) — only the epoch moves.
    mockAppStore.dispatch(providerModelsCacheCleared());
    // Refetches are single-flight: the trailing replacement waits for the old
    // request to settle, rather than overlapping a second daemon probe.
    expect(resolvers).toHaveLength(1);

    // The stale pre-reconnect response settles late — fully discarded.
    resolvers[0]({
      models: [{ value: 'stale-model', label: 'Stale Model', description: 'Pre-reconnect' }],
    });
    await waitFor(() => expect(resolvers).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(
      mockSvelteDispatch.mock.calls.find(
        ([action]) => action?.type === 'providerModels/providerModelsLoaded',
      ),
    ).toBeUndefined();
    expect(screen.getByRole('button').textContent).not.toContain('Stale Model');

    // The post-reconnect fetch settles — applied to local state AND written
    // through with the post-clear epoch.
    resolvers[resolvers.length - 1]({
      models: [{ value: 'sonnet4.6', label: 'Claude Sonnet 4.6', description: 'Smart model' }],
    });
    await waitFor(() => {
      const writeThrough = mockSvelteDispatch.mock.calls.find(
        ([action]) => action?.type === 'providerModels/providerModelsLoaded',
      );
      expect(writeThrough).toBeTruthy();
      const [providerId, , epoch] = writeThrough![0].payload as [string, unknown, number];
      expect(providerId).toBe('auggie');
      expect(epoch).toBe(1);
    });
    expect(screen.getByRole('button').textContent).toContain('Claude Sonnet 4.6');
  });

  it('hydrates the agent-provider path (disabled effective provider) from the cache', async () => {
    // Locked/agent picker whose provider (codex) is no longer enabled: the
    // per-agent path retains its cached label while the uncached enabled
    // provider's never-settling request is pending.
    mockProviderModelsState.byWorkspaceId = {
      'ws-1': {
        codex: {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
          fetchedAt: new Date().toISOString(),
        },
      },
    };
    mockModelState.selectedModel = 'codex:gpt-5-codex';
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(() => new Promise(() => {}));

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    // Past the debounce: only the missing provider loads, while the cached
    // agent-provider catalog remains usable without another request.
    await waitFor(() => {
      expect(getModelsForProviderForLoadingState).toHaveBeenCalledExactlyOnceWith('auggie', {
        workspaceId: 'ws-1',
      });
    });
    await new Promise((r) => setTimeout(r, 0));
    // A resolved label + no spinner proves the agent path rendered the cached
    // catalog instead of flipping to loading.
    const button = screen.getByRole('button');
    expect(button.textContent).toContain('GPT-5 Codex');
    expect(button.querySelector('.animate-pulse')).toBeNull();
    expect(button.querySelector('[role="status"]')).toBeNull();

    mockAgentSession$.set(undefined);
  });

  it('writes agent-provider fetch results through to the cache slice', async () => {
    mockModelState.selectedModel = 'codex:gpt-5-codex';
    enabledProviderIds$.set(['auggie']);
    mockAgentSession$.set({ id: 'agent-1', workspaceId: 'ws-1', provider: 'codex' });
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
        };
      }
      return { models: [] };
    });

    render(ModelPicker, {
      props: {
        selectedModel: 'codex:gpt-5-codex',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });

    await waitFor(() => {
      const writeThrough = mockSvelteDispatch.mock.calls.find(
        ([action]) =>
          action?.type === 'providerModels/providerModelsLoaded' &&
          (action.payload as [string, unknown])[0] === 'codex',
      );
      expect(writeThrough).toBeTruthy();
      const entry = (writeThrough![0].payload as [string, { models: { value: string }[] }])[1];
      expect(entry.models).toEqual([
        { value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' },
      ]);
    });

    mockAgentSession$.set(undefined);
  });

  it('writes the silent-fallback retry fetch through to the cache slice', async () => {
    // The selected model's provider (auggie) has no models while another
    // enabled provider does, so the silent-fallback retry
    // is the path that recovers auggie's models — it
    // must write through like the other fetch paths.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => {
      if (providerId === 'codex') {
        return {
          models: [{ value: 'codex:gpt-5-codex', label: 'GPT-5 Codex', description: 'Smart' }],
        };
      }
      return {
        models:
          vi
            .mocked(getModelsForProviderForLoadingState)
            .mock.calls.filter(([id]) => id === 'auggie').length === 1
            ? []
            : [{ value: 'auggie:model-1', label: 'Auggie Model 1', description: 'A model' }],
      };
    });
    vi.mocked(getModelsForProvider).mockResolvedValue([
      { value: 'auggie:model-1', label: 'Auggie Model 1', description: 'A model' },
    ]);
    mockModelState.selectedModel = 'auggie:missing-model';
    enabledProviderIds$.set(['auggie', 'codex']);

    render(ModelPicker, {
      props: {
        selectedModel: 'auggie:missing-model',
        silentFallback: true,
        portal: false,
      },
    });

    await waitFor(() => {
      const writeThrough = mockSvelteDispatch.mock.calls.find(
        ([action]) =>
          action?.type === 'providerModels/providerModelsLoaded' &&
          (action.payload as [string, { models: { value: string }[] }])[1].models.some(
            (model) => model.value === 'auggie:model-1',
          ),
      );
      expect(writeThrough).toBeTruthy();
      expect((writeThrough![0].payload as [string, unknown])[0]).toBe('auggie');
    });
  });
});

vi.mock(
  '$store/renderer/slices/provider-catalog/workspace-catalog-selectors',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('$store/renderer/slices/provider-catalog/workspace-catalog-selectors')
      >();
    const { selectProviderCatalogEntries } =
      await import('$store/renderer/slices/provider-catalog/provider-catalog-selectors');
    const { createMockSelector } =
      await import('$store/renderer/utils/test-helpers/selector-runtime');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/provider-catalog/workspace-catalog-selectors')
      >()),
      selectContextProviderEntries: () =>
        derived(
          [selectProviderCatalogEntries(), providerEntriesOverride$],
          ([entries, override]) => override ?? entries,
        ),
      selectWorkspaceCatalogEpoch: () => workspaceCatalogEpoch$,
      selectContextDefaultProvider: () => readable(mockModelState.defaultProviderId),
      selectContextSelectedModel: () => readable(mockModelState.selectedModel),
      selectContextEnabledProviders: () => enabledProvidersMap$,
      selectContextProviderOrder: createMockSelector(() => providerOrder$),
      selectContextAvailableProviderIds: () => availableEnabledProviderIds$,
      selectContextListedProviderIds: () =>
        derived(
          [selectProviderCatalogEntries(), listedProviderIdsOverride$],
          ([entries, override]) => override ?? entries.map((entry) => entry.id),
        ),
      selectContextModelProviderIds: () =>
        derived(
          [hasCheckedOnce$, enabledProviderIds$, availableEnabledProviderIds$],
          ([checked, enabled, available]) => (checked ? available : enabled),
        ),
      selectContextReadinessLoaded: () => hasCheckedOnce$,
      selectContextProviderWarnings: actual.selectContextProviderWarnings,
      selectContextProviderStaleFlags: actual.selectContextProviderStaleFlags,
      selectContextProviderWarningKinds: actual.selectContextProviderWarningKinds,
    };
  },
);

describe('ModelPicker named provider profiles (§5.54)', () => {
  const WORK = {
    id: 'pwork00000001',
    providerRef: 'codex@pwork00000001',
    baseProviderId: 'codex',
    name: 'Work',
  };
  const PERSONAL = {
    id: 'ppers00000001',
    providerRef: 'codex@ppers00000001',
    baseProviderId: 'codex',
    name: 'Personal',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockModelState.loadError = null;
    // Each reference has its own models.list catalog.
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) => ({
      models:
        providerId === WORK.providerRef
          ? [{ value: 'gpt-5-work', label: 'GPT-5 Work row', description: 'Work catalog' }]
          : providerId === PERSONAL.providerRef
            ? [{ value: 'gpt-5-pers', label: 'GPT-5 Personal row', description: '' }]
            : providerId === 'codex'
              ? [{ value: 'gpt-5', label: 'GPT-5', description: 'Default catalog' }]
              : [{ value: 'gpt5.4', label: 'GPT 5.4', description: 'Auggie model' }],
    }));
    enabledProviderIds$.set(['auggie', 'codex']);
    activeProviderId$.set('auggie');
    mockModelState.defaultProviderId = 'auggie';
    mockAgentSession$.set(undefined);
  });

  afterEach(() => {
    cleanup();
    mockAgentSession$.set(undefined);
  });

  it('keeps one Codex tab with its bare label when no profiles exist', async () => {
    render(ModelPicker, { props: { selectedModel: 'gpt5.4', portal: false } });
    await fireEvent.click(screen.getByRole('button'));
    const tabs = within(screen.getByTestId('model-provider-tabs')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual([
      expect.not.stringMatching(/·/),
      expect.not.stringMatching(/·/),
    ]);
    expect(vi.mocked(getModelsForProviderForLoadingState)).not.toHaveBeenCalledWith(
      expect.stringContaining('@'),
    );
    expect(screen.queryByTestId('model-picker-profile-group')).toBeNull();
  });

  async function chooseProfile(name: string) {
    await fireEvent.click(screen.getByTestId('model-picker-profile-trigger'));
    const listboxes = await screen.findAllByRole('listbox');
    const listbox = listboxes[listboxes.length - 1];
    await fireEvent.pointerUp(within(listbox).getByRole('option', { name }), {
      pointerType: 'mouse',
    });
  }

  it('groups profiles under one provider tab, offers them in a profile select, and reports the reference on pick', async () => {
    mockCatalogProfiles.current = [WORK, PERSONAL];
    const onModelChange = vi.fn();
    render(ModelPicker, { props: { selectedModel: 'gpt5.4', portal: false, onModelChange } });

    await waitFor(() => {
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith(WORK.providerRef);
      expect(vi.mocked(getModelsForProviderForLoadingState)).toHaveBeenCalledWith(
        PERSONAL.providerRef,
      );
    });
    await fireEvent.click(screen.getByRole('button'));
    const tabs = within(screen.getByTestId('model-provider-tabs')).getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(screen.getAllByRole('tab', { name: /Codex/ })).toHaveLength(1);
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));

    const trigger = screen.getByTestId('model-picker-profile-trigger');
    expect(trigger.textContent).toMatch(/Default/);
    await fireEvent.click(trigger);
    const listboxes = await screen.findAllByRole('listbox');
    const options = within(listboxes[listboxes.length - 1])
      .getAllByRole('option')
      .map((option) => option.textContent?.trim());
    expect(options).toEqual(['Default', 'Work', 'Personal']);
    await fireEvent.click(trigger);

    await chooseProfile('Work');
    expect((await screen.findByTestId('model-picker-profile-group')).textContent).toMatch(
      /Codex.*Work/,
    );
    await fireEvent.click(await screen.findByRole('option', { name: /GPT-5 Work row/ }));

    expect(onModelChange).toHaveBeenLastCalledWith('gpt-5-work', {
      providerId: WORK.providerRef,
      modelId: 'gpt-5-work',
    });
  });

  it('keeps the browsed profile when switching provider tabs and back', async () => {
    mockCatalogProfiles.current = [WORK, PERSONAL];
    render(ModelPicker, { props: { selectedModel: 'gpt5.4', portal: false } });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    await chooseProfile('Personal');
    const tabs = within(screen.getByTestId('model-provider-tabs')).getAllByRole('tab');
    const other = tabs.find((tab) => !/Codex/.test(tab.getAttribute('aria-label') ?? ''));
    await fireEvent.click(other!);
    expect(screen.queryByTestId('model-picker-profile-trigger')).toBeNull();
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));
    expect(screen.getByTestId('model-picker-profile-trigger').textContent).toMatch(/Personal/);
  });

  it('shows the selected profile with the model, and follows a rename without changing identity', async () => {
    mockCatalogProfiles.current = [WORK];
    const view = render(ModelPicker, {
      props: { selectedModel: 'gpt-5-work', providerId: WORK.providerRef, portal: false },
    });
    const trigger = screen.getByRole('button');
    await waitFor(() =>
      expect(screen.getByTestId('model-picker-profile').textContent).toBe('Work'),
    );
    const accessible = trigger.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '';
    expect(accessible).toMatch(/GPT-5 Work row.*Codex.*Work/);

    // Rename: the catalog lists the same reference under a new name.
    mockCatalogProfiles.current = [{ ...WORK, name: 'Client A' }];
    (mockAppStore as unknown as { emitState: () => void }).emitState();
    await view.rerender({ selectedModel: 'gpt-5-work', providerId: WORK.providerRef });
    await waitFor(() =>
      expect(screen.getByTestId('model-picker-profile').textContent).toBe('Client A'),
    );
    expect(vi.mocked(getModelsForProviderForLoadingState)).not.toHaveBeenCalledWith(
      expect.stringMatching(/Client A/),
    );
  });

  it('keeps the profile name in the accessible label when the trigger hides it', async () => {
    mockCatalogProfiles.current = [WORK];
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        providerId: WORK.providerRef,
        portal: false,
        showProfileName: false,
      },
    });
    const trigger = screen.getByRole('button');
    await waitFor(() => {
      const value = trigger.querySelector('[aria-label]');
      expect(value?.getAttribute('aria-label') ?? '').toMatch(/GPT-5 Work row.*Codex.*Work/);
    });
    expect(screen.queryByTestId('model-picker-profile')).toBeNull();
  });

  it('shows a placeholder, not "Removed profile", while the workspace profiles load', async () => {
    mockCatalogProfiles.current = [WORK];
    mockPendingWorkspaceCatalogs.current = ['ws-1'];
    try {
      render(ModelPicker, {
        props: {
          selectedModel: 'gpt-5-work',
          providerId: WORK.providerRef,
          workspaceId: 'ws-1',
          portal: false,
        },
      });
      await waitFor(() => expect(screen.getByTestId('model-picker-profile-loading')).toBeTruthy());
      expect(screen.queryByTestId('model-picker-profile')).toBeNull();
      expect(screen.getByRole('button').textContent).not.toMatch(/Removed profile/);

      // The snapshot lands: the placeholder becomes the profile's name.
      mockPendingWorkspaceCatalogs.current = [];
      (mockAppStore as unknown as { emitState: () => void }).emitState();
      await waitFor(() =>
        expect(screen.getByTestId('model-picker-profile').textContent).toBe('Work'),
      );
      expect(screen.queryByTestId('model-picker-profile-loading')).toBeNull();
    } finally {
      mockPendingWorkspaceCatalogs.current = [];
    }
  });

  it('still reports a removed profile once the workspace profiles have loaded', async () => {
    mockCatalogProfiles.current = [];
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        providerId: WORK.providerRef,
        workspaceId: 'ws-1',
        portal: false,
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId('model-picker-profile').textContent).toBe('Removed profile'),
    );
    expect(screen.queryByTestId('model-picker-profile-loading')).toBeNull();
  });

  it('leaves the original configuration unlabeled once its provider has profiles', async () => {
    mockCatalogProfiles.current = [WORK];
    render(ModelPicker, { props: { selectedModel: 'gpt-5', providerId: 'codex', portal: false } });
    await waitFor(() => expect(screen.getByRole('button').textContent).toMatch(/GPT-5/));
    expect(screen.queryByTestId('model-picker-profile')).toBeNull();
    const accessible =
      screen.getByRole('button').querySelector('[aria-label]')?.getAttribute('aria-label') ?? '';
    expect(accessible).not.toMatch(/Default|Codex/);
  });

  it('shows a renamed original configuration by its name', async () => {
    mockCatalogProfiles.current = [WORK];
    mockCatalogDefaultNames.current = { codex: 'Main' };
    render(ModelPicker, { props: { selectedModel: 'gpt-5', providerId: 'codex', portal: false } });
    await waitFor(() =>
      expect(screen.getByTestId('model-picker-profile').textContent).toBe('Main'),
    );
  });

  it('asks for a replacement instead of switching accounts when the profile was removed', async () => {
    mockCatalogProfiles.current = [];
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: WORK.providerRef,
      model: 'gpt-5-work',
    });
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Choose another model/);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const { agentClient } = await import('$features/agent/agent.client');
    expect(vi.mocked(agentClient.setModel)).not.toHaveBeenCalled();
  });

  it('shows the daemon-reported replacement requirement for a disabled base provider', async () => {
    mockCatalogProfiles.current = [WORK];
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: WORK.providerRef,
      model: 'gpt-5-work',
      providerReplacementRequired: { providerRef: WORK.providerRef, reason: 'provider-disabled' },
    } as never);
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Choose another model/);
    // Settings > Agents toggles the base provider, so the message names it.
    expect(alert.textContent).toMatch(/OpenAI Codex is disabled/);
    expect(alert.textContent).not.toMatch(/Work/);
  });

  it('drops a replacement prompt once the session runs another configuration', async () => {
    mockCatalogProfiles.current = [WORK];
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5',
      providerReplacementRequired: { providerRef: WORK.providerRef, reason: 'profile-missing' },
    } as never);
    render(ModelPicker, {
      props: { selectedModel: 'gpt-5', agentId: 'agent-1', workspaceId: 'ws-1', portal: false },
    });
    await fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('listbox');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('marks a signed-out profile in the profile select and group without hiding it', async () => {
    mockCatalogProfiles.current = [WORK, PERSONAL];
    const { providerSettingsReducer, initialState, providerProfileSummaryStatusChanged } =
      await import('$store/renderer/slices/provider-settings/provider-settings-slice');
    mockProviderSettingsState.current = providerSettingsReducer(
      initialState,
      providerProfileSummaryStatusChanged(WORK.id, 'error'),
    );
    render(ModelPicker, { props: { selectedModel: 'gpt5.4', portal: false } });
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(screen.getByRole('tab', { name: /Codex/ }));

    await fireEvent.click(screen.getByTestId('model-picker-profile-trigger'));
    const listboxes = await screen.findAllByRole('listbox');
    const listbox = listboxes[listboxes.length - 1];
    expect(within(listbox).getByRole('option', { name: /Work.*Not signed in/ })).toBeTruthy();
    expect(within(listbox).getByRole('option', { name: 'Personal' })).toBeTruthy();
    await fireEvent.pointerUp(within(listbox).getByRole('option', { name: /Work/ }), {
      pointerType: 'mouse',
    });

    expect(screen.getByRole('tab', { name: /Codex/ }).getAttribute('aria-label')).toMatch(
      /Not signed in/,
    );
    const notice = await screen.findByTestId('model-picker-profile-signed-out');
    expect(notice.textContent).toMatch(/Not signed in/);
    // Still selectable: the cue never hides the profile's models.
    expect(await screen.findByRole('option', { name: /GPT-5 Work row/ })).toBeTruthy();
  });

  it('asks for a non-forced sign-in check of each listed profile', async () => {
    mockCatalogProfiles.current = [WORK];
    render(ModelPicker, { props: { selectedModel: 'gpt5.4', portal: false } });
    await waitFor(() =>
      expect(mockSvelteDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'providerProfiles/summaryStatusesEnsured',
          payload: [[{ id: WORK.id, providerRef: WORK.providerRef }]],
        }),
      ),
    );
  });

  it('shows the Codex default-list notice in the open picker for a profile catalog, and not for a stale one', async () => {
    mockCatalogProfiles.current = [WORK];
    let stale = false;
    vi.mocked(getModelsForProviderForLoadingState).mockImplementation(async (providerId) =>
      providerId === WORK.providerRef
        ? {
            models: [{ value: 'gpt-5-work', label: 'GPT-5 Work row', description: '' }],
            warning: 'Codex not installed; using static model list',
            // Kept on the stale answer too: the stale rule still wins.
            warningKind: 'cli-missing' as const,
            ...(stale ? { stale: true } : {}),
          }
        : { models: [{ value: 'gpt-5', label: 'GPT-5', description: '' }] },
    );
    enabledProviderIds$.set(['codex']);
    const view = render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        providerId: WORK.providerRef,
        variant: 'default',
        portal: false,
      },
    });
    await waitFor(() => expect(get(providerWarnings$)).toHaveProperty(WORK.providerRef));
    expect(screen.queryByText('Showing default model list.')).toBeNull();
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('tab', { name: /Work/ }));
    expect(await screen.findByText('Showing default model list.')).toBeTruthy();
    view.unmount();

    stale = true;
    providerWarnings$.set({});
    Object.assign(mockProviderModelsState, providerModelsInitialState);
    mockProviderModelsState.byProviderId = {};
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        providerId: WORK.providerRef,
        variant: 'default',
        portal: false,
      },
    });
    await waitFor(() => expect(get(providerStaleFlags$)[WORK.providerRef]).toBe(true));
    await fireEvent.click(screen.getByRole('button'));
    await fireEvent.click(await screen.findByRole('tab', { name: /Work/ }));
    expect(await screen.findByRole('option', { name: /GPT-5 Work row/ })).toBeTruthy();
    expect(screen.queryByText('Showing default model list.')).toBeNull();
  });

  it('names the base provider when a selected profile is disabled through it', async () => {
    mockCatalogProfiles.current = [WORK];
    enabledProvidersMap$.set({ codex: false });
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: WORK.providerRef,
      model: 'gpt-5-work',
    });
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5-work',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/OpenAI Codex is disabled/);
    expect(alert.textContent).not.toMatch(/Codex · Work is disabled/);
  });

  it.each([
    [true, /Restart Intent/],
    [false, /machine running this provider/],
  ])(
    'shows Using earlier settings with owner-specific restart guidance (app-owned=%s)',
    async (appOwned, guidance) => {
      mockDaemonAppOwned.current = appOwned;
      mockCatalogProfiles.current = [WORK];
      mockAgentSession$.set({
        id: 'agent-1',
        workspaceId: 'ws-1',
        provider: WORK.providerRef,
        model: 'gpt-5-work',
        usingEarlierProfileSettings: true,
      } as never);
      render(ModelPicker, {
        props: {
          selectedModel: 'gpt-5-work',
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          portal: false,
        },
      });
      const trigger = screen.getByRole('button');
      await waitFor(() =>
        expect(trigger.querySelector('[aria-label]')?.getAttribute('aria-label')).toMatch(
          /earlier settings/,
        ),
      );
      await fireEvent.click(trigger);
      const notice = await screen.findByTestId('model-picker-earlier-settings');
      expect(within(notice).getByRole('status').textContent).toMatch(guidance);
    },
  );

  it('switches an agent to a profile through agent.setModel with the profile reference', async () => {
    mockCatalogProfiles.current = [WORK];
    activeProviderId$.set('codex');
    mockModelState.defaultProviderId = 'codex';
    mockAgentSession$.set({
      id: 'agent-1',
      workspaceId: 'ws-1',
      provider: 'codex',
      model: 'gpt-5',
    });
    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5',
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        updateGlobalStore: true,
        portal: false,
      },
    });
    await fireEvent.click(screen.getByRole('button'));
    await chooseProfile('Work');
    await fireEvent.click(await screen.findByRole('option', { name: /GPT-5 Work row/ }));
    const { agentClient } = await import('$features/agent/agent.client');
    await waitFor(() =>
      expect(vi.mocked(agentClient.setModel)).toHaveBeenCalledWith(
        'agent-1',
        'gpt-5-work',
        'ws-1',
        WORK.providerRef,
      ),
    );
  });
});

describe('ModelPicker provider ordering', () => {
  it('orders provider rail tabs according to providers.order and reacts to updates', async () => {
    hasCheckedOnce$.set(true);
    availableProviderOverride$.set(['auggie', 'claude-code', 'codex']);
    enabledProvidersMap$.set({ auggie: true, 'claude-code': true, codex: true });
    providerOrder$.set(['codex', 'claude-code', 'auggie']);

    render(ModelPicker, {
      props: {
        selectedModel: 'gpt-5',
        providerId: 'codex',
        portal: false,
      },
    });

    await fireEvent.click(screen.getByRole('button'));
    const tabLabels = () =>
      within(screen.getByTestId('model-provider-tabs'))
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label'));

    await waitFor(() =>
      expect(tabLabels()).toEqual(['OpenAI Codex', 'Anthropic Claude Code', 'Augment Auggie']),
    );

    providerOrder$.set(['claude-code', 'auggie', 'codex']);
    await waitFor(() =>
      expect(tabLabels()).toEqual(['Anthropic Claude Code', 'Augment Auggie', 'OpenAI Codex']),
    );
  });
});
