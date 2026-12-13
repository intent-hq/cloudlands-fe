import { selectPrincipalSnapshot } from '../principal/principal-selectors';
import {
  selectHostEnabledProviderIds,
  selectHostExecutionContext,
  selectIsHostMember,
} from '../host-execution/host-execution-selectors';
import { getItem, getItems } from '@themislib/themis/utils/collections/collection-utils';
import {
  providerRefBaseId,
  type ProviderDefaultConfig,
  type ProviderProfile,
} from '$shared/provider-profiles';
import { selectProviderCatalogEntries } from '../provider-catalog/provider-catalog-selectors';
import type {
  ProviderProfileMutation,
  ProviderProfileSetup,
  ProviderProfileStatus,
  ProviderProfilesState,
} from './provider-settings-types';
import { initialProfilesState } from './provider-profiles-state';
import { NO_PROVIDER_ORDER, orderProviderIds } from '$shared/provider-order';
import { projectEnabledProviders } from '$shared/provider-catalog';
import { isProviderAuthenticationReady } from '$shared/types/provider-availability';
import { store } from '../../store';
import {
  selectHasCheckedOnce,
  selectProviderStatusMap,
} from '../agent-availability/agent-availability-selectors';
import {
  selectNormalizedProviderId,
  selectProviderCatalogEntry,
} from '../provider-catalog/provider-catalog-selectors';

export const selectProviderSettingsSessionRequests = store.createSelector(
  (state, sessionId: string) =>
    getItems(state.providerSettings.requests).filter((request) => request.sessionId === sessionId),
);
export const selectProviderSettingsSessionActive = store.createSelector(
  (state, sessionId: string) => state.providerSettings.sessions.includes(sessionId),
);
export const selectProviderWriteRevision = store.createSelector(
  (state, resource: string) => state.providerSettings.writeRevisions?.[resource] ?? 0,
);
export const selectProviderPaths = store.createSelector((state) => state.providerSettings.paths);
export const selectProviderPathsRevision = store.createSelector(
  (state) => state.providerSettings.pathsRevision,
);

/**
 * Default provider id — the provider leg of the default model triple
 * (`model.defaultProvider`). The standalone `providers.active` concept is
 * retired; the state lives in the model slice ('' before hydration).
 */
export const selectActiveProviderId = store.createSelector((state): string => {
  return selectIsHostMember.select(state)
    ? (selectHostExecutionContext.select(state)?.defaultProviderId ?? '')
    : state.model.defaultProviderId;
});

export const selectIsProviderActive = store.createSelector((state, providerId: string): boolean => {
  return selectActiveProviderId.select(state) === providerId;
});

/**
 * Whether this client is an owner on a host too old to report
 * `enabledProviderIds` (no `hostMembership` capability). Such a daemon runs
 * every provider not explicitly turned off, so that is what it shows.
 */
export const selectIsLegacyOwnerHost = store.createSelector((state): boolean => {
  const snapshot = selectPrincipalSnapshot.select(state);
  return !!snapshot && !snapshot.capabilities.hostMembership && snapshot.principal.isAdministrator;
});

/**
 * Every known provider's on/off state, projected from the connected host's
 * `enabledProviderIds` (PROTOCOL §5.12): the daemon decides, for owners and
 * members alike. The owner's unconfirmed toggles show until a host snapshot
 * confirms them. `{}` while the host's list is unknown.
 */
export const selectEnabledProviders = store.createSelector((state): Record<string, boolean> => {
  const entries = state.providerCatalog ? getItems(state.providerCatalog.providers) : [];
  const hostIds = selectHostEnabledProviderIds.select(state);
  const saved = state.providerSettings?.enabledProviders ?? {};
  const projected =
    hostIds === null && selectIsLegacyOwnerHost.select(state)
      ? Object.fromEntries(
          entries.map((p) => [p.id, p.canBeDisabled === false || saved[p.id] !== false]),
        )
      : projectEnabledProviders(
          hostIds,
          entries.map((p) => p.id),
        );
  if (selectIsHostMember.select(state)) return projected;
  const pending = state.providerSettings?.pendingEnablementOverrides ?? {};
  return Object.keys(pending).length ? { ...projected, ...pending } : projected;
});

/** Whether the connected host's on/off state is known (a host list, or an older owner host). */
export const selectProviderEnablementKnown = store.createSelector(
  (state): boolean =>
    selectHostEnabledProviderIds.select(state) !== null || selectIsLegacyOwnerHost.select(state),
);

