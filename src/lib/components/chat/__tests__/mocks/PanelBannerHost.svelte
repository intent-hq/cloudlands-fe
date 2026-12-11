<!-- A panel stand-in: owns the banner context and shows the banner outside the chat. -->
<script lang="ts">
  import type { Workspace } from '$shared/types';
  import { createPanelBannerContext } from '$lib/components/layout/panel-system/panel-banner-context.svelte';
  import ChatPanel from '../../ChatPanel.svelte';

  let {
    workspace,
    agentId,
    agentName,
    isActive = true,
  }: { workspace: Workspace; agentId: string; agentName: string; isActive?: boolean } = $props();

  const { banner } = createPanelBannerContext();
</script>

<div data-testid="panel-banner-slot">{@render banner.current?.()}</div>
<ChatPanel {workspace} {agentId} {agentName} {isActive} />
