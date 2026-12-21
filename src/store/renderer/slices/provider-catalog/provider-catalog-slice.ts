import { hostExecutionConnectionChanged } from '../host-execution/host-execution-slice';
/**
 * Provider Catalog Slice
 *
 * Holds the daemon's static provider registry (`providers.catalog`,
 * PROTOCOL §5.38) as sent on the wire — the daemon owns the registry and the
 * `visible` gating verdict; nothing is healed or re-derived here, except that
 * rows for providers this app retired (`RETIRED_PROVIDER_IDS`) are dropped.
 * Hydrated by the root-owned provider availability saga at startup and on
 * backend reconnect (the daemon binary — and therefore the registry — may
 * have changed across a restart).
 */
import {
  workspaceUnmounted,
  workspaceDeleted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import {
  withoutRetiredProviders,
  type ProviderCatalogResult,
  type ProviderProfileSummary,
} from '$shared/provider-catalog';
import type { WorkspaceEvent } from '$features/events/types';
import type { SettingDefinitionWithValue } from '$lib/client/app-client';
import { applyWorkspaceCatalogUpdate } from './workspace-catalog-updates';
import type {
  ProviderCatalogEntry,
  ProviderCatalogState,
  WorkspaceCatalogSnapshot,
  WorkspaceCatalogResource,
  WorkspaceCatalogUpdate,
} from './provider-catalog-types';

export const initialState: ProviderCatalogState = {
  providers: createCollection<ProviderCatalogEntry, 'id'>('id'),
  loaded: false,
};

/**
 * A `providers.catalog` response landed — replace the whole catalog (the
 * registry is atomic; the daemon never sends partial rows).
 */
export const providerCatalogLoaded = createAction<[catalog: ProviderCatalogResult]>(
  'providerCatalog/providerCatalogLoaded',
);

export const providerCatalogReducer = createReducer<ProviderCatalogState>(initialState);
providerCatalogReducer.with(providerCatalogLoaded, (state, { payload: [catalog] }) => ({
  ...state,
  providers: createCollection<ProviderCatalogEntry, 'id'>(
    'id',
    withoutRetiredProviders(catalog).providers,
  ),
  profiles: createCollection<ProviderProfileSummary, 'id'>('id', catalog.profiles ?? []),
  defaultNames: catalog.defaultNames ?? {},
  defaultRemoteIncompatibility: catalog.defaultRemoteIncompatibility,
  defaultRemoteLaunch: catalog.defaultRemoteLaunch,
  loaded: true,
}));

providerCatalogReducer.with(hostExecutionConnectionChanged, (state) => ({
  ...initialState,
  workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
}));
/** Mount demand reuses a hydrated catalog; explicit refreshes use workspaceCatalogRequested. */
export const ensureWorkspaceCatalogRequested = createAction<[workspaceId: string]>(
  'providerCatalog/ensureWorkspaceCatalogRequested',
);
export const workspaceCatalogRequested = createAction<
  [workspaceId: string, resources?: WorkspaceCatalogResource[]]
>('providerCatalog/workspaceCatalogRequested');
/** Events admitted by the shared daemon subscription router, never raw socket fan-out. */
export const workspaceCatalogEventReceived = createAction<[event: WorkspaceEvent]>(
  'providerCatalog/workspaceCatalogEventReceived',
);
export const workspaceCatalogUpdated = createAction<
  [workspaceId: string, update: WorkspaceCatalogUpdate]
>('providerCatalog/workspaceCatalogUpdated');
providerCatalogReducer.with(
  workspaceCatalogUpdated,
  (state, { payload: [workspaceId, update] }) => {
    const snapshot = state.byWorkspaceId?.[workspaceId];
    return snapshot
      ? {
          ...state,
          byWorkspaceId: {
            ...state.byWorkspaceId,
            [workspaceId]: applyWorkspaceCatalogUpdate(snapshot, update),
          },
        }
      : state;
  },
);
/** Each admitted read needs a new successful snapshot, including trailing refreshes. */
export const workspaceCatalogReadStarted = createAction<[workspaceId: string]>(
  'providerCatalog/workspaceCatalogReadStarted',
);
/** Read failure signal for operations waiting for a refreshed sidebar catalog. */
export const workspaceCatalogReadFailed = createAction<[workspaceId: string]>(
  'providerCatalog/workspaceCatalogReadFailed',
);
export const workspaceCatalogReceived = createAction<
  [workspaceId: string, snapshot: WorkspaceCatalogSnapshot, epoch: number]
>('providerCatalog/workspaceCatalogReceived');
export const workspaceCatalogInvalidated = createAction<[connectionChanged?: boolean]>(
  'providerCatalog/workspaceCatalogInvalidated',
);
/** Seeds (or clears with `null`) the workspace catalog saga's connection-level settings cache. */
export const workspaceCatalogSettingsHydrated = createAction<
  [settings: SettingDefinitionWithValue[] | null, revision?: number, epoch?: number]
>('providerCatalog/workspaceCatalogSettingsHydrated');
/** Drops cached per-workspace specialist catalogs after user-tier specialist mutations. */
export const workspaceCatalogSpecialistsInvalidated = createAction<[workspaceId?: string]>(
  'providerCatalog/workspaceCatalogSpecialistsInvalidated',
);
providerCatalogReducer.with(workspaceCatalogReadStarted, (state, { payload: [workspaceId] }) => {
  const { [workspaceId]: _removed, ...workspaceSnapshotEpochs } =
    state.workspaceSnapshotEpochs ?? {};
  return { ...state, workspaceSnapshotEpochs };
});
function withoutRetiredSnapshotProviders(
  snapshot: WorkspaceCatalogSnapshot,
): WorkspaceCatalogSnapshot {
  const catalog = withoutRetiredProviders(snapshot.catalog);
  return catalog === snapshot.catalog ? snapshot : { ...snapshot, catalog };
}
providerCatalogReducer.with(
  workspaceCatalogReceived,
  (state, { payload: [workspaceId, snapshot, epoch] }) =>
    epoch !== (state.workspaceEpoch ?? 0)
      ? state
      : {
          ...state,
          byWorkspaceId: {
            ...state.byWorkspaceId,
            [workspaceId]: withoutRetiredSnapshotProviders(snapshot),
          },
          workspaceSnapshotEpochs: { ...state.workspaceSnapshotEpochs, [workspaceId]: epoch },
          mcpServerNamesByWorkspaceId: {
            ...state.mcpServerNamesByWorkspaceId,
            [workspaceId]: Object.fromEntries(
              (snapshot.mcpServers ?? []).flatMap((server) =>
                server.id ? [[server.id, server.name]] : [],
              ),
            ),
          },
        },
);
providerCatalogReducer.with(
  workspaceCatalogInvalidated,
  (state, { payload: [connectionChanged] }) => ({
    ...state,
    // Keep the last successful snapshot during a refresh; a changed connection
    // must discard it so data from another daemon cannot leak into this one.
    byWorkspaceId: connectionChanged ? {} : state.byWorkspaceId,
    mcpServerNamesByWorkspaceId: connectionChanged ? {} : state.mcpServerNamesByWorkspaceId,
    workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
  }),
);

function clearWorkspaceCatalog(
  state: ProviderCatalogState,
  workspaceId: string,
): ProviderCatalogState {
  const { [workspaceId]: _removed, ...byWorkspaceId } = state.byWorkspaceId ?? {};
  const { [workspaceId]: _removedNames, ...mcpServerNamesByWorkspaceId } =
    state.mcpServerNamesByWorkspaceId ?? {};
  const { [workspaceId]: _removedEpoch, ...workspaceSnapshotEpochs } =
    state.workspaceSnapshotEpochs ?? {};
  return { ...state, byWorkspaceId, mcpServerNamesByWorkspaceId, workspaceSnapshotEpochs };
}
providerCatalogReducer.with(workspaceUnmounted, (state, { payload: [id] }) =>
  clearWorkspaceCatalog(state, id),
);
providerCatalogReducer.with(workspaceDeleted, (state, { payload: [id] }) =>
  clearWorkspaceCatalog(state, id),
);

providerCatalogReducer.with(removeWorkspaceEntity, (state, { payload: [id] }) =>
  clearWorkspaceCatalog(state, id),
);
