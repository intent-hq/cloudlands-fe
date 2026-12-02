import { store } from '$store/renderer/store';
import type { StoreState } from '$store/renderer/types';
import type { HostRole } from '$shared/types/principal';
import { getPrincipalConnectionContext } from '$store/renderer/slices/principal/principal-context';
import { principalReceived } from '$store/renderer/slices/principal/principal-slice';
import {
  hostExecutionConnectionChanged,
  hostExecutionReceived,
} from '$store/renderer/slices/host-execution/host-execution-slice';
import { admitLegacyPrincipal } from './principal-state';
import { getItem, getItems } from '@themislib/themis/utils/collections/collection-utils';
import {
  setWorkspaceEntity,
  setWorkspaceHasLoaded,
  updateWorkspaceEntity,
} from '$store/renderer/slices/workspace/workspace-slice';
import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
import { createMockWorkspace } from '../factories/workspace.factory';
import { WorkspaceId } from '$shared/types/branded-ids';
import { HOST_EXECUTION_FIXTURE } from './host-execution-state';

/**
 * Controlled renderer fixture only: give the real store the connected host's
 * effective enabled providers (`host.executionContext.enabledProviderIds`),
 * which is now the only source of "is this provider turned on". Admits a
 * legacy owner first when no caller is admitted, and grants host membership
 * so the host list is readable. Call again to change the list.
 *
 * The first call binds host execution to the caller's connection
 * (`hostExecutionConnectionChanged`), which resets the provider catalog,
 * provider settings, the model slice and availability, and bumps the
 * provider-models `clearEpoch`: call it before seeding those, and load models
 * with the current `clearEpoch`. Later calls on the same connection only
 * replace the list.
 */
export function setHostEnabledProviders(
  ids: string[] | null,
  role: HostRole = 'owner',
  { workspaceIds = [] }: { workspaceIds?: string[] } = {},
): void {
  if (!store.state.principal.context || !store.state.principal.snapshot) admitLegacyPrincipal();
  const { principal } = store.state;
  const context = principal.context!;
  const snapshot = principal.snapshot!;
  if (snapshot.principal.hostRole !== role || !snapshot.capabilities.hostMembership) {
    store.dispatch(
      principalReceived(
        {
          context,
          invalidation: principal.invalidation,
          presentationVersion: principal.presentationVersion,
        },
        {
          principal: {
            ...snapshot.principal,
            isAdministrator: role === 'owner',
            hostRole: role,
            hostMembershipRevision: snapshot.principal.hostMembershipRevision ?? 1,
          },
          capabilities: { ...snapshot.capabilities, hostMembership: true },
        },
      ),
    );
  }
  if (store.state.hostExecution.connection !== context) {
    store.dispatch(hostExecutionConnectionChanged(context));
  }
  const { hostExecution } = store.state;
  const execution = hostExecution.context ?? {
    ...HOST_EXECUTION_FIXTURE,
    defaultProviderId: null,
    defaultModelId: null,
  };
  store.dispatch(
    hostExecutionReceived(context, hostExecution.generation, {
      ...execution,
      ...(ids === null ? { enabledProviderIds: undefined } : { enabledProviderIds: ids }),
    }),
  );
  if (role === 'owner') admitOwnerWorkspaces(workspaceIds);
}

/**
 * With host membership, workspace management needs the row a current daemon
 * sends (`canManage: true` for the owner) and a list read under the current
 * admission; without them an owner looks like a guest in workspace scope.
 * Seed `workspaceCatalogReceived` after this, as the daemon resends it.
 */
function admitOwnerWorkspaces(workspaceIds: string[]): void {
  for (const workspace of getItems(store.state.workspace.workspaces)) {
    store.dispatch(updateWorkspaceEntity(workspace.id, { myRole: 'owner', canManage: true }));
  }
  for (const raw of workspaceIds) {
    const id = WorkspaceId(raw);
    if (getItem(store.state.workspace.workspaces, id)) continue;
    store.dispatch(
      setWorkspaceEntity(createMockWorkspace({ id, myRole: 'owner', canManage: true })),
    );
  }
  store.dispatch(
    setWorkspaceHasLoaded(
      true,
      store.state.connections.windowBackendId,
      selectPrincipalActionContext.select(store.state),
    ),
  );
}

/**
 * Plain-object state counterpart of {@link setHostEnabledProviders}: overlays
 * host membership and the host's enabled-provider list onto `state`. Reuses an
 * already admitted principal's connection context (e.g. from
 * `withLegacyPrincipal`); otherwise admits one on a local connection.
 */
export function withHostEnabledProviders<T extends object>(
  state: T,
  ids: string[] | null,
  role: HostRole = 'owner',
): T & StoreState {
  const partial = state as Partial<StoreState>;
  const admitted = partial.principal?.context;
  const base = admitted
    ? {}
    : {
        connections: {
          ...partial.connections,
          hasReceivedList: true,
          windowBackendId: partial.connections?.windowBackendId ?? 'local',
          authRejected: null,
        },
        daemonHealth: {
          ...partial.daemonHealth,
          health: 'up',
          connectionGeneration: partial.daemonHealth?.connectionGeneration || 1,
        },
        workspaceEvents: {
          ...partial.workspaceEvents,
          subscriptionGeneration: partial.workspaceEvents?.subscriptionGeneration || 1,
          subscriptionPending: false,
        },
      };
  const context = admitted ?? getPrincipalConnectionContext(base as unknown as StoreState)!;
  const snapshot = partial.principal?.snapshot;
  return {
    ...state,
    ...base,
    principal: {
      ...partial.principal,
      status: 'ready',
      context,
      snapshot: {
        ...snapshot,
        principal: { ...snapshot?.principal, hostRole: role, isAdministrator: role === 'owner' },
        capabilities: { ...snapshot?.capabilities, hostMembership: true },
      },
    },
    hostExecution: {
      connection: context,
      generation: 1,
      context: partial.hostExecution?.context ?? null,
      enabledProviderIds: ids,
    },
  } as unknown as T & StoreState;
}
