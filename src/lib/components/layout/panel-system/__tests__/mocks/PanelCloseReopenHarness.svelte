<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import PanelLayout from '../../PanelLayout.svelte';
  import TeardownDerivedItem from './TeardownDerivedItem.svelte';
  import { KeyboardShortcutManager } from '$lib/utils/keyboardShortcuts';
  import { registerWorkspaceTabShortcuts } from '$features/workspace/utils/workspace-tab-navigation';
  import { store as appStore } from '$store/renderer/store';
  import {
    clearPanelLayout,
    initializeLayout,
    setActiveTab,
    setRestoreStatus,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { selectPanels } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { loadWorkspaceTabsState } from '$store/renderer/slices/tab-state/tab-state-slice';

  let { isMac = false }: { isMac?: boolean } = $props();
  // svelte-ignore state_referenced_locally - component-test props are fixed for each mount
  const initialIsMac = $state.snapshot(isMac);
  const workspaceId = `close-reopen-blank-${initialIsMac ? 'mac' : 'non-mac'}`;
  const panelId = 'p1';
  const tabIds = ['tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6'];

  const disposeStore = appStore.init();

  appStore.dispatch(
    loadWorkspaceTabsState({
      openTabs: [workspaceId],
      currentTabId: workspaceId,
      pinnedTabs: [],
      unsavedTabs: [],
      optimisticTabs: [],
      tabOrder: [workspaceId],
      workspaceStacks: [[workspaceId]],
    }),
  );

  appStore.dispatch(
    initializeLayout(workspaceId, {
      root: { type: 'panel', panelId },
      panels: {
        [panelId]: {
          id: panelId,
          tabs: tabIds.map((id, index) => ({
            id,
            type: 'note' as const,
            title: `Note ${index + 1}`,
            noteId: `note-${index + 1}`,
            workspaceId,
            closable: true,
          })),
          activeTabId: tabIds[0],
        },
      },
      focusedPanelId: panelId,
      columnCount: 1,
      canvasWidth: 960,
    }),
  );
  appStore.dispatch(setRestoreStatus(workspaceId, 'restored'));

  const panels$ = selectPanels(workspaceId);
  const shortcutManager = new KeyboardShortcutManager();

  // Probe for Svelte 5.60.0 each-block disconnect when a removed item's teardown
  // evaluates a dirty $derived and a follow-up $effect updates the cache map.
  let probeItems = $state(['a', 'b', 'c']);
  let probeActive = $state('c');
  let probeVersion = $state(1);
  let probeCache = $state(new Map<string, number>([['c', 1]]));
  let teardownReads = $state(0);

  $effect(() => {
    const activeId = probeActive;
    const items = probeItems;
    const stamp = probeVersion;
    untrack(() => {
      const next = new Map<string, number>();
      for (const [id, ts] of probeCache) {
        if (items.includes(id)) next.set(id, ts);
      }
      if (items.includes(activeId)) next.set(activeId, stamp);
      probeCache = next;
    });
  });

  let probeRendered = $derived(probeItems.filter((id) => probeCache.has(id)));

  function activateTab(tabId: string) {
    appStore.dispatch(setActiveTab(workspaceId, tabId, panelId));
  }

  function stepTeardownClose() {
    probeVersion += 1;
    probeItems = ['a', 'b'];
    probeActive = 'b';
  }

  function stepTeardownChurn() {
    probeVersion += 1;
  }

  function stepTeardownReopen() {
    probeVersion += 1;
    probeItems = ['a', 'b', 'c'];
    probeActive = 'c';
  }

  onMount(() => {
    registerWorkspaceTabShortcuts({
      isMac: initialIsMac,
      register: (shortcut) => shortcutManager.register(shortcut),
      store: appStore,
      getCurrentPath: () => `/workspace/${workspaceId}`,
      navigate: () => undefined,
      openNewWorkspace: () => undefined,
    });
    shortcutManager.attach();
  });

  onDestroy(() => {
    shortcutManager.destroy();
    appStore.dispatch(clearPanelLayout(workspaceId));
    disposeStore();
  });
</script>

<output
  data-testid="panel-close-reopen-state"
  data-active-tab={$panels$[panelId]?.activeTabId ?? ''}
  data-active-title={$panels$[panelId]?.tabs.find(
    (tab) => tab.id === $panels$[panelId]?.activeTabId,
  )?.title ?? ''}
  data-tab-ids={($panels$[panelId]?.tabs ?? []).map((tab) => tab.id).join(',')}
  data-probe-active={probeActive}
  data-probe-rendered={probeRendered.join(',')}
  data-teardown-reads={teardownReads}
></output>

<div data-testid="tab-activator-controls">
  {#each tabIds as id (id)}
    <button type="button" data-testid={`activate-${id}`} onclick={() => activateTab(id)}>
      {id}
    </button>
  {/each}
  <button type="button" data-testid="probe-close" onclick={stepTeardownClose}>close</button>
  <button type="button" data-testid="probe-churn" onclick={stepTeardownChurn}>churn</button>
  <button type="button" data-testid="probe-reopen" onclick={stepTeardownReopen}>reopen</button>
</div>

<div data-testid="svelte-each-teardown-probe">
  {#each probeRendered as id (id)}
    <div
      data-testid="probe-wrapper"
      data-probe-id={id}
      style:display={id === probeActive ? 'block' : 'none'}
    >
      <TeardownDerivedItem
        {id}
        version={probeVersion}
        onTeardownRead={() => {
          teardownReads += 1;
        }}
      />
    </div>
  {/each}
</div>

<div class="relative h-96 w-240">
  <div class="h-full overflow-x-auto">
    <div class="h-full min-w-0">
      <PanelLayout {workspaceId} layoutId={workspaceId} canvasSizing="viewport" />
    </div>
  </div>
</div>
