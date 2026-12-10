<script lang="ts">
  import Fa from 'svelte-fa';
  import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
  import NotesTidyUpButton from './NotesTidyUpButton.svelte';

  interface Props {
    message: string;
    workspaceId: string;
    /** Offer the tidy-up agent (top-level note only). */
    tidyUp: boolean;
  }

  let { message, workspaceId, tidyUp }: Props = $props();
</script>

<div
  class="flex min-h-10 items-center gap-2.5 rounded-md border border-warning/30 bg-warning/10 py-1.5 pr-1.5 pl-4 text-sm"
  role="status"
  data-testid="note-size-banner"
>
  <Fa icon={faTriangleExclamation} class="shrink-0 text-warning" />
  <p class="min-w-0 flex-1">{message}</p>
  {#if tidyUp}
    <NotesTidyUpButton {workspaceId} />
  {/if}
</div>
