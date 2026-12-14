import { eventChannel, buffers } from 'redux-saga';
import { createChannelFromSelector } from '@themislib/themis/saga';
import { call, fork, put, race, take, takeEvery } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { backendRequest, onBackendReconnected } from '$lib/client/live/backend-transport';
import { getProviderAuthVerdicts } from '$features/providers/provider-auth-status.client';
import {
  getProviderDiscovery,
  invalidateProviderDiscovery,
} from '$features/providers/provider-discovery.client';
import { createLogger } from '$lib/utils/client-logger';
import { takeSingleFlightInContext } from '../../utils/context-saga-effects';
import { selectMountedWorkspaceIds } from '../workspace-lifecycle/workspace-lifecycle-selectors';
import {
  workspaceMounted,
  workspaceUnmounted,
  workspaceDeleted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  workspaceCatalogRequested,
  workspaceCatalogReadStarted,
  workspaceCatalogReadFailed,
  ensureWorkspaceCatalogRequested,
  workspaceCatalogReceived,
  workspaceCatalogInvalidated,
  workspaceCatalogSettingsHydrated,
  workspaceCatalogSpecialistsInvalidated,
  workspaceCatalogUpdated,
  workspaceCatalogEventReceived,
} from './provider-catalog-slice';
import {
  selectWorkspaceCatalogEpoch,
  selectWorkspaceCatalog,
  selectWorkspaceCatalogIds,
  selectSettledProviderReadiness,
  selectWorkspaceCatalogFresh,
} from './workspace-catalog-selectors';
import type {
  WorkspaceCatalogResource,
  WorkspaceCatalogSnapshot,
  WorkspaceCatalogUpdate,
} from './provider-catalog-types';
import type {
  AppliedSettingChange,
  SettingDefinitionWithValue,
  SpecialistCatalog,
  SpecialistDef,
  SpecialistImportDiagnostic,
} from '$lib/client/app-client';
import {
  hasGlobalMissingSkills,
  mergeSpecialistCatalogs,
  needsFullWorkspaceCatalogFallback,
} from '$lib/client/live/merge-specialist-catalogs';
import { applyWorkspaceCatalogUpdate } from './workspace-catalog-updates';
import { selectProviderStatusMap } from '../agent-availability/agent-availability-selectors';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';
import { agentSkillsChanged } from '../skills/skills-slice';
import { hostExecutionConnectionChanged } from '../host-execution/host-execution-slice';
import { hostExecutionContextSchema } from '$shared/types/host-execution';
import { copyServerForState, mapDaemonMcpState } from '../mcp-settings/mcp-settings-normalization';
import {
  setWorkspaceDisabledMcpServers,
  setWorkspaceMcpServerDisabled,
} from '../mcp-settings/mcp-settings-slice';
import { getMcpServerKey } from '$lib/components/settings/mcp/types';

const logger = createLogger('WorkspaceCatalog');

function parseEnabledProviderIds(context: unknown): string[] | null {
  const parsed = hostExecutionContextSchema.pick({ enabledProviderIds: true }).safeParse(context);
  return parsed.success ? (parsed.data.enabledProviderIds ?? null) : null;
}
const ALL_RESOURCES: WorkspaceCatalogResource[] = [
  'catalog',
  'settings',
  'specialists',
  'readiness',
  'mcp',
];
const SPECIALIST_INVALIDATING_SETTING_PATHS = new Set([
  'specialists.dir',
  'model.defaultProvider',
  'model.providerDefaults',
  'model.default',
  'model.defaultReasoningEffort',
]);
type CachedSettings = {
  epoch: number;
  revision?: number;
  settings: SettingDefinitionWithValue[];
};
type CachedSpecialists = {
  epoch: number;
  specialists: SpecialistDef[];
  importDiagnostics?: SpecialistImportDiagnostic[];
};
type GlobalSpecialistsInFlight = {
  epoch: number;
  version: number;
  promise: Promise<SpecialistCatalog>;
};
type Reads = {
  queued: Map<string, Set<WorkspaceCatalogResource>>;
  pending: Map<string, WorkspaceCatalogUpdate[]>;
  fromEnsure: Set<string>;
  explicit: Set<string>;
  sharedRefresh: Set<string>;
  cachedSettings: CachedSettings | null;
  cachedSpecialists: Map<string, CachedSpecialists>;
  cachedGlobalSpecialists: CachedSpecialists | null;
  globalSpecialistsInFlight: GlobalSpecialistsInFlight | null;
  cachedSupportsProjectOnly: { epoch: number; promise: Promise<boolean> } | null;
  settingsVersion: number;
  maxSettingsRevision: number | null;
  sawUnversionedSettingsEvent: boolean;
  specialistsVersion: number;
  globalSpecialistsVersion: number;
};