/**
 * The saved `providers.enabled` map, for writing it back only. Never read it
 * to decide whether a provider is on: use {@link selectEnabledProviders}.
 */
export const selectSavedEnabledProviders = store.createSelector(
  (state): Record<string, boolean> => state.providerSettings.enabledProviders,
);

/** False once the daemon reported no saved `providers.enabled` map. */
export const selectHasSavedEnabledProviders = store.createSelector(
  (state): boolean => state.providerSettings.enabledProvidersSaved !== false,
);

export const selectIsProviderEnabled = store.createSelector(
  (state, providerId: string): boolean => selectEnabledProviders.select(state)[providerId] === true,
);

export const selectEnabledProviderIds = store.createSelector((state): string[] =>
  orderProviderIds(
    Object.entries(selectEnabledProviders.select(state))
      .filter(([, enabled]) => enabled)
      .map(([id]) => id),
    selectProviderOrder.select(state),
  ),
);

/**
 * A provider is hidden when it's gated behind an env var / feature code the
 * renderer cannot verify — mirrors the default-deny gating in
 * `provider-status-bridge-seeder.ts`'s `computeHiddenProviders`.
 */
function isProviderHidden(state: any, providerId: string): boolean {
  const entry = selectProviderCatalogEntry.select(state, providerId);
  if (selectIsHostMember.select(state)) return entry?.visible !== true;
  return Boolean(entry?.requiresEnvVar || entry?.requiresFeatureCode);
}

/** Enabled, visible providers that are ready for model selection.
 * This set never changes the user's saved provider preference. */
export const selectAvailableEnabledProviderIds = store.createSelector((state): string[] => {
  const statusMap = selectProviderStatusMap.select(state);
  return selectEnabledProviderIds
    .select(state)
    .filter((id) => !isProviderHidden(state, id) && statusMap[id]?.available === true);
});

/**
 * Providers a quota-exceeded turn can be retried on (#4455): the
 * available+enabled set narrowed to providers whose sign-in is ready, minus
 * the exhausted provider. `selectAvailableEnabledProviderIds` applies no auth
 * rule, so a signed-out Codex / Droid / Auggie with
 * `{ available: true, authenticated: false }` would otherwise be offered as a
 * dead-end retry target. Unknown auth (no `authenticated` flag reported)
 * stays offered, matching `isProviderAuthenticationReady`. A retry target
 * must be explicitly enabled or the daemon's setModel gate rejects the switch.
 * Does not change the generic picker policy.
 */
export const selectQuotaRetryProviderIds = store.createSelector(
  (state, exhaustedProviderId: string): string[] => {
    const statusMap = selectProviderStatusMap.select(state);
    const exhausted = selectNormalizedProviderId.select(state, exhaustedProviderId);
    return selectAvailableEnabledProviderIds
      .select(state)
      .filter(
        (id) =>
          selectNormalizedProviderId.select(state, id) !== exhausted &&
          selectIsProviderEnabled.select(state, id) &&
          isProviderAuthenticationReady(id, statusMap[id]?.authenticated),
      );
  },
);

/** Initial model fetches may precede general discovery. */
export const selectModelFetchProviderIds = store.createSelector((state): string[] =>
  selectHasCheckedOnce.select(state)
    ? selectAvailableEnabledProviderIds.select(state)
    : selectEnabledProviderIds.select(state),
);

/** Whether the currently active provider is in the available+enabled set. */
export const selectIsActiveProviderAvailable = store.createSelector((state): boolean => {
  // A default profile (§5.54) is available while its base provider is.
  const activeProviderId = providerRefBaseId(selectActiveProviderId.select(state));
  return selectAvailableEnabledProviderIds.select(state).includes(activeProviderId);
});

export const selectProviderFastModeState = store.createSelector(
  (state) => state.providerSettings.fastMode,
);

export const selectProviderOrderState = store.createSelector(
  (state) => state.providerSettings?.providerOrder,
);

export const selectProviderOrderSupported = store.createSelector(
  (state): boolean => state.providerSettings?.providerOrder?.supported === true,
);

export const selectProviderOrder = store.createSelector((state): readonly string[] => {
  const providerOrder = state.providerSettings?.providerOrder;
  return providerOrder?.pending?.order ?? providerOrder?.confirmed ?? NO_PROVIDER_ORDER;
});

