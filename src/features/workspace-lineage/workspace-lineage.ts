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
 * The `workspace-prefill` entry for "New workspace from this": the parent chip and the parent's
 * repository. The base branch stays the repository's default: most children start new work
 * rather than extend the parent's branch. A plain-folder parent preselects its folder; a parent
 * without a local repository path only sets the chip.
 */
export function prefillForParent(parent: Workspace): Record<string, unknown> {
  const chip: ParentWorkspacePrefill = {
    parentWorkspaceId: parent.id,
    parentWorkspaceTitle: parent.title,
  };
  const repoPath = parent.repositoryPath?.trim();
  if (!repoPath) return { ...chip };
  return parent.plainFolder === true
    ? { ...chip, repoPath, plainFolder: true }
    : { ...chip, repoPath };
}

/** The parent chip a `workspace-prefill` entry asks for, or null. */
export function readParentPrefill(data: unknown): ParentWorkspaceChip | null {
  if (!data || typeof data !== 'object') return null;
  const { parentWorkspaceId: id, parentWorkspaceTitle: title } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !id.trim()) return null;
  return { id, title: typeof title === 'string' && title.trim() ? title : id };
}

type LineageRole = 'parent' | 'current' | 'child' | 'sibling';

export interface LineageRow {
  workspace: Workspace;
  role: LineageRole;
  /** Tree indentation: 0 for the top row. */
  depth: number;
}

/** `createdAt` as epoch ms; a missing or unparseable time sorts last. */
function createdAtTime(createdAt: string | undefined): number {
  const time = Date.parse(createdAt ?? '');
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * Lineage order, oldest first: compares `createdAt` as a time (so precision and offsets do
 * not matter), puts a missing or invalid time last, and breaks ties by id. Shared by Related
 * and Home's Lineage view so both list a family the same way.
 */
export function compareByCreatedAt(
  a: Pick<Workspace, 'id' | 'createdAt'>,
  b: Pick<Workspace, 'id' | 'createdAt'>,
): number {
  const left = createdAtTime(a.createdAt);
  const right = createdAtTime(b.createdAt);
  if (left !== right) return left < right ? -1 : 1;
  return a.id.localeCompare(b.id);
}

/** Visible workspaces other than `selfId` that name `parentId` as parent, oldest first. */
function visibleChildrenOf(
  parentId: string,
  selfId: string,
  workspaces: readonly Workspace[],
): Workspace[] {
  return workspaces
    .filter(
      (workspace) =>
        workspace.parentWorkspaceId === parentId &&
        workspace.id !== selfId &&
        workspace.id !== parentId &&
        isLineageVisible(workspace),
    )
    .sort(compareByCreatedAt);
}

/**
 * The Related tree for `currentId`: the parent, then all of its children (the current
 * workspace and its siblings) indented, oldest first by `createdAt` (ties by id), so the
 * order matches other views. The current workspace's own children follow it, indented
 * again, wherever it falls; siblings never list children of their own. Without a visible
 * parent the current workspace is the root and no siblings show.
 * Deleted relatives are left out (an id naming no visible workspace is no parent); archived
 * and retired ones stay. Empty when the workspace has no relatives, so the section hides.
 */
export function buildLineageRows(
  currentId: string,
  workspaces: readonly Workspace[],
): LineageRow[] {
  const current = workspaces.find((workspace) => workspace.id === currentId);
  if (!current) return [];
  const parentId = current.parentWorkspaceId !== currentId ? current.parentWorkspaceId : undefined;
  const parent = parentId ? workspaces.find((workspace) => workspace.id === parentId) : undefined;
  const children = visibleChildrenOf(currentId, currentId, workspaces);
  if (parentId && isLineageVisible(parent)) {
    const generation = [current, ...visibleChildrenOf(parentId, currentId, workspaces)].sort(
      compareByCreatedAt,
    );
    return [
      { workspace: parent, role: 'parent', depth: 0 },
      ...generation.flatMap((workspace): LineageRow[] =>
        workspace === current
          ? [
              { workspace: current, role: 'current', depth: 1 },
              ...children.map((child) => ({ workspace: child, role: 'child' as const, depth: 2 })),
            ]
          : [{ workspace, role: 'sibling', depth: 1 }],
      ),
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
type LineageGutterCell = 'blank' | 'pipe' | 'tee' | 'elbow';

export interface LineageGutter {
  /** Columns left of the row's own status icon; the last one branches to the row. */
  cells: LineageGutterCell[];
  /** The row hangs from a row above: a short line runs into its icon from the left. */
  fromParent: boolean;
  /** Rows nested under this one follow: a line runs down from its icon. */
  toChildren: boolean;
}

/**
 * Tree connectors for `rows` (in display order, possibly filtered), on a column grid: each
 * line runs through a cell centre, so it meets the status icon of the row it belongs to.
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
  return levels.map((level, index) => ({
    cells: Array.from({ length: level }, (_, column): LineageGutterCell => {
      const more = continues(index, column);
      if (column < level - 1) return more ? 'pipe' : 'blank';
      return more ? 'tee' : 'elbow';
    }),
    fromParent: level > 0,
    toChildren: levels[index + 1] === level + 1,
  }));
}

/**
 * Whether a workspace surface asks the daemon for retired (purged) rows, which the live list
 * leaves out. Only the active surface asks, and only when Related shows or the workspace names
 * a parent the store does not hold (it may be purged), so a purged-only relative still shows.
 */
export function shouldLoadRetiredRelatives(input: {
  surfaceActive: boolean;
  relatedShown: boolean;
  parentMissing: boolean;
}): boolean {
  return input.surfaceActive && (input.relatedShown || input.parentMissing);
}