function resetSettingsCache(reads: Reads): void {
  reads.cachedSettings = null;
  reads.settingsVersion += 1;
  reads.maxSettingsRevision = null;
  reads.sawUnversionedSettingsEvent = false;
}

function patchCachedSettings(
  reads: Reads,
  changes: readonly AppliedSettingChange[],
  revision?: number,
): void {
  reads.settingsVersion += 1;
  if (revision !== undefined) {
    reads.maxSettingsRevision = Math.max(reads.maxSettingsRevision ?? -Infinity, revision);
  } else {
    reads.sawUnversionedSettingsEvent = true;
  }
  if (!reads.cachedSettings) return;
  if (
    revision !== undefined &&
    reads.cachedSettings.revision !== undefined &&
    revision < reads.cachedSettings.revision
  ) {
    return;
  }
  if (changes.length === 0) {
    reads.cachedSettings = null;
    return;
  }
  const byPath = new Map(changes.map((change) => [change.path, change]));
  const known = new Set(reads.cachedSettings.settings.map((setting) => setting.path));
  for (const path of byPath.keys()) {
    if (!known.has(path)) {
      reads.cachedSettings = null;
      return;
    }
  }
  reads.cachedSettings = {
    epoch: reads.cachedSettings.epoch,
    revision:
      revision !== undefined
        ? Math.max(reads.cachedSettings.revision ?? -Infinity, revision)
        : reads.cachedSettings.revision,
    settings: reads.cachedSettings.settings.map((setting) => {
      const change = byPath.get(setting.path);
      return change
        ? {
            ...setting,
            value: change.value,
            ...(change.origin ? { origin: change.origin } : {}),
          }
        : setting;
    }),
  };
}

function invalidateGlobalSpecialists(reads: Reads): void {
  reads.cachedGlobalSpecialists = null;
  reads.globalSpecialistsInFlight = null;
  reads.globalSpecialistsVersion += 1;
  appClient.specialists.invalidateGlobalCatalog?.();
}

function invalidateCachedSpecialists(reads: Reads, workspaceId?: string): void {
  reads.specialistsVersion += 1;
  invalidateGlobalSpecialists(reads);
  if (workspaceId) reads.cachedSpecialists.delete(workspaceId);
  else reads.cachedSpecialists.clear();
}

function readSupportsProjectOnly(reads: Reads, epoch: number): Promise<boolean> {
  if (reads.cachedSupportsProjectOnly?.epoch === epoch) {
    return reads.cachedSupportsProjectOnly.promise;
  }
  const supportsProjectOnly = appClient.specialists.supportsProjectOnly;
  if (!supportsProjectOnly) {
    const entry = { epoch, promise: Promise.resolve(false) };
    reads.cachedSupportsProjectOnly = entry;
    return entry.promise;
  }
  const entry = {
    epoch,
    promise: supportsProjectOnly.call(appClient.specialists).then(
      (supported) => {
        if (supported === undefined) {
          if (reads.cachedSupportsProjectOnly === entry) reads.cachedSupportsProjectOnly = null;
          return false;
        }
        return supported;
      },
      () => {
        if (reads.cachedSupportsProjectOnly === entry) reads.cachedSupportsProjectOnly = null;
        return false;
      },
    ),
  };
  reads.cachedSupportsProjectOnly = entry;
  return entry.promise;
}

