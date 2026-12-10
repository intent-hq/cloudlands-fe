<!--
  The sidebar's Related section body (workspace lineage): the parent, then its children (the
  current workspace and its siblings) indented, oldest first, with the current workspace's
  own children indented again under it; without a parent the current one is the root.
  Tree lines sit on a fixed column grid: one cell per depth, the status icon centred in its
  own cell, every line through a cell centre, so lines meet the icons. Rows open their
  workspace; the current one is bold and shaded and does nothing. Archived and purged rows
  keep Home's pills.
-->
<script lang="ts">
  import { ListView } from '$lib/components/patterns/collection';
  import { Badge } from '$lib/components/ui/badge';
  import WorkspaceStatusIcon from '$lib/components/workspace/WorkspaceStatusIcon.svelte';
  import {
    getWorkspaceStatusPresentation,
    resolveWorkspaceStatusState,
  } from '$lib/components/workspace/utils/workspace-status-presentation';
  import HomeWorkspacePurgedBadge from '$features/home/HomeWorkspacePurgedBadge.svelte';
  import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { filterLineageRows, lineageGutters, type LineageRow } from './workspace-lineage';

  let {
    rows,
    searchQuery = '',
    onOpen,
  }: {
    rows: readonly LineageRow[];
    searchQuery?: string;
    onOpen: (workspaceId: string) => void;
  } = $props();

  const visibleRows = $derived(filterLineageRows(rows, searchQuery));
  const gutters = $derived(lineageGutters(visibleRows));
  const currentKeys = $derived(
    rows.filter((row) => row.role === 'current').map((row) => row.workspace.id),
  );
  const workspaceTitle = (workspace: Workspace) =>
    workspace.title?.trim() || m.layout_workspaceTabStrip_untitled_label();
</script>

<ListView
  items={visibleRows}
  getKey={(row) => row.workspace.id}
  getText={(row) => workspaceTitle(row.workspace)}
  selectable="single"
  selectedKeys={currentKeys}
  selectionAppearance="indicator"
  onActivate={(row) => {
    if (row.role !== 'current') onOpen(row.workspace.id);
  }}
  ariaLabel={m.workspace_lineage_related_label()}
  virtualize={false}
  class="overflow-visible"
  data-related-workspaces
>
  {#snippet row({ item, index })}
    {@const statusState = resolveWorkspaceStatusState(item.workspace)}
    {@const gutter = gutters[index]}
    <div
      class="related-row flex h-7 min-w-0 items-center px-1.5 type-caption text-foreground"
      data-related-workspace={item.workspace.id}
      data-related-role={item.role}
      data-related-depth={item.depth}
      data-related-connectors={gutter.cells.join(' ') || undefined}
      aria-current={item.role === 'current' ? 'page' : undefined}
    >
      {#each gutter.cells as cell, column (column)}
        <span class="tree-cell" data-tree-cell={cell} aria-hidden="true"></span>
      {/each}
      <span
        class="tree-node"
        class:tree-node-in={gutter.fromParent}
        class:tree-node-down={gutter.toChildren}
      >
        <WorkspaceStatusIcon status={statusState} size={14} decorative />
        <span class="sr-only">{getWorkspaceStatusPresentation(statusState).accessibleName}</span>
      </span>
      <span class="min-w-0 flex-1 truncate" class:font-semibold={item.role === 'current'}
        >{workspaceTitle(item.workspace)}</span
      >
      {#if item.workspace.status === WorkspaceStatusEnum.Archived}
        <Badge
          size="compact"
          class="ml-2 shrink-0 text-muted-foreground"
          data-related-workspace-archived>{m.workspace_lineage_related_archived_label()}</Badge
        >
      {/if}
      {#if item.workspace.status === WorkspaceStatusEnum.Retired}
        <span class="ml-2 flex shrink-0">
          <HomeWorkspacePurgedBadge workspace={item.workspace} />
        </span>
      {/if}
    </div>
  {/snippet}
  {#snippet empty()}
    <p class="px-2 py-1.5 type-caption text-muted-foreground" data-related-workspaces-empty>
      {m.workspace_lineage_related_noMatch_label()}
    </p>
  {/snippet}
</ListView>

<style>
  /* One grid for cells and icons: every line runs through a cell centre. */
  .related-row {
    --tree-cell: 1rem;
    --tree-line: hsl(var(--muted-foreground) / 0.45);
    /* Lines stop this far from an icon centre, leaving a small gap around the icon. */
    --tree-node-gap: 7px;
  }

  /* The current workspace: bold, on a subtle shade that reads on the panel in both themes. */
  .related-row[aria-current='page'] {
    border-radius: var(--radius-row);
    background-color: hsl(var(--foreground) / 0.06);
  }

  .tree-cell,
  .tree-node {
    position: relative;
    flex: none;
    align-self: stretch;
    width: var(--tree-cell);
  }

  .tree-node {
    display: flex;
    align-items: center;
    justify-content: center;
    margin-right: 0.5rem;
  }

  .tree-cell::before,
  .tree-cell::after,
  .tree-node::before,
  .tree-node::after {
    position: absolute;
    background-color: var(--tree-line);
    pointer-events: none;
  }

  /* Vertical through the cell centre: full height, or the top half for an elbow. */
  .tree-cell[data-tree-cell='pipe']::before,
  .tree-cell[data-tree-cell='tee']::before,
  .tree-cell[data-tree-cell='elbow']::before {
    content: '';
    top: 0;
    bottom: 0;
    left: calc(50% - 0.5px);
    width: 1px;
  }

  .tree-cell[data-tree-cell='elbow']::before {
    bottom: 50%;
  }

  /* Branch from the cell centre to its right edge, towards the row's icon. */
  .tree-cell[data-tree-cell='tee']::after,
  .tree-cell[data-tree-cell='elbow']::after {
    content: '';
    top: calc(50% - 0.5px);
    left: 50%;
    right: 0;
    height: 1px;
  }

  /* The branch continues into the icon cell and stops short of the icon. */
  .tree-node-in::before {
    content: '';
    top: calc(50% - 0.5px);
    left: 0;
    right: calc(50% + var(--tree-node-gap));
    height: 1px;
  }

  /* Down from under the icon to the nested rows. */
  .tree-node-down::after {
    content: '';
    top: calc(50% + var(--tree-node-gap));
    bottom: 0;
    left: calc(50% - 0.5px);
    width: 1px;
  }

  @media (forced-colors: active) {
    .related-row {
      --tree-line: CanvasText;
    }
  }
</style>
