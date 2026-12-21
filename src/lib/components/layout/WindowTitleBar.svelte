<script lang="ts">
  /**
   * WindowTitleBar - VS Code/Spotlight-style title bar with search bar and layout controls
   *
   * Features:
   * - Back/forward navigation for focus history (navigates between previously focused tabs)
   * - Centered search bar with workspace name + active tab info (opens command palette on click)
   * - Layout controls on the right (always expanded - minimap, preset dropdown, AI prompt)
   * - Counter-scaling to maintain fixed position relative to macOS traffic lights when zoomed
   */

  import { page } from '$app/state';
  import { m } from '$shared/paraglide/messages.js';
  import { selectWindowGuestSession } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
  import { formatGuestSessionLabel } from '$lib/utils/connection-label';
  import { invoke } from '$lib/electron-bridge';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { watchReducedMotion } from '$lib/utils/reduced-motion.svelte';
  import { selectActiveTab } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { directSelectorReadable } from '$store/renderer/utils/direct-selector';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';

  import { useDesktopView } from '$features/desktop-views/context';
  import { onMount } from 'svelte';
  const readView = useDesktopView();
  const bench = $derived(readView().sidebar === 'workspaces');
  import { writable } from 'svelte/store';
  import {
    selectZoomFactor,
    selectCounterScale,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { navigateBackFromSettings, navigateToSettings } from '$lib/utils/workspace-navigation';
  import IntentNavigationIcon from '$lib/icons/IntentNavigationIcon.svelte';
  import {
    TITLEBAR_NAVIGATION_CONTROL_CLASS,
    TITLEBAR_NAVIGATION_GLYPH_CLASS,
  } from './titlebar-navigation';
  import {
    getCounterScaledTitlebarHeight,
    getWorkspaceTabBorderMaskImage,
    getWorkspaceTabLeadingInsetPx,
    getWorkspaceTabScrollerMarginLeftPx,
    TITLEBAR_LEFT_DRAG_SURFACE_CLASS,
    WINDOW_TITLEBAR_HEIGHT_PX,
    WORKSPACE_TAB_MOTION_DURATION_MS,
    WORKSPACE_TAB_MOTION_EASING,
    type WorkspaceTabBorderMaskBounds,
  } from './titlebar-geometry';
  import DaemonStatusIndicator from './DaemonStatusIndicator.svelte';
  import WorkspaceTabStrip from './WorkspaceTabStrip.svelte';
  import WorkspaceRepoLauncher from './WorkspaceRepoLauncher.svelte';
  import SidebarNav from './sidebar-nav/SidebarNav.svelte';
  import {
    selectMachineRailShown,
    selectIsRailMachineShown,
  } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { selectOnboardingActive } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';

  interface Props {
    workspaceId?: string;
    windowsOverlay?: boolean;
  }

  let {
    workspaceId,
    windowsOverlay = typeof navigator !== 'undefined' &&
      hasCapability('windowChrome') &&
      navigator.userAgent.includes('Windows NT'),
  }: Props = $props();
  let activeTabBounds = $state<WorkspaceTabBorderMaskBounds | null>(null);
  let activeTabTracking = $state(false);
  const reducedMotion = watchReducedMotion();
  const routedWorkspaceId = $derived(
    page.url.pathname.startsWith('/workspace/') && page.params.id !== 'new'
      ? (page.params.id ?? null)
      : null,
  );
  const onboardingActive$ = selectOnboardingActive();
  // While the machine rail shows, the status menu moves to the machine's rail item.
  const machineRailShown$ = selectMachineRailShown();
  const isMachineShown$ = selectIsRailMachineShown();

  let fixedControlsEl = $state<HTMLDivElement | null>(null);
  let fixedControlsTrailingInset = $state(0);

  $effect(() => {
    const el = fixedControlsEl;
    if (!el) return;
    const measure = () => {
      fixedControlsTrailingInset = Number.parseFloat(getComputedStyle(el).paddingRight) || 0;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  const workspaceTabLeadingInsetPx = getWorkspaceTabLeadingInsetPx();
  const workspaceTabScrollerMarginLeftPx = getWorkspaceTabScrollerMarginLeftPx();
  const workspaceControlsOffset = $derived(-fixedControlsTrailingInset);

  function handleActiveTabBoundsChange(bounds: WorkspaceTabBorderMaskBounds | null) {
    activeTabBounds = bounds;
  }

  function handleActiveTabTrackingChange(tracking: boolean) {
    activeTabTracking = tracking;
  }

  // Zoom selectors
  const zoomFactor = selectZoomFactor();
  const counterScale = selectCounterScale();
  // The native window title follows Redux per dispatch, not on the
  // animation-frame cadence, so it updates even while the renderer's frames
  // are suspended (intent-hq/intent#4622).
  const windowGuestSession$ = directSelectorReadable(selectWindowGuestSession);

  // Reserve traffic-light clearance only in the macOS Electron window; a browser
  // tab on a Mac has no native window controls in the page.
  const hasTrafficLights = $derived.by(() => {
    if (typeof navigator === 'undefined' || !hasCapability('windowChrome')) return false;
    return (
      // @ts-expect-error - userAgentData is not in all browsers
      navigator.userAgentData?.platform === 'macOS' ||
      /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
    );
  });

  // Reactive writable store for workspaceId so Redux selectors re-evaluate
  // (initial value only; the $effect below keeps it in sync)
  // svelte-ignore state_referenced_locally
  const workspaceIdStore = writable(workspaceId ?? '');
  $effect(() => {
    workspaceIdStore.set(workspaceId ?? '');
  });

  // Get workspace data (the chief workspace is not a titled workspace item)
  const workspace$ = directSelectorReadable(selectWorkspaceById, workspaceIdStore);
  const workspace = $derived(workspaceId === CHIEF_WORKSPACE_ID ? null : ($workspace$ ?? null));

  // Reactive selector subscription for the active panel title.
  const focusedTab$ = directSelectorReadable(selectActiveTab, workspaceIdStore);

  // Get focused tab info
  const focusedTab = $derived($focusedTab$ ?? null);

  onMount(() => reducedMotion.cleanup);
  // Build display text for the search bar - show focused tab title and workspace
  const displayText = $derived.by(() => {
    if (page.url.pathname === '/') return m.home_page_title();
    if (focusedTab?.title && workspace?.title) {
      return `${focusedTab.title} — ${workspace.title}`;
    }
    if (focusedTab?.title) {
      return focusedTab.title;
    }
    if (workspace?.title) {
      return workspace.title;
    }
    return '';
  });

  // Update the native window title when displayText changes
  $effect(() => {
    if (!$isMachineShown$) return;
    const workspaceTitle = bench
      ? [displayText, `Intent ${readView().label()}`].filter(Boolean).join(' — ')
      : displayText || 'Intent';
    const title = $windowGuestSession$
      ? `${workspaceTitle} [${formatGuestSessionLabel($windowGuestSession$)}]`
      : workspaceTitle;
    // Update the native window title via IPC
    invoke(IPC_CHANNELS.WINDOW.SET_TITLE, { title }).catch(() => {
      // Silently ignore errors (e.g., if not in Electron context)
    });
  });

  let menuVisible = $state(false);

  $effect(() => {
    if (!windowsOverlay || bench || !$machineRailShown$ || !menuVisible) return;
    const setVisible = (visible: boolean) => {
      void invoke(IPC_CHANNELS.MACHINE_RAIL.SET_MENU_VISIBLE, { visible });
    };
    setVisible(true);
    return () => setVisible(false);
  });

  $effect(() => {
    if (!windowsOverlay || bench) {
      menuVisible = false;
      return;
    }
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let altOnly = false;
    function dismiss() {
      altOnly = false;
      menuVisible = false;
    }
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Alt') {
          if (!event.repeat)
            altOnly = !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.isComposing;
          return;
        }
        altOnly = false;
        if (event.key === 'Escape' && menuVisible) {
          event.preventDefault();
          event.stopImmediatePropagation();
          dismiss();
        } else if (event.altKey) dismiss();
      },
      options,
    );
    window.addEventListener(
      'keyup',
      (event) => {
        if (altOnly && event.key === 'Alt') menuVisible = !menuVisible;
        altOnly = false;
      },
      options,
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        altOnly = false;
        if (!(event.target instanceof Element && event.target.closest('[data-titlebar-menu]')))
          dismiss();
      },
      options,
    );
    window.addEventListener('blur', dismiss, { signal: controller.signal });
    return () => controller.abort();
  });

  function showApplicationMenu(event: MouseEvent) {
    const button = event.currentTarget as HTMLElement;
    const offsetFromRight = Math.round(
      (window.innerWidth - button.getBoundingClientRect().left) * $zoomFactor,
    );
    void invoke(IPC_CHANNELS.WINDOW.SHOW_APPLICATION_MENU, { offsetFromRight });
    menuVisible = false;
  }

  async function handleSettings() {
    if (page.url.pathname.startsWith('/settings')) {
      await navigateBackFromSettings();
    } else {
      await navigateToSettings();
    }
  }
