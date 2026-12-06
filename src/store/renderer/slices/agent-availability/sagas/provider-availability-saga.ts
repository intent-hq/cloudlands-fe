import { selectPrincipalConnectionContext } from '../../principal/principal-selectors';
import {
  all,
  call,
  cancelled,
  delay,
  put,
  race,
  select,
  take,
  takeEvery,
  takeLatest,
} from 'typed-redux-saga';
import { buffers, eventChannel } from 'redux-saga';

import { invoke } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { m } from '$shared/paraglide/messages.js';
import { ROOT_WORKSPACE_ID } from '$shared/types/branded-ids';
import { closeTerminalOverlay, openTerminalOverlay } from '../../terminals/terminals-slice';
import { selectWorkspaceTerminalState } from '../../terminals/terminals-selectors';
import { selectProviderCatalogEntry } from '../../provider-catalog/provider-catalog-selectors';
import {
  PROVIDER_AVAILABILITY_KEY_TO_ID,
  type ProviderAvailabilityResult,
} from '$shared/types/provider-availability';
import {
  takeLatestInContext,
  takeSingleFlightInContext,
} from '../../../utils/context-saga-effects';
import {
  selectHasCheckedOnce,
  selectProviderCheckEpochMap,
  selectProviderLoadingMap,
  selectProviderRunsViaNpx,
  selectIsAnyProviderLoading,
  selectProviderDiscoveryRevision,
  selectProviderModelsRefreshPending,
  selectProviderModelsRefreshRevision,
  selectProviderAuthUnconfirmed,
} from '../agent-availability-selectors';
import {
  checkAllProvidersComplete,
  checkAllProvidersRequested,
  providerInstallRequested,
  providerInstallStarted,
  providerLoginRequested,
  providerLoginStarted,
  providerLoginTerminalFallbackRequested,
  checkSingleProviderFailure,
  checkSingleProviderRequested,
  checkSingleProviderSuccess,
  ensureProvidersChecked,
  prepareOnboardingAdaptersRequested,
  setAllProvidersLoading,
  setNpxStatus,
  providerAvailabilityPanelOpened,
  providerAvailabilityPanelClosed,
  providerDiscoveryStarted,
  providerDiscoverySettled,
  providerModelsRefreshHandled,
  providerAvailabilityStopped,
} from '../agent-availability-slice';
import type { ProviderStatus } from '../agent-availability-types';
import { isProviderAuthFlowSupported } from '$features/providers/provider-auth-flow.client';
import { selectProviderAuthFlowOptional } from '$features/providers/provider-auth-flow-selectors';
import {
  claudeAuthFlowRequested,
  providerAuthFlowCapabilityChanged,
} from '$features/providers/provider-auth-flow-slice';
import { hostExecutionConnectionChanged } from '../../host-execution/host-execution-slice';
import { reloadModelsForProvider } from '../../model/model-slice';
import { providerInstallCommand } from '$features/providers/utils/provider-install-commands';
import { providerModelsCacheCleared } from '../../provider-models/provider-models-slice';

const logger = createLogger('ProviderAvailabilitySaga');

interface IpcResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

interface SingleProviderResult extends IpcResult<ProviderStatus> {
  providerId?: string;
}

/**
 * `force` omitted is an explicit recheck (forced); sweeps pass it. `forceAuth`
 * forces only the auth probe of a passive check.
 */