function readGlobalSpecialists(
  reads: Reads,
  epoch: number,
  forceRefresh: boolean,
  listCatalog: NonNullable<typeof appClient.specialists.listCatalog>,
): { promise: Promise<SpecialistCatalog>; fromCache: boolean; version: number } {
  if (forceRefresh) {
    invalidateGlobalSpecialists(reads);
  } else {
    const cached =
      reads.cachedGlobalSpecialists?.epoch === epoch ? reads.cachedGlobalSpecialists : null;
    if (cached) {
      return {
        fromCache: true,
        version: reads.globalSpecialistsVersion,
        promise: Promise.resolve({
          specialists: [...cached.specialists],
          importDiagnostics: cached.importDiagnostics ? [...cached.importDiagnostics] : undefined,
        }),
      };
    }
  }
  const version = reads.globalSpecialistsVersion;
  if (
    !forceRefresh &&
    reads.globalSpecialistsInFlight?.epoch === epoch &&
    reads.globalSpecialistsInFlight.version === version
  ) {
    return { fromCache: false, version, promise: reads.globalSpecialistsInFlight.promise };
  }
  const promise = listCatalog.call(appClient.specialists);
  const entry: GlobalSpecialistsInFlight = { epoch, version, promise };
  reads.globalSpecialistsInFlight = entry;
  const clear = () => {
    if (reads.globalSpecialistsInFlight === entry) {
      reads.globalSpecialistsInFlight = null;
    }
  };
  void promise.then(clear, clear);
  return { fromCache: false, version, promise };
}
type CatalogAction =
  | ReturnType<typeof workspaceCatalogRequested>
  | ReturnType<typeof workspaceUnmounted>
  | ReturnType<typeof workspaceDeleted>
  | ReturnType<typeof removeWorkspaceEntity>;

function* publishDisabled(workspaceId: string, snapshot: WorkspaceCatalogSnapshot) {
  yield* put(
    setWorkspaceDisabledMcpServers(
      workspaceId,
      Object.fromEntries(
        (snapshot.mcpServers ?? []).flatMap((server) =>
          server.workspaceDisabled ? [[getMcpServerKey(server), true as const]] : [],
        ),
      ),
    ),
  );
}

