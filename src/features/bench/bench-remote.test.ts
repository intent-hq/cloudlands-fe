// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import type { ConnectionRecord } from '$shared/types/connections';
import type { BenchWorkspace } from '$shared/types/bench';
import type { benchWorkspacesRequested } from '$store/renderer/slices/connections/connections-slice';
import { remoteBenchRows } from './bench-remote';

const dispatch = vi.hoisted(() => vi.fn());
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch,
  }),
);
vi.mock('$lib/utils/connection-label', () => ({
  formatConnectionLabel: (host: ConnectionRecord) => host.id,
}));

it('keeps healthy hosts visible, coalesces slow reads and drops results from an old account', async () => {
  vi.useFakeTimers();
  const requests: ReturnType<typeof benchWorkspacesRequested>[] = [];
  dispatch.mockImplementation((action) => requests.push(action));
  const hosts = writable(['a', 'b'].map((id) => ({ id }) as ConnectionRecord));
  const scope = writable<string | null>('one');
  const remote = remoteBenchRows(hosts, writable('local'), scope);
  const snapshots: string[][] = [];
  const stop = remote.rows.subscribe((rows) => snapshots.push(rows.map((row) => row.id)));
  const result = (id: string) => [{ id } as BenchWorkspace];
  try {
    requests[0].success(result('healthy'));
    requests[1].failure(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    const count = snapshots.length;
    remote.reconnect();
    remote.reconnect();
    expect(snapshots).toHaveLength(count);
    expect(requests.map((action) => action.payload[0])).toEqual(['a', 'b', 'b']);
    requests[2].success(result('back'));
    await vi.advanceTimersByTimeAsync(120000);
    expect(requests).toHaveLength(5);
    expect(snapshots.at(-1)).toEqual(['healthy', 'back']);
    scope.set('two');
    expect(snapshots.at(-1)).toEqual([]);
    requests[3].success(result('private'));
    requests[4].failure(new Error('expired'));
    requests[5].success(result('new'));
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots.at(-1)).toEqual(['new']);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('refreshes missed polls on return without repeating healthy requests on every focus', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const requests: ReturnType<typeof benchWorkspacesRequested>[] = [];
  dispatch.mockImplementation((action) => requests.push(action));
  const hosts = writable([{ id: 'mac' } as ConnectionRecord]);
  const remote = remoteBenchRows(hosts, writable('local'), writable('account'));
  const stop = remote.rows.subscribe(() => {});
  try {
    requests[0].success([]);
    await vi.advanceTimersByTimeAsync(120000);
    expect(requests).toHaveLength(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(requests).toHaveLength(2);
    requests[1].success([]);
    await vi.advanceTimersByTimeAsync(0);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(requests).toHaveLength(2);
  } finally {
    stop();
    hidden.mockRestore();
    vi.useRealTimers();
  }
});
