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
import { all, call, cancel, cancelled, fork, put, race, take, takeLatest } from 'typed-redux-saga';
import type { Task } from 'redux-saga';
import { invoke, isElectron, shell } from '$lib/electron-bridge';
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
import { hostExecutionConnectionChanged } from '$store/renderer/slices/host-execution/host-execution-slice';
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
  claudeAuthFlowRelayUnavailable,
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
  canRelayCallback(): boolean;
  bindCallbackRelay(port: number): Promise<ProviderAuthCallbackRelayResult>;
  waitCallbackRelay(port: number): Promise<ProviderAuthCallbackRelayResult>;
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
  canRelayCallback: isElectron,
  bindCallbackRelay: (port) =>
    invoke<ProviderAuthCallbackRelayResult>(IPC_CHANNELS.PROVIDER_AUTH_FLOW.START_CALLBACK_RELAY, {
      port,
      mode: 'bind',
    }),
  waitCallbackRelay: (port) =>
    invoke<ProviderAuthCallbackRelayResult>(IPC_CHANNELS.PROVIDER_AUTH_FLOW.START_CALLBACK_RELAY, {
      port,
      mode: 'wait',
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
  let relayFailed = false;
  try {
    const result = yield* call(deps.waitCallbackRelay, port);
    if (result.ok && result.query) {
      const current = yield* selectProviderAuthFlow.effect();
      if (current.flow?.flowId === flowId && !isProviderAuthFlowTerminal(current.flow.phase)) {
        try {
          yield* call(deps.deliverCallback, flowId, result.query);
        } catch (error) {
          logger.warn('Failed to forward OAuth callback to remote daemon', { flowId, error });
        }
      }
    } else if (!result.ok && result.reason !== 'stopped') {
      relayFailed = true;
      yield* put(claudeAuthFlowRelayUnavailable());
    }
  } catch (error) {
    logger.warn('Local OAuth callback relay failed', { flowId, port, error });
    relayFailed = true;
    yield* put(claudeAuthFlowRelayUnavailable());
  } finally {
    if (!relayFailed) {
      yield* put(claudeAuthFlowRelayChanged(false));
    }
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

function pickPrimaryAuthUrl(
  snapshot: ProviderAuthFlowSnapshot,
  isLocalDaemon: boolean,
  canRelay: boolean,
  relayUnavailable: boolean,
): string | null {
  const remoteNeedsManual =
    !isLocalDaemon && (!canRelay || relayUnavailable || !snapshot.callbackPort);
  if (remoteNeedsManual) {
    return snapshot.manualAuthUrl ?? snapshot.browserAuthUrl ?? null;
  }
  return snapshot.browserAuthUrl ?? snapshot.manualAuthUrl ?? null;
}

function resolveRelayPort(
  snapshot: ProviderAuthFlowSnapshot,
  isLocalDaemon: boolean,
  canRelay: boolean,
  relayUnavailable: boolean,
): number | null {
  if (isLocalDaemon || !canRelay || relayUnavailable) return null;
  if (!snapshot.browserAuthUrl || !snapshot.callbackPort) return null;
  return snapshot.callbackPort;
}

interface AwaitingBrowserPlan {
  relayPort: number | null;
  targetUrl: string | null;
  shouldAutoOpen: boolean;
  isLocalDaemon: boolean;
  canRelay: boolean;
}

function* planAwaitingBrowser(
  deps: ProviderAuthFlowSagaDeps,
  snapshot: ProviderAuthFlowSnapshot,
  relayAlreadyStarted: boolean,
) {
  if (snapshot.phase !== 'awaiting_browser') {
    return null;
  }
  const state = yield* selectProviderAuthFlow.effect();
  if (!state.open) return null;

  const isLocalDaemon = yield* selectIsDaemonLocal.effect();
  const canRelay = deps.canRelayCallback();

  if (!isLocalDaemon && !canRelay && !state.relayUnavailable) {
    yield* put(claudeAuthFlowRelayUnavailable());
  }

  const relayUnavailable = state.relayUnavailable || (!isLocalDaemon && !canRelay);
  const relayPort = relayAlreadyStarted
    ? null
    : resolveRelayPort(snapshot, isLocalDaemon, canRelay, relayUnavailable);

  const shouldAutoOpen = state.browserOpenedFlowId !== snapshot.flowId;
  const targetUrl = shouldAutoOpen
    ? pickPrimaryAuthUrl(snapshot, isLocalDaemon, canRelay, relayUnavailable)
    : null;

  return {
    relayPort,
    targetUrl,
    shouldAutoOpen,
    isLocalDaemon,
    canRelay,
  } satisfies AwaitingBrowserPlan;
}

function* openBrowserForFlow(
  deps: ProviderAuthFlowSagaDeps,
  flowId: string,
  targetUrl: string,
  markOpened: boolean,
) {
  const current = yield* selectProviderAuthFlow.effect();
  if (!current.open) return;
  if (markOpened) {
    if (current.browserOpenedFlowId === flowId) return;
    yield* put(claudeAuthFlowBrowserOpened(flowId));
  }
  try {
    yield* call(deps.openExternalUrl, targetUrl);
  } catch (error) {
    logger.warn('Failed to open Claude auth URL in OS browser', {
      flowId,
      error,
    });
  }
}

function* bindRelayBeforeOpen(deps: ProviderAuthFlowSagaDeps, port: number) {
  try {
    const { result, closed, connectionChanged } = yield* race({
      result: call(deps.bindCallbackRelay, port),
      closed: take(claudeAuthFlowClosed),
      connectionChanged: take(hostExecutionConnectionChanged),
    });
    if (connectionChanged) return 'connectionChanged' as const;
    if (closed) return 'closed' as const;
    if (result?.ok) return 'bound' as const;
    if (result?.reason !== 'stopped') {
      yield* put(claudeAuthFlowRelayUnavailable());
    }
    return 'unavailable' as const;
  } catch (error) {
    logger.warn('Failed to bind local OAuth callback relay', { port, error });
    yield* put(claudeAuthFlowRelayUnavailable());
    return 'unavailable' as const;
  }
}

function* runFlowWorker(
  deps: ProviderAuthFlowSagaDeps,
  action: ReturnType<typeof claudeAuthFlowRequested>,
) {
  const [params, origin] = action.payload;
  yield* call(stopRelayQuietly, deps);

  let relayTask: Task | null = null;
  let activeFlowId: string | null = null;
  let settledTerminal = false;
  const startPromise = deps.startFlow(params);

  try {
    let started: ProviderAuthFlowSnapshot;
    try {
      const { response, closedDuringStart, connectionChanged } = yield* race({
        response: call(() => startPromise),
        closedDuringStart: take(claudeAuthFlowClosed),
        connectionChanged: take(hostExecutionConnectionChanged),
      });
      if (connectionChanged) {
        settledTerminal = true;
        return;
      }
      if (closedDuringStart || !response) {
        void startPromise.then(
          (late) => deps.cancelFlow(late.flowId).catch(() => {}),
          () => {},
        );
        settledTerminal = true;
        return;
      }
      started = response;
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : m.providers_authFlow_startFailed_error();
      yield* put(claudeAuthFlowStartFailed(message));
      return;
    }

    activeFlowId = started.flowId;
    yield* put(claudeAuthFlowStarted(started));

    const postStartState = yield* selectProviderAuthFlow.effect();
    if (!postStartState.open) {
      try {
        yield* call(deps.cancelFlow, started.flowId);
      } catch {
        // Best-effort cleanup if closed concurrently with startFlow resolution.
      }
      settledTerminal = true;
      return;
    }

    // Drive post-start handling from the merged Redux snapshot so an early
    // `providers:auth-flow-changed` event arriving during `startFlow` is never missed.
    const effective =
      postStartState.flow?.flowId === started.flowId ? postStartState.flow : started;

    const applyAwaitingBrowser = function* (snapshot: ProviderAuthFlowSnapshot) {
      const plan = yield* planAwaitingBrowser(
        deps,
        snapshot,
        relayTask !== null && relayTask.isRunning(),
      );
      if (!plan) return 'continue' as const;

      let targetUrl = plan.targetUrl;
      if (plan.relayPort !== null && (!relayTask || !relayTask.isRunning())) {
        const outcome = yield* bindRelayBeforeOpen(deps, plan.relayPort);
        if (outcome === 'connectionChanged') return 'connectionChanged' as const;
        if (outcome === 'closed') return 'closed' as const;
        if (outcome === 'bound') {
          relayTask = yield* fork(runCallbackRelayWorker, deps, snapshot.flowId, plan.relayPort);
        } else if (plan.shouldAutoOpen) {
          targetUrl = pickPrimaryAuthUrl(snapshot, plan.isLocalDaemon, plan.canRelay, true);
        }
      }

      if (plan.shouldAutoOpen && targetUrl) {
        yield* openBrowserForFlow(deps, snapshot.flowId, targetUrl, true);
      }
      return 'continue' as const;
    };

    const initialOutcome = yield* applyAwaitingBrowser(effective);
    if (initialOutcome === 'connectionChanged') {
      settledTerminal = true;
      return;
    }
    if (initialOutcome === 'closed') {
      try {
        yield* call(deps.cancelFlow, started.flowId);
      } catch (error) {
        logger.warn('Failed to cancel auth flow on close', { flowId: started.flowId, error });
      }
      settledTerminal = true;
      return;
    }

    let handledSuccessFor: string | null = null;
    if (effective.phase === 'succeeded') {
      handledSuccessFor = effective.flowId;
      settledTerminal = true;
      yield* call(handleFlowSucceeded, deps, effective, origin);
      return;
    }
    if (isProviderAuthFlowTerminal(effective.phase)) {
      settledTerminal = true;
      return;
    }

    while (true) {
      const { event, closed, connectionChanged, openRequested } = yield* race({
        event: take(claudeAuthFlowEventReceived),
        closed: take(claudeAuthFlowClosed),
        connectionChanged: take(hostExecutionConnectionChanged),
        openRequested: take(claudeAuthFlowOpenBrowserRequested),
      });

      if (connectionChanged) {
        settledTerminal = true;
        return;
      }

      if (closed) {
        try {
          yield* call(deps.cancelFlow, started.flowId);
        } catch (error) {
          logger.warn('Failed to cancel auth flow on close', { flowId: started.flowId, error });
        }
        settledTerminal = true;
        return;
      }

      if (openRequested) {
        const [target] = openRequested.payload;
        const current = yield* selectProviderAuthFlow.effect();
        const flow = current.flow;
        if (!flow || flow.flowId !== started.flowId) continue;
        const isLocalDaemon = yield* selectIsDaemonLocal.effect();
        const canRelay = deps.canRelayCallback();
        let targetUrl =
          target === 'manual'
            ? (flow.manualAuthUrl ?? flow.browserAuthUrl ?? null)
            : pickPrimaryAuthUrl(flow, isLocalDaemon, canRelay, current.relayUnavailable);
        if (!targetUrl) continue;

        if (
          targetUrl === flow.browserAuthUrl &&
          !current.relayActive &&
          (!relayTask || !relayTask.isRunning())
        ) {
          const port = resolveRelayPort(flow, isLocalDaemon, canRelay, current.relayUnavailable);
          if (port !== null) {
            const outcome = yield* bindRelayBeforeOpen(deps, port);
            if (outcome === 'connectionChanged') {
              settledTerminal = true;
              return;
            }
            if (outcome === 'closed') {
              try {
                yield* call(deps.cancelFlow, started.flowId);
              } catch (error) {
                logger.warn('Failed to cancel auth flow on close', {
                  flowId: started.flowId,
                  error,
                });
              }
              settledTerminal = true;
              return;
            }
            if (outcome === 'bound') {
              relayTask = yield* fork(runCallbackRelayWorker, deps, flow.flowId, port);
            } else if (target !== 'manual') {
              targetUrl = pickPrimaryAuthUrl(flow, isLocalDaemon, canRelay, true);
            }
          }
        }
        if (targetUrl) {
          yield* openBrowserForFlow(deps, flow.flowId, targetUrl, false);
        }
        continue;
      }

      if (!event) continue;
      const [snapshot] = event.payload;
      if (snapshot.flowId !== started.flowId) continue;

      if (snapshot.phase === 'awaiting_browser') {
        const outcome = yield* applyAwaitingBrowser(snapshot);
        if (outcome === 'connectionChanged') {
          settledTerminal = true;
          return;
        }
        if (outcome === 'closed') {
          try {
            yield* call(deps.cancelFlow, started.flowId);
          } catch (error) {
            logger.warn('Failed to cancel auth flow on close', { flowId: started.flowId, error });
          }
          settledTerminal = true;
          return;
        }
      } else if (snapshot.phase === 'succeeded') {
        if (handledSuccessFor !== snapshot.flowId) {
          handledSuccessFor = snapshot.flowId;
          settledTerminal = true;
          yield* call(handleFlowSucceeded, deps, snapshot, origin);
        }
        return;
      } else if (isProviderAuthFlowTerminal(snapshot.phase)) {
        settledTerminal = true;
        return;
      }
    }
  } finally {
    if (relayTask) {
      yield* cancel(relayTask);
      relayTask = null;
    }
    yield* call(stopRelayQuietly, deps);
    if ((yield* cancelled()) && !settledTerminal) {
      if (activeFlowId) {
        try {
          yield* call(deps.cancelFlow, activeFlowId);
        } catch {
          // Best-effort cleanup when superseded by a newer flow request.
        }
      } else {
        void startPromise.then(
          (late) => deps.cancelFlow(late.flowId).catch(() => {}),
          () => {},
        );
      }
    }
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
    takeLatest(claudeAuthFlowSubmitCodeRequested, submitCodeWorker, deps),
    takeLatest(claudeAuthFlowRetryRequested, retryWorker),
    takeLatest(claudeAuthFlowUseTerminalRequested, useTerminalWorker),
  ]);
}
