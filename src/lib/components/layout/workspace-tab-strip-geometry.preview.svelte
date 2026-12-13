<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { WorkspaceTabGroup } from '$store/renderer/slices/tab-state/tab-groups';
  import type { Workspace as PreviewWorkspace } from '$shared/types';

  export interface WorkspaceTabStripGeometryPreviewProps {
    activeWorkspaceId?: string;
    initialOpenWorkspaceIds?: string[];
    interactive?: boolean;
    zoomFactor?: number;
    fullTitlebar?: boolean;
    windowsOverlay?: boolean;
    menuInitiallyOpen?: boolean;
    /** Extra tabs appended after the default geometry tabs. */
    extraWorkspaces?: Array<
      { id: string; title: string } & Partial<
        Pick<PreviewWorkspace, 'repositoryOwner' | 'repositoryName'>
      >
    >;
    tabGroups?: WorkspaceTabGroup[];
    widthPx?: number;
  }

  const ids = ['geometry-alpha', 'geometry-beta', 'geometry-gamma'];

  export const preview = definePreview<WorkspaceTabStripGeometryPreviewProps>({
    id: 'workspace-tab-strip-geometry',
    title: 'Workspace tab-strip geometry',
    defaultState: 'first-tab',
    states: {
      default: { props: {} },
      'windows-menu': {
        props: { fullTitlebar: true, windowsOverlay: true, menuInitiallyOpen: true },
      },
      'windows-overlay': {
        props: { fullTitlebar: true, windowsOverlay: true, activeWorkspaceId: ids[0] },
      },
      'first-tab': { props: { activeWorkspaceId: ids[0] } },
      'zoom-110': { props: { activeWorkspaceId: ids[0], zoomFactor: 1.1 } },
      'zoom-125': { props: { activeWorkspaceId: ids[0], zoomFactor: 1.25 } },
      'middle-tab': { props: { activeWorkspaceId: ids[1] } },
      'open-close': { props: { initialOpenWorkspaceIds: ids.slice(0, 2), interactive: true } },
    },
  });
</script>

