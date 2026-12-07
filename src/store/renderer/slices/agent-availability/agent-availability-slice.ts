import { hostExecutionConnectionChanged } from '../host-execution/host-execution-slice';
/**
 * Agent Availability Slice
 *
 * Actions and reducer for tracking ACP provider availability status.
 */

import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { AgentAvailabilityState, ProviderStatus } from './agent-availability-types';
import type { NpxStatus } from '$shared/types/provider-availability';

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

export const initialState: AgentAvailabilityState = {
  hiddenProviders: undefined,
  discoveryRevision: 0,
  discoveryStatus: 'idle',
  discoveryError: null,
  refreshModelsPending: false,
  refreshModelsRevision: 0,
  providerStatusMap: {},
  providerLoadingMap: {},
  providerCheckEpochMap: {},
  providerUserInfoLoadingMap: {},
  hasCheckedOnce: false,
  watchedTerminalIds: [],
  npxStatus: null,
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** Request a single provider availability check. Saga handles IPC + dispatch. */
export const checkSingleProviderRequested = createAction<[providerId: string]>(
  'agentAvailability/checkSingleProviderRequested',
);

/** Run the provider's CLI login command (or guided auth flow when supported). */
export const providerLoginRequested = createAsyncAction<[providerId: string], void>(
  'agentAvailability/providerLogin',
  'agentAvailability/providerLoginRequested',
);

/** Escape hatch from the guided auth flow: always open the root terminal drawer. */
export const providerLoginTerminalFallbackRequested = createAsyncAction<[providerId: string], void>(
  'agentAvailability/providerLoginTerminalFallback',
  'agentAvailability/providerLoginTerminalFallbackRequested',
);

export const providerLoginStarted = createAction<[providerId: string, terminalId: string]>(
  'agentAvailability/providerLoginStarted',
);

/** Run the provider's CLI install command in the root terminal drawer. */
export const providerInstallRequested = createAsyncAction<[providerId: string], void>(
  'agentAvailability/providerInstall',
  'agentAvailability/providerInstallRequested',
);

export const providerInstallStarted = createAction<[providerId: string, terminalId: string]>(
  'agentAvailability/providerInstallStarted',
);

/**
 * `epoch` is the provider's check generation captured when the probe started
 * (see `providerCheckEpochMap`). The reducer drops the result when a newer
 * check has started since, so a slow stale probe can never overwrite a
 * fresher one. `undefined` skips the guard (direct dispatches in tests).
 */
export const checkSingleProviderSuccess = createAction<
  [providerId: string, status: ProviderStatus, epoch?: number]
>('agentAvailability/checkSingleProviderSuccess');

export const checkSingleProviderFailure = createAction<[providerId: string, epoch?: number]>(
  'agentAvailability/checkSingleProviderFailure',
);

/** Request a bulk check of all providers. */
export const checkAllProvidersRequested = createAction<[refreshModels?: boolean, silent?: boolean]>(
  'agentAvailability/checkAllProvidersRequested',
);

export const providerAvailabilityPanelOpened = createAction<[sessionId: string]>(
  'agentAvailability/panelOpened',
);
export const providerAvailabilityPanelClosed = createAction<[sessionId: string]>(
  'agentAvailability/panelClosed',
);
export const providerDiscoveryStarted = createAction('agentAvailability/discoveryStarted');
export const providerDiscoverySettled = createAction<
  [
    revision: number,
    outcome: { hiddenProviders?: string[]; error: string | null; failed?: boolean },
  ]
>('agentAvailability/discoverySettled');
export const providerModelsRefreshHandled = createAction<[revision: number]>(
  'agentAvailability/modelsRefreshHandled',
);
export const providerAvailabilityStopped = createAction('agentAvailability/stopped');

export const checkAllProvidersComplete = createAction(
  'agentAvailability/checkAllProvidersComplete',
);

/** Set all provider loading flags at once (used when bulk check starts). */
export const setAllProvidersLoading = createAction<[loadingMap: Record<string, boolean>]>(
  'agentAvailability/setAllProvidersLoading',
);

/** Fetch user info for a provider (saga trigger). */
const fetchProviderUserInfoRequested = createAction<[providerId: string]>(
  'agentAvailability/fetchProviderUserInfoRequested',
);

const fetchProviderUserInfoSuccess = createAction<[providerId: string, status: ProviderStatus]>(
  'agentAvailability/fetchProviderUserInfoSuccess',
);

const fetchProviderUserInfoComplete = createAction<[providerId: string]>(
  'agentAvailability/fetchProviderUserInfoComplete',
);

/** Track a terminal that's installing a provider. */
const trackInstallTerminal = createAction<[terminalId: string]>(
  'agentAvailability/trackInstallTerminal',
);

/** Remove a watched terminal (e.g. on exit). */
const removeWatchedTerminal = createAction<[terminalId: string]>(
  'agentAvailability/removeWatchedTerminal',
);

/** Ensure providers have been checked at least once (saga trigger). */
export const ensureProvidersChecked = createAction('agentAvailability/ensureProvidersChecked');

/** Set npx availability status from host.providerDiscovery response. */
export const setNpxStatus = createAction<[npxStatus: NpxStatus | null]>(
  'agentAvailability/setNpxStatus',
);

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export const agentAvailabilityReducer = createReducer<AgentAvailabilityState>(initialState);
agentAvailabilityReducer.with(
  checkAllProvidersRequested,
  (state, { payload: [refreshModels, silent] }) => ({
    ...state,
    refreshModelsPending: state.refreshModelsPending || refreshModels === true,
    refreshModelsRevision: state.refreshModelsRevision + (refreshModels === true ? 1 : 0),
    discoveryError: silent ? state.discoveryError : null,
  }),
);
agentAvailabilityReducer.with(providerDiscoveryStarted, (state) => ({
  ...state,
  discoveryRevision: state.discoveryRevision + 1,
  discoveryStatus: 'pending',
}));
agentAvailabilityReducer.with(
  providerDiscoverySettled,
  (state, { payload: [revision, outcome] }) =>
    revision !== state.discoveryRevision
      ? state
      : {
          ...state,
          hiddenProviders:
            outcome.failed || outcome.error ? state.hiddenProviders : outcome.hiddenProviders,
          discoveryError: outcome.error,
          discoveryStatus: outcome.failed || outcome.error ? 'failure' : 'success',
        },
);
agentAvailabilityReducer.with(providerModelsRefreshHandled, (state, { payload: [revision] }) =>
  state.refreshModelsPending && revision === state.refreshModelsRevision
    ? { ...state, refreshModelsPending: false }
    : state,
);
agentAvailabilityReducer.with(providerAvailabilityStopped, (state) => ({
  ...state,
  discoveryRevision: state.discoveryRevision + 1,
  discoveryStatus: state.discoveryStatus === 'pending' ? 'idle' : state.discoveryStatus,
  refreshModelsPending: false,
  providerLoadingMap: Object.fromEntries(
    Object.keys(state.providerLoadingMap).map((id) => [id, false]),
  ),
  providerCheckEpochMap: Object.fromEntries(
    Object.entries(state.providerCheckEpochMap).map(([id, epoch]) => [id, epoch + 1]),
  ),
}));

/** Whether a result carrying `epoch` is stale (a newer check started since). */
function isStaleResult(
  state: AgentAvailabilityState,
  providerId: string,
  epoch: number | undefined,
): boolean {
  return epoch !== undefined && epoch !== (state.providerCheckEpochMap[providerId] ?? 0);
}

agentAvailabilityReducer.with(setAllProvidersLoading, (state, { payload: [loadingMap] }) => {
  const providerCheckEpochMap = { ...state.providerCheckEpochMap };
  for (const providerId of Object.keys(loadingMap)) {
    providerCheckEpochMap[providerId] = (providerCheckEpochMap[providerId] ?? 0) + 1;
  }
  return {
    ...state,
    providerLoadingMap: loadingMap,
    providerCheckEpochMap,
  };
});
agentAvailabilityReducer.with(checkSingleProviderRequested, (state, { payload: [providerId] }) => ({
  ...state,
  providerLoadingMap: { ...state.providerLoadingMap, [providerId]: true },
  providerCheckEpochMap: {
    ...state.providerCheckEpochMap,
    [providerId]: (state.providerCheckEpochMap[providerId] ?? 0) + 1,
  },
}));
agentAvailabilityReducer.with(
  checkSingleProviderSuccess,
  (state, { payload: [providerId, status, epoch] }) => {
    // A newer check started while this probe was in flight — its result is
    // stale (e.g. a pre-install focus sweep landing after a successful
    // post-install recheck) and must not overwrite the fresher one. The
    // newer check's own terminal action settles the loading flag.
    if (isStaleResult(state, providerId, epoch)) return state;
    return {
      ...state,
      providerStatusMap: { ...state.providerStatusMap, [providerId]: status },
      providerLoadingMap: { ...state.providerLoadingMap, [providerId]: false },
    };
  },
);
agentAvailabilityReducer.with(
  checkSingleProviderFailure,
  (state, { payload: [providerId, epoch] }) => {
    if (isStaleResult(state, providerId, epoch)) return state;
    // Settle the in-flight flag but never fabricate a status or erase a
    // previously successful one — a failed probe proves nothing about
    // availability.
    return {
      ...state,
      providerLoadingMap: { ...state.providerLoadingMap, [providerId]: false },
    };
  },
);
agentAvailabilityReducer.with(checkAllProvidersComplete, (state) => {
  // A sweep where every probe failed lands no statuses — presenting it as
  // "checked" would let consumers read the empty map as "confirmed nothing
  // available" instead of "unknown".
  if (state.hasCheckedOnce) return state;
  if (Object.keys(state.providerStatusMap).length === 0) return state;
  return {
    ...state,
    hasCheckedOnce: true,
  };
});
agentAvailabilityReducer.with(
  fetchProviderUserInfoRequested,
  (state, { payload: [providerId] }) => ({
    ...state,
    providerUserInfoLoadingMap: { ...state.providerUserInfoLoadingMap, [providerId]: true },
  }),
);
agentAvailabilityReducer.with(
  fetchProviderUserInfoSuccess,
  (state, { payload: [providerId, status] }) => {
    const existing = state.providerStatusMap[providerId];
    if (!existing) return state;
    return {
      ...state,
      providerStatusMap: {
        ...state.providerStatusMap,
        [providerId]: {
          ...existing,
          authenticated: status.authenticated,
          authDetails: status.authDetails,
        },
      },
    };
  },
);
agentAvailabilityReducer.with(
  fetchProviderUserInfoComplete,
  (state, { payload: [providerId] }) => ({
    ...state,
    providerUserInfoLoadingMap: { ...state.providerUserInfoLoadingMap, [providerId]: false },
  }),
);
agentAvailabilityReducer.with(trackInstallTerminal, (state, { payload: [terminalId] }) => {
  if (state.watchedTerminalIds.includes(terminalId)) return state;
  return {
    ...state,
    watchedTerminalIds: [...state.watchedTerminalIds, terminalId],
  };
});
agentAvailabilityReducer.with(removeWatchedTerminal, (state, { payload: [terminalId] }) => {
  const idx = state.watchedTerminalIds.indexOf(terminalId);
  if (idx === -1) return state;
  return {
    ...state,
    watchedTerminalIds: state.watchedTerminalIds.filter((id) => id !== terminalId),
  };
});
agentAvailabilityReducer.with(setNpxStatus, (state, { payload: [npxStatus] }) => ({
  ...state,
  npxStatus,
}));

agentAvailabilityReducer.with(hostExecutionConnectionChanged, (state) => ({
  ...initialState,
  providerCheckEpochMap: Object.fromEntries(
    Object.entries(state.providerCheckEpochMap).map(([id, epoch]) => [id, epoch + 1]),
  ),
}));

/** Optional first-run discovery runs independently of authentication checks. */
export const prepareOnboardingAdaptersRequested = createAction(
  'agentAvailability/prepareOnboardingAdaptersRequested',
);
