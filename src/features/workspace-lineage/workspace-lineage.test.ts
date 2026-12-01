import { describe, expect, it } from 'vitest';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { CHIEF_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import {
  buildLineageRows,
  canStartFromWorkspace,
  filterLineageRows,
  lineageGutters,
  prefillForParent,
  readParentPrefill,
  type LineageRow,
} from './workspace-lineage';

function ws(id: string, overrides: Partial<Workspace> = {}, day = 1): Workspace {
  return createMockWorkspace({
    id: WorkspaceId(id),
    title: id,
    createdAt: `2026-11-0${day}T00:00:00Z`,
    ...overrides,
  });
}

const shape = (rows: LineageRow[]) => rows.map((row) => [row.workspace.id, row.role, row.depth]);

describe('prefillForParent', () => {
  it("preselects the parent's repository and branch with the parent chip", () => {
    const parent = ws('p', { title: 'Parent', repositoryPath: '/repo', branch: 'feat/x' });
    expect(prefillForParent(parent)).toEqual({
      parentWorkspaceId: 'p',
      parentWorkspaceTitle: 'Parent',
      repoPath: '/repo',
      branch: 'feat/x',
    });
  });

  it('opens a plain-folder parent as its folder, without a branch', () => {
    const parent = ws('p', { repositoryPath: '/notes', branch: '', plainFolder: true });
    expect(prefillForParent(parent)).toEqual({
      parentWorkspaceId: 'p',
      parentWorkspaceTitle: 'p',
      repoPath: '/notes',
      plainFolder: true,
    });
  });

  it('sets only the chip when the parent has no local repository path', () => {
    expect(prefillForParent(ws('p', { repositoryPath: undefined }))).toEqual({
      parentWorkspaceId: 'p',
      parentWorkspaceTitle: 'p',
    });
  });

  it('round-trips through readParentPrefill', () => {
    const parent = ws('p', { title: 'Parent', repositoryPath: '/repo' });
    expect(readParentPrefill(prefillForParent(parent))).toEqual({ id: 'p', title: 'Parent' });
    expect(readParentPrefill({ repoPath: '/repo' })).toBeNull();
    expect(readParentPrefill({ parentWorkspaceId: '  ' })).toBeNull();
    expect(readParentPrefill({ parentWorkspaceId: 'p' })).toEqual({ id: 'p', title: 'p' });
  });
});

describe('canStartFromWorkspace', () => {
  it('excludes the Assistant and deleted or deleting workspaces', () => {
    expect(canStartFromWorkspace(ws('a'))).toBe(true);
    expect(canStartFromWorkspace(ws('a', { status: WorkspaceStatus.Archived }))).toBe(true);
    expect(canStartFromWorkspace(ws(CHIEF_WORKSPACE_ID))).toBe(false);
    expect(canStartFromWorkspace(ws('a', { status: WorkspaceStatus.Deleted }))).toBe(false);
    expect(canStartFromWorkspace(ws('a', { pendingDeleteAt: '2026-12-01T00:00:00Z' }))).toBe(false);
    expect(canStartFromWorkspace(undefined)).toBe(false);
  });
});

describe('buildLineageRows', () => {
  const parent = ws('parent');
  const current = ws('current', { parentWorkspaceId: 'parent' });
  const older = ws('older', { parentWorkspaceId: 'current' }, 2);
  const newer = ws('newer', { parentWorkspaceId: 'current' }, 3);
  const unrelated = ws('unrelated', { parentWorkspaceId: 'parent' });

  it('lists the parent, then the current workspace, then its children oldest first', () => {
    expect(shape(buildLineageRows('current', [newer, unrelated, current, parent, older]))).toEqual([
      ['parent', 'parent', 0],
      ['current', 'current', 1],
      ['older', 'child', 2],
      ['newer', 'child', 2],
    ]);
  });

  it('makes the current workspace the root when there is no parent', () => {
    const root = ws('current');
    expect(shape(buildLineageRows('current', [root, older, newer]))).toEqual([
      ['current', 'current', 0],
      ['older', 'child', 1],
      ['newer', 'child', 1],
    ]);
  });

  it('shows parent and current when there are no children', () => {
    expect(shape(buildLineageRows('current', [parent, current]))).toEqual([
      ['parent', 'parent', 0],
      ['current', 'current', 1],
    ]);
  });

  it('is empty without parent or children, so the section hides', () => {
    expect(buildLineageRows('current', [ws('current'), unrelated])).toEqual([]);
    expect(buildLineageRows('missing', [parent])).toEqual([]);
  });

  it('treats an unknown or deleted parent as no parent and drops deleted children', () => {
    const orphan = ws('current', { parentWorkspaceId: 'gone' });
    expect(buildLineageRows('current', [orphan])).toEqual([]);
    const deletedParent = ws('parent', { status: WorkspaceStatus.Deleted });
    const deletingChild = ws('older', {
      parentWorkspaceId: 'current',
      pendingDeleteAt: '2026-12-01T00:00:00Z',
    });
    const deletedChild = ws('newer', {
      parentWorkspaceId: 'current',
      status: WorkspaceStatus.Deleted,
    });
    expect(
      buildLineageRows('current', [deletedParent, current, deletingChild, deletedChild]),
    ).toEqual([]);
  });

  it('keeps archived and retired relatives', () => {
    const archivedParent = ws('parent', { status: WorkspaceStatus.Archived });
    const retiredChild = ws('older', {
      parentWorkspaceId: 'current',
      status: WorkspaceStatus.Retired,
    });
    expect(shape(buildLineageRows('current', [archivedParent, current, retiredChild]))).toEqual([
      ['parent', 'parent', 0],
      ['current', 'current', 1],
      ['older', 'child', 2],
    ]);
  });

  it('ignores a workspace that names itself as parent', () => {
    expect(buildLineageRows('self', [ws('self', { parentWorkspaceId: 'self' })])).toEqual([]);
  });
});

describe('filterLineageRows', () => {
  const rows = buildLineageRows('current', [
    ws('parent', { title: 'Parent work' }),
    ws('current', { title: 'Current work', parentWorkspaceId: 'parent' }),
    ws('a', { title: 'Fix login', parentWorkspaceId: 'current' }, 2),
    ws('b', { title: 'Docs', parentWorkspaceId: 'current' }, 3),
  ]);

  it('keeps every row for a blank query', () => {
    expect(filterLineageRows(rows, '  ')).toHaveLength(4);
  });

  it("keeps a matching child's ancestors visible", () => {
    expect(filterLineageRows(rows, 'LOGIN').map((row) => row.workspace.id)).toEqual([
      'parent',
      'current',
      'a',
    ]);
  });

  it('keeps the parent of a matching current workspace', () => {
    expect(filterLineageRows(rows, 'current').map((row) => row.workspace.id)).toEqual([
      'parent',
      'current',
    ]);
  });

  it('returns nothing when no title matches', () => {
    expect(filterLineageRows(rows, 'zzz')).toEqual([]);
  });
});

describe('lineageGutters', () => {
  const gutter = (rows: LineageRow[]) =>
    lineageGutters(rows).map(({ cells, fromParent, toChildren }) => [
      cells.join(' '),
      fromParent,
      toChildren,
    ]);
  const family = [
    ws('parent'),
    ws('current', { parentWorkspaceId: 'parent' }),
    ws('a', { parentWorkspaceId: 'current' }, 2),
    ws('b', { parentWorkspaceId: 'current' }, 3),
  ];

  it('joins the current workspace to its parent and branches to each child', () => {
    expect(gutter(buildLineageRows('current', family))).toEqual([
      ['', false, true],
      ['elbow', true, true],
      ['blank tee', true, false],
      ['blank elbow', true, false],
    ]);
  });

  it('branches the children from the current workspace when it is the root', () => {
    const rows = buildLineageRows('current', [ws('current'), ...family.slice(2)]);
    expect(gutter(rows)).toEqual([
      ['', false, true],
      ['tee', true, false],
      ['elbow', true, false],
    ]);
  });

  it('closes the branch at the last kept child when search hides siblings', () => {
    const rows = filterLineageRows(buildLineageRows('current', family), 'a');
    expect(rows.map((row) => row.workspace.id)).toEqual(['parent', 'current', 'a']);
    expect(gutter(rows)).toEqual([
      ['', false, true],
      ['elbow', true, true],
      ['blank elbow', true, false],
    ]);
  });
});
