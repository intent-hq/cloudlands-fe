import { describe, expect, it } from 'vitest';

import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import { hudDisplayStatusChanged, hudReducer, initialState as hudInitial } from '../hud/hud-slice';
import {
  pendingScopeActivated,
  pendingSubmissionsReducer,
} from '../pending-submissions/pending-submissions-slice';
import type { SubmissionScope } from '../pending-submissions/pending-submissions-types';
import {
  initialState as tasksInitial,
  workspaceTasksReducer,
} from '../workspace-tasks/workspace-tasks-slice';
import {
  initialState as workspaceInitial,
  markWorkspacePendingDeletion,
  setWorkspaceEntities,
  setWorkspaceEntity,
  workspaceReducer,
  workspaceTaskStatsPushed,
} from './workspace-slice';

type Slices = {
  workspace: ReturnType<typeof workspaceReducer>;
  workspaceTasks: ReturnType<typeof workspaceTasksReducer>;
  hud: ReturnType<typeof hudReducer>;
  pendingSubmissions: ReturnType<typeof pendingSubmissionsReducer>;
};
type AnyAction = Parameters<typeof workspaceReducer>[1];

const reduce = (state: Slices, action: AnyAction): Slices => ({
  workspace: workspaceReducer(state.workspace, action),
  workspaceTasks: workspaceTasksReducer(state.workspaceTasks, action as never),
  hud: hudReducer(state.hud, action as never),
  pendingSubmissions: pendingSubmissionsReducer(state.pendingSubmissions, action as never),
});

const row = (id: string, extra: Partial<Workspace> = {}): Workspace =>
  ({
    id,
    title: id,
    branch: 'b',
    status: WorkspaceStatusEnum.Retired,
    archived: true,
    retiredAt: '2026-10-20T00:00:00.000Z',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...extra,
  }) as Workspace;

const scope = (agentId: string, workspaceId: string): SubmissionScope => ({
  agentId,
  workspaceId,
  authority: 'auth',
  principalId: 'p',
  participation: 'owner',
  owner: 'p',
});

function seeded(): Slices {
  let state: Slices = {
    workspace: workspaceInitial,
    workspaceTasks: tasksInitial,
    hud: hudInitial,
    pendingSubmissions: { byAgentId: {} },
  };
  const seed: AnyAction[] = [
    setWorkspaceEntity(row('existing', { status: WorkspaceStatusEnum.Archived, title: 'old' })),
    setWorkspaceEntity(row('visible-then-deleted')),
    setWorkspaceEntity(row('pending-delete')),
    markWorkspacePendingDeletion('pending-delete', 'tok'),
    workspaceTaskStatsPushed('pushed', { total: 9, completed: 4, inProgress: 1 } as never),
    hudDisplayStatusChanged('existing', 'idle' as never),
    hudDisplayStatusChanged('contradicted', 'working' as never),
    pendingScopeActivated(scope('a1', 'demoted'), {}, { myRole: 'owner', canManage: true }),
    pendingScopeActivated(scope('a2', 'kept'), {}, { myRole: 'owner', canManage: true }),
    pendingScopeActivated(scope('a3', 'visible-then-deleted'), {}, { myRole: 'owner' }),
  ] as AnyAction[];
  for (const action of seed) state = reduce(state, action);
  return state;
}

const batch: Workspace[] = [
  row('new', { taskStats: { total: 3, completed: 1, inProgress: 1 } as never }),
  row('existing', { title: 'renamed', displayStatus: 'idle' as never }),
  row('contradicted', { displayStatus: 'idle' as never }),
  row('visible-then-deleted', { pendingDeleteAt: '2026-12-01T00:00:00.000Z' } as never),
  row('pending-delete', { canManage: false }),
  row('pushed', { taskStats: { total: 1, completed: 0, inProgress: 0 } as never }),
  row('demoted', { myRole: 'viewer', canManage: false } as never),
  row('kept', { myRole: 'collaborator', canManage: false } as never),
];

describe('setWorkspaceEntities', () => {
  const asSingles = (rows: Workspace[]) =>
    rows.reduce((state, workspace) => reduce(state, setWorkspaceEntity(workspace)), seeded());

  it('produces the same store as one setWorkspaceEntity per row', () => {
    const bulk = reduce(seeded(), setWorkspaceEntities(batch));
    expect(bulk).toEqual(asSingles(batch));
    // New rows keep their batch order after the stored ones.
    expect(bulk.workspace.workspaces.ids.slice(-5)).toEqual([
      'new',
      'contradicted',
      'pushed',
      'demoted',
      'kept',
    ]);
    // Guard that the fixtures exercise every branch the comparison relies on.
    expect(bulk.workspace.workspaces.map['new' as never]).toBeDefined();
    expect(bulk.workspace.workspaces.map['visible-then-deleted' as never]).toBeUndefined();
    expect(bulk.workspace.invalidatedDeletions['pending-delete']).toBe('tok');
    expect(bulk.workspaceTasks).not.toEqual(seeded().workspaceTasks);
    expect(bulk.hud.displayStatusByWorkspaceId.existing).toBeUndefined();
    expect(bulk.hud.displayStatusOverridesContradicted.contradicted).toBe(true);
    expect(bulk.pendingSubmissions.byAgentId.a1).toBeUndefined();
    expect(bulk.pendingSubmissions.byAgentId.a3).toBeUndefined();
    expect(bulk.pendingSubmissions.byAgentId.a2?.participationRights?.myRole).toBe('collaborator');
  });

  it('adds several new rows in order', () => {
    const rows = [row('n1'), row('n2'), row('n3')];
    const bulk = reduce(seeded(), setWorkspaceEntities(rows));
    expect(bulk).toEqual(asSingles(rows));
    expect(bulk.workspace.workspaces.ids.slice(-3)).toEqual(['n1', 'n2', 'n3']);
  });

  it('merges a repeated row over its earlier copy, as single upserts would', () => {
    const rows = [...batch, row('new', { title: 'again' }), row('existing', { title: 'twice' })];
    const bulk = reduce(seeded(), setWorkspaceEntities(rows));
    expect(bulk).toEqual(asSingles(rows));
    expect(bulk.workspace.workspaces.map['new' as never]?.title).toBe('again');
  });

  it('leaves every slice untouched for an empty batch', () => {
    const state = seeded();
    const next = reduce(state, setWorkspaceEntities([]));
    expect(next.workspace).toBe(state.workspace);
    expect(next.workspaceTasks).toBe(state.workspaceTasks);
    expect(next.hud).toBe(state.hud);
    expect(next.pendingSubmissions).toBe(state.pendingSubmissions);
  });
});
