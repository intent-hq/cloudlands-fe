import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import {
  backendReconnected,
  workspaceUnmounted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import { terminalsReducer, selectScript, openTerminalOverlay } from '../terminals/terminals-slice';
import { setScriptListState } from './scripts-slice';
import { selectAllWorkspaceScriptEntries } from './scripts-selectors';
import { describe, expect, it } from 'vitest';
import {
  setActiveScriptsData,
  scriptSnapshotReceived,
  scriptReadStarted,
  scriptReadFinished,
  scriptReadReconciled,
  removeScript,
  MAX_OUTPUT_CHARS,
  appendScriptOutput,
  scriptOutputRequested,
  scriptOutputSnapshotReceived,
  scriptOutputStreamInterrupted,
  clearScriptOperations,
  detectScriptDefinitionsRequested,
  emptyWorkspaceState,
  removeScriptDefinitionRequested,
  restartScriptRequested,
  scriptOperationFailed,
  scriptOperationSucceeded,
  scriptWorkflowFinished,
  scriptsReducer,
  setScriptsData,
  setScriptsInitialized,
  startScriptRequested,
  stopScriptRequested,
  updateScriptDefinitionRequested,
  updateRuntimeState,
  upsertScript,
} from './scripts-slice';
import type {
  ScriptOutputChunk,
  ScriptRuntimeState,
  ScriptWithState,
  WorkspaceScript,
} from './scripts-types';
import {
  selectRunningScripts,
  selectScriptEntries,
  selectScriptRuntime,
  selectScriptsInitialized,
  selectWorkspaceScriptEntries,
  selectWorkspaceScriptOperations,
  selectWorkspaceScriptRuntime,
  selectScriptWorkflowOutcome,
  selectWorkspaceScriptsInitialized,
  selectWorkspaceScriptsConfirmedEmpty,
} from './scripts-selectors';

const WS = 'ws-1';

function makeScript(overrides: Partial<WorkspaceScript> = {}): WorkspaceScript {
  return {
    id: 'script-1',
    workspaceId: WS,
    name: 'Dev Server',
    command: 'pnpm dev',
    mode: 'service',
    source: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRuntime(overrides: Partial<ScriptRuntimeState> = {}): ScriptRuntimeState {
  return {
    status: 'idle',
    restartCount: 0,
    ...overrides,
  };
}

function makeScriptEntry(
  overrides: Partial<WorkspaceScript> = {},
  runtime: ScriptRuntimeState = makeRuntime(),
): ScriptWithState {
  return { ...makeScript(overrides), runtime };
}

function makeChunk(index: number, text = `chunk ${index}\n`): ScriptOutputChunk {
  return {
    text,
    timestamp: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
  };
}

function makeState(scripts: Record<string, any>): any {
  return {
    scripts: {
      byWorkspaceId: {
        [WS]: {
          ...emptyWorkspaceState,
          scripts,
        },
      },
    },
  };
}

describe('scriptsReducer', () => {
  it('returns the initial state', () => {
    expect(scriptsReducer(undefined, { type: '@@INIT' })).toEqual({ byWorkspaceId: {} });
    expect(emptyWorkspaceState).toEqual({
      scripts: {},
      outputBuffers: {},
      operations: {},
      initialized: false,
      loading: false,
    });
  });

  it('bulk sets script entries with embedded runtime', () => {
    const running = makeRuntime({
      status: 'running',
      pid: 123,
      startedAt: '2026-01-01T00:00:01.000Z',
    });
    const entry = makeScriptEntry({ id: 'script-1' }, running);

    const state = scriptsReducer(undefined, setScriptsData(WS, [entry]));

    expect(state.byWorkspaceId[WS].scripts).toEqual({ 'script-1': entry });
    expect(state.byWorkspaceId[WS].scripts['script-1'].runtime).toEqual(running);
    expect('runtimeStates' in state.byWorkspaceId[WS]).toBe(false);
  });

  it('upserts new scripts with default runtime', () => {
    const script = makeScript({ id: 'script-1' });

    const state = scriptsReducer(undefined, upsertScript(WS, script));

    expect(state.byWorkspaceId[WS].scripts['script-1']).toEqual({
      ...script,
      runtime: makeRuntime(),
    });
  });

  it('preserves existing runtime when upserting script metadata', () => {
    const existingRuntime = makeRuntime({ status: 'running', pid: 456, restartCount: 2 });
    let state = scriptsReducer(
      undefined,
      setScriptsData(WS, [makeScriptEntry({ id: 'script-1', name: 'Old' }, existingRuntime)]),
    );

    state = scriptsReducer(state, upsertScript(WS, makeScript({ id: 'script-1', name: 'New' })));

    expect(state.byWorkspaceId[WS].scripts['script-1'].name).toBe('New');
    expect(state.byWorkspaceId[WS].scripts['script-1'].runtime).toEqual(existingRuntime);
  });

  it('partially updates embedded runtime state', () => {
    let state = scriptsReducer(undefined, upsertScript(WS, makeScript({ id: 'script-1' })));

    state = scriptsReducer(
      state,
      updateRuntimeState(WS, 'script-1', { status: 'running', pid: 789 }),
    );

    expect(state.byWorkspaceId[WS].scripts['script-1'].runtime).toEqual({
      status: 'running',
      restartCount: 0,
      pid: 789,
    });
  });

  it('tracks Shell operations per workspace and suppresses a second pending request', () => {
    let state = scriptsReducer(undefined, startScriptRequested(WS, 'script-1'));
    state = scriptsReducer(state, stopScriptRequested(WS, 'script-1'));
    state = scriptsReducer(state, restartScriptRequested('ws-2', 'script-1'));

    expect(state.byWorkspaceId[WS].operations['script-1']).toEqual({
      action: 'start',
      pending: true,
    });
    expect(state.byWorkspaceId['ws-2'].operations['script-1']).toEqual({
      action: 'restart',
      pending: true,
    });

    state = scriptsReducer(state, scriptOperationFailed(WS, 'script-1', 'start', 'offline'));
    expect(state.byWorkspaceId[WS].operations['script-1']).toEqual({
      action: 'start',
      pending: false,
      error: 'offline',
    });
    expect(
      selectWorkspaceScriptOperations.select({ scripts: state } as never, 'ws-2')['script-1'],
    ).toEqual({ action: 'restart', pending: true });
  });

  it('settles only the matching operation and clears one workspace independently', () => {
    let state = scriptsReducer(undefined, stopScriptRequested(WS, 'script-1'));
    state = scriptsReducer(state, scriptOperationSucceeded(WS, 'script-1', 'start'));
    expect(state.byWorkspaceId[WS].operations['script-1']?.pending).toBe(true);

    state = scriptsReducer(state, scriptOperationSucceeded(WS, 'script-1', 'stop'));
    expect(state.byWorkspaceId[WS].operations).toEqual({});

    state = scriptsReducer(state, startScriptRequested(WS, 'script-2'));
    state = scriptsReducer(state, startScriptRequested('ws-2', 'script-2'));
    state = scriptsReducer(state, clearScriptOperations(WS));
    expect(state.byWorkspaceId[WS].operations).toEqual({});
    expect(state.byWorkspaceId['ws-2'].operations['script-2']?.pending).toBe(true);
  });

  it.each([
    ['update', () => updateScriptDefinitionRequested(WS, 'script-1', { name: 'Renamed' })],
    ['remove', () => removeScriptDefinitionRequested(WS, 'script-1')],
  ] as const)(
    'reserves a definition %s synchronously for its request lifetime',
    (_name, request) => {
      const first = request();
      const second = request();
      let state = scriptsReducer(undefined, first);

      expect(state.byWorkspaceId[WS].operations['script-1']).toEqual({
        action: 'edit',
        pending: true,
        reservationId: `${first.type}:${first.seq}`,
      });

      state = scriptsReducer(state, second);
      state = scriptsReducer(
        state,
        scriptOperationSucceeded(WS, 'script-1', 'edit', `${second.type}:${second.seq}`),
      );
      expect(state.byWorkspaceId[WS].operations['script-1']?.reservationId).toBe(
        `${first.type}:${first.seq}`,
      );

      state = scriptsReducer(
        state,
        scriptOperationSucceeded(WS, 'script-1', 'edit', `${first.type}:${first.seq}`),
      );
      expect(state.byWorkspaceId[WS].operations['script-1']).toBeUndefined();
    },
  );

  it('retains pending definition reservations but invalidates their publication identity', () => {
    const request = updateScriptDefinitionRequested(WS, 'script-1', { name: 'Renamed' });
    let state = scriptsReducer(undefined, request);
    const reservation = state.byWorkspaceId[WS].operations['script-1'];

    state = scriptsReducer(state, clearScriptOperations(WS));

    expect(state.byWorkspaceId[WS].operations['script-1']).toEqual(reservation);
    expect(state.byWorkspaceId[WS].operations['script-1']).not.toBe(reservation);
  });

  it('correlates workflow outcomes by consumer, workspace, and resource', () => {
    const consumer = { consumerId: 'consumer-1', requestId: 'request-1', resourceId: 'resource-1' };
    const request = detectScriptDefinitionsRequested(WS, consumer);
    let state = scriptsReducer(undefined, request);
    state = scriptsReducer(state, scriptWorkflowFinished(WS, consumer, 'cancelled'));
    const root = { scripts: state } as never;

    expect(
      selectScriptWorkflowOutcome.select(root, consumer.consumerId, WS, consumer.resourceId),
    ).toMatchObject({ status: 'cancelled', requestId: consumer.requestId });
    expect(
      selectScriptWorkflowOutcome.select(root, consumer.consumerId, 'ws-2', consumer.resourceId),
    ).toBeUndefined();
    expect(
      selectScriptWorkflowOutcome.select(root, consumer.consumerId, WS, 'other-resource'),
    ).toBeUndefined();
  });

  it('appends raw chunks verbatim — no line splitting, no injected newlines', () => {
    let state = scriptsReducer(undefined, upsertScript(WS, makeScript({ id: 'script-1' })));
    state = scriptsReducer(
      state,
      appendScriptOutput(WS, 'script-1', makeChunk(1, 'partial line, no newl')),
    );
    state = scriptsReducer(
      state,
      appendScriptOutput(WS, 'script-1', makeChunk(2, 'ine\r\nnext\r')),
    );

    const buffer = state.byWorkspaceId[WS].outputBuffers['script-1'];
    expect(buffer.chunks.map((c) => c.text)).toEqual(['partial line, no newl', 'ine\r\nnext\r']);
    expect(buffer.dropped).toBe(0);
    expect(buffer.chunks.map((c) => c.text).join('')).toBe('partial line, no newline\r\nnext\r');
  });

  it('discards buffered chunks across a stream gap while keeping stream positions monotonic', () => {
    let state = scriptsReducer(undefined, upsertScript(WS, makeScript({ id: 'script-1' })));
    state = scriptsReducer(state, upsertScript(WS, makeScript({ id: 'script-2' })));
    state = scriptsReducer(state, appendScriptOutput(WS, 'script-1', makeChunk(1, 'a')));
    state = scriptsReducer(state, appendScriptOutput(WS, 'script-1', makeChunk(2, 'b')));
    state = scriptsReducer(state, appendScriptOutput('other-ws', 's', makeChunk(3, 'kept')));
    state = scriptsReducer(state, scriptOutputRequested(WS, 'script-1', 'viewer-1'));

    state = scriptsReducer(state, scriptOutputStreamInterrupted(WS));

    const ws = state.byWorkspaceId[WS];
    expect(ws.outputBuffers['script-1']).toEqual({ chunks: [], dropped: 2 });
    expect(ws.outputStreamEpoch).toBe(1);
    expect(ws.retainedOutputs?.['viewer-1']).toEqual({ scriptId: 'script-1', status: 'loading' });
    expect(state.byWorkspaceId['other-ws'].outputBuffers.s.chunks).toHaveLength(1);
    // A viewer that already wrote 2 chunks resumes at the next chunk.
    state = scriptsReducer(state, appendScriptOutput(WS, 'script-1', makeChunk(4, 'c')));
    expect(state.byWorkspaceId[WS].outputBuffers['script-1']).toMatchObject({ dropped: 2 });
    expect(state.byWorkspaceId[WS].outputBuffers['script-1'].chunks.map((c) => c.text)).toEqual([
      'c',
    ]);
    expect(scriptsReducer(state, scriptOutputStreamInterrupted('missing'))).toBe(state);
  });

  it('keeps the stream position of every answered read, never of a failed one', () => {
    let state = scriptsReducer(undefined, upsertScript(WS, makeScript({ id: 'script-1' })));
    for (const viewer of ['viewer-1', 'viewer-2', 'viewer-3'])
      state = scriptsReducer(state, scriptOutputRequested(WS, 'script-1', viewer));

    state = scriptsReducer(
      state,
      scriptOutputSnapshotReceived(WS, 'script-1', 'viewer-1', '[2 lines]\na\nb', {
        liveOffset: 7,
        streamEpoch: 2,
      }),
    );
    state = scriptsReducer(
      state,
      scriptOutputSnapshotReceived(WS, 'script-1', 'viewer-2', 'No output yet.', { liveOffset: 7 }),
    );
    state = scriptsReducer(
      state,
      scriptOutputSnapshotReceived(WS, 'script-1', 'viewer-3', '', { liveOffset: 7 }),
    );

    const retained = state.byWorkspaceId[WS].retainedOutputs;
    expect(retained?.['viewer-1']).toEqual({
      scriptId: 'script-1',
      status: 'available',
      text: '[2 lines]\na\nb',
      liveOffset: 7,
      streamEpoch: 2,
    });
    expect(retained?.['viewer-2']).toEqual({
      scriptId: 'script-1',
      status: 'unavailable',
      liveOffset: 7,
    });
    expect(retained?.['viewer-3']).toEqual({ scriptId: 'script-1', status: 'unavailable' });
  });

  it('evicts oldest chunks past the char cap but always keeps the newest chunk', () => {
    const big = 'x'.repeat(MAX_OUTPUT_CHARS);
    let state = scriptsReducer(undefined, upsertScript(WS, makeScript({ id: 'script-1' })));
    state = scriptsReducer(state, appendScriptOutput(WS, 'script-1', makeChunk(1, big)));
    state = scriptsReducer(state, appendScriptOutput(WS, 'script-1', makeChunk(2, big)));

    const buffer = state.byWorkspaceId[WS].outputBuffers['script-1'];
    expect(buffer.chunks).toHaveLength(1);
    expect(buffer.dropped).toBe(1);
    expect(buffer.chunks[0].timestamp).toBe(makeChunk(2).timestamp);
  });
});

describe('scripts selectors', () => {
  it('returns stored script entries without adding runtime by spreading', () => {
    const runtime = makeRuntime({ status: 'running', pid: 123 });
    const entry = makeScriptEntry({ id: 'script-1' }, runtime);
    const state = makeState({ 'script-1': entry });

    expect(selectScriptEntries.select(state, WS)).toEqual([entry]);
    expect(selectScriptEntries.select(state, WS)[0]).toBe(entry);
    expect(selectWorkspaceScriptEntries.select(state, WS)[0]).toBe(entry);
  });

  it('defaults runtime selectors for missing scripts and legacy partial entries', () => {
    const legacyEntry = makeScript({ id: 'legacy-1' }) as any;
    const state = makeState({ 'legacy-1': legacyEntry });

    expect(selectScriptRuntime.select(state, WS, 'legacy-1')).toEqual(makeRuntime());
    expect(selectWorkspaceScriptRuntime.select(state, WS, 'missing')).toEqual(makeRuntime());
    expect(selectRunningScripts.select(state, WS)).toEqual([]);
  });

  it('selects scripts initialized state', () => {
    // uninitialized state
    const uninitState = {
      scripts: {
        byWorkspaceId: {
          [WS]: {
            ...emptyWorkspaceState,
            initialized: false,
            scripts: {},
          },
        },
      },
    };
    expect(selectScriptsInitialized.select(uninitState, WS)).toBe(false);
    expect(selectWorkspaceScriptsInitialized.select(uninitState, WS)).toBe(false);

    // initialized state
    const initState = {
      scripts: {
        byWorkspaceId: {
          [WS]: {
            ...emptyWorkspaceState,
            initialized: true,
            scripts: {},
          },
        },
      },
    };
    expect(selectScriptsInitialized.select(initState, WS)).toBe(true);
    expect(selectWorkspaceScriptsInitialized.select(initState, WS)).toBe(true);

    // no workspace state defaults to false
    const noWsState = {
      scripts: {
        byWorkspaceId: {},
      },
    };
    expect(selectScriptsInitialized.select(noWsState, WS)).toBe(false);
    expect(selectWorkspaceScriptsInitialized.select(noWsState, WS)).toBe(false);
  });
});

// The Shells tab hides only after a successful empty read, like the Shells list (intent-hq/intent#7206).
it('confirms an empty script list only after a successful empty read', () => {
  const confirmed = (scripts: ReturnType<typeof scriptsReducer>) =>
    selectWorkspaceScriptsConfirmedEmpty.select({ scripts } as never, WS);
  let state = scriptsReducer(undefined, { type: '@@INIT' });
  expect(confirmed(state)).toBe(false);

  state = scriptsReducer(state, setScriptListState(WS, true));
  expect(confirmed(state)).toBe(false);
  state = scriptsReducer(state, setScriptListState(WS, false, 'offline'));
  expect(confirmed(state)).toBe(false);

  state = scriptsReducer(state, setScriptsInitialized(WS, true));
  expect(confirmed(state)).toBe(false);
  state = scriptsReducer(state, setScriptListState(WS, false));
  expect(confirmed(state)).toBe(true);

  state = scriptsReducer(state, setScriptsData(WS, [makeScriptEntry({ id: 'build' })]));
  expect(confirmed(state)).toBe(false);
});

describe('archive lifecycle reconciliation', () => {
  it('keeps selected output and direct row handles, without reviving archived rows on runtime events', () => {
    const active = makeScriptEntry({ mode: 'command', purpose: 'oneOff' });
    let scripts = scriptsReducer(undefined, setScriptsData(WS, [active]));
    scripts = scriptsReducer(scripts, setScriptListState(WS, false, undefined, true));
    scripts = scriptsReducer(
      scripts,
      appendScriptOutput(WS, active.id, { text: 'retained output', timestamp: 'now' }),
    );
    let terminals = terminalsReducer(undefined, selectScript(WS, active.id));
    terminals = terminalsReducer(terminals, openTerminalOverlay(WS));
    const archived = {
      ...active,
      archivedAt: '2026-09-30T12:00:00Z',
      lastRun: { outcome: 'failed' as const, exitCode: 2, stoppedAt: '2026-09-30T12:00:00Z' },
    };
    const activeRefresh = setActiveScriptsData(WS, []);
    scripts = scriptsReducer(scripts, activeRefresh);
    terminals = terminalsReducer(terminals, activeRefresh);
    expect(selectWorkspaceScriptEntries.select({ scripts } as never, WS)).toEqual([]);
    expect(selectAllWorkspaceScriptEntries.select({ scripts } as never, WS)).toHaveLength(0);
    scripts = scriptsReducer(
      scripts,
      updateRuntimeState(WS, active.id, { status: 'exited', exitCode: 2 }),
    );
    const root = { scripts } as never;
    expect(selectWorkspaceScriptEntries.select(root, WS)).toEqual([]);
    const legacy = scriptsReducer(scripts, setScriptListState(WS, false, undefined, false));
    expect(selectWorkspaceScriptEntries.select({ scripts: legacy } as never, WS)).toEqual([]);
    const legacyList = scriptsReducer(legacy, setScriptsData(WS, [active]));
    expect(selectWorkspaceScriptEntries.select({ scripts: legacyList } as never, WS)).toEqual([
      active,
    ]);
    expect(selectAllWorkspaceScriptEntries.select(root, WS)).toEqual([]);
    expect(scripts.byWorkspaceId[WS].outputBuffers[active.id].chunks[0].text).toBe(
      'retained output',
    );
    expect(terminals.workspaces[WS].selectedScriptId).toBe(active.id);
    expect(terminals.workspaces[WS].isOpen).toBe(true);
    scripts = scriptsReducer(
      scripts,
      setActiveScriptsData(WS, [{ ...archived, archivedAt: undefined }]),
    );
    expect(selectWorkspaceScriptEntries.select({ scripts } as never, WS)).toHaveLength(1);
    expect(scripts.byWorkspaceId[WS].outputBuffers[active.id].chunks).toHaveLength(1);
    const remove = removeScript(WS, active.id);
    scripts = scriptsReducer(scripts, remove);
    terminals = terminalsReducer(terminals, remove);
    expect(terminals.workspaces[WS].selectedScriptId).toBeNull();
    expect(selectAllWorkspaceScriptEntries.select({ scripts } as never, WS)).toEqual([]);
  });
  it('preserves records and isolates list errors by workspace', () => {
    const script = makeScriptEntry();
    let state = scriptsReducer(undefined, setScriptsData(WS, [script]));
    state = scriptsReducer(state, setScriptListState(WS, true, undefined, true));
    state = scriptsReducer(state, setScriptListState(WS, false, 'offline'));
    state = scriptsReducer(state, setScriptListState('other', true));
    expect(state.byWorkspaceId[WS]).toMatchObject({
      loadError: 'offline',
      loading: false,
      lifecycleSupported: true,
    });
    expect(state.byWorkspaceId[WS].scripts[script.id]).toEqual(script);
    expect(state.byWorkspaceId.other).toMatchObject({ loading: true, loadError: undefined });
  });
});

describe('authoritative script changes', () => {
  it('archives without clearing selected output, then replaces every optional on restore', () => {
    const active = makeScriptEntry(
      { cwd: 'old', purpose: 'oneOff' },
      makeRuntime({ status: 'running', pid: 44 }),
    );
    let scripts = scriptsReducer(undefined, setScriptsData(WS, [active]));
    let terminals = terminalsReducer(undefined, selectScript(WS, active.id));
    terminals = terminalsReducer(terminals, openTerminalOverlay(WS));
    scripts = scriptsReducer(scripts, appendScriptOutput(WS, active.id, makeChunk(0, 'result')));
    const archived = {
      ...active,
      archivedAt: 'now',
      lastRun: { outcome: 'failed' as const, stoppedAt: 'now' },
      runtime: makeRuntime({ status: 'exited', exitCode: 1 }),
    };
    const event = scriptSnapshotReceived(WS, archived);
    scripts = scriptsReducer(scripts, event);
    terminals = terminalsReducer(terminals, event);
    expect(selectScriptEntries.select({ scripts } as never, WS)).toEqual([]);
    expect(terminals.workspaces[WS].selectedScriptId).toBe(active.id);
    expect(terminals.workspaces[WS].isOpen).toBe(true);
    expect(scripts.byWorkspaceId[WS].outputBuffers[active.id].chunks[0].text).toBe('result');
    const replacement = makeScriptEntry({ purpose: 'saved' }, makeRuntime({ status: 'starting' }));
    scripts = scriptsReducer(scripts, scriptSnapshotReceived(WS, replacement));
    expect(selectScriptEntries.select({ scripts } as never, WS)).toEqual([replacement]);
    expect(scripts.byWorkspaceId[WS].scripts[active.id]).toEqual(replacement);
  });

  it('records unknown runtime and deletion only for pending reads and clears journals on invalidation', () => {
    let state = scriptsReducer(undefined, scriptReadStarted(WS, 'first'));
    state = scriptsReducer(
      state,
      updateRuntimeState(WS, 'missing', { status: 'exited', restartCount: 0 }, true),
    );
    state = scriptsReducer(state, removeScript(WS, 'removed'));
    expect(state.byWorkspaceId[WS].scripts).toEqual({});
    expect(
      getItems(state.byWorkspaceId[WS].pendingReads!.first).map((change) => change.kind),
    ).toEqual(['runtime', 'removed']);
    state = scriptsReducer(state, scriptReadFinished(WS, 'first'));
    expect(state.byWorkspaceId[WS].pendingReads).toEqual({});
    state = scriptsReducer(state, scriptReadStarted(WS, 'second'));
    state = scriptsReducer(state, workspaceUnmounted(WS));
    expect(state.byWorkspaceId[WS].pendingReads).toEqual({});
    state = scriptsReducer(state, scriptReadStarted(WS, 'third'));
    state = scriptsReducer(state, backendReconnected());
    expect(state.byWorkspaceId[WS].pendingReads).toEqual({});
  });

  it('replays accepted reads only into older requests', () => {
    let state = scriptsReducer(undefined, scriptReadStarted(WS, 'older'));
    state = scriptsReducer(state, scriptReadStarted(WS, 'accepted'));
    state = scriptsReducer(state, scriptReadStarted(WS, 'newer'));
    const script = makeScriptEntry();
    state = scriptsReducer(state, scriptReadReconciled(WS, 'accepted', [script]));
    expect(getItems(state.byWorkspaceId[WS].pendingReads!.older)).toEqual([
      { kind: 'read', script, sequence: '0' },
    ]);
    expect(getItems(state.byWorkspaceId[WS].pendingReads!.newer)).toEqual([]);
    expect(getItems(state.byWorkspaceId[WS].pendingReads!.accepted)).toEqual([]);
  });
});
