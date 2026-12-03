<!--
  Settings → Machines with `machineStrategy: 1`: where new agents start
  (PROTOCOL `methods/nodes.md` → "Machine strategy"). The owner picks the
  first runner in the list that can take an agent, or the least busy one;
  members read the choice.
-->
<script lang="ts">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Switch } from '$lib/components/ui/switch';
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

  function handleChange(checked: boolean) {
    const value = checked ? 'order' : 'leastBusy';
    if (owner && !saving && value !== strategy)
      appStore.dispatch(machineStrategySetRequested(value));
  }
</script>

<div data-machine-strategy={strategy} data-machine-strategy-owner={owner || undefined}>
  <SettingsFieldRow
    id="machine-strategy-field"
    label={m.remoteMachines_strategy_label()}
    description={strategy === 'leastBusy'
      ? m.remoteMachines_strategy_leastBusy_description()
      : undefined}
    busy={saving}
  >
    <Switch
      id="machine-strategy-field"
      bind:checked={() => strategy === 'order', handleChange}
      disabled={!owner || saving}
      ariaLabelledby="machine-strategy-field-label"
      ariaDescribedby={strategy === 'leastBusy' ? 'machine-strategy-field-description' : undefined}
    />
  </SettingsFieldRow>
</div>
