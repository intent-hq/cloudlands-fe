<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  /**
   * GitRootBrowser - Changes tab git-root dropdown + read-only per-root
   * browsing (multi git root tracking, monorepo#2053).
   *
   * Renders nothing when the workspace tracks no secondary roots. With
   * secondary roots, shows the root dropdown (first entry = the synthesized
   * primary workspace root) and, when a secondary root is selected, the
   * read-only SecondaryRootChangesView. The parent hides its primary-root
   * body while `onSelectedRootChange` reports a non-null entry; primary
   * selection restores today's behavior exactly.
   */
  import { writable } from 'svelte/store';
  import { untrack, type Snippet } from 'svelte';
  import {
    selectHasSecondaryGitRoots,
    selectWorkspaceGitRootEntries,
    type WorkspaceGitRootEntry,
  } from '$store/renderer/slices/git-roots/git-roots-selectors';
  import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { Select } from '$lib/components/ui/select';
  import { Button } from '$lib/components/ui/button';
  import DisclosureIcon from '$lib/components/icons/DisclosureIcon.svelte';
  import SecondaryRootChangesView from './SecondaryRootChangesView.svelte';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    workspaceId: string;
    /** Reports the selected secondary root entry (null while the primary
     * root is selected) so the parent can hide/show the primary changes body
     * and follow the selection in its PR sections (monorepo#2053). */
    onSelectedRootChange?: (entry: WorkspaceGitRootEntry | null) => void;
    onRefreshActionChange?: (action: Snippet | undefined) => void;
  }

  let { workspaceId, onSelectedRootChange, onRefreshActionChange }: Props = $props();

  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  const hasSecondaryGitRoots$ = selectHasSecondaryGitRoots(workspaceIdStore);
  const gitRootEntries$ = selectWorkspaceGitRootEntries(workspaceIdStore);
  const workspaceAgents$ = selectAllWorkspaceAgents(workspaceIdStore);

  let selectedRootKey = $state('primary');
  let rootRemoved = $state(false);

  const selectedRootEntry = $derived(
    ($gitRootEntries$ ?? []).find((e) => e.key === selectedRootKey),
  );
  const isSecondaryRootSelected = $derived(
    selectedRootKey !== 'primary' && !!selectedRootEntry && !selectedRootEntry.isPrimary,
  );

  // Agents that registered the selected root (absent for auto-detected roots
  // and for the primary entry), resolved to display names with the raw id as
  // graceful fallback.
  const attributedAgentNames = $derived(
    (selectedRootEntry?.gitRoot?.registeredByAgentIds ?? []).map((agentId) => {
      const session = ($workspaceAgents$ ?? []).find((s) => String(s.id) === agentId);
      return session?.name || agentId;
    }),
  );

  // Reset to the primary root on workspace switch, and fall back to it when
  // the selected root disappears (unregistered / auto-pruned).
  let lastWorkspaceId: string | null = null;
  $effect(() => {
    const wsId = workspaceId;
    const entries = $gitRootEntries$ ?? [];
    untrack(() => {
      if (lastWorkspaceId !== wsId) {
        lastWorkspaceId = wsId;
        selectedRootKey = 'primary';
        rootRemoved = false;
        return;
      }
      if (selectedRootKey !== 'primary' && !entries.some((e) => e.key === selectedRootKey)) {
        selectedRootKey = 'primary';
        rootRemoved = true;
      }
    });
  });

  // Report the selected secondary root (or null for primary) to the parent
  $effect(() => {
    const entry = isSecondaryRootSelected ? (selectedRootEntry ?? null) : null;
    untrack(() => onSelectedRootChange?.(entry));
  });

  /** Compact display label for a root entry: trailing path segment(s). */
  function rootDisplayLabel(entry: { isPrimary: boolean; path?: string }): string {
    if (entry.isPrimary) return m.workspace_sidebarChanges_rootPrimary_label();
    if (!entry.path) return m.workspace_branchDisplay_noBranch_label();
    const segments = entry.path.split(/[/\\]/).filter(Boolean);
    return segments.slice(-2).join('/') || entry.path;
  }
</script>

{#if $hasSecondaryGitRoots$}
  <div class="mb-2 px-2" data-testid="git-root-selector">
    <Select.Root
      value={selectedRootKey}
      onchange={(value) => {
        selectedRootKey = value;
        rootRemoved = false;
      }}
    >
      <Select.Trigger
        class="h-8 border-transparent bg-transparent px-0 type-caption shadow-none hover:bg-muted"
        aria-label={m.workspace_sidebarChanges_rootSelector_ariaLabel()}
      >
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            active={props['data-state'] === 'open'}
            wrapContent={false}
            class="h-8 w-full min-w-0 justify-between gap-2 px-0 type-caption font-normal"
          >
            <span class="truncate">
              {selectedRootEntry
                ? rootDisplayLabel(selectedRootEntry)
                : m.workspace_sidebarChanges_rootPrimary_label()}
            </span>
            <DisclosureIcon expanded />
          </Button>
        {/snippet}
      </Select.Trigger>
      <Select.Content portal class="max-h-72">
        {#each uniqueByKey('GitRootBrowser gitRootEntries', $gitRootEntries$ ?? [], (entry) => entry.key) as entry (entry.key)}
          <Select.Item value={entry.key} label={rootDisplayLabel(entry)}>
            <span class="block truncate">{rootDisplayLabel(entry)}</span>
            <span
              class="block truncate text-muted-foreground type-caption"
              use:truncatedTitle={entry.path}>{entry.path}</span
            >
          </Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>

  {#if attributedAgentNames.length > 0}
    <p class="mb-2 px-2 type-caption text-subtle leading-snug" data-testid="git-root-agents">
      {m.workspace_sidebarChanges_rootAgents_label()}
      <!-- i18n-ignore (agent display names) -->
      <span class="text-foreground">{attributedAgentNames.join(', ')}</span>
    </p>
  {/if}

  {#if isSecondaryRootSelected && selectedRootEntry}
    <!-- Read-only per-root browsing; the workspace-scoped PR sections and all
         mutation affordances stay on the primary root view. -->
    <SecondaryRootChangesView {workspaceId} entry={selectedRootEntry} {onRefreshActionChange} />
  {/if}
{/if}

<span role="status" class="sr-only"
  >{rootRemoved ? m.workspace_sidebarChanges_rootRemoved_status() : ''}</span
>
