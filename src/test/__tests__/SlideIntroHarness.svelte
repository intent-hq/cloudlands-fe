<script lang="ts">
  import { slide } from '$lib/motion';

  let { open = false, onintroend }: { open?: boolean; onintroend?: () => void } = $props();
</script>

{#if open}
  <div transition:slide={{ tier: 'moderate' }} {onintroend}>Panel</div>
{/if}
