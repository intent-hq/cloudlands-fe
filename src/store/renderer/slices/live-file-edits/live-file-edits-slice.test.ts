import { describe, expect, it } from 'vitest';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import type { WorkspaceEvent } from '$features/events/types';
import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import { changesEventReceived } from '../changes/changes-slice';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { workspaceUnmounted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  MAX_LIVE_FILE_EDITS,
  clearLiveFileEdits,
  initialState,
  liveFileEditsReducer,
  liveToolEditReceived,
  liveToolEditSettled,
} from './live-file-edits-slice';

const WS = 'ws-live-1';

function fileEvent(
  overrides: Partial<WorkspaceEvent> & { data?: Record<string, unknown> },
): WorkspaceEvent {
  return {
    id: overrides.id ?? 'ev-1',
    type: (overrides.type ?? 'file:changed') as WorkspaceEvent['type'],
    workspaceId: WS,
    timestamp: overrides.timestamp ?? '2026-12-11T12:00:00.000Z',
    actor: overrides.actor ?? { type: 'system', id: 'system', name: 'System' },
    data: overrides.data ?? {
      path: 'src/app.ts',
      relativePath: 'src/app.ts',
      action: 'modify',
    },
  } as WorkspaceEvent;
}

describe('liveFileEditsReducer', () => {
  it('records file:changed, file:created, and file:deleted events newest-first and ignores non-file events', () => {
    let state = liveFileEditsReducer(
      initialState,
      eventReceived(
        WS,
        fileEvent({
          id: 'e1',
          type: 'file:created',
          data: { relativePath: 'src/a.ts', action: 'create' },
        }),
      ),
    );
    state = liveFileEditsReducer(
      state,
      eventReceived(WS, {
        id: 'e-ignored',
        type: 'agent:idle',
        workspaceId: WS,
        timestamp: '2026-12-11T12:00:01.000Z',
        actor: { type: 'agent', id: 'a1' },
        data: {},
      } as WorkspaceEvent),
    );
    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({
          id: 'e2',
          type: 'file:deleted',
          timestamp: '2026-12-11T12:00:05.000Z',
          data: { relativePath: './src/old.ts', action: 'delete' },
        }),
      ),
    );

    const ws = state.byWorkspaceId[WS]!;
    const entries = getItems(ws.entries);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.filePath).toBe('src/old.ts');
    expect(entries[0]!.action).toBe('delete');
    expect(entries[1]!.filePath).toBe('src/a.ts');
    expect(entries[1]!.action).toBe('create');
    expect(ws.editCountsByPath).toEqual({ 'src/a.ts': 1, 'src/old.ts': 1 });
  });

  it('coalesces a watcher echo and tracked attribution into a recent agent edit while bumping pulseSequence', () => {
    let state = liveFileEditsReducer(
      initialState,
      eventReceived(
        WS,
        fileEvent({
          id: 'agent-write-1',
          timestamp: '2026-12-11T12:00:00.000Z',
          actor: { type: 'agent', id: 'agent-1', name: 'Builder' },
          data: { relativePath: 'src/main.ts', action: 'create' },
        }),
      ),
    );

    const tracked: TrackedChange = {
      id: 'tc-1',
      file: 'src/main.ts',
      relativePath: 'src/main.ts',
      stage: ChangeStage.Unstaged,
      status: 'added',
      stats: { additions: 25, deletions: 0 },
      attribution: {
        agent: {
          agentId: 'agent-1',
          agentName: 'Builder',
          sessionId: 'sess-1',
          turnNumber: 1,
          timestamp: Date.parse('2026-12-11T12:00:00.200Z'),
        },
        timestamp: Date.parse('2026-12-11T12:00:00.200Z'),
      },
    };
    state = liveFileEditsReducer(
      state,
      changesEventReceived(WS, 'changes:tracked', { changes: [tracked] }),
    );

    // Watcher echo lands 300ms later with system actor and modify action.
    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({
          id: 'watcher-echo-1',
          timestamp: '2026-12-11T12:00:00.500Z',
          actor: { type: 'system', id: 'system', name: 'System' },
          data: { relativePath: 'src/main.ts', action: 'modify' },
        }),
      ),
    );

    const ws = state.byWorkspaceId[WS]!;
    const entries = getItems(ws.entries);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.agentId).toBe('agent-1');
    expect(entries[0]!.agentName).toBe('Builder');
    expect(entries[0]!.action).toBe('create');
    expect(entries[0]!.additions).toBe(25);
    expect(entries[0]!.pulseSequence).toBe(3);
  });

  it('deduplicates replayed event IDs, ignores .git paths, caps at MAX_LIVE_FILE_EDITS, and clears cleanly', () => {
    let state = liveFileEditsReducer(
      initialState,
      eventReceived(
        WS,
        fileEvent({ id: 'dup', data: { relativePath: 'src/x.ts', action: 'modify' } }),
      ),
    );
    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({ id: 'dup', data: { relativePath: 'src/x.ts', action: 'modify' } }),
      ),
    );
    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({ id: 'git-meta', data: { relativePath: '.git/index', action: 'modify' } }),
      ),
    );
    expect(getItems(state.byWorkspaceId[WS]!.entries)).toHaveLength(1);

    for (let i = 0; i < MAX_LIVE_FILE_EDITS + 15; i++) {
      state = liveFileEditsReducer(
        state,
        eventReceived(
          WS,
          fileEvent({
            id: `ev-cap-${i}`,
            timestamp: new Date(1_796_950_000_000 + i * 5_000).toISOString(),
            data: { relativePath: `src/file-${i}.ts`, action: 'modify' },
          }),
        ),
      );
    }
    expect(getItems(state.byWorkspaceId[WS]!.entries)).toHaveLength(MAX_LIVE_FILE_EDITS);

    state = liveFileEditsReducer(state, clearLiveFileEdits(WS));
    expect(getItems(state.byWorkspaceId[WS]!.entries)).toHaveLength(0);
    expect(state.byWorkspaceId[WS]!.editCountsByPath).toEqual({});

    state = liveFileEditsReducer(state, workspaceUnmounted(WS));
    expect(state.byWorkspaceId[WS]).toBeUndefined();
  });

  it('records liveToolEditReceived with old/new snippets and retains them across watcher echoes', () => {
    let state = liveFileEditsReducer(
      initialState,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-edit-1',
        filePath: 'src/engine.ts',
        action: 'modify',
        timestampMs: Date.parse('2026-12-11T12:00:00.000Z'),
        agentId: 'agent-1',
        agentName: 'Builder',
        oldSnippet: 'return 1;',
        newSnippet: 'return 2;',
        additions: 1,
        deletions: 1,
      }),
    );

    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({
          id: 'watcher-after-tool',
          timestamp: '2026-12-11T12:00:00.400Z',
          actor: { type: 'system', id: 'system', name: 'System' },
          data: { relativePath: 'src/engine.ts', action: 'modify' },
        }),
      ),
    );

    const entries = getItems(state.byWorkspaceId[WS]!.entries);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.oldSnippet).toBe('return 1;');
    expect(entries[0]!.newSnippet).toBe('return 2;');
    expect(entries[0]!.agentId).toBe('agent-1');
    expect(entries[0]!.pulseSequence).toBe(2);
  });

  it('preserves distinct equal-length MultiEdit chunks and deduplicates repeated status updates', () => {
    const ts = Date.parse('2026-12-11T12:00:00.000Z');
    let state = liveFileEditsReducer(
      initialState,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-multi-1',
        operationIndex: 0,
        toolStatus: 'pending',
        filePath: 'src/a.ts',
        action: 'modify',
        timestampMs: ts,
        agentId: 'agent-1',
        oldSnippet: 'a()',
        newSnippet: 'b()',
        additions: 1,
        deletions: 1,
      }),
    );
    state = liveFileEditsReducer(
      state,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-multi-1',
        operationIndex: 1,
        toolStatus: 'pending',
        filePath: 'src/a.ts',
        action: 'modify',
        timestampMs: ts,
        agentId: 'agent-1',
        oldSnippet: 'c()',
        newSnippet: 'd()',
        additions: 1,
        deletions: 1,
      }),
    );

    // Repeat completed status ticks should promote both chunks in place without duplicating them.
    state = liveFileEditsReducer(
      state,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-multi-1',
        operationIndex: 0,
        toolStatus: 'applied',
        filePath: 'src/a.ts',
        action: 'modify',
        timestampMs: ts + 50,
        agentId: 'agent-1',
        oldSnippet: 'a()',
        newSnippet: 'b()',
        additions: 1,
        deletions: 1,
      }),
    );
    state = liveFileEditsReducer(
      state,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-multi-1',
        operationIndex: 1,
        toolStatus: 'applied',
        filePath: 'src/a.ts',
        action: 'modify',
        timestampMs: ts + 50,
        agentId: 'agent-1',
        oldSnippet: 'c()',
        newSnippet: 'd()',
        additions: 1,
        deletions: 1,
      }),
    );

    const ws = state.byWorkspaceId[WS]!;
    const entries = getItems(ws.entries);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.oldSnippet)).toEqual(['c()', 'a()']);
    expect(entries.every((entry) => entry.toolStatus === 'applied')).toBe(true);
    expect(ws.editCountsByPath['src/a.ts']).toBe(2);
  });

  it('removes speculative pending tool edits on failure and keeps unrelated same-file disk events separate', () => {
    const ts = Date.parse('2026-12-11T12:00:00.000Z');
    // Direct pending -> failed removes entry and resets path count.
    let state = liveFileEditsReducer(
      initialState,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-write-fail',
        operationIndex: 0,
        toolStatus: 'pending',
        filePath: 'src/readonly.ts',
        action: 'create',
        timestampMs: ts,
        agentId: 'agent-1',
        oldContent: '',
        newContent: 'export const x = 1;\n',
        additions: 1,
        deletions: 0,
      }),
    );
    expect(getItems(state.byWorkspaceId[WS]!.entries)[0]!.toolStatus).toBe('pending');

    state = liveFileEditsReducer(state, liveToolEditSettled(WS, 'tc-write-fail', 'failed'));
    expect(getItems(state.byWorkspaceId[WS]!.entries)).toHaveLength(0);
    expect(state.byWorkspaceId[WS]!.editCountsByPath).toEqual({});

    // Pending Write A -> unrelated same-file watcher save -> Write A fails:
    // watcher must NOT promote A to applied or inherit A's speculative content,
    // and failing A removes A while preserving the real disk-observed watcher entry.
    state = liveFileEditsReducer(
      state,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-write-race',
        operationIndex: 0,
        toolStatus: 'pending',
        filePath: 'src/shared.ts',
        action: 'create',
        timestampMs: ts + 100,
        agentId: 'agent-1',
        oldContent: '',
        newContent: 'speculative content from A\n',
        additions: 1,
        deletions: 0,
      }),
    );
    state = liveFileEditsReducer(
      state,
      eventReceived(
        WS,
        fileEvent({
          id: 'unrelated-watcher-1',
          timestamp: new Date(ts + 300).toISOString(),
          actor: { type: 'system', id: 'system', name: 'System' },
          data: { relativePath: 'src/shared.ts', action: 'modify' },
        }),
      ),
    );

    const beforeFail = getItems(state.byWorkspaceId[WS]!.entries);
    expect(beforeFail).toHaveLength(2);
    const pendingEntry = beforeFail.find((entry) => entry.toolCallId === 'tc-write-race');
    expect(pendingEntry?.toolStatus).toBe('pending');

    state = liveFileEditsReducer(state, liveToolEditSettled(WS, 'tc-write-race', 'failed'));
    const afterFail = getItems(state.byWorkspaceId[WS]!.entries);
    expect(afterFail).toHaveLength(1);
    expect(afterFail[0]!.source).toBe('watcher');
    expect(afterFail[0]!.toolCallId).toBeUndefined();
    expect(afterFail[0]!.newContent).toBeUndefined();
    expect(state.byWorkspaceId[WS]!.editCountsByPath['src/shared.ts']).toBe(1);

    // Pending -> completed promotes to applied cleanly.
    state = liveFileEditsReducer(
      state,
      liveToolEditReceived(WS, {
        toolCallId: 'tc-write-ok',
        operationIndex: 0,
        toolStatus: 'pending',
        filePath: 'src/ok.ts',
        action: 'create',
        timestampMs: ts + 500,
        agentId: 'agent-1',
        oldContent: '',
        newContent: 'export const ok = true;\n',
        additions: 1,
        deletions: 0,
      }),
    );
    state = liveFileEditsReducer(state, liveToolEditSettled(WS, 'tc-write-ok', 'applied'));
    const okEntry = getItems(state.byWorkspaceId[WS]!.entries).find(
      (entry) => entry.toolCallId === 'tc-write-ok',
    );
    expect(okEntry?.toolStatus).toBe('applied');
  });
});
