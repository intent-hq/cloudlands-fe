import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreState } from '$store/renderer/types';
import type { ProviderAvailabilityResult } from '$features/providers/provider-availability.client';

interface MockSpecialist {
  id: string;
  name: string;
  description: string;
  codingAgent?: string;
  defaultModel?: string;
  defaultBehaviorPrompt?: string;
}

const mockState = vi.hoisted(() => ({
  availability: {
    hasAnyProvider: true,
    providers: {
      auggie: { available: true, authenticated: true },
      claudeCode: { available: false, authenticated: undefined as boolean | undefined },
      codex: { available: false, authenticated: undefined as boolean | undefined },
      cortex: { available: false, authenticated: undefined as boolean | undefined },
      opencode: { available: false, authenticated: undefined as boolean | undefined },
      droid: { available: false, authenticated: undefined as boolean | undefined },
      grok: { available: false, authenticated: undefined as boolean | undefined },
      mock: { available: false, authenticated: undefined as boolean | undefined },
      pi: { available: false, authenticated: undefined as boolean | undefined },
    },
    hiddenProviders: [] as string[],
  } as ProviderAvailabilityResult,
  activeProviderId: 'auggie',
  selectedModel: '',
  selectedModelByProvider: {} as Record<string, string>,
  availableModels: [] as Array<{ value: string; label: string; description?: string }>,
  modelsByProvider: {} as Record<
    string,
    Array<{ value: string; label: string; description?: string }>
  >,
  userOverrides: { modelOverrides: {} as Record<string, string> },
  specialists: [
    {
      id: 'developer',
      name: 'Developer',
      description: 'Builds features end to end',
      defaultBehaviorPrompt: 'developer-prompt',
    },
  ] as MockSpecialist[],
}));

vi.mock('$features/providers/provider-availability.client', () => ({
  getProviderAvailability: vi.fn(() => Promise.resolve(mockState.availability)),
}));

function makeSelector<R, A extends unknown[]>(fn: (...args: A) => R) {
  const s = ((..._args: unknown[]) => undefined) as unknown as {
    (..._args: unknown[]): unknown;
    select: (state: StoreState, ...args: A) => R;
    effect: (...args: A) => unknown;
    withStore: () => unknown;
  };
  s.select = (_state, ...args: A) => fn(...args);
  s.effect = () => undefined;
  s.withStore = () => s;
  return s;
}

vi.mock(
  '$store/renderer/slices/provider-settings/provider-settings-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    selectActiveProviderId: makeSelector(() => mockState.activeProviderId),
  }),
);

vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: makeSelector(() => mockState.specialists),
  selectEffectiveBehaviorPrompt: makeSelector(
    (_specialistId: string) => mockState.specialists[0]?.defaultBehaviorPrompt ?? '',
  ),
  selectUserOverrides: makeSelector(() => mockState.userOverrides),
}));

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectSelectedModel: makeSelector(
    (providerId?: string) =>
      (providerId ? mockState.selectedModelByProvider[providerId] : undefined) ??
      mockState.selectedModel,
  ),
  selectAvailableModels: makeSelector(() => mockState.availableModels),
}));

vi.mock('$store/renderer/slices/model/model-utils', () => ({
  getModelsForProvider: vi.fn((providerId: string) =>
    Promise.resolve(mockState.modelsByProvider[providerId] ?? []),
  ),
}));

vi.mock('$store/renderer/slices/model/model-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-slice')>()),
  reloadModelsForProvider: vi.fn(() => ({ type: 'model/reloadModelsForProvider' })),
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => {},
    dispatch: vi.fn(),
  });
});

