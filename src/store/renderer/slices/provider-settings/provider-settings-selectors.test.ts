import { describe, expect, it } from 'vitest';
import type { StoreState } from '../../types';
import type { ProviderStatus } from '../agent-availability/agent-availability-types';
import {
  agentAvailabilityReducer,
  checkAllProvidersComplete,
  checkSingleProviderRequested,
  checkSingleProviderSuccess,
  initialState as agentAvailabilityInitialState,
  setAllProvidersLoading,
} from '../agent-availability/agent-availability-slice';
import { selectHasCheckedOnce } from '../agent-availability/agent-availability-selectors';
import {
  initialState as modelInitialState,
  hydrateDefaultProvider,
  modelReducer,
} from '../model/model-slice';
import {
  initialState as providerCatalogInitialState,
  providerCatalogLoaded,
  providerCatalogReducer,
} from '../provider-catalog/provider-catalog-slice';
import { selectEffectiveDefaultProviderId } from '../provider-catalog/provider-catalog-selectors';
import {
  initialState as providerSettingsInitialState,
  loadEnabledProvidersFromStorage,
  providerSettingsReducer,
} from './provider-settings-slice';
import { PROVIDER_AVAILABILITY_KEY_TO_ID } from '$shared/types/provider-availability';
import { MOCK_PROVIDER_CATALOG } from '../../../../test/fixtures/provider-catalog.fixture';
import {
  selectActiveProviderId,
  selectAvailableEnabledProviderIds,
  selectEnabledProviderIds,
  selectEnabledProviders,
  selectIsActiveProviderAvailable,
  selectIsProviderActive,
  selectIsProviderEnabled,
  selectQuotaRetryProviderIds,
  selectProviderEnablementKnown,
  selectSavedEnabledProviders,
} from './provider-settings-selectors';
import { getPrincipalConnectionContext } from '../principal/principal-context';
import type { HostRole } from '$shared/types/principal';

const providerCatalog = providerCatalogReducer(
  providerCatalogInitialState,
  providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
);

/**
 * The connected host's admitted principal and its `host.executionContext`
 * enabled list (PROTOCOL §5.12), the one source of provider enablement.
 */
function hostState(enabledProviderIds: string[] | null, role: HostRole = 'owner') {
  const base = {
    connections: { hasReceivedList: true, windowBackendId: 'local' },
    daemonHealth: { health: 'up', connectionGeneration: 1 },
    workspaceEvents: { subscriptionGeneration: 1, subscriptionPending: false },
  };
  const context = getPrincipalConnectionContext(base as unknown as StoreState)!;
  return {
    ...base,
    principal: {
      status: 'ready',
      context,
      snapshot: {
        principal: { hostRole: role, isAdministrator: role === 'owner' },
        capabilities: { hostMembership: true },
      },
    },
    hostExecution: {
      connection: context,
      generation: 1,
      context: null,
      enabledProviderIds,
    },
  };
}

function mockState(
  enabledProviderIds: string[] | null,
  activeProviderId = 'auggie',
  providerStatusMap: Record<string, ProviderStatus> = {},
  {
    saved = {},
    pending = {},
    role = 'owner',
  }: {
    saved?: Record<string, boolean>;
    pending?: Record<string, boolean>;
    role?: HostRole;
  } = {},
): StoreState {
  return {
    ...hostState(enabledProviderIds, role),
    providerCatalog,
    model: {
      ...modelInitialState,
      defaultProviderId: activeProviderId,
    },
    providerSettings: {
      enabledProviders: saved,
      pendingEnablementOverrides: pending,
      nonDisableableProviderIds: [],
    },
    agentAvailability: {
      providerStatusMap,
      providerLoadingMap: {},
      providerUserInfoLoadingMap: {},
      hasCheckedOnce: false,
      watchedTerminalIds: [],
      npxStatus: null,
    },
  } as unknown as StoreState;
}

