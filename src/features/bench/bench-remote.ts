import { derived, writable } from 'svelte/store';
import type { Readable } from 'svelte/store';
import type { ConnectionRecord } from '$shared/types/connections';
import { store } from '$store/renderer/store';
import { benchWorkspacesRequested } from '$store/renderer/slices/connections/connections-slice';
import { formatConnectionLabel } from '$lib/utils/connection-label';
import { m } from '$shared/paraglide/messages.js';

import type { BenchWorkspace as Ref } from '$shared/types/bench';
export type RemoteRow = Ref & { connection: string; host: string; pinned: false; unread: never[] };

export function remoteBenchRows(
  backends: Readable<ConnectionRecord[]>,
  source: Readable<string>,
  scope: Readable<string | null>,
) {
  const unavailable = writable<string[]>([]);
  const retry = writable(0);
  const reads = new Map<string, Promise<Ref[]>>();
  let owner: string | null = null;
  const rows = derived(
    [backends, source, scope, retry],
    ([connections, current, key], set: (rows: RemoteRow[]) => void) => {
      if (owner !== key) {
        reads.clear();
        owner = key;
      }
      unavailable.set([]);
      if (!current || !key) return set([]);
      let live = true;
      const hosts = connections.filter((c) => c.id !== current);
      for (const id of reads.keys()) if (!hosts.some((host) => host.id === id)) reads.delete(id);
      const failures = new Map<string, string>();
      const groups = new Map<string, RemoteRow[]>();
      set([]);
      function refresh() {
        for (const host of hosts) {
          let read = reads.get(host.id);
          if (!read) {
            read = store.dispatch(benchWorkspacesRequested(host.id));
            reads.set(host.id, read);
          }
          void read
            .then((rows) => {
              if (!live) return;
              if (failures.delete(host.id)) unavailable.set([...failures.values()]);
              const label = host.isLocal
                ? m.layout_daemonStatus_localConnection_label()
                : formatConnectionLabel(host);
              groups.set(
                host.id,
                rows.map((row) => ({
                  ...row,
                  connection: host.id,
                  host: label,
                  pinned: false,
                  unread: [],
                })),
              );
              set(hosts.flatMap((h) => groups.get(h.id) ?? []));
            })
            .catch(() => {
              if (reads.get(host.id) === read) reads.delete(host.id);
              if (!live) return;
              groups.delete(host.id);
              failures.set(
                host.id,
                host.isLocal
                  ? m.layout_daemonStatus_localConnection_label()
                  : formatConnectionLabel(host),
              );
              unavailable.set([...failures.values()]);
              set(hosts.flatMap((h) => groups.get(h.id) ?? []));
            });
        }
      }
      refresh();
      const resume = () => {
        if (!document.hidden && failures.size) refresh();
      };
      document.addEventListener('visibilitychange', resume);
      window.addEventListener('online', resume);
      const timer = setInterval(() => {
        if (document.hidden) return;
        for (const id of groups.keys()) reads.delete(id);
        refresh();
      }, 60000);
      return () => {
        live = false;
        document.removeEventListener('visibilitychange', resume);
        window.removeEventListener('online', resume);
        clearInterval(timer);
      };
    },
    [] as RemoteRow[],
  );
  return { rows, unavailable, reconnect: () => retry.update((n) => n + 1) };
}