function* readCatalog(reads: Reads, action: CatalogAction) {
  if (action.type !== workspaceCatalogRequested.type) return;
  const [workspaceId] = action.payload;
  const epoch = yield* selectWorkspaceCatalogEpoch.effect();
  const previous = yield* selectWorkspaceCatalog.effect(workspaceId);
  const wasExplicit = reads.explicit.delete(workspaceId);
  const isSharedRefresh = reads.sharedRefresh.delete(workspaceId);
  const forceRefresh = Boolean(previous) || wasExplicit;
  const forceGlobalRefresh = wasExplicit && !isSharedRefresh;
  const resources = previous
    ? (reads.queued.get(workspaceId) ?? new Set(ALL_RESOURCES))
    : new Set(ALL_RESOURCES);
  reads.queued.delete(workspaceId);
  const cachedSettings =
    !forceRefresh && reads.cachedSettings?.epoch === epoch ? reads.cachedSettings.settings : null;
  const cachedSpecEntry = !forceRefresh ? reads.cachedSpecialists.get(workspaceId) : undefined;
  const cachedSpecialists = cachedSpecEntry?.epoch === epoch ? cachedSpecEntry : null;
  const settingsVersionAtStart = reads.settingsVersion;
  const specialistsVersionAtStart = reads.specialistsVersion;
  const fetchedGlobal: { entry: { catalog: SpecialistCatalog; version: number } | null } = {
    entry: null,
  };
  const listCatalog = appClient.specialists.listCatalog;
  const updates: WorkspaceCatalogUpdate[] = [];
  reads.pending.set(workspaceId, updates);
  let active = true;
  try {
    yield* put(workspaceCatalogReadStarted(workspaceId));
    const { patch } = yield* race({
      invalidated: take([workspaceCatalogInvalidated, hostExecutionConnectionChanged]),
      patch: call(async (): Promise<Partial<WorkspaceCatalogSnapshot>> => {
        const result: Partial<WorkspaceCatalogSnapshot> = {};
        await Promise.all([
          resources.has('catalog') &&
            appClient.providers.catalog(workspaceId).then((catalog) => {
              result.catalog = catalog;
            }),
          resources.has('settings') &&
            (cachedSettings
              ? Promise.resolve([...cachedSettings])
              : appClient.settings.list(workspaceId)
            ).then((settings) => {
              result.settings = settings;
            }),
          resources.has('settings') &&
            backendRequest<unknown>('host.executionContext', { workspaceId }).then(
              (context) => {
                result.enabledProviderIds = parseEnabledProviderIds(context);
              },
              () => {
                result.enabledProviderIds = null;
              },
            ),
          resources.has('specialists') &&
            (cachedSpecialists
              ? Promise.resolve({
                  specialists: [...cachedSpecialists.specialists],
                  importDiagnostics: cachedSpecialists.importDiagnostics
                    ? [...cachedSpecialists.importDiagnostics]
                    : undefined,
                })
              : listCatalog
                ? (async () => {
                    const canProjectOnly = await readSupportsProjectOnly(reads, epoch);
                    if (!canProjectOnly) {
                      return listCatalog.call(appClient.specialists, undefined, workspaceId, {
                        includeProject: true,
                      });
                    }
                    if (
                      !forceGlobalRefresh &&
                      reads.cachedGlobalSpecialists?.epoch === epoch &&
                      hasGlobalMissingSkills(reads.cachedGlobalSpecialists)
                    ) {
                      return listCatalog.call(appClient.specialists, undefined, workspaceId, {
                        includeProject: true,
                      });
                    }
                    const globalRead = readGlobalSpecialists(
                      reads,
                      epoch,
                      forceGlobalRefresh,
                      listCatalog,
                    );
                    const [globalCatalog, projectCatalog] = await Promise.all([
                      globalRead.promise,
                      listCatalog.call(appClient.specialists, undefined, workspaceId, {
                        projectOnly: true,
                      }),
                    ]);
                    if (!globalRead.fromCache) {
                      fetchedGlobal.entry = {
                        catalog: globalCatalog,
                        version: globalRead.version,
                      };
                    }
                    if (needsFullWorkspaceCatalogFallback(globalCatalog, projectCatalog)) {
                      return listCatalog.call(appClient.specialists, undefined, workspaceId, {
                        includeProject: true,
                      });
                    }
                    return mergeSpecialistCatalogs(globalCatalog, projectCatalog);
                  })()
                : appClient.specialists
                    .list(undefined, workspaceId)
                    .then((specialists) => ({ specialists, importDiagnostics: undefined }))
            ).then(({ specialists, importDiagnostics }) => {
              result.specialists = specialists;
              result.importDiagnostics = importDiagnostics;
            }),
          resources.has('readiness') &&
            Promise.all([
              getProviderDiscovery<{
                providers: Array<{
                  id: string;
                  installed: boolean;
                  gatedOff?: string | null;
                  hasNpxFallback?: boolean;
                }>;
              }>({ workspaceId, force: Boolean(previous) }),
              getProviderAuthVerdicts({ workspaceId }),
            ]).then(([discovery, auth]) => {
              result.readiness = Object.fromEntries(
                discovery.providers.map((p) => [
                  p.id,
                  {
                    available: p.installed && !p.gatedOff,
                    ...auth[p.id],
                    hasNpxFallback: p.hasNpxFallback,
                  },
                ]),
              );
            }),
          resources.has('mcp') &&
            appClient.settings.getMcpServers(workspaceId).then(async (servers) => {
              if (!active) return;
              result.mcpServers = servers.map(copyServerForState);
              const known = new Set([
                ...(resources.has('catalog') ? [] : (previous?.mcpStatuses ?? [])).map(
                  (status) => status.serverId,
                ),
                ...updates.flatMap((update) =>
                  update.kind === 'status' ? [update.status.serverId] : [],
                ),
              ]);
              const ids = servers.flatMap((server) =>
                server.id && !known.has(server.id) ? [server.id] : [],
              );
              const statuses = ids.length
                ? await appClient.settings.getMcpServerStatuses(ids, workspaceId)
                : [];
              result.mcpStatuses = [
                ...(previous?.mcpStatuses ?? []).filter(
                  (status) =>
                    servers.some((server) => server.id === status.serverId) &&
                    !statuses.some((fresh) => fresh.serverId === status.serverId),
                ),
                ...statuses,
              ];
            }),
        ]);
        return result;
      }),
    });
    if (!patch) return;
    // A push is newer than every point read already in flight. Replay it even on
    // first hydration, where there was no cached snapshot to update immediately.
    const current = yield* selectWorkspaceCatalog.effect(workspaceId);
    let snapshot = { ...current, ...patch } as WorkspaceCatalogSnapshot;
    for (const update of updates) snapshot = applyWorkspaceCatalogUpdate(snapshot, update);
    yield* put(workspaceCatalogReceived(workspaceId, snapshot, epoch));
    const currentEpoch = yield* selectWorkspaceCatalogEpoch.effect();
    if (epoch === currentEpoch) {
      if (
        resources.has('settings') &&
        !cachedSettings &&
        snapshot.settings.length > 0 &&
        reads.settingsVersion === settingsVersionAtStart
      ) {
        reads.cachedSettings = { epoch, settings: [...snapshot.settings] };
      }
      if (
        resources.has('specialists') &&
        fetchedGlobal.entry !== null &&
        reads.globalSpecialistsVersion === fetchedGlobal.entry.version
      ) {
        const globalCatalog = fetchedGlobal.entry.catalog;
        reads.cachedGlobalSpecialists = {
          epoch,
          specialists: [...globalCatalog.specialists],
          importDiagnostics: globalCatalog.importDiagnostics
            ? [...globalCatalog.importDiagnostics]
            : undefined,
        };
      }
      if (
        resources.has('specialists') &&
        !cachedSpecialists &&
        reads.specialistsVersion === specialistsVersionAtStart
      ) {
        reads.cachedSpecialists.set(workspaceId, {
          epoch,
          specialists: [...snapshot.specialists],
          importDiagnostics: snapshot.importDiagnostics
            ? [...snapshot.importDiagnostics]
            : undefined,
        });
      }
      if (resources.has('mcp')) {
        yield* publishDisabled(workspaceId, snapshot);
      }
    }
  } catch (error) {
    const queued = reads.queued.get(workspaceId) ?? new Set<WorkspaceCatalogResource>();
    for (const resource of resources) queued.add(resource);
    reads.queued.set(workspaceId, queued);
    if (wasExplicit && !previous) reads.explicit.add(workspaceId);
    logger.warn('Workspace catalog read failed', { workspaceId, error });
    yield* put(workspaceCatalogReadFailed(workspaceId));
  } finally {
    active = false;
    reads.pending.delete(workspaceId);
  }
}