</script>

{#snippet titlebarUtilities(showDaemonStatus: boolean)}
  {#if showDaemonStatus && !$machineRailShown$}
    <DaemonStatusIndicator />
  {/if}
  <Tooltip content={m.layout_sidebarNav_settings_label()} side="bottom" delayDuration={300}>
    <Button
      variant="ghost"
      size="icon"
      iconOnly
      class={TITLEBAR_NAVIGATION_CONTROL_CLASS}
      onclick={() => void handleSettings()}
      aria-label={m.layout_sidebarNav_settings_label()}
      aria-current={page.url.pathname.startsWith('/settings') ? 'page' : undefined}
      data-titlebar-settings
    >
      <span class={TITLEBAR_NAVIGATION_GLYPH_CLASS} data-titlebar-navigation-glyph>
        <IntentNavigationIcon name="settings" size={16} class="pointer-events-none size-4!" />
      </span>
    </Button>
  </Tooltip>
{/snippet}

{#snippet applicationMenu()}
  <div class="app-no-drag absolute left-0 z-10 self-center">
    <Button
      variant="ghost"
      size="icon"
      iconOnly
      class={TITLEBAR_NAVIGATION_CONTROL_CLASS}
      onclick={showApplicationMenu}
      aria-label={m.ui_dropdownMenu_ariaLabel()}
      aria-haspopup="menu"
      data-titlebar-menu
    >
      <span class={TITLEBAR_NAVIGATION_GLYPH_CLASS} data-titlebar-navigation-glyph>
        <IntentNavigationIcon name="menu" size={16} class="pointer-events-none size-4!" />
      </span>
    </Button>
  </div>
{/snippet}

<!-- Counter-scale wrapper to maintain fixed position relative to macOS traffic lights -->
{#if bench}
  {#if hasCapability('windowChrome') && (!routedWorkspaceId || routedWorkspaceId === 'creating')}
    <div
      class="app-drag-region shrink-0"
      style:height="{getCounterScaledTitlebarHeight($zoomFactor)}px"
      aria-hidden="true"
    ></div>
  {/if}
{:else}
  <div
    class="window-title-bar-wrapper"
    style:height="{getCounterScaledTitlebarHeight($zoomFactor)}px"
    aria-label={m.layout_titleBar_ariaLabel()}
  >
    <!-- app-drag-region scopes the layout rule in +layout.svelte that marks
       interactive descendants as no-drag so they stay clickable. -->
    <div
      class={cn(
        'window-title-bar app-drag-region',
        hasTrafficLights ? 'window-title-bar-mac' : 'window-title-bar-windows',
      )}
      style:height="{WINDOW_TITLEBAR_HEIGHT_PX}px"
      style:padding-right={windowsOverlay ? '144px' : undefined}
      style:transform="scale({$counterScale})"
      style:transform-origin="top left"
      style:width="{100 * $zoomFactor}%"
    >
      <!-- Left column -->
      <div class={TITLEBAR_LEFT_DRAG_SURFACE_CLASS} data-title-bar-navigation>
        {#if windowsOverlay && menuVisible && !$machineRailShown$}
          {@render applicationMenu()}
        {/if}
        <div
          class="titlebar-left-drag-handle shrink-0 self-stretch"
          data-titlebar-left-drag-handle
          aria-hidden="true"
        ></div>
        <div
          class="titlebar-fixed-controls flex min-w-0 shrink-0 self-end items-end gap-1"
          bind:this={fixedControlsEl}
          data-titlebar-fixed-controls
        >
          <SidebarNav />
        </div>
        <div
          class="flex min-w-0 self-end items-center gap-1 transition-[margin-left] duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
          style:margin-left={`${workspaceControlsOffset}px`}
          data-titlebar-workspace-controls
        >
          <WorkspaceTabStrip
            onActiveTabBoundsChange={handleActiveTabBoundsChange}
            onActiveTabTrackingChange={handleActiveTabTrackingChange}
            activeWorkspaceId={routedWorkspaceId}
            leadingInsetPx={workspaceTabLeadingInsetPx}
            scrollerMarginLeftPx={workspaceTabScrollerMarginLeftPx}
            horizontalPositionTrackingKey={workspaceControlsOffset +
              workspaceTabLeadingInsetPx +
              workspaceTabScrollerMarginLeftPx}
          />
          {#if !$onboardingActive$}
            <WorkspaceRepoLauncher />
          {/if}
        </div>
        <div
          class="titlebar-drag-handle min-w-12 flex-1 self-stretch"
          data-titlebar-drag-handle
        ></div>
      </div>

      <!-- Right column: global status and settings -->
      <div class="app-no-drag flex items-center justify-end pr-4 gap-1">
        {@render titlebarUtilities(true)}
      </div>
      {#if activeTabBounds}
        <div
          class="pointer-events-none absolute -bottom-0.5 z-[60] h-1 bg-sidebar motion-reduce:transition-none"
          style:left={`${activeTabBounds.left}px`}
          style:width={`${activeTabBounds.width}px`}
          style:mask-image={getWorkspaceTabBorderMaskImage(activeTabBounds)}
          style:transition={activeTabTracking || reducedMotion.current
            ? 'none'
            : `left ${WORKSPACE_TAB_MOTION_DURATION_MS}ms ${WORKSPACE_TAB_MOTION_EASING}, width ${WORKSPACE_TAB_MOTION_DURATION_MS}ms ${WORKSPACE_TAB_MOTION_EASING}`}
          data-active-tab-border-mask
          aria-hidden="true"
        ></div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .window-title-bar-wrapper {
    position: relative;
    z-index: var(--layer-chrome);
    overflow: visible;
    background: transparent;
    -webkit-app-region: drag;
  }

  .window-title-bar {
    background: transparent;
  }

  .window-title-bar {
    box-sizing: border-box;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    position: relative;
    z-index: var(--layer-chrome);
    padding-top: 2px;
    --titlebar-control-shift: 0px;
    -webkit-app-region: drag;
  }

  .window-title-bar:global(.window-title-bar-mac) {
    --titlebar-control-shift: 8px;
    padding-left: 80px; /* Native traffic-light clearance inside the counter-scaled titlebar */
  }

  .window-title-bar:global(.window-title-bar-windows) {
    padding-left: 8px; /* Minimal padding for Windows */
  }

  /* Machine rail: the standalone frame page owns the left 56px strip and
     insets the machine view by 56px, so macOS traffic-light clearance drops
     from 80px to 24px (56 + 24 = 80px) and Windows/Linux needs no leading pad. */
  :global(:root[data-machine-rail-shown]) .window-title-bar:global(.window-title-bar-mac) {
    padding-left: 24px;
  }

  :global(:root[data-machine-rail-shown]) .window-title-bar:global(.window-title-bar-windows) {
    padding-left: 0;
  }

  .titlebar-drag-handle {
    -webkit-app-region: drag;
  }

  .titlebar-left-drag-surface,
  .titlebar-left-drag-handle {
    -webkit-app-region: drag;
  }

  .titlebar-left-drag-handle {
    width: calc(16px - var(--titlebar-control-shift));
  }

  .titlebar-fixed-controls {
    padding-right: var(--titlebar-control-shift);
  }
</style>
