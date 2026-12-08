import { describe, expect, it } from 'vitest';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import { homeLineageContext, homeLineageView, layoutHomeLineage } from './home-lineage-layout';

const hasHomeLineage = (workspaces: Workspace[]) =>
  homeLineageView('list', workspaces, true).available;
const memberIds = (workspaces: Workspace[]) =>
  layoutHomeLineage(
    workspaces,
    new Set<string>(workspaces.map((workspace) => workspace.id)),
  ).nodes.map((node) => node.workspace.id);

function ws(id: string, parent?: string, day = 1, overrides: Partial<Workspace> = {}) {
  return createMockWorkspace({
    id: WorkspaceId(id),
    title: id,
    createdAt: `2026-11-${String(day).padStart(2, '0')}T00:00:00Z`,
    ...(parent ? { parentWorkspaceId: parent } : {}),
    ...overrides,
  });
}

const all = (workspaces: Workspace[]) =>
  new Set<string>(workspaces.map((workspace) => workspace.id));
const cells = (workspaces: Workspace[], matches: ReadonlySet<string> = all(workspaces)) =>
  layoutHomeLineage(workspaces, matches).nodes.map(({ workspace, column, row, context }) => [
    workspace.id,
    column,
    row,
    context,
  ]);

// root ─┬─ a ── a1
//       └─ b
// other ── c
const tree = [
  ws('root'),
  ws('b', 'root', 3),
  ws('a', 'root', 2),
  ws('a1', 'a', 4),
  ws('lonely'),
  ws('other'),
  ws('c', 'other', 5),
];

describe('lineage members', () => {
  it('keeps workspaces with a parent or a child and leaves the rest out', () => {
    expect(memberIds(tree).sort()).toEqual(['a', 'a1', 'b', 'c', 'other', 'root']);
    expect(hasHomeLineage(tree)).toBe(true);
    expect(hasHomeLineage([ws('lonely'), ws('alone')])).toBe(false);
  });

  it('treats a parent that is not in scope or is deleted as no parent', () => {
    expect(hasHomeLineage([ws('orphan', 'gone')])).toBe(false);
    expect(
      hasHomeLineage([ws('p', undefined, 1, { status: WorkspaceStatus.Deleted }), ws('k', 'p')]),
    ).toBe(false);
    expect(
      hasHomeLineage([
        ws('p', undefined, 1, { pendingDeleteAt: '2026-12-01T00:00:00Z' }),
        ws('k', 'p'),
      ]),
    ).toBe(false);
  });
});

