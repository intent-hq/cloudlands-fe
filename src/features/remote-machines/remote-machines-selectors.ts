import { deepEqual } from 'fast-equals';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import { m } from '$shared/paraglide/messages.js';
import { getLocale } from '$shared/paraglide/runtime.js';
import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
import type {
  MachineOrderRow,
  MachineStrategy,
  RemoteMachine,
} from '$shared/types/remote-machines';
import { formatConnectionLabel } from '$lib/utils/connection-label';
import { store } from '$store/renderer/store';
import { selectIsOrchestratorBackend } from '$store/renderer/slices/principal/principal-selectors';
import {
  selectProviderCatalogDefaultRemoteIncompatibility,
  selectProviderCatalogDefaultRemoteLaunch,
  selectProviderCatalogProfiles,
} from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { selectRemoteReadyProfilesSupported } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
import { remoteModelSwitchSupport, type RemoteModelSwitchSupport } from './remote-model-picker';
import { sortByMachineOrder } from './machine-order';
import {
  cloudProfileBlockReason,
  startOnCloud,
} from '$features/cloud-machines/cloud-machines-selectors';
import {
  resolveStartOnChoice,
  startOnOptions,
  withStartOnAuto,
  startOnRowsWithCloud,
  startOnVisible,
  type StartOnCloud,
  type ResolvedStartOn,
  type StartOnOption,
  type SubmittedStartOn,
} from './start-on';

/** Every remote-machine surface shows while the backend advertises `remoteMachines: 1`. */
export const selectRemoteMachinesVisible = store.createSelector(
  (state) => state.remoteMachines?.supported === true,
);

/** Copy-only machine transfer shows while the backend advertises `machineTransfer: 1`. */
export const selectMachineTransferSupported = store.createSelector(
  (state) =>
    state.remoteMachines?.supported === true && state.remoteMachines?.machineTransfer === true,
);

/** Active machine transfer preview/run state. */
export const selectMachineTransfer = store.createSelector((state) => state.remoteMachines.transfer);

/**
 * Remote-ready marks and the Default's "Use on remote machines" option: only
 * with remote machines visible and a backend that stores the choice. Never on
 * an orchestrator, where every profile counts as remote-compatible without
 * the mark (PROTOCOL `provider-profiles.md` → "Profiles on an orchestrator").
 */
export const selectRemoteReadyProfilesVisible = store.createSelector(
  (state) =>
    selectRemoteMachinesVisible.select(state) &&
    selectRemoteReadyProfilesSupported.select(state) &&
    !selectIsOrchestratorBackend.select(state),
);

/**
 * Settings → Machines shows one ordered list: remote surfaces on, the backend
 * advertises exactly `machineOrder: 1`, and its list was read.
 */
export const selectMachineOrderVisible = store.createSelector(
  (state) =>
    selectRemoteMachinesVisible.select(state) &&
    state.remoteMachines.machineOrder === true &&
    state.remoteMachines.order !== null,
);

/** The backend's ordered machine list (first = preferred); empty while hidden. */
export const selectMachineOrder = store.createSelector((state): MachineOrderRow[] =>
  selectMachineOrderVisible.select(state) ? (state.remoteMachines.order ?? []) : [],
);

/**
 * The "Start new agents on" picker shows: the ordered list shows, the backend
 * advertises exactly `machineStrategy: 1`, and its strategy was read.
 */
const selectMachineStrategyVisible = store.createSelector(
  (state) =>
    selectMachineOrderVisible.select(state) &&
    state.remoteMachines.machineStrategy === true &&
    state.remoteMachines.strategy !== null,
);

/** The saved strategy; null while the picker is hidden. */
export const selectMachineStrategy = store.createSelector((state): MachineStrategy | null =>
  selectMachineStrategyVisible.select(state) ? state.remoteMachines.strategy : null,
);

/** A strategy change is in flight. */
export const selectMachineStrategySaving = store.createSelector(
  (state) => state.remoteMachines.strategySaving !== null,
);

