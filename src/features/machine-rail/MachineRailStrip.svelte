<script lang="ts">
  /**
   * MachineRailStrip — pure, store-free machine rail strip rendered in the
   * standalone `/frame` window page (and wrapped by `MachineRail.svelte` for
   * previews and component tests).
   *
   * Renders own machines, a separator, guest hosts, and the add button, with
   * drag-and-drop and Alt+Up/Down reordering. Tooltips either render inline
   * (previews/tests) or relay vertical anchor coordinates to the shown machine
   * view so they are never clipped by the child `WebContentsView`.
   */
  import { faPlus, faUsers } from '@fortawesome/free-solid-svg-icons';
  import { onDestroy, tick, type Snippet } from 'svelte';
  import { flip } from 'svelte/animate';
  import Fa from 'svelte-fa';
  import DeviceIcon from '$lib/components/DeviceIcon.svelte';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { RAIL_SEPARATOR_CLASS } from '$lib/components/layout/rail-grid';
  import { prefersReducedMotion, spring } from '$lib/motion';
  import { cn } from '$lib/utils';
  import {
    CONNECTION_ACCENT_CLASSES,
    resolveConnectionAccent,
  } from '$lib/utils/connection-accents';
  import {
    formatConnectionLabel,
    formatGuestSessionLabel,
    formatLocalMachineLabel,
  } from '$lib/utils/connection-label';
  import { m } from '$shared/paraglide/messages.js';
  import type { FrameRailItem, FrameRailTooltipPayload } from '$shared/types/machine-rail';
  import { moveItem, railDropIndex, railShift } from './rail-reorder';

  interface Props {
    shown: boolean;
    items: FrameRailItem[];
    onSelect: (id: string) => void;
    onReorder: (machineIds: string[]) => void;
    onOpenAddMenu?: (anchor: HTMLElement) => void;
    onOpenItemMenu?: (event: MouseEvent, item: FrameRailItem, anchor: HTMLElement) => void;
    onHoverTooltip?: (tooltip: FrameRailTooltipPayload | null) => void;
    onDragStart?: () => void;
    onEscape?: () => void;
    /** Render Bits UI tooltips inside this document (previews/tests) instead of relaying via `onHoverTooltip`. */
    inlineTooltips?: boolean;
    /** Optional override for hidden-renderer quiet tooltip state (previews/tests). */
    quietAllTooltips?: boolean;
    /** Optional per-item slot (e.g. inline DaemonStatusIndicator anchor in previews/tests). */
    itemExtra?: Snippet<[FrameRailItem]>;
    /** Optional custom add button (e.g. wrapping Button in Menu.Trigger in previews/tests). */
    addButton?: Snippet<
      [
        {
          tooltipDelay: number;
          tooltipDisabled: boolean;
          onHoverStart: () => void;
          onHoverEnd: () => void;
          onNameOpened: (open: boolean) => void;
          focusClass: string;
        },
      ]
    >;
    /** Optional trailing menus rendered inside the nav (previews/tests). */
    extraContent?: Snippet;
  }

  let {
    shown,
    items,
    onSelect,
    onReorder,
    onOpenAddMenu,
    onOpenItemMenu,
    onHoverTooltip,
    onDragStart,
    onEscape,
    inlineTooltips = false,
    quietAllTooltips = false,
    itemExtra,
    addButton,
    extraContent,
  }: Props = $props();

  const RAIL_TOOLTIP_DELAY_MS = 300;
  const RAIL_BUTTON_FOCUS_CLASS =
    'focus-visible:outline-none [&:focus-visible>[data-slot=button-surface]]:bg-hover';

  type RailGroup = 'own' | 'guest';
  interface RailDrag {
    id: string;
    group: RailGroup;
    from: number;
    to: number;
    startY: number;
    dy: number;
    centers: number[];
    active: boolean;
    pointerId: number;
    entry: HTMLElement;
  }

  const DRAG_THRESHOLD_PX = 4;
  const PENDING_ORDER_MS = 2000;
  const ADD_TOOLTIP_ID = 'machine-rail:add';

  let drag = $state<RailDrag | null>(null);
  let settle = $state<{ id: string; offset: number; animate: boolean } | null>(null);
  let dropping = $state(false);
  let suppressClick = false;
  let pendingOrder = $state<string[] | null>(null);
  let pendingOrderTimer: ReturnType<typeof setTimeout> | undefined;
  let railList = $state<HTMLElement | null>(null);
  let railNav = $state<HTMLElement | null>(null);

  let quietTooltipId = $state<string | null>(null);
  let namesWarm = $state(false);
  let relayedTooltipTimer: ReturnType<typeof setTimeout> | undefined;
  let relayedTooltipOpen = false;

  const tooltipDelay = $derived(namesWarm ? 0 : RAIL_TOOLTIP_DELAY_MS);

  const orderedItems = $derived.by(() => {
    if (!pendingOrder || pendingOrder.length !== items.length) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    const ordered = pendingOrder.map((id) => byId.get(id));
    return ordered.every((item) => item !== undefined) ? (ordered as FrameRailItem[]) : items;
  });
  const ownItems = $derived(orderedItems.filter((item) => !item.guest));
  const guestItems = $derived(orderedItems.filter((item) => item.guest));

  export function getMachineIds(): string[] {
    return orderedItems.map((item) => item.id);
  }

  export function resetPointerState(): void {
    drag = null;
    settle = null;
    namesWarm = false;
    clearRelayedTooltip();
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      railNav?.contains(focused) &&
      !focused.matches(':focus-visible')
    ) {
      focused.blur();
    }
  }

  export function suppressTooltipFor(id: string | null): void {
    quietTooltipId = id;
    clearRelayedTooltip();
  }

  $effect(() => {
    const order = items.map((item) => item.id).join('\n');
    if (pendingOrder && order === orderedItems.map((item) => item.id).join('\n')) {
      pendingOrder = null;
    }
  });

  onDestroy(() => {
    clearTimeout(pendingOrderTimer);
    clearTimeout(relayedTooltipTimer);
  });

  function groupItems(group: RailGroup): FrameRailItem[] {
    return group === 'own' ? ownItems : guestItems;
  }

  function flipDuration(): number {
    return dropping || prefersReducedMotion() ? 0 : spring.moderate.settleMs;
  }

  function commitOrder(group: RailGroup, id: string, to: number): boolean {
    const own = ownItems.map((item) => item.id);
    const guests = guestItems.map((item) => item.id);
    const list = group === 'own' ? own : guests;
    const from = list.indexOf(id);
    const target = Math.min(list.length - 1, to);
    if (from < 0 || from === target) return false;
    const moved =
      group === 'own'
        ? [...moveItem(own, from, target), ...guests]
        : [...own, ...moveItem(guests, from, target)];
    clearTimeout(pendingOrderTimer);
    pendingOrder = moved;
    pendingOrderTimer = setTimeout(() => (pendingOrder = null), PENDING_ORDER_MS);
    onReorder(moved);
    return true;
  }

  function clearRelayedTooltip() {
    clearTimeout(relayedTooltipTimer);
    relayedTooltipTimer = undefined;
    if (relayedTooltipOpen) {
      relayedTooltipOpen = false;
      onHoverTooltip?.(null);
    }
  }

  function scheduleRelayedTooltip(id: string, label: string, anchor: HTMLElement | null) {
    if (inlineTooltips || !onHoverTooltip || !anchor) return;
    if (quietAllTooltips || drag?.active || quietTooltipId === id) {
      clearRelayedTooltip();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const y = rect.top + rect.height / 2;
    clearTimeout(relayedTooltipTimer);
    const show = () => {
      relayedTooltipTimer = undefined;
      relayedTooltipOpen = true;
      namesWarm = true;
      onHoverTooltip({ label, y });
    };
    if (namesWarm) show();
    else relayedTooltipTimer = setTimeout(show, RAIL_TOOLTIP_DELAY_MS);
  }

  function startDrag(event: PointerEvent, item: FrameRailItem, group: RailGroup, index: number) {
    suppressClick = false;
    drag = null;
    if (event.button !== 0 || event.ctrlKey) return;
    const entry = event.currentTarget as HTMLElement;
    const slots = railList?.querySelectorAll<HTMLElement>(`[data-rail-group="${group}"]`);
    const centers = [...(slots ?? [])].map((slot) => slot.offsetTop + slot.offsetHeight / 2);
    drag = {
      id: item.id,
      group,
      from: index,
      to: index,
      startY: event.clientY,
      dy: 0,
      centers,
      active: false,
      pointerId: event.pointerId,
      entry,
    };
    const pointerId = event.pointerId;
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId === pointerId && drag && !drag.active) drag = null;
      },
      { once: true, capture: true },
    );
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!(event.buttons & 1)) {
      endDrag(false);
      return;
    }
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      drag.active = true;
      clearRelayedTooltip();
      onDragStart?.();
      drag.entry.setPointerCapture(event.pointerId);
    }
    drag.dy = dy;
    drag.to = railDropIndex(drag.centers, drag.from, dy);
  }

  function endDrag(commit: boolean) {
    const ended = drag;
    drag = null;
    if (!ended?.active) return;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    quietTooltipId = ended.id;
    clearRelayedTooltip();
    if (!commit || !commitOrder(ended.group, ended.id, ended.to)) return;
    if (prefersReducedMotion()) return;
    const offset = ended.centers[ended.from] + ended.dy - ended.centers[ended.to];
    dropping = true;
    settle = { id: ended.id, offset, animate: false };
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        dropping = false;
        if (settle?.id === ended.id) settle = { id: ended.id, offset: 0, animate: true };
        setTimeout(() => {
          if (settle?.id === ended.id) settle = null;
        }, spring.moderate.settleMs);
      }),
    );
  }

  function entryOffset(item: FrameRailItem, group: RailGroup, index: number): string | undefined {
    if (settle?.id === item.id) return `translateY(${settle.offset}px)`;
    if (!drag?.active || drag.group !== group) return undefined;
    if (index === drag.from) return `translateY(${drag.dy}px)`;
    const step = drag.centers.length > 1 ? drag.centers[1] - drag.centers[0] : 0;
    const shift = railShift(index, drag.from, drag.to);
    return shift ? `translateY(${shift * step}px)` : undefined;
  }

  function entryTransition(item: FrameRailItem): string | undefined {
    const moving =
      (drag?.active && drag.id !== item.id) || (settle?.id === item.id && settle.animate);
    return moving ? 'transform var(--spring-moderate) var(--spring-moderate-ease)' : undefined;
  }

  async function moveWithKeys(
    event: KeyboardEvent,
    item: FrameRailItem,
    group: RailGroup,
    index: number,
  ) {
    if (event.key === 'Escape') {
      clearRelayedTooltip();
      onEscape?.();
      return;
    }
    if (!event.altKey) return;
    const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!delta) return;
    event.preventDefault();
    const list = groupItems(group);
    const to = Math.min(list.length - 1, Math.max(0, index + delta));
    if (to === index || !commitOrder(group, item.id, to)) return;
    await tick();
    [...(railList?.querySelectorAll<HTMLElement>('[data-testid="machine-rail-item"]') ?? [])]
      .find((button) => button.dataset.machineId === item.id)
      ?.focus();
  }

  function tooltipQuiet(item: FrameRailItem): boolean {
    if (drag?.active || quietAllTooltips) return true;
    return quietTooltipId === item.id;
  }

  function wakeTooltips(id: string) {
    if (quietTooltipId !== null && quietTooltipId !== id) {
      quietTooltipId = null;
    }
  }

  function nameOpened(open: boolean) {
    if (open) namesWarm = true;
  }

  function leaveRail() {
    quietTooltipId = null;
    namesWarm = false;
    clearRelayedTooltip();
  }

  function selectMachine(id: string) {
    quietTooltipId = id;
    clearRelayedTooltip();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    onSelect(id);
  }

  function handleContextMenu(event: MouseEvent, item: FrameRailItem) {
    event.preventDefault();
    clearRelayedTooltip();
    onOpenItemMenu?.(event, item, event.currentTarget as HTMLElement);
  }

  function itemName(item: FrameRailItem): string {
    if (!item.known) return m.machineRail_item_unknown_label();
    if (item.guest) {
      return formatGuestSessionLabel({ hostname: item.hostname ?? null, label: item.label });
    }
    if (item.isLocal) return formatLocalMachineLabel({});
    return formatConnectionLabel({
      hostname: item.hostname ?? null,
      host: item.host ?? null,
      port: item.port ?? null,
      label: item.label,
    });
  }

  function itemLabel(item: FrameRailItem): string {
    const name = itemName(item);
    if (item.cloudProblem === 'signed-out')
      return m.machineRail_item_cloudSignedOut_label({ name });
    if (item.cloudProblem === 'access-removed') {
      return m.machineRail_item_cloudAccessRemoved_label({ name });
    }
    if (item.cloudProblem === 'unavailable') {
      return m.machineRail_item_cloudUnavailable_label({ name });
    }
    return item.offline ? m.machineRail_item_offline_label({ name }) : name;
  }
