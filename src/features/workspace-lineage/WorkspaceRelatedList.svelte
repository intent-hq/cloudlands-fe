<!--
  The sidebar's Related section body (workspace lineage): the parent, the current workspace
  indented, then its children indented again; without a parent the current one is the root.
  Connector lines point up at the parent and at each child. Rows open their workspace; the
  current one is bold and does nothing. Archived and purged rows keep Home's pills.
-->
<script lang="ts">
  import { ListRow, ListView } from '$lib/components/patterns/collection';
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
  /** Indent column width (px); each connector runs under the parent row's status dot. */
  const COLUMN = 18;
  const INSET = 8;
  const DOT_CENTER = 7;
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
    <ListRow
      class="relative min-h-8 gap-2 py-1 pr-2"
      style="padding-left: {INSET + gutter.cells.length * COLUMN}px"
      data-related-workspace={item.workspace.id}
      data-related-role={item.role}
      data-related-depth={item.depth}
      data-related-connectors={gutter.cells.join(' ') || undefined}
      data-related-arrow={gutter.arrow ?? undefined}
      data-related-stem={gutter.stem ?? undefined}
      aria-current={item.role === 'current' ? 'page' : undefined}
    >
      {#snippet leading()}
        {#each gutter.cells as cell, column (column)}
          {@const x = INSET + column * COLUMN + DOT_CENTER}
          {@const last = column === gutter.cells.length - 1}
          {#if cell !== 'blank'}
            <span
              class="tree-line tree-vertical"
              class:tree-half={cell === 'elbow'}
              style:left="{x}px"
              aria-hidden="true"
            ></span>
          {/if}
          {#if cell === 'tee' || cell === 'elbow'}
            <span
              class="tree-line tree-arm"
              style:left="{x}px"
              style:width="{COLUMN - DOT_CENTER - 1}px"
              aria-hidden="true"
            ></span>
            {#if last && gutter.arrow === 'right'}
              <span
                class="tree-arrow tree-arrow-right"
                style:left="{x + COLUMN - DOT_CENTER - 1}px"
                aria-hidden="true"
              ></span>
            {/if}
          {/if}
        {/each}
        {#if gutter.stem}
          {@const x = INSET + gutter.cells.length * COLUMN + DOT_CENTER}
          <span class="tree-line tree-stem" style:left="{x}px" aria-hidden="true"></span>
          {#if gutter.stem === 'arrow'}
            <span class="tree-arrow tree-arrow-up" style:left="{x}px" aria-hidden="true"></span>
          {/if}
        {/if}
        <WorkspaceStatusIcon status={statusState} size={14} decorative />
        <span class="sr-only">{getWorkspaceStatusPresentation(statusState).accessibleName}</span>
      {/snippet}
      {#snippet title()}<span class:font-semibold={item.role === 'current'}
          >{workspaceTitle(item.workspace)}</span
        >{/snippet}
      {#snippet trailing()}
        {#if item.workspace.status === WorkspaceStatusEnum.Archived}
          <Badge
            size="compact"
            class="shrink-0 text-muted-foreground"
            data-related-workspace-archived>{m.workspace_lineage_related_archived_label()}</Badge
          >
        {/if}
        <HomeWorkspacePurgedBadge workspace={item.workspace} />
      {/snippet}
    </ListRow>
  {/snippet}
  {#snippet empty()}
    <p class="px-2 py-1.5 type-caption text-muted-foreground" data-related-workspaces-empty>
      {m.workspace_lineage_related_noMatch_label()}
    </p>
  {/snippet}
</ListView>

<style>
  .tree-line {
    position: absolute;
    pointer-events: none;
    background-color: hsl(var(--border));
  }

  .tree-vertical {
    top: 0;
    bottom: 0;
    width: 1px;
  }

  .tree-vertical.tree-half {
    bottom: 50%;
  }

  /* From just under the row's own dot down to its nested rows. */
  .tree-stem {
    top: calc(50% + 6px);
    bottom: 0;
    width: 1px;
  }

  .tree-arm {
    top: 50%;
    height: 1px;
  }

  .tree-arrow {
    position: absolute;
    width: 0;
    height: 0;
    pointer-events: none;
  }

  /* Under the parent's dot, pointing up at it from the current workspace. */
  .tree-arrow-up {
    top: calc(50% + 6px);
    transform: translateX(calc(-50% + 0.5px));
    border-inline: 3.5px solid transparent;
    border-bottom: 5px solid hsl(var(--muted-foreground) / 0.6);
  }

  /* At the end of a child's connector, pointing at the child. */
  .tree-arrow-right {
    top: 50%;
    transform: translate(-100%, calc(-50% + 0.5px));
    border-block: 3.5px solid transparent;
    border-left: 5px solid hsl(var(--muted-foreground) / 0.6);
  }

  @media (forced-colors: active) {
    .tree-line {
      background-color: CanvasText;
    }

    .tree-arrow-up {
      border-bottom-color: CanvasText;
    }

    .tree-arrow-right {
      border-left-color: CanvasText;
    }
  }
</style>