/** Per-runner role controls show: ordered list shows and backend advertises `machineRoles: 1`. */
export const selectMachineRolesVisible = store.createSelector(
  (state) => selectMachineOrderVisible.select(state) && state.remoteMachines.machineRoles === true,
);

/** In-flight `remoteMachines.setRole` saves, keyed by `machineOrderId(row)`. */
export const selectMachineRoleSaving = store.createSelector(
  (state) => state.remoteMachines.roleSaving,
);

/** A reorder is in flight. */
export const selectMachineOrderSaving = store.createSelector(
  (state) => state.remoteMachines.orderSaving !== null,
);

/** The current backend's exposed machines, by name. */
export const selectRemoteMachines = store.createSelector((state): RemoteMachine[] =>
  Object.values(state.remoteMachines?.machines ?? {}).sort((a, b) => a.name.localeCompare(b.name)),
);

/**
 * The machines Start On may offer: every exposed machine but the backend's own
 * local runner, which "This computer" already stands for.
 */
const selectStartOnMachines = store.createSelector((state): RemoteMachine[] =>
  selectRemoteMachines.select(state).filter((machine) => !machine.localRunner),
);

/** This computer's own daemon certificate fingerprint (matches the local row). */
export const selectLocalMachineFingerprint = store.createSelector(
  (state) => state.remoteMachines.localFingerprint,
);

export const selectRemoteMachineOperations = store.createSelector(
  (state) => state.remoteMachines.pending,
);

/** Agent setup failures dismissed this session, by `agentSetupFailureKey`. */
export const selectDismissedSetupFailures = store.createSelector(
  (state) => state.remoteMachines.dismissedSetupFailures,
);

export const selectRemoteMachineFailures = store.createSelector(
  (state) => state.remoteMachines.failures,
);

/** Backends this machine is available to; empty hides the section. */
export const selectExecutorBackends = store.createSelector(
  (state) => state.remoteMachines.executorBackends ?? [],
);

/** Display label of a saved connection: "This machine (local)" or its configured name. */
export const selectConnectionLabel = store.createSelector((state, connectionId: string) => {
  if (connectionId === LOCAL_CONNECTION_ID) return m.layout_daemonStatus_localConnection_label();
  const connection = getItem(state.connections.connections, connectionId);
  return connection ? formatConnectionLabel(connection) : connectionId;
});

/** The current backend's display label, as used in "Let <backend> run agents here". */
export const selectCurrentBackendLabel = store.createSelector((state) =>
  selectConnectionLabel.select(state, state.connections.windowBackendId),
);

/**
 * The current backend's `remoteMachines.list` row for `machineId` (or its
 * `cloudMachines.list` sandbox row), or null.
 * Not gated on visibility: agent location badges fall back to the agent's own
 * fields without a row.
 */
export const selectRemoteMachine = store.createSelector(
  (state, machineId?: string): RemoteMachine | null =>
    (machineId
      ? (state.remoteMachines.machines[machineId] ?? state.cloudMachines?.machines[machineId])
      : undefined) ?? null,
);

/**
 * The current host's label when `machineId` names its own local runner, which
 * is shown as the host itself; null for any other machine.
 */
export const selectLocalRunnerHostLabel = store.createSelector(
  (state, machineId?: string): string | null =>
    machineId && state.remoteMachines.machines[machineId]?.localRunner
      ? selectCurrentBackendLabel.select(state)
      : null,
);

/**
 * Whether the backend lets a remote agent switch its model (see
 * `remoteModelSwitchSupport`). Reads the profile list's Default rows when
 * the catalog alone can't tell.
 */
export const selectRemoteModelSwitchSupport = store.createSelector(
  (state, workspaceId?: string): RemoteModelSwitchSupport => {
    const profiles = state.providerSettings?.profiles;
    return remoteModelSwitchSupport({
      catalogProfiles: selectProviderCatalogProfiles.select(state, workspaceId),
      defaultRemoteIncompatibility: selectProviderCatalogDefaultRemoteIncompatibility.select(
        state,
        workspaceId,
      ),
      defaultRemoteLaunch: selectProviderCatalogDefaultRemoteLaunch.select(state, workspaceId),
      profileDefaults: Object.values(profiles?.defaults ?? {}),
      profilesLoadStatus: profiles?.loadStatus ?? 'idle',
    });
  },
);