export const selectProviderFastModeValues = store.createSelector(
  (state): Record<string, boolean> => {
    const fastMode = state.providerSettings.fastMode;
    const values = { ...fastMode?.confirmed };
    for (const [id, edit] of Object.entries(fastMode?.pending ?? {})) values[id] = edit.enabled;
    return values;
  },
);

/** The backend stores the remote choice: its Default reads carry `remoteLaunch`. */
export const selectRemoteReadyProfilesSupported = store.createSelector((state) =>
  Object.values(profilesState(state).defaults).some((config) => config.remoteLaunch !== undefined),
);

export const selectFastModeSupportedProviders = store.createSelector((state): string[] => {
  if (!state.providerSettings.fastMode?.supported) return [];
  return ['claude-code', 'codex'].filter(
    (id) => selectProviderCatalogEntry.select(state, id)?.supportsFastMode === true,
  );
});

// Named provider profiles (§5.54): masked daemon reads only.
const profilesState = (state: { providerSettings?: { profiles?: ProviderProfilesState } }) =>
  state.providerSettings?.profiles ?? initialProfilesState;

/** Base provider ids whose catalog row advertises `supportsProfiles: true`. */
export const selectProfileCapableProviderIds = store.createSelector((state): string[] =>
  selectProviderCatalogEntries
    .select(state)
    .filter((entry) => entry.supportsProfiles === true)
    .map((entry) => entry.id),
);

/** Profiles of one base provider, in the daemon's stored order. */
export const selectProviderProfilesForBase = store.createSelector(
  (state, baseProviderId: string): ProviderProfile[] =>
    getItems(profilesState(state).items).filter(
      (profile) => profile.baseProviderId === baseProviderId,
    ),
);

/** Base provider ids with at least one named profile. */
export const selectBaseIdsWithProfiles = store.createSelector((state): string[] => [
  ...new Set(getItems(profilesState(state).items).map((profile) => profile.baseProviderId)),
]);

/** Saved Default configurations by base provider id (§5.54); empty on older daemons. */
export const selectProviderDefaultConfigs = store.createSelector(
  (state): Record<string, ProviderDefaultConfig> => profilesState(state).defaults,
);

/** The saved Default configuration of a base provider (§5.54); absent on older daemons. */
export const selectProviderDefaultConfig = store.createSelector(
  (state, baseProviderId: string): ProviderDefaultConfig | undefined =>
    profilesState(state).defaults[baseProviderId],
);

export const selectProviderProfile = store.createSelector(
  (state, profileId: string): ProviderProfile | undefined =>
    getItem(profilesState(state).items, profileId),
);

export const selectProviderProfilesRevision = store.createSelector(
  (state): number => profilesState(state).revision,
);

export const selectProviderProfilesLoadStatus = store.createSelector(
  (state): ProviderProfilesState['loadStatus'] => profilesState(state).loadStatus,
);

export const selectProviderProfileStatusMap = store.createSelector(
  (state): Record<string, ProviderProfileStatus> => profilesState(state).status,
);

export const selectProviderProfileActivationMap = store.createSelector(
  (state): ProviderProfilesState['activation'] => profilesState(state).activation,
);

/** Outstanding and settled-but-undismissed mutations by request id. */
export const selectProviderProfileMutations = store.createSelector(
  (state): Record<string, ProviderProfileMutation> =>
    Object.fromEntries(getItems(profilesState(state).mutations).map((item) => [item.id, item])),
);

const NO_IDENTITY: Record<string, string> = {};

/** Signed-in account email by profile id (Claude profiles that reported `identity`). */
export const selectProviderProfileIdentityMap = store.createSelector(
  (state): Record<string, string> => profilesState(state).identity ?? NO_IDENTITY,
);

const NO_SETUPS: Record<string, ProviderProfileSetup> = {};

/** Add-dialog setups by setup id (Different-login sign-in, key check). */
export const selectProviderProfileSetups = store.createSelector(
  (state): Record<string, ProviderProfileSetup> => profilesState(state).setups ?? NO_SETUPS,
);

/** True while any Settings → Providers panel is open. */
export const selectProviderSettingsHasOpenSession = store.createSelector(
  (state): boolean => (state.providerSettings?.sessions.length ?? 0) > 0,
);
