import { remoteWorkspaceRows, type RemoteRow } from './remote-workspace-data';
import { readWorkspacePreferences, remoteWorkspaceUnread } from './remote-workspace-preferences';
import {
  selectBackendConnections,
  selectCurrentConnectionId,
  selectPrincipalSnapshot,
  openConnectionRequested,
  store,
} from './sdk/state';
import { initialBenchSectionsState } from './sdk/preferences';
import { selectHomePersistenceScope } from './sdk/home';

// A view can only request a remote row it has actually been offered. Never expose
// connection IDs, agent IDs, preview text or repository paths to the frame.
export function remoteDirectory(changed: () => void) {
  const source = remoteWorkspaceRows(
    selectBackendConnections(),
    selectCurrentConnectionId(),
    selectHomePersistenceScope(),
  );
  let targets = new Map<string, RemoteRow>();
  const stop = source.rows.subscribe((rows) => {
    const previous = new Map(
      [...targets].map(([id, row]) => [JSON.stringify([row.connection, row.id]), id]),
    );
    targets = new Map(
      rows
        .slice(0, 2000)
        .map((row) => [
          previous.get(JSON.stringify([row.connection, row.id])) ?? crypto.randomUUID(),
          row,
        ]),
    );
    changed();
  });
  return {
    stop,
    list() {
      const principal = selectPrincipalSnapshot.select(store.state)?.principal.id;
      if (!principal) return [];
      const prefs =
        readWorkspacePreferences('bench.sections:' + principal) ?? initialBenchSectionsState;
      return [...targets].map(([id, row]) => ({
        id,
        host: row.host.slice(0, 200),
        title: row.title.slice(0, 500),
        label: row.label?.slice(0, 200) ?? '',
        pinned: row.pinned,
        unread: remoteWorkspaceUnread(row, prefs),
      }));
    },
    target(id: string) {
      return targets.get(id);
    },
    async open(row: RemoteRow) {
      if (
        ![...targets.values()].some(
          (current) =>
            current.id === row.id &&
            current.connection === row.connection &&
            current.title === row.title &&
            current.host === row.host,
        )
      )
        return false;
      const result = await store.dispatch(
        openConnectionRequested(row.connection, undefined, undefined, row.id),
      );
      return result.status === 'opened';
    },
  };
}
