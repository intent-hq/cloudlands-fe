/**
 * Redux slice for the guided Claude Code auth flow (`providers.authFlow.*`,
 * PROTOCOL §5.62).
 *
 * Never stores secrets, OAuth codes, or callback URLs — submitted codes travel
 * through `auth-flow-code-stash.ts` outside Redux, and `setupToken` secrets are
 * persisted directly inside `intentd`.
 */
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  isProviderAuthFlowTerminal,
  type ProviderAuthFlowSnapshot,
  type StartProviderAuthFlowParams,
} from '$shared/provider-auth-flow';
import { hostExecutionConnectionChanged } from '$store/renderer/slices/host-execution/host-execution-slice';

export type ProviderAuthFlowOrigin =
  | {
      kind: 'defaultLogin';
      providerId: string;
    }
  | {
      kind: 'profileFolderLogin';
      providerId: string;
      profileId: string;
      profileName?: string;
    }
  | {
      kind: 'setupToken';
      providerId: string;
      profileId?: string;
      profileName?: string;
      backup?: boolean;
      remoteCompatible?: boolean;
    };

export interface ProviderAuthFlowState {
  /** Whether the connected daemon advertises `server.capabilities.providerAuthFlow === 1`. */
  supported: boolean;
  /** True once `supported` has been queried for the current daemon connection. */
  capabilityKnown: boolean;
  /** Whether the guided sign-in dialog is visible. */
  open: boolean;
  /** Latest daemon snapshot for the current flow. */
  flow: ProviderAuthFlowSnapshot | null;
  /** What opened the dialog (drives post-success refresh and terminal fallback). */
  origin: ProviderAuthFlowOrigin | null;
  /** Parameters used to start the current flow (reused on Try again). */
  lastStartParams: StartProviderAuthFlowParams | null;
  /** Error starting the flow before the daemon returned a snapshot. */
  startError: string | null;
  /** True while `providers.authFlow.submitCode` is in flight. */
  submittingCode: boolean;
  /** Inline validation or submission error for the pasted code field. */
  codeError: string | null;
  /** `flowId` for which we already auto-opened the OS browser once. */
  browserOpenedFlowId: string | null;
  /** True while the local Electron loopback callback relay is listening (remote daemon). */
  relayActive: boolean;
  /** True when on a remote daemon and local loopback callback forwarding is unavailable or failed. */
  relayUnavailable: boolean;
}

/** @internal */
export const initialProviderAuthFlowState: ProviderAuthFlowState = {
  supported: false,
  capabilityKnown: false,
  open: false,
  flow: null,
  origin: null,
  lastStartParams: null,
  startError: null,
  submittingCode: false,
  codeError: null,
  browserOpenedFlowId: null,
  relayActive: false,
  relayUnavailable: false,
};

export const providerAuthFlowCapabilityChanged = createAction<[supported: boolean]>(
  'providerAuthFlow/capabilityChanged',
);

export const claudeAuthFlowRequested = createAction<
  [params: StartProviderAuthFlowParams, origin: ProviderAuthFlowOrigin]
>('providerAuthFlow/requested');

export const claudeAuthFlowStarted = createAction<[snapshot: ProviderAuthFlowSnapshot]>(
  'providerAuthFlow/started',
);

export const claudeAuthFlowStartFailed = createAction<[message: string]>(
  'providerAuthFlow/startFailed',
);

export const claudeAuthFlowEventReceived = createAction<[snapshot: ProviderAuthFlowSnapshot]>(
  'providerAuthFlow/eventReceived',
);

export const claudeAuthFlowBrowserOpened = createAction<[flowId: string]>(
  'providerAuthFlow/browserOpened',
);

export const claudeAuthFlowRelayChanged = createAction<[active: boolean]>(
  'providerAuthFlow/relayChanged',
);

export const claudeAuthFlowRelayUnavailable = createAction('providerAuthFlow/relayUnavailable');

export const claudeAuthFlowOpenBrowserRequested = createAction<[target?: 'primary' | 'manual']>(
  'providerAuthFlow/openBrowserRequested',
);

