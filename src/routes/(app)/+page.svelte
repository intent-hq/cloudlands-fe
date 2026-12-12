<script lang="ts">
  import { getContext } from 'svelte';
  import BenchShell from '$features/bench/BenchShell.svelte';
  const readBenchView = getContext<() => boolean>('intent-bench-window');
  const bench = $derived(readBenchView?.() ?? false);
  import HomeNewLabelHost from '$features/home/HomeNewLabelHost.svelte';
  import HomePage from '$features/home/HomePage.svelte';
  import { m } from '$shared/paraglide/messages.js';
</script>

<svelte:head><title>{m.home_page_title()}</title></svelte:head>
{#if bench}
  <BenchShell />
{:else}
  <HomePage />
  <HomeNewLabelHost />
{/if}