export function* checkSingleProviderWorker(
  providerId: string,
  force?: boolean,
  forceAuth?: boolean,
) {
  // Snapshot the provider's check generation before the probe: the reducer
  // discards the terminal action when a newer check started meanwhile, so a
  // slow stale probe (e.g. a focus-triggered sweep that started before an
  // install finished) can never overwrite a fresher result.
  const connection = yield* selectPrincipalConnectionContext.effect();
  const epoch = (yield* selectProviderCheckEpochMap.effect())[providerId] ?? 0;
  try {
    const result: SingleProviderResult = yield* call(
      invoke<SingleProviderResult>,
      IPC_CHANNELS.PROVIDERS.CHECK_SINGLE,
      force === undefined
        ? providerId
        : { providerId, force, ...(forceAuth ? { forceAuth: true } : {}) },
    );
    if (connection !== (yield* selectPrincipalConnectionContext.effect())) return;
    if (result?.success && result.data) {
      yield* put(checkSingleProviderSuccess(providerId, result.data, epoch));
      const currentEpoch = (yield* selectProviderCheckEpochMap.effect())[providerId] ?? 0;
      return currentEpoch === epoch ? result.data : undefined;
    }
    yield* put(checkSingleProviderFailure(providerId, epoch));
  } catch (error) {
    if (connection !== (yield* selectPrincipalConnectionContext.effect())) return;
    logger.error(`Provider availability check failed for ${providerId}`, { error });
    yield* put(checkSingleProviderFailure(providerId, epoch));
  } finally {
    if (yield* cancelled()) yield* put(checkSingleProviderFailure(providerId, epoch));
  }
}

function* discoverProviders(silent: boolean) {
  const connection = yield* selectPrincipalConnectionContext.effect();
  yield* put(providerDiscoveryStarted());
  const revision = yield* selectProviderDiscoveryRevision.effect();
  try {
    const result = yield* call(
      invoke<IpcResult<ProviderAvailabilityResult>>,
      IPC_CHANNELS.PROVIDERS.GET_AVAILABILITY,
    );
    if (connection !== (yield* selectPrincipalConnectionContext.effect())) return false;
    if (!result?.success || !result.data) {
      yield* put(
        providerDiscoverySettled(revision, {
          error: silent ? null : result?.error || m.settings_providers_checkError(),
          failed: true,
        }),
      );
      return false;
    }
    yield* put(
      providerDiscoverySettled(revision, {
        hiddenProviders: result.data.hiddenProviders,
        error: null,
      }),
    );
    if (result.data.npx) yield* put(setNpxStatus(result.data.npx));
    return true;
  } catch (error) {
    if (connection !== (yield* selectPrincipalConnectionContext.effect())) return false;
    yield* put(
      providerDiscoverySettled(revision, {
        error: silent
          ? null
          : error instanceof Error
            ? error.message
            : m.settings_providers_unknownError(),
        failed: true,
      }),
    );
    return false;
  }
}

/** Only an explicit refresh forces fresh auth probes; passive sweeps use the daemon's cache. */
export function* checkAllProvidersWorker(silent = false, force = false) {
  yield* put(prepareOnboardingAdaptersRequested());
  const refreshModels = yield* selectProviderModelsRefreshPending.effect();
  const refreshRevision = yield* selectProviderModelsRefreshRevision.effect();
  const connection = yield* selectPrincipalConnectionContext.effect();
  const providerIds = Object.values(PROVIDER_AVAILABILITY_KEY_TO_ID);
  yield* put(setAllProvidersLoading(Object.fromEntries(providerIds.map((id) => [id, true]))));

  // A passive sweep rides the daemon's auth cache, except for installed
  // providers not known to be signed in: a sign-in from an outside terminal is
  // what a return to the app should pick up.
  const forceAuth: Record<string, boolean> = {};
  if (!force)
    for (const providerId of providerIds)
      forceAuth[providerId] = yield* selectProviderAuthUnconfirmed.effect(providerId);

  try {
    const [discovered] = yield* all([
      call(discoverProviders, silent),
      all(
        providerIds.map((providerId) =>
          call(checkSingleProviderWorker, providerId, force, forceAuth[providerId]),
        ),
      ),
    ]);
    if (
      discovered &&
      refreshModels &&
      refreshRevision === (yield* selectProviderModelsRefreshRevision.effect())
    ) {
      yield* put(providerModelsRefreshHandled(refreshRevision));
      yield* put(providerModelsCacheCleared());
      yield* put(reloadModelsForProvider());
    }
  } finally {
    const wasCancelled = yield* cancelled();
    if (!wasCancelled && connection === (yield* selectPrincipalConnectionContext.effect()))
      yield* put(checkAllProvidersComplete());
  }
}

function* handleCheckAllProvidersRequest(action: ReturnType<typeof checkAllProvidersRequested>) {
  yield* race({
    checked: call(checkAllProvidersWorker, action.payload[1] === true, action.payload[0] === true),
    changed: take(hostExecutionConnectionChanged),
  });
}

