import type { WorkspaceEvent } from '$features/events/types';
import type { TrackedChange } from '$features/file-tracking/types';
import { createCollection, getItems } from '@themislib/themis/utils/collections/collection-utils';
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createWorkspaceScopedHelpers } from '../../utils/workspace-scoped';
import { changesEventReceived } from '../changes/changes-slice';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { workspaceUnmounted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import type {
  LiveFileEditAction,
  LiveFileEditEntry,
  LiveFileEditSource,
  LiveFileEditsState,
  LiveFileEditsWorkspaceState,
} from './live-file-edits-types';

/** @internal */
export const MAX_LIVE_FILE_EDITS = 200;
const MAX_SEEN_EVENT_IDS = 400;
/** Coalesce a watcher echo or attribution update that lands right next to an edit of the same file. */
const COALESCE_WINDOW_MS = 2_500;

export const emptyLiveFileEditsWorkspaceState: LiveFileEditsWorkspaceState = {
  entries: createCollection<LiveFileEditEntry, 'id'>('id'),
  editCountsByPath: {},
  nextSequence: 0,
  seenEventIds: [],
};

/** @internal */
export const initialState: LiveFileEditsState = {
  byWorkspaceId: {},
};

const { getWorkspaceState, setWorkspaceState, clearWorkspaceState } = createWorkspaceScopedHelpers(
  emptyLiveFileEditsWorkspaceState,
);

export const clearLiveFileEdits = createAction<[wsId: string]>('liveFileEdits/clear');

export interface LiveToolEditPayload {
  toolCallId: string;
  operationIndex?: number;
  toolStatus?: 'pending' | 'applied';
  filePath: string;
  action: LiveFileEditAction;
  timestampMs: number;
  agentId: string;
  agentName?: string;
  oldSnippet?: string;
  newSnippet?: string;
  oldContent?: string;
  newContent?: string;
  additions?: number;
  deletions?: number;
}

export const liveToolEditReceived = createAction<[wsId: string, edit: LiveToolEditPayload]>(
  'liveFileEdits/toolEditReceived',
);

export const liveToolEditSettled = createAction<
  [wsId: string, toolCallId: string, status: 'applied' | 'failed']
>('liveFileEdits/toolEditSettled');

function normalizeRelativePath(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+/g, '/').replace(/^\/+/, '');
}

