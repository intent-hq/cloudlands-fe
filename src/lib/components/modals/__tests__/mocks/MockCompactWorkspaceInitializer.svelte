<script lang="ts">
  import { goto } from '$app/navigation';

  let { isExpanded = $bindable(true), oncreate }: { isExpanded?: boolean; oncreate?: () => void } =
    $props();

  export function applyPrefill() {}
  export function focusAndSelectAll() {}

  // Same order as the real initializer: navigate to the new workspace, then report creation.
  function create() {
    void goto('/workspace/created');
    oncreate?.();
  }
</script>

<div data-testid="mock-initializer" data-expanded={isExpanded}>
  <button type="button" onclick={create}>Create fixture workspace</button>
</div>