vi.mock('$lib/utils/client-logger', () => ({
  createLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

import { resolveOnboardingModel } from './resolve-onboarding-model';
import {
  initialState as providerCatalogInitialState,
  providerCatalogLoaded,
  providerCatalogReducer,
} from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { MOCK_PROVIDER_CATALOG } from '../../../test/fixtures/provider-catalog.fixture';
import { getProviderAvailability } from '$features/providers/provider-availability.client';
import { withBackendDaemonMode, withLegacyPrincipal } from '../../../test/fixtures/principal-state';
import { withHostEnabledProviders } from '../../../test/fixtures/host-enabled-providers';

// The resolver reads the default provider + tier tables straight off
// state.providerCatalog (real selectors, not mocked) — hydrate it. The
// effective default provider is settings-derived (never fabricated from the
// catalog), so model.defaultProviderId mirrors the mocked active provider.
const fakeState = {
  providerCatalog: providerCatalogReducer(
    providerCatalogInitialState,
    providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
  ),
  providerSettings: { enabledProviders: {} },
  get model() {
    return { defaultProviderId: mockState.activeProviderId };
  },
} as unknown as StoreState;

function setAvailability(
  overrides: Partial<
    Record<
      keyof ProviderAvailabilityResult['providers'],
      { available: boolean; authenticated?: boolean }
    >
  >,
) {
  const base: ProviderAvailabilityResult['providers'] = {
    auggie: { available: false, authenticated: undefined },
    claudeCode: { available: false, authenticated: undefined },
    codex: { available: false, authenticated: undefined },
    cortex: { available: false, authenticated: undefined },
    opencode: { available: false, authenticated: undefined },
    droid: { available: false, authenticated: undefined },
    grok: { available: false, authenticated: undefined },
    unsloth: { available: false, authenticated: undefined },
    mock: { available: false, authenticated: undefined },
    pi: { available: false, authenticated: undefined },
  };
  for (const [key, value] of Object.entries(overrides)) {
    base[key as keyof typeof base] = value;
  }
  mockState.availability = {
    hasAnyProvider: Object.values(base).some((p) => p.available),
    providers: base,
    hiddenProviders: [],
  };
}

describe('resolveOnboardingModel', () => {
  it.each(['active', 'specialist', 'model'])(
    'honors an explicit Antigravity %s choice',
    async (choice) => {
      mockState.activeProviderId = choice === 'active' ? 'antigravity' : '';
      if (choice === 'specialist') mockState.specialists[0].codingAgent = 'antigravity';
      setAvailability({
        antigravity: { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      const pick = choice === 'model' ? { provider: 'antigravity', model: 'model-a' } : undefined;
      expect((await resolveOnboardingModel(fakeState, pick)).provider).toBe('antigravity');
    },
  );

  beforeEach(() => {
    vi.clearAllMocks();
    setAvailability({ auggie: { available: true, authenticated: true } });
    mockState.activeProviderId = 'auggie';
    mockState.selectedModel = '';
    mockState.selectedModelByProvider = {};
    mockState.availableModels = [];
    mockState.modelsByProvider = {};
    mockState.userOverrides = { modelOverrides: {} };
    mockState.specialists = [
      {
        id: 'developer',
        name: 'Developer',
        description: 'Builds features end to end',
        defaultBehaviorPrompt: 'developer-prompt',
      },
    ];
  });

  it('returns auggie with no model (daemon resolves the default) when only auggie is installed and authenticated', async () => {
    setAvailability({ auggie: { available: true, authenticated: true } });
    mockState.activeProviderId = 'auggie';

    const result = await resolveOnboardingModel(fakeState);

    expect(result.provider).toBe('auggie');
    expect(result.model).toBeUndefined();
    expect(result.specialistId).toBe('developer');
    expect(result.specialistName).toBe('Developer');
  });

  it('keeps Developer with the bundled name when the specialist list has not loaded yet (empty)', async () => {
    mockState.specialists = [];

    const result = await resolveOnboardingModel(fakeState);

    expect(result.specialistId).toBe('developer');
    expect(result.specialistName).toBeTruthy();
    expect(result.specialistName).not.toBe('developer');
  });

  it('falls back to General (null specialist) when a loaded specialist list lacks the Developer', async () => {
    mockState.specialists = [
      {
        id: 'spec-writer',
        name: 'Coordinator',
        description: 'Plans and delegates',
        defaultBehaviorPrompt: 'coordinator-prompt',
      },
    ];
    mockState.userOverrides = { modelOverrides: { developer: 'auggie:fable-5' } };

    const result = await resolveOnboardingModel(fakeState);

    expect(result.specialistId).toBeNull();
    expect(result.specialistName).toBeUndefined();
    expect(result.behaviorPrompt).toBeUndefined();
    // A Developer-scoped model override must not leak onto the General agent.
    expect(result.model).toBeUndefined();
    expect(result.provider).toBe('auggie');
  });

  it('uses the resolved catalog name for the Developer (file/project override)', async () => {
    mockState.specialists = [
      {
        id: 'developer',
        name: 'Team Builder',
        description: 'Project-overridden developer',
        defaultBehaviorPrompt: 'custom-developer-prompt',
      },
    ];

    const result = await resolveOnboardingModel(fakeState);

    expect(result.specialistId).toBe('developer');
    expect(result.specialistName).toBe('Team Builder');
  });

  it('returns opencode with no model when only opencode is installed and active', async () => {
    setAvailability({ opencode: { available: true, authenticated: true } });
    mockState.activeProviderId = 'opencode';

    const result = await resolveOnboardingModel(fakeState);

    expect(result.provider).toBe('opencode');
    expect(result.model).toBeUndefined();
  });

  it('returns claude-code with no model when claude-code is active alongside opencode', async () => {
    setAvailability({
      claudeCode: { available: true, authenticated: true },
      opencode: { available: true, authenticated: true },
    });
    mockState.activeProviderId = 'claude-code';

    const result = await resolveOnboardingModel(fakeState);

    expect(result.provider).toBe('claude-code');
    expect(result.model).toBeUndefined();
  });

  it('throws when user-explicit active provider is stale and not installed', async () => {
    // User previously picked claude-code but it is no longer installed. Per
    // launch-day hardening, we must NOT silently switch them to auggie —
    // surface the error so the onboarding page can show a visible failure.
    setAvailability({ auggie: { available: true, authenticated: true } });
    mockState.activeProviderId = 'claude-code';

    await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/claude-code/);
  });

  it('falls back to an honest unresolved provider when nothing is installed and nothing was picked', async () => {
    // No usable provider, no explicit pick (providers.active unset): the
    // resolver must not fabricate auggie — it returns the settings-derived
    // default, which is '' (unresolved) here.
    setAvailability({});
    mockState.activeProviderId = '';

    const result = await resolveOnboardingModel(fakeState);

    expect(result.provider).toBe('');
    expect(result.model).toBeUndefined();
  });

  it('throws when the explicitly picked auggie is not installed (explicit picks are never silently kept alive)', async () => {
    // providers.active = 'auggie' is an explicit user pick like any other
    // provider — when unusable it surfaces an error instead of silently
    // proceeding.
    setAvailability({});
    mockState.activeProviderId = 'auggie';

    await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/auggie/);
  });

  it('throws when user-explicit opencode is installed but explicitly not authenticated', async () => {
    // `authenticated: false` is an explicit negative — reject even for
    // user-explicit selection (distinct from `undefined`, which is merely
    // inconclusive).
    setAvailability({
      auggie: { available: true, authenticated: true },
      opencode: { available: true, authenticated: false },
    });
    mockState.activeProviderId = 'opencode';

    await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/opencode/);
  });

  it('honors user-explicit opencode when authenticated=undefined (no model — daemon resolves)', async () => {
    // Finding A mitigation: `checkOpenCodeReady` probe was inconclusive
    // (10s timeout on a slow machine), but the CLI is installed and the
    // user explicitly clicked the opencode card — trust their selection.
    setAvailability({
      auggie: { available: true, authenticated: true },
      opencode: { available: true, authenticated: undefined },
    });
    mockState.activeProviderId = 'opencode';

    const result = await resolveOnboardingModel(fakeState);

    expect(result.provider).toBe('opencode');
    expect(result.model).toBeUndefined();
  });

  it('throws when user-explicit opencode is not installed even though auggie is usable', async () => {
    // Change 3: never silently switch to auggie when the user explicitly
    // picked a non-default provider that turns out to be unavailable.
    setAvailability({
      auggie: { available: true, authenticated: true },
    });
    mockState.activeProviderId = 'opencode';

    await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/opencode/);
  });

  describe('user-selected Pi provider (provider propagation regression)', () => {
    const PI_MODEL = 'pi:anthropic/claude-opus-4.7';

    // Mirrors a Developer file specialist that pins auggie/fable-5.
    const pinnedDeveloper = (): void => {
      mockState.specialists = [
        {
          id: 'developer',
          name: 'Developer',
          description: 'Builds features end to end',
          codingAgent: 'auggie',
          defaultModel: 'fable-5',
          defaultBehaviorPrompt: 'developer-prompt',
        },
      ];
    };

    it('routes to pi with no model (daemon resolves) when the user explicitly picked pi', async () => {
      pinnedDeveloper();
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: true },
      });
      mockState.activeProviderId = 'pi';
      mockState.selectedModelByProvider = { pi: PI_MODEL };

      const result = await resolveOnboardingModel(fakeState);

      expect(result.provider).toBe('pi');
      // The specialist frontmatter pin (auggie/fable-5) must not leak onto
      // pi; the daemon's provider-guarded resolver handles it.
      expect(result.model).toBeUndefined();
    });

    it('honors user-explicit pi under the relaxed auth gate (authenticated=undefined)', async () => {
      pinnedDeveloper();
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: undefined },
      });
      mockState.activeProviderId = 'pi';

      const result = await resolveOnboardingModel(fakeState);

      expect(result.provider).toBe('pi');
      expect(result.model).toBeUndefined();
    });

    it('routes to auggie with no model when the user made no explicit provider change', async () => {
      pinnedDeveloper();
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: true },
      });
      // activeProviderId stays at the default — the user never picked pi
      // explicitly, even though a pi model is stored in the model slice.
      mockState.activeProviderId = 'auggie';
      mockState.selectedModelByProvider = { pi: PI_MODEL };

      const result = await resolveOnboardingModel(fakeState);

      expect(result.provider).toBe('auggie');
      // The daemon resolves the specialist frontmatter pin (fable-5) itself.
      expect(result.model).toBeUndefined();
    });

    it('throws when user-explicit pi is not installed (no silent auggie fallback)', async () => {
      pinnedDeveloper();
      setAvailability({ auggie: { available: true, authenticated: true } });
      mockState.activeProviderId = 'pi';

      await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/'pi'/);
    });

    it('throws when user-explicit pi is installed but explicitly not authenticated', async () => {
      pinnedDeveloper();
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: false },
      });
      mockState.activeProviderId = 'pi';

      await expect(resolveOnboardingModel(fakeState)).rejects.toThrow(/'pi'/);
    });
  });

  describe('specialist user model override (explicit pick)', () => {
    it('submits the override when it belongs to the resolved provider', async () => {
      setAvailability({ auggie: { available: true, authenticated: true } });
      mockState.activeProviderId = 'auggie';
      mockState.userOverrides = { modelOverrides: { developer: 'sonnet4.5' } };

      const result = await resolveOnboardingModel(fakeState);

      expect(result.provider).toBe('auggie');
      expect(result.model).toBe('sonnet4.5');
    });

    it('drops a cross-provider override instead of leaking it', async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        claudeCode: { available: true, authenticated: true },
      });
      // User explicitly selected claude-code; the stale compound override
      // belongs to auggie. (A bare override id would attribute to the
      // effective default — claude-code here — by design; only an explicit
      // cross-provider prefix is droppable.)
      mockState.activeProviderId = 'claude-code';
      mockState.userOverrides = { modelOverrides: { developer: 'auggie:fable-5' } };

      const result = await resolveOnboardingModel(fakeState);

      expect(result.provider).toBe('claude-code');
      expect(result.model).toBeUndefined();
    });
  });

  describe('user-selected model override (onboarding prompt-step picker)', () => {
    it('returns the picked model with its provider leg, bypassing all other resolution', async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: true },
      });
      mockState.activeProviderId = 'auggie';

      const result = await resolveOnboardingModel(fakeState, {
        model: 'anthropic/claude-opus-4.7',
        provider: 'pi',
      });

      expect(result.provider).toBe('pi');
      expect(result.model).toBe('anthropic/claude-opus-4.7');
      expect(result.specialistId).toBe('developer');
      expect(result.specialistName).toBe('Developer');
      expect(result.behaviorPrompt).toBe('developer-prompt');
    });

    it('splits a legacy compound pick without a provider leg at the boundary', async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: true },
      });
      mockState.activeProviderId = 'auggie';

      const result = await resolveOnboardingModel(fakeState, {
        model: 'pi:anthropic/claude-opus-4.7',
      });

      expect(result.provider).toBe('pi');
      expect(result.model).toBe('anthropic/claude-opus-4.7');
    });

    it('attributes a bare model id without a provider leg to the default provider', async () => {
      setAvailability({ auggie: { available: true, authenticated: true } });
      mockState.activeProviderId = 'auggie';

      const result = await resolveOnboardingModel(fakeState, { model: 'sonnet4.5' });

      expect(result.provider).toBe('auggie');
      expect(result.model).toBe('sonnet4.5');
    });

    it('wins over a specialist model override', async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        opencode: { available: true, authenticated: true },
      });
      mockState.activeProviderId = 'auggie';
      mockState.userOverrides = { modelOverrides: { developer: 'opencode:x' } };

      const result = await resolveOnboardingModel(fakeState, {
        model: 'opus4.7',
        provider: 'auggie',
      });

      expect(result.provider).toBe('auggie');
      expect(result.model).toBe('opus4.7');
    });

    it('honors the pick under the relaxed auth gate (authenticated=undefined)', async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        opencode: { available: true, authenticated: undefined },
      });
      mockState.activeProviderId = 'auggie';

      const result = await resolveOnboardingModel(fakeState, {
        model: 'anthropic/claude-4',
        provider: 'opencode',
      });

      expect(result.provider).toBe('opencode');
      expect(result.model).toBe('anthropic/claude-4');
    });

    it("throws when the picked model's provider is not installed (no silent switch)", async () => {
      setAvailability({ auggie: { available: true, authenticated: true } });
      mockState.activeProviderId = 'auggie';

      await expect(
        resolveOnboardingModel(fakeState, { model: 'anthropic/claude-opus-4.7', provider: 'pi' }),
      ).rejects.toThrow(/'pi'/);
    });

    it("throws when the picked model's provider is explicitly not authenticated", async () => {
      setAvailability({
        auggie: { available: true, authenticated: true },
        pi: { available: true, authenticated: false },
      });
      mockState.activeProviderId = 'auggie';

      await expect(
        resolveOnboardingModel(fakeState, { model: 'anthropic/claude-opus-4.7', provider: 'pi' }),
      ).rejects.toThrow(/'pi'/);
    });
  });

  // PROTOCOL provider-profiles.md → "Profiles on an orchestrator": the backend
  // checks no provider CLI (discovery reports none), yet every enabled provider
  // can be used — its machines run it. Onboarding must not read the raw probe.
  describe('on an orchestrator', () => {
    function orchestratorState(enabledProviders: Record<string, boolean>): StoreState {
      // The host's list mirrors what it derives from the saved providers.enabled.
      const hostEnabled = Object.entries(enabledProviders)
        .filter(([, on]) => on)
        .map(([id]) => id);
      return withHostEnabledProviders(
        withBackendDaemonMode(
          withLegacyPrincipal({
            providerCatalog: fakeState.providerCatalog,
            providerSettings: { enabledProviders },
            model: { defaultProviderId: '' },
            agentAvailability: { providerStatusMap: {}, hiddenProviders: [] },
          }),
          'orchestrator',
        ),
        hostEnabled,
      );
    }

    beforeEach(() => {
      // The raw backend probe on an orchestrator: nothing installed.
      setAvailability({});
    });

    it('honors the provider picked on the welcome step without a local probe', async () => {
      mockState.activeProviderId = 'claude-code';

      const result = await resolveOnboardingModel(orchestratorState({ 'claude-code': true }));

      expect(result.provider).toBe('claude-code');
      expect(getProviderAvailability).not.toHaveBeenCalled();
    });

    it('auto-picks an enabled provider when none was picked', async () => {
      mockState.activeProviderId = '';

      const result = await resolveOnboardingModel(
        orchestratorState({ codex: true, 'claude-code': false }),
      );

      expect(result.provider).toBe('codex');
      expect(getProviderAvailability).not.toHaveBeenCalled();
    });

    it('accepts a prompt-step model pick for a catalog provider', async () => {
      mockState.activeProviderId = 'codex';

      const result = await resolveOnboardingModel(orchestratorState({ codex: true }), {
        model: 'gpt-5',
        provider: 'codex',
      });

      expect(result).toMatchObject({ provider: 'codex', model: 'gpt-5' });
      expect(getProviderAvailability).not.toHaveBeenCalled();
    });

    it('starts with the profile saved on the connect step', async () => {
      mockState.activeProviderId = 'codex@p1';

      const result = await resolveOnboardingModel(orchestratorState({ codex: true }));

      expect(result.provider).toBe('codex@p1');
    });

    it('still rejects a provider the catalog does not have', async () => {
      mockState.activeProviderId = 'not-a-provider';

      await expect(resolveOnboardingModel(orchestratorState({}))).rejects.toThrow(
        /'not-a-provider'/,
      );
    });
  });
});
