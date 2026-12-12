<script lang="ts">
  let { onclose }: { onclose: () => void } = $props();
</script>

<button onclick={onclose}>Close preview</button>
