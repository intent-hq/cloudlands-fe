<script lang="ts">
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faArrowUpRightFromSquare } from '$lib/icons/phosphor-icons';
  import { Button } from '$lib/components/ui/button';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import { getRunningScriptBrowserTarget } from '$features/scripts/utils/running-script-browser-target';
  import {
    selectFocusedPanelId,
    selectHiddenTabs,
    selectPanels,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { revealHiddenTabAvoidingPanel } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import type { PanelState } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { selectWorkspaceScriptEntries } from '$store/renderer/slices/scripts/scripts-selectors';
  import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { store as appStore } from '$store/renderer/store';
  import SidebarBrowserRows from './SidebarBrowserRows.svelte';
  import {
    browserTabMatchesTargetUrl,
    formatRunningTargetHost,
    listSidebarBrowserTabs,
  } from './sidebar-browser-tabs';

  let { workspaceId, panelLayoutId }: { workspaceId: string; panelLayoutId: string } = $props();
  const workspaceIdStore = writable(workspaceId);
  const panelLayoutIdStore = writable(panelLayoutId);
  $effect(() => workspaceIdStore.set(workspaceId));
  $effect(() => panelLayoutIdStore.set(panelLayoutId));
  const panels$ = selectPanels(panelLayoutIdStore);
  const hiddenTabs$ = selectHiddenTabs(panelLayoutIdStore);
  const agents$ = selectAllWorkspaceAgents(workspaceIdStore);
  const scripts$ = selectWorkspaceScriptEntries(workspaceIdStore);
  const browserTarget = $derived(getRunningScriptBrowserTarget($scripts$));
  const browserTabs = $derived(
    Object.values($panels$).flatMap((panel) =>
      panel.tabs
        .filter((tab) => tab.type === 'browser')
        .map((tab) => ({ tab, panelId: panel.id, active: panel.activeTabId === tab.id })),
    ),
  );
  const entries = $derived(listSidebarBrowserTabs(browserTabs, $hiddenTabs$, $agents$));
  const showBrowserTarget = $derived(
    browserTarget !== null &&
      !entries.some((entry) => browserTabMatchesTargetUrl(entry.tab, browserTarget.url)),
  );
  const targetHost = $derived(browserTarget ? formatRunningTargetHost(browserTarget.url) : null);

  function openBrowserTab(tabId: string, panelId: string) {
    const manager = getPanelLayoutManager(panelLayoutId);
    manager.setActiveTab(tabId, panelId);
    manager.focusPanel(panelId);
  }

  function restoreTab(tabId: string) {
    // Reveal into a panel other than the one hosting the currently-viewed
    // conversation (the reducer splits when it is the only panel), so the
    // sidebar reveal never moves keyboard focus off the chat (monorepo#3113)
    // and only displaces its active tab in one case: pin mode with the
    // conversation panel as the sole (reusable) panel, where a split would
    // be collapsed by the reusable-panel invariant and re-hide the tab
    // (monorepo#3121). Unlike the conversation-footer path, the sidebar has
    // no agent context, so the conversation panel is derived from the focused
    // panel when it is actively showing a conversation, falling back to any
    // panel whose active tab is one.
    const panels = selectPanels.select(appStore.state, panelLayoutId);
    const focusedPanelId = selectFocusedPanelId.select(appStore.state, panelLayoutId);
    const showsConversation = (panel: PanelState) =>
      panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.type === 'agent');
    const focusedPanel = focusedPanelId ? panels[focusedPanelId] : undefined;
    const conversationPanel =
      focusedPanel && showsConversation(focusedPanel)
        ? focusedPanel
        : Object.values(panels).find(showsConversation);
    appStore.dispatch(
      revealHiddenTabAvoidingPanel(panelLayoutId, tabId, conversationPanel?.id ?? null),
    );
  }

  function openRunningTarget() {
    if (!browserTarget) return;
    void getPanelLayoutManager(panelLayoutId).openResolvedBrowserPanel(browserTarget.url, {
      workspaceId,
      title: browserTarget.name,
    });
  }
</script>

<div class="flex min-w-0 flex-col type-caption font-normal" data-sidebar-browser-list>
  {#if entries.length > 0}
    <SidebarBrowserRows {entries} onOpenTab={openBrowserTab} onRestoreTab={restoreTab} />
  {/if}
  {#if showBrowserTarget && browserTarget}
    <Button
      variant="plain"
      class="group/target flex h-8 w-full cursor-pointer items-center justify-start gap-2 rounded-md px-2 py-0 text-left hover:bg-muted focus-visible:bg-muted"
      onclick={openRunningTarget}
      title={browserTarget.url}
      data-browser-running-url={browserTarget.url}
    >
      <span
        class="flex size-3 shrink-0 items-center justify-center text-muted-foreground"
        aria-hidden="true"
      >
        <Fa icon={faArrowUpRightFromSquare} class="size-2.5" />
      </span>
      <span
        class="min-w-0 flex-1 truncate type-caption font-normal text-muted-foreground group-hover/target:text-foreground"
        >{browserTarget.name}</span
      >
      {#if targetHost}
        <span
          class="max-w-[65%] shrink-0 truncate type-caption font-normal tabular-nums text-muted-foreground"
          >{targetHost}</span
        >
      {/if}
    </Button>
  {/if}
</div>