function* onMount(action: ReturnType<typeof workspaceMounted>) {
  yield* put(ensureWorkspaceCatalogRequested(action.payload[0]));
}
function* ensureCatalog(reads: Reads, action: ReturnType<typeof ensureWorkspaceCatalogRequested>) {
  const [workspaceId] = action.payload;
  if (!workspaceId || reads.pending.has(workspaceId)) return;
  if (yield* selectWorkspaceCatalogFresh.effect(workspaceId)) return;
  reads.fromEnsure.add(workspaceId);
  yield* put(workspaceCatalogRequested(workspaceId));
}
function* refreshMountedCatalogs(reads: Reads, resources?: WorkspaceCatalogResource[]) {
  const mounted = [
    ...new Set([
      ...(yield* selectMountedWorkspaceIds.effect()),
      ...(yield* selectWorkspaceCatalogIds.effect()),
    ]),
  ];
  for (const workspaceId of mounted) {
    reads.sharedRefresh.add(workspaceId);
    yield* put(workspaceCatalogRequested(workspaceId, resources));
  }
}

/** Settings rechecks can observe external CLI installation without a daemon event. */
function* watchProviderReadiness(reads: Reads) {
  const channel = yield* createChannelFromSelector(selectSettledProviderReadiness);
  let previous = yield* selectProviderStatusMap.effect();
  try {
    while (true) {
      const { payload } = yield* take(channel);
      if (payload === null || payload === previous) continue;
      previous = payload;
      yield* refreshMountedCatalogs(reads, ['readiness']);
    }
  } finally {
    channel.close();
  }
}

