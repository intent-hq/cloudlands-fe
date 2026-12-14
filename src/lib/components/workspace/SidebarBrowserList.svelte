<script lang="ts">
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faArrowUpRightFromSquare } from '$lib/icons/phosphor-icons';
  import { Button } from '$lib/components/ui/button';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import { getRunningScriptBrowserTarget } from '$features/scripts/utils/running-script-browser-target';
  import {
    selectBrowserTabHost,
    selectOwnClientId,
  } from '$store/renderer/slices/browser-clients/browser-clients-selectors';
  import { closeBrowserTabRequested } from '$store/renderer/slices/browser-clients/browser-clients-slice';
  import {
    selectHiddenTabs,
    selectPanels,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import {
    closeTab,
    revealHiddenTabAvoidingPanel,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { useDesktopView } from '$features/desktop-views/context';
  import { conversationPanelId } from './conversation-panel';
  const readView = useDesktopView();
  import { selectWorkspaceScriptEntries } from '$store/renderer/slices/scripts/scripts-selectors';
  import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { store as appStore } from '$store/renderer/store';
  import SidebarBrowserRows from './SidebarBrowserRows.svelte';
  import {
    browserTabMatchesTargetUrl,
    formatRunningTargetHost,
    listSidebarBrowserTabs,
    type SidebarBrowserEntry,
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
    appStore.dispatch(
      revealHiddenTabAvoidingPanel(
        panelLayoutId,
        tabId,
        conversationPanelId(panelLayoutId) ?? null,
      ),
    );
  }

  function closeBrowserTab(entry: SidebarBrowserEntry) {
    const ownClientId = selectOwnClientId.select(appStore.state);
    const tab = entry.tab;
    const hostedHere = tab.hostClientId === undefined || tab.hostClientId === ownClientId;
    if (hostedHere) {
      appStore.dispatch(
        closeTab(panelLayoutId, tab.id, entry.panelId, undefined, { destroy: true }),
      );
      return;
    }
    const host = selectBrowserTabHost.select(appStore.state, tab.hostClientId ?? '', workspaceId);
    appStore.dispatch(closeBrowserTabRequested(tab.id, !host.connected));
  }

  function openRunningTarget() {
    if (!browserTarget) return;
    void getPanelLayoutManager(panelLayoutId).openResolvedBrowserPanel(browserTarget.url, {
      workspaceId,
      ...(readView().adjacentTools ? { sourcePanelId: conversationPanelId(panelLayoutId) } : {}),
      title: browserTarget.name,
      scriptId: browserTarget.scriptId,
    });
  }
</script>

<div class="flex min-w-0 flex-col gap-px type-caption font-normal" data-sidebar-browser-list>
  {#if entries.length > 0}
    <SidebarBrowserRows
      {entries}
      onOpenTab={openBrowserTab}
      onRestoreTab={restoreTab}
      onCloseTab={closeBrowserTab}
    />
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
