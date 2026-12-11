import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import type {
  LiveFileEditAction,
  LiveFileEditEntry,
  LiveFileEditSource,
} from '$store/renderer/slices/live-file-edits/live-file-edits-types';

export interface LiveEditDisplayItem {
  id: string;
  sequence: number;
  pulseSequence: number;
  filePath: string;
  fileName: string;
  directoryPath: string;
  action: LiveFileEditAction;
  timestampMs: number;
  source: LiveFileEditSource;
  agentId?: string;
  agentName?: string;
  additions: number;
  deletions: number;
  hasLineStats: boolean;
  editCount: number;
  burstCount?: number;
  isSeeded: boolean;
  oldSnippet?: string;
  newSnippet?: string;
  toolStatus?: 'pending' | 'applied';
  oldContent?: string;
  newContent?: string;
  diff?: string;
  trackedChange?: TrackedChange;
}

export interface LiveEditActorSummary {
  id: string;
  name: string;
  count: number;
}

interface LiveWaveformBar {
  index: number;
  count: number;
  /** Normalized 0.14..1.0 bar height for rendering. */
  height: number;
  active: boolean;
}

export interface LiveStreamMetrics {
  totalEdits: number;
  liveEditsInWindow: number;
  uniqueFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  waveform: LiveWaveformBar[];
}

export type LiveEditAge =
  | { kind: 'none' }
  | { kind: 'now' }
  | { kind: 'seconds'; value: number }
  | { kind: 'minutes'; value: number }
  | { kind: 'hours'; value: number };

/** @internal */
export function splitFilePath(path: string): { fileName: string; directoryPath: string } {
  const normalized = path.replaceAll('\\', '/').replace(/\/+/g, '/').replace(/^\/+/, '');
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) return { fileName: normalized || path, directoryPath: '' };
  return {
    fileName: normalized.slice(idx + 1) || normalized,
    directoryPath: normalized.slice(0, idx),
  };
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+/g, '/').replace(/^\/+/, '');
}

function trackedChangePath(change: TrackedChange): string {
  return normalizePath(change.relativePath || change.file || '');
}

function statusToAction(status: TrackedChange['status']): LiveFileEditAction {
  if (status === 'added') return 'create';
  if (status === 'deleted') return 'delete';
  if (status === 'renamed') return 'rename';
  return 'modify';
}

function actionToStatus(action: LiveFileEditAction): TrackedChange['status'] {
  if (action === 'create') return 'added';
  if (action === 'delete') return 'deleted';
  if (action === 'rename') return 'renamed';
  return 'modified';
}

