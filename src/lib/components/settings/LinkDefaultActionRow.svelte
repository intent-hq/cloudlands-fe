<script lang="ts" generics="T extends string">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Select } from '$lib/components/patterns/settings/custom-controls';

  let {
    id,
    label,
    description,
    value,
    options,
    onchange,
  }: {
    id: string;
    label: string;
    description: string;
    value: T;
    options: { value: T; label: string }[];
    onchange: (value: T) => void;
  } = $props();

  const selectedLabel = $derived(options.find((option) => option.value === value)?.label ?? value);
</script>

<SettingsFieldRow {id} {label} {description}>
  {#snippet control({ labelId, descriptionId })}
    <div class="w-56 max-w-full flex-shrink-0">
      <Select.Root {value} onchange={(next: string) => onchange(next as T)}>
        <Select.Trigger aria-labelledby={labelId} aria-describedby={descriptionId}
          ><span class="truncate">{selectedLabel}</span></Select.Trigger
        >
        <Select.Content portal class="w-56 max-w-full">
          {#each options as option (option.value)}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  {/snippet}
</SettingsFieldRow>
