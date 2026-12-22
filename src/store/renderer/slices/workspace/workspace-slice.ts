import type { PullRequestInfo, Workspace, WorkspaceDiffSummary } from '$shared/types';
import { WorkspaceStatusEnum } from '$shared/types';
import { deepEqual, shallowEqual } from 'fast-equals';
import {
  backendReconnected,
  workspaceDeleted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  addItem,
  addItems,
  createCollection,
  getItem,
  type Collection,
  removeItem,
  replaceItem,
  updateItem,
  upsertItem,
} from '@themislib/themis/utils/collections/collection-utils';

export interface WorkspaceRecencyState {
  lastViewedAt: Record<string, number>;
}

type PendingWorkspaceTitleMutation = {
  token: number;
  optimisticTitle: string;
  previousTitle: string;
};

const defaultWorkspaceRecencyState: WorkspaceRecencyState = {
  lastViewedAt: {},
};

// ---------------------------------------------------------------------------
// Root workspace state
// ---------------------------------------------------------------------------

export type WorkspaceState = {
  workspaces: Collection<Workspace, 'id'>;
  loading: boolean;
  error: string | null;
  hasLoaded: boolean;
  /**
   * The backend id the loaded workspace list was fetched for (stamped by the
   * loaders alongside `setWorkspaceHasLoaded(true)`), or null when unknown.
   * `hasLoaded` alone is global and survives a backend switch, so consumers
   * doing destructive work (e.g. tab reconciliation) must also require this
   * stamp to match the active backend.
   */
  loadedBackendId: string | null;
  capabilityContext: string | null;
  isCreating: boolean;
  pendingDeletions: Record<string, boolean>;
  deletionTokens: Record<string, string>;
  invalidatedDeletions: Record<string, string>;
  /** Authoritative removal for a specific pending deletion; never grants rollback. */
  terminalDeletions: Record<string, string>;
  deletionSequence: number;
  pendingArchives: Record<string, boolean>;
  pendingCreations: Record<string, Workspace>;
  pendingTitleMutations: Record<string, PendingWorkspaceTitleMutation>;
  /**
   * Workspaces whose stored row was hydrated from `workspace.get` at least
   * once (`setWorkspaceEntity(..., { detailRead: true })`). `workspace.list`
   * rows are slim (PROTOCOL §5.1: `setupScript`, `contextLinks`, `diskUsage`,
   * `diffSummary.files`, … are detail-only), so an absent detail field on a
   * row without this mark means "not fetched yet", not "none". Detail-only
   * fields are carried forward across list refreshes (see
   * `mergeWorkspaceEnrichment`), so the mark stays valid until the row leaves
   * the store.
   */
  detailHydrated: Record<string, true>;
  pushedTaskStats: Record<string, NonNullable<Workspace['taskStats']>>;
  recency: WorkspaceRecencyState;
};

