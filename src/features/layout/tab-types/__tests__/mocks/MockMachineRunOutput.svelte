<script lang="ts">
  let { run }: { run: { remoteAgentId: string } } = $props();
</script>

<div data-machine-run-output={run.remoteAgentId}></div>