function parseTimestampMs(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

function resolveFileEventAction(event: WorkspaceEvent): LiveFileEditAction {
  const rawAction = (event.data as Record<string, unknown> | undefined)?.action;
  if (
    rawAction === 'create' ||
    rawAction === 'modify' ||
    rawAction === 'delete' ||
    rawAction === 'rename'
  ) {
    return rawAction;
  }
  if (event.type === 'file:created') return 'create';
  if (event.type === 'file:deleted') return 'delete';
  if (event.type === 'file:renamed') return 'rename';
  return 'modify';
}

function resolveTrackedStatusAction(status: string | undefined): LiveFileEditAction {
  if (status === 'added') return 'create';
  if (status === 'deleted') return 'delete';
  if (status === 'renamed') return 'rename';
  return 'modify';
}

function resolveSource(event: WorkspaceEvent): LiveFileEditSource {
  if (event.actor?.type === 'agent') return 'agent';
  if (event.actor?.type === 'user') return 'user';
  return 'watcher';
}

function isFileMutationEvent(event: WorkspaceEvent): boolean {
  return (
    event.type === 'file:changed' ||
    event.type === 'file:created' ||
    event.type === 'file:deleted' ||
    event.type === 'file:renamed'
  );
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function withinCoalesceWindow(existingMs: number, incomingMs: number): boolean {
  if (existingMs <= 0 || incomingMs <= 0) return true;
  return Math.abs(incomingMs - existingMs) <= COALESCE_WINDOW_MS;
}

function appendSeenEventId(seen: readonly string[], eventId: string | undefined): string[] {
  if (!eventId) return [...seen];
  const next = [...seen, eventId];
  return next.length > MAX_SEEN_EVENT_IDS ? next.slice(-MAX_SEEN_EVENT_IDS) : next;
}

function applyIncomingEdit(
  ws: LiveFileEditsWorkspaceState,
  incoming: {
    id: string;
    filePath: string;
    action: LiveFileEditAction;
    timestampMs: number;
    source: LiveFileEditSource;
    agentId?: string;
    agentName?: string;
    additions?: number;
    deletions?: number;
    burstCount?: number;
    oldSnippet?: string;
    newSnippet?: string;
    toolCallId?: string;
    operationIndex?: number;
    toolStatus?: 'pending' | 'applied';
    oldContent?: string;
    newContent?: string;
    diff?: string;
    coalesceWithExisting?: boolean;
  },
  seenEventId?: string,
): LiveFileEditsWorkspaceState {
  const currentEntries = getItems(ws.entries);
  const nextSeq = ws.nextSequence + 1;
  const seenEventIds = appendSeenEventId(ws.seenEventIds, seenEventId);

  const matchIdx = currentEntries.findIndex(
    (entry) =>
      entry.filePath === incoming.filePath &&
      !entry.burstCount &&
      !incoming.burstCount &&
      withinCoalesceWindow(entry.timestampMs, incoming.timestampMs),
  );

  const existing = matchIdx >= 0 ? currentEntries[matchIdx] : undefined;
  const shouldCoalesce =
    existing !== undefined &&
    (incoming.coalesceWithExisting ||
      (incoming.source === 'watcher' && existing.source !== 'watcher') ||
      (incoming.source === 'tracked' &&
        (existing.source === 'agent' || existing.source === 'watcher')));

  if (shouldCoalesce && existing) {
    const confirmedByDisk =
      incoming.source === 'watcher' ||
      incoming.source === 'tracked' ||
      incoming.coalesceWithExisting;
    const merged: LiveFileEditEntry = {
      ...existing,
      pulseSequence: nextSeq,
      timestampMs: Math.max(existing.timestampMs, incoming.timestampMs),
      action:
        existing.action === 'create' && incoming.action === 'modify' ? 'create' : incoming.action,
      source:
        existing.source === 'agent'
          ? 'agent'
          : incoming.source === 'watcher'
            ? existing.source
            : incoming.source,
      agentId: incoming.agentId ?? existing.agentId,
      agentName: incoming.agentName ?? existing.agentName,
      additions: incoming.additions ?? existing.additions,
      deletions: incoming.deletions ?? existing.deletions,
      oldSnippet: incoming.oldSnippet ?? existing.oldSnippet,
      newSnippet: incoming.newSnippet ?? existing.newSnippet,
      toolCallId: incoming.toolCallId ?? existing.toolCallId,
      operationIndex: incoming.operationIndex ?? existing.operationIndex,
      toolStatus: confirmedByDisk ? 'applied' : (incoming.toolStatus ?? existing.toolStatus),
      oldContent: incoming.oldContent ?? existing.oldContent,
      newContent: incoming.newContent ?? existing.newContent,
      diff: incoming.diff ?? existing.diff,
    };
    const nextEntries = [
      merged,
      ...currentEntries.slice(0, matchIdx),
      ...currentEntries.slice(matchIdx + 1),
    ];
    return {
      ...ws,
      entries: createCollection('id', nextEntries),
      nextSequence: nextSeq,
      seenEventIds,
    };
  }

  const created: LiveFileEditEntry = {
    id: incoming.id,
    sequence: nextSeq,
    pulseSequence: nextSeq,
    filePath: incoming.filePath,
    action: incoming.action,
    timestampMs: incoming.timestampMs,
    source: incoming.source,
    agentId: incoming.agentId,
    agentName: incoming.agentName,
    additions: incoming.additions,
    deletions: incoming.deletions,
    burstCount: incoming.burstCount,
    oldSnippet: incoming.oldSnippet,
    newSnippet: incoming.newSnippet,
    toolCallId: incoming.toolCallId,
    operationIndex: incoming.operationIndex,
    toolStatus: incoming.toolStatus,
    oldContent: incoming.oldContent,
    newContent: incoming.newContent,
    diff: incoming.diff,
  };

  const nextEntries = [created, ...currentEntries].slice(0, MAX_LIVE_FILE_EDITS);
  const nextCounts = {
    ...ws.editCountsByPath,
    [incoming.filePath]: (ws.editCountsByPath[incoming.filePath] ?? 0) + (incoming.burstCount ?? 1),
  };

  return {
    entries: createCollection('id', nextEntries),
    editCountsByPath: nextCounts,
    nextSequence: nextSeq,
    seenEventIds,
  };
}

export const liveFileEditsReducer = createReducer(initialState);

liveFileEditsReducer.with(eventReceived, (state, { payload: [workspaceId, event] }) => {
  if (!workspaceId || !event || !isFileMutationEvent(event)) return state;
  const ws = getWorkspaceState(state, workspaceId);
  if (event.id && ws.seenEventIds.includes(event.id)) return state;

  const data = (event.data ?? {}) as Record<string, unknown>;
  const rawPath =
    asOptionalString(data.relativePath) ??
    asOptionalString(data.path) ??
    asOptionalString(data.filePath);
  if (!rawPath) return state;

  const filePath = normalizeRelativePath(rawPath);
  if (!filePath || filePath.startsWith('.git/')) return state;

  const fallbackTs = getItems(ws.entries)[0]?.timestampMs ?? 0;
  const timestampMs = parseTimestampMs(event.timestamp, fallbackTs);
  const source = resolveSource(event);
  const burstCount = data.burst === true ? asNonNegativeInt(data.affectedCount) : undefined;

  const nextWs = applyIncomingEdit(
    ws,
    {
      id: event.id || `live-file-${ws.nextSequence + 1}`,
      filePath,
      action: resolveFileEventAction(event),
      timestampMs,
      source,
      agentId: event.actor?.type === 'agent' ? asOptionalString(event.actor.id) : undefined,
      agentName: event.actor?.type === 'agent' ? asOptionalString(event.actor.name) : undefined,
      additions: asNonNegativeInt(data.additions),
      deletions: asNonNegativeInt(data.deletions),
      burstCount,
      oldContent: asOptionalString(data.oldContent),
      newContent: asOptionalString(data.newContent),
      diff: asOptionalString(data.diff),
    },
    event.id,
  );

  return setWorkspaceState(state, workspaceId, nextWs);
});

liveFileEditsReducer.with(
  changesEventReceived,
  (state, { payload: [workspaceId, eventType, data] }) => {
    if (!workspaceId || eventType !== 'changes:tracked') return state;
    const changes = Array.isArray(data?.changes) ? (data.changes as TrackedChange[]) : [];
    if (changes.length === 0) return state;

    let ws = getWorkspaceState(state, workspaceId);
    let mutated = false;

    for (const change of changes) {
      if (!change || (change.stage !== 'unstaged' && change.stage !== 'staged')) continue;
      const rawPath = change.relativePath || change.file;
      if (!rawPath) continue;
      const filePath = normalizeRelativePath(rawPath);
      if (!filePath) continue;

      const fallbackTs = getItems(ws.entries)[0]?.timestampMs ?? 0;
      const timestampMs = parseTimestampMs(
        change.attribution?.agent?.timestamp ?? change.attribution?.timestamp,
        fallbackTs,
      );
      const agentId = asOptionalString(change.attribution?.agent?.agentId);
      const agentName = asOptionalString(change.attribution?.agent?.agentName);

      ws = applyIncomingEdit(ws, {
        id: `tracked-${change.id}-${ws.nextSequence + 1}`,
        filePath,
        action: resolveTrackedStatusAction(change.status),
        timestampMs,
        source: agentId ? 'agent' : 'tracked',
        agentId,
        agentName,
        additions: asNonNegativeInt(change.stats?.additions),
        deletions: asNonNegativeInt(change.stats?.deletions),
        oldContent: asOptionalString(change.content?.oldContent),
        newContent: asOptionalString(change.content?.newContent),
        diff: asOptionalString(change.content?.diff),
        coalesceWithExisting: true,
      });
      mutated = true;
    }

    return mutated ? setWorkspaceState(state, workspaceId, ws) : state;
  },
);

liveFileEditsReducer.with(liveToolEditReceived, (state, { payload: [workspaceId, edit] }) => {
  if (!workspaceId || !edit?.filePath) return state;
  const filePath = normalizeRelativePath(edit.filePath);
  if (!filePath || filePath.startsWith('.git/')) return state;

  const ws = getWorkspaceState(state, workspaceId);
  const operationIndex = edit.operationIndex ?? 0;
  const toolStatus = edit.toolStatus ?? 'applied';
  const dedupKey = `tool:${edit.toolCallId}:${operationIndex}:${filePath}`;

  const currentEntries = getItems(ws.entries);
  const existingIdx = currentEntries.findIndex(
    (entry) =>
      entry.toolCallId === edit.toolCallId &&
      (entry.operationIndex ?? 0) === operationIndex &&
      entry.filePath === filePath,
  );
  if (existingIdx >= 0) {
    const existing = currentEntries[existingIdx];
    if (existing && existing.toolStatus === 'pending' && toolStatus === 'applied') {
      const updated: LiveFileEditEntry = {
        ...existing,
        toolStatus: 'applied',
        timestampMs: Math.max(existing.timestampMs, parseTimestampMs(edit.timestampMs, 0)),
      };
      const nextEntries = [
        ...currentEntries.slice(0, existingIdx),
        updated,
        ...currentEntries.slice(existingIdx + 1),
      ];
      return setWorkspaceState(state, workspaceId, {
        ...ws,
        entries: createCollection('id', nextEntries),
      });
    }
    return state;
  }

  if (ws.seenEventIds.includes(dedupKey)) return state;

  const fallbackTs = currentEntries[0]?.timestampMs ?? 0;
  const timestampMs = parseTimestampMs(edit.timestampMs, fallbackTs);

  const nextWs = applyIncomingEdit(
    ws,
    {
      id: `tool-${edit.toolCallId}-${operationIndex}-${ws.nextSequence + 1}`,
      filePath,
      action: edit.action,
      timestampMs,
      source: 'agent',
      agentId: edit.agentId,
      agentName: edit.agentName,
      additions: edit.additions,
      deletions: edit.deletions,
      oldSnippet: edit.oldSnippet,
      newSnippet: edit.newSnippet,
      toolCallId: edit.toolCallId,
      operationIndex,
      toolStatus,
      oldContent: edit.oldContent,
      newContent: edit.newContent,
    },
    dedupKey,
  );
  return setWorkspaceState(state, workspaceId, nextWs);
});

liveFileEditsReducer.with(
  liveToolEditSettled,
  (state, { payload: [workspaceId, toolCallId, status] }) => {
    if (!workspaceId || !toolCallId) return state;
    const ws = getWorkspaceState(state, workspaceId);
    const currentEntries = getItems(ws.entries);
    const hasPending = currentEntries.some(
      (entry) => entry.toolCallId === toolCallId && entry.toolStatus === 'pending',
    );
    if (!hasPending) return state;

    if (status === 'applied') {
      const nextEntries = currentEntries.map((entry) =>
        entry.toolCallId === toolCallId && entry.toolStatus === 'pending'
          ? { ...entry, toolStatus: 'applied' as const }
          : entry,
      );
      return setWorkspaceState(state, workspaceId, {
        ...ws,
        entries: createCollection('id', nextEntries),
      });
    }

    // Tool failed/cancelled before applying: remove speculative pending entries and restore counts.
    const nextCounts = { ...ws.editCountsByPath };
    const nextEntries: LiveFileEditEntry[] = [];
    for (const entry of currentEntries) {
      if (entry.toolCallId === toolCallId && entry.toolStatus === 'pending') {
        const remaining = (nextCounts[entry.filePath] ?? 0) - (entry.burstCount ?? 1);
        if (remaining > 0) {
          nextCounts[entry.filePath] = remaining;
        } else {
          delete nextCounts[entry.filePath];
        }
        continue;
      }
      nextEntries.push(entry);
    }

    return setWorkspaceState(state, workspaceId, {
      ...ws,
      entries: createCollection('id', nextEntries),
      editCountsByPath: nextCounts,
    });
  },
);

liveFileEditsReducer.with(clearLiveFileEdits, (state, { payload: [workspaceId] }) => {
  if (!workspaceId) return state;
  const ws = getWorkspaceState(state, workspaceId);
  if (getItems(ws.entries).length === 0 && Object.keys(ws.editCountsByPath).length === 0) {
    return state;
  }
  return setWorkspaceState(state, workspaceId, {
    ...ws,
    entries: createCollection<LiveFileEditEntry, 'id'>('id'),
    editCountsByPath: {},
  });
});

liveFileEditsReducer.with(workspaceUnmounted, (state, { payload: [workspaceId] }) =>
  clearWorkspaceState(state, workspaceId),
);
