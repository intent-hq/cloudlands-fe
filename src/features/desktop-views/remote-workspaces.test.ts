import { it, expect, vi } from 'vitest';
import { writable } from 'svelte/store';
import { remoteDirectory } from './remote-workspaces';

const dispatch = vi.fn(async () => ({ status: 'opened' }));
const row = {
  connection: 'private-id',
  id: 'workspace-id',
  host: 'Lab',
  title: 'Example',
  label: 'Project',
  pinned: true,
  preview: 'private preview',
  repository: 'private repo',
};
const rows = writable([row]);
vi.mock('../../views/intent-bench/bench-remote', () => ({ remoteBenchRows: () => ({ rows }) }));
vi.mock('../../views/intent-bench/bench-personal', () => ({ readPersonal: () => ({}) }));
vi.mock('../../views/intent-bench/bench-inbox', () => ({ remoteInbox: () => [] }));
vi.mock('./sdk/preferences', () => ({ initialBenchSectionsState: {} }));
vi.mock('./sdk/home', () => ({ selectHomePersistenceScope: vi.fn() }));
vi.mock('./sdk/state', () => ({
  selectBackendConnections: vi.fn(),
  selectCurrentConnectionId: vi.fn(),
  selectPrincipalSnapshot: { select: () => ({ principal: { id: 'owner' } }) },
  openConnectionRequested: (...args: unknown[]) => args,
  store: {
    get dispatch() {
      return dispatch;
    },
    state: {},
  },
}));
it('keeps connection data private and checks the confirmed target against the latest list', async () => {
  const directory = remoteDirectory(vi.fn());
  try {
    const [visible] = directory.list();
    expect(visible).toEqual({
      id: expect.any(String),
      host: 'Lab',
      title: 'Example',
      label: 'Project',
      pinned: true,
      unread: false,
    });
    expect(directory.target(row.id)).toBeUndefined();
    const selected = directory.target(visible.id)!;
    expect(await directory.open(selected)).toBe(true);
    expect(dispatch).toHaveBeenCalledWith([row.connection, undefined, undefined, row.id]);
    rows.set([{ ...row, connection: 'other' }]);
    expect(directory.target(visible.id)).toBeUndefined();
    expect(await directory.open(selected)).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally {
    directory.stop();
  }
});
