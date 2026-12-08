<script lang="ts">
  import { onMount } from 'svelte';
  import CaptureRegionSelect from '$features/hud/components/CaptureRegionSelect.svelte';
  import { Screen } from '$lib/components/patterns/screen';
  import type { CaptureRegionBridge, CaptureRegionFrame } from '$shared/capture-region';
  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { captureRegion?: CaptureRegionBridge }).captureRegion
      : undefined;
  let frame = $state.raw<CaptureRegionFrame | null>(null);
  onMount(() => {
    // This isolated route skips app startup: drop the static shell before the frame paints.
    document.getElementById('splash')?.remove();
    document.getElementById('app-drag-region')?.remove();
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    document.documentElement.classList.toggle('dark', scheme.matches);
    let cancelled = false;
    void bridge?.frame().then((value) => {
      if (cancelled) return;
      if (value) frame = value;
      else bridge.done(null);
    });
    return () => {
      cancelled = true;
    };
  });
</script>

<Screen class="fixed inset-0 bg-transparent">
  <CaptureRegionSelect
    {frame}
    onPainted={() => bridge?.ready()}
    onDone={(selection) => bridge?.done(selection)}
  />
</Screen>

<style>
  :global(html),
  :global(body) {
    background: transparent !important;
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
</style>
