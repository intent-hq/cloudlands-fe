<script lang="ts">
  import { browserClientConsumer } from '$features/browser/browser-client-consumer';

  /**
   * Browser Tab Type Component
   *
   * Renders an embedded browser for web content. A tab the daemon registry
   * homes on another client renders as a viewer (mirror) instead — REV-2
   * Model 3 — and flips live ↔ mirror as `hostClientId` changes.
   */

  import type { TabTypeComponentProps } from './registry';
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import EmbeddedBrowser from '$lib/components/browser/EmbeddedBrowser.svelte';
  import BrowserViewerTab from '$lib/components/browser/BrowserViewerTab.svelte';
  import * as Menu from '$lib/components/ui/menu';
  import { faRobot } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { getPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import { findSourcePanelId } from '$lib/utils/workspace-navigation';
  import { isCmdClickModifier } from '$shared/utils/link-helpers';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import {
    BROWSER_VIEWPORT_CHANGE_EVENT,
    browserViewportAction,
  } from '$lib/components/browser/browser-viewport-action';
  import {
    findScriptForBrowserTab,
    resolveOwnerName,
  } from '$lib/components/workspace/sidebar-browser-tabs';
  import {
    resolveRecoveredTabUrl,
    stepScriptRestartWait,
    type BrowserScriptRecovery,
    type ScriptRestartWait,
  } from '$lib/components/browser/browser-script-recovery';
  import { isLiveScriptStatus } from '$features/scripts/utils/script-status';
  import {
    selectWorkspaceScriptEntries,
    selectWorkspaceScriptOperations,
  } from '$store/renderer/slices/scripts/scripts-selectors';
  import {
    restartScriptRequested,
    startScriptRequested,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import {
    updateTabBrowserUrl,
    updateTabTitle,
    updateTabFavicon,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { updateContextItem } from '$store/renderer/slices/context/context-slice';
  import { selectPendingPanelReveal } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import {
    selectBrowserTabHost,
    selectOwnClientId,
  } from '$store/renderer/slices/browser-clients/browser-clients-selectors';
  import {
    closeBrowserTabRequested,
    navigateBrowserTabRequested,
  } from '$store/renderer/slices/browser-clients/browser-clients-slice';
  import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { browserPagesMode } from '$lib/components/browser/main-owned-browser-page';
  import { tabWindowsAvailable } from '$lib/tab-window/tab-window-availability';
  import { isTabWindowLayoutId } from '$shared/types/tab-window';
  import { openTabInOwnWindowRequested } from '$store/renderer/slices/tab-window/tab-window-slice';

  let { tab, workspaceId, layoutId, isActive, isPanelFocused, onFocus }: TabTypeComponentProps =
    $props();

  // Browser URL from tab data
  const browserUrl = $derived(tab.browserUrl ?? 'about:blank');
  const panelLayoutId = $derived(layoutId ?? workspaceId);
  // On Intent OS a tab's own window is full screen on its own workspace.
  const canOpenOwnWindow = $derived(
    $browserPagesMode === 'main' && tabWindowsAvailable() && !isTabWindowLayoutId(panelLayoutId),
  );

  // A focus-preserving reveal (agent openTab { visible: true }, monorepo#3045)
  // activates this tab in an already-focused panel; it must not autofocus the
  // URL bar on mount, or it steals DOM focus from wherever the user is typing.
  const panelLayoutIdStore = writable(untrack(() => panelLayoutId));
  $effect(() => panelLayoutIdStore.set(panelLayoutId));
  const pendingPanelReveal$ = selectPendingPanelReveal(panelLayoutIdStore);
  const isFocusPreservingReveal = $derived(
    $pendingPanelReveal$?.tabId === tab.id && $pendingPanelReveal$.preserveFocus === true,
  );

  // Owner agent display name for the panel header chip.
  const workspaceIdStore = writable(workspaceId);
  $effect(() => workspaceIdStore.set(workspaceId));
  const agents$ = selectAllWorkspaceAgents(workspaceIdStore);
  const ownerAgentName = $derived(
    tab.ownerAgentId ? resolveOwnerName(tab.ownerAgentId, $agents$, tab.ownerAgentName) : undefined,
  );
  function openOwnerAgent(event: MouseEvent) {
    if (!tab.ownerAgentId) return;
    appStore.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId: tab.ownerAgentId,
        sourcePanelId: findSourcePanelId(viewportActionNode ?? event.target),
        openInAdjacentPanel: isCmdClickModifier({ event }),
      }),
    );
  }
  const headerContext = getPanelHeaderContext();
  $effect(() => {
    if (!headerContext || !isActive || !tab.ownerAgentId) return;
    return headerContext.registerActions({ actions: connectedAgent });
  });
  let viewportActionNode: HTMLDivElement | null = $state(null);

  // The live webview mounts only on the tab's host (REV-2 §5.45). A tab the
  // registry homes on another client is a mirror here: its own webview
  // follows the canonical URL and forwards navigation to the host; no
  // navigation/title reports.
  const ownClientId$ = selectOwnClientId();
  const isHostedHere = $derived(
    tab.hostClientId === undefined || tab.hostClientId === $ownClientId$,
  );
  const hostClientIdStore = writable(untrack(() => tab.hostClientId ?? ''));
  $effect(() => hostClientIdStore.set(tab.hostClientId ?? ''));
  const tabHost$ = selectBrowserTabHost(hostClientIdStore, workspaceIdStore);

  const scripts$ = selectWorkspaceScriptEntries(workspaceIdStore);
  const scriptOperations$ = selectWorkspaceScriptOperations(workspaceIdStore);
  let scriptRestartWait = $state<ScriptRestartWait | null>(null);
  let scriptReloadToken = $state(0);
  let scriptReloadTargetUrl = $state<string | undefined>(undefined);

  $effect(() => {
    void tab.id;
    scriptRestartWait = null;
    scriptReloadTargetUrl = undefined;
  });

  // Pin the script being restarted so clearing runtime ports/URL mid-restart
  // never causes the Restart button to vanish under the user's cursor.
  const matchingScript = $derived.by(() => {
    if (scriptRestartWait) {
      const pinned = $scripts$.find((entry) => entry.id === scriptRestartWait?.scriptId);
      if (pinned) return pinned;
    }
    return findScriptForBrowserTab(tab, $scripts$);
  });

  $effect(() => {
    const wait = scriptRestartWait;
    if (!wait) return;
    const script = $scripts$.find((entry) => entry.id === wait.scriptId);
    const operation = $scriptOperations$[wait.scriptId];
    const step = stepScriptRestartWait(wait, script, operation);
    if (step.kind === 'cancel') {
      scriptRestartWait = null;
      return;
    }
    if (step.kind === 'reload') {
      scriptRestartWait = null;
      scriptReloadTargetUrl = resolveRecoveredTabUrl(
        tab.browserRequestedUrl ?? tab.browserUrl,
        step.targetUrl,
      );
      scriptReloadToken += 1;
      return;
    }
    if (step.next.sawTransition !== wait.sawTransition) {
      scriptRestartWait = step.next;
    }
    if (step.kind === 'wait-for-url') {
      const timer = setTimeout(() => {
        if (scriptRestartWait?.scriptId === wait.scriptId) {
          scriptRestartWait = null;
          scriptReloadTargetUrl = undefined;
          scriptReloadToken += 1;
        }
      }, 3000);
      return () => clearTimeout(timer);
    }
  });

  const scriptRecovery = $derived.by<BrowserScriptRecovery | undefined>(() => {
    const script = matchingScript;
    if (!script) return undefined;
    const operation = $scriptOperations$[script.id];
    const running = isLiveScriptStatus(script.runtime.status);
    const busy =
      scriptRestartWait?.scriptId === script.id ||
      script.runtime.status === 'starting' ||
      script.runtime.status === 'restarting' ||
      operation?.pending === true;
    return {
      scriptId: script.id,
      name: script.name,
      running,
      busy,
      onRestart: () => {
        scriptRestartWait = {
          scriptId: script.id,
          prevStartedAt: script.runtime.startedAt ?? null,
          sawTransition: false,
        };
        appStore.dispatch(
          running
            ? restartScriptRequested(workspaceId, script.id)
            : startScriptRequested(workspaceId, script.id),
        );
      },
    };
  });
