import { describe, expect, it } from 'vitest';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { CHIEF_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import {
  buildLineageRows,
  canStartFromWorkspace,
  compareByCreatedAt,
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
  it("preselects the parent's repository with the parent chip, not the parent's branch", () => {
    const parent = ws('p', { title: 'Parent', repositoryPath: '/repo', branch: 'feat/x' });
    expect(prefillForParent(parent)).toEqual({
      parentWorkspaceId: 'p',
      parentWorkspaceTitle: 'Parent',
      repoPath: '/repo',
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

describe('compareByCreatedAt', () => {
  const at = (id: string, createdAt: string) => ({ id: WorkspaceId(id), createdAt });
  const ids = (items: { id: string }[]) => items.map((item) => item.id);
  const permutations = <T>(items: T[]): T[][] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
            item,
            ...rest,
          ]),
        );

  it('orders whole and fractional seconds in the same second by time', () => {
    const whole = at('b-whole', '2026-11-01T00:00:05Z');
    const fraction = at('a-fraction', '2026-11-01T00:00:05.123Z');
    expect(ids([fraction, whole].sort(compareByCreatedAt))).toEqual(['b-whole', 'a-fraction']);
    expect(compareByCreatedAt(whole, fraction)).toBeLessThan(0);
  });

  it('compares an offset timestamp by the instant it names', () => {
    const offset = at('a-offset', '2026-11-01T01:00:00+02:00');
    const utc = at('b-utc', '2026-11-01T00:00:00Z');
    expect(ids([utc, offset].sort(compareByCreatedAt))).toEqual(['a-offset', 'b-utc']);
  });

  it('sorts a missing or invalid createdAt after valid ones', () => {
    const valid = at('z-valid', '2026-11-01T00:00:00Z');
    const empty = at('a-empty', '');
    const garbage = at('b-garbage', 'not a date');
    const missing = { id: WorkspaceId('c-missing'), createdAt: undefined as unknown as string };
    expect(ids([empty, garbage, missing, valid].sort(compareByCreatedAt))).toEqual([
      'z-valid',
      'a-empty',
      'b-garbage',
      'c-missing',
    ]);
  });

  it('breaks an equal time by id, even when the text differs', () => {
    const b = at('b', '2026-11-01T02:00:00+02:00');
    const a = at('a', '2026-11-01T00:00:00.000Z');
    expect(ids([b, a].sort(compareByCreatedAt))).toEqual(['a', 'b']);
    expect(compareByCreatedAt(a, a)).toBe(0);
  });

  it('gives the same order for every input order', () => {
    const items = [
      at('e', 'nope'),
      at('d', '2026-11-01T00:00:05.5Z'),
      at('c', '2026-11-01T00:00:05Z'),
      at('b', '2026-11-01T02:00:05+02:00'),
      at('a', '2026-10-31T23:59:59.999Z'),
    ];
    for (const order of permutations(items)) {
      expect(ids([...order].sort(compareByCreatedAt))).toEqual(['a', 'b', 'c', 'd', 'e']);
    }
  });
});

describe('buildLineageRows', () => {
  const parent = ws('parent');
  const current = ws('current', { parentWorkspaceId: 'parent' });
  const older = ws('older', { parentWorkspaceId: 'current' }, 2);
  const newer = ws('newer', { parentWorkspaceId: 'current' }, 3);
  const unrelated = ws('unrelated', { parentWorkspaceId: 'elsewhere' });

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

  describe('siblings', () => {
    const elder = ws('elder', { parentWorkspaceId: 'parent' }, 1);
    const younger = ws('younger', { parentWorkspaceId: 'parent' }, 4);

    it('lists the current workspace among its siblings oldest first, children nested under it', () => {
      expect(
        shape(buildLineageRows('current', [younger, newer, current, parent, elder, older])),
      ).toEqual([
        ['parent', 'parent', 0],
        ['current', 'current', 1],
        ['older', 'child', 2],
        ['newer', 'child', 2],
        ['elder', 'sibling', 1],
        ['younger', 'sibling', 1],
      ]);
    });

    it('puts the current workspace below a sibling created before it', () => {
      const late = ws('current', { parentWorkspaceId: 'parent' }, 3);
      const early = ws('early', { parentWorkspaceId: 'parent' }, 2);
      expect(shape(buildLineageRows('current', [parent, late, early]))).toEqual([
        ['parent', 'parent', 0],
        ['early', 'sibling', 1],
        ['current', 'current', 1],
      ]);
    });

    it('puts the current workspace between two siblings, its children still under it', () => {
      const mid = ws('current', { parentWorkspaceId: 'parent' }, 3);
      const before = ws('before', { parentWorkspaceId: 'parent' }, 2);
      const after = ws('after', { parentWorkspaceId: 'parent' }, 5);
      const kid = ws('kid', { parentWorkspaceId: 'current' }, 4);
      expect(shape(buildLineageRows('current', [after, kid, parent, mid, before]))).toEqual([
        ['parent', 'parent', 0],
        ['before', 'sibling', 1],
        ['current', 'current', 1],
        ['kid', 'child', 2],
        ['after', 'sibling', 1],
      ]);
    });

    it('breaks a createdAt tie by id for a stable order', () => {
      const tied = ws('m-current', { parentWorkspaceId: 'parent' }, 2);
      const a = ws('a-sib', { parentWorkspaceId: 'parent' }, 2);
      const z = ws('z-sib', { parentWorkspaceId: 'parent' }, 2);
      const expected = [
        ['parent', 'parent', 0],
        ['a-sib', 'sibling', 1],
        ['m-current', 'current', 1],
        ['z-sib', 'sibling', 1],
      ];
      expect(shape(buildLineageRows('m-current', [parent, z, tied, a]))).toEqual(expected);
      expect(shape(buildLineageRows('m-current', [a, tied, z, parent]))).toEqual(expected);
    });

    it('orders siblings by time, not by timestamp text', () => {
      const fraction = ws('a-fraction', {
        parentWorkspaceId: 'parent',
        createdAt: '2026-11-02T00:00:05.123Z',
      });
      const self = ws('m-current', {
        parentWorkspaceId: 'parent',
        createdAt: '2026-11-02T00:00:05Z',
      });
      const offset = ws('z-offset', {
        parentWorkspaceId: 'parent',
        createdAt: '2026-11-02T01:00:00+02:00',
      });
      const undated = ws('b-undated', { parentWorkspaceId: 'parent', createdAt: '' });
      expect(
        shape(buildLineageRows('m-current', [parent, undated, fraction, self, offset])),
      ).toEqual([
        ['parent', 'parent', 0],
        ['z-offset', 'sibling', 1],
        ['m-current', 'current', 1],
        ['a-fraction', 'sibling', 1],
        ['b-undated', 'sibling', 1],
      ]);
    });

    it("does not list a sibling's own children", () => {
      const niece = ws('niece', { parentWorkspaceId: 'elder' }, 5);
      expect(shape(buildLineageRows('current', [parent, current, elder, niece]))).toEqual([
        ['parent', 'parent', 0],
        ['current', 'current', 1],
        ['elder', 'sibling', 1],
      ]);
    });

    it('hides deleted siblings and keeps archived and retired ones', () => {
      const deleted = ws('deleted', {
        parentWorkspaceId: 'parent',
        status: WorkspaceStatus.Deleted,
      });
      const deleting = ws('deleting', {
        parentWorkspaceId: 'parent',
        pendingDeleteAt: '2026-12-01T00:00:00Z',
      });
      const archived = ws(
        'archived',
        { parentWorkspaceId: 'parent', status: WorkspaceStatus.Archived },
        2,
      );
      const retired = ws(
        'retired',
        { parentWorkspaceId: 'parent', status: WorkspaceStatus.Retired },
        3,
      );
      expect(
        shape(buildLineageRows('current', [parent, current, deleted, deleting, archived, retired])),
      ).toEqual([
        ['parent', 'parent', 0],
        ['current', 'current', 1],
        ['archived', 'sibling', 1],
        ['retired', 'sibling', 1],
      ]);
    });

    it('hides siblings when the parent is hidden', () => {
      const deletedParent = ws('parent', { status: WorkspaceStatus.Deleted });
      expect(shape(buildLineageRows('current', [deletedParent, current, older, elder]))).toEqual([
        ['current', 'current', 0],
        ['older', 'child', 1],
      ]);
      expect(buildLineageRows('current', [deletedParent, current, elder])).toEqual([]);
      expect(buildLineageRows('current', [current, elder])).toEqual([]);
    });

    it('has no siblings without a parent id', () => {
      const orphanA = ws('current');
      const orphanB = ws('other');
      expect(buildLineageRows('current', [orphanA, orphanB])).toEqual([]);
    });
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

  it('keeps the parent of a matching sibling', () => {
    const withSibling = buildLineageRows('current', [
      ws('parent', { title: 'Parent work' }),
      ws('current', { title: 'Current work', parentWorkspaceId: 'parent' }),
      ws('a', { title: 'Fix login', parentWorkspaceId: 'current' }, 2),
      ws('s', { title: 'Sibling docs', parentWorkspaceId: 'parent' }, 3),
    ]);
    expect(filterLineageRows(withSibling, 'sibling').map((row) => row.workspace.id)).toEqual([
      'parent',
      's',
    ]);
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

  it('carries the parent line past the children down to the siblings', () => {
    const rows = buildLineageRows('current', [
      ...family,
      ws('s1', { parentWorkspaceId: 'parent' }, 4),
      ws('s2', { parentWorkspaceId: 'parent' }, 5),
    ]);
    expect(gutter(rows)).toEqual([
      ['', false, true],
      ['tee', true, true],
      ['pipe tee', true, false],
      ['pipe elbow', true, false],
      ['tee', true, false],
      ['elbow', true, false],
    ]);
  });

  it('keeps the parent line through the current workspace and its children to a later sibling', () => {
    const rows = buildLineageRows('current', [
      ws('parent'),
      ws('early', { parentWorkspaceId: 'parent' }, 1),
      ws('current', { parentWorkspaceId: 'parent' }, 2),
      ws('a', { parentWorkspaceId: 'current' }, 3),
      ws('b', { parentWorkspaceId: 'current' }, 4),
      ws('late', { parentWorkspaceId: 'parent' }, 5),
    ]);
    expect(rows.map((row) => row.workspace.id)).toEqual([
      'parent',
      'early',
      'current',
      'a',
      'b',
      'late',
    ]);
    expect(gutter(rows)).toEqual([
      ['', false, true],
      ['tee', true, false],
      ['tee', true, true],
      ['pipe tee', true, false],
      ['pipe elbow', true, false],
      ['elbow', true, false],
    ]);
  });

  it('closes the tree at the current workspace when it is the youngest child', () => {
    const rows = buildLineageRows('current', [
      ws('parent'),
      ws('early', { parentWorkspaceId: 'parent' }, 1),
      ws('current', { parentWorkspaceId: 'parent' }, 2),
      ws('a', { parentWorkspaceId: 'current' }, 3),
    ]);
    expect(rows.map((row) => row.workspace.id)).toEqual(['parent', 'early', 'current', 'a']);
    expect(gutter(rows)).toEqual([
      ['', false, true],
      ['tee', true, false],
      ['elbow', true, true],
      ['blank elbow', true, false],
    ]);
  });

  it('keeps a matching later sibling and the parent, dropping the current subtree', () => {
    const rows = buildLineageRows('current', [
      ws('parent', { title: 'Parent work' }),
      ws('early', { title: 'Early docs', parentWorkspaceId: 'parent' }, 1),
      ws('current', { title: 'Current work', parentWorkspaceId: 'parent' }, 2),
      ws('a', { title: 'Fix login', parentWorkspaceId: 'current' }, 3),
      ws('late', { title: 'Late docs', parentWorkspaceId: 'parent' }, 4),
    ]);
    const kept = filterLineageRows(rows, 'docs');
    expect(kept.map((row) => row.workspace.id)).toEqual(['parent', 'early', 'late']);
    expect(gutter(kept)).toEqual([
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