export function buildLiveEditItems(input: {
  liveEntries: readonly LiveFileEditEntry[];
  editCountsByPath?: Readonly<Record<string, number>>;
  trackedChanges?: readonly TrackedChange[];
  agentNamesById?: Readonly<Record<string, string>>;
  includeSeeded?: boolean;
}): LiveEditDisplayItem[] {
  const {
    liveEntries,
    editCountsByPath = {},
    trackedChanges = [],
    agentNamesById = {},
    includeSeeded = true,
  } = input;

  // Index working-tree tracked changes by normalized relative path (prefer unstaged over staged).
  const trackedByPath = new Map<string, TrackedChange>();
  for (const change of trackedChanges) {
    if (change.stage !== ChangeStage.Unstaged && change.stage !== ChangeStage.Staged) continue;
    const key = trackedChangePath(change);
    if (!key) continue;
    const existing = trackedByPath.get(key);
    if (
      !existing ||
      (existing.stage === ChangeStage.Staged && change.stage === ChangeStage.Unstaged)
    ) {
      trackedByPath.set(key, change);
    }
  }

  const seenPaths = new Set<string>();
  const items: LiveEditDisplayItem[] = [];

  for (const entry of liveEntries) {
    const key = normalizePath(entry.filePath);
    if (!key) continue;
    seenPaths.add(key);

    const tracked = trackedByPath.get(key);
    const agentId = entry.agentId ?? tracked?.attribution?.agent?.agentId;
    const agentName =
      (agentId ? agentNamesById[agentId] : undefined) ??
      entry.agentName ??
      tracked?.attribution?.agent?.agentName;

    const additions = entry.additions ?? tracked?.stats?.additions ?? 0;
    const deletions = entry.deletions ?? tracked?.stats?.deletions ?? 0;
    const hasLineStats =
      entry.additions !== undefined ||
      entry.deletions !== undefined ||
      tracked?.stats !== undefined;
    const { fileName, directoryPath } = splitFilePath(key);

    items.push({
      id: entry.id,
      sequence: entry.sequence,
      pulseSequence: entry.pulseSequence,
      filePath: key,
      fileName,
      directoryPath,
      action: entry.action,
      timestampMs: entry.timestampMs,
      source: agentId ? 'agent' : entry.source,
      agentId,
      agentName,
      additions,
      deletions,
      hasLineStats,
      editCount: editCountsByPath[key] ?? 1,
      burstCount: entry.burstCount,
      isSeeded: false,
      oldSnippet: entry.oldSnippet,
      newSnippet: entry.newSnippet,
      toolStatus: entry.toolStatus,
      oldContent: entry.oldContent ?? tracked?.content?.oldContent,
      newContent: entry.newContent ?? tracked?.content?.newContent,
      diff: entry.diff ?? tracked?.content?.diff,
      trackedChange: tracked,
    });
  }

  if (includeSeeded && trackedByPath.size > 0) {
    const seeded: LiveEditDisplayItem[] = [];
    for (const [key, tracked] of trackedByPath.entries()) {
      if (seenPaths.has(key)) continue;
      const agentId = tracked.attribution?.agent?.agentId;
      const agentName =
        (agentId ? agentNamesById[agentId] : undefined) ?? tracked.attribution?.agent?.agentName;
      const timestampMs =
        tracked.attribution?.agent?.timestamp ?? tracked.attribution?.timestamp ?? 0;
      const { fileName, directoryPath } = splitFilePath(key);
      seeded.push({
        id: `seed-${tracked.id || key}`,
        sequence: 0,
        pulseSequence: 0,
        filePath: key,
        fileName,
        directoryPath,
        action: statusToAction(tracked.status),
        timestampMs,
        source: agentId ? 'agent' : 'tracked',
        agentId,
        agentName,
        additions: tracked.stats?.additions ?? 0,
        deletions: tracked.stats?.deletions ?? 0,
        hasLineStats: tracked.stats !== undefined,
        editCount: 1,
        isSeeded: true,
        oldContent: tracked.content?.oldContent,
        newContent: tracked.content?.newContent,
        diff: tracked.content?.diff,
        trackedChange: tracked,
      });
    }
    seeded.sort((a, b) => b.timestampMs - a.timestampMs || a.filePath.localeCompare(b.filePath));
    items.push(...seeded);
  }

  return items;
}