function* applyPush(reads: Reads, workspaceId: string, update: WorkspaceCatalogUpdate) {
  reads.pending.get(workspaceId)?.push(update);
  yield* put(workspaceCatalogUpdated(workspaceId, update));
  if (update.kind === 'toggle') {
    const snapshot = yield* selectWorkspaceCatalog.effect(workspaceId);
    if (snapshot) yield* publishDisabled(workspaceId, snapshot);
  }
}

function* onEvent(
  reads: Reads,
  seen: Set<string>,
  action: ReturnType<typeof workspaceCatalogEventReceived>,
) {
  const [event] = action.payload;
  if (event.id) {
    if (seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 2048) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
  }
  const data = event.data as Record<string, unknown> | undefined;
  const mounted = [
    ...new Set([
      ...(yield* selectMountedWorkspaceIds.effect()),
      ...(yield* selectWorkspaceCatalogIds.effect()),
      ...reads.pending.keys(),
    ]),
  ];
  const scope =
    event.workspaceId || (typeof data?.workspaceId === 'string' ? data.workspaceId : undefined);
  const eventType = event.type as string;
  const settingsChanges =
    eventType === 'settings:changed' && Array.isArray(data?.changes)
      ? data.changes.filter(
          (change): change is AppliedSettingChange =>
            !!change &&
            typeof change === 'object' &&
            typeof change.path === 'string' &&
            'value' in change,
        )
      : [];
  if (eventType === 'settings:changed') {
    const eventRevision = typeof data?.revision === 'number' ? data.revision : undefined;
    patchCachedSettings(reads, settingsChanges, eventRevision);
    if (
      settingsChanges.length === 0 ||
      settingsChanges.some((change) => SPECIALIST_INVALIDATING_SETTING_PATHS.has(change.path))
    ) {
      invalidateCachedSpecialists(reads);
    }
  } else if (
    (eventType === 'specialists:changed' || eventType === 'skills:changed') &&
    typeof data?.agentId !== 'string'
  ) {
    invalidateCachedSpecialists(reads, scope);
  }
  const targets = scope ? mounted.filter((id) => id === scope) : mounted;
  // A remote agent's machine reported a different catalog (§5.34).
  if (eventType === 'skills:changed' && scope && typeof data?.agentId === 'string') {
    yield* put(agentSkillsChanged(scope, data.agentId));
  }
  for (const workspaceId of targets) {
    // WorkspaceEventType covers timeline events; daemon catalog events have additional names.
    switch (eventType) {
      case 'settings:changed': {
        const changes = settingsChanges;
        if (!changes.length) {
          // Missing deltas cannot update definitions, but do not invalidate unrelated resources.
          yield* put(workspaceCatalogRequested(workspaceId, ['settings']));
          break;
        }
        const snapshot = yield* selectWorkspaceCatalog.effect(workspaceId);
        yield* applyPush(reads, workspaceId, { kind: 'settings', changes });
        const resources = new Set<WorkspaceCatalogResource>();
        if (
          snapshot &&
          changes.some(
            (change) => !snapshot.settings.some((setting) => setting.path === change.path),
          )
        )
          resources.add('settings');
        // MCP config is an entirely redacted secret in settings pushes (§5.12).
        if (changes.some((change) => change.path === 'mcp.servers')) resources.add('mcp');
        if (
          changes.some(
            (change) =>
              change.path === 'providers.paths' || change.path.startsWith('providers.paths.'),
          )
        )
          resources.add('readiness');
        if (changes.some((change) => change.path === 'specialists.dir'))
          resources.add('specialists');
        if (resources.size) {
          if (resources.has('specialists')) reads.sharedRefresh.add(workspaceId);
          yield* put(workspaceCatalogRequested(workspaceId, [...resources]));
        }
        break;
      }
      case 'host:execution-context-changed': {
        // The complete context (§5.49): apply its enabled providers at once.
        const enabledProviderIds = parseEnabledProviderIds(data);
        if (enabledProviderIds)
          yield* applyPush(reads, workspaceId, { kind: 'enablement', enabledProviderIds });
        else yield* put(workspaceCatalogRequested(workspaceId, ['settings']));
        break;
      }
      case 'providers:profiles-changed':
        // Global (§5.54): the catalog's profile summaries are stale for every workspace.
        yield* put(workspaceCatalogRequested(workspaceId, ['catalog']));
        break;
      case 'specialists:changed':
      case 'skills:changed':
        // A remote agent's catalog (agentId) is not the workspace's.
        if (typeof data?.agentId === 'string') break;
        // Both supported events name the affected workspace, including user-tier changes.
        if (scope) {
          reads.sharedRefresh.add(workspaceId);
          yield* put(workspaceCatalogRequested(workspaceId, ['specialists']));
        }
        break;
      case 'mcp.servers:status-changed': {
        const status = data?.status as { state?: unknown; lastError?: unknown } | undefined;
        if (
          typeof data?.serverId !== 'string' ||
          !status ||
          mapDaemonMcpState(status.state) === null
        )
          break;
        yield* applyPush(reads, workspaceId, {
          kind: 'status',
          status: {
            serverId: data.serverId,
            state: status.state as NonNullable<
              WorkspaceCatalogSnapshot['mcpStatuses']
            >[number]['state'],
            ...(typeof status.lastError === 'string' ? { lastError: status.lastError } : {}),
          },
        });
        break;
      }
      case 'workspace:updated': {
        const changes = data?.changes as
          { mcpServerToggled?: { serverId?: unknown; workspaceDisabled?: unknown } } | undefined;
        const toggle = changes?.mcpServerToggled;
        if (
          scope &&
          typeof toggle?.serverId === 'string' &&
          typeof toggle.workspaceDisabled === 'boolean'
        ) {
          yield* applyPush(reads, workspaceId, {
            kind: 'toggle',
            serverId: toggle.serverId,
            workspaceDisabled: toggle.workspaceDisabled,
          });
        }
        break;
      }
    }
  }
}

