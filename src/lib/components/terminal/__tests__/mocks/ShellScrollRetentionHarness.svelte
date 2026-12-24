<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { call, delay, put, takeEvery, type SagaGenerator } from 'typed-redux-saga';
  import ScriptOutputViewer from '../../ScriptOutputViewer.svelte';
  import MachineRunOutput from '$features/scripts/components/MachineRunOutput.svelte';
  import Terminal from '../../Terminal.svelte';
  import { clearShellScrollCacheForTests } from '../../shell-scroll-cache';
  import { terminalManager } from '$features/terminal/terminal-manager.svelte';
  import { appClient, type TerminalsClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    appendScriptOutput,
    scriptOutputRequested,
    scriptOutputSnapshotReceived,
    setScriptsData,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
  import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
  import type { ScriptMachineRun } from '$features/scripts/types';

  let {
    mode = 'script',
    mounted = true,
  }: {
    mode?: 'script' | 'machine-run' | 'terminal';
    mounted?: boolean;
  } = $props();

  const workspaceId = WorkspaceId('ws-scroll-ct');
  const scriptId = 'script-scroll-ct';
  const terminalId = 'term-scroll-ct';
  const remoteAgentId = 'agent-scroll-ct';

  let machineRun: ScriptMachineRun = $state({
    remoteAgentId,
    nodeId: 'node-remote',
    runtime: { status: 'running', restartCount: 0, startedAt: '2026-12-24T10:00:00Z' },
  });

  const baseLines =
    Array.from({ length: 180 }, (_, i) => `Line ${String(i + 1).padStart(3, '0')} output`).join(
      '\n',
    ) + '\n';
  let scriptSnapshotText = baseLines;
  let machineRunText = baseLines;
  let scriptRunId = 'run-1';
  let terminalBuffer = baseLines.replace(/\n/g, '\r\n');
  let terminalDataListeners = new Set<(event: { chunk: string }) => void>();
  let originalTerminalsClient: TerminalsClient | null = null;
  let ready = $state(false);
  let stopOutputSaga: (() => void) | null = null;

  function makeWorkspace(id: WorkspaceId): Workspace {
    const now = '2026-12-24T10:00:00Z';
    return {
      id,
      title: 'Scroll CT Workspace',
      path: `/workspaces/${id}`,
      worktreePath: `/workspaces/${id}`,
      branch: 'main',
      baseRef: 'main',
      status: WorkspaceStatus.Active,
      createdAt: now,
      updatedAt: now,
      initialPrompt: 'Scroll CT',
      changesets: [],
      timeline: [],
      conversationInfo: [],
    } as Workspace;
  }

  onMount(() => {
    clearShellScrollCacheForTests();
    store.init();
    store.dispatch(backendReconnected());
    admitLegacyPrincipal('owner');
    store.dispatch(setWorkspaceEntity(makeWorkspace(workspaceId), { detailRead: true }));
    store.dispatch(
      setScriptsData(workspaceId, [
        {
          id: scriptId,
          workspaceId,
          name: 'Dev Server',
          command: 'pnpm dev',
          mode: 'service',
          source: 'user',
          createdAt: '2026-12-24T10:00:00Z',
          runtime: {
            status: 'running',
            restartCount: 0,
            startedAt: '2026-12-24T10:00:00Z',
          },
          machineRuns: [machineRun],
        },
      ]),
    );

    originalTerminalsClient = appClient.terminals;
    const fakeTerminals: TerminalsClient = {
      list: async () => ({
        terminals: [{ id: terminalId, name: 'zsh', isConnected: true, isExecuting: true }],
        daemonBootId: 'boot-ct',
      }),
      create: async () => ({ success: true, id: terminalId }),
      write: async () => ({ success: true }),
      resize: async () => ({ success: true }),
      kill: async () => ({ success: true }),
      getBuffer: async () => terminalBuffer,
      output: async () => terminalBuffer,
      subscribeEvents: (_id, handlers, _wsId, opts) => {
        const cursor = opts?.cursor;
        if (cursor && cursor.next === undefined) {
          cursor.bootId = 'boot-ct';
          cursor.next = BigInt(terminalBuffer.length);
          handlers.onData?.({ terminalId, chunk: terminalBuffer });
        } else if (cursor && typeof cursor.next === 'bigint') {
          const offset = Number(cursor.next);
          if (offset < terminalBuffer.length) {
            const delta = terminalBuffer.slice(offset);
            cursor.next = BigInt(terminalBuffer.length);
            handlers.onData?.({ terminalId, chunk: delta });
          }
        }
        const listener = (event: { chunk: string }) => {
          if (cursor && typeof cursor.next === 'bigint') {
            cursor.next += BigInt(event.chunk.length);
          }
          handlers.onData?.({ terminalId, chunk: event.chunk });
        };
        terminalDataListeners.add(listener);
        return () => {
          terminalDataListeners.delete(listener);
        };
      },
      subscribe: () => () => {},
    };
    (appClient as unknown as { terminals: TerminalsClient }).terminals = fakeTerminals;

    (window as unknown as Record<string, unknown>).__shellScrollTest = {
      appendScriptLines(lines: string) {
        const start = scriptSnapshotText.length;
        scriptSnapshotText += lines;
        const end = scriptSnapshotText.length;
        store.dispatch(
          appendScriptOutput(workspaceId, scriptId, {
            text: lines,
            data: btoa(lines),
            timestamp: new Date().toISOString(),
            position: { runId: scriptRunId, bootId: 'boot-ct', start, end },
          }),
        );
      },
      appendMachineRunLines(lines: string) {
        machineRunText += lines;
        const retained = store.state.scripts.byWorkspaceId[workspaceId]?.retainedOutputs ?? {};
        for (const [viewerId, entry] of Object.entries(retained)) {
          if (entry.scriptId === scriptId) {
            store.dispatch(
              scriptOutputSnapshotReceived(workspaceId, scriptId, viewerId, machineRunText),
            );
          }
        }
      },
      appendTerminalLines(lines: string) {
        const normalized = lines.replace(/\n/g, '\r\n');
        terminalBuffer += normalized;
        for (const listener of terminalDataListeners) {
          listener({ chunk: normalized });
        }
      },
      getTerminalState() {
        const managed = (
          terminalManager as unknown as {
            terminals: Map<
              string,
              { adapter: { xterm: { buffer: { active: { viewportY: number; baseY: number } } } } }
            >;
          }
        ).terminals.get(terminalId);
        const active = managed?.adapter?.xterm?.buffer?.active;
        return active ? { viewportY: active.viewportY, baseY: active.baseY } : null;
      },
      scrollTerminalToLine(line: number) {
        const managed = (
          terminalManager as unknown as {
            terminals: Map<string, { adapter: { xterm: { scrollToLine(n: number): void } } }>;
          }
        ).terminals.get(terminalId);
        managed?.adapter?.xterm?.scrollToLine(line);
      },
    };

    stopOutputSaga = store.runSaga(function* (): SagaGenerator<void> {
      yield* takeEvery(scriptOutputRequested, handleOutputRequest);
    });
    ready = true;
  });

  function* handleOutputRequest(
    action: ReturnType<typeof scriptOutputRequested>,
  ): SagaGenerator<void> {
    const [wsId, reqScriptId, viewerId, reqRemoteAgentId] = action.payload;
    if (wsId !== workspaceId || reqScriptId !== scriptId) return;
    yield* delay(25);
    const current = store.state.scripts.byWorkspaceId[workspaceId]?.retainedOutputs?.[viewerId];
    if (!current || current.status !== 'loading') return;
    if (reqRemoteAgentId) {
      yield* put(scriptOutputSnapshotReceived(workspaceId, scriptId, viewerId, machineRunText));
      return;
    }
    const snapshot = scriptSnapshotText;
    const buffer = store.state.scripts.byWorkspaceId[workspaceId]?.outputBuffers?.[scriptId];
    const liveOffset = (buffer?.dropped ?? 0) + (buffer?.chunks.length ?? 0);
    const lineCount = snapshot.split('\n').length;
    yield* call(() => Promise.resolve());
    yield* put(
      scriptOutputSnapshotReceived(
        workspaceId,
        scriptId,
        viewerId,
        `[${lineCount} lines]\n${snapshot}`,
        {
          liveOffset,
          streamEpoch: 0,
          data: btoa(snapshot),
          cursor: {
            runId: scriptRunId,
            bootId: 'boot-ct',
            start: 0,
            end: snapshot.length,
            logStart: 0,
          },
        },
      ),
    );
  }

  onDestroy(() => {
    stopOutputSaga?.();
    stopOutputSaga = null;
    terminalManager.disposeTerminal(terminalId, workspaceId);
    if (originalTerminalsClient) {
      (appClient as unknown as { terminals: TerminalsClient }).terminals = originalTerminalsClient;
    }
    clearShellScrollCacheForTests();
    if (typeof window !== 'undefined') {
      delete (window as unknown as Record<string, unknown>).__shellScrollTest;
    }
  });
</script>

<div
  class="flex flex-col bg-background text-foreground"
  data-shell-scroll-harness
  data-ready={ready}
  style="width: 780px; height: 180px;"
>
  {#if ready && mounted}
    {#if mode === 'script'}
      <ScriptOutputViewer {workspaceId} {scriptId} class="h-full" />
    {:else if mode === 'machine-run'}
      <MachineRunOutput {workspaceId} {scriptId} run={machineRun} class="h-full flex-1" />
    {:else}
      <Terminal {workspaceId} {terminalId} class="h-full" />
    {/if}
  {/if}
</div>
