<script lang="ts">
  import { registerActiveProbe } from './active-probe';

  let { isActive }: { isActive: boolean } = $props();

  registerActiveProbe(() => isActive);
</script>

<div data-active-probe={isActive}></div>
