<!--
  Settings → Machines with `machineStrategy: 1`: where new agents start
  (PROTOCOL `methods/nodes.md` → "Machine strategy"). The owner picks the
  first runner in the list that can take an agent, or the least busy one;
  members read the choice.
-->
<script lang="ts">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Select } from '$lib/components/patterns/settings/custom-controls';
  import { m } from '$shared/paraglide/messages.js';
  import type { MachineStrategy } from '$shared/types/remote-machines';
  import { store as appStore } from '$store/renderer/store';
  import { machineStrategySetRequested } from './remote-machines-slice';

  let {
    strategy,
    owner,
    saving = false,
  }: {
    strategy: MachineStrategy;
    /** The backend's owner: may change it. */
    owner: boolean;
    /** A change is in flight: further changes wait for it. */
    saving?: boolean;
  } = $props();

  const options: { value: MachineStrategy; label: () => string }[] = [
    { value: 'order', label: () => m.remoteMachines_strategy_order_label() },
    { value: 'leastBusy', label: () => m.remoteMachines_strategy_leastBusy_label() },
  ];

  const label = $derived(options.find((option) => option.value === strategy)?.label() ?? '');
  const description = $derived(
    strategy === 'leastBusy'
      ? m.remoteMachines_strategy_leastBusy_description()
      : m.remoteMachines_strategy_order_description(),
  );

  function handleChange(value: string) {
    if (value === strategy) return;
    if (value === 'order' || value === 'leastBusy')
      appStore.dispatch(machineStrategySetRequested(value));
  }
</script>

<div data-machine-strategy={strategy} data-machine-strategy-owner={owner || undefined}>
  <SettingsFieldRow
    id="machine-strategy-field"
    label={m.remoteMachines_strategy_label()}
    {description}
    busy={saving}
  >
    {#if owner}
      <div class="w-56 max-w-full shrink-0">
        <Select.Root value={strategy} disabled={saving} onchange={handleChange}>
          <Select.Trigger
            class="w-full"
            aria-labelledby="machine-strategy-field-label"
            data-machine-strategy-trigger
          >
            <span class="truncate">{label}</span>
          </Select.Trigger>
          <Select.Content portal>
            {#each options as option (option.value)}
              <Select.Item value={option.value}>{option.label()}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {:else}
      <span class="type-body text-foreground" data-machine-strategy-value>{label}</span>
    {/if}
  </SettingsFieldRow>
</div>
