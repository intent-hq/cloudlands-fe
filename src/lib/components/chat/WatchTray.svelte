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
  import {
    provideWatchTray,
    WATCH_TRAY_HOVER_AIM_MS,
    WATCH_TRAY_HOVER_CLOSE_GRACE_MS,
    WATCH_TRAY_HOVER_OPEN_DELAY_MS,
  } from './watch-tray-context';

  let {
    categories,
    ariaLabel,
    openCategory = $bindable(null),
    reserveEnd = true,
  }: {
    categories: WatchTrayCategory[];
    ariaLabel: string;
    /** Reserve the row end for the jump-to-latest button instead of running tabs under it. */
    reserveEnd?: boolean;
    /** The category whose list is showing, or null while the tray is closed. */
    openCategory?: string | null;
  } = $props();

  /** The category row fades over this length at an edge with more categories beyond it. */
  const EDGE_FADE_PX = 48;
  const componentId = $props.id();
  const panelId = (id: string) => `watch-tray-${componentId}-${id}`;

  let trayElement = $state<HTMLElement | null>(null);
  let toolbarElement = $state<HTMLElement | null>(null);
  let listElement = $state<HTMLElement | null>(null);
  let listHeight = $state(0);
  let activeId = $state<string | null>(null);
  /** A click, Enter/Space, or a mouse resting on a tab opens the list; focus never does. */
  let open = $state(false);
  /** A list the user clicked or used stays open when the pointer leaves; a hovered one closes. */
  let pinned = false;
  /** The open tab was chosen by a click, not by hover; clicking it again closes the list. */
  let clicked = false;
  let focusId = $state<string | null>(null);

  const visibleCategories = $derived(categories.filter((category) => category.visible));
  const expanded = $derived(
    open && !!activeId && visibleCategories.some((category) => category.id === activeId),
  );
  const activeIndex = $derived(visibleCategories.findIndex((category) => category.id === activeId));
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

  $effect(() => {
    const list = listElement;
    if (!list) return;
    const update = () => (listHeight = list.offsetHeight);
    const observer = new ResizeObserver(update);
    observer.observe(list);
    update();
    return () => observer.disconnect();
  });

  provideWatchTray({
    anchor: () => trayElement,
    // A detail card is used from the list, so the list is already pinned; pin anyway.
    detailOpenChange(_id, next) {
      if (next) pin();
    },
    close,
  });

  function close() {
    open = false;
    pinned = false;
    clearHoverTimer();
    clearCloseTimer();
  }

  // Hover intent, mouse only: touch and pen keep click-only.
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let hoveredId: string | null = null;
  /** A list closed under a resting pointer stays closed until the pointer leaves that tab. */
  let hoverBlockedId: string | null = null;
  let lastPointer: { x: number; y: number } | null = null;

  function clearHoverTimer() {
    clearTimeout(hoverTimer);
    hoverTimer = undefined;
  }

  function clearCloseTimer() {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  }

  $effect(() => () => {
    clearHoverTimer();
    clearCloseTimer();
  });

  function hoverShow(id: string) {
    hoverTimer = undefined;
    if (hoveredId !== id || !visibleCategories.some((category) => category.id === id)) return;
    if (!expanded) pinned = false;
    clicked = false;
    // Never scroll the row under a resting pointer: that would slide another tab beneath it.
    show(id, false);
  }

  function handleTrayPointerMove(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    const previous = lastPointer;
    lastPointer = { x: event.clientX, y: event.clientY };
    // Scrolling the row slides tabs under a still pointer; only real movement is intent.
    if (previous && previous.x === event.clientX && previous.y === event.clientY) return;
    const button = (event.target as Element | null)?.closest<HTMLElement>(
      'button[data-watch-category]',
    );
    const id = button && toolbarElement?.contains(button) ? button.dataset.watchCategory! : null;
    if (id === hoveredId) return;
    if (hoverBlockedId !== id) hoverBlockedId = null;
    hoveredId = id;
    clearHoverTimer();
    if (!id || id === hoverBlockedId || (expanded && id === activeId)) return;
    if (!expanded) {
      hoverTimer = setTimeout(() => hoverShow(id), WATCH_TRAY_HOVER_OPEN_DELAY_MS);
      return;
    }
    // Switching is immediate, unless the pointer is heading up into the open list.
    const dx = previous ? event.clientX - previous.x : 0;
    const dy = previous ? event.clientY - previous.y : 0;
    if (-dy > Math.abs(dx)) hoverTimer = setTimeout(() => hoverShow(id), WATCH_TRAY_HOVER_AIM_MS);
    else hoverShow(id);
  }

  function handleTrayPointerEnter(event: PointerEvent) {
    if (event.pointerType === 'mouse') clearCloseTimer();
  }

  function handleTrayPointerLeave(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    hoveredId = null;
    hoverBlockedId = null;
    lastPointer = null;
    clearHoverTimer();
    if (expanded && !pinned) {
      clearCloseTimer();
      closeTimer = setTimeout(close, WATCH_TRAY_HOVER_CLOSE_GRACE_MS);
    }
  }

  /** Using the list (a row, a menu, a detail card, a selection) keeps it open. */
  function pin() {
    if (!expanded) return;
    pinned = true;
    // Focus can arrive during the leave grace; a pinned list must not close then.
    clearCloseTimer();
  }

  /** Opening reveals the list by height alone; only switching slides sideways. */
  let settling = $state(false);
  function show(id: string, reveal = true) {
    if (!expanded && activeId !== id) {
      settling = true;
      requestAnimationFrame(() => requestAnimationFrame(() => (settling = false)));
    }
    activeId = id;
    open = true;
    if (reveal) void tick().then(() => revealCategory(id));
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
    categoryButton(id)?.focus({ preventScroll: true });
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
    clearHoverTimer();
    clearCloseTimer();
    if (expanded && activeId === id) {
      // The click that follows a hover-open or hover-switch keeps the list.
      if (!clicked) {
        clicked = pinned = true;
        return;
      }
      close();
      hoverBlockedId = hoveredId;
      return;
    }
    hoverBlockedId = null;
    show(id);
    clicked = pinned = true;
  }

  function handleToolbarKeydown(event: KeyboardEvent) {
    const ids = visibleCategories.map((category) => category.id);
    const index = ids.indexOf(focusId ?? '');
    let next: string | undefined;
    if (event.key === 'ArrowRight') next = ids[(index + 1) % ids.length];
    else if (event.key === 'ArrowLeft') next = ids[(index - 1 + ids.length) % ids.length];
    else if (event.key === 'Home') next = ids[0];
    else if (event.key === 'End') next = ids[ids.length - 1];
    else if (event.key === 'ArrowUp' && expanded && focusId === activeId) {
      // Into the open list; a closed tab stays closed.
      event.preventDefault();
      rows().at(-1)?.focus();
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
    hoverBlockedId = hoveredId;
    focusCategory(activeId);
  }

  $effect(() => {
    if (!expanded) return;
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

<div class="relative h-9 w-full min-w-0" data-testid="watch-tray-slot">
  <!-- Always the full composer width; only the list height animates. -->
  <div
    bind:this={trayElement}
    class="absolute inset-x-0 bottom-0 flex min-w-0 flex-col overflow-hidden rounded-t-(--radius-large) border-x border-t transition-[background-color,border-color] duration-spring-slow ease-spring-slow motion-reduce:transition-none {expanded
      ? 'pointer-events-auto z-30 border-border bg-surface-2'
      : 'pointer-events-none z-10 border-transparent bg-transparent'}"
    data-testid="watch-tray"
    data-open={expanded}
    data-widened={expanded}
    role="presentation"
    onkeydown={handleKeydown}
    onpointerenter={handleTrayPointerEnter}
    onpointermove={handleTrayPointerMove}
    onpointerleave={handleTrayPointerLeave}
  >
    <!-- The list sits on the tabs: opening grows it upward and switching morphs the
         height from there. The outgoing list stays bottom-anchored in this frame, so
         only the height animation clips it, never the incoming list's size. -->
    <div
      class="relative flex min-w-0 flex-col justify-end overflow-hidden transition-[height,visibility] duration-spring-slow ease-spring-slow motion-reduce:transition-none {expanded
        ? 'visible'
        : 'invisible'}"
      style:height="{expanded ? listHeight : 0}px"
      inert={!expanded}
    >
      <div
        bind:this={listElement}
        class="max-h-80 shrink-0 overflow-x-hidden overflow-y-auto p-1"
        data-watch-tray-list
        data-testid="watch-tray-list"
        role="presentation"
        onkeydown={handleListKeydown}
        onpointerdown={pin}
        onfocusin={pin}
      >
        <!-- Hidden lists position against the frame above, outside this scroller, so
             only the shown list sets the height and scroll range. -->
        <div class="min-w-0">
          {#each categories as category (category.id)}
            {@const index = visibleCategories.indexOf(category)}
            {@const shown = category.id === activeId}
            <div
              id={panelId(category.id)}
              class="flex min-w-0 flex-col transition-[opacity,translate,visibility] motion-reduce:transition-none {shown
                ? 'relative translate-x-0 opacity-100 duration-spring-slow ease-spring-slow'
                : `pointer-events-none invisible absolute inset-x-1 bottom-1 opacity-0 duration-spring-slow-exit ease-spring-exit ${index < activeIndex ? '-translate-x-10' : 'translate-x-10'}`} {settling
                ? 'transition-none'
                : ''}"
              role="group"
              aria-label={category.label}
              hidden={!category.visible}
              inert={!shown}
              data-testid="watch-tray-panel"
              data-watch-category={category.id}
            >
              {#if category.title}
                <p
                  class="type-body truncate px-3 pt-1 pb-1 font-normal text-muted-foreground"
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
    <!-- The hairline spans the tray; the jump-to-latest button keeps its own space
         at the row's end. -->
    <div
      class="min-w-0 border-t transition-colors duration-spring-slow motion-reduce:transition-none {expanded
        ? 'border-border'
        : 'border-transparent'}"
    >
      <ScrollArea
        orientation="horizontal"
        class="pointer-events-auto min-w-0 {reserveEnd ? 'me-9' : ''}"
        scrollbarXClasses="hidden"
        fadeSize="{EDGE_FADE_PX}px"
      >
        <div
          bind:this={toolbarElement}
          class="flex w-max items-stretch"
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
              class="type-body h-9 shrink-0 items-center gap-1.5 rounded-none px-4 font-normal transition-colors duration-spring-fast focus-visible:ring-1 focus-visible:ring-inset motion-reduce:transition-none {active
                ? 'bg-selected text-foreground'
                : category.attention
                  ? 'text-muted-foreground hover:text-foreground'
                  : 'text-muted-foreground/60 hover:text-foreground'}"
              tabindex={rovingId === category.id ? 0 : -1}
              aria-expanded={active}
              aria-controls={panelId(category.id)}
              data-testid="watch-tray-category"
              data-watch-category={category.id}
              data-attention={category.attention ?? false}
              onfocus={() => (focusId = category.id)}
              onclick={() => handleCategoryClick(category.id)}
            >
              {@render categoryContent(category)}
            </Button>
          {/each}
        </div>
      </ScrollArea>
    </div>
  </div>
</div>

<style>
  /* Joined seam: an open tray grows out of the composer below it. The tray draws
     its top and sides and sits on the composer, whose top border becomes the
     seam, so the composer's top corners square off on the tray's curve. */
  :global(.watch-tray-dock) :global(.rich-input-container) {
    transition-property:
      border-color, background-color, box-shadow, min-height, border-top-left-radius,
      border-top-right-radius;
    transition-duration:
      var(--spring-fast), var(--spring-fast), var(--spring-fast), var(--spring-fast),
      var(--spring-slow), var(--spring-slow);
    transition-timing-function:
      var(--spring-fast-ease), var(--spring-fast-ease), var(--spring-fast-ease),
      var(--spring-fast-ease), var(--spring-slow-ease), var(--spring-slow-ease);
  }

  :global(.watch-tray-dock:has([data-testid='watch-tray'][data-widened='true']))
    :global(.rich-input-container) {
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }

  @container style(--motion-reduced: 1) {
    :global(.watch-tray-dock) :global(.rich-input-container) {
      transition: none;
    }
  }
</style>
