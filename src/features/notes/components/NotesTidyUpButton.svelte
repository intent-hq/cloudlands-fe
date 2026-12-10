<script lang="ts">
  import { toStore } from 'svelte/store';
  import BroomIcon from 'phosphor-svelte/lib/BroomIcon';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { WorkspaceStatusEnum } from '$shared/types';
  import {
    selectHidesAgentCreationActions,
    selectWorkspaceById,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import NotesTidyUpModal from './NotesTidyUpModal.svelte';

  let { workspaceId }: { workspaceId: string } = $props();

  // Same gate as the sidebar's create actions: withheld (never disabled)
  // where the daemon would refuse agent.create.
  const workspaceId$ = toStore(() => workspaceId);
  const hidesCreation$ = selectHidesAgentCreationActions(workspaceId$);
  const workspace$ = selectWorkspaceById(workspaceId$);
  const hidden = $derived($hidesCreation$ || $workspace$?.status === WorkspaceStatusEnum.Retired);
  let modalOpen = $state(false);
</script>

{#if !hidden}
  <Button
    variant="outline"
    size="sm"
    data-testid="note-tidy-up-notes"
    onclick={() => (modalOpen = true)}
  >
    <BroomIcon size={14} aria-hidden="true" />
    {m.workspace_notesTidyUp_button_label()}
  </Button>
{/if}

{#if modalOpen}
  <NotesTidyUpModal bind:open={modalOpen} {workspaceId} />
{/if}
