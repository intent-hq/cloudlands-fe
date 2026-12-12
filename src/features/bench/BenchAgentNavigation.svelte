<script lang="ts">
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { selectForegroundWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import {
    selectAllTabs,
    selectFocusedPanelId,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';

  let { workspaceId }: { workspaceId: string } = $props();
  const workspace = writable(untrack(() => workspaceId));
  $effect(() => workspace.set(workspaceId));
  const agents = selectForegroundWorkspaceAgents(workspace);
  const tabs = selectAllTabs(workspace);
  const openIds = $derived(
    new Set($tabs.filter((tab) => tab.type === 'agent').map((tab) => tab.agentId)),
  );
  const directAgents = $derived(
    $agents.filter(
      (agent) =>
        !agent.retiredAt && !agent.parentAgentId && !agent.isBackground && !openIds.has(agent.id),
    ),
  );

  function openAgent(agentId: string) {
    store.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId,
        panelLayoutId: workspaceId,
        sourcePanelId: selectFocusedPanelId.select(store.state, workspaceId) ?? undefined,
      }),
    );
  }
</script>

{#if directAgents.length}
  <nav class="flex shrink-0 gap-1" aria-label={m.settings_sidebar_agents_label()}>
    {#each directAgents as agent (agent.id)}
      <Button
        variant="ghost"
        size="sm"
        class="max-w-48 shrink-0"
        title={agent.name}
        onclick={() => openAgent(agent.id)}
      >
        <span class="truncate" class:font-semibold={agent.hasUnread}>{agent.name}</span>
      </Button>
    {/each}
  </nav>
{/if}
