<script lang="ts">
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { selectForegroundWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import {
    selectActiveTab,
    selectFocusedPanelId,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';

  let { workspaceId }: { workspaceId: string } = $props();
  const workspace = writable(untrack(() => workspaceId));
  $effect(() => workspace.set(workspaceId));
  const agents = selectForegroundWorkspaceAgents(workspace);
  const activeTab = selectActiveTab(workspace);
  const directAgents = $derived($agents.filter((agent) => !agent.retiredAt));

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

{#if directAgents.length > 1}
  <nav
    class="flex shrink-0 gap-1 overflow-x-auto border-b p-1"
    aria-label={m.settings_sidebar_agents_label()}
  >
    {#each directAgents as agent (agent.id)}
      <Button
        variant={$activeTab?.agentId === agent.id ? 'secondary' : 'ghost'}
        size="sm"
        class="max-w-48 shrink-0"
        aria-current={$activeTab?.agentId === agent.id ? 'page' : undefined}
        onclick={() => openAgent(agent.id)}
      >
        <span class="truncate" class:font-semibold={agent.hasUnread}>{agent.name}</span>
      </Button>
    {/each}
  </nav>
{/if}
