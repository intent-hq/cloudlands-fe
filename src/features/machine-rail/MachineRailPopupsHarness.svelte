<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { FrameRailPopupCommand } from '$shared/types/machine-rail';
  import { createMachineRailPopupsFixture } from './machine-rail-popups.fixture';
  import MachineRailPopups from './MachineRailPopups.svelte';

  let { command = null }: { command?: FrameRailPopupCommand | null } = $props();

  const fixture = untrack(() => createMachineRailPopupsFixture());

  $effect(() => {
    if (!command) return;
    const next = command;
    untrack(() => fixture.send(next));
  });

  onDestroy(fixture.dispose);
</script>

<div class="h-80 w-96 bg-background text-foreground">
  <MachineRailPopups />
</div>