/**
 * Whether each base provider's Default saves env overrides, from the
 * admin-only profile list's Default rows; empty until that list is read.
 */
export const selectDefaultHasOverrides = store.createSelector((state): Record<string, boolean> =>
  Object.fromEntries(
    Object.values(state.providerSettings?.profiles?.defaults ?? {}).map((config) => [
      config.baseProviderId,
      config.env.length > 0,
    ]),
  ),
);

/**
 * New Workspace → Start On shows: remote surfaces on, the backend accepts an
 * initial-agent placement (`remoteInitialAgent: 1`), and another machine is
 * usable.
 */
export const selectStartOnVisible = store.createSelector((state) =>
  startOnVisible({
    remoteMachinesVisible: selectRemoteMachinesVisible.select(state),
    supported: state.remoteMachines?.initialAgentPlacement === true,
    machines: selectStartOnMachines.select(state),
    cloud: startOnCloud(state),
  }),
);

/** The current backend's own host platform, from the connections list (only while connected). */
function backendHostPlatform(state: Parameters<typeof selectCurrentBackendLabel.select>[0]) {
  const connection = getItem(state.connections.connections, state.connections.windowBackendId);
  return connection?.hostOs ? { os: connection.hostOs, arch: connection.hostArch } : undefined;
}

let cachedStartOnRows: {
  orchestrator: boolean;
  connections: unknown;
  machines: unknown;
  remoteSupported: unknown;
  cloudMachines: unknown;
  providerSettings: unknown;
  providerCatalog: unknown;
  hostExecution: unknown;
  principal: unknown;
  daemonHealth: unknown;
  workspaceEvents: unknown;
  orderVisible: boolean;
  order: unknown;
  strategy: MachineStrategy | null;
  locale: string;
  result: StartOnOption[];
} | null = null;

/**
 * The backend first (by its label), then each runner available to it, usable
 * or not; in the stored order with `machineOrder: 1`. An orchestrator has no
 * row of its own. Under the `leastBusy` strategy an "Auto" row
 * (no placement) comes first.
 */
export const selectStartOnRows = store.createSelector((state): StartOnOption[] => {
  const orchestrator = selectIsOrchestratorBackend.select(state);
  const connections = state.connections;
  const machines = state.remoteMachines?.machines;
  const remoteSupported = state.remoteMachines?.supported;
  const cloudMachines = state.cloudMachines;
  const providerSettings = state.providerSettings;
  const providerCatalog = state.providerCatalog;
  const hostExecution = state.hostExecution;
  const principal = state.principal;
  const daemonHealth = state.daemonHealth;
  const workspaceEvents = state.workspaceEvents;
  const orderVisible = selectMachineOrderVisible.select(state);
  const order = state.remoteMachines?.order;
  const strategy = selectMachineStrategy.select(state);
  const locale = getLocale();

  if (
    cachedStartOnRows &&
    cachedStartOnRows.orchestrator === orchestrator &&
    cachedStartOnRows.connections === connections &&
    cachedStartOnRows.machines === machines &&
    cachedStartOnRows.remoteSupported === remoteSupported &&
    cachedStartOnRows.cloudMachines === cloudMachines &&
    cachedStartOnRows.providerSettings === providerSettings &&
    cachedStartOnRows.providerCatalog === providerCatalog &&
    cachedStartOnRows.hostExecution === hostExecution &&
    cachedStartOnRows.principal === principal &&
    cachedStartOnRows.daemonHealth === daemonHealth &&
    cachedStartOnRows.workspaceEvents === workspaceEvents &&
    cachedStartOnRows.orderVisible === orderVisible &&
    cachedStartOnRows.order === order &&
    cachedStartOnRows.strategy === strategy &&
    cachedStartOnRows.locale === locale
  ) {
    return cachedStartOnRows.result;
  }

  const backendLabel = selectCurrentBackendLabel.select(state);
  const backendPlatform = backendHostPlatform(state);
  const options = startOnOptions({
    backendLabel,
    backendPlatform,
    machines: selectStartOnMachines.select(state),
    cloud: startOnCloud(state),
    orchestrator,
  });
  const next = !orderVisible
    ? options
    : // With `machineOrder: 1` the rows follow the user's ordered runner list.
      withStartOnAuto(
        sortByMachineOrder(options, selectMachineOrder.select(state)),
        strategy === 'leastBusy',
      );
  const result =
    cachedStartOnRows && deepEqual(cachedStartOnRows.result, next)
      ? cachedStartOnRows.result
      : next;
  cachedStartOnRows = {
    orchestrator,
    connections,
    machines,
    remoteSupported,
    cloudMachines,
    providerSettings,
    providerCatalog,
    hostExecution,
    principal,
    daemonHealth,
    workspaceEvents,
    orderVisible,
    order,
    strategy,
    locale,
    result,
  };
  return result;
});

