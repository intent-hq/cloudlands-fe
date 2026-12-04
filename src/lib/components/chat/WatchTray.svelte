<script lang="ts" module>
  import type { Snippet } from 'svelte';

  export interface WatchTrayCategory {
    id: string;
    label: string;
    /** Muted count after the label; omitted when unknown. */
    count?: string;
    /** Something in this category needs the user. */
    attention?: boolean;
    /** Hidden categories keep their content mounted so its live subscriptions stay open. */
    visible: boolean;
    /** Leads the open list, e.g. "Waiting for 3 agents". */
    title?: string;
    content: Snippet;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { ScrollArea } from '$lib/components/ui/scroll-area';
  import { m } from '$shared/paraglide/messages.js';
  import { provideWatchTray } from './watch-tray-context';

  let {
    categories,
    ariaLabel,
    openCategory = $bindable(null),
    reserveEnd = true,
  }: {
    categories: WatchTrayCategory[];
    ariaLabel: string;
    /** Keep the resting tray clear of the jump-to-latest button at the row's end. */
    reserveEnd?: boolean;
    /** The category whose list is showing, or null while the tray is closed. */
    openCategory?: string | null;
  } = $props();

  const CLOSE_DELAY_MS = 200;
  /** The category row fades over this length at an edge with more categories beyond it. */
  const EDGE_FADE_PX = 48;
  const componentId = $props.id();
  const panelId = (id: string) => `watch-tray-${componentId}-${id}`;

  let trayElement = $state<HTMLElement | null>(null);
  let slotElement = $state<HTMLElement | null>(null);
  let railElement = $state<HTMLElement | null>(null);
  let toolbarElement = $state<HTMLElement | null>(null);
  let listElement = $state<HTMLElement | null>(null);
  /** Width of the category row alone, so the resting tray hugs its content. */
  let contentWidth = $state(0);
  /** Width the open tray grows to: the row up to the jump-to-latest button. */
  let railWidth = $state(0);
  /** The full composer width the tray spans while hovered, focused or open. */
  let fullWidth = $state(0);
  let listHeight = $state(0);
  let focusInside = $state(false);
  let activeId = $state<string | null>(null);
  let open = $state(false);
  /** The category the user clicked open; the tray stays open while one is pinned. */
  let pinnedId = $state<string | null>(null);
  const pinned = $derived(pinnedId !== null);
  let hovered = $state(false);
  let focusId = $state<string | null>(null);
  let suppressFocusOpen = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const openDetails = new Set<string>();

  const visibleCategories = $derived(categories.filter((category) => category.visible));
  const expanded = $derived(
    open && !!activeId && visibleCategories.some((category) => category.id === activeId),
  );
  const activeIndex = $derived(visibleCategories.findIndex((category) => category.id === activeId));
  // Only an open category or keyboard focus widens the tray; empty tray space is inert.
  const widened = $derived(expanded || focusInside);
  const trayWidth = $derived(
    contentWidth && fullWidth
      ? widened
        ? fullWidth
        : Math.min(contentWidth, reserveEnd ? railWidth : fullWidth)
      : undefined,
  );
  const rovingId = $derived(
    visibleCategories.some((category) => category.id === focusId)
      ? focusId
      : (visibleCategories[0]?.id ?? null),
  );

  $effect(() => {
    openCategory = expanded ? activeId : null;
  });

  $effect(() => {
    if (open && !expanded) close();
  });

  $effect(() => () => clearTimeout(closeTimer));

  $effect(() => {
    const slot = slotElement;
    const rail = railElement;
    const toolbar = toolbarElement;
    const list = listElement;
    if (!slot || !rail || !toolbar || !list) return;
    const update = () => {
      fullWidth = slot.offsetWidth;
      railWidth = rail.offsetWidth;
      // The tray's border sits outside the row, so add it to avoid a false overflow fade.
      const tray = trayElement ? getComputedStyle(trayElement) : null;
      const frame = tray ? parseFloat(tray.borderLeftWidth) + parseFloat(tray.borderRightWidth) : 0;
      contentWidth = Math.ceil(toolbar.getBoundingClientRect().width + frame);
      listHeight = list.offsetHeight;
    };
    const observer = new ResizeObserver(update);
    for (const element of [slot, rail, toolbar, list]) observer.observe(element);
    update();
    return () => observer.disconnect();
  });

  provideWatchTray({
    anchor: () => trayElement,
    detailOpenChange(watchId, detailOpen) {
      if (detailOpen) {
        openDetails.add(watchId);
        cancelClose();
      } else {
        openDetails.delete(watchId);
        scheduleClose();
      }
    },
  });

  function cancelClose() {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  }

  function close() {
    cancelClose();
    open = false;
    pinnedId = null;
  }

  function listFocused() {
    return !!trayElement?.querySelector('[data-watch-tray-list]')?.contains(document.activeElement);
  }

  function scheduleClose() {
    cancelClose();
    if (pinned || hovered || openDetails.size > 0 || listFocused()) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      // A detail card returns focus to its row just after it reports closing.
      if (pinned || hovered || openDetails.size > 0 || listFocused()) return;
      close();
    }, CLOSE_DELAY_MS);
  }

  function show(id: string) {
    cancelClose();
    activeId = id;
    open = true;
    void tick().then(() => revealCategory(id));
  }

  /** Scroll a category into the visible part of the category row, without moving the page. */
  function revealCategory(id: string) {
    const button = categoryButton(id);
    const viewport = button?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!button || !viewport) return;
    const view = viewport.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    // Clear the edge fade too; the scroll range clamps the first and last category.
    if (box.left < view.left + EDGE_FADE_PX)
      viewport.scrollLeft -= view.left + EDGE_FADE_PX - box.left;
    else if (box.right > view.right - EDGE_FADE_PX)
      viewport.scrollLeft += box.right - (view.right - EDGE_FADE_PX);
  }

  function categoryButton(id: string | null) {
    return id
      ? (toolbarElement?.querySelector<HTMLElement>(`[data-watch-category="${CSS.escape(id)}"]`) ??
          null)
      : null;
  }

  function focusCategory(id: string | null) {
    const button = categoryButton(id);
    if (!button) return;
    suppressFocusOpen = true;
    button.focus({ preventScroll: true });
    suppressFocusOpen = false;
  }

  function rows(): HTMLElement[] {
    const panel = activeId ? document.getElementById(panelId(activeId)) : null;
    return panel
      ? [...panel.querySelectorAll<HTMLElement>('button:not([disabled])')].filter(
          (button) => button.offsetParent !== null,
        )
      : [];
  }

  function handleCategoryClick(id: string) {
    if (expanded && activeId === id && pinnedId === id) {
      close();
      return;
    }
    show(id);
    pinnedId = id;
  }

  function handleCategoryFocus(id: string) {
    focusId = id;
    if (suppressFocusOpen) return;
    if (!expanded || activeId !== id) show(id);
  }

  async function handleToolbarKeydown(event: KeyboardEvent) {
    const ids = visibleCategories.map((category) => category.id);
    const index = ids.indexOf(focusId ?? '');
    let next: string | undefined;
    if (event.key === 'ArrowRight') next = ids[(index + 1) % ids.length];
    else if (event.key === 'ArrowLeft') next = ids[(index - 1 + ids.length) % ids.length];
    else if (event.key === 'Home') next = ids[0];
    else if (event.key === 'End') next = ids[ids.length - 1];
    else if (event.key === 'ArrowUp' && focusId) {
      event.preventDefault();
      if (!expanded || activeId !== focusId) show(focusId);
      // The list leaves `inert` and `visibility: hidden` only once it has rendered open.
      await tick();
      for (let frame = 0; frame < 4; frame++) {
        const last = rows().at(-1);
        last?.focus();
        if (!last || document.activeElement === last) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return;
    }
    if (!next) return;
    event.preventDefault();
    categoryButton(next)?.focus();
  }

  function handleListKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const items = rows();
    const index = items.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowUp') items[Math.max(0, index - 1)]?.focus();
    else if (index === items.length - 1) focusCategory(activeId);
    else items[index + 1]?.focus();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !expanded) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    focusCategory(activeId);
  }

  function handleFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && trayElement?.contains(next)) return;
    focusInside = false;
    if (next instanceof Element && next.closest('[data-testid="watch-pill-details"]')) return;
    if (pinned || hovered || openDetails.size > 0) return;
    close();
  }

  $effect(() => {
    if (!pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target || trayElement?.contains(target)) return;
      if (target.closest('[data-slot="popover-content"], [role="menu"], [role="dialog"]')) return;
      close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  });
