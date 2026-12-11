import { describe, expect, it } from 'vitest';
import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import type { LiveFileEditEntry } from '$store/renderer/slices/live-file-edits/live-file-edits-types';
import {
  buildLiveEditItems,
  computeLiveEditAge,
  computeLiveStreamMetrics,
  extractLiveEditActors,
  filterLiveEditItems,
  splitFilePath,
} from './live-edit-stream';

const NOW = 1_796_950_000_000;

describe('live-edit-stream utilities', () => {
  it('merges live entries with tracked attribution and appends unseen seeded changes', () => {
    const liveEntries: LiveFileEditEntry[] = [
      {
        id: 'live-1',
        sequence: 2,
        pulseSequence: 2,
        filePath: 'src/live.ts',
        action: 'modify',
        timestampMs: NOW - 2_000,
        source: 'watcher',
      },
    ];
    const trackedChanges: TrackedChange[] = [
      {
        id: 'tc-live',
        file: 'src/live.ts',
        relativePath: 'src/live.ts',
        stage: ChangeStage.Unstaged,
        status: 'modified',
        stats: { additions: 12, deletions: 3 },
        attribution: {
          agent: {
            agentId: 'a1',
            agentName: 'Old Name',
            sessionId: 's1',
            turnNumber: 1,
            timestamp: NOW - 2_000,
          },
          timestamp: NOW - 2_000,
        },
      },
      {
        id: 'tc-seed',
        file: 'src/seeded.ts',
        relativePath: 'src/seeded.ts',
        stage: ChangeStage.Staged,
        status: 'added',
        stats: { additions: 40, deletions: 0 },
        attribution: { timestamp: NOW - 30_000 },
      },
    ];

    const items = buildLiveEditItems({
      liveEntries,
      editCountsByPath: { 'src/live.ts': 4 },
      trackedChanges,
      agentNamesById: { a1: 'Renamed Agent' },
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      filePath: 'src/live.ts',
      fileName: 'live.ts',
      directoryPath: 'src',
      agentId: 'a1',
      agentName: 'Renamed Agent',
      additions: 12,
      deletions: 3,
      editCount: 4,
      isSeeded: false,
    });
    expect(items[1]).toMatchObject({
      filePath: 'src/seeded.ts',
      action: 'create',
      additions: 40,
      isSeeded: true,
    });
  });

  it('extracts actors, filters by agent or external, and computes waveform buckets', () => {
    const items = buildLiveEditItems({
      liveEntries: [
        {
          id: 'e1',
          sequence: 3,
          pulseSequence: 3,
          filePath: 'a.ts',
          action: 'modify',
          timestampMs: NOW - 1_000,
          source: 'agent',
          agentId: 'a1',
          agentName: 'Alpha',
          additions: 10,
          deletions: 2,
        },
        {
          id: 'e2',
          sequence: 2,
          pulseSequence: 2,
          filePath: 'b.ts',
          action: 'create',
          timestampMs: NOW - 20_000,
          source: 'watcher',
          additions: 5,
          deletions: 0,
        },
      ],
    });

    const actors = extractLiveEditActors(items);
    expect(actors.agents).toEqual([{ id: 'a1', name: 'Alpha', count: 1 }]);
    expect(actors.externalCount).toBe(1);
    expect(filterLiveEditItems(items, 'a1')).toHaveLength(1);
    expect(filterLiveEditItems(items, 'external')).toHaveLength(1);

    const metrics = computeLiveStreamMetrics(items, NOW, 16, 60_000);
    expect(metrics.totalEdits).toBe(2);
    expect(metrics.liveEditsInWindow).toBe(2);
    expect(metrics.uniqueFiles).toBe(2);
    expect(metrics.totalAdditions).toBe(15);
    expect(metrics.totalDeletions).toBe(2);
    expect(metrics.waveform).toHaveLength(16);
    expect(metrics.waveform.filter((b) => b.active)).toHaveLength(2);
  });

  it('splits paths and computes age descriptors accurately', () => {
    expect(splitFilePath('src/a/b.ts')).toEqual({ fileName: 'b.ts', directoryPath: 'src/a' });
    expect(splitFilePath('README.md')).toEqual({ fileName: 'README.md', directoryPath: '' });
    expect(computeLiveEditAge(NOW - 1_500, NOW)).toEqual({ kind: 'now' });
    expect(computeLiveEditAge(NOW - 12_000, NOW)).toEqual({ kind: 'seconds', value: 12 });
    expect(computeLiveEditAge(NOW - 180_000, NOW)).toEqual({ kind: 'minutes', value: 3 });
    expect(computeLiveEditAge(NOW - 7_200_000, NOW)).toEqual({ kind: 'hours', value: 2 });
    expect(computeLiveEditAge(0, NOW)).toEqual({ kind: 'none' });
  });
});
