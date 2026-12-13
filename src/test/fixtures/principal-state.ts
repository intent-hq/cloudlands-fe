import { createCollection, getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '$store/renderer/store';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { connectionStatusChanged } from '$store/renderer/slices/daemon-health/daemon-health-slice';
import { daemonEventsSubscribed } from '$store/renderer/slices/workspace-events/workspace-events-slice';
import type { StoreState } from '$store/renderer/types';
import { initialState as userPreferences } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { repositoryCheckoutReducer } from '$store/renderer/slices/repository-checkout/repository-checkout-slice';
import { initialState as workspaceInitialState } from '$store/renderer/slices/workspace/workspace-slice';
import {
  principalContextChanged,
  principalReceived,
} from '$store/renderer/slices/principal/principal-slice';
import { createAdmittedLegacyPrincipal } from './admitted-legacy-principal';
import type { DaemonMode } from '$shared/types/connections';

/** An admitted legacy caller for consumer tests that previously assumed a saved window was authority. */
export function withLegacyPrincipal(input: object, role: 'owner' | 'guest' = 'owner'): StoreState {
  const state = input as Partial<StoreState>;
  const { hasReceivedList: _hasReceivedList, ...connections } = state.connections ?? {};
  const { health: _health, ...daemonHealth } = state.daemonHealth ?? {};
  const { subscriptionPending: _subscriptionPending, ...workspaceEvents } =
    state.workspaceEvents ?? {};
  return {
    ...state,
    ...createAdmittedLegacyPrincipal({ connections, daemonHealth, workspaceEvents }, role),
    userPreferences: { ...userPreferences, labsMultiplayerEnabled: true, ...state.userPreferences },
    repositoryCheckout: state.repositoryCheckout ?? repositoryCheckoutReducer.initialState,
  } as StoreState;
}

/** Admit a caller in component tests using the real store but no transport sagas. */
export function admitLegacyPrincipal(
  role: 'owner' | 'guest' = 'owner',
  capabilities: {
    workspaceLabels?: 1;
    workspaceAutoArchiveOptOut?: 1;
    gitlabCheckout?: boolean;
    sessionImport?: 1;
    conversationGoal?: 1;
    agentSteer?: 1;
    remoteSetupRetry?: 1;
    agentCompact?: 1;
    agentHandOff?: 1;
    repoCreate?: 1;
    remoteScripts?: 1;
    workspaceLineage?: 1;
    lineageSenderVerified?: 1;
    localWhisper?: 1;
    guestBrowserTabs?: 1;
    workspaceCreateAtomic?: 1;
  } = {},
  daemonMode?: DaemonMode,
): void {
  const { connections: current } = store.state;
  store.dispatch(
    connectionsListReceived({
      connections: getItems(current.connections),
      activeId: current.activeId,
      windowBackendId: current.windowBackendId,
    }),
  );
  store.dispatch(connectionStatusChanged('connected'));
  if (!store.state.workspaceEvents.subscriptionGeneration) store.dispatch(daemonEventsSubscribed());
  const { principal } = withLegacyPrincipal(store.state, role);
  store.dispatch(principalContextChanged(principal.context));
  store.dispatch(
    principalReceived(
      { context: principal.context!, invalidation: 0, presentationVersion: 0 },
      {
        ...principal.snapshot!,
        capabilities: { ...principal.snapshot!.capabilities, ...capabilities },
        ...(daemonMode ? { daemonMode } : {}),
      },
    ),
  );
}

/** The admitted backend reports `daemonMode` in its hello (e.g. an orchestrator). */
export function withBackendDaemonMode(state: StoreState, daemonMode: DaemonMode): StoreState {
  return {
    ...state,
    principal: { ...state.principal, snapshot: { ...state.principal.snapshot!, daemonMode } },
  };
}

/** Current admitted host roles for consumer tests, without a linked external profile. */
export function withHostPrincipal(
  input: object,
  role: 'owner' | 'member' | 'guest' = 'owner',
): StoreState {
  const state = withLegacyPrincipal(input);
  return {
    ...state,
    principal: {
      ...state.principal,
      snapshot: {
        ...state.principal.snapshot!,
        principal: {
          ...state.principal.snapshot!.principal,
          hostRole: role,
          isAdministrator: role === 'owner',
          hostMembershipRevision: 1,
        },
        capabilities: {
          hostMembership: true,
          collaborationIdentity: true,
          personalPairing: true,
          authenticatedDevices: true,
        },
      },
    },
  };
}

/**
 * A settled window viewing workspace `wsId`: its owner on their own host, or
 * a guest it was shared with (a `collaborator` row on a guest principal).
 * The workspace list holds only `wsId`; any rows in `input` are replaced.
 */
export function withWorkspaceViewer(
  input: object,
  wsId: string,
  viewer: 'owner' | 'guest',
): StoreState {
  const state = input as Partial<StoreState>;
  return withLegacyPrincipal(
    {
      ...state,
      workspace: {
        ...workspaceInitialState,
        ...state.workspace,
        hasLoaded: true,
        workspaces: createCollection('id', [
          { id: wsId, myRole: viewer === 'owner' ? 'owner' : 'collaborator' },
        ]),
      },
    },
    viewer,
  );
}
