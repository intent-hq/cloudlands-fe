<script lang="ts">
  import PanelLayout from '../../PanelLayout.svelte';
  import { store as appStore } from '$store/renderer/store';
  import {
    clearPanelLayout,
    initializeLayout,
    setRestoreStatus,
    toggleExpandPanel,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { selectExpandedPanelId } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import type {
    PanelColumnCount,
    PanelTabType,
  } from '$store/renderer/slices/panel-layout/panel-layout-types';

  appStore.init();

  let {
    viewportWidth = 1211,
    panelTypes = ['note', 'browser'],
    zoomFactor = 1,
  }: {
    viewportWidth?: number;
    panelTypes?: PanelTabType[];
    zoomFactor?: number;
  } = $props();

  // svelte-ignore state_referenced_locally - test props define immutable initial layout
  const initialTypes = $state.snapshot(panelTypes);
  // svelte-ignore state_referenced_locally - test props define immutable initial layout
  const initialViewportWidth = $state.snapshot(viewportWidth);
  // svelte-ignore state_referenced_locally - test props define immutable initial layout
  const initialZoomFactor = $state.snapshot(zoomFactor);
  const layoutId = `resize-recovery-${initialViewportWidth}-${initialTypes.join('-')}-${initialZoomFactor}`;
  const expandedPanelId$ = selectExpandedPanelId(layoutId);
  const panelIds = initialTypes.map((_, index) => `p${index + 1}`);

  appStore.dispatch(clearPanelLayout(layoutId));
  appStore.dispatch(
    initializeLayout(layoutId, {
      root: {
        type: 'split',
        direction: 'horizontal',
        sizes: panelIds.map(() => 100 / panelIds.length),
        children: panelIds.map((panelId) => ({ type: 'panel' as const, panelId })),
      },
      panels: Object.fromEntries(
        panelIds.map((panelId, index) => {
          const type = initialTypes[index];
          const tabId = `${panelId}-tab`;
          return [
            panelId,
            {
              id: panelId,
              tabs: [
                {
                  id: tabId,
                  type,
                  title: type === 'browser' ? 'Browser' : `Panel ${index + 1}`,
                  workspaceId: layoutId,
                  closable: true,
                  ...(type === 'browser' ? { browserUrl: 'about:blank' } : {}),
                },
              ],
              activeTabId: tabId,
            },
          ];
        }),
      ),
      focusedPanelId: panelIds[0],
      columnCount: Math.min(4, Math.max(1, panelIds.length)) as PanelColumnCount,
    }),
  );
  appStore.dispatch(setRestoreStatus(layoutId, 'restored'));

  function expandLastPanel() {
    const targetPanelId = panelIds.at(-1);
    if (targetPanelId) appStore.dispatch(toggleExpandPanel(layoutId, targetPanelId));
  }
</script>

<button type="button" data-testid="expand-last-panel" onclick={expandLastPanel}>
  Expand last panel
</button>

<div
  data-testid="resize-recovery-host"
  data-expanded-panel-id={$expandedPanelId$ ?? ''}
  style:width={`${initialViewportWidth}px`}
  style:zoom={initialZoomFactor}
  class="h-[520px] overflow-hidden bg-sidebar"
>
  <PanelLayout workspaceId={layoutId} {layoutId} canvasSizing="viewport" />
</div>