function* handleEnsureProvidersChecked(_action: ReturnType<typeof ensureProvidersChecked>) {
  const hasCheckedOnce = yield* selectHasCheckedOnce.effect();
  if (!hasCheckedOnce && !(yield* selectIsAnyProviderLoading.effect()))
    yield* put(checkAllProvidersRequested());
}

function* watchPanelRefresh(
  action:
    | ReturnType<typeof providerAvailabilityPanelOpened>
    | ReturnType<typeof providerAvailabilityPanelClosed>,
) {
  if (action.type === providerAvailabilityPanelClosed.type) return;
  const events = eventChannel<boolean>((emit) => {
    const focus = () => emit(true);
    const visibility = () => {
      if (document.visibilityState === 'visible') emit(true);
    };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, buffers.sliding(1));
  try {
    yield* put(checkAllProvidersRequested());
    while (true) {
      yield* take(events);
      yield* put(checkAllProvidersRequested(false, true));
    }
  } finally {
    events.close();
  }
}

function* handleSingleProviderRequest(action: ReturnType<typeof checkSingleProviderRequested>) {
  yield* put(prepareOnboardingAdaptersRequested());
  yield* call(checkSingleProviderWorker, action.payload[0]);
}

type LoginAction =
  | ReturnType<typeof providerLoginRequested>
  | ReturnType<typeof providerLoginTerminalFallbackRequested>;

/**
 * Only the daemon catalog's login command runs, never a caller string. A
 * provider used through npx logs in through npx too.
 */
function* resolveLoginCommand(providerId: string) {
  const entry = yield* select(selectProviderCatalogEntry.select, providerId);
  if (entry?.npxLoginCommandHint && (yield* selectProviderRunsViaNpx.effect(providerId))) {
    return entry.npxLoginCommandHint;
  }
  if (entry?.loginCommandHint) return entry.loginCommandHint;
  return providerId === 'claude-code' ? 'claude auth login' : undefined;
}

type InstallAction = ReturnType<typeof providerInstallRequested>;
type TerminalAction = LoginAction | InstallAction;

/** Run `command` in a new root drawer terminal and open the drawer on it. */
function* runInRootTerminal(
  action: TerminalAction,
  command: string | undefined,
  started: (providerId: string, terminalId: string) => { type: string },
) {
  try {
    const [providerId] = action.payload;
    if (!command) throw new Error(m.terminal_adapter_openFailed_error());
    const result = yield* call(
      invoke<{ ok: boolean; terminalId?: string; error?: string }>,
      IPC_CHANNELS.TERMINAL.CREATE_WITH_COMMAND,
      { workspaceId: ROOT_WORKSPACE_ID, command, interactive: true },
    );
    if (!result.ok || !result.terminalId) {
      throw new Error(result.error || m.terminal_adapter_openFailed_error());
    }
    yield* put(openTerminalOverlay(ROOT_WORKSPACE_ID, result.terminalId));
    yield* put(started(providerId, result.terminalId));
    yield* put(action.success(undefined));
  } catch (cause) {
    yield* put(
      action.failure(
        cause instanceof Error ? cause : new Error(m.terminal_adapter_openFailed_error()),
      ),
    );
  } finally {
    if (yield* cancelled()) {
      yield* put(action.failure(new Error(m.terminal_adapter_openFailed_error())));
    }
  }
}

/** @internal */
export function* openProviderLoginWorker(action: LoginAction) {
  const [providerId] = action.payload;
  const forceTerminal = action.type === providerLoginTerminalFallbackRequested.type;
  if (providerId === 'claude-code' && !forceTerminal) {
    const authFlowState = yield* selectProviderAuthFlowOptional.effect();
    let supported = authFlowState?.supported === true;
    if (authFlowState && !authFlowState.capabilityKnown) {
      supported = yield* call(isProviderAuthFlowSupported);
      yield* put(providerAuthFlowCapabilityChanged(supported));
    }
    if (supported) {
      yield* put(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      yield* put(action.success(undefined));
      return;
    }
  }
  const command = yield* resolveLoginCommand(providerId);
  yield* call(runInRootTerminal, action, command, providerLoginStarted);
}

/** @internal Only the renderer-owned install allowlist runs, never a caller string. */
export function* openProviderInstallWorker(action: InstallAction) {
  const command = providerInstallCommand(action.payload[0]);
  yield* call(runInRootTerminal, action, command, providerInstallStarted);
}

/** Repeat clicks for a provider share its in-flight launch instead of opening more terminals. */
function* coalesceProviderTerminalRequests<A extends TerminalAction>(
  worker: (action: A) => Generator<unknown, void, unknown>,
  pending: Map<string, A>,
  action: A,
) {
  const [providerId] = action.payload;
  const leader = pending.get(providerId);
  if (!leader) {
    pending.set(providerId, action);
    try {
      yield* call(worker, action);
    } finally {
      pending.delete(providerId);
    }
    return;
  }
  try {
    yield* call(() => leader.promise);
    yield* put(action.success(undefined));
  } catch (cause) {
    yield* put(action.failure(cause instanceof Error ? cause : new Error(String(cause))));
  } finally {
    if (yield* cancelled()) {
      yield* put(action.failure(new Error(m.terminal_adapter_openFailed_error())));
    }
  }
}

/**
 * While the drawer shows the launched terminal, re-check the provider; once
 * `done` holds (installed, or logged in) close the drawer so the card's next
 * step is visible. Leaving or closing the drawer stops the watch.
 */
function* dismissOnProviderReady(
  done: (status: ProviderStatus | undefined) => boolean,
  action: ReturnType<typeof providerLoginStarted> | ReturnType<typeof providerInstallStarted>,
) {
  const [providerId, terminalId] = action.payload;
  while (true) {
    yield* delay(2000);
    const before = yield* selectWorkspaceTerminalState.effect(ROOT_WORKSPACE_ID);
    if (!before.isOpen || before.activeTerminalId !== terminalId || before.selectedScriptId) return;
    if ((yield* selectProviderLoadingMap.effect())[providerId]) continue;
    const status = yield* call(checkSingleProviderWorker, providerId);
    if (done(status)) {
      const current = yield* selectWorkspaceTerminalState.effect(ROOT_WORKSPACE_ID);
      if (current.isOpen && current.activeTerminalId === terminalId && !current.selectedScriptId) {
        yield* put(closeTerminalOverlay(ROOT_WORKSPACE_ID));
      }
      return;
    }
  }
}

export function* providerAvailabilitySaga() {
  try {
    // Register request ownership before async catalog hydration so setup's one
    // boot-time ensure cannot be missed. This removes the need for setup polling
    // without initiating an extra sweep from provider availability itself.
    yield* takeEvery(checkSingleProviderRequested, handleSingleProviderRequest);
    yield* takeEvery(
      [providerLoginRequested, providerLoginTerminalFallbackRequested],
      coalesceProviderTerminalRequests<LoginAction>,
      openProviderLoginWorker,
      new Map(),
    );
    yield* takeLatest(
      providerLoginStarted,
      dismissOnProviderReady,
      (status) => status?.available === true && status.authenticated === true,
    );
    yield* takeEvery(
      providerInstallRequested,
      coalesceProviderTerminalRequests<InstallAction>,
      openProviderInstallWorker,
      new Map(),
    );
    yield* takeLatest(
      providerInstallStarted,
      dismissOnProviderReady,
      (status) => status?.available === true,
    );
    yield* takeEvery(ensureProvidersChecked, handleEnsureProvidersChecked);
    yield* takeSingleFlightInContext(
      checkAllProvidersRequested,
      () => 'all-providers',
      handleCheckAllProvidersRequest,
    );
    yield* takeLatestInContext(
      [providerAvailabilityPanelOpened, providerAvailabilityPanelClosed],
      (action) => action.payload[0],
      watchPanelRefresh,
    );
    // Keep this owner alive so root teardown reaches its cleanup block.
    yield* take(providerAvailabilityStopped);
  } finally {
    yield* put(providerAvailabilityStopped());
  }
}
