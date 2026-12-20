import { m } from '$shared/paraglide/messages.js';
import { derived } from 'svelte/store';
import type { Readable } from 'svelte/store';
import {
  type ConnectionRecord,
  type BenchWorkspace as Ref,
} from '$features/desktop-views/sdk/contracts';
import {
  store,
  benchWorkspacesRequested,
  isPinnedWorkspaceLabel,
} from '$features/desktop-views/sdk/state';
import { formatConnectionLabel } from '$features/desktop-views/sdk/platform';

export type RemoteRow = Ref & {
  connection: string;
  host: string;
  pinned: boolean;
  unread: never[];
};

export function remoteWorkspaceRows(
  backends: Readable<ConnectionRecord[]>,
  source: Readable<string>,
  scope: Readable<string | null>,
) {
  const reads = new Map<string, Promise<Ref[]>>();
  let owner: string | null = null;
  let sourceId = '';
  const groups = new Map<string, RemoteRow[]>();
  const rows = derived(
    [backends, source, scope],
    ([connections, current, key], set: (rows: RemoteRow[]) => void) => {
      if (owner !== key || current !== sourceId) {
        sourceId = current;
        groups.clear();
        reads.clear();
        owner = key;
      }
      if (!current || !key) return set([]);
      let live = true;
      const hosts = connections.filter((c) => c.id !== current);
      for (const id of reads.keys()) if (!hosts.some((host) => host.id === id)) reads.delete(id);
      const failures = new Map<string, string>();
      // Connection status updates can arrive faster than workspace replies.
      // Keep the last successful rows for hosts still in this account.
      for (const id of groups.keys()) if (!hosts.some((host) => host.id === id)) groups.delete(id);
      set(hosts.flatMap((h) => groups.get(h.id) ?? []));
      const pending = new Set<string>();
      function refresh(failedOnly = false) {
        for (const host of hosts) {
          if (pending.has(host.id) || (failedOnly && !failures.has(host.id))) continue;
          pending.add(host.id);
          let read = reads.get(host.id);
          if (!read) {
            // First paint needs only workspace.list. Enrich recency on the
            // next poll while the existing groups remain interactive.
            read = store.dispatch(benchWorkspacesRequested(host.id, !groups.has(host.id)));
            reads.set(host.id, read);
          }
          void read
            .then((rows) => {
              if (!live || reads.get(host.id) !== read) return;
              failures.delete(host.id);
              const label = host.isLocal ? m.bench_local() : formatConnectionLabel(host);
              groups.set(
                host.id,
                rows.map((row) => ({
                  ...row,
                  connection: host.id,
                  host: label,
                  pinned: isPinnedWorkspaceLabel(row.label),
                  unread: [],
                })),
              );
              set(hosts.flatMap((h) => groups.get(h.id) ?? []));
            })
            .catch(() => {
              if (reads.get(host.id) !== read) return;
              reads.delete(host.id);
              if (!live) return;
              groups.delete(host.id);
              failures.set(host.id, host.isLocal ? m.bench_local() : formatConnectionLabel(host));
              set(hosts.flatMap((h) => groups.get(h.id) ?? []));
            })
            .finally(() => pending.delete(host.id));
        }
      }
      refresh();
      let missedPoll = false;
      const poll = () => {
        missedPoll = document.hidden;
        if (missedPoll) return;
        for (const id of groups.keys()) if (!pending.has(id)) reads.delete(id);
        refresh();
      };
      const resume = () => {
        if (document.hidden) return;
        if (missedPoll) poll();
        else if (failures.size) refresh(true);
      };
      document.addEventListener('visibilitychange', resume);
      window.addEventListener('online', resume);
      const timer = setInterval(poll, 60000);
      return () => {
        live = false;
        document.removeEventListener('visibilitychange', resume);
        window.removeEventListener('online', resume);
        clearInterval(timer);
      };
    },
  );
  return { rows };
}