describe('layoutHomeLineage', () => {
  it('puts roots first, a first child on its parent row and later siblings below', () => {
    expect(cells(tree)).toEqual([
      ['root', 0, 0, false],
      ['a', 1, 0, false],
      ['a1', 2, 0, false],
      ['b', 1, 1, false],
      ['other', 0, 2.35, false],
      ['c', 1, 2.35, false],
    ]);
    const layout = layoutHomeLineage(tree, all(tree));
    expect(layout.columns).toBe(3);
    expect(layout.rows).toBe(3.35);
    expect(layout.links).toEqual([
      { parentId: 'root', childId: 'a' },
      { parentId: 'a', childId: 'a1' },
      { parentId: 'root', childId: 'b' },
      { parentId: 'other', childId: 'c' },
    ]);
  });

  it('keeps the ancestors of a match as context and drops the rest', () => {
    expect(cells(tree, new Set(['a1']))).toEqual([
      ['root', 0, 0, true],
      ['a', 1, 0, true],
      ['a1', 2, 0, false],
    ]);
  });

  it('keeps the descendants of a match as context and drops unrelated trees', () => {
    expect(cells(tree, new Set(['other']))).toEqual([
      ['other', 0, 0, false],
      ['c', 1, 0, true],
    ]);
    expect(cells(tree, new Set(['root']))).toEqual([
      ['root', 0, 0, false],
      ['a', 1, 0, true],
      ['a1', 2, 0, true],
      ['b', 1, 1, true],
    ]);
  });

  it('keeps both ancestors and descendants of a middle match while dropping siblings', () => {
    expect(cells(tree, new Set(['a']))).toEqual([
      ['root', 0, 0, true],
      ['a', 1, 0, false],
      ['a1', 2, 0, true],
    ]);
  });

  it('keeps every descendant of a matching ancestor even when a deeper match precedes it', () => {
    const branch = [
      ws('a1', 'a', 3),
      ws('a2', 'a', 4),
      ws('a', 'root', 2),
      ws('root', undefined, 1),
    ];
    expect(cells(branch, new Set(['a1', 'root']))).toEqual([
      ['root', 0, 0, false],
      ['a', 1, 0, true],
      ['a1', 2, 0, false],
      ['a2', 2, 1, true],
    ]);
  });

  it('draws nothing when no lineage workspace matches', () => {
    expect(layoutHomeLineage(tree, new Set(['lonely']))).toEqual({
      nodes: [],
      links: [],
      columns: 0,
      rows: 0,
    });
  });

  it('stacks siblings by creation time, not by timestamp text', () => {
    const family = [
      ws('root'),
      ws('a-undated', 'root', 1, { createdAt: 'invalid' }),
      ws('b-fraction', 'root', 1, { createdAt: '2026-11-02T00:00:05.123Z' }),
      ws('c-whole', 'root', 1, { createdAt: '2026-11-02T00:00:05Z' }),
      ws('d-offset', 'root', 1, { createdAt: '2026-11-02T01:00:00+02:00' }),
    ];
    expect(cells(family)).toEqual([
      ['root', 0, 0, false],
      ['d-offset', 1, 0, false],
      ['c-whole', 1, 1, false],
      ['b-fraction', 1, 2, false],
      ['a-undated', 1, 3, false],
    ]);
  });

  it('roots a workspace whose parent is out of scope', () => {
    const scoped = [ws('mid', 'outside'), ws('leaf', 'mid', 2)];
    expect(cells(scoped)).toEqual([
      ['mid', 0, 0, false],
      ['leaf', 1, 0, false],
    ]);
  });
});

describe('homeLineageView', () => {
  it('offers Lineage only with the capability and a workspace that has a relative', () => {
    expect(homeLineageView('lineage', tree, true)).toEqual({ available: true, view: 'lineage' });
    expect(homeLineageView('list', tree, true)).toEqual({ available: true, view: 'list' });
  });

  it('falls back to Board when lineage disappears while it is selected', () => {
    expect(homeLineageView('lineage', [ws('lonely')], true)).toEqual({
      available: false,
      view: 'board',
    });
    expect(homeLineageView('lineage', tree, false)).toEqual({ available: false, view: 'board' });
    expect(homeLineageView('list', [ws('lonely')], true)).toEqual({
      available: false,
      view: 'list',
    });
  });
});

describe('homeLineageContext', () => {
  const root = ws('root');
  const child = ws('child', 'root', 2);
  const leaf = ws('leaf', 'child', 3);
  const scope = [root, child, leaf, ws('alone')];

  it('returns faded ancestors and descendants of a match, so a click resolves their preview', () => {
    const ancestorSelectable = [leaf, ...homeLineageContext('lineage', scope, [leaf])];
    expect(ancestorSelectable.map((workspace) => workspace.id)).toEqual(['leaf', 'root', 'child']);
    expect(ancestorSelectable.find((workspace) => workspace.id === 'root')).toBe(root);

    const descendantSelectable = [root, ...homeLineageContext('lineage', scope, [root])];
    expect(descendantSelectable.map((workspace) => workspace.id)).toEqual([
      'root',
      'child',
      'leaf',
    ]);
    expect(descendantSelectable.find((workspace) => workspace.id === 'leaf')).toBe(leaf);

    expect(homeLineageContext('lineage', scope, [child]).map((workspace) => workspace.id)).toEqual([
      'root',
      'leaf',
    ]);
  });

  it('adds nothing outside the Lineage view or when every drawn card matches', () => {
    expect(homeLineageContext('board', scope, [leaf])).toEqual([]);
    expect(homeLineageContext('lineage', scope, scope)).toEqual([]);
  });
});
