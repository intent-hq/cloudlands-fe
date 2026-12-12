<script lang="ts">
  import { isBenchDirectAgent } from './bench-direct-agent';
  import { resolveWorkspaceTabKeyAction } from '$lib/components/layout/workspace-tab-strip-keys';
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { selectForegroundWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import {
    selectPanels,
    selectFocusedPanelId,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';

  let { workspaceId, panelId }: { workspaceId: string; panelId: string } = $props();
  const workspace = writable(untrack(() => workspaceId));
  $effect(() => workspace.set(workspaceId));
  const agents = selectForegroundWorkspaceAgents(workspace);
  const panels = selectPanels(workspace);
  const focused = selectFocusedPanelId(workspace);
  const host = $derived.by(() => {
    const chats = Object.values($panels).filter((panel) =>
      panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.type === 'agent'),
    );
    return chats.find((panel) => panel.id === $focused)?.id ?? chats[0]?.id ?? $focused;
  });
  const openIds = $derived(
    new Set(
      Object.values($panels).flatMap((panel) =>
        panel.tabs.filter((tab) => tab.type === 'agent').map((tab) => tab.agentId),
      ),
    ),
  );
  const directAgents = $derived(
    $agents.filter((agent) => isBenchDirectAgent(agent) && !openIds.has(agent.id)),
  );

  function navigateShortcut(event: KeyboardEvent, agentId: string) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const action = resolveWorkspaceTabKeyAction(
      event,
      directAgents.map((agent) => agent.id),
      agentId,
    );
    if (action?.kind !== 'select' || !(event.currentTarget instanceof HTMLElement)) return;
    const target = event.currentTarget
      .closest('nav')
      ?.querySelector<HTMLElement>(`[data-bench-reopen="${CSS.escape(action.targetId)}"]`);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
  }

  function openAgent(agentId: string, event: MouseEvent) {
    const bar =
      event.detail === 0 && event.currentTarget instanceof HTMLElement
        ? event.currentTarget.closest('[data-panel-tab-bar]')
        : null;
    store.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId,
        panelLayoutId: workspaceId,
        sourcePanelId: panelId,
      }),
    );
    if (!bar) return;
    // Keyboard activation removes the focused shortcut. Respect composer autofocus.
    requestAnimationFrame(() => {
      if (!bar.isConnected || document.activeElement !== document.body) return;
      const panel = $panels[panelId];
      const tab = panel?.tabs.find((item) => item.id === panel.activeTabId);
      if (tab?.type !== 'agent' || tab.agentId !== agentId) return;
      bar.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(tab.id)}"]`)?.focus();
    });
  }
</script>

{#if host === panelId && directAgents.length}
  <nav class="flex shrink-0 gap-1" aria-label={m.settings_sidebar_agents_label()}>
    {#each directAgents as agent (agent.id)}
      <Button
        variant="ghost"
        size="sm"
        class="max-w-48 shrink-0"
        title={agent.name}
        data-bench-reopen={agent.id}
        onkeydown={(event) => navigateShortcut(event, agent.id)}
        onclick={(event) => openAgent(agent.id, event)}
      >
        <span class="truncate" class:font-semibold={agent.hasUnread}>{agent.name}</span>
      </Button>
    {/each}
  </nav>
{/if}
