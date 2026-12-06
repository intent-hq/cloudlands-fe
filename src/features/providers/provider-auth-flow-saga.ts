/**
 * Redux-saga orchestrator for the guided Claude Code auth flow
 * (`providers.authFlow.*`, PROTOCOL §5.62).
 *
 * Coordinates:
 * - Starting and cancelling daemon-owned flows
 * - Auto-opening the captured `browserAuthUrl` once per flow (and starting the
 *   local Electron loopback callback relay first when connected to a remote
 *   daemon)
 * - Submitting manual codes / callback URLs from the one-shot stash
 * - Refreshing provider availability and profile state on success
 * - Falling back cleanly to the terminal drawer when requested
 */
import { all, call, fork, put, race, take, takeLatest } from 'typed-redux-saga';
import { invoke, shell } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { notify } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  isProviderAuthFlowTerminal,
  type ProviderAuthCallbackRelayResult,
  type ProviderAuthFlowSnapshot,
} from '$shared/provider-auth-flow';
import { selectIsDaemonLocal } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
import {
  checkSingleProviderRequested,
  ensureProvidersChecked,
  providerAvailabilityPanelOpened,
  providerLoginTerminalFallbackRequested,
} from '$store/renderer/slices/agent-availability/agent-availability-slice';
import {
  providerProfileCheckRequested,
  providerProfileIdentityChanged,
  providerProfileSavedFolderSignInRequested,
  providerProfilesRequested,
  providerProfileStatusChanged,
  providerSettingsSessionOpened,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import { invalidateProviderAuthStatus } from './provider-auth-status.client';
import {
  cancelProviderAuthFlow,
  deliverProviderAuthFlowCallback,
  isProviderAuthFlowSupported,
  startProviderAuthFlow,
  submitProviderAuthFlowCode,
} from './provider-auth-flow.client';
import { takeAuthFlowCode } from './auth-flow-code-stash';
import {
  claudeAuthFlowBrowserOpened,
  claudeAuthFlowClosed,
  claudeAuthFlowEventReceived,
  claudeAuthFlowOpenBrowserRequested,
  claudeAuthFlowRelayChanged,
  claudeAuthFlowRequested,
  claudeAuthFlowRetryRequested,
  claudeAuthFlowStarted,
  claudeAuthFlowStartFailed,
  claudeAuthFlowSubmitCodeRequested,
  claudeAuthFlowSubmitCodeSettled,
  claudeAuthFlowUseTerminalRequested,
  providerAuthFlowCapabilityChanged,
  type ProviderAuthFlowOrigin,
} from './provider-auth-flow-slice';
import { selectProviderAuthFlow } from './provider-auth-flow-selectors';

const logger = createLogger('ProviderAuthFlowSaga');

export interface ProviderAuthFlowSagaDeps {
  isSupported: typeof isProviderAuthFlowSupported;
  startFlow: typeof startProviderAuthFlow;
  submitCode: typeof submitProviderAuthFlowCode;
  deliverCallback: typeof deliverProviderAuthFlowCallback;
  cancelFlow: typeof cancelProviderAuthFlow;
  openExternalUrl(url: string): Promise<void> | void;
  startCallbackRelay(port: number): Promise<ProviderAuthCallbackRelayResult>;
  stopCallbackRelay(): Promise<unknown>;
  invalidateAuthStatus(providerId?: string): void;
  notifySuccess(title: string): void;
}

const defaultDeps: ProviderAuthFlowSagaDeps = {
  isSupported: isProviderAuthFlowSupported,
  startFlow: startProviderAuthFlow,
  submitCode: submitProviderAuthFlowCode,
  deliverCallback: deliverProviderAuthFlowCallback,
  cancelFlow: cancelProviderAuthFlow,
  openExternalUrl: (url) => shell.open(url),
  startCallbackRelay: (port) =>
    invoke<ProviderAuthCallbackRelayResult>(IPC_CHANNELS.PROVIDER_AUTH_FLOW.START_CALLBACK_RELAY, {
      port,
    }),
  stopCallbackRelay: () => invoke(IPC_CHANNELS.PROVIDER_AUTH_FLOW.STOP_CALLBACK_RELAY),
  invalidateAuthStatus: invalidateProviderAuthStatus,
  notifySuccess: (title) => {
    notify.success(title);
  },
};

function* refreshCapabilityWorker(deps: ProviderAuthFlowSagaDeps) {
  const supported = yield* call(deps.isSupported);
  yield* put(providerAuthFlowCapabilityChanged(supported));
}

function* runCallbackRelayWorker(deps: ProviderAuthFlowSagaDeps, flowId: string, port: number) {
  yield* put(claudeAuthFlowRelayChanged(true));
  try {
    const result = yield* call(deps.startCallbackRelay, port);
    if (result.ok && result.query) {
      const current = yield* selectProviderAuthFlow.effect();
      if (current.flow?.flowId === flowId && !isProviderAuthFlowTerminal(current.flow.phase)) {
        try {
          yield* call(deps.deliverCallback, flowId, result.query);
        } catch (error) {
          logger.warn('Failed to forward OAuth callback to remote daemon', { flowId, error });
        }
      }
    }
  } catch (error) {
    logger.warn('Local OAuth callback relay failed', { flowId, port, error });
  } finally {
    yield* put(claudeAuthFlowRelayChanged(false));
  }
}

function* stopRelayQuietly(deps: ProviderAuthFlowSagaDeps) {
  try {
    yield* call(deps.stopCallbackRelay);
  } catch {
    // Best-effort teardown.
  }
}

function* handleFlowSucceeded(
  deps: ProviderAuthFlowSagaDeps,
  snapshot: ProviderAuthFlowSnapshot,
  origin: ProviderAuthFlowOrigin | null,
) {
  yield* call(stopRelayQuietly, deps);
  deps.invalidateAuthStatus(snapshot.providerRef ?? snapshot.providerId);

  if (origin?.kind === 'profileFolderLogin') {
    yield* put(providerProfileStatusChanged(origin.profileId, 'ready'));
    if (snapshot.identity?.email) {
      yield* put(providerProfileIdentityChanged(origin.profileId, snapshot.identity.email));
    }
    yield* put(providerProfileCheckRequested(origin.profileId));
    yield* put(providerProfilesRequested());
    deps.notifySuccess(
      origin.profileName
        ? m.providers_authFlow_signedInProfile_toast({ name: origin.profileName })
        : m.providers_authFlow_signedIn_toast(),
    );
    return;
  }

  if (origin?.kind === 'setupToken') {
    yield* put(providerProfilesRequested());
    if (snapshot.profileId) {
      yield* put(providerProfileCheckRequested(snapshot.profileId));
    }
    deps.notifySuccess(
      origin.profileName
        ? m.providers_authFlow_tokenSavedProfile_toast({ name: origin.profileName })
        : m.providers_authFlow_tokenSaved_toast(),
    );
    return;
  }

  yield* put(checkSingleProviderRequested(snapshot.providerId));
  deps.notifySuccess(m.providers_authFlow_signedIn_toast());
}

function* maybeOpenBrowserAndRelay(
  deps: ProviderAuthFlowSagaDeps,
  snapshot: ProviderAuthFlowSnapshot,
) {
  if (snapshot.phase !== 'awaiting_browser') return;
  const state = yield* selectProviderAuthFlow.effect();
  if (state.browserOpenedFlowId === snapshot.flowId) return;

  const targetUrl = snapshot.browserAuthUrl ?? snapshot.manualAuthUrl;
  if (!targetUrl) return;

  const isLocalDaemon = yield* selectIsDaemonLocal.effect();
  if (!isLocalDaemon && snapshot.browserAuthUrl && snapshot.callbackPort) {
    yield* fork(runCallbackRelayWorker, deps, snapshot.flowId, snapshot.callbackPort);
  }

  yield* put(claudeAuthFlowBrowserOpened(snapshot.flowId));
  try {
    yield* call(deps.openExternalUrl, targetUrl);
  } catch (error) {
    logger.warn('Failed to open Claude auth URL in OS browser', {
      flowId: snapshot.flowId,
      error,
    });
  }
}

function* runFlowWorker(
  deps: ProviderAuthFlowSagaDeps,
  action: ReturnType<typeof claudeAuthFlowRequested>,
) {
  const [params, origin] = action.payload;
  yield* call(stopRelayQuietly, deps);

  let started: ProviderAuthFlowSnapshot;
  try {
    started = yield* call(deps.startFlow, params);
  } catch (error) {
    const message =
      error instanceof Error && error.message
        ? error.message
        : m.providers_authFlow_startFailed_error();
    yield* put(claudeAuthFlowStartFailed(message));
    return;
  }

  yield* put(claudeAuthFlowStarted(started));
  yield* call(maybeOpenBrowserAndRelay, deps, started);

  let handledSuccessFor: string | null = null;
  if (started.phase === 'succeeded') {
    handledSuccessFor = started.flowId;
    yield* call(handleFlowSucceeded, deps, started, origin);
    return;
  }
  if (isProviderAuthFlowTerminal(started.phase)) {
    yield* call(stopRelayQuietly, deps);
    return;
  }

  while (true) {
    const { event, closed } = yield* race({
      event: take(claudeAuthFlowEventReceived),
      closed: take(claudeAuthFlowClosed),
    });

    if (closed) {
      yield* call(stopRelayQuietly, deps);
      try {
        yield* call(deps.cancelFlow, started.flowId);
      } catch (error) {
        logger.warn('Failed to cancel auth flow on close', { flowId: started.flowId, error });
      }
      return;
    }

    if (!event) continue;
    const [snapshot] = event.payload;
    if (snapshot.flowId !== started.flowId) continue;

    if (snapshot.phase === 'awaiting_browser') {
      yield* call(maybeOpenBrowserAndRelay, deps, snapshot);
    } else if (snapshot.phase === 'succeeded') {
      if (handledSuccessFor !== snapshot.flowId) {
        handledSuccessFor = snapshot.flowId;
        yield* call(handleFlowSucceeded, deps, snapshot, origin);
      }
      return;
    } else if (isProviderAuthFlowTerminal(snapshot.phase)) {
      yield* call(stopRelayQuietly, deps);
      return;
    }
  }
}

function* openBrowserWorker(
  deps: ProviderAuthFlowSagaDeps,
  action: ReturnType<typeof claudeAuthFlowOpenBrowserRequested>,
) {
  const [target] = action.payload;
  const state = yield* selectProviderAuthFlow.effect();
  const targetUrl =
    target === 'manual'
      ? (state.flow?.manualAuthUrl ?? state.flow?.browserAuthUrl)
      : (state.flow?.browserAuthUrl ?? state.flow?.manualAuthUrl);
  if (!targetUrl) return;
  try {
    yield* call(deps.openExternalUrl, targetUrl);
  } catch (error) {
    logger.warn('Failed to reopen Claude auth URL in browser', { error });
  }
}

function* submitCodeWorker(deps: ProviderAuthFlowSagaDeps) {
  const code = takeAuthFlowCode();
  const state = yield* selectProviderAuthFlow.effect();
  const flowId = state.flow?.flowId;
  if (!code || !flowId) {
    yield* put(claudeAuthFlowSubmitCodeSettled(m.providers_authFlow_codeRequired_error()));
    return;
  }
  try {
    const res = yield* call(deps.submitCode, flowId, code);
    if (!res.ok || !res.accepted) {
      yield* put(claudeAuthFlowSubmitCodeSettled(m.providers_authFlow_codeRejected_error()));
      return;
    }
    yield* put(claudeAuthFlowSubmitCodeSettled(null));
  } catch (error) {
    const message =
      error instanceof Error && error.message
        ? error.message
        : m.providers_authFlow_codeRejected_error();
    yield* put(claudeAuthFlowSubmitCodeSettled(message));
  }
}

function* retryWorker() {
  const state = yield* selectProviderAuthFlow.effect();
  if (!state.lastStartParams || !state.origin) return;
  yield* put(claudeAuthFlowRequested(state.lastStartParams, state.origin));
}

function* useTerminalWorker() {
  const state = yield* selectProviderAuthFlow.effect();
  const origin = state.origin;
  yield* put(claudeAuthFlowClosed());
  if (origin?.kind === 'profileFolderLogin') {
    yield* put(
      providerProfileSavedFolderSignInRequested({
        setupId: `profile-row-log-in:${origin.providerId}:${origin.profileId}`,
        profileId: origin.profileId,
        useTerminal: true,
      }),
    );
  } else if (origin?.kind === 'defaultLogin') {
    yield* put(providerLoginTerminalFallbackRequested(origin.providerId));
  }
}

export function* providerAuthFlowSaga(deps: ProviderAuthFlowSagaDeps = defaultDeps) {
  yield* all([
    takeLatest(
      [providerSettingsSessionOpened, providerAvailabilityPanelOpened, ensureProvidersChecked],
      refreshCapabilityWorker,
      deps,
    ),
    takeLatest(claudeAuthFlowRequested, runFlowWorker, deps),
    takeLatest(claudeAuthFlowOpenBrowserRequested, openBrowserWorker, deps),
    takeLatest(claudeAuthFlowSubmitCodeRequested, submitCodeWorker, deps),
    takeLatest(claudeAuthFlowRetryRequested, retryWorker),
    takeLatest(claudeAuthFlowUseTerminalRequested, useTerminalWorker),
  ]);
}
