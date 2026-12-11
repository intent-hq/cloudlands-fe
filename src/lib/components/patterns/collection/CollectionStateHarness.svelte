<script lang="ts">
  import ListRow from './ListRow.svelte';
  import ListView from './ListView.svelte';
  import type { ListKey } from './types';

  let {
    count = 0,
    status = 'ready',
    selectable = false,
    passive = false,
    prepend = false,
    reverse = false,
  }: {
    count?: number;
    status?: 'ready' | 'loading' | 'error';
    selectable?: false | 'single' | 'multi';
    passive?: boolean;
    prepend?: boolean;
    reverse?: boolean;
  } = $props();
  let selectedKeys = $state<ListKey[]>([]);
  const items = $derived.by(() => {
    const rows = [
      ...(prepend ? [{ id: -1, label: 'Prepended row' }] : []),
      ...Array.from({ length: count }, (_, index) => ({ id: index, label: `Row ${index}` })),
    ];
    return reverse ? [...rows].reverse() : rows;
  });
</script>

{#if passive}
  <ListView interaction="passive" {items} getKey={(item) => item.id} ariaLabel="Passive collection">
    {#snippet row({ item })}
      <input aria-label={`Edit ${item.label}`} value={item.label} />
    {/snippet}
  </ListView>
{:else}
  <ListView
    {items}
    getKey={(item) => item.id}
    getText={(item) => item.label}
    {status}
    {selectable}
    {selectedKeys}
    onSelectedKeysChange={(keys) => (selectedKeys = keys)}
    class="h-48"
  >
    {#snippet row({ item })}
      <ListRow>{#snippet title()}{item.label}{/snippet}</ListRow>
    {/snippet}
  </ListView>
{/if}