function* onConfirmedToggle(
  reads: Reads,
  action: ReturnType<typeof setWorkspaceMcpServerDisabled>,
) {
  const [workspaceId, key, workspaceDisabled] = action.payload;
  const snapshot = yield* selectWorkspaceCatalog.effect(workspaceId);
  const server = snapshot?.mcpServers?.find((entry) => getMcpServerKey(entry) === key);
  if (server?.id)
    yield* applyPush(reads, workspaceId, {
      kind: 'toggle',
      serverId: server.id,
      workspaceDisabled,
    });
}

function* watchReconnects(reads: Reads, seen: Set<string>) {
  const channel = eventChannel<true>(
    (emit) => onBackendReconnected(() => emit(true)),
    buffers.sliding(1),
  );
  try {
    while (true) {
      yield* take(channel);
      seen.clear();
      reads.fromEnsure.clear();
      reads.explicit.clear();
      reads.sharedRefresh.clear();
      resetSettingsCache(reads);
      reads.cachedSupportsProjectOnly = null;
      invalidateCachedSpecialists(reads);
      invalidateProviderDiscovery();
      yield* put(workspaceCatalogInvalidated(true));
      yield* refreshMountedCatalogs(reads);
    }
  } finally {
    channel.close();
  }
}

export function* workspaceCatalogSaga() {
  appClient.specialists.invalidateGlobalCatalog?.();
  const reads: Reads = {
    queued: new Map(),
    pending: new Map(),
    fromEnsure: new Set(),
    explicit: new Set(),
    sharedRefresh: new Set(),
    cachedSettings: null,
    cachedSpecialists: new Map(),
    cachedGlobalSpecialists: null,
    globalSpecialistsInFlight: null,
    cachedSupportsProjectOnly: null,
    settingsVersion: 0,
    maxSettingsRevision: null,
    sawUnversionedSettingsEvent: false,
    specialistsVersion: 0,
    globalSpecialistsVersion: 0,
  };
  const seen = new Set<string>();
  yield* takeSingleFlightInContext(
    [workspaceCatalogRequested, workspaceUnmounted, workspaceDeleted, removeWorkspaceEntity],
    (action: CatalogAction) => {
      const [workspaceId] = action.payload;
      if (action.type !== workspaceCatalogRequested.type) {
        reads.queued.delete(workspaceId);
        reads.fromEnsure.delete(workspaceId);
        reads.explicit.delete(workspaceId);
        reads.sharedRefresh.delete(workspaceId);
        if (action.type !== workspaceUnmounted.type) {
          reads.cachedSpecialists.delete(workspaceId);
        }
        return { context: workspaceId, cancel: true as const };
      }
      if (!reads.fromEnsure.delete(workspaceId)) {
        reads.explicit.add(workspaceId);
      }
      const resources = reads.queued.get(workspaceId) ?? new Set<WorkspaceCatalogResource>();
      const [, requested] = (action as ReturnType<typeof workspaceCatalogRequested>).payload;
      for (const resource of requested ?? ALL_RESOURCES) resources.add(resource);
      reads.queued.set(workspaceId, resources);
      return workspaceId;
    },
    readCatalog,
    reads,
  );
  yield* takeEvery(ensureWorkspaceCatalogRequested, ensureCatalog, reads);
  yield* takeEvery(workspaceMounted, onMount);
  yield* takeEvery(workspaceCatalogSettingsHydrated, function* (action) {
    const [settings, revision, seededEpoch] = action.payload;
    if (settings === null) {
      resetSettingsCache(reads);
      return;
    }
    if (!settings.length) return;
    const epoch = yield* selectWorkspaceCatalogEpoch.effect();
    if (seededEpoch !== undefined && seededEpoch !== epoch) return;
    if (reads.cachedSettings?.epoch === epoch) return;
    if (reads.sawUnversionedSettingsEvent) return;
    if (
      reads.maxSettingsRevision !== null &&
      (revision === undefined || revision < reads.maxSettingsRevision)
    ) {
      return;
    }
    reads.settingsVersion += 1;
    if (revision !== undefined) {
      reads.maxSettingsRevision = Math.max(reads.maxSettingsRevision ?? -Infinity, revision);
    }
    reads.cachedSettings = { epoch, revision, settings: [...settings] };
  });
  yield* takeEvery(workspaceCatalogSpecialistsInvalidated, function* (action) {
    invalidateCachedSpecialists(reads, action.payload[0]);
  });
  yield* takeEvery(hostExecutionConnectionChanged, function* () {
    reads.fromEnsure.clear();
    reads.explicit.clear();
    reads.sharedRefresh.clear();
    resetSettingsCache(reads);
    reads.cachedSupportsProjectOnly = null;
    invalidateCachedSpecialists(reads);
    invalidateProviderDiscovery();
    const mounted = yield* selectMountedWorkspaceIds.effect();
    for (const workspaceId of mounted) {
      reads.sharedRefresh.add(workspaceId);
      yield* put(workspaceCatalogRequested(workspaceId));
    }
  });
  yield* takeEvery(workspaceCatalogEventReceived, onEvent, reads, seen);
  yield* takeEvery(setWorkspaceMcpServerDisabled, onConfirmedToggle, reads);
  yield* fork(watchReconnects, reads, seen);
  yield* fork(watchProviderReadiness, reads);
}
