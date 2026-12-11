<!--
  PanelContentRenderer stand-in that mirrors ChatPanel's banner registration:
  agent tabs register a banner with the surrounding Panel while active; other
  tab types register nothing.
-->
<script lang="ts">
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { getPanelBannerContext } from '../../panel-banner-context.svelte';
  import { contextRef } from './banner-context-ref';

  let { tab, isActive = true }: { tab: PanelTab; isActive?: boolean } = $props();

  const context = getPanelBannerContext();
  contextRef.current = context;

  $effect(() => {
    if (!context || !isActive || tab.type !== 'agent') return;
    context.register(banner);
    return () => context.unregister(banner);
  });
</script>

{#snippet banner()}
  <div data-testid="panel-banner">{tab.id}</div>
{/snippet}

<div data-testid="banner-registering-content"></div>
