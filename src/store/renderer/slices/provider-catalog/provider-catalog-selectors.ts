import {
  selectHostExecutionContext,
  selectIsHostMember,
} from '../host-execution/host-execution-selectors';
/**
 * Provider Catalog Selectors
 *
 * The read surface over the daemon-served registry (`providers.catalog`,
 * PROTOCOL §5.38) — the renderer's single source of provider metadata
 * (display names, commands, auth hints). Consumers must check
 * `selectProviderCatalogLoaded` (or tolerate `undefined` / identity
 * fallbacks) before the first hydration lands.
 *
 * The registry carries no default designation: the effective default
 * provider is derived from user settings via
 * `selectEffectiveDefaultProviderId`.
 */
import {
  getItem,
  getItems,
  type Collection,
} from '@themislib/themis/utils/collections/collection-utils';
import {
  daemonLoginCommand,
  isProviderAuthenticationErrorForEntry,
} from '$shared/provider-catalog';
import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
import { store } from '../../store';
import type { ProviderCatalogEntry } from './provider-catalog-types';
import type { ProviderProfileSummary, RemoteIncompatibility } from '$shared/provider-catalog';
import {
  isProviderProfileRef,
  providerRefBaseId,
  type ProviderDefaultNames,
} from '$shared/provider-profiles';
import { formatProviderRefLabel } from '$shared/provider-ref-label';
import type { AgentSession } from '$shared/types/agent-session';

/** True once the first `providers.catalog` hydration landed. */
export const selectProviderCatalogLoaded = store.createSelector(
  (state): boolean => state.providerCatalog?.loaded ?? false,
);

/** All rows in the daemon's registry order (gated-off rows included). */
export const selectProviderCatalogEntries = store.createSelector(
  (state, workspaceId?: string): ProviderCatalogEntry[] =>
    workspaceId
      ? (state.providerCatalog?.byWorkspaceId?.[workspaceId]?.catalog.providers ?? [])
      : state.providerCatalog
        ? getItems(state.providerCatalog.providers)
        : [],
);

const NO_PROFILES: ProviderProfileSummary[] = [];

/**
 * Named profile summaries (§5.54 catalog `profiles`) in the daemon's stored
 * order — identity and names only, readable by members. Empty on older
 * daemons and before hydration.
 */
export const selectProviderCatalogProfiles = store.createSelector(
  (state, workspaceId?: string): ProviderProfileSummary[] => {
    if (workspaceId)
      return state.providerCatalog?.byWorkspaceId?.[workspaceId]?.catalog.profiles ?? NO_PROFILES;
    const profiles = state.providerCatalog?.profiles;
    return profiles && profiles.ids.length > 0 ? getItems(profiles) : NO_PROFILES;
  },
);

const NO_DEFAULT_NAMES: ProviderDefaultNames = {};

/**
 * True once the catalog that `selectProviderCatalogProfiles` reads for the
 * same `workspaceId` has loaded: the workspace snapshot when scoped, the
 * shared catalog otherwise. Until then an unmatched profile reference is
 * unknown, not removed, so labels must not call it "Removed profile".
 */
export const selectProviderCatalogProfilesLoaded = store.createSelector(
  (state, workspaceId?: string): boolean =>
    workspaceId
      ? state.providerCatalog?.byWorkspaceId?.[workspaceId] !== undefined
      : (state.providerCatalog?.loaded ?? false),
);

/**
 * Renamed Default configurations (§5.54 catalog `defaultNames`) by base
 * provider id. Empty on older daemons, before hydration and when no Default
 * is renamed; labels then read `Default`.
 */
export const selectProviderCatalogDefaultNames = store.createSelector(
  (state, workspaceId?: string): ProviderDefaultNames => {
    const names = workspaceId
      ? state.providerCatalog?.byWorkspaceId?.[workspaceId]?.catalog.defaultNames
      : state.providerCatalog?.defaultNames;
    return names && Object.keys(names).length > 0 ? names : NO_DEFAULT_NAMES;
  },
);

