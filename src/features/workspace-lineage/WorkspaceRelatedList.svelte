<!--
  The sidebar's Related section body (workspace lineage): the parent, the current workspace
  indented, then its children indented again; without a parent only the children. Rows open
  their workspace; the current one is highlighted and does nothing. Archived and purged rows
  keep Home's pills.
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
  {#snippet row({ item })}
    {@const statusState = resolveWorkspaceStatusState(item.workspace)}
    <ListRow
      class="min-h-8 gap-2 py-1 pr-2"
      style="padding-left: calc(0.5rem + {item.depth * 0.875}rem)"
      data-related-workspace={item.workspace.id}
      data-related-role={item.role}
      data-related-depth={item.depth}
      aria-current={item.role === 'current' ? 'page' : undefined}
    >
      {#snippet leading()}
        <WorkspaceStatusIcon status={statusState} size={14} decorative />
        <span class="sr-only">{getWorkspaceStatusPresentation(statusState).accessibleName}</span>
      {/snippet}
      {#snippet title()}{workspaceTitle(item.workspace)}{/snippet}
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
