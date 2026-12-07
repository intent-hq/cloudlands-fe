<script lang="ts">
  import { observeOverflow } from '$lib/actions/observe-overflow';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let { title, class: className }: { title: string; class: string } = $props();
  let overflowing = $state(false);
  let open = $state(false);

  function updateOverflow(value: boolean) {
    overflowing = value;
    if (!value) open = false;
  }
</script>

<Tooltip.Provider>
  <Tooltip.Root
    disabled={!overflowing}
    bind:open={() => open, (value) => (open = value && overflowing)}
  >
    <Tooltip.Trigger>
      {#snippet child({ props })}
        <span {...props} class={className} use:observeOverflow={updateOverflow}>{title}</span>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content>{title}</Tooltip.Content>
  </Tooltip.Root>
</Tooltip.Provider>
