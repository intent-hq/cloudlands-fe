<script lang="ts">
  import { observeOverflow } from '$lib/actions/observe-overflow';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let { title, card = false }: { title: string; card?: boolean } = $props();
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
        <span
          {...props}
          data-home-workspace-title={card ? undefined : ''}
          class={card
            ? 'min-w-0 flex-1 line-clamp-2 [overflow-wrap:anywhere] font-medium'
            : 'home-row-title truncate font-medium'}
          use:observeOverflow={updateOverflow}
          >{#if card}<span data-home-workspace-title>{title}</span>{:else}{title}{/if}</span
        >
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content>{title}</Tooltip.Content>
  </Tooltip.Root>
</Tooltip.Provider>
