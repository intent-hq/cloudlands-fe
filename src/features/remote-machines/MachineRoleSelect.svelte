<!--
  Inline placement role selector for one runner row in Settings → Machines
  (`machineRoles: 1`, PROTOCOL `methods/nodes.md` → "Machine roles"). Owners
  pick Automatic, Overflow, or On request inline; members see the role read-only.
-->
<script lang="ts">
  import { Select } from '$lib/components/ui/select';
  import { m } from '$shared/paraglide/messages.js';
  import { parseMachineRole, type MachineRole } from '$shared/types/remote-machines';
  import type { MachineRoleControl } from './machine-order-controls';

  let { control }: { control?: MachineRoleControl } = $props();

  const options = $derived<Array<{ value: MachineRole; label: string; description: string }>>([
    {
      value: 'auto',
      label: m.remoteMachines_role_auto_label(),
      description: m.remoteMachines_role_auto_description(),
    },
    {
      value: 'overflow',
      label: m.remoteMachines_role_overflow_label(),
      description: m.remoteMachines_role_overflow_description(),
    },
    {
      value: 'onRequest',
      label: m.remoteMachines_role_onRequest_label(),
      description: m.remoteMachines_role_onRequest_description(),
    },
  ]);

  const currentLabel = $derived(
    options.find((option) => option.value === control?.value)?.label ?? '',
  );

  function handleChange(next: string) {
    if (!control || !control.owner || control.saving) return;
    const role = parseMachineRole(next);
    if (role && role !== control.value) control.onChange(role);
  }
</script>

{#if control}
  {#if control.owner}
    <div
      class="shrink-0"
      data-machine-role-control={control.rowId}
      data-machine-role={control.value}
    >
      <Select.Root value={control.value} onchange={handleChange} disabled={control.saving}>
        <Select.Trigger
          aria-label={m.remoteMachines_role_ariaLabel({ name: control.name })}
          class="h-7 w-auto gap-1.5 px-2.5 whitespace-nowrap"
        >
          <span>{currentLabel}</span>
        </Select.Trigger>
        <Select.Content portal class="w-64">
          {#each options as option (option.value)}
            <Select.Item
              value={option.value}
              label={option.label}
              class="h-auto items-start py-1.5"
            >
              <span class="block type-caption font-medium text-foreground">{option.label}</span>
              <span class="block type-micro whitespace-normal text-muted-foreground">
                {option.description}
              </span>
            </Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  {:else}
    <span
      class="type-caption shrink-0 whitespace-nowrap text-muted-foreground"
      data-machine-role-control={control.rowId}
      data-machine-role={control.value}
    >
      {currentLabel}
    </span>
  {/if}
{/if}
