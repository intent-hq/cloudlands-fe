/**
 * Home's Lineage view model (workspace lineage, `Workspace.parentWorkspaceId`): workspaces drawn
 * as sideways trees. Roots sit in the first column; a workspace's first child sits on its row in
 * the next column and later siblings stack below. Positions are grid cells, so connectors and
 * cards share one grid.
 */
import { compareByCreatedAt } from '$features/workspace-lineage/workspace-lineage';
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';

/** Rows between two trees, as a fraction of a row. */
const TREE_GAP_ROWS = 0.35;

export interface HomeLineageNode {
  workspace: Workspace;
  column: number;
  row: number;
  /** Kept only as an ancestor or descendant of a match: drawn faded, as context. */
  context: boolean;
}

interface HomeLineageLink {
  parentId: string;
  childId: string;
}

export interface HomeLineageLayout {
  nodes: HomeLineageNode[];
  links: HomeLineageLink[];
  columns: number;
  rows: number;
}

function visible(workspace: Workspace): boolean {
  return workspace.status !== WorkspaceStatusEnum.Deleted && !workspace.pendingDeleteAt;
}

/** Children by parent id among `workspaces`; a parent id naming no row has no children here. */
function childrenIndex(workspaces: readonly Workspace[]): Map<string, Workspace[]> {
  const ids = new Set<string>(workspaces.map((workspace) => workspace.id));
  const index = new Map<string, Workspace[]>();
  for (const workspace of workspaces) {
    const parentId = workspace.parentWorkspaceId;
    if (!parentId || parentId === workspace.id || !ids.has(parentId)) continue;
    index.set(parentId, [...(index.get(parentId) ?? []), workspace]);
  }
  for (const children of index.values()) children.sort(compareByCreatedAt);
  return index;
}

/** The workspaces with a parent or a child among `workspaces` (deleted rows do not count). */
function homeLineageMembers(workspaces: readonly Workspace[]): Workspace[] {
  const shown = workspaces.filter(visible);
  const children = childrenIndex(shown);
  const ids = new Set<string>(shown.map((workspace) => workspace.id));
  return shown.filter(
    (workspace) =>
      (!!workspace.parentWorkspaceId &&
        workspace.parentWorkspaceId !== workspace.id &&
        ids.has(workspace.parentWorkspaceId)) ||
      children.has(workspace.id),
  );
}

/** Home offers the Lineage view only when some workspace in scope has a parent or a child. */
function hasHomeLineage(workspaces: readonly Workspace[]): boolean {
  return homeLineageMembers(workspaces).length > 0;
}

/**
 * Lay out the lineage trees of `workspaces` (Home's scope, in Home's order: roots keep it).
 * Matches of the Home filter and search (`matchIds`) keep both their ancestors and their
 * descendants; any relative that does not match is drawn faded as context.
 */
export function layoutHomeLineage(
  workspaces: readonly Workspace[],
  matchIds: ReadonlySet<string>,
): HomeLineageLayout {
  const members = homeLineageMembers(workspaces);
  const byId = new Map<string, Workspace>(members.map((workspace) => [workspace.id, workspace]));
  const children = childrenIndex(members);
  const keep = new Set<string>();
  const descendantsVisited = new Set<string>();
  for (const workspace of members) {
    if (!matchIds.has(workspace.id)) continue;
    const seen = new Set<string>();
    for (
      let current: Workspace | undefined = workspace;
      current && !seen.has(current.id);
      current = current.parentWorkspaceId ? byId.get(current.parentWorkspaceId) : undefined
    ) {
      seen.add(current.id);
      keep.add(current.id);
    }
    const stack: Workspace[] = [workspace];
    while (stack.length) {
      const current = stack.pop();
      if (!current || descendantsVisited.has(current.id)) continue;
      descendantsVisited.add(current.id);
      keep.add(current.id);
      for (const child of children.get(current.id) ?? []) {
        if (!descendantsVisited.has(child.id)) stack.push(child);
      }
    }
  }

  const nodes: HomeLineageNode[] = [];
  const links: HomeLineageLink[] = [];
  const placed = new Set<string>();
  let row = 0;
  let columns = 0;
  const visit = (workspace: Workspace, column: number) => {
    placed.add(workspace.id);
    nodes.push({ workspace, column, row, context: !matchIds.has(workspace.id) });
    columns = Math.max(columns, column + 1);
    const kept = (children.get(workspace.id) ?? []).filter(
      (child) => keep.has(child.id) && !placed.has(child.id),
    );
    if (!kept.length) {
      row += 1;
      return;
    }
    for (const child of kept) {
      links.push({ parentId: workspace.id, childId: child.id });
      visit(child, column + 1);
    }
  };
  const isRoot = (workspace: Workspace) =>
    !workspace.parentWorkspaceId || !byId.has(workspace.parentWorkspaceId);
  for (const root of members.filter((workspace) => isRoot(workspace) && keep.has(workspace.id))) {
    if (nodes.length) row += TREE_GAP_ROWS;
    visit(root, 0);
  }
  return { nodes, links, columns, rows: row };
}

/**
 * The Home view to show: Lineage is offered only with the `workspaceLineage` capability and a
 * workspace in scope that has a parent or a child; a saved Lineage choice falls back to Board.
 */
export function homeLineageView<View extends string>(
  view: View | 'lineage',
  workspaces: readonly Workspace[],
  lineageSupported: boolean,
): { available: boolean; view: View | 'lineage' | 'board' } {
  const available = lineageSupported && hasHomeLineage(workspaces);
  return { available, view: view === 'lineage' && !available ? 'board' : view };
}

/**
 * The faded context cards the Lineage view draws (non-matching ancestors and descendants of a
 * match). Home selects and previews them like any card, so they join its selectable workspaces.
 */
export function homeLineageContext(
  view: string,
  workspaces: readonly Workspace[],
  matches: readonly Workspace[],
): Workspace[] {
  if (view !== 'lineage') return [];
  const matchIds = new Set<string>(matches.map((workspace) => workspace.id));
  return layoutHomeLineage(workspaces, matchIds)
    .nodes.filter((node) => node.context)
    .map((node) => node.workspace);
}
