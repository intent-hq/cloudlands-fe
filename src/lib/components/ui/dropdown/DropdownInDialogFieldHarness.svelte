<script lang="ts">
  import { Dropdown, type DropdownOption } from '$lib/components/ui/dropdown';
  import { useDialogPortalTarget } from '$lib/components/ui/dialog';

  let { value = $bindable('') }: { value?: string } = $props();

  // Portals into the dialog, like a modal-aware ModelPicker.
  const dialogPortalTarget = useDialogPortalTarget();
  const options: DropdownOption[] = Array.from({ length: 8 }, (_, index) => ({
    value: `model-${index + 1}`,
    label: `Model ${index + 1}`,
  }));
</script>

<Dropdown
  {options}
  bind:value
  placeholder="Pick a model"
  portal
  portalTarget={dialogPortalTarget()}
/>