</script>

{#snippet categoryContent(category: WatchTrayCategory)}
  <!-- The count shares the label's baseline; the pair is centered in the pill. -->
  <span class="inline-flex items-baseline gap-1.5">
    <span>{category.label}</span>
    {#if category.count}<span class="text-[0.6875rem] font-medium tabular-nums opacity-60"
        >{category.count}</span
      >{/if}
    {#if category.attention}<span
        class="mb-0.5 size-1.5 shrink-0 self-baseline rounded-full bg-current"
        aria-hidden="true"
      ></span><span class="sr-only">{m.chat_eventSubscriptions_needsAttention_label()}</span>{/if}
  </span>
{/snippet}

<div bind:this={slotElement} class="relative h-9 w-full min-w-0" data-testid="watch-tray-slot">
  <div
    bind:this={railElement}
    class="pointer-events-none absolute start-0 end-9 bottom-0 h-0"
    aria-hidden="true"
  ></div>
  <div
    bind:this={trayElement}
    class="absolute start-0 bottom-0 z-30 flex max-w-full min-w-0 flex-col overflow-hidden rounded-(--panel-shell-radius) border transition-[width,background-color,border-color,box-shadow] duration-spring-moderate ease-spring-moderate [--panel-shell-radius:calc(var(--radius-large)*1.5)] motion-reduce:transition-none {widened
      ? 'border-border bg-background shadow-(--elevation-raised)'
      : 'border-transparent bg-transparent'}"
    style:width={trayWidth === undefined ? undefined : `${trayWidth}px`}
    data-testid="watch-tray"
    data-open={expanded}
    data-widened={widened}
    role="presentation"
    onpointerenter={() => {
      hovered = true;
      cancelClose();
    }}
    onpointerleave={() => {
      hovered = false;
      scheduleClose();
    }}
    onfocusin={(event) => (focusInside = (event.target as HTMLElement).matches(':focus-visible'))}
    onfocusout={handleFocusOut}
    onkeydown={handleKeydown}
  >
    <div
      class="min-w-0 overflow-hidden transition-[height,visibility] duration-spring-moderate ease-spring-moderate motion-reduce:transition-none {expanded
        ? 'visible'
        : 'invisible'}"
      style:height="{expanded ? listHeight : 0}px"
      inert={!expanded}
    >
      <div
        bind:this={listElement}
        class="max-h-80 overflow-x-hidden overflow-y-auto p-1"
        data-watch-tray-list
        data-testid="watch-tray-list"
        role="presentation"
        onkeydown={handleListKeydown}
      >
        <!-- Clip hidden lists so only the shown list sets the height and scroll range. -->
        <div class="relative min-w-0 overflow-hidden">
          {#each categories as category (category.id)}
            {@const index = visibleCategories.indexOf(category)}
            {@const shown = category.id === activeId}
            <div
              id={panelId(category.id)}
              class="flex min-w-0 flex-col transition-[opacity,transform,visibility] ease-spring-moderate motion-reduce:transition-none {shown
                ? 'relative translate-x-0 opacity-100 duration-spring-moderate'
                : `pointer-events-none invisible absolute inset-x-0 top-0 opacity-0 duration-spring-fast ${index < activeIndex ? '-translate-x-4' : 'translate-x-4'}`}"
              role="group"
              aria-label={category.label}
              hidden={!category.visible}
              inert={!shown}
              data-testid="watch-tray-panel"
              data-watch-category={category.id}
            >
              {#if category.title}
                <p
                  class="type-body truncate px-3 pt-1.5 pb-1 font-normal text-muted-foreground"
                  data-testid="watch-tray-panel-title"
                >
                  {category.title}
                </p>
              {/if}
              {@render category.content()}
            </div>
          {/each}
        </div>
      </div>
    </div>
    <ScrollArea
      orientation="horizontal"
      class="w-full min-w-0 border-t transition-colors duration-spring-moderate motion-reduce:transition-none {expanded
        ? 'border-border'
        : 'border-transparent'}"
      scrollbarXClasses="hidden"
      fadeSize="{EDGE_FADE_PX}px"
    >
      <div
        bind:this={toolbarElement}
        class="flex w-max items-center gap-0.5 p-1"
        role="toolbar"
        aria-label={ariaLabel}
        aria-orientation="horizontal"
        tabindex="-1"
        data-testid="watch-tray-categories"
        onkeydown={handleToolbarKeydown}
      >
        {#each visibleCategories as category (category.id)}
          {@const active = expanded && activeId === category.id}
          <Button
            variant="plain"
            size="sm"
            wrapContent={false}
            class="type-body h-7 shrink-0 items-center gap-1.5 rounded-full px-3 font-normal transition-colors duration-spring-fast focus-visible:ring-1 focus-visible:ring-inset motion-reduce:transition-none {active
              ? 'surface-inverse'
              : category.attention
                ? 'text-muted-foreground hover:bg-muted hover:text-foreground'
                : 'text-muted-foreground/60 hover:bg-muted hover:text-foreground'}"
            tabindex={rovingId === category.id ? 0 : -1}
            aria-expanded={active}
            aria-controls={panelId(category.id)}
            data-testid="watch-tray-category"
            data-watch-category={category.id}
            data-attention={category.attention ?? false}
            onpointerenter={() => show(category.id)}
            onfocus={() => handleCategoryFocus(category.id)}
            onclick={() => handleCategoryClick(category.id)}
          >
            {@render categoryContent(category)}
          </Button>
        {/each}
      </div>
    </ScrollArea>
  </div>
</div>
