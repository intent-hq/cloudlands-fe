<script lang="ts">
  import { FormDialog } from '$lib/components/patterns/confirm';
  import DropdownInDialogField from './DropdownInDialogFieldHarness.svelte';

  let value = $state('');
</script>

<FormDialog
  open
  title="Replace this agent?"
  submitLabel="Request handoff"
  cancelLabel="Cancel"
  onSubmit={() => {}}
  onCancel={() => {}}
>
  <DropdownInDialogField bind:value />
</FormDialog>
<output data-testid="dropdown-in-dialog-value">{value}</output>
