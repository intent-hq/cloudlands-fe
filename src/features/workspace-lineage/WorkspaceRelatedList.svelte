<!--
  The sidebar's Related section body (workspace lineage): the parent, the current workspace
  indented, then its children indented again; without a parent only the children. Rows open
  their workspace; the current one is highlighted and not a link. Archived and purged rows
  keep Home's pills.
-->
<script lang="ts">
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import WorkspaceStatusIcon from '$lib/components/workspace/WorkspaceStatusIcon.svelte';
  import {
    getWorkspaceStatusPresentation,
    resolveWorkspaceStatusState,
  } from '$lib/components/workspace/utils/workspace-status-presentation';
  import HomeWorkspacePurgedBadge from '$features/home/HomeWorkspacePurgedBadge.svelte';
  import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { filterLineageRows, type LineageRow } from './workspace-lineage';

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
  const title = (workspace: Workspace) =>
    workspace.title?.trim() || m.layout_workspaceTabStrip_untitled_label();
</script>

{#snippet content(row: LineageRow)}
  {@const statusState = resolveWorkspaceStatusState(row.workspace)}
  <WorkspaceStatusIcon status={statusState} size={14} decorative />
  <span class="sr-only">{getWorkspaceStatusPresentation(statusState).accessibleName}</span>
  <span class="min-w-0 flex-1 truncate type-caption font-normal">{title(row.workspace)}</span>
  {#if row.workspace.status === WorkspaceStatusEnum.Archived}
    <Badge size="compact" class="shrink-0 text-muted-foreground" data-related-workspace-archived
      >{m.lib_commandPalette_archivedWorkspace_pill()}</Badge
    >
  {/if}
  <HomeWorkspacePurgedBadge workspace={row.workspace} />
{/snippet}

{#if visibleRows.length === 0}
  <p class="px-2 py-1.5 type-caption text-muted-foreground" data-related-workspaces-empty>
    {m.workspace_lineage_related_noMatch_label()}
  </p>
{:else}
  <ul class="flex min-w-0 flex-col" data-related-workspaces>
    {#each visibleRows as row (row.workspace.id)}
      <li
        class="min-w-0"
        style:padding-left="{row.depth * 0.875}rem"
        data-related-workspace={row.workspace.id}
        data-related-role={row.role}
        data-related-depth={row.depth}
      >
        {#if row.role === 'current'}
          <div
            class="flex h-8 min-w-0 items-center gap-2 rounded-md bg-muted px-2 text-foreground"
            aria-current="page"
          >
            {@render content(row)}
          </div>
        {:else}
          <Button
            variant="plain"
            wrapContent={false}
            class="h-8 w-full min-w-0 justify-start gap-2 rounded-md px-2 text-left text-foreground hover:bg-muted focus-visible:bg-muted"
            onclick={() => onOpen(row.workspace.id)}
          >
            {@render content(row)}
          </Button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
