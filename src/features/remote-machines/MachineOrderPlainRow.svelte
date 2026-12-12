<!--
  A row of the ordered runner list without a richer row of its own: the host
  itself ("This host"), or a machine or cloud entry whose details
  this window can't read (a member sees only the names in the order).
-->
<script lang="ts">
  import { Fa } from 'svelte-fa';
  import { ListRow, RowActions } from '$lib/components/patterns/collection';
  import { faCloud, faDesktop } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import type { MachineOrderRow } from '$shared/types/remote-machines';
  import type { MachineOrderControls } from './machine-order-controls';
  import MachineRoleSelect from './MachineRoleSelect.svelte';

  let {
    row,
    order,
  }: {
    row: MachineOrderRow;
    order: MachineOrderControls;
  } = $props();

  // The host's own row (a host that is not an orchestrator runs agents too).
  const label = $derived(row.name);
  const detail = $derived(row.kind === 'local' ? m.remoteMachines_order_thisHost_label() : null);
</script>

<article aria-label={label} data-machine-order-plain-row={row.kind}>
  <ListRow class="items-center px-4 sm:px-5 [&>[data-slot]]:self-center">
    {#snippet leading()}
      <Fa icon={row.kind === 'cloud' ? faCloud : faDesktop} class="size-5! text-foreground" />
    {/snippet}
    {#snippet title()}{label}{/snippet}
    {#snippet meta()}
      {#if detail}<span>{detail}</span>{/if}
    {/snippet}
    {#snippet trailing()}
      <MachineRoleSelect control={order.role} />
      {#if order.actions.length > 0}
        <RowActions
          alwaysVisible
          actions={order.actions}
          onAction={(id) => order.onAction(id)}
          visibleCount={0}
          overflowLabel={m.settings_devices_actionsFor_ariaLabel({ name: label })}
        />
      {/if}
    {/snippet}
  </ListRow>
</article>