</script>

{#snippet guestIcon(item: FrameRailItem, size: number, className: string)}
  {#if (item.deviceIcon && item.deviceIcon !== 'auto') || item.detectedDeviceKind}
    <DeviceIcon
      record={{ deviceIcon: item.deviceIcon, detectedDeviceKind: item.detectedDeviceKind }}
      {size}
      class={className}
    />
  {:else}
    <Fa icon={faUsers} class={className} />
  {/if}
{/snippet}

{#snippet railEntry(item: FrameRailItem, group: RailGroup, index: number)}
  {@const dragged = drag?.active && drag.id === item.id}
  <!-- svelte-ignore a11y_no_static_element_interactions (the machine's button inside is the control; this wrapper only tracks the drag) -->
  <div
    class={cn('relative flex', dragged && 'z-10 cursor-grabbing')}
    data-rail-group={group}
    style:transform={entryOffset(item, group, index)}
    style:transition={entryTransition(item)}
    onpointerenter={(event) => {
      wakeTooltips(item.id);
      scheduleRelayedTooltip(item.id, itemLabel(item), event.currentTarget as HTMLElement);
    }}
    onpointerleave={() => clearRelayedTooltip()}
    onfocusin={(event) => {
      wakeTooltips(item.id);
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.matches(':focus-visible')) {
        scheduleRelayedTooltip(item.id, itemLabel(item), event.currentTarget as HTMLElement);
      }
    }}
    onfocusout={() => clearRelayedTooltip()}
    onpointerdown={(event) => startDrag(event, item, group, index)}
    onpointermove={moveDrag}
    onpointerup={() => endDrag(true)}
    onpointercancel={() => endDrag(false)}
    onlostpointercapture={() => endDrag(false)}
    onkeydown={(event) => moveWithKeys(event, item, group, index)}
  >
    {@render railItem(item)}
  </div>
{/snippet}

{#snippet railItem(item: FrameRailItem)}
  {@const accent = item.isLocal ? null : resolveConnectionAccent(item.accent)}
  <div class="relative flex">
    {#if item.selected}
      <span
        class={cn(
          'absolute top-1/2 -left-1.5 h-4 w-0.5 -translate-y-1/2 rounded-full',
          accent === null ? 'bg-foreground' : CONNECTION_ACCENT_CLASSES[accent],
        )}
        aria-hidden="true"
        data-connection-accent={accent ?? undefined}
      ></span>
    {/if}
    <Button
      variant="ghost"
      size="icon"
      iconOnly
      class={RAIL_BUTTON_FOCUS_CLASS}
      active={item.selected}
      aria-label={itemLabel(item)}
      tooltip={inlineTooltips ? itemLabel(item) : undefined}
      tooltipSide="right"
      tooltipDelayDuration={tooltipDelay}
      tooltipOnOpenChange={nameOpened}
      tooltipDisabled={tooltipQuiet(item)}
      aria-current={item.selected ? 'true' : undefined}
      aria-busy={item.pending || undefined}
      aria-haspopup="menu"
      data-testid="machine-rail-item"
      data-machine-id={item.id}
      data-guest={item.guest ? true : undefined}
      data-offline={item.offline || undefined}
      data-cloud-problem={item.cloudProblem ?? undefined}
      data-pending={item.pending || undefined}
      onclick={() => selectMachine(item.id)}
      oncontextmenu={(event: MouseEvent) => handleContextMenu(event, item)}
    >
      {#if item.pending}
        <IntentMarkLoader size={18} class="text-foreground" />
      {:else if item.guest}
        {@render guestIcon(item, 18, cn('text-foreground', item.offline && 'opacity-40'))}
      {:else}
        <DeviceIcon
          record={{
            deviceIcon: item.deviceIcon,
            detectedDeviceKind: item.detectedDeviceKind,
            os: item.os,
          }}
          size={18}
          class={cn('text-foreground', item.offline && 'opacity-40')}
        />
      {/if}
    </Button>
    {#if item.cloudProblem && !item.pending}
      <span
        class={cn(
          'pointer-events-none absolute right-0.5 bottom-0.5 size-2 rounded-full ring-2 ring-background',
          item.cloudProblem === 'unavailable' ? 'bg-warning' : 'bg-danger',
        )}
        aria-hidden="true"
        data-testid="machine-rail-cloud-problem-dot"
        data-machine-id={item.id}
      ></span>
    {/if}
    {#if item.degraded && !item.pending}
      <span
        class="pointer-events-none absolute right-0.5 bottom-0.5 size-2 rounded-full bg-warning ring-2 ring-background"
        aria-hidden="true"
        data-testid="machine-rail-degraded-dot"
        data-machine-id={item.id}
      ></span>
    {/if}
    {#if item.updatable && !item.pending}
      <span
        class="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-info ring-2 ring-background"
        aria-hidden="true"
        data-testid="machine-rail-update-dot"
        data-machine-id={item.id}
      ></span>
    {/if}
    {@render itemExtra?.(item)}
  </div>
{/snippet}

{#if shown}
  <nav
    class="mr-2 flex w-10 shrink-0 flex-col items-center gap-2 pt-3.25"
    aria-label={m.machineRail_nav_ariaLabel()}
    data-testid="machine-rail"
    bind:this={railNav}
    onpointerleave={leaveRail}
  >
    <div
      bind:this={railList}
      class="flex min-h-0 flex-col items-center gap-2 overflow-y-auto"
      data-rail-list
    >
      {#each ownItems as item, index (item.id)}
        <div animate:flip={{ duration: flipDuration() }}>
          {@render railEntry(item, 'own', index)}
        </div>
      {/each}
      {#if ownItems.length > 0 && guestItems.length > 0}
        <div
          class={RAIL_SEPARATOR_CLASS}
          role="separator"
          data-testid="machine-rail-guest-separator"
        ></div>
      {/if}
      {#each guestItems as item, index (item.id)}
        <div animate:flip={{ duration: flipDuration() }}>
          {@render railEntry(item, 'guest', index)}
        </div>
      {/each}
    </div>

    {#if addButton}
      {@render addButton({
        tooltipDelay,
        tooltipDisabled: quietAllTooltips,
        onHoverStart: () => wakeTooltips(ADD_TOOLTIP_ID),
        onHoverEnd: () => clearRelayedTooltip(),
        onNameOpened: nameOpened,
        focusClass: RAIL_BUTTON_FOCUS_CLASS,
      })}
    {:else}
      <Button
        variant="ghost"
        size="icon"
        iconOnly
        class={RAIL_BUTTON_FOCUS_CLASS}
        aria-label={m.machineRail_add_label()}
        tooltip={inlineTooltips ? m.machineRail_add_label() : undefined}
        tooltipSide="right"
        tooltipDelayDuration={tooltipDelay}
        tooltipOnOpenChange={nameOpened}
        tooltipDisabled={quietAllTooltips}
        aria-haspopup="menu"
        onpointerenter={(event: PointerEvent) => {
          wakeTooltips(ADD_TOOLTIP_ID);
          scheduleRelayedTooltip(
            ADD_TOOLTIP_ID,
            m.machineRail_add_label(),
            event.currentTarget as HTMLElement,
          );
        }}
        onpointerleave={() => clearRelayedTooltip()}
        onfocusin={(event: FocusEvent) => {
          wakeTooltips(ADD_TOOLTIP_ID);
          const target = event.currentTarget as HTMLElement;
          if (target.matches(':focus-visible')) {
            scheduleRelayedTooltip(ADD_TOOLTIP_ID, m.machineRail_add_label(), target);
          }
        }}
        onfocusout={() => clearRelayedTooltip()}
        onclick={(event: MouseEvent) => {
          clearRelayedTooltip();
          onOpenAddMenu?.(event.currentTarget as HTMLElement);
        }}
        onkeydown={(event: KeyboardEvent) => {
          if (event.key === 'Escape') {
            clearRelayedTooltip();
            onEscape?.();
          }
        }}
        data-testid="machine-rail-add"
      >
        <Fa icon={faPlus} size="sm" />
      </Button>
    {/if}

    {@render extraContent?.()}
  </nav>
{/if}