/**
 * Default configurations that can't run on another machine (§5.54 catalog
 * `defaultRemoteIncompatibility`) by base provider id. Undefined when the
 * catalog omits it: every Default is compatible, or the daemon predates it.
 */
export const selectProviderCatalogDefaultRemoteIncompatibility = store.createSelector(
  (state, workspaceId?: string): Record<string, RemoteIncompatibility> | undefined =>
    workspaceId
      ? state.providerCatalog?.byWorkspaceId?.[workspaceId]?.catalog.defaultRemoteIncompatibility
      : state.providerCatalog?.defaultRemoteIncompatibility,
);

/**
 * What a remote launch of each base provider's Default does (§5.54 catalog
 * `defaultRemoteLaunch`). Undefined on daemons that predate it.
 */
export const selectProviderCatalogDefaultRemoteLaunch = store.createSelector(
  (state, workspaceId?: string): Record<string, string> | undefined =>
    workspaceId
      ? state.providerCatalog?.byWorkspaceId?.[workspaceId]?.catalog.defaultRemoteLaunch
      : state.providerCatalog?.defaultRemoteLaunch,
);

/** All provider ids in registry order. */
export const selectAllCatalogProviderIds = store.createSelector(
  (state, workspaceId?: string): string[] =>
    workspaceId
      ? selectProviderCatalogEntries.select(state, workspaceId).map((entry) => entry.id)
      : (state.providerCatalog?.providers.ids ?? []),
);

/**
 * The effective default provider id, derived from user settings (the
 * registry carries no default designation): the default provider mirrored
 * by the model slice (`model.defaultProvider`). '' when unresolved — an
 * honest state (fresh state, settings not hydrated, or
 * `model.defaultProvider` unset).
 * The FE never fabricates a default from the catalog: falling through to
 * the first catalog row would functionally reinstate the removed hardcoded
 * auggie default. Mirrors the daemon's `derived_default_provider`, which
 * resolves unset settings to None (§5.31 gate closed), not a registry row.
 * Provider provenance lives in the triple's provider leg — model ids in the
 * store are always bare and never consulted here.
 */
export const selectEffectiveDefaultProviderId = store.createSelector(
  (state, workspaceId?: string): string => {
    if (workspaceId) {
      const value = state.providerCatalog?.byWorkspaceId?.[workspaceId]?.settings.find(
        (s) => s.path === 'model.defaultProvider',
      )?.value;
      return typeof value === 'string' ? value : '';
    }
    return selectIsHostMember.select(state)
      ? (selectHostExecutionContext.select(state)?.defaultProviderId ?? '')
      : (state.model?.defaultProviderId ?? '');
  },
);

/** One registry row by id; `undefined` when unknown or not yet hydrated. */
export const selectProviderCatalogEntry = store.createSelector(
  (state, providerId: string, workspaceId?: string): ProviderCatalogEntry | undefined =>
    workspaceId
      ? selectProviderCatalogEntries.select(state, workspaceId).find((p) => p.id === providerId)
      : state.providerCatalog
        ? getItem(state.providerCatalog.providers, providerId)
        : undefined,
);

/** Canonical ID first, then only aliases explicitly advertised by the daemon. */
export const selectResolvedProviderCatalogEntry = store.createSelector(
  (state, providerId: string, workspaceId?: string): ProviderCatalogEntry | undefined => {
    const exact = selectProviderCatalogEntry.select(state, providerId, workspaceId);
    if (exact || !providerId) return exact;
    return selectProviderCatalogEntries
      .select(state, workspaceId)
      .find((entry) => entry.legacyAliases?.includes(providerId));
  },
);

/**
 * `getProviderConfig`-equivalent: the row for `providerId`, falling back to
 * the effective default provider's row when the id is unknown. `undefined`
 * before the first hydration, or for an unknown id while the effective
 * default is unresolved ('').
 */
