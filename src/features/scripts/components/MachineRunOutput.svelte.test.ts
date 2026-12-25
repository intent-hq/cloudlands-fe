/**
 * @vitest-environment jsdom
 *
 * A machine run publishes no output events, so its viewer reads
 * `script.output { remoteAgentId }` itself: on open and on each run change,
 * and every few seconds while the run is live, one read at a time.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearShellScrollCacheForTests } from '$lib/components/terminal/shell-scroll-cache';
import { store } from '$store/renderer/store';
import {
  scriptOutputSnapshotReceived,
  setScriptsData,
} from '$store/renderer/slices/scripts/scripts-slice';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import type { ScriptMachineRun } from '../types';
import MachineRunOutput from './MachineRunOutput.svelte';

const WS = 'ws-machine-output';
const ID = 'dev';

const running: ScriptMachineRun = {
  remoteAgentId: 'agent-remote',
  nodeId: 'node-mac',
  runtime: { status: 'running', restartCount: 0, startedAt: '2026-11-03T08:00:00Z' },
};

function requests(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls
    .map(([action]) => action as { type: string; payload: unknown[] })
    .filter((action) => action.type === 'scripts/outputRequested');
}

function viewerId(): string {
  return Object.keys(store.state.scripts.byWorkspaceId[WS]?.retainedOutputs ?? {})[0];
}

beforeEach(() => {
  clearShellScrollCacheForTests();
  store.init();
  store.dispatch(backendReconnected());
  store.dispatch(
    setScriptsData(WS, [
      {
        id: ID,
        workspaceId: WS,
        name: 'dev',
        command: 'pnpm dev',
        mode: 'service',
        source: 'user',
        createdAt: '2026-11-03T00:00:00Z',
        runtime: { status: 'idle', restartCount: 0 },
        machineRuns: [running],
      },
    ]),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MachineRunOutput', () => {
  it("reads the remote agent's run and shows it as plain text", async () => {
    const spy = vi.spyOn(store, 'dispatch');
    const { container } = render(MachineRunOutput, {
      workspaceId: WS,
      scriptId: ID,
      run: running,
    });
    expect(
      requests(spy).map((action) => [action.payload[0], action.payload[1], action.payload[3]]),
    ).toEqual([[WS, ID, 'agent-remote']]);

    store.dispatch(
      scriptOutputSnapshotReceived(WS, ID, viewerId(), '\x1b[32mready\x1b[0m\nlistening'),
    );
    await vi.waitFor(() =>
      expect(container.querySelector('pre')?.textContent).toBe('ready\nlistening'),
    );
  });

  it('re-reads while live without overlapping reads, and releases its read on close', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(store, 'dispatch');
    const view = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: running });
    expect(requests(spy)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests(spy)).toHaveLength(1);

    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'first'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests(spy)).toHaveLength(2);
    expect(view.container.querySelector('pre')?.textContent).toBe('first');

    view.unmount();
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scripts/outputReleased',
        payload: [WS, ID, expect.any(String)],
      }),
    );
  });

  it('stops polling once the run has stopped', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(store, 'dispatch');
    const stopped = {
      ...running,
      runtime: { status: 'exited' as const, exitCode: 0, restartCount: 0 },
    };
    render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: stopped });
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'done'));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(requests(spy)).toHaveLength(1);
  });

  it('re-reads when the run changes even while an earlier read is still pending', async () => {
    const spy = vi.spyOn(store, 'dispatch');
    const starting = { ...running, runtime: { status: 'starting' as const, restartCount: 0 } };
    const view = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: starting });
    expect(requests(spy)).toHaveLength(1);
    await view.rerender({ run: running });
    expect(requests(spy)).toHaveLength(2);
  });

  it('retries a read the saga discarded instead of staying on loading', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(store, 'dispatch');
    const stopped = {
      ...running,
      runtime: { status: 'exited' as const, exitCode: 0, restartCount: 0 },
    };
    render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: stopped });
    expect(requests(spy)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(requests(spy)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(requests(spy).length).toBeGreaterThanOrEqual(2);
  });

  it('follows the end by default and preserves a scrolled-up position across unmount and remount', async () => {
    function configureScrollMetrics(el: HTMLElement, scrollHeight: number, clientHeight = 200) {
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
      Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
    }

    const first = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: running });
    const scroller1 = first.container.querySelector<HTMLElement>('[data-machine-run-output]')!;
    configureScrollMetrics(scroller1, 1000);
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'line 1\nline 2'));
    await vi.waitFor(() => expect(scroller1.scrollTop).toBe(1000));

    // New polled output while at the end continues to follow.
    configureScrollMetrics(scroller1, 1400);
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'line 1\nline 2\nline 3'));
    await vi.waitFor(() => expect(scroller1.scrollTop).toBe(1400));

    // Scroll up, unmount (workspace switch), and remount: returns to 260 instead of 0 or bottom.
    scroller1.scrollTop = 260;
    await fireEvent.scroll(scroller1);
    first.unmount();

    const second = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: running });
    const scroller2 = second.container.querySelector<HTMLElement>('[data-machine-run-output]')!;
    configureScrollMetrics(scroller2, 1600);
    store.dispatch(
      scriptOutputSnapshotReceived(WS, ID, viewerId(), 'line 1\nline 2\nline 3\nline 4'),
    );
    await vi.waitFor(() => expect(scroller2.scrollTop).toBe(260));
    second.unmount();

    // A new run resets to following the bottom.
    const nextRun: ScriptMachineRun = {
      ...running,
      runtime: { ...running.runtime, startedAt: '2026-11-03T09:00:00Z' },
    };
    const third = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: nextRun });
    const scroller3 = third.container.querySelector<HTMLElement>('[data-machine-run-output]')!;
    configureScrollMetrics(scroller3, 900);
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'fresh run output'));
    await vi.waitFor(() => expect(scroller3.scrollTop).toBe(900));
    third.unmount();
  });

  it('re-applies bottom scroll and keeps tracking scroll when a restarted run emits identical output', async () => {
    function configureScrollMetrics(el: HTMLElement, scrollHeight: number, clientHeight = 200) {
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
      Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
    }

    const view = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: running });
    const scroller = view.container.querySelector<HTMLElement>('[data-machine-run-output]')!;
    configureScrollMetrics(scroller, 1000);
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'identical output'));
    await vi.waitFor(() => expect(scroller.scrollTop).toBe(1000));

    // Scroll up in run 1.
    scroller.scrollTop = 200;
    await fireEvent.scroll(scroller);

    // Restart run in-place (new startedAt), returning the exact same output text.
    const restarted: ScriptMachineRun = {
      ...running,
      runtime: { ...running.runtime, startedAt: '2026-11-03T10:00:00Z' },
    };
    await view.rerender({ run: restarted });
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'identical output'));
    await vi.waitFor(() => expect(scroller.scrollTop).toBe(1000));

    // Scroll up in run 2, unmount, and remount: run 2's scroll position must be tracked and restored.
    scroller.scrollTop = 340;
    await fireEvent.scroll(scroller);
    view.unmount();

    const remounted = render(MachineRunOutput, { workspaceId: WS, scriptId: ID, run: restarted });
    const scroller2 = remounted.container.querySelector<HTMLElement>('[data-machine-run-output]')!;
    configureScrollMetrics(scroller2, 1000);
    store.dispatch(scriptOutputSnapshotReceived(WS, ID, viewerId(), 'identical output'));
    await vi.waitFor(() => expect(scroller2.scrollTop).toBe(340));
    remounted.unmount();
  });
});