/** `selectStartOnRows`; empty while hidden. */
export const selectStartOnOptions = store.createSelector((state): StartOnOption[] =>
  selectStartOnVisible.select(state) ? selectStartOnRows.select(state) : [],
);

/** The backend accepts `workspace.create.initialAgent.placement` (`remoteInitialAgent: 1`). */
export const selectInitialAgentPlacementSupported = store.createSelector(
  (state) => state.remoteMachines?.initialAgentPlacement === true,
);

/**
 * A remembered Start On choice as shown and as sent (`resolveStartOnChoice`):
 * that runner while the row shows and it is usable, else the first usable row
 * in the host's order (`startOnDefault`); the backend ('') while the row is
 * hidden or the create can only start on the backend.
 */
const selectResolvedStartOn = store.createSelector(
  (state, chosen?: string, providerRef?: string, backendOnly: boolean = false): ResolvedStartOn => {
    const cloud = startOnCloudFor(state, providerRef);
    return resolveStartOnChoice({
      chosen,
      machines: selectRemoteMachines.select(state),
      cloud,
      rows: startOnRowsWithCloud(selectStartOnRows.select(state), cloud),
      hidden: backendOnly || !selectStartOnVisible.select(state),
    });
  },
);

/** The shown row of `selectResolvedStartOn`. @internal */
export const selectEffectiveStartOn = store.createSelector(
  (state, remembered?: string, providerRef?: string): string =>
    selectResolvedStartOn.select(state, remembered, providerRef).shown,
);

/** The id to send of `selectResolvedStartOn`, for `initialAgentPlacement`. */
export const selectSubmittedStartOn = store.createSelector(
  (state, chosen?: string, providerRef?: string, backendOnly: boolean = false): SubmittedStartOn =>
    selectResolvedStartOn.select(state, chosen, providerRef, backendOnly).submitted,
);

/**
 * The E2B rows for a model: an entry is unavailable when the configuration
 * can't run on E2B (no API key or token) or its templates lack the CLI.
 * Without a model only each entry's state counts.
 */
function startOnCloudFor(
  state: Parameters<typeof startOnCloud>[0],
  providerRef?: string,
): StartOnCloud | null {
  const cloud = startOnCloud(state);
  if (!cloud || !providerRef) return cloud;
  const providers = state.cloudMachines?.providers ?? {};
  return cloud.map((row) => {
    if (row.unavailableReason) return row;
    const blocked = cloudProfileBlockReason(
      state,
      providerRef,
      providers[row.cloudMachineId] ?? null,
    );
    return blocked ? { ...row, unavailableReason: blocked } : row;
  });
}

/** `startOnCloudFor` as a store, for the picker. */
export const selectStartOnCloud = store.createSelector(
  (state, providerRef?: string): StartOnCloud | null => startOnCloudFor(state, providerRef),
);