</script>

{#snippet connectedAgent()}
  {#if tab.ownerAgentId}
    <Menu.CommandItem
      icon={faRobot}
      label={m.browser_embedded_ownerChip_ariaLabel({ name: ownerAgentName ?? tab.ownerAgentId })}
      onclick={openOwnerAgent}
      data-browser-owner-chip={tab.ownerAgentId}
    />
  {/if}
{/snippet}

<div class="flex h-full flex-col" data-browser-tab-frame>
  {#if !isHostedHere}
    <div
      use:browserClientConsumer={workspaceId}
      bind:this={viewportActionNode}
      class="min-h-0 flex-1"
      data-browser-tab-mirror={tab.hostClientId}
    >
      <BrowserViewerTab
        url={browserUrl}
        requestedUrl={tab.browserRequestedUrl}
        title={tab.title}
        host={$tabHost$}
        agentOwned={!!tab.ownerAgentId}
        {isActive}
        {scriptRecovery}
        reloadToken={scriptReloadToken}
        reloadTargetUrl={scriptReloadTargetUrl}
        onNavigate={(newUrl: string) => {
          return appStore.dispatch(navigateBrowserTabRequested(tab.id, newUrl));
        }}
        onClose={({ force }) => {
          appStore.dispatch(closeBrowserTabRequested(tab.id, force));
        }}
        onFaviconChange={(faviconUrl: string) => {
          appStore.dispatch(updateTabFavicon(panelLayoutId, tab.id, faviconUrl));
        }}
        {onFocus}
      />
    </div>
  {:else if browserUrl}
    <div
      use:browserClientConsumer={workspaceId}
      bind:this={viewportActionNode}
      class="min-h-0 flex-1"
      use:browserViewportAction={{ layoutId: panelLayoutId, tabId: tab.id }}
    >
      <EmbeddedBrowser
        url={browserUrl}
        requestedUrl={tab.browserRequestedUrl}
        {workspaceId}
        tabId={tab.id}
        {isActive}
        {scriptRecovery}
        reloadToken={scriptReloadToken}
        reloadTargetUrl={scriptReloadTargetUrl}
        focusUrlBarOnMount={isActive && isPanelFocused && !isFocusPreservingReveal}
        isFocused={isPanelFocused}
        ownerAgentId={tab.ownerAgentId}
        viewport={tab.viewport ?? { mode: 'fit' }}
        onViewportChange={(viewport) => {
          viewportActionNode?.dispatchEvent(
            new CustomEvent(BROWSER_VIEWPORT_CHANGE_EVENT, { detail: viewport }),
          );
        }}
        onNavigate={(newUrl: string, requestedUrl?: string) => {
          // Update the tab's browserUrl so it stays in sync with actual location.
          // An address-bar alias resolution names its pre-rewrite URL so the tab
          // restores by re-resolving it; other navigations keep the auto mode.
          appStore.dispatch(
            requestedUrl === undefined
              ? updateTabBrowserUrl(panelLayoutId, tab.id, newUrl)
              : updateTabBrowserUrl(panelLayoutId, tab.id, newUrl, requestedUrl),
          );
          // Update context store item if this tab is linked to one
          if (tab.contextItemId) {
            appStore.dispatch(updateContextItem(workspaceId, tab.contextItemId, { url: newUrl }));
          }
        }}
        onTitleChange={(title: string) => {
          // Update the tab title in the panel layout
          appStore.dispatch(updateTabTitle(panelLayoutId, tab.id, title));
          // Update context store item title if this tab is linked to one
          if (tab.contextItemId) {
            appStore.dispatch(updateContextItem(workspaceId, tab.contextItemId, { title }));
          }
        }}
        onFaviconChange={(faviconUrl: string) => {
          // Update the tab's favicon URL in the panel layout
          appStore.dispatch(updateTabFavicon(panelLayoutId, tab.id, faviconUrl));
        }}
        {onFocus}
        onFullScreen={canOpenOwnWindow
          ? () => appStore.dispatch(openTabInOwnWindowRequested(panelLayoutId, workspaceId, tab.id))
          : undefined}
      />
    </div>
  {/if}
</div>