/** Reads the stashed code from `auth-flow-code-stash.ts` inside the saga. */
export const claudeAuthFlowSubmitCodeRequested = createAction(
  'providerAuthFlow/submitCodeRequested',
);

export const claudeAuthFlowSubmitCodeSettled = createAction<[error: string | null]>(
  'providerAuthFlow/submitCodeSettled',
);

export const claudeAuthFlowRetryRequested = createAction('providerAuthFlow/retryRequested');

export const claudeAuthFlowUseTerminalRequested = createAction(
  'providerAuthFlow/useTerminalRequested',
);

export const claudeAuthFlowClosed = createAction('providerAuthFlow/closed');

export const providerAuthFlowReducer = createReducer<ProviderAuthFlowState>(
  initialProviderAuthFlowState,
);

providerAuthFlowReducer.with(
  providerAuthFlowCapabilityChanged,
  (state, { payload: [supported] }) => ({
    ...state,
    supported,
    capabilityKnown: true,
  }),
);

providerAuthFlowReducer.with(hostExecutionConnectionChanged, () => initialProviderAuthFlowState);

providerAuthFlowReducer.with(claudeAuthFlowRequested, (state, { payload: [params, origin] }) => ({
  ...state,
  open: true,
  origin,
  lastStartParams: params,
  flow: null,
  startError: null,
  submittingCode: false,
  codeError: null,
  browserOpenedFlowId: null,
  relayActive: false,
  relayUnavailable: false,
}));

providerAuthFlowReducer.with(claudeAuthFlowStarted, (state, { payload: [snapshot] }) => {
  if (!state.open) return state;
  // Do not regress if a newer event already arrived for this flowId.
  if (
    state.flow &&
    state.flow.flowId === snapshot.flowId &&
    state.flow.phase !== 'preparing' &&
    snapshot.phase === 'preparing'
  ) {
    return state;
  }
  return {
    ...state,
    flow: snapshot,
    startError: null,
  };
});

providerAuthFlowReducer.with(claudeAuthFlowStartFailed, (state, { payload: [message] }) => ({
  ...state,
  startError: message,
  submittingCode: false,
}));

providerAuthFlowReducer.with(claudeAuthFlowEventReceived, (state, { payload: [snapshot] }) => {
  if (!state.open && state.flow?.flowId !== snapshot.flowId) return state;
  if (state.flow && state.flow.flowId !== snapshot.flowId && state.open) {
    // Ignore stale events from a previously replaced flow.
    if (isProviderAuthFlowTerminal(snapshot.phase)) return state;
  }
  return {
    ...state,
    flow: snapshot,
    startError: null,
    submittingCode:
      snapshot.phase === 'verifying' || isProviderAuthFlowTerminal(snapshot.phase)
        ? false
        : state.submittingCode,
  };
});

providerAuthFlowReducer.with(claudeAuthFlowBrowserOpened, (state, { payload: [flowId] }) => ({
  ...state,
  browserOpenedFlowId: flowId,
}));

providerAuthFlowReducer.with(claudeAuthFlowRelayChanged, (state, { payload: [active] }) => ({
  ...state,
  relayActive: active,
}));

providerAuthFlowReducer.with(claudeAuthFlowRelayUnavailable, (state) => ({
  ...state,
  relayActive: false,
  relayUnavailable: true,
}));

providerAuthFlowReducer.with(claudeAuthFlowSubmitCodeRequested, (state) => ({
  ...state,
  submittingCode: true,
  codeError: null,
}));

providerAuthFlowReducer.with(claudeAuthFlowSubmitCodeSettled, (state, { payload: [error] }) => ({
  ...state,
  submittingCode: false,
  codeError: error,
}));

providerAuthFlowReducer.with(claudeAuthFlowClosed, (state) => ({
  ...state,
  open: false,
  flow: null,
  origin: null,
  lastStartParams: null,
  startError: null,
  submittingCode: false,
  codeError: null,
  browserOpenedFlowId: null,
  relayActive: false,
  relayUnavailable: false,
}));