export const initialState: WorkspaceState = {
  workspaces: createCollection('id'),
  loading: false,
  error: null,
  hasLoaded: false,
  loadedBackendId: null,
  capabilityContext: null,
  isCreating: false,
  pendingDeletions: {},
  deletionTokens: {},
  invalidatedDeletions: {},
  terminalDeletions: {},
  deletionSequence: 0,
  pendingArchives: {},
  pendingCreations: {},
  pendingTitleMutations: {},
  detailHydrated: {},
  pushedTaskStats: {},
  recency: defaultWorkspaceRecencyState,
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const workspaceTaskStatsPushed = createAction<
  [workspaceId: string, taskStats: NonNullable<Workspace['taskStats']>]
>('workspaceTasks/statsPushed');

export const setWorkspaceLoading = createAction<[loading: boolean]>(
  'workspace/setWorkspaceLoading',
);

export const setWorkspaceError = createAction<[error: string | null]>(
  'workspace/setWorkspaceError',
);

/**
 * Mark the workspace list as loaded. Pass the backend id the list was fetched
 * for so backend-scoped consumers can detect a stale (pre-switch) load; when
 * omitted the previous stamp is kept (legacy/test call sites).
 */
export const setWorkspaceHasLoaded = createAction<
  [hasLoaded: boolean, backendId?: string, capabilityContext?: string | null]
>('workspace/setWorkspaceHasLoaded');

export const setWorkspaceCreating = createAction<[isCreating: boolean]>(
  'workspace/setWorkspaceCreating',
);

export const replaceWorkspaceList = createAction<
  [
    workspaces: Workspace[],
    projection?: { complete: boolean; deletionTokens: Record<string, string> },
  ]
>('workspace/replaceWorkspaceList');

export const markWorkspacePendingDeletion = createAction<[wsId: string, token?: string]>(
  'workspace/markWorkspacePendingDeletion',
);

export const clearWorkspacePendingDeletion = createAction<[wsId: string, token?: string]>(
  'workspace/clearWorkspacePendingDeletion',
);

export const setPendingCreation = createAction<[workspace: Workspace]>(
  'workspace/setPendingCreation',
);

export const clearPendingCreation = createAction<[wsId: string]>('workspace/clearPendingCreation');

export const resetWorkspaceState = createAction('workspace/resetWorkspaceState');

export type WorkspaceEntityUpsertOptions = {
  /**
   * The row is an authoritative `workspace.get` read: detail-only fields and
   * the `pullRequests` pool are taken as served (`workspace.get` never slims
   * and serves the full merged pool, PROTOCOL §5.1), and the row is marked
   * detail-hydrated. Leave unset for `workspace.update`-style projections and
   * delta upserts, which keep the carry-forward / union semantics.
   */
  detailRead?: boolean;
};

/** Store a full workspace entity by ID. */
export const setWorkspaceEntity = createAction<
  [workspace: Workspace, options?: WorkspaceEntityUpsertOptions]
>('workspace/setWorkspaceEntity');

/**
 * Store many full workspace entities in one store update, each applied exactly
 * as a plain `setWorkspaceEntity(workspace)` would be, in order. Every consumer
 * of `setWorkspaceEntity` must handle this action too.
 */
export const setWorkspaceEntities = createAction<[workspaces: Workspace[]]>(
  'workspace/setWorkspaceEntities',
);

/** Merge partial changes into an existing workspace entity. No-op if workspace not found. */
export const updateWorkspaceEntity = createAction<[wsId: string, changes: Partial<Workspace>]>(
  'workspace/updateWorkspaceEntity',
);

/** Apply queued workspace entity update actions in order. */
/**
 * Replace ONLY the PR fields of a stored row with an authoritative
 * `workspace.get` read (the daemon's merged pool, uncapped, plus the linked PR
 * fields — PROTOCOL §5.1). Unlike a `detailRead` upsert, every other field
 * keeps its newer event-applied value, so an event-triggered refresh cannot
 * roll back a title / status change that landed while the read was in flight.
 * No-op for unknown or pending-deletion rows.
 */
export const workspacePullRequestsRefreshed = createAction<[wsId: string, served: Workspace]>(
  'workspace/pullRequestsRefreshed',
);

/**
 * Replace the stored `pullRequests` pool with the complete merged list fetched
 * from `workspace.listPullRequests` (PROTOCOL §5.1) and clear
 * `pullRequestsTotal`. No-op for unknown or pending-deletion rows.
 */
export const setWorkspacePullRequests = createAction<
  [wsId: string, pullRequests: NonNullable<Workspace['pullRequests']>]
>('workspace/setWorkspacePullRequests');

export const bulkUpdateWorkspaceEntities = createAction<
  [actions: ReturnType<typeof updateWorkspaceEntity>[]]
>('workspace/bulkUpdateWorkspaceEntities');

export const beginWorkspaceTitleMutation = createAction<
  [wsId: string, token: number, optimisticTitle: string, previousTitle: string]
>('workspace/beginWorkspaceTitleMutation');

export const completeWorkspaceTitleMutation = createAction<
  [wsId: string, token: number, workspace: Workspace]
>('workspace/completeWorkspaceTitleMutation');

export const failWorkspaceTitleMutation = createAction<[wsId: string, token: number]>(
  'workspace/failWorkspaceTitleMutation',
);

/** Remove a workspace entity by ID. */
export const removeWorkspaceEntity = createAction<[wsId: string]>(
  'workspace/removeWorkspaceEntity',
);

/** Record the last-viewed timestamp for a workspace. */
export const recordWorkspaceView = createAction<[wsId: string, viewedAt: number]>(
  'workspace/recordWorkspaceView',
);

/** Hydrate workspace recency data from persistence. */
export const loadRecencyData = createAction<[data: WorkspaceRecencyState]>(
  'workspace/loadRecencyData',
);

/** Remove recency entries for workspaces that no longer exist. */
export const cleanupRecency = createAction<[workspaceIds: string[]]>('workspace/cleanupRecency');

// ---------------------------------------------------------------------------
// Saga trigger actions
// ---------------------------------------------------------------------------

export const loadWorkspacesRequested = createAction<[retryCount?: number]>(
  'workspace/loadWorkspacesRequested',
);
/**
 * Load the list unless it is already current for this admission or a read for
 * it is in flight. Use `loadWorkspacesRequested` when the stored list is known
 * to be stale.
 */
export const ensureWorkspacesLoaded = createAction('workspace/ensureWorkspacesLoaded');

/**
 * Re-read one workspace's membership summary (`memberCount` /
 * `openInviteCount`, PROTOCOL §5.1) after a `workspace:updated` roster or
 * invite delta: `workspace.invite.create` / `.revoke` carry only
 * `{ invites: true }`, so the stored row's `openInviteCount` cannot be kept
 * current from the delta alone.
 */
export const refreshWorkspaceMembershipRequested = createAction<[wsId: string]>(
  'workspace/refreshWorkspaceMembershipRequested',
);

// ---------------------------------------------------------------------------
// Reducer helpers
// ---------------------------------------------------------------------------

function normalizeWorkspacePaths(workspace: Workspace): Workspace {
  return {
    ...workspace,
    path: workspace.path?.replaceAll('\\', '/'),
    repositoryPath: workspace.repositoryPath?.replaceAll('\\', '/'),
    worktreePath: workspace.worktreePath?.replaceAll('\\', '/'),
  };
}

/**
 * Union key for a `pullRequests` entry: the case-insensitive URL when present
 * (the protocol's canonical dedup key for the daemon-merged pool), else the PR
 * number (URL-less entries belong to the workspace repo by construction).
 */
function prUnionKey(pr: PullRequestInfo): string {
  return pr.url ? pr.url.toLowerCase() : `#${pr.number}`;
}

/**
 * URL-union of the existing (possibly daemon-merged) `pullRequests` pool with
 * an incoming list. Non-authoritative emit paths — `workspace.get` projections,
 * `workspace.subscribe` delta upserts, and `pr:*` event payloads — carry the
 * *unmerged* stored list (PROTOCOL 06-events §6.9), so replacing would drop
 * git-root / PR-monitor entries the daemon only folds into `workspace.list`.
 * Incoming entries win for matching keys (fresher status); existing-only
 * entries are preserved by appending. Stale-entry removal is deferred to the
 * authoritative `workspace.list` replace (see `buildVisibleWorkspaceState`).
 */
function unionPullRequests(
  existing: PullRequestInfo[] | undefined,
  incoming: PullRequestInfo[] | undefined,
): PullRequestInfo[] | undefined {
  if (!incoming || incoming.length === 0) {
    return existing;
  }
  if (!existing || existing.length === 0) {
    return incoming;
  }
  const incomingKeys = new Set(incoming.map(prUnionKey));
  const preserved = existing.filter((pr) => !incomingKeys.has(prUnionKey(pr)));
  return preserved.length === 0 ? incoming : [...incoming, ...preserved];
}

/**
 * `workspace.list` rows serve `diffSummary.files` as `[]` (PROTOCOL §5.1 —
 * the per-file list is detail-only). Keep the file list a `workspace.get`
 * already hydrated when the incoming summary is the same snapshot
 * (`updatedAt` matches) and carries no files; a newer snapshot wins as-is.
 */
function mergeDiffSummary(
  existing: WorkspaceDiffSummary | undefined,
  incoming: WorkspaceDiffSummary | undefined,
): WorkspaceDiffSummary | undefined {
  if (!incoming) return existing;
  if (
    existing &&
    incoming.files.length === 0 &&
    existing.files.length > 0 &&
    existing.updatedAt === incoming.updatedAt
  ) {
    return { ...incoming, files: existing.files };
  }
  return incoming;
}

/**
 * `mode` picks the merge semantics for the BE-owned `pullRequests` pool and
 * the detail-only fields:
 * - `"replace"` — the authoritative `workspace.list` emit path: a non-empty
 *   incoming pool replaces the stored one (the daemon serves the merged pool
 *   there, so stale entries reconcile away);
 * - `"union"` — non-authoritative upserts (`workspace.update`-style
 *   projections / delta upserts carry the unmerged stored list — see
 *   {@link unionPullRequests});
 * - `"detail"` — an authoritative `workspace.get` read: the pool is taken as
 *   served (full merged pool, uncapped, never `pullRequestsTotal`; an omitted
 *   pool means none) and so are the detail-only fields and the optional PR
 *   fields (`activePullRequest`, `prNumber`, `prStatus`, `prUrl` — omitted
 *   when absent, PROTOCOL §5.1, so an omission clears a removed PR).
 *
 * Detail-only fields (`setupScript`, `contextLinks`, `diskUsage`,
 * `diffSummary.files` — absent from slim `workspace.list` rows, PROTOCOL
 * §5.1) are carried forward from the stored row when a `"replace"` /
 * `"union"` row omits them, so a list refresh never undoes a `workspace.get`
 * hydration; only a `"detail"` read can clear them.
 */
function mergeWorkspaceEnrichment(
  existing: Workspace | undefined,
  incoming: Workspace,
  mode: 'replace' | 'union' | 'detail' = 'replace',
): Workspace {
  const normalized = normalizeWorkspacePaths(incoming);
  if (!existing) {
    return normalized;
  }

  if (mode === 'detail') {
    const pullRequestsTotal =
      normalized.pullRequestsTotal !== undefined &&
      normalized.pullRequestsTotal > (normalized.pullRequests?.length ?? 0)
        ? normalized.pullRequestsTotal
        : undefined;
    return {
      ...normalized,
      agentSummary: normalized.agentSummary ?? existing.agentSummary,
      pullRequestsTotal,
    };
  }

  const hasIncomingPullRequests =
    normalized.pullRequests !== undefined && normalized.pullRequests.length > 0;
  const pullRequests =
    mode === 'union'
      ? unionPullRequests(existing.pullRequests, normalized.pullRequests)
      : hasIncomingPullRequests
        ? normalized.pullRequests
        : existing.pullRequests;
  // The list row's `pullRequestsTotal` describes the capped pool it carries;
  // a write-path projection never carries one, so in union mode keep the
  // stored total and drop it once the merged pool reaches it.
  const pullRequestsTotal =
    mode === 'union' || !hasIncomingPullRequests
      ? existing.pullRequestsTotal
      : normalized.pullRequestsTotal;

  return {
    ...normalized,
    agentSummary: normalized.agentSummary ?? existing.agentSummary,
    activePullRequest: normalized.activePullRequest ?? existing.activePullRequest,
    pullRequests,
    pullRequestsTotal:
      pullRequestsTotal !== undefined && pullRequestsTotal > (pullRequests?.length ?? 0)
        ? pullRequestsTotal
        : undefined,
    prNumber: normalized.prNumber ?? existing.prNumber,
    prStatus: normalized.prStatus ?? existing.prStatus,
    prUrl: normalized.prUrl ?? existing.prUrl,
    setupScript: normalized.setupScript ?? existing.setupScript,
    contextLinks: normalized.contextLinks ?? existing.contextLinks,
    diskUsage: normalized.diskUsage ?? existing.diskUsage,
    diffSummary: mergeDiffSummary(existing.diffSummary, normalized.diffSummary),
  };
}

/**
 * Plain entity upserts carry per-workspace `workspace.update`-style
 * projections whose `pullRequests` is the unmerged stored list (§6.9) — union
 * it with the current pool instead of replacing. An authoritative
 * `workspace.get` read (`detailRead`) is applied as served.
 */
function mergeWorkspaceUpsert(
  state: WorkspaceState,
  workspace: Workspace,
  detailRead: boolean,
): { existing: Workspace | undefined; merged: Workspace } {
  const existing = getWorkspaceById(state.workspaces, workspace.id);
  const merged = applyPendingWorkspaceTitle(
    state,
    mergeWorkspaceEnrichment(existing, workspace, detailRead ? 'detail' : 'union'),
  );
  return { existing, merged };
}

/**
 * True when a plain `setWorkspaceEntity(workspace)` would leave the stored row
 * as it is, so a caller re-applying a bulk read can skip the dispatch. An
 * absent key and an `undefined` one count as equal.
 */
export function isWorkspaceUpsertNoop(state: WorkspaceState, workspace: Workspace): boolean {
  if (state.pendingDeletions[workspace.id] || workspace.pendingDeleteAt) return false;
  const pushed = state.pushedTaskStats[workspace.id];
  const { existing, merged } = mergeWorkspaceUpsert(
    state,
    pushed ? { ...workspace, taskStats: pushed } : workspace,
    false,
  );
  if (!existing) return false;
  return Object.entries(merged).every(([key, value]) =>
    deepEqual(value, existing[key as keyof Workspace]),
  );
}

function mergeLocalWorkspaceUpdate(existing: Workspace, changes: Partial<Workspace>): Workspace {
  const merged: Workspace = {
    ...existing,
    ...changes,
    id: existing.id,
    updatedAt: existing.updatedAt,
    createdAt: existing.createdAt,
  };
  // `pr:linked` / `pr:updated` payloads carry the unmerged stored list —
  // union it with the current (possibly daemon-merged) pool instead of
  // replacing, so background cards keep git-root / monitor PRs (§6.9).
  if (changes.pullRequests !== undefined) {
    merged.pullRequests = unionPullRequests(existing.pullRequests, changes.pullRequests);
  }
  return normalizeWorkspacePaths(merged);
}

function applyPendingWorkspaceTitle(state: WorkspaceState, workspace: Workspace): Workspace {
  const pending = state.pendingTitleMutations[workspace.id];
  if (!pending || workspace.title === pending.optimisticTitle) return workspace;
  return { ...workspace, title: pending.optimisticTitle };
}

function clearPendingTitleMutation(
  map: Record<string, PendingWorkspaceTitleMutation>,
  workspaceId: string,
): Record<string, PendingWorkspaceTitleMutation> {
  if (!(workspaceId in map)) return map;
  const { [workspaceId]: _, ...rest } = map;
  return rest;
}

function clearBooleanMapEntry(map: Record<string, boolean>, key: string): Record<string, boolean> {
  if (!(key in map)) {
    return map;
  }

  const { [key]: _, ...rest } = map;
  return rest;
}

function pruneDetailHydrated(
  map: Record<string, true>,
  keep: (wsId: string) => boolean,
): Record<string, true> {
  const next: Record<string, true> = {};
  let removed = false;
  for (const wsId of Object.keys(map)) {
    if (keep(wsId)) {
      next[wsId] = true;
    } else {
      removed = true;
    }
  }
  return removed ? next : map;
}

function clearPendingCreationEntry(
  map: Record<string, Workspace>,
  key: string,
): Record<string, Workspace> {
  if (!(key in map)) {
    return map;
  }

  const { [key]: _, ...rest } = map;
  return rest;
}

function buildVisibleWorkspaceState(
  state: WorkspaceState,
  workspaces: Workspace[],
): Pick<WorkspaceState, 'workspaces' | 'pendingCreations'> {
  const nextPendingCreations = { ...state.pendingCreations };
  const visibleWorkspaces: Workspace[] = [];

  for (const workspace of workspaces) {
    if (!workspace?.id || workspace.id === 'undefined') {
      continue;
    }

    if (state.pendingDeletions[workspace.id]) {
      continue;
    }

    // Rows carrying the daemon's delete-grace-window deadline (PROTOCOL §5.1
    // `pendingDeleteAt`) stay hidden: the daemon still serves them while
    // the window runs, but the FE soft-hid them at delete-request time.
    if (workspace.pendingDeleteAt) {
      continue;
    }

    let merged = applyPendingWorkspaceTitle(
      state,
      mergeWorkspaceEnrichment(getItem(state.workspaces, workspace.id), workspace),
    );
    if (state.pendingArchives[workspace.id]) {
      merged = {
        ...merged,
        status: WorkspaceStatusEnum.Archived,
        archived: true,
        archivedAt: merged.archivedAt ?? getItem(state.workspaces, workspace.id)?.archivedAt,
      };
    }

    visibleWorkspaces.push(merged);

    if (workspace.id in nextPendingCreations) {
      delete nextPendingCreations[workspace.id];
    }
  }

  for (const [workspaceId, workspace] of Object.entries(nextPendingCreations)) {
    if (state.pendingDeletions[workspaceId]) {
      continue;
    }

    visibleWorkspaces.push(
      mergeWorkspaceEnrichment(getWorkspaceById(state.workspaces, workspaceId), workspace),
    );
  }

  return {
    workspaces: createCollection('id', visibleWorkspaces),
    pendingCreations: nextPendingCreations,
  };
}

function getWorkspaceById(
  collection: WorkspaceState['workspaces'],
  wsId: string | null | undefined,
): Workspace | undefined {
  return wsId ? getItem(collection, wsId as Workspace['id']) : undefined;
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export const workspaceReducer = createReducer<WorkspaceState>(initialState);
workspaceReducer.with(workspaceTaskStatsPushed, (state, { payload: [workspaceId, taskStats] }) => ({
  ...state,
  pushedTaskStats: { ...state.pushedTaskStats, [workspaceId]: taskStats },
  workspaces: updateItem(state.workspaces, { id: workspaceId as Workspace['id'], taskStats }),
}));
// Reconnect hydration re-establishes authoritative summaries after missed events.
workspaceReducer.with(backendReconnected, (state) => ({ ...state, pushedTaskStats: {} }));
workspaceReducer.with(setWorkspaceLoading, (state, { payload: [loading] }) => {
  if (state.loading === loading) return state;
  return { ...state, loading };
});
workspaceReducer.with(setWorkspaceError, (state, { payload: [error] }) => {
  if (state.error === error) return state;
  return { ...state, error };
});
workspaceReducer.with(
  setWorkspaceHasLoaded,
  (state, { payload: [hasLoaded, backendId, capabilityContext = null] }) => {
    const loadedBackendId = backendId === undefined ? state.loadedBackendId : backendId;
    if (
      state.hasLoaded === hasLoaded &&
      state.loadedBackendId === loadedBackendId &&
      state.capabilityContext === capabilityContext
    )
      return state;
    return { ...state, hasLoaded, loadedBackendId, capabilityContext };
  },
);
workspaceReducer.with(setWorkspaceCreating, (state, { payload: [isCreating] }) => {
  if (state.isCreating === isCreating) return state;
  return { ...state, isCreating };
});
workspaceReducer.with(replaceWorkspaceList, (state, { payload: [workspaces, projection] }) => {
  // Reconcile authority before optimistic visibility filtering. Only a complete
  // authoritative list may disprove presence, and only for tokens it observed
  // at request time; a partial/filtered omission cannot revoke an operation.
  const byId = new Map(workspaces.map((row) => [row.id as string, row]));
  const invalidatedDeletions = { ...state.invalidatedDeletions };
  for (const [id, token] of Object.entries(state.deletionTokens)) {
    if (
      byId.get(id)?.canManage === false ||
      (projection?.complete === true && projection.deletionTokens[id] === token && !byId.has(id))
    ) {
      invalidatedDeletions[id] = token;
    }
  }
  const nextVisibleState = buildVisibleWorkspaceState(
    state,
    workspaces.map((workspace) =>
      state.pushedTaskStats[workspace.id]
        ? { ...workspace, taskStats: state.pushedTaskStats[workspace.id] }
        : workspace,
    ),
  );
  return {
    ...state,
    invalidatedDeletions,
    workspaces: nextVisibleState.workspaces,
    pendingCreations: nextVisibleState.pendingCreations,
    detailHydrated: pruneDetailHydrated(state.detailHydrated, (wsId) =>
      Boolean(getWorkspaceById(nextVisibleState.workspaces, wsId)),
    ),
  };
});
workspaceReducer.with(markWorkspacePendingDeletion, (state, { payload: [wsId, token] }) => {
  if (state.pendingDeletions[wsId]) return state;
  return {
    ...state,
    pendingDeletions: { ...state.pendingDeletions, [wsId]: true },
    deletionSequence: state.deletionSequence + 1,
    deletionTokens: {
      ...state.deletionTokens,
      [wsId]: token ?? `event-${state.deletionSequence + 1}`,
    },
  };
});
workspaceReducer.with(clearWorkspacePendingDeletion, (state, { payload: [wsId, token] }) => {
  if (token !== undefined && state.deletionTokens[wsId] !== token) return state;
  const next = clearBooleanMapEntry(state.pendingDeletions, wsId);
  if (next === state.pendingDeletions) return state;
  const { [wsId]: _token, ...deletionTokens } = state.deletionTokens;
  const { [wsId]: _invalid, ...invalidatedDeletions } = state.invalidatedDeletions;
  const { [wsId]: _terminal, ...terminalDeletions } = state.terminalDeletions;
  return {
    ...state,
    pendingDeletions: next,
    deletionTokens,
    invalidatedDeletions,
    terminalDeletions,
  };
});
workspaceReducer.with(setPendingCreation, (state, { payload: [workspace] }) => {
  const normalized = mergeWorkspaceEnrichment(state.pendingCreations[workspace.id], workspace);
  return {
    ...state,
    pendingCreations: {
      ...state.pendingCreations,
      [workspace.id]: normalized,
    },
  };
});
workspaceReducer.with(clearPendingCreation, (state, { payload: [wsId] }) => {
  const next = clearPendingCreationEntry(state.pendingCreations, wsId);
  if (next === state.pendingCreations) return state;
  return { ...state, pendingCreations: next };
});
function applyWorkspaceEntity(
  state: WorkspaceState,
  workspace: Workspace,
  options?: WorkspaceEntityUpsertOptions,
): WorkspaceState {
  if (state.pendingDeletions[workspace.id])
    return workspace.canManage === false
      ? {
          ...state,
          invalidatedDeletions: {
            ...state.invalidatedDeletions,
            [workspace.id]: state.deletionTokens[workspace.id],
          },
        }
      : state;
  // Hide rows carrying the daemon delete-grace-window deadline (see
  // buildVisibleWorkspaceState); drop the entity if it was still visible.
  if (workspace.pendingDeleteAt) {
    const visible = getWorkspaceById(state.workspaces, workspace.id);
    if (!visible) return state;
    return { ...state, workspaces: removeItem(state.workspaces, workspace.id) };
  }
  workspace = state.pushedTaskStats[workspace.id]
    ? { ...workspace, taskStats: state.pushedTaskStats[workspace.id] }
    : workspace;
  const detailRead = options?.detailRead === true;
  const { existing, merged } = mergeWorkspaceUpsert(state, workspace, detailRead);
  // `upsertItem` shallow-merges over the stored item, so a field the detail
  // read omits would survive it; a detail read replaces the row outright.
  const workspaces = !existing
    ? addItem(state.workspaces, merged)
    : detailRead
      ? replaceItem(state.workspaces, workspace.id, merged)
      : upsertItem(state.workspaces, merged);
  return {
    ...state,
    workspaces,
    detailHydrated:
      detailRead && !state.detailHydrated[workspace.id]
        ? { ...state.detailHydrated, [workspace.id]: true }
        : state.detailHydrated,
  };
}
workspaceReducer.with(setWorkspaceEntity, (state, { payload: [workspace, options] }) =>
  applyWorkspaceEntity(state, workspace, options),
);
workspaceReducer.with(setWorkspaceEntities, (state, { payload: [workspaces] }) => {
  const fold = (start: WorkspaceState, rows: Workspace[]) =>
    rows.reduce<WorkspaceState>((next, workspace) => applyWorkspaceEntity(next, workspace), start);
  // Rows not yet stored are added in one `addItems` (each `addItem` copies the
  // whole collection). Merging them against the starting state matches the
  // per-row fold: only the collection changes between rows, and a new row's
  // merge reads nothing from it but its own absent entry. Duplicate IDs take
  // the plain fold so a later row merges over an earlier one.
  if (new Set(workspaces.map((workspace) => workspace.id)).size !== workspaces.length)
    return fold(state, workspaces);
  const added: Workspace[] = [];
  const rest: Workspace[] = [];
  for (const workspace of workspaces) {
    const fresh =
      !state.pendingDeletions[workspace.id] &&
      !workspace.pendingDeleteAt &&
      !getWorkspaceById(state.workspaces, workspace.id);
    (fresh ? added : rest).push(workspace);
  }
  if (added.length === 0) return fold(state, rest);
  const merged = added.map((workspace) => {
    const pushed = state.pushedTaskStats[workspace.id];
    const row = pushed ? { ...workspace, taskStats: pushed } : workspace;
    return mergeWorkspaceUpsert(state, row, false).merged;
  });
  return fold({ ...state, workspaces: addItems(state.workspaces, merged) }, rest);
});
workspaceReducer.with(workspacePullRequestsRefreshed, (state, { payload: [wsId, served] }) => {
  if (state.pendingDeletions[wsId]) return state;
  const existing = getWorkspaceById(state.workspaces, wsId);
  if (!existing) return state;
  const pullRequestsTotal =
    served.pullRequestsTotal !== undefined &&
    served.pullRequestsTotal > (served.pullRequests?.length ?? 0)
      ? served.pullRequestsTotal
      : undefined;
  const updated: Workspace = {
    ...existing,
    pullRequests: served.pullRequests,
    pullRequestsTotal,
    activePullRequest: served.activePullRequest,
    prNumber: served.prNumber,
    prStatus: served.prStatus,
    prUrl: served.prUrl,
  };
  if (shallowEqual(existing, updated)) return state;
  return { ...state, workspaces: updateItem(state.workspaces, updated) };
});
workspaceReducer.with(setWorkspacePullRequests, (state, { payload: [wsId, pullRequests] }) => {
  if (state.pendingDeletions[wsId]) return state;
  const existing = getWorkspaceById(state.workspaces, wsId);
  if (!existing) return state;
  const updated: Workspace = {
    ...existing,
    pullRequests: pullRequests.length > 0 ? pullRequests : undefined,
    pullRequestsTotal: undefined,
  };
  if (shallowEqual(existing, updated)) return state;
  return { ...state, workspaces: updateItem(state.workspaces, updated) };
});
workspaceReducer.with(bulkUpdateWorkspaceEntities, (state, { payload: [actions] }) => {
  let workspaces = state.workspaces;
  let invalidatedDeletions = state.invalidatedDeletions;

  for (const action of actions) {
    const [wsId, changes] = action.payload;
    if (state.pendingDeletions[wsId]) {
      if (changes.canManage === false && state.deletionTokens[wsId]) {
        invalidatedDeletions = { ...invalidatedDeletions, [wsId]: state.deletionTokens[wsId] };
      }
      continue;
    }
    const existing = getWorkspaceById(workspaces, wsId);
    if (!existing) continue;

    let updated = applyPendingWorkspaceTitle(state, mergeLocalWorkspaceUpdate(existing, changes));
    if (state.pendingArchives[wsId] && changes.status === undefined) {
      updated = {
        ...updated,
        status: WorkspaceStatusEnum.Archived,
        archived: true,
        archivedAt: updated.archivedAt ?? existing.archivedAt,
      };
    }

    if (shallowEqual(existing, updated)) continue;

    workspaces = updateItem(workspaces, updated);
  }

  if (workspaces === state.workspaces && invalidatedDeletions === state.invalidatedDeletions)
    return state;

  return {
    ...state,
    workspaces,
    invalidatedDeletions,
  };
});
workspaceReducer.with(
  beginWorkspaceTitleMutation,
  (state, { payload: [wsId, token, optimisticTitle, previousTitle] }) => {
    if (state.pendingDeletions[wsId]) return state;
    const existing = getWorkspaceById(state.workspaces, wsId);
    if (!existing) return state;
    const current = state.pendingTitleMutations[wsId];
    return {
      ...state,
      workspaces: updateItem(state.workspaces, { ...existing, title: optimisticTitle }),
      pendingTitleMutations: {
        ...state.pendingTitleMutations,
        [wsId]: {
          token,
          optimisticTitle,
          previousTitle: current?.optimisticTitle ?? previousTitle,
        },
      },
    };
  },
);
workspaceReducer.with(
  completeWorkspaceTitleMutation,
  (state, { payload: [wsId, token, workspace] }) => {
    if (state.pendingTitleMutations[wsId]?.token !== token) return state;
    const pendingTitleMutations = clearPendingTitleMutation(state.pendingTitleMutations, wsId);
    if (state.pendingDeletions[wsId]) return { ...state, pendingTitleMutations };
    const existing = getWorkspaceById(state.workspaces, wsId);
    const merged = mergeWorkspaceEnrichment(existing, workspace, 'union');
    return {
      ...state,
      workspaces: existing
        ? upsertItem(state.workspaces, merged)
        : addItem(state.workspaces, merged),
      pendingTitleMutations,
    };
  },
);
workspaceReducer.with(failWorkspaceTitleMutation, (state, { payload: [wsId, token] }) => {
  const pending = state.pendingTitleMutations[wsId];
  if (pending?.token !== token) return state;
  const existing = getWorkspaceById(state.workspaces, wsId);
  const workspaces =
    existing?.title === pending.optimisticTitle
      ? updateItem(state.workspaces, { ...existing, title: pending.previousTitle })
      : state.workspaces;
  return {
    ...state,
    workspaces,
    pendingTitleMutations: clearPendingTitleMutation(state.pendingTitleMutations, wsId),
  };
});
workspaceReducer.with(removeWorkspaceEntity, (state, { payload: [wsId] }) => {
  const existsInCollection = !!getWorkspaceById(state.workspaces, wsId);
  if (!existsInCollection) return state;
  return {
    ...state,
    workspaces: removeItem(state.workspaces, wsId as Workspace['id']),
    pendingTitleMutations: clearPendingTitleMutation(state.pendingTitleMutations, wsId),
    detailHydrated: pruneDetailHydrated(state.detailHydrated, (id) => id !== wsId),
  };
});
workspaceReducer.with(workspaceDeleted, (state, { payload: [wsId, , cause = 'deleted'] }) => {
  const existsInCollection = !!getWorkspaceById(state.workspaces, wsId);
  const hasPendingState =
    state.pendingDeletions[wsId] ||
    state.pendingArchives[wsId] ||
    state.pendingCreations[wsId] ||
    state.pendingTitleMutations[wsId] ||
    state.recency.lastViewedAt[wsId] !== undefined;

  // No-op if workspace has no trace in state. The pendingDeletions tombstone
  // is deliberately NOT cleared here: a stale workspace.get/workspace.list
  // response can land after this event, so only the saga grace timer (or an
  // explicit undo, which never reaches commit) lifts the tombstone.
  if (!existsInCollection && !hasPendingState) return state;

  const { [wsId]: _removedArchive, ...nextPendingArchives } = state.pendingArchives;
  const { [wsId]: _removedCreation, ...nextPendingCreations } = state.pendingCreations;
  const { [wsId]: _removedTitleMutation, ...nextPendingTitleMutations } =
    state.pendingTitleMutations;
  const { [wsId]: _removedRecency, ...nextLastViewedAt } = state.recency.lastViewedAt;
  return {
    ...state,
    workspaces: existsInCollection
      ? removeItem(state.workspaces, wsId as Workspace['id'])
      : state.workspaces,
    // A removal receipt cannot erase an earlier denial. Other purge causes
    // remain invalidations, even if a terminal event arrives afterwards.
    terminalDeletions:
      cause === 'deleted' && state.deletionTokens[wsId]
        ? { ...state.terminalDeletions, [wsId]: state.deletionTokens[wsId] }
        : state.terminalDeletions,
    invalidatedDeletions:
      cause !== 'deleted' && state.deletionTokens[wsId]
        ? { ...state.invalidatedDeletions, [wsId]: state.deletionTokens[wsId] }
        : state.invalidatedDeletions,
    pendingArchives: nextPendingArchives,
    pendingCreations: nextPendingCreations,
    pendingTitleMutations: nextPendingTitleMutations,
    detailHydrated: pruneDetailHydrated(state.detailHydrated, (id) => id !== wsId),
    recency: {
      lastViewedAt: nextLastViewedAt,
    },
  };
});
workspaceReducer.with(recordWorkspaceView, (state, { payload: [wsId, viewedAt] }) => {
  if (state.recency.lastViewedAt[wsId] === viewedAt) return state;
  return {
    ...state,
    recency: {
      lastViewedAt: { ...state.recency.lastViewedAt, [wsId]: viewedAt },
    },
  };
});
workspaceReducer.with(loadRecencyData, (state, { payload: [recency] }) => {
  return {
    ...state,
    recency,
  };
});
workspaceReducer.with(cleanupRecency, (state, { payload: [workspaceIds] }) => {
  const existingWorkspaceIds = new Set(workspaceIds);
  let removed = false;
  const nextLastViewedAt: Record<string, number> = {};

  for (const [wsId, viewedAt] of Object.entries(state.recency.lastViewedAt)) {
    if (existingWorkspaceIds.has(wsId)) {
      nextLastViewedAt[wsId] = viewedAt;
    } else {
      removed = true;
    }
  }

  if (!removed) return state;

  return {
    ...state,
    recency: {
      lastViewedAt: nextLastViewedAt,
    },
  };
});
workspaceReducer.with(resetWorkspaceState, (state) => ({
  ...state,
  workspaces: createCollection('id'),
  loading: false,
  error: null,
  hasLoaded: false,
  loadedBackendId: null,
  capabilityContext: null,
  isCreating: false,
  pendingDeletions: {},
  deletionTokens: {},
  invalidatedDeletions: {},
  terminalDeletions: {},
  deletionSequence: 0,
  pendingArchives: {},
  pendingCreations: {},
  pendingTitleMutations: {},
  detailHydrated: {},
  pushedTaskStats: {},
  recency: defaultWorkspaceRecencyState,
}));
