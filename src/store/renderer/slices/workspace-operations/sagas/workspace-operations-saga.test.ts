import { store } from '../../../store';
import {
  installMockBackend,
  resetMockBackend,
} from '../../../../../test/mocks/backend-transport.mock';
import { connectionStatusChanged } from '../../daemon-health/daemon-health-slice';
import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { runSaga, stdChannel } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';

vi.mock('$lib/client/live/backend-transport', async () => {
  const mod = await import('../../../../../test/mocks/backend-transport.mock');
  return mod.mockBackendTransportModule;
});

const mocks = vi.hoisted(() => ({
  archive: vi.fn(),
  unarchive: vi.fn(),
  deleteWorkspace: vi.fn(),
  cancelDelete: vi.fn(),
  create: vi.fn(),
  navigate: vi.fn(),
  navigateToRoute: vi.fn(),
  getActiveWorkNames: vi.fn(),
  invoke: vi.fn(),
  notify: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('../../workspace/utils/workspace.client', () => ({
  workspaceClient: {
    archive: mocks.archive,
    unarchive: mocks.unarchive,
    delete: (...args: unknown[]) => mocks.deleteWorkspace(...args.slice(0, 2)),
    cancelDelete: (id: string) => mocks.cancelDelete(id),
    create: mocks.create,
  },
}));
vi.mock('$features/workspace/navigate-away-if-viewing', () => ({
  navigateAwayIfViewing: mocks.navigate,
}));
vi.mock('$lib/utils/navigation.client', async () => {
  const { landingNavigation } =
    await import('$store/renderer/utils/test-helpers/landing-navigation');
  return { navigateToRoute: landingNavigation(mocks.navigateToRoute) };
});
vi.mock('$lib/utils/delete-warning-utils', () => ({
  getActiveWorkNames: mocks.getActiveWorkNames,
}));
vi.mock('$lib/components/patterns/notify', async () => ({
  ...(await vi.importActual('$lib/components/ui/toast/toast-countdown')),
  notify: mocks.notify,
}));
vi.mock('$lib/electron-bridge', () => ({ invoke: mocks.invoke }));

import { m } from '$shared/paraglide/messages.js';
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import type { BulkOperationProposal, WorkspaceCreateProposal } from '$shared/types/proposal';
import type { WorkspaceId } from '$shared/types/branded-ids';
import type { Specialist } from '$lib/constants/specialists';
import { initialState as githubAuthInitialState } from '../../github-auth/github-auth-slice';
import { initialState as proposalLifecycleInitialState } from '../../proposal-lifecycle/proposal-lifecycle-slice';
import { initialState as specialistsInitialState } from '../../specialists/specialists-slice';
import { initialState as workspaceInitializerInitialState } from '../../workspace-initializer/workspace-initializer-slice';
import { openWorkspaceTab } from '../../tab-state/tab-state-slice';
import { removeRecentRepository } from '../../known-repos/known-repos-slice';
import {
  initialState as workspaceInitialState,
  removeWorkspaceEntity,
  replaceWorkspaceList,
  setWorkspaceEntity,
  workspaceReducer,
} from '../../workspace/workspace-slice';
import {
  applyWorkspaceProposal,
  confirmArchiveWorkspace,
  confirmBulkArchive,
  confirmBulkDelete,
  confirmDeleteWorkspace,
  confirmRemoveRepo,
  initialState as operationsInitialState,
  openBulkArchiveConfirm,
  openBulkDeleteConfirm,
  openRemoveRepoConfirm,
  requestArchiveWorkspace,
  requestDeleteWorkspace,
  requestUnarchiveWorkspace,
  workspaceOperationsReducer,
} from '../workspace-operations-slice';
import { TOAST_COUNTDOWN_CLASS } from '$lib/components/patterns/notify';
import {
  WORKSPACE_DELETION_TOMBSTONE_TTL_MS,
  WORKSPACE_OPERATION_UNDO_DURATION_MS,
  workspaceOperationsSaga,
} from './workspace-operations-saga';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const workspace = (id: string, status = WorkspaceStatusEnum.Active): Workspace =>
  ({
    id,
    title: id,
    status,
    archived: status === WorkspaceStatusEnum.Archived,
    repositoryOwner: 'intent-hq',
    repositoryName: 'repo',
  }) as Workspace;

const bulkProposal = (
  operation: BulkOperationProposal['payload']['operation'],
  ids: string[],
  applyToolCallId: string,
): BulkOperationProposal => ({
  kind: 'bulk-op',
  payload: { operation, ids },
  preview: { title: 'Bulk operation' },
  applyToolCallId,
});

const createProposal = (applyToolCallId: string): WorkspaceCreateProposal => ({
  kind: 'workspace-create',
  payload: {
    operation: 'workspace.create',
    params: {
      title: 'New space',
      repositoryPath: '/repo',
      baseRef: 'main',
      initialAgent: { name: 'Coordinator', prompt: 'Original prompt' },
    },
  },
  preview: { title: 'Create workspace' },
  applyToolCallId,
});

const noGuests = { collaboratorCount: 0, openInviteCount: 0 };
const noActiveWork = {
  agentNames: [],
  hookNames: [],
  openPrs: [],
  localChanges: null,
  guests: noGuests,
};
const noArchiveWork = { agentNames: [], hookNames: [], openPrs: [], guests: noGuests };

const localChanges = {
  roots: [
    {
      kind: 'primary' as const,
      path: '/work/repo',
      branch: 'feat/x',
      hasRemoteRefs: true,
      unpushedCount: 2,
      uncommittedCount: 0,
    },
  ],
  hasUnpushedCommits: true,
  hasUncommittedChanges: false,
};

function latestUndo(): (() => void) | undefined {
  const options = mocks.notify.warning.mock.calls.at(-1)?.[1] as
    { action?: { onClick?: () => void } } | undefined;
  return options?.action?.onClick;
}

function harness(seed: Workspace[], bundledSpecialists: Specialist[] = []) {
  const channel = stdChannel();
  let workspaceState = workspaceInitialState;
  for (const item of seed)
    workspaceState = workspaceReducer(workspaceState, setWorkspaceEntity(item));
  const operations = operationsInitialState;
  const proposalLifecycle = proposalLifecycleInitialState;
  const specialists = { ...specialistsInitialState, bundledSpecialists };
  store.dispose();
  store.init(
    withLegacyPrincipal({
      workspace: workspaceState,
      workspaceOperations: operations,
      proposalLifecycle,
      specialists,
      githubAuth: githubAuthInitialState,
      workspaceInitializer: workspaceInitializerInitialState,
    }),
  );
  const dispatch = vi.fn((action) => store.dispatch(action));
  const task = runSaga({ channel, dispatch, getState: () => store.state }, workspaceOperationsSaga);
  const send = (action: Parameters<typeof workspaceOperationsReducer>[1]) => {
    dispatch(action);
    channel.put(action);
  };
  return {
    channel,
    dispatch,
    send,
    task,
    state: () => store.state,
  };
}

describe('workspaceOperationsSaga', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getActiveWorkNames.mockResolvedValue(noActiveWork);
    mocks.navigate.mockResolvedValue(undefined);
  });
  afterEach(() => {
    store.dispose();
    vi.useRealTimers();
  });

  it.each([
    { name: 'instance members only', guests: 0, invites: 0, warns: false },
    { name: 'mixed instance members and workspace guests', guests: 2, invites: 1, warns: true },
    {
      name: 'instance members and pending workspace invitations',
      guests: 0,
      invites: 2,
      warns: true,
    },
  ])('uses the real role-aware preflight for $name', async ({ guests, invites, warns }) => {
    const backend = installMockBackend();
    backend.onRequest('hook.list', () => ({ hooks: [] }));
    backend.onRequest('workspace.localChanges', () => ({
      hasUnpushedCommits: false,
      hasUncommittedChanges: false,
      roots: [],
    }));
    backend.onRequest('workspace.members.list', () => ({
      members: [
        {
          principalId: 'owner',
          role: 'owner',
          hostRole: 'owner',
          login: null,
          displayName: null,
          avatarUrl: null,
          addedAt: '2026-10-01T00:00:00Z',
        },
        {
          principalId: 'instance-member',
          role: 'collaborator',
          hostRole: 'member',
          login: 'shared',
          displayName: null,
          avatarUrl: null,
          addedAt: '2026-10-01T00:00:00Z',
        },
        ...Array.from({ length: guests }, (_, index) => ({
          principalId: `guest-${index}`,
          role: 'collaborator',
          hostRole: 'guest',
          login: 'shared',
          displayName: null,
          avatarUrl: null,
          addedAt: '2026-10-01T00:00:00Z',
        })),
      ],
      guestCount: guests + invites,
      guestLimit: 10,
    }));
    const actual = await vi.importActual<typeof import('$lib/utils/delete-warning-utils')>(
      '$lib/utils/delete-warning-utils',
    );
    mocks.getActiveWorkNames.mockImplementation(actual.getActiveWorkNames);
    mocks.archive.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([{ ...workspace('ws-1'), memberCount: guests + 2, openInviteCount: 0 }]);
    try {
      run.send(requestArchiveWorkspace('ws-1'));
      await vi.waitFor(() => {
        if (warns) expect(run.state().workspaceOperations.showArchiveWarning).toBe(true);
        else expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-1');
      });
      expect(run.state().workspaceOperations.showArchiveWarning).toBe(warns);
      if (warns) {
        expect(run.state().workspaceOperations.guestsForArchive).toEqual({
          collaboratorCount: guests,
          openInviteCount: invites,
        });
        expect(mocks.archive).not.toHaveBeenCalled();
      } else expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-1');
      expect(backend.requests.filter((r) => r.method === 'workspace.members.list')).toEqual([
        {
          method: 'workspace.members.list',
          params: { workspaceId: 'ws-1' },
          options: { timeoutMs: 10000 },
        },
      ]);
    } finally {
      run.task.cancel();
      resetMockBackend();
    }
  });

  it.each(['archive', 'delete'] as const)(
    'stops %s when guest impact is unavailable',
    async (kind) => {
      mocks.getActiveWorkNames.mockResolvedValue(null);
      const run = harness([workspace('ws-1')]);
      run.send(
        kind === 'archive' ? requestArchiveWorkspace('ws-1') : requestDeleteWorkspace('ws-1'),
      );
      await settle();
      expect(mocks.archive).not.toHaveBeenCalled();
      expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
      expect(mocks.notify.error).toHaveBeenCalledOnce();
      run.task.cancel();
    },
  );

  it('discards archive preflight after a connection change without a stale notification', async () => {
    let finish!: (value: typeof noActiveWork) => void;
    mocks.getActiveWorkNames.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const run = harness([workspace('ws-1')]);
    run.send(requestArchiveWorkspace('ws-1'));
    run.send(connectionStatusChanged('disconnected'));
    finish(noActiveWork);
    await settle();
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(mocks.notify.error).not.toHaveBeenCalled();
    expect(run.state().workspaceOperations.showArchiveWarning).toBe(false);
    run.task.cancel();
  });

  it.each(['archive', 'delete'] as const)(
    'closes an unavailable bulk %s preflight without enabling confirmation',
    async (kind) => {
      mocks.getActiveWorkNames.mockResolvedValue(null);
      const run = harness([workspace('ws-1')]);
      run.send(
        kind === 'archive'
          ? openBulkArchiveConfirm({ workspaceIds: ['ws-1'], groupLabel: 'Controlled' })
          : openBulkDeleteConfirm({ workspaceIds: ['ws-1'], groupLabel: 'Controlled' }),
      );
      await settle();
      run.send(kind === 'archive' ? confirmBulkArchive() : confirmBulkDelete());
      await settle();
      expect(mocks.archive).not.toHaveBeenCalled();
      expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
      expect(mocks.notify.error).toHaveBeenCalledOnce();
      run.task.cancel();
    },
  );

  it('uses the exact archive wire call and reports a failed result without updating state', async () => {
    mocks.archive
      .mockResolvedValueOnce({ ok: true, data: workspace('ws-1', WorkspaceStatusEnum.Archived) })
      .mockResolvedValueOnce({ ok: false, error: 'denied' });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(requestArchiveWorkspace('ws-1'));
    await settle();
    run.send(requestArchiveWorkspace('ws-2'));
    await settle();
    expect(mocks.archive.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    // Tab close + navigation are driven by the daemon workspace:updated event
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(
      run.dispatch.mock.calls
        .flat()
        .some((action) => action?.type === 'workspace/bulkUpdateWorkspaceEntities'),
    ).toBe(true);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('computes archive active work for exactly the requested ids and skips archived targets', async () => {
    mocks.getActiveWorkNames.mockImplementation((workspaceId: string) =>
      Promise.resolve(
        workspaceId === 'ws-1'
          ? { ...noActiveWork, agentNames: ['Ada'] }
          : { ...noActiveWork, hookNames: ['pr-watch'] },
      ),
    );
    mocks.archive
      .mockResolvedValueOnce({ ok: true, data: workspace('ws-1', WorkspaceStatusEnum.Archived) })
      .mockRejectedValueOnce(new Error('offline'));
    const run = harness([
      workspace('ws-1'),
      workspace('ws-2'),
      workspace('ws-3', WorkspaceStatusEnum.Archived),
      workspace('outside'),
    ]);
    run.send(
      openBulkArchiveConfirm({
        workspaceIds: ['ws-1', 'missing', 'ws-2', 'ws-3'],
        groupLabel: 'Active',
      }),
    );
    await settle();
    expect(mocks.getActiveWorkNames.mock.calls.map(([id]) => id)).toEqual(['ws-1', 'ws-2', 'ws-3']);
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/bulkActiveWorkComputed',
      payload: [
        { kind: 'archive', agentCount: 1, hookCount: 2, openPrCount: 0, guestCount: 0, token: 1 },
      ],
    });

    run.send(confirmBulkArchive());
    await settle();
    expect(mocks.archive.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    expect(mocks.notify.warning).toHaveBeenCalledTimes(1);
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('deduplicates an already-applied bulk proposal by its lifecycle id', async () => {
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-1', WorkspaceStatusEnum.Archived),
    });
    const proposal: BulkOperationProposal = {
      kind: 'bulk-op',
      payload: { operation: 'workspace.bulkArchive', ids: ['ws-1'] },
      preview: { title: 'Bulk operation' },
      applyToolCallId: 'tc-bulk-1',
    };
    const run = harness([workspace('ws-1')]);
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(mocks.archive).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('schedules the daemon delete immediately and keeps the tombstone so stale refetches cannot resurrect the workspace', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(50);
    // The delete RPC goes on the wire IMMEDIATELY with the daemon-owned grace window
    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    expect(run.state().workspace.pendingDeletions['ws-1']).toBe(true);

    // Undo window elapses: the daemon commits on its own — no second RPC
    await vi.advanceTimersByTimeAsync(WORKSPACE_OPERATION_UNDO_DURATION_MS);
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(1);
    // Tombstone must survive the commit deadline for the grace window
    expect(run.state().workspace.pendingDeletions['ws-1']).toBe(true);

    // Stale responses computed before the daemon committed the delete land now
    run.send(setWorkspaceEntity(workspace('ws-1')));
    run.send(replaceWorkspaceList([workspace('ws-1')]));
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();

    // Grace window elapses: tombstone is cleared and state stays clean
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    expect(run.state().workspace.pendingDeletions['ws-1']).toBeUndefined();
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();

    run.task.cancel();
    await run.task.toPromise();
  });

  it('removes the selected workspace entity when deletion is scheduled', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(50);

    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });

    run.task.cancel();
    await run.task.toPromise();
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
  });

  it('preserves other workspace entities when deleting one workspace', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(50);

    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    expect(getItem(run.state().workspace.workspaces, 'ws-2')).toMatchObject({ id: 'ws-2' });

    run.task.cancel();
    await run.task.toPromise();
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
  });

  it('leaves the daemon-owned commit alone when the root is cancelled mid-window', async () => {
    vi.useFakeTimers();
    mocks.navigate.mockResolvedValue(undefined);
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
    // No extra wire call on teardown — the daemon owns the commit
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(1);
    expect(mocks.cancelDelete).not.toHaveBeenCalled();
    // Drain the detached tombstone-grace timer so it cannot bleed across tests
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    expect(run.state().workspace.pendingDeletions['ws-1']).toBeUndefined();
  });

  it('shows the delete warning, confirms it, and restores the workspace when cancelDelete succeeds', async () => {
    mocks.getActiveWorkNames.mockResolvedValue({
      ...noActiveWork,
      agentNames: ['Ada'],
      hookNames: ['ci-watch'],
    });
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    mocks.cancelDelete.mockResolvedValue({ ok: true, data: { cancelled: true } });
    // ws-1 is on screen, so delete closes its tab
    mocks.navigate.mockResolvedValue(true);
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    // Single-workspace gating is the only path that asks for local changes
    expect(mocks.getActiveWorkNames).toHaveBeenCalledExactlyOnceWith('ws-1', {
      includeLocalChanges: true,
    });
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/openDeleteWarning',
      payload: [
        {
          workspaceId: 'ws-1',
          agentNames: ['Ada'],
          hookNames: ['ci-watch'],
          openPrs: [],
          localChanges: null,
          guests: noGuests,
        },
      ],
    });

    run.send(confirmDeleteWorkspace());
    await settle();
    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    expect(mocks.notify.warning).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        duration: WORKSPACE_OPERATION_UNDO_DURATION_MS,
        class: expect.stringContaining(TOAST_COUNTDOWN_CLASS),
        style: expect.stringContaining(
          `--toast-countdown-duration: ${WORKSPACE_OPERATION_UNDO_DURATION_MS}ms`,
        ),
      }),
    );
    latestUndo()?.();
    await settle();
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toMatchObject({ id: 'ws-1' });
    expect(run.state().workspace.pendingDeletions['ws-1']).toBeUndefined();
    // Delete closed the tab; Undo reopens and focuses it, like archive Undo
    expect(mocks.navigateToRoute).toHaveBeenCalledExactlyOnceWith('/workspace/ws-1');
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'tabState/openWorkspaceTab',
      payload: ['ws-1'],
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('leaves navigation alone on Undo when the deleted workspace was not on screen', async () => {
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    mocks.cancelDelete.mockResolvedValue({ ok: true, data: { cancelled: true } });
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    latestUndo()?.();
    await settle();
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(getItem(run.state().workspace.workspaces, 'ws-1' as WorkspaceId)).toMatchObject({
      id: 'ws-1',
    });
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
    expect(run.dispatch.mock.calls.flat()).not.toContainEqual(
      expect.objectContaining({ type: 'tabState/openWorkspaceTab' }),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not resurrect the workspace when cancelDelete reports the race-safe cancelled:false', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    mocks.cancelDelete.mockResolvedValue({ ok: true, data: { cancelled: false } });
    mocks.navigate.mockResolvedValue(true);
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(50);
    latestUndo()?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith('ws-1');
    // The daemon already committed: show "could not undo" and stay deleted
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    expect(run.state().workspace.pendingDeletions['ws-1']).toBe(true);
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
    // Drain the detached tombstone-grace timer so it cannot bleed across tests
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    expect(run.state().workspace.pendingDeletions['ws-1']).toBeUndefined();
  });

  it('shows the archive warning for active hooks and archives after confirmation', async () => {
    mocks.getActiveWorkNames.mockResolvedValue({ ...noActiveWork, hookNames: ['pr-watch'] });
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-1', WorkspaceStatusEnum.Archived),
    });
    const run = harness([workspace('ws-1')]);

    run.send(requestArchiveWorkspace('ws-1'));
    await settle();

    expect(mocks.archive).not.toHaveBeenCalled();
    expect(mocks.getActiveWorkNames).toHaveBeenCalledExactlyOnceWith('ws-1', {
      includeLocalChanges: false,
    });
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/openArchiveWarning',
      payload: [
        {
          workspaceId: 'ws-1',
          agentNames: [],
          hookNames: ['pr-watch'],
          openPrs: [],
          guests: noGuests,
        },
      ],
    });

    run.send(confirmArchiveWorkspace());
    await settle();

    expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-1');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('shows the delete and archive warnings when only open PRs exist (zero agents/hooks)', async () => {
    const openPrs = [
      {
        number: 7,
        title: 'feat: add thing',
        url: 'https://github.com/o/r/pull/7',
        status: 'Open' as const,
      },
    ];
    mocks.getActiveWorkNames.mockResolvedValue({ ...noActiveWork, openPrs });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);

    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/openDeleteWarning',
      payload: [{ workspaceId: 'ws-1', ...noActiveWork, openPrs }],
    });

    run.send(requestArchiveWorkspace('ws-2'));
    await settle();
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/openArchiveWarning',
      payload: [{ workspaceId: 'ws-2', ...noArchiveWork, openPrs }],
    });

    run.task.cancel();
    await run.task.toPromise();
  });

  it('warns before delete but archives without a dialog when only local changes exist', async () => {
    mocks.getActiveWorkNames.mockImplementation(
      async (_id: string, options?: { includeLocalChanges?: boolean }) => ({
        ...noActiveWork,
        localChanges: options?.includeLocalChanges ? localChanges : null,
      }),
    );
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-2', WorkspaceStatusEnum.Archived),
    });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);

    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    expect(run.state().workspaceOperations.showDeleteWarning).toBe(true);
    expect(run.state().workspaceOperations.localChangesForDelete).toEqual(localChanges);
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/openDeleteWarning',
      payload: [{ workspaceId: 'ws-1', ...noActiveWork, localChanges }],
    });

    // Archive keeps local changes on disk, so they are not outstanding work.
    run.send(requestArchiveWorkspace('ws-2'));
    await settle();
    expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-2');
    expect(run.state().workspaceOperations.showArchiveWarning).toBe(false);
    expect(run.dispatch.mock.calls.flat().map((action) => action.type)).not.toContain(
      'workspaceOperations/openArchiveWarning',
    );

    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    ['collaborators', { collaboratorCount: 2, openInviteCount: 0 }],
    ['open invites', { collaboratorCount: 0, openInviteCount: 1 }],
  ])(
    'shows the delete and archive warnings when only %s exist (zero agents/hooks/PRs/local changes)',
    async (_label, guests) => {
      mocks.getActiveWorkNames.mockResolvedValue({ ...noActiveWork, guests });
      const run = harness([workspace('ws-1'), workspace('ws-2')]);

      run.send(requestDeleteWorkspace('ws-1'));
      await settle();
      expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
      expect(run.state().workspaceOperations.showDeleteWarning).toBe(true);
      expect(run.state().workspaceOperations.guestsForDelete).toEqual(guests);
      expect(run.dispatch.mock.calls.flat()).toContainEqual({
        type: 'workspaceOperations/openDeleteWarning',
        payload: [{ workspaceId: 'ws-1', ...noActiveWork, guests }],
      });

      run.send(requestArchiveWorkspace('ws-2'));
      await settle();
      expect(mocks.archive).not.toHaveBeenCalled();
      expect(run.state().workspaceOperations.showArchiveWarning).toBe(true);
      expect(run.state().workspaceOperations.guestsForArchive).toEqual(guests);
      expect(run.dispatch.mock.calls.flat()).toContainEqual({
        type: 'workspaceOperations/openArchiveWarning',
        payload: [{ workspaceId: 'ws-2', ...noArchiveWork, guests }],
      });

      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('archives without a warning when the workspace has no guests and no active work', async () => {
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-1', WorkspaceStatusEnum.Archived),
    });
    const run = harness([workspace('ws-1')]);

    run.send(requestArchiveWorkspace('ws-1'));
    await settle();

    expect(run.state().workspaceOperations.showArchiveWarning).toBe(false);
    expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-1');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not warn when the local-changes result reports a clean, fully pushed tree', async () => {
    mocks.getActiveWorkNames.mockResolvedValue({
      ...noActiveWork,
      localChanges: {
        roots: [{ ...localChanges.roots[0], unpushedCount: 0 }],
        hasUnpushedCommits: false,
        hasUncommittedChanges: false,
      },
    });
    mocks.deleteWorkspace.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([workspace('ws-1')]);

    run.send(requestDeleteWorkspace('ws-1'));
    await settle();

    expect(run.state().workspaceOperations.showDeleteWarning).toBe(false);
    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('never asks for local changes in the bulk archive/delete flows', async () => {
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-1', WorkspaceStatusEnum.Archived),
    });
    mocks.deleteWorkspace.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([
      workspace('ws-1'),
      workspace('ws-2'),
      workspace('ws-3', WorkspaceStatusEnum.Archived),
    ]);

    run.send(openBulkArchiveConfirm({ workspaceIds: ['ws-1', 'ws-2'], groupLabel: 'Active' }));
    run.send(confirmBulkArchive());
    await settle();
    run.send(openBulkDeleteConfirm({ workspaceIds: ['ws-3'], groupLabel: 'Archived' }));
    run.send(confirmBulkDelete());
    await settle();

    expect(new Set(mocks.getActiveWorkNames.mock.calls.map(([id]) => id))).toEqual(
      new Set(['ws-1', 'ws-2', 'ws-3']),
    );
    // Bulk paths never pass includeLocalChanges — the RPC is single-workspace only
    for (const call of mocks.getActiveWorkNames.mock.calls) {
      expect(call).toHaveLength(1);
    }
    run.task.cancel();
    await run.task.toPromise();
  });

  it('restores a soft-hidden workspace when the delete RPC fails at request time', async () => {
    mocks.deleteWorkspace.mockResolvedValue({ ok: false, error: 'delete failed' });
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    run.task.cancel();
    await run.task.toPromise();
    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toMatchObject({ id: 'ws-1' });
    expect(run.state().workspace.pendingDeletions['ws-1']).toBeUndefined();
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
  });

  it('runs deletion undo windows concurrently and undoes each via cancelDelete', async () => {
    mocks.getActiveWorkNames.mockReturnValue(noActiveWork);
    mocks.navigate.mockReturnValue(undefined);
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    mocks.cancelDelete.mockResolvedValue({ ok: true, data: { cancelled: true } });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(requestDeleteWorkspace('ws-1'));
    await settle();
    run.send(requestDeleteWorkspace('ws-2'));
    await settle();

    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(2);
    expect(mocks.notify.warning).toHaveBeenCalledTimes(2);
    for (const [, options] of mocks.notify.warning.mock.calls) {
      (options as { action: { onClick: () => void } }).action.onClick();
    }
    await settle();
    expect(mocks.cancelDelete.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toMatchObject({ id: 'ws-1' });
    expect(getItem(run.state().workspace.workspaces, 'ws-2')).toMatchObject({ id: 'ws-2' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('ignores repeated delete requests for the same soft-hidden workspace', async () => {
    vi.useFakeTimers();
    mocks.getActiveWorkNames.mockReturnValue(noActiveWork);
    mocks.navigate.mockReturnValue(undefined);
    mocks.deleteWorkspace.mockResolvedValue({
      ok: true,
      data: { scheduled: true, deleteAt: new Date(Date.now() + 15_000).toISOString() },
    });
    const run = harness([workspace('ws-1')]);
    run.send(requestDeleteWorkspace('ws-1'));
    run.send(requestDeleteWorkspace('ws-1'));
    await vi.advanceTimersByTimeAsync(WORKSPACE_OPERATION_UNDO_DURATION_MS);

    expect(mocks.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1', {
      undoDelayMs: WORKSPACE_OPERATION_UNDO_DURATION_MS,
    });
    run.task.cancel();
    await run.task.toPromise();
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
  });

  it('undoes archive and handles direct unarchive success and failure', async () => {
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-1', WorkspaceStatusEnum.Archived),
    });
    mocks.unarchive
      .mockResolvedValueOnce({ ok: true, data: workspace('ws-1') })
      .mockResolvedValueOnce({ ok: true, data: workspace('ws-2') })
      .mockResolvedValueOnce({ ok: false, error: 'denied' });
    const run = harness([
      workspace('ws-1'),
      workspace('ws-2', WorkspaceStatusEnum.Archived),
      workspace('ws-3', WorkspaceStatusEnum.Archived),
    ]);
    run.send(requestArchiveWorkspace('ws-1'));
    await settle();
    expect(mocks.notify.warning).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        duration: WORKSPACE_OPERATION_UNDO_DURATION_MS,
        class: expect.stringContaining(TOAST_COUNTDOWN_CLASS),
      }),
    );
    latestUndo()?.();
    await settle();
    // Undo shows the restored workspace through the shared helper: navigation, then tab
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'tabState/openWorkspaceTab',
      payload: ['ws-1'],
    });
    expect(mocks.navigateToRoute).toHaveBeenCalledExactlyOnceWith('/workspace/ws-1');
    run.send(requestUnarchiveWorkspace('ws-2'));
    await settle();
    run.send(requestUnarchiveWorkspace('ws-3'));
    await settle();
    expect(mocks.unarchive.mock.calls).toEqual([['ws-1'], ['ws-2'], ['ws-3']]);
    expect(mocks.notify.success).toHaveBeenCalledTimes(1);
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    // Direct unarchive gets no focus behavior — only the undo path does
    expect(mocks.navigateToRoute).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('uses a scope-neutral notice when group delete targets disappear before confirmation', async () => {
    const run = harness([workspace('ws-removed')]);
    run.send(openBulkDeleteConfirm({ workspaceIds: ['ws-removed'], groupLabel: 'Active' }));
    await settle();
    run.send(removeWorkspaceEntity('ws-removed'));
    run.send(confirmBulkDelete());
    await settle();

    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    expect(mocks.notify.info).toHaveBeenCalledExactlyOnceWith(
      m.workspace_ops_noWorkspacesToDelete_message(),
    );
    expect(run.state().workspaceOperations.bulkOperationInFlight).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('deletes every requested workspace sequentially, including archived workspaces', async () => {
    vi.useFakeTimers();
    const empty = harness([workspace('other')]);
    empty.send(openBulkArchiveConfirm({ workspaceIds: ['missing'], groupLabel: 'Missing' }));
    await vi.advanceTimersByTimeAsync(50);
    empty.send(confirmBulkArchive());
    await vi.advanceTimersByTimeAsync(50);
    empty.send(openBulkDeleteConfirm({ workspaceIds: ['missing'], groupLabel: 'Missing' }));
    await vi.advanceTimersByTimeAsync(50);
    empty.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    expect(mocks.notify.info).toHaveBeenCalledTimes(2);
    empty.task.cancel();
    await empty.task.toPromise();

    vi.clearAllMocks();
    const bulkPr = {
      number: 9,
      title: 'fix: bulk',
      url: 'https://github.com/o/r/pull/9',
      status: 'Open' as const,
    };
    mocks.getActiveWorkNames.mockImplementation((workspaceId: string) =>
      Promise.resolve(
        workspaceId === 'ws-2'
          ? { ...noActiveWork, hookNames: ['pr-watch'], openPrs: [bulkPr] }
          : { ...noActiveWork, agentNames: ['Ada'], openPrs: [bulkPr] },
      ),
    );
    mocks.deleteWorkspace
      .mockResolvedValueOnce({ ok: true, data: undefined })
      .mockResolvedValueOnce({ ok: false, error: 'timed out waiting' })
      .mockResolvedValueOnce({ ok: false, error: 'denied' });
    const run = harness([
      workspace('ws-1'),
      workspace('ws-2', WorkspaceStatusEnum.Archived),
      workspace('ws-3'),
    ]);
    run.send(
      openBulkDeleteConfirm({
        workspaceIds: ['ws-1', 'missing', 'ws-2', 'ws-3'],
        groupLabel: 'All workspaces',
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/bulkActiveWorkComputed',
      payload: [
        { kind: 'delete', agentCount: 2, hookCount: 1, openPrCount: 3, guestCount: 0, token: 1 },
      ],
    });
    run.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.navigate.mock.calls).toEqual([['ws-1'], ['ws-2'], ['ws-3']]);
    expect(mocks.deleteWorkspace.mock.calls).toEqual([
      ['ws-1', undefined],
      ['ws-2', undefined],
      ['ws-3', undefined],
    ]);
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(3);
    expect(mocks.notify.success).toHaveBeenCalledTimes(1);
    expect(mocks.notify.info).toHaveBeenCalledTimes(1);
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    // Only the successful delete (ws-1) is tombstoned; a stale refetch cannot
    // resurrect it, and the grace timer clears the tombstone afterwards.
    expect(run.state().workspace.pendingDeletions).toEqual({ 'ws-1': true });
    run.send(replaceWorkspaceList([workspace('ws-1', WorkspaceStatusEnum.Archived)]));
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    expect(run.state().workspace.pendingDeletions).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops a workspace removed after opening from both the confirmed count and deletion', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([workspace('ws-1'), workspace('ws-removed')]);
    run.send(
      openBulkDeleteConfirm({
        workspaceIds: ['ws-1', 'ws-removed'],
        groupLabel: 'Active',
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    run.send(removeWorkspaceEntity('ws-removed'));
    run.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.deleteWorkspace.mock.calls).toEqual([['ws-1', undefined]]);
    expect(mocks.notify.success).toHaveBeenCalledWith('Permanently deleted 1 workspace');
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('reports a neutral success toast for mixed active and archived targets', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([
      workspace('ws-active'),
      workspace('ws-archived', WorkspaceStatusEnum.Archived),
    ]);
    run.send(
      openBulkDeleteConfirm({
        workspaceIds: ['ws-active', 'ws-archived'],
        groupLabel: 'Repository',
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    run.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.notify.success).toHaveBeenCalledWith('Permanently deleted 2 workspaces');
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('reserves every target and ignores an overlapping bulk confirmation', async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: { ok: true; data: undefined }) => void;
    let resolveSecond!: (value: { ok: true; data: undefined }) => void;
    const firstDelete = new Promise<{ ok: true; data: undefined }>((resolve) => {
      resolveFirst = resolve;
    });
    const secondDelete = new Promise<{ ok: true; data: undefined }>((resolve) => {
      resolveSecond = resolve;
    });
    mocks.deleteWorkspace.mockReturnValueOnce(firstDelete).mockReturnValueOnce(secondDelete);
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(openBulkDeleteConfirm({ workspaceIds: ['ws-1', 'ws-2'], groupLabel: 'First group' }));
    await vi.advanceTimersByTimeAsync(50);
    run.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);

    expect(run.state().workspaceOperations).toMatchObject({
      bulkOperationInFlight: true,
      bulkReservedWorkspaceIds: ['ws-1', 'ws-2'],
    });
    expect(run.state().workspace.pendingDeletions).toEqual({ 'ws-1': true, 'ws-2': true });
    run.send(openBulkDeleteConfirm({ workspaceIds: ['ws-2'], groupLabel: 'Overlapping group' }));
    run.send(confirmBulkDelete());
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.deleteWorkspace.mock.calls).toEqual([['ws-1', undefined]]);

    resolveFirst({ ok: true, data: undefined });
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.deleteWorkspace.mock.calls).toEqual([
      ['ws-1', undefined],
      ['ws-2', undefined],
    ]);
    resolveSecond({ ok: true, data: undefined });
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(2);
    expect(run.state().workspaceOperations.bulkOperationInFlight).toBe(false);

    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('counts guests without deleting until the group confirmation is accepted', async () => {
    mocks.getActiveWorkNames.mockImplementation((workspaceId: string) =>
      Promise.resolve(
        workspaceId === 'ws-2'
          ? { ...noActiveWork, guests: { collaboratorCount: 0, openInviteCount: 1 } }
          : { ...noActiveWork, guests: { collaboratorCount: 2, openInviteCount: 0 } },
      ),
    );
    mocks.deleteWorkspace.mockResolvedValue({ ok: true, data: undefined });
    const run = harness([
      workspace('ws-1', WorkspaceStatusEnum.Archived),
      workspace('ws-2', WorkspaceStatusEnum.Archived),
    ]);
    run.send(
      openBulkDeleteConfirm({ workspaceIds: ['ws-1', 'missing', 'ws-2'], groupLabel: 'Archived' }),
    );
    run.send(confirmBulkDelete());
    await settle();
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'workspaceOperations/bulkActiveWorkComputed',
      payload: [
        {
          kind: 'delete',
          agentCount: 0,
          hookCount: 0,
          openPrCount: 0,
          guestCount: 3,
          token: 1,
        },
      ],
    });
    expect(run.state().workspaceOperations.bulkGuestCount).toBe(3);
    expect(mocks.getActiveWorkNames.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    run.send(confirmBulkDelete());
    await settle();
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(2);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('sums guests across the targeted workspaces into the bulk archive confirm', async () => {
    mocks.getActiveWorkNames.mockImplementation((workspaceId: string) =>
      Promise.resolve(
        workspaceId === 'ws-1'
          ? {
              ...noActiveWork,
              agentNames: ['Ada'],
              guests: { collaboratorCount: 1, openInviteCount: 1 },
            }
          : { ...noActiveWork, guests: { collaboratorCount: 1, openInviteCount: 0 } },
      ),
    );
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(openBulkArchiveConfirm({ workspaceIds: ['ws-1', 'ws-2'], groupLabel: 'Active' }));
    await settle();
    expect(run.state().workspaceOperations.bulkActiveAgentCount).toBe(1);
    expect(run.state().workspaceOperations.bulkActiveHookCount).toBe(0);
    expect(run.state().workspaceOperations.bulkGuestCount).toBe(3);
    expect(mocks.getActiveWorkNames.mock.calls).toEqual([['ws-1'], ['ws-2']]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('removes a repository, reports invoke failure, and no-ops without a pending path', async () => {
    mocks.invoke
      .mockResolvedValueOnce({ success: true, data: { removed: true } })
      .mockResolvedValueOnce({ success: false, error: 'denied' });
    const run = harness([]);
    run.send(confirmRemoveRepo());
    await settle();
    expect(mocks.invoke).not.toHaveBeenCalled();
    run.send(openRemoveRepoConfirm('/repo/one'));
    run.send(confirmRemoveRepo());
    await settle();
    run.send(openRemoveRepoConfirm('/repo/two'));
    run.send(confirmRemoveRepo());
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.invoke.mock.calls[0]).toEqual([
      'workspace:remove-recent-repository',
      { repository: '/repo/one' },
    ]);
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'knownRepos/removeRepo',
      payload: ['/repo/one'],
    });
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('deletes a recent repository and reloads the list when the daemon refuses', async () => {
    mocks.invoke
      .mockResolvedValueOnce({ success: true, data: { removed: true } })
      .mockResolvedValueOnce({ success: false, error: 'denied' });
    const run = harness([]);
    run.send(removeRecentRepository('/repo/one'));
    await settle();
    expect(mocks.invoke.mock.calls[0]).toEqual([
      'workspace:remove-recent-repository',
      { repository: '/repo/one' },
    ]);
    const reloads = () =>
      run.dispatch.mock.calls
        .flat()
        .filter((action) => action?.type === 'knownRepos/loadKnownRepos');
    expect(reloads()).toHaveLength(0);
    run.send(removeRecentRepository('/repo/two', '/repo/two'));
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(reloads()).toHaveLength(1);
    expect(run.dispatch.mock.calls.flat()).toContainEqual({
      type: 'knownRepos/recentRepositoryRemovalFailed',
      payload: ['/repo/two', '/repo/two'],
    });
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('applies edited create proposals, stores success, and preserves structured failure', async () => {
    mocks.create
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-created') } })
      .mockResolvedValueOnce({
        ok: false,
        error: 'cannot resolve base ref',
        errorCode: 'base-ref-unresolvable',
      });
    const run = harness([]);
    run.send(
      applyWorkspaceProposal({
        proposal: createProposal('create-success'),
        editedFields: { branch: 'feature/x', initialPrompt: 'Edited prompt' },
      }),
    );
    await settle();
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      title: 'New space',
      repositoryPath: '/repo',
      baseRef: 'feature/x',
      // The payload names no specialist, so the effective specialist is
      // General and the payload's "Coordinator" name is not applied.
      initialAgent: {
        name: 'Agent',
        prompt: 'Edited prompt',
        metadata: { isInitialAgent: true },
      },
    });
    expect(mocks.create.mock.calls[0]?.[0]?.initialAgent?.specialist).toBeUndefined();
    expect(mocks.create.mock.calls[0]?.[0]?.initialAgent).not.toHaveProperty('agentId');
    // No origin on the apply payload → none on the wire.
    expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty('origin');
    expect(getItem(run.state().workspace.workspaces, 'ws-created')).toBeDefined();
    expect(run.state().proposalLifecycle['create-success']).toMatchObject({
      status: 'applied',
      result: { workspaceId: 'ws-created' },
    });

    run.send(applyWorkspaceProposal({ proposal: createProposal('create-failure') }));
    await settle();
    expect(run.state().proposalLifecycle['create-failure']).toMatchObject({
      status: 'failed',
      error: 'cannot resolve base ref',
      errorCode: 'base-ref-unresolvable',
    });
    expect(mocks.notify.error).toHaveBeenCalledWith(
      m.workspace_compactInitializer_createFailed_error(),
      { description: 'cannot resolve base ref' },
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('toasts the readable base-refresh cause when an applied create fails, never "Internal error"', async () => {
    mocks.create.mockResolvedValueOnce({
      ok: false,
      error: "Couldn't update main from origin: Permission denied (publickey)",
      errorCode: 'base-refresh-failed',
    });
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-base-refresh') }));
    await settle();
    expect(mocks.notify.error).toHaveBeenCalledWith(
      m.workspace_compactInitializer_createFailed_error(),
      {
        description: "Couldn't update main from origin: Permission denied (publickey)",
      },
    );
    expect(mocks.notify.error).not.toHaveBeenCalledWith('Internal error');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('splits clone failure into short title and stripped detail when an applied create proposal fails', async () => {
    const rawError =
      "workspace.create clone failed (network): git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com";
    mocks.create.mockResolvedValueOnce({
      ok: false,
      error: rawError,
      errorCode: 'network',
    });
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-clone-network') }));
    await settle();
    expect(run.state().proposalLifecycle['create-clone-network']).toMatchObject({
      status: 'failed',
      error: rawError,
      errorCode: 'network',
    });
    expect(mocks.notify.error).toHaveBeenCalledWith(
      m.workspace_compactInitializer_createFailed_error(),
      {
        description:
          "git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com",
      },
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('applies a card whose first agent failed to start after the workspace committed', async () => {
    mocks.create.mockResolvedValueOnce({
      ok: false,
      error: 'Internal error',
      errorCode: 'launch-failed',
      launchFailure: {
        workspaceId: 'ws-kept',
        agentId: 'agent-kept',
        cause: 'Mac mini went offline before the agent started.',
      },
    });
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-launch-failed') }));
    await settle();
    const entry = run.state().proposalLifecycle['create-launch-failed'];
    expect(entry).toMatchObject({ status: 'applied', result: { workspaceId: 'ws-kept' } });
    expect(entry?.result?.launchError).toContain('Mac mini went offline');
    expect(mocks.notify.error).not.toHaveBeenCalled();
    // The kept workspace still defers its Spec; the agent resolves when one starts.
    expect(run.state().panelLayout.byWorkspaceId['ws-kept']?.newWorkspaceLifecycle).toMatchObject({
      revealSpecOnFirstWrite: true,
      initialAgentPending: true,
      spec: { state: 'deferred' },
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps a launch-failed card applied even when the error carries no workspace id', async () => {
    mocks.create.mockResolvedValueOnce({
      ok: false,
      error: 'first agent failed to start',
      errorCode: 'launch-failed',
    });
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-launch-bare') }));
    await settle();
    const entry = run.state().proposalLifecycle['create-launch-bare'];
    expect(entry?.status).toBe('applied');
    expect(entry?.result?.launchError).toContain('first agent failed to start');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('creates for a second id-less card whose payload matches an applied one', async () => {
    mocks.create
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-first') } })
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-second') } });
    const { applyToolCallId: _drop, ...idless } = createProposal('unused');
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: idless, lifecycleId: 'card-a' }));
    await settle();
    run.send(applyWorkspaceProposal({ proposal: { ...idless }, lifecycleId: 'card-b' }));
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(run.state().proposalLifecycle['card-a']).toMatchObject({
      status: 'applied',
      result: { workspaceId: 'ws-first' },
    });
    expect(run.state().proposalLifecycle['card-b']).toMatchObject({
      status: 'applied',
      result: { workspaceId: 'ws-second' },
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps a failed create retryable and applies it when the retry succeeds', async () => {
    mocks.create
      .mockResolvedValueOnce({ ok: false, error: 'repository not found' })
      .mockRejectedValueOnce(new Error('daemon unavailable'))
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-retried') } });
    const proposal = createProposal('create-retry');
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(run.state().proposalLifecycle['create-retry']).toMatchObject({
      status: 'failed',
      error: 'repository not found',
    });
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(run.state().proposalLifecycle['create-retry']).toMatchObject({
      status: 'failed',
      error: 'daemon unavailable',
    });
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(3);
    expect(run.state().proposalLifecycle['create-retry']).toMatchObject({
      status: 'applied',
      error: undefined,
      result: { workspaceId: 'ws-retried' },
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('forwards the card origin on workspace.create (intent-hq/intent#8086)', async () => {
    mocks.create.mockResolvedValueOnce({
      ok: true,
      data: {
        workspace: workspace('ws-origin'),
        proposalOrigin: { proposalId: 'create-origin', outcome: 'applied' },
      },
    });
    const run = harness([]);
    const origin = { kind: 'proposal' as const, agentId: 'agent-1', proposalId: 'create-origin' };
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-origin'), origin }));
    await settle();
    expect(mocks.create.mock.calls[0]?.[0]?.origin).toEqual(origin);
    // The daemon's report is kept so the chat fallback knows not to resolve.
    expect(run.state().proposalLifecycle['create-origin']).toMatchObject({
      status: 'applied',
      result: {
        workspaceId: 'ws-origin',
        proposalOrigin: { proposalId: 'create-origin', outcome: 'applied' },
      },
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('maps the daemon proposalOrigin outcome onto the card lifecycle (intent-hq/intent#8086)', async () => {
    const run = harness([]);
    const cases = [
      ['card-dismissed', 'dismissed', 'dismissed'],
      ['card-declined', 'notResolved', 'idle'],
    ] as const;
    for (const [id, outcome, status] of cases) {
      mocks.create.mockResolvedValueOnce({
        ok: true,
        data: { workspace: workspace(`ws-${id}`), proposalOrigin: { proposalId: id, outcome } },
      });
      run.send(
        applyWorkspaceProposal({
          proposal: createProposal(id),
          origin: { kind: 'proposal', agentId: 'agent-1', proposalId: id },
        }),
      );
      await settle();
      // The workspace exists either way; only the card state follows the daemon.
      expect(run.state().proposalLifecycle[id]).toMatchObject({
        status,
        result: { workspaceId: `ws-${id}`, proposalOrigin: { proposalId: id, outcome } },
      });
    }
    // A declined card stays re-appliable: Apply runs workspace.create again.
    mocks.create.mockResolvedValueOnce({
      ok: true,
      data: {
        workspace: workspace('ws-card-declined'),
        proposalOrigin: { proposalId: 'card-declined', outcome: 'applied' },
      },
    });
    run.send(applyWorkspaceProposal({ proposal: createProposal('card-declined') }));
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(3);
    expect(run.state().proposalLifecycle['card-declined']?.status).toBe('applied');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('adds a created proposal workspace as a background tab without stealing focus', async () => {
    mocks.create
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-from-proposal') } })
      .mockResolvedValueOnce({ ok: false, error: 'cannot resolve base ref' });
    const run = harness([]);
    store.dispatch(openWorkspaceTab('ws-current'));
    const tabs = () => run.state().tabState;
    const tabOrder = () => tabs().workspaceStacks.flat();

    const proposal = createProposal('create-background-tab');
    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(tabOrder()).toEqual(['ws-current', 'ws-from-proposal']);
    expect(tabs().currentTabId).toBe('ws-current');
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();

    run.send(applyWorkspaceProposal({ proposal }));
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(tabOrder()).toEqual(['ws-current', 'ws-from-proposal']);

    run.send(applyWorkspaceProposal({ proposal: createProposal('create-background-failure') }));
    await settle();
    expect(tabOrder()).toEqual(['ws-current', 'ws-from-proposal']);
    expect(tabs().currentTabId).toBe('ws-current');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('defers an applied proposal workspace Spec until its first write', async () => {
    mocks.create.mockResolvedValueOnce({
      ok: true,
      data: { workspace: workspace('ws-deferred-spec'), initialAgent: { id: 'agent-created' } },
    });
    const run = harness([]);
    run.send(applyWorkspaceProposal({ proposal: createProposal('create-deferred-spec') }));
    await settle();
    const layout = run.state().panelLayout.byWorkspaceId['ws-deferred-spec'];
    expect(layout?.newWorkspaceLifecycle).toMatchObject({
      revealSpecOnFirstWrite: true,
      spec: { state: 'deferred' },
    });
    const tabs = Object.values(layout?.panels ?? {}).flatMap((panel) => panel.tabs);
    expect(tabs).toEqual([expect.objectContaining({ type: 'agent', agentId: 'agent-created' })]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('records the applied specialist as recently used only after a successful create', async () => {
    mocks.create
      .mockResolvedValueOnce({ ok: false, error: 'cannot resolve base ref' })
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-general') } })
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-reviewer') } });
    const run = harness([]);
    const recents = () => run.state().workspaceInitializer.recentSpecialistIds;

    run.send(
      applyWorkspaceProposal({
        proposal: createProposal('recent-failure'),
        editedFields: { specialist: 'implementor' },
      }),
    );
    await settle();
    expect(run.state().proposalLifecycle['recent-failure']).toMatchObject({ status: 'failed' });
    expect(recents()).toEqual([]);

    run.send(applyWorkspaceProposal({ proposal: createProposal('recent-general') }));
    await settle();
    expect(recents()).toEqual([]);

    run.send(
      applyWorkspaceProposal({
        proposal: createProposal('recent-success'),
        editedFields: { specialist: 'reviewer' },
      }),
    );
    await settle();
    expect(mocks.create.mock.calls[2]?.[0]?.initialAgent?.specialist).toBe('reviewer');
    expect(recents()).toEqual(['reviewer']);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('names the initial agent from the resolved specialist, or "Agent" for General', async () => {
    mocks.create.mockResolvedValue({ ok: true, data: { workspace: workspace('ws-named') } });
    const coordinator = {
      id: 'coordinator',
      name: 'Coordinator',
      description: 'Plans and delegates',
    } as Specialist;
    const run = harness([], [coordinator]);
    const unnamed = (applyToolCallId: string, specialist?: string): WorkspaceCreateProposal => ({
      kind: 'workspace-create',
      payload: {
        operation: 'workspace.create',
        params: {
          title: 'New space',
          repositoryPath: '/repo',
          baseRef: 'main',
          initialAgent: { prompt: 'Go', ...(specialist ? { specialist } : {}) },
        },
      },
      preview: { title: 'Create workspace' },
      applyToolCallId,
    });

    run.send(applyWorkspaceProposal({ proposal: unnamed('general-create') }));
    run.send(applyWorkspaceProposal({ proposal: unnamed('specialist-create', 'coordinator') }));
    run.send(
      applyWorkspaceProposal({
        proposal: unnamed('edited-general-create', 'coordinator'),
        editedFields: { specialist: null },
      }),
    );
    run.send(applyWorkspaceProposal({ proposal: unnamed('unknown-create', 'not-a-specialist') }));
    await settle();

    expect(mocks.create.mock.calls.map(([request]) => request.initialAgent?.name)).toEqual([
      'Agent',
      'Coordinator',
      'Agent',
      'Agent',
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('coalesces duplicate sibling activation and reuses its stable key on retry', async () => {
    const proposal = createProposal('sibling-create');
    proposal.payload.params = {
      ...proposal.payload.params,
      idempotencyKey: 'sibling-stable-key',
    };
    proposal.preview.workspaceCreate = { mode: 'sibling', title: 'New space' };
    mocks.create
      .mockResolvedValueOnce({ ok: false, error: 'connection lost' })
      .mockResolvedValueOnce({ ok: true, data: { workspace: workspace('ws-sibling') } });
    const run = harness([]);
    const action = applyWorkspaceProposal({ proposal, editedFields: { title: 'Edited space' } });

    run.send(action);
    run.send(action);
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(1);

    run.send(action);
    await settle();
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
      'sibling-stable-key',
      'sibling-stable-key',
    ]);
    expect(run.state().proposalLifecycle['sibling-create']).toMatchObject({
      status: 'applied',
      result: { workspaceId: 'ws-sibling' },
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('honors selected bulk ids and fails empty archive selections loudly', async () => {
    mocks.archive.mockResolvedValue({
      ok: true,
      data: workspace('ws-2', WorkspaceStatusEnum.Archived),
    });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(
      applyWorkspaceProposal({
        proposal: bulkProposal('workspace.bulkArchive', ['ws-1', 'ws-2'], 'selected-archive'),
        selectedBulkItemIds: ['ws-2'],
      }),
    );
    await settle();
    expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('ws-2');
    expect(run.state().proposalLifecycle['selected-archive']).toMatchObject({ status: 'applied' });

    run.send(
      applyWorkspaceProposal({
        proposal: bulkProposal('workspace.bulkArchive', ['ws-1'], 'empty-archive'),
        selectedBulkItemIds: [],
      }),
    );
    await settle();
    expect(mocks.archive).toHaveBeenCalledTimes(1);
    expect(run.state().proposalLifecycle['empty-archive']).toMatchObject({ status: 'failed' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('marks a partially failed bulk archive proposal failed while converging successes', async () => {
    mocks.archive
      .mockResolvedValueOnce({ ok: false, error: 'denied' })
      .mockResolvedValueOnce({ ok: true, data: workspace('ws-2', WorkspaceStatusEnum.Archived) });
    const run = harness([workspace('ws-1'), workspace('ws-2')]);
    run.send(
      applyWorkspaceProposal({
        proposal: bulkProposal('workspace.bulkArchive', ['ws-1', 'ws-2'], 'archive-partial'),
      }),
    );
    await settle();
    expect(mocks.archive).toHaveBeenCalledTimes(2);
    expect(run.state().proposalLifecycle['archive-partial']).toMatchObject({ status: 'failed' });
    expect(getItem(run.state().workspace.workspaces, 'ws-2')).toMatchObject({
      status: WorkspaceStatusEnum.Archived,
      archived: true,
    });
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('applies bulk delete success/timeouts and marks hard failures while deduplicating lifecycle ids', async () => {
    vi.useFakeTimers();
    mocks.deleteWorkspace
      .mockResolvedValueOnce({ ok: true, data: undefined })
      .mockResolvedValueOnce({ ok: false, error: 'timed out waiting' })
      .mockResolvedValueOnce({ ok: false, error: 'denied' });
    const run = harness([
      workspace('ws-1', WorkspaceStatusEnum.Archived),
      workspace('ws-2', WorkspaceStatusEnum.Archived),
      workspace('ws-3', WorkspaceStatusEnum.Archived),
    ]);
    const applied = bulkProposal('workspace.bulkDelete', ['ws-1', 'ws-2'], 'delete-applied');
    run.send(applyWorkspaceProposal({ proposal: applied }));
    await vi.advanceTimersByTimeAsync(50);
    run.send(applyWorkspaceProposal({ proposal: applied }));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(2);
    expect(run.state().proposalLifecycle['delete-applied']).toMatchObject({ status: 'applied' });
    expect(mocks.notify.success).toHaveBeenCalledTimes(1);
    expect(mocks.notify.info).toHaveBeenCalledTimes(1);
    // The successful delete (ws-1) is tombstoned for the grace window; a stale
    // refetch cannot re-admit it, and the timer clears the tombstone afterwards.
    expect(run.state().workspace.pendingDeletions).toEqual({ 'ws-1': true });
    run.send(setWorkspaceEntity(workspace('ws-1', WorkspaceStatusEnum.Archived)));
    expect(getItem(run.state().workspace.workspaces, 'ws-1')).toBeUndefined();

    run.send(
      applyWorkspaceProposal({
        proposal: bulkProposal('workspace.bulkDelete', ['ws-3'], 'delete-failed'),
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(run.state().proposalLifecycle['delete-failed']).toMatchObject({ status: 'failed' });
    expect(mocks.notify.error).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WORKSPACE_DELETION_TOMBSTONE_TTL_MS);
    expect(run.state().workspace.pendingDeletions).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });
});
