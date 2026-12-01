/**
 * Workspace lineage (PROTOCOL `methods/workspace.md` → "Workspace lineage"): a workspace may
 * record the workspace it started from (`parentWorkspaceId`). Children are derived from the
 * rows the client already holds. Gated on `server.capabilities.workspaceLineage: 1`.
 */
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';

/** `workspace-prefill` keys that put the parent chip on the New Workspace dialog. */
interface ParentWorkspacePrefill {
  parentWorkspaceId: string;
  parentWorkspaceTitle: string;
}

export interface ParentWorkspaceChip {
  id: string;
  title: string;
}

/** A row the client should show: not deleted and not in a delete grace window. */
function isLineageVisible(workspace: Workspace | undefined): workspace is Workspace {
  return (
    !!workspace && workspace.status !== WorkspaceStatusEnum.Deleted && !workspace.pendingDeleteAt
  );
}

/** Whether "New workspace from this" can start from `workspace` (never the Assistant). */
export function canStartFromWorkspace(workspace: Workspace | undefined): workspace is Workspace {
  return isLineageVisible(workspace) && workspace.id !== CHIEF_WORKSPACE_ID;
}

/**
 * The `workspace-prefill` entry for "New workspace from this": the parent chip, the parent's
 * repository, and the parent's branch as the base branch. A plain-folder parent preselects
 * its folder; a parent without a local repository path only sets the chip.
 */
export function prefillForParent(parent: Workspace): Record<string, unknown> {
  const chip: ParentWorkspacePrefill = {
    parentWorkspaceId: parent.id,
    parentWorkspaceTitle: parent.title,
  };
  const repoPath = parent.repositoryPath?.trim();
  if (!repoPath) return { ...chip };
  if (parent.plainFolder === true) return { ...chip, repoPath, plainFolder: true };
  const branch = parent.branch?.trim();
  return { ...chip, repoPath, ...(branch ? { branch } : {}) };
}

/** The parent chip a `workspace-prefill` entry asks for, or null. */
export function readParentPrefill(data: unknown): ParentWorkspaceChip | null {
  if (!data || typeof data !== 'object') return null;
  const { parentWorkspaceId: id, parentWorkspaceTitle: title } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !id.trim()) return null;
  return { id, title: typeof title === 'string' && title.trim() ? title : id };
}

type LineageRole = 'parent' | 'current' | 'child';

export interface LineageRow {
  workspace: Workspace;
  role: LineageRole;
  /** Tree indentation: 0 for the top row. */
  depth: number;
}

function byCreatedAt(a: Workspace, b: Workspace): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/**
 * The Related tree for `currentId`: the parent, then the current workspace indented, then
 * its children indented again. Without a visible parent the current workspace is the root.
 * Deleted relatives are left out (an id naming no visible workspace is no parent); archived
 * and retired ones stay. Empty when the workspace has neither, so the section hides.
 */
export function buildLineageRows(
  currentId: string,
  workspaces: readonly Workspace[],
): LineageRow[] {
  const current = workspaces.find((workspace) => workspace.id === currentId);
  if (!current) return [];
  const parentId = current.parentWorkspaceId;
  const parent = parentId
    ? workspaces.find((workspace) => workspace.id === parentId && parentId !== currentId)
    : undefined;
  const children = workspaces
    .filter(
      (workspace) =>
        workspace.parentWorkspaceId === currentId &&
        workspace.id !== currentId &&
        isLineageVisible(workspace),
    )
    .sort(byCreatedAt);
  if (isLineageVisible(parent)) {
    return [
      { workspace: parent, role: 'parent', depth: 0 },
      { workspace: current, role: 'current', depth: 1 },
      ...children.map((workspace) => ({ workspace, role: 'child' as const, depth: 2 })),
    ];
  }
  if (!children.length) return [];
  return [
    { workspace: current, role: 'current', depth: 0 },
    ...children.map((workspace) => ({ workspace, role: 'child' as const, depth: 1 })),
  ];
}

/**
 * Rows whose title matches `query` (case-insensitive), keeping each match's ancestors so its
 * place in the tree stays visible. A blank query keeps every row.
 */
export function filterLineageRows(rows: readonly LineageRow[], query: string): LineageRow[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...rows];
  const keep = new Set<number>();
  rows.forEach((row, index) => {
    if (!row.workspace.title.toLocaleLowerCase().includes(needle)) return;
    keep.add(index);
    let depth = row.depth;
    for (let i = index - 1; i >= 0 && depth > 0; i--) {
      if (rows[i].depth < depth) {
        keep.add(i);
        depth = rows[i].depth;
      }
    }
  });
  return rows.filter((_, index) => keep.has(index));
}

/** One indent column of a row's tree gutter, like a file tree. */
export type LineageGutterCell = 'blank' | 'pipe' | 'tee' | 'elbow';

export interface LineageGutter {
  /** Columns left of the row's own status dot; the last one joins the row. */
  cells: LineageGutterCell[];
  /** Arrowhead on the row's connector: right, pointing at this child row. */
  arrow: 'right' | null;
  /**
   * Line from the row's own status dot down to the rows nested under it. `arrow` ends it with
   * an arrowhead under the dot pointing up at this row: the current workspace's link to its
   * parent.
   */
  stem: 'line' | 'arrow' | null;
}

/**
 * Tree connectors for `rows` (in display order, possibly filtered). The current workspace's
 * connector points up at its parent; each child's connector points at the child.
 */
export function lineageGutters(rows: readonly LineageRow[]): LineageGutter[] {
  const levels = rows.map((row) => row.depth);
  // Column `c` continues below row `i` while a later row sits at level `c + 1` before
  // the branch closes (a row at level `c` or shallower).
  const continues = (index: number, column: number) => {
    for (let next = index + 1; next < levels.length; next++) {
      if (levels[next] <= column) return false;
      if (levels[next] === column + 1) return true;
    }
    return false;
  };
  return rows.map((row, index) => {
    const level = levels[index];
    const cells = Array.from({ length: level }, (_, column): LineageGutterCell => {
      const more = continues(index, column);
      if (column < level - 1) return more ? 'pipe' : 'blank';
      return more ? 'tee' : 'elbow';
    });
    const arrow = level > 0 && row.role === 'child' ? 'right' : null;
    const next =
      index + 1 < rows.length && levels[index + 1] === level + 1 ? rows[index + 1] : null;
    const stem = !next ? null : next.role === 'current' ? 'arrow' : 'line';
    return { cells, arrow, stem };
  });
}
