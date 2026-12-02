<script lang="ts">
  import { onDestroy } from 'svelte';
  import { overrideMockIpcHandler } from '$shared/ipc-mock-router';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { store } from '$store/renderer/store';
  import { ownClientIdReceived } from '$store/renderer/slices/browser-clients/browser-clients-slice';
  import {
    clearPanelLayout,
    initializeLayout,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  // eslint-disable-next-line themis/forbidden-component-import -- CT runs the real tab-window owner so Full screen is observed at its IPC.
  import { tabWindowSaga } from '$store/renderer/slices/tab-window/sagas/tab-window-saga';
  // eslint-disable-next-line themis/forbidden-component-import -- CT runs the real Labs read that picks the browser pages path.
  import { browserViewsLabSaga } from '$store/renderer/slices/browser-views-lab/sagas/browser-views-lab-saga';
  import { browserPagesMode } from '$lib/components/browser/main-owned-browser-page';
  import { registerPageFullScreen } from '$lib/components/browser/page-full-screen';
  import * as Menu from '$lib/components/ui/menu';
  import PanelTabBar from '../../PanelTabBar.svelte';
  import { installMockElectronBridge } from '../../../../../../test/ct-mock-electron-bridge';

  let {
    intentOs = false,
    tabWindows = false,
    pageFullScreen = false,
    mirrored = false,
  }: {
    /** Answer the preload's `intentOs` flag the way main does on Intent OS. */
    intentOs?: boolean;
    /** Answer the browser pages Labs read as on (needs a bridge at page load, see the spec). */
    tabWindows?: boolean;
    /** Register the page's own full-screen entry, as EmbeddedBrowser does. */
    pageFullScreen?: boolean;
    /** The page is hosted by another client (its viewer has no browser ⋮ menu). */
    mirrored?: boolean;
  } = $props();

  const workspaceId = 'intent-os-browser-workspace';
  // Its own id, so a swapped workspace/layout argument shows in the tab-window request.
  const layoutId = 'intent-os-browser-layout';
  const panelId = 'intent-os-browser-panel';
  // svelte-ignore state_referenced_locally - the props seed the fixture once
  const tab: PanelTab = {
    id: 'intent-os-browser-tab',
    type: 'browser',
    title: 'Example page',
    closable: true,
    browserUrl: 'https://example.com/intent-os',
    hostClientId: mirrored ? 'other-client' : undefined,
  };

  const cleanups: Array<() => void> = [];
  // svelte-ignore state_referenced_locally - the props seed the fixture once
  if (intentOs) {
    cleanups.push(installMockElectronBridge({}));
    (window.electronAPI as unknown as { intentOs: boolean }).intentOs = true;
  }

  let openedExternalUrl = $state('');
  let openedTabWindow = $state('');
  let pageFullScreenCount = $state(0);
  cleanups.push(
    overrideMockIpcHandler('shell:openExternal', (payload) => {
      openedExternalUrl = (payload as { url: string }).url;
      return { success: true };
    }),
    overrideMockIpcHandler(IPC_CHANNELS.BROWSER_VIEW.GET_LAB, () => ({
      enabled: tabWindows,
      active: tabWindows,
    })),
    overrideMockIpcHandler(IPC_CHANNELS.TAB_WINDOW.IS_OPEN, () => false),
    overrideMockIpcHandler(IPC_CHANNELS.TAB_WINDOW.OPEN, (payload) => {
      const open = payload as { sourceLayoutId: string; workspaceId: string; tab: PanelTab };
      openedTabWindow = `${open.workspaceId} ${open.sourceLayoutId} ${open.tab.id}`;
      return { ok: true };
    }),
  );

  store.dispatch(clearPanelLayout(layoutId));
  store.dispatch(ownClientIdReceived('intent-os-own-client'));
  store.dispatch(
    initializeLayout(layoutId, {
      root: { type: 'panel', panelId },
      panels: { [panelId]: { id: panelId, tabs: [tab], activeTabId: tab.id } },
      focusedPanelId: panelId,
    }),
  );
  const disposeStore = startRootStoreLifecycle(store, {
    startSagas: (target) => [target.runSaga(browserViewsLabSaga), target.runSaga(tabWindowSaga)],
  });
  // svelte-ignore state_referenced_locally - the props seed the fixture once
  if (pageFullScreen) cleanups.push(registerPageFullScreen(tab.id, () => pageFullScreenCount++));

  onDestroy(() => {
    disposeStore();
    store.dispatch(clearPanelLayout(layoutId));
    for (const cleanup of cleanups.reverse()) cleanup();
  });
</script>

{#snippet contentAction()}
  <Menu.CommandItem label="Content command action" onclick={() => {}} />
{/snippet}

<section
  class="w-[560px] bg-background text-foreground"
  data-testid="intent-os-browser-host"
  data-pages-mode={$browserPagesMode}
  data-opened-external-url={openedExternalUrl}
  data-opened-tab-window={openedTabWindow}
  data-page-full-screen-count={pageFullScreenCount}
>
  <PanelTabBar
    tabs={[tab]}
    activeTabId={tab.id}
    {panelId}
    {layoutId}
    {workspaceId}
    isRightmostPanel
    showTabStrip
    contentActions={{ actions: contentAction }}
    isFocused
  />
</section>
