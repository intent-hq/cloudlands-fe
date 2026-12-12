import { derived } from 'svelte/store';
import type { Readable } from 'svelte/store';
import type { ConnectionRecord } from '$shared/types/connections';
import { store } from '$store/renderer/store';
import { benchWorkspacesRequested } from '$store/renderer/slices/connections/connections-slice';
import { formatConnectionLabel } from '$lib/utils/connection-label';
import { m } from '$shared/paraglide/messages.js';

import type { BenchWorkspace as Ref } from '$shared/types/bench';
export type RemoteRow = Ref & { connection: string; host: string; pinned: false; unread: never[] };

export function remoteBenchRows(backends: Readable<ConnectionRecord[]>, source: Readable<string>) {
  const reads = new Map<string, Promise<Ref[]>>();
  return derived(
    [backends, source],
    ([connections, current], set: (rows: RemoteRow[]) => void) => {
      if (!current) return set([]);
      let live = true;
      const hosts = connections.filter((c) => c.id !== current);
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
              set(hosts.flatMap((h) => groups.get(h.id) ?? []));
            });
        }
      }
      refresh();
      const timer = setInterval(() => {
        if (document.hidden) return;
        for (const id of groups.keys()) reads.delete(id);
        refresh();
      }, 60000);
      return () => {
        live = false;
        clearInterval(timer);
      };
    },
    [] as RemoteRow[],
  );
}
