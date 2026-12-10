<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import NewSpaceModal from '../NewSpaceModal.svelte';
  import ForgePicker from '$lib/components/workspace/initializer/repository-forge-picker.preview.svelte';

  let open = $state(false);
  let closes = $state(0);
</script>

<div class="p-8">
  <Button onclick={() => (open = true)}>Open workspace form</Button>
  <NewSpaceModal bind:open onClose={() => (closes += 1)}>
    {#snippet initializer()}
      <ForgePicker scenario="no-forge" />
    {/snippet}
  </NewSpaceModal>
  <output data-testid="workspace-close-count">{closes}</output>
</div>