<script lang="ts">
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { onMount } from 'svelte';
  import { watchReducedMotion } from '$lib/utils/reduced-motion.svelte';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { windowsTitleBarOverlay } from '$shared/window-titlebar';
  import { Button } from '$lib/components/ui/button';
  import IntentNavigationIcon from '$lib/icons/IntentNavigationIcon.svelte';
  import { store } from '$store/renderer/configured-store';
  import {
    closeWorkspaceTab,
    loadWorkspaceTabsState,
    openWorkspaceTab,
  } from '$store/renderer/slices/tab-state/tab-state-slice';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    TITLEBAR_LEFT_DRAG_SURFACE_CLASS,
    getWorkspaceTabBorderMaskImage,
    getWorkspaceTabLeadingInsetPx,
    getWorkspaceTabScrollerMarginLeftPx,
    WINDOW_TITLEBAR_HEIGHT_PX,
    getCounterScaledTitlebarHeight,
    WORKSPACE_TAB_MOTION_DURATION_MS,
    WORKSPACE_TAB_MOTION_EASING,
    type WorkspaceTabBorderMaskBounds,
  } from './titlebar-geometry';
  import WorkspaceTabStrip from './WorkspaceTabStrip.svelte';
  import WindowTitleBar from './WindowTitleBar.svelte';

  const timestamp = '2026-09-01T12:00:00.000Z';
  let {
    activeWorkspaceId,
    initialOpenWorkspaceIds = ids,
    interactive = false,
    zoomFactor = 1,
    fullTitlebar = false,
    windowsOverlay,
    menuInitiallyOpen,
    extraWorkspaces = [],
    tabGroups,
    widthPx = 360,
  }: WorkspaceTabStripGeometryPreviewProps = $props();
  let activeTabBounds = $state<WorkspaceTabBorderMaskBounds | null>(null);
  let activeTabTracking = $state(false);
  const reducedMotion = watchReducedMotion();
  const leadingInsetPx = getWorkspaceTabLeadingInsetPx();
  const scrollerMarginLeftPx = getWorkspaceTabScrollerMarginLeftPx();

  const previewWorkspaces = () => [
    ...ids.map((id, index) => ({ id, title: `Geometry workspace ${index + 1}` })),
    ...extraWorkspaces,
  ];
  for (const [index, { id, title, ...repository }] of previewWorkspaces().entries()) {
    const workspace: Workspace = {
      ...repository,
      id: WorkspaceId(id),
      title,
      branch: `geometry-${index + 1}`,
      changesets: [],
      timeline: [],
      conversationInfo: [],
      status: WorkspaceStatus.Active,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    store.dispatch(setWorkspaceEntity(workspace));
  }
  function initializeTabs() {
    store.dispatch(
      loadWorkspaceTabsState({
        openTabs: initialOpenWorkspaceIds,
        currentTabId: activeWorkspaceId ?? initialOpenWorkspaceIds.at(-1) ?? null,
        pinnedTabs: [],
        unsavedTabs: [],
        optimisticTabs: [],
        tabOrder: initialOpenWorkspaceIds,
        tabGroups,
      }),
    );
  }

  initializeTabs();

  onMount(() => reducedMotion.cleanup);
</script>

{#if fullTitlebar}
  <div class="relative">
    <WindowTitleBar {windowsOverlay} {menuInitiallyOpen} />
    {#if windowsOverlay}
      <div
        aria-hidden="true"
        class="absolute top-0 right-0 grid h-[35px] w-[138px] grid-cols-3 place-items-center text-[color:var(--light-symbol)] dark:text-[color:var(--dark-symbol)]"
        style:--light-symbol={windowsTitleBarOverlay(false).symbolColor}
        style:--dark-symbol={windowsTitleBarOverlay(true).symbolColor}
      >
        <span>−</span><span>□</span><span>×</span>
      </div>
    {/if}
  </div>
{:else}
  <div
    class="window-title-bar-wrapper"
    style:height="{getCounterScaledTitlebarHeight(zoomFactor)}px"
    style:width="{widthPx}px"
    data-titlebar-geometry-root
  >
    <div
      class="window-title-bar"
      style:height="{WINDOW_TITLEBAR_HEIGHT_PX}px"
      style:transform="scale({1 / zoomFactor})"
      style:transform-origin="top left"
      style:width="{100 * zoomFactor}%"
    >
      <div class={TITLEBAR_LEFT_DRAG_SURFACE_CLASS} data-titlebar-left-drag-surface>
        <div class="fixed-controls">
          <span class="preview-logo" data-preview-logo>
            <IntentNavigationIcon name="dandelion" size={16} />
          </span>
        </div>
        <div class="workspace-controls" data-titlebar-workspace-controls>
          <WorkspaceTabStrip
            activeWorkspaceId={interactive ? undefined : activeWorkspaceId}
            {leadingInsetPx}
            {scrollerMarginLeftPx}
            horizontalPositionTrackingKey={leadingInsetPx + scrollerMarginLeftPx}
            onActiveTabBoundsChange={(bounds) => (activeTabBounds = bounds)}
            onActiveTabTrackingChange={(tracking) => (activeTabTracking = tracking)}
          />
          <div
            class="preview-launcher"
            data-preview-launcher
            aria-hidden="true"
            style:translate="var(--workspace-tab-launcher-offset, 0px) 0"
          >
            +
          </div>
        </div>
        <div class="drag-handle"></div>
      </div>
      {#if activeTabBounds}
        <div
          class="active-tab-mask"
          style:left={`${activeTabBounds.left}px`}
          style:width={`${activeTabBounds.width}px`}
          style:mask-image={getWorkspaceTabBorderMaskImage(activeTabBounds)}
          style:transition={activeTabTracking || reducedMotion.current
            ? 'none'
            : `left ${WORKSPACE_TAB_MOTION_DURATION_MS}ms ${WORKSPACE_TAB_MOTION_EASING}, width ${WORKSPACE_TAB_MOTION_DURATION_MS}ms ${WORKSPACE_TAB_MOTION_EASING}`}
          data-active-tab-border-mask
        ></div>
      {/if}
      <div></div>
    </div>
    <div class="preview-panel" data-preview-panel></div>
  </div>
{/if}

{#if interactive}
  <div class="preview-controls">
    <!-- i18n-ignore (component preview control) -->
    <Button type="button" onclick={() => store.dispatch(openWorkspaceTab(ids[2]))} data-open-tab>
      Open tab
    </Button>
    <!-- i18n-ignore (component preview control) -->
    <Button type="button" onclick={() => store.dispatch(closeWorkspaceTab(ids[2]))} data-close-tab>
      Close tab
    </Button>
  </div>
{/if}

<style>
  .window-title-bar-wrapper {
    position: relative;
    z-index: var(--layer-chrome);
    width: 360px;
  }

  .window-title-bar {
    box-sizing: border-box;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    position: relative;
    width: 100%;
    padding-top: 2px;
  }

  .active-tab-mask {
    position: absolute;
    bottom: -2px;
    height: 4px;
    background: hsl(var(--sidebar));
    pointer-events: none;
  }

  .preview-panel {
    position: absolute;
    z-index: -1;
    top: 100%;
    left: 0;
    box-sizing: border-box;
    width: 100%;
    height: 16px;
    border-top: 1px solid hsl(var(--border));
    background: hsl(var(--sidebar));
  }

  .preview-controls {
    display: flex;
    gap: 8px;
    padding: 12px;
  }

  .titlebar-left-drag-surface {
    display: flex;
    min-width: 0;
    align-self: stretch;
    align-items: center;
    gap: 4px;
  }

  .fixed-controls {
    display: grid;
    width: 32px;
    height: 32px;
    flex: none;
    place-items: center;
  }

  .preview-logo {
    display: grid;
    width: 20px;
    height: 20px;
    place-items: center;
  }

  .workspace-controls {
    display: flex;
    min-width: 0;
    align-self: flex-end;
    align-items: center;
    gap: 4px;
  }

  .preview-launcher {
    display: grid;
    width: 32px;
    height: 32px;
    flex: none;
    place-items: center;
  }

  .drag-handle {
    min-width: 48px;
    flex: 1;
  }
</style>
