<script lang="ts">
  import { untrack } from 'svelte';
  import { provideMountStager } from '$lib/utils/staged-mount.svelte';

  let {
    workspaceId,
    active,
    mounted,
  }: { workspaceId: string; active: boolean; mounted: string[] } = $props();

  // Mirrors WorkspaceSurface: two staged sections that yield while inactive.
  const stager = provideMountStager();
  const gates = [stager.gate(), stager.gate()];
  $effect.pre(() => stager.setActive(active));
  const recorded = new Set<number>();
  $effect(() => {
    gates.forEach((gate, index) => {
      if (!gate.ready || recorded.has(index)) return;
      recorded.add(index);
      untrack(() => mounted.push(`${workspaceId}:${index}`));
    });
  });
</script>

<div data-staged-probe={workspaceId}></div>