export const selectProviderCatalogEntryOrDefault = store.createSelector(
  (state, providerId: string): ProviderCatalogEntry | undefined =>
    selectProviderCatalogEntry.select(state, providerId) ??
    selectProviderCatalogEntry.select(state, selectEffectiveDefaultProviderId.select(state)),
);

/**
 * Preserve unresolved identity on older daemons and before catalog hydration.
 * Settings defaults, row order and availability never determine alias identity.
 */
export const selectNormalizedProviderId = store.createSelector(
  (state, providerId: string, workspaceId?: string): string =>
    selectResolvedProviderCatalogEntry.select(state, providerId, workspaceId)?.id ?? providerId,
);

/**
 * Display name for a provider id, falling back to the raw id when the row
 * (or the catalog) is missing — safe for labels before hydration.
 */
export const selectProviderDisplayName = store.createSelector(
  (state, providerId: string, workspaceId?: string): string => {
    if (isProviderProfileRef(providerId)) {
      // A named profile (§5.54) reads `<Provider> · <Profile>`; the name labels
      // the reference only, so a rename never changes routing.
      const baseId = providerRefBaseId(providerId);
      const baseName =
        selectResolvedProviderCatalogEntry.select(state, baseId, workspaceId)?.displayName ??
        baseId;
      return formatProviderRefLabel(
        providerId,
        baseName,
        selectProviderCatalogProfiles.select(state, workspaceId),
        baseId,
        undefined,
        selectProviderCatalogProfilesLoaded.select(state, workspaceId),
      );
    }
    return (
      selectResolvedProviderCatalogEntry.select(state, providerId, workspaceId)?.displayName ??
      providerId
    );
  },
);

/**
 * Label that tells a provider's configurations apart (§5.54): the bare name
 * while the base has no profiles, then `<Provider> · Default` (or its renamed
 * Default) for the base id and `<Provider> · <Profile>` for a profile ref.
 * Unlike `selectProviderDisplayName`, the base id is qualified too, so a
 * recovery action never reads the same as the configuration that failed.
 */
export const selectProviderConfigurationLabel = store.createSelector(
  (state, providerRef: string, workspaceId?: string): string => {
    const baseId = providerRefBaseId(providerRef);
    return formatProviderRefLabel(
      providerRef,
      selectProviderDisplayName.select(state, baseId, workspaceId),
      selectProviderCatalogProfiles.select(state, workspaceId),
      baseId,
      selectProviderCatalogDefaultNames.select(state, workspaceId),
      selectProviderCatalogProfilesLoaded.select(state, workspaceId),
    );
  },
);

/**
 * `isProviderAuthenticationError`-equivalent: match an error message against
 * the provider's catalog `authErrorPatterns`. Unresolved explicit IDs do not
 * inherit authentication guidance from a different provider.
 */
export const selectIsProviderAuthenticationError = store.createSelector(
  (state, providerId: string, errorMessage: string): boolean =>
    isProviderAuthenticationErrorForEntry(
      selectResolvedProviderCatalogEntry.select(state, providerId),
      errorMessage,
    ),
);

/** Login guidance for a provider authentication failure. */
export interface ProviderAuthFailureGuidance {
  /** Canonical id of the provider whose auth failed (refresh target). */
  providerId: string;
  /** Login command to surface (catalog hint, else `<command> login`). */
  loginCommandHint: string;
  /** claude-code only: desktop-app sign-in does not carry over to the CLI. */
  showClaudeDesktopNote: boolean;
}

type ProviderCatalogCollection = Collection<ProviderCatalogEntry, 'id'>;

function resolveProviderCatalogEntryFromCollection(
  providers: ProviderCatalogCollection | undefined,
  providerId: string,
): ProviderCatalogEntry | undefined {
  if (!providers) return undefined;
  const exact = getItem(providers, providerId);
  if (exact || !providerId) return exact;
  return getItems(providers).find((entry) => entry.legacyAliases?.includes(providerId));
}