describe('provider-settings selectors', () => {
  it('should return the active provider id', () => {
    const state = mockState([], 'codex');
    expect(selectActiveProviderId.select(state)).toBe('codex');
  });

  it('should report whether a provider is active', () => {
    const state = mockState([], 'codex');
    expect(selectIsProviderActive.select(state, 'codex')).toBe(true);
    expect(selectIsProviderActive.select(state, 'auggie')).toBe(false);
  });

  describe('enabled provider selectors read only the host list', () => {
    it('projects the host list over every known provider', () => {
      const enabled = selectEnabledProviders.select(mockState(['claude-code']));
      expect(enabled['claude-code']).toBe(true);
      expect(enabled.codex).toBe(false);
      expect(enabled.auggie).toBe(false);
      expect(selectEnabledProviderIds.select(mockState(['claude-code']))).toEqual(['claude-code']);
    });

    it('ignores the saved map: an unset provider the host turns on is on', () => {
      const state = mockState(['codex'], 'claude-code', {}, { saved: { 'claude-code': true } });
      expect(selectIsProviderEnabled.select(state, 'codex')).toBe(true);
      expect(selectIsProviderEnabled.select(state, 'claude-code')).toBe(false);
    });

    it('never adds the default provider locally', () => {
      const ids = selectEnabledProviderIds.select(mockState(['auggie'], 'codex'));
      expect(ids).not.toContain('codex');
    });

    it('knows nothing while the host list is unknown', () => {
      const state = mockState(null, 'codex', {}, { saved: { codex: true } });
      expect(selectEnabledProviders.select(state)).toEqual({});
      expect(selectEnabledProviderIds.select(state)).toEqual([]);
      expect(selectIsProviderEnabled.select(state, 'codex')).toBe(false);
    });

    it("shows the owner's unconfirmed toggle until the host confirms it", () => {
      const state = mockState(['claude-code'], 'claude-code', {}, { pending: { codex: true } });
      expect(selectIsProviderEnabled.select(state, 'codex')).toBe(true);
      const off = mockState(
        ['claude-code'],
        'claude-code',
        {},
        {
          pending: { 'claude-code': false },
        },
      );
      expect(selectIsProviderEnabled.select(off, 'claude-code')).toBe(false);
    });

    it('a member reads the host list alone', () => {
      const state = mockState(
        ['codex'],
        'codex',
        {},
        { role: 'member', pending: { auggie: true } },
      );
      expect(selectEnabledProviderIds.select(state)).toEqual(['codex']);
    });

    it("an owner on a host without the list follows that host's older rule", () => {
      const base = mockState(null, 'codex', {}, { saved: { auggie: false } });
      const state = {
        ...base,
        principal: {
          ...base.principal,
          snapshot: {
            principal: { isAdministrator: true },
            capabilities: {},
          },
        },
      } as unknown as StoreState;
      const enabled = selectEnabledProviders.select(state);
      expect(enabled.auggie).toBe(false);
      expect(enabled['claude-code']).toBe(true);
      expect(selectProviderEnablementKnown.select(state)).toBe(true);
      expect(selectProviderEnablementKnown.select(mockState(null))).toBe(false);
    });

    it('keeps the saved map for writes only', () => {
      const state = mockState(['codex'], 'codex', {}, { saved: { auggie: false } });
      expect(selectSavedEnabledProviders.select(state)).toEqual({ auggie: false });
    });
  });

  describe('availability-gated selectors', () => {
    it('should exclude enabled-but-unavailable providers', () => {
      const state = mockState(['auggie', 'claude-code'], 'auggie', {
        auggie: { available: true },
        'claude-code': { available: false },
      });
      const ids = selectAvailableEnabledProviderIds.select(state);
      expect(ids).toContain('auggie');
      expect(ids).not.toContain('claude-code');
    });

    it('should exclude hidden providers even when reported available', () => {
      const state = mockState(['auggie', 'mock'], 'auggie', {
        auggie: { available: true },
        mock: { available: true },
      });
      const ids = selectAvailableEnabledProviderIds.select(state);
      expect(ids).not.toContain('mock');
    });

    it('should include available and enabled providers', () => {
      const state = mockState(['auggie', 'claude-code'], 'auggie', {
        auggie: { available: true },
        'claude-code': { available: true },
      });
      const ids = selectAvailableEnabledProviderIds.select(state);
      expect(ids).toContain('auggie');
      expect(ids).toContain('claude-code');
    });

    it('should report the active provider as available when it is in the available set', () => {
      const state = mockState(['auggie'], 'auggie', { auggie: { available: true } });
      expect(selectIsActiveProviderAvailable.select(state)).toBe(true);
    });

    it('reports a default profile as available while its base provider is', () => {
      const status = { available: true, authenticated: true };
      expect(
        selectIsActiveProviderAvailable.select(
          mockState(['codex'], 'codex@pwork', { codex: status }),
        ),
      ).toBe(true);
      expect(
        selectIsActiveProviderAvailable.select(
          mockState(['codex'], 'codex@pwork', { codex: { available: false } }),
        ),
      ).toBe(false);
    });

    it('should report the active provider as unavailable when it is not in the available set', () => {
      const state = mockState(['auggie'], 'auggie', { auggie: { available: false } });
      expect(selectIsActiveProviderAvailable.select(state)).toBe(false);
    });

    it('should report the active provider as unavailable when nothing has been checked yet', () => {
      const state = mockState(['auggie'], 'auggie');
      expect(selectIsActiveProviderAvailable.select(state)).toBe(false);
    });
  });

  describe('selectQuotaRetryProviderIds (#4455)', () => {
    it('excludes the exhausted provider and keeps other signed-in providers', () => {
      const state = mockState(['auggie', 'claude-code', 'codex'], 'auggie', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      const ids = selectQuotaRetryProviderIds.select(state, 'claude-code');
      expect(ids).not.toContain('claude-code');
      expect(ids).toEqual(expect.arrayContaining(['auggie', 'codex']));
    });

    it('excludes signed-out providers that the model-picker gate still admits', () => {
      const state = mockState(['auggie', 'claude-code', 'codex'], 'auggie', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: false },
      });
      expect(selectAvailableEnabledProviderIds.select(state)).toContain('codex');
      const ids = selectQuotaRetryProviderIds.select(state, 'claude-code');
      expect(ids).toContain('auggie');
      expect(ids).not.toContain('codex');
    });

    it('keeps providers whose auth is unknown, matching isProviderAuthenticationReady', () => {
      const state = mockState(['auggie', 'claude-code', 'codex'], 'auggie', {
        auggie: { available: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true },
      });
      expect(selectQuotaRetryProviderIds.select(state, 'claude-code')).toEqual(
        expect.arrayContaining(['auggie', 'codex']),
      );
    });

    it('still excludes unavailable and disabled providers', () => {
      const state = mockState(['auggie', 'claude-code'], 'auggie', {
        auggie: { available: false, authenticated: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      expect(selectQuotaRetryProviderIds.select(state, 'claude-code')).toEqual([]);
    });

    it('excludes a default provider the host turns off from model and retry choices', () => {
      const state = mockState(['claude-code'], 'codex', {
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      expect(selectAvailableEnabledProviderIds.select(state)).not.toContain('codex');
      expect(selectQuotaRetryProviderIds.select(state, 'claude-code')).toEqual([]);
    });

    it("keeps the provider's Default when a named profile of it ran out", () => {
      // Profiles are separate accounts with separate quotas (§5.54), so the
      // Default is a real way out; the card labels it `<Provider> · Default`.
      const state = mockState(['auggie', 'claude-code'], 'claude-code', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
      });
      const ids = selectQuotaRetryProviderIds.select(state, 'claude-code@work');
      expect(ids).toEqual(expect.arrayContaining(['auggie', 'claude-code']));
      expect(ids).toHaveLength(2);
    });

    it('returns an empty list when the exhausted provider was the only option', () => {
      const state = mockState(['claude-code'], 'claude-code', {
        'claude-code': { available: true, authenticated: true },
      });
      expect(selectQuotaRetryProviderIds.select(state, 'claude-code')).toEqual([]);
    });
  });
});

describe("install-mid-onboarding regression (false 'No provider available' on step 4)", () => {
  // Reproduces the reported flow against the real reducers: a truthful
  // all-unavailable first sweep, the user installs claude mid-onboarding, a
  // recheck detects it, the user picks it on step 3 — ModelPicker's gate on
  // step 4 must then see claude-code as available+enabled.
  const providerIds = Object.values(PROVIDER_AVAILABILITY_KEY_TO_ID);
  const allLoading = Object.fromEntries(providerIds.map((id) => [id, true]));

  function buildState(
    agentAvailability: typeof agentAvailabilityInitialState,
    providerSettings: typeof providerSettingsInitialState,
    model: typeof modelInitialState = modelInitialState,
    enabledProviderIds: string[] | null = Object.entries(providerSettings.enabledProviders)
      .filter(([, on]) => on)
      .map(([id]) => id),
  ): StoreState {
    return {
      ...hostState(enabledProviderIds),
      providerCatalog,
      agentAvailability,
      providerSettings,
      model,
    } as unknown as StoreState;
  }

  it('keeps the freshly detected pick available through a racing stale sweep', () => {
    let settings = providerSettingsReducer(
      providerSettingsInitialState,
      providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
    );
    let model = modelReducer(modelInitialState, providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
    // (a) First bulk sweep: truthful empty machine — every probe lands
    // available:false at epoch 1.
    let availability = agentAvailabilityReducer(
      agentAvailabilityInitialState,
      setAllProvidersLoading(allLoading),
    );
    for (const id of providerIds) {
      availability = agentAvailabilityReducer(
        availability,
        checkSingleProviderSuccess(id, { available: false }, 1),
      );
    }
    availability = agentAvailabilityReducer(availability, checkAllProvidersComplete());
    expect(selectHasCheckedOnce.select(buildState(availability, settings))).toBe(true);
    expect(selectAvailableEnabledProviderIds.select(buildState(availability, settings))).toEqual(
      [],
    );

    // (b) User installs claude in a terminal; returning focus starts a bulk
    // re-check (epoch 2 for every provider) whose probes are slow.
    availability = agentAvailabilityReducer(availability, setAllProvidersLoading(allLoading));

    // (c) The user hits the card's "Check again" — a manual single check
    // (epoch 3) that resolves quickly with available:true.
    availability = agentAvailabilityReducer(
      availability,
      checkSingleProviderRequested('claude-code'),
    );
    availability = agentAvailabilityReducer(
      availability,
      checkSingleProviderSuccess('claude-code', { available: true, authenticated: true }, 3),
    );

    // (d) The daemon reports the persisted pick after the user selection.
    // Displayed settings stay unchanged until this receipt arrives.
    settings = providerSettingsReducer(
      settings,
      loadEnabledProvidersFromStorage({ 'claude-code': true }),
    );
    model = modelReducer(model, hydrateDefaultProvider('claude-code'));

    // Step 4's gate: claude-code is available+enabled, so ModelPicker's
    // hasNoAvailableProvider condition is false.
    let state = buildState(availability, settings, model);
    expect(selectAvailableEnabledProviderIds.select(state)).toContain('claude-code');
    expect(selectIsActiveProviderAvailable.select(state)).toBe(true);
    expect(selectHasCheckedOnce.select(state)).toBe(true);
    // Enhance-prompt gate (auggie-only): the pick must resolve as the
    // effective default provider — never the catalogIds[0] ('auggie')
    // fallback — so isEnhancePromptAvailable is false and the button hides.
    expect(selectEffectiveDefaultProviderId.select(state)).toBe('claude-code');

    // (d') Repeating the same daemon receipt is idempotent.
    settings = providerSettingsReducer(
      settings,
      loadEnabledProvidersFromStorage({ 'claude-code': true }),
    );
    model = modelReducer(model, hydrateDefaultProvider('claude-code'));
    state = buildState(availability, settings, model);
    expect(selectActiveProviderId.select(state)).toBe('claude-code');
    expect(selectEffectiveDefaultProviderId.select(state)).toBe('claude-code');

    // (e) The focus sweep's slow claude-code probe (epoch 2, started before
    // the install finished) settles LAST with available:false — it is stale
    // and must not clobber the fresh detection.
    availability = agentAvailabilityReducer(
      availability,
      checkSingleProviderSuccess('claude-code', { available: false }, 2),
    );
    availability = agentAvailabilityReducer(availability, checkAllProvidersComplete());
    state = buildState(availability, settings, model);
    expect(selectAvailableEnabledProviderIds.select(state)).toContain('claude-code');
    expect(selectIsActiveProviderAvailable.select(state)).toBe(true);
    expect(selectEffectiveDefaultProviderId.select(state)).toBe('claude-code');
  });

  it('still reports nothing available on a genuinely empty machine', () => {
    let availability = agentAvailabilityReducer(
      agentAvailabilityInitialState,
      setAllProvidersLoading(allLoading),
    );
    for (const id of providerIds) {
      availability = agentAvailabilityReducer(
        availability,
        checkSingleProviderSuccess(id, { available: false }, 1),
      );
    }
    availability = agentAvailabilityReducer(availability, checkAllProvidersComplete());
    const settings = providerSettingsReducer(
      providerSettingsInitialState,
      providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
    );
    const state = buildState(availability, settings);
    expect(selectHasCheckedOnce.select(state)).toBe(true);
    expect(selectAvailableEnabledProviderIds.select(state)).toEqual([]);
  });
});