export function extractLiveEditActors(items: readonly LiveEditDisplayItem[]): {
  agents: LiveEditActorSummary[];
  externalCount: number;
} {
  const byId = new Map<string, LiveEditActorSummary>();
  let externalCount = 0;

  for (const item of items) {
    if (item.agentId) {
      const existing = byId.get(item.agentId);
      if (existing) {
        existing.count += 1;
        if (!existing.name && item.agentName) existing.name = item.agentName;
      } else {
        byId.set(item.agentId, {
          id: item.agentId,
          name: item.agentName || item.agentId,
          count: 1,
        });
      }
    } else {
      externalCount += 1;
    }
  }

  const agents = [...byId.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
  return { agents, externalCount };
}

export function filterLiveEditItems(
  items: readonly LiveEditDisplayItem[],
  actorFilter: string,
): LiveEditDisplayItem[] {
  if (!actorFilter || actorFilter === 'all') return [...items];
  if (actorFilter === 'external') return items.filter((item) => !item.agentId);
  return items.filter((item) => item.agentId === actorFilter);
}

export function computeLiveStreamMetrics(
  items: readonly LiveEditDisplayItem[],
  nowMs: number,
  bucketCount = 16,
  windowMs = 60_000,
): LiveStreamMetrics {
  const counts = new Array<number>(bucketCount).fill(0);
  const bucketWidth = windowMs / bucketCount;
  const windowStart = nowMs - windowMs;

  const uniqueFiles = new Map<string, { additions: number; deletions: number }>();
  let liveEditsInWindow = 0;

  for (const item of items) {
    if (!uniqueFiles.has(item.filePath)) {
      uniqueFiles.set(item.filePath, {
        additions: item.additions,
        deletions: item.deletions,
      });
    }
    if (!item.isSeeded && item.timestampMs >= windowStart && item.timestampMs <= nowMs + 5_000) {
      liveEditsInWindow += item.burstCount ?? 1;
      const offset = Math.max(0, Math.min(windowMs - 1, item.timestampMs - windowStart));
      const idx = Math.min(bucketCount - 1, Math.floor(offset / bucketWidth));
      counts[idx] += item.burstCount ?? 1;
    }
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const stats of uniqueFiles.values()) {
    totalAdditions += stats.additions;
    totalDeletions += stats.deletions;
  }

  const maxBucket = Math.max(1, ...counts);
  const waveform: LiveWaveformBar[] = counts.map((count, index) => ({
    index,
    count,
    height: count === 0 ? 0.14 : Math.min(1, 0.28 + (count / maxBucket) * 0.72),
    active: count > 0,
  }));

  return {
    totalEdits: items.reduce((acc, item) => acc + (item.burstCount ?? 1), 0),
    liveEditsInWindow,
    uniqueFiles: uniqueFiles.size,
    totalAdditions,
    totalDeletions,
    waveform,
  };
}

export function toTrackedChangeForItem(item: LiveEditDisplayItem): TrackedChange {
  if (item.trackedChange) {
    return {
      ...item.trackedChange,
      content:
        item.oldContent !== undefined || item.newContent !== undefined || item.diff !== undefined
          ? {
              oldContent: item.oldContent,
              newContent: item.newContent,
              diff: item.diff,
            }
          : item.trackedChange.content,
    };
  }

  return {
    id: `live-${item.id}`,
    file: item.filePath,
    relativePath: item.filePath,
    stage: ChangeStage.Unstaged,
    status: actionToStatus(item.action),
    stats: {
      additions: item.additions,
      deletions: item.deletions,
    },
    attribution: {
      ...(item.agentId
        ? {
            agent: {
              agentId: item.agentId,
              agentName: item.agentName || item.agentId,
              sessionId: item.agentId,
              turnNumber: 0,
              timestamp: item.timestampMs,
            },
          }
        : {}),
      timestamp: item.timestampMs,
    },
    content:
      item.oldContent !== undefined || item.newContent !== undefined || item.diff !== undefined
        ? {
            oldContent: item.oldContent,
            newContent: item.newContent,
            diff: item.diff,
          }
        : undefined,
  };
}

export function computeLiveEditAge(timestampMs: number, nowMs: number): LiveEditAge {
  if (timestampMs <= 0 || nowMs <= 0) return { kind: 'none' };
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1_000));
  if (diffSec < 3) return { kind: 'now' };
  if (diffSec < 60) return { kind: 'seconds', value: diffSec };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { kind: 'minutes', value: diffMin };
  return { kind: 'hours', value: Math.floor(diffMin / 60) };
}

export function isRecentlyHot(timestampMs: number, nowMs: number, hotWindowMs = 6_000): boolean {
  if (timestampMs <= 0 || nowMs <= 0) return false;
  return nowMs - timestampMs <= hotWindowMs;
}
