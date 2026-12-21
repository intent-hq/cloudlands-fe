<script lang="ts">
  /**
   * The frame page: an app window's own page, under its machine views (see
   * main/frames.ts). It paints the shell backdrop with the shown machine's
   * tint (so the tint cross-fades between machines) and hosts the standalone
   * machine rail strip on the left edge (fixed 1x 56px width) when the window
   * holds more than one machine. The modal scrims over the shown machine's
   * page are repeated over the rail and block rail interaction while open.
   *
   * Boots without the app store or a backend connection: main pushes both the
   * backdrop/theme tokens and the token-free `FrameRailSnapshot` over
   * `window.frameBridge`.
   */
  import { onMount } from 'svelte';
  import MachineRailStrip from '$features/machine-rail/MachineRailStrip.svelte';
  import RailApplicationMenu from '$features/machine-rail/RailApplicationMenu.svelte';
  import FrameBenchSidebar from '$features/desktop-views/InstalledSidebar.svelte';
  import { WINDOW_TITLEBAR_HEIGHT_PX } from '$lib/components/layout/titlebar-geometry';
  import { applyLanguagePreference, getActiveLocale } from '$lib/i18n/locale';
  import { Screen } from '$lib/components/patterns/screen';
  import type { FrameBridge } from '$shared/frame-route';
  import type { FrameBenchAction, FrameBenchSnapshot } from '$shared/types/bench';
  import {
    MACHINE_RAIL_MAX_SCRIMS,
    MACHINE_RAIL_WIDTH_PX,
    type FrameRailItem,
    type FrameRailSnapshot,
    type FrameRailTooltipPayload,
    type MachineRailBackdrop,
  } from '$shared/types/machine-rail';

  let backdrop = $state<MachineRailBackdrop | null>(null);
  let rail = $state<FrameRailSnapshot | null>(null);
  let menuVisible = $state(false);
  let bench = $state<FrameBenchSnapshot | null>(null);
  let activeLocale = $state(getActiveLocale());
  let strip: { resetPointerState(): void } | undefined = $state();
  let backdropPushed = false;
  let railPushed = false;
  let benchPushed = false;
  let appliedThemeVarKeys: string[] = [];

  const hasScrim = $derived((backdrop?.scrims?.length ?? 0) > 0);

  $effect(() => {
    if (!hasScrim) return;
    menuVisible = false;
    strip?.resetPointerState();
    const bridge = getBridge();
    if (!bridge) return;
    void bridge.setTooltip(null).catch(() => {});
    void bridge.closePopups().catch(() => {});
  });

  function applyFrameTheme(next: MachineRailBackdrop | null) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (next?.themeMode) {
      root.classList.remove('dark', 'light');
      root.classList.add(next.themeMode);
      root.style.setProperty('color-scheme', next.themeMode);
    }
    for (const key of appliedThemeVarKeys) root.style.removeProperty(key);
    appliedThemeVarKeys = [];
    if (next?.themeCssVars) {
      for (const [key, value] of Object.entries(next.themeCssVars)) {
        root.style.setProperty(key, value);
        appliedThemeVarKeys.push(key);
      }
    }
    if (next?.locale) {
      applyLanguagePreference(next.locale);
      activeLocale = getActiveLocale();
    }
  }

  function getBridge(): FrameBridge | undefined {
    return (window as Window & { frameBridge?: FrameBridge }).frameBridge;
  }

  onMount(() => {
    document.getElementById('splash')?.remove();
    document.getElementById('app-drag-region')?.remove();
    // Match OS theme until the shown machine view pushes its resolved theme.
    if (
      !document.documentElement.classList.contains('dark') &&
      !document.documentElement.classList.contains('light') &&
      typeof window.matchMedia === 'function'
    ) {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.classList.add(dark ? 'dark' : 'light');
      document.documentElement.style.setProperty('color-scheme', dark ? 'dark' : 'light');
    }
    const bridge = getBridge();
    if (!bridge) return;
    const offBackdrop = bridge.onBackdrop((next) => {
      backdropPushed = true;
      backdrop = next;
      applyFrameTheme(next);
    });
    const offMenu = bridge.onMenuVisible((visible) => {
      menuVisible = visible && !hasScrim;
    });
    const offRail = bridge.onRail((next) => {
      if (!next.shown) menuVisible = false;
      railPushed = true;
      rail = next;
    });
    const offBench = bridge.onBench((next) => {
      benchPushed = true;
      bench = next;
    });
    void bridge
      .getBackdrop()
      .then((initial) => {
        if (!backdropPushed) {
          backdrop = initial;
          applyFrameTheme(initial);
        }
      })
      .catch(() => {});
    void bridge
      .getRail()
      .then((initial) => {
        if (!railPushed && initial) rail = initial;
      })
      .catch(() => {});
    void bridge
      .getBench()
      .then((initial) => {
        if (!benchPushed && initial) bench = initial;
      })
      .catch(() => {});
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleEscape();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      offBackdrop();
      offRail();
      offMenu();
      offBench();
    };
  });

  function handleFramePointerDown(event: PointerEvent) {
    menuVisible = false;
    if (hasScrim) {
      event.preventDefault();
      const bridge = getBridge();
      void bridge?.closePopups().catch(() => {});
      void bridge?.focusShown().catch(() => {});
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    // Let the + button toggle its own menu and let right-click / macOS Ctrl+click
    // retarget an item menu without pre-dismissing it.
    if (target?.closest('[data-testid="machine-rail-add"]')) return;
    if (
      (event.button === 2 || (event.button === 0 && event.ctrlKey)) &&
      target?.closest('[data-testid="machine-rail-item"], [data-rail-group]')
    ) {
      return;
    }
    void getBridge()
      ?.closePopups()
      .catch(() => {});
  }

  function handleDragStart() {
    void getBridge()
      ?.closePopups()
      .catch(() => {});
  }

  function handleSelect(id: string) {
    if (hasScrim) return;
    const bridge = getBridge();
    if (!bridge) return;
    void bridge.closePopups().catch(() => {});
    void bridge.selectMachine(id).catch(() => {});
  }

  function handleReorder(machineIds: string[]) {
    if (hasScrim) return;
    void getBridge()
      ?.reorderMachines(machineIds)
      .catch(() => {});
  }

  function handleOpenAddMenu(anchor: HTMLElement) {
    if (hasScrim) return;
    const rect = anchor.getBoundingClientRect();
    void getBridge()
      ?.openAddMenu(rect.top)
      .catch(() => {});
  }

  function handleOpenItemMenu(_event: MouseEvent, item: FrameRailItem, anchor: HTMLElement) {
    if (hasScrim) return;
    const rect = anchor.getBoundingClientRect();
    void getBridge()
      ?.openItemMenu(item.id, rect.top)
      .catch(() => {});
  }

  function handleHoverTooltip(tooltip: FrameRailTooltipPayload | null) {
    if (hasScrim && tooltip !== null) return;
    void getBridge()
      ?.setTooltip(tooltip)
      .catch(() => {});
  }

  function handleBenchAction(action: FrameBenchAction) {
    void getBridge()
      ?.benchAction(action)
      .catch(() => {});
  }

  function handleEscape() {
    const bridge = getBridge();
    if (!bridge) return;
    void bridge.closePopups().catch(() => {});
    void bridge.focusShown().catch(() => {});
  }
</script>

<Screen class="relative h-full bg-transparent text-foreground">
  <div
    class="frame-backdrop"
    style:background-color={backdrop?.background ?? 'transparent'}
    data-reduced-motion={backdrop?.reducedMotion || undefined}
    data-testid="frame-backdrop"
    aria-hidden="true"
  >
    <span style:background-color={backdrop?.tint ?? 'transparent'}></span>
  </div>
  {#if bench?.shown}
    <div class="relative z-10 h-full w-fit" data-testid="frame-bench-host">
      {#key activeLocale}
        <FrameBenchSidebar bridge={getBridge()} snapshot={bench} onAction={handleBenchAction} />
      {/key}
      {#each Array.from({ length: MACHINE_RAIL_MAX_SCRIMS }) as _, index (index)}
        {@const scrim = backdrop?.scrims?.[index]}
        <div
          class="frame-rail-scrim"
          style:background-color={scrim ?? 'transparent'}
          data-open={scrim ? '' : undefined}
          data-reduced-motion={backdrop?.reducedMotion || undefined}
          aria-hidden="true"
        ></div>
      {/each}
    </div>
  {:else if rail?.shown}
    <!-- svelte-ignore a11y_no_static_element_interactions (outside-click dismissal across WebContents boundary) -->
    <div
      class="relative z-10 flex h-full flex-col bg-transparent"
      style:width="{MACHINE_RAIL_WIDTH_PX}px"
      data-testid="frame-rail-host"
      onpointerdown={handleFramePointerDown}
    >
      <div
        class="app-drag-region shrink-0"
        style="height: {WINDOW_TITLEBAR_HEIGHT_PX}px; -webkit-app-region: drag;"
        aria-hidden="true"
      >
        {#if menuVisible && !hasScrim}
          <RailApplicationMenu
            open={() => {
              menuVisible = false;
              void getBridge()?.openApplicationMenu();
            }}
          />
        {/if}
      </div>
      <div class="flex min-h-0 flex-1 bg-transparent pb-2 pl-2" inert={hasScrim}>
        {#key activeLocale}
          <MachineRailStrip
            bind:this={strip}
            shown={rail.shown}
            items={rail.items}
            quietAllTooltips={hasScrim}
            onSelect={handleSelect}
            onReorder={handleReorder}
            onOpenAddMenu={handleOpenAddMenu}
            onOpenItemMenu={handleOpenItemMenu}
            onHoverTooltip={handleHoverTooltip}
            onDragStart={handleDragStart}
            onEscape={handleEscape}
          />
        {/key}
      </div>
      <!-- One layer per stacked scrim, always mounted so each fades in and out. -->
      {#each Array.from({ length: MACHINE_RAIL_MAX_SCRIMS }) as _, index (index)}
        {@const scrim = backdrop?.scrims?.[index]}
        <div
          class="frame-rail-scrim"
          style:background-color={scrim ?? 'transparent'}
          data-open={scrim ? '' : undefined}
          data-reduced-motion={backdrop?.reducedMotion || undefined}
          data-testid="frame-rail-scrim"
          aria-hidden="true"
        ></div>
      {/each}
    </div>
  {/if}
</Screen>

<style>
  /* Fades like the dialog backdrop it repeats (overlayMotion.backdrop). */
  .frame-rail-scrim {
    position: absolute;
    inset: 0;
    z-index: var(--layer-modal);
    pointer-events: none;
    transition: background-color var(--spring-moderate-exit) var(--spring-exit-ease);
  }

  .frame-rail-scrim[data-open] {
    pointer-events: auto;
    transition: background-color var(--spring-moderate) var(--spring-moderate-ease);
  }

  .frame-rail-scrim[data-reduced-motion] {
    transition: none;
  }
</style>
