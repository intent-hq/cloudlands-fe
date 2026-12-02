<script lang="ts">
  import { toStore } from 'svelte/store';
  import BroomIcon from 'phosphor-svelte/lib/BroomIcon';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { tidyUpNotesRequested } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { selectHidesAgentLifecycleActions } from '$store/renderer/slices/workspace/workspace-selectors';
  import { store as appStore } from '$store/renderer/store';

  let { workspaceId }: { workspaceId: string } = $props();

  // Withheld (never disabled) where the daemon would refuse agent.create.
  const hidden$ = selectHidesAgentLifecycleActions(toStore(() => workspaceId));
</script>

{#if !$hidden$}
  <Button
    variant="outline"
    size="sm"
    data-testid="note-tidy-up-notes"
    onclick={() => appStore.dispatch(tidyUpNotesRequested(workspaceId))}
  >
    <BroomIcon size={14} aria-hidden="true" />
    {m.workspace_notesTidyUp_button_label()}
  </Button>
{/if}