function resolveProviderAuthFailureGuidance(
  isHostMember: boolean,
  providers: ProviderCatalogCollection | undefined,
  defaultProviderId: string,
  provider: string | null | undefined,
  model: string | null | undefined,
  errorMessage: string | null | undefined,
): ProviderAuthFailureGuidance | null {
  if (!errorMessage || isHostMember) return null;
  // Explicit identities, including historical aliases, resolve only through
  // the catalog. They must not borrow a different provider's login guidance.
  let rawId = provider || '';
  if (!rawId && model?.includes(':')) {
    rawId = splitLegacyCompoundId(model).providerId || '';
  }
  const entry = resolveProviderCatalogEntryFromCollection(providers, rawId || defaultProviderId);
  if (!isProviderAuthenticationErrorForEntry(entry, errorMessage)) return null;
  const providerId = entry?.id ?? rawId;
  return {
    providerId,
    loginCommandHint:
      daemonLoginCommand(errorMessage) ||
      entry?.loginCommandHint ||
      `${entry?.command ?? providerId} login`,
    showClaudeDesktopNote: providerId === 'claude-code',
  };
}

/**
 * Login guidance for an agent failure: when `errorMessage` matches the
 * provider's catalog `authErrorPatterns`, return the actionable login
 * command (and the claude-code desktop-app caveat). The provider resolves
 * from the session's explicit provider id, else the compound model prefix,
 * else the effective default. Unresolved explicit identity stays unresolved. `null` when
 * there is no error or it is not an authentication failure.
 */
export const selectProviderAuthFailureGuidance = store.createSelector(
  (
    state,
    provider: string | null | undefined,
    model: string | null | undefined,
    errorMessage: string | null | undefined,
  ): ProviderAuthFailureGuidance | null =>
    resolveProviderAuthFailureGuidance(
      selectIsHostMember.select(state),
      state.providerCatalog?.providers,
      selectEffectiveDefaultProviderId.select(state),
      provider,
      model,
      errorMessage,
    ),
);

/**
 * The provider whose login command can run in Intent's terminal after an
 * agent's sign-in failure, or null. That terminal runs on the daemon host, so
 * only an agent there on a plain provider (a named profile signs in with its
 * own settings) whose catalog names a login command.
 */
let cachedAuthErrorMatcher: {
  isHostMember: boolean;
  providers: ProviderCatalogCollection | undefined;
  defaultProviderId: string;
  matcher: (provider: string, model: string | null | undefined, error: string) => boolean;
} | null = null;

/**
 * Sync matcher over the current state for "is this a provider sign-in
 * error", for grouping failures without one selector call per entry.
 */
export const selectProviderAuthErrorMatcher = store.createSelector((state) => {
  const isHostMember = selectIsHostMember.select(state);
  const providers = state.providerCatalog?.providers;
  const defaultProviderId = selectEffectiveDefaultProviderId.select(state);
  if (
    cachedAuthErrorMatcher &&
    cachedAuthErrorMatcher.isHostMember === isHostMember &&
    cachedAuthErrorMatcher.providers === providers &&
    cachedAuthErrorMatcher.defaultProviderId === defaultProviderId
  ) {
    return cachedAuthErrorMatcher.matcher;
  }
  const matcher = (provider: string, model: string | null | undefined, error: string): boolean =>
    resolveProviderAuthFailureGuidance(
      isHostMember,
      providers,
      defaultProviderId,
      provider,
      model,
      error,
    ) !== null;
  cachedAuthErrorMatcher = { isHostMember, providers, defaultProviderId, matcher };
  return matcher;
});

export const selectTerminalLoginProviderId = store.createSelector(
  (
    state,
    agent: Pick<AgentSession, 'nodeId' | 'placement' | 'provider'> | null | undefined,
    providerId: string | null | undefined,
  ): string | null => {
    if (!agent || !providerId) return null;
    if (agent.nodeId || agent.placement?.target === 'remote') return null;
    if (agent.provider && isProviderProfileRef(agent.provider)) return null;
    const command = selectProviderCatalogEntry.select(state, providerId)?.loginCommandHint;
    return command || providerId === 'claude-code' ? providerId : null;
  },
);
