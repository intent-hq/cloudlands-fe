<script lang="ts">
  import { onMount } from 'svelte';
  import * as m from '$shared/paraglide/messages.js';
  import {
    CAPTURE_REGION_MIN_SIZE,
    captureRegionRect,
    type CaptureRegionFrame,
    type CaptureRegionRect,
    type CaptureRegionSelection,
  } from '$shared/capture-region';

  /**
   * Drag-to-select over a frozen display frame (Windows and Linux region screenshots).
   * Mouse-up keeps the dragged area; Escape or a right click cancels.
   */
  let {
    frame,
    selection: initial = null,
    onDone,
    onPainted,
  }: {
    frame: CaptureRegionFrame | null;
    /** Previews only: an area already being dragged. */
    selection?: CaptureRegionRect | null;
    onDone: (selection: CaptureRegionSelection | null) => void;
    onPainted?: () => void;
  } = $props();

  let root = $state<HTMLElement | null>(null);
  let viewport = $state({ width: 0, height: 0 });
  // svelte-ignore state_referenced_locally -- previews seed one drag; live drags own it after.
  let rect = $state<CaptureRegionRect | null>(initial);
  let origin: { x: number; y: number } | null = null;
  let pointerId: number | null = null;
  let settled = false;

  const scale = $derived(
    frame && viewport.width > 0
      ? { x: frame.width / viewport.width, y: frame.height / viewport.height }
      : null,
  );
  const size = $derived(
    rect && scale
      ? `${Math.round(rect.width * scale.x)} × ${Math.round(rect.height * scale.y)}`
      : null,
  );
  // The readout sits under the area's lower right corner, inside the screen.
  const readout = $derived.by(() => {
    if (!rect) return null;
    const below = rect.y + rect.height + 32 <= viewport.height;
    return {
      right: Math.max(8, viewport.width - rect.x - rect.width),
      top: below ? rect.y + rect.height + 8 : Math.max(8, rect.y + rect.height - 32),
    };
  });

  function point(event: PointerEvent): { x: number; y: number } {
    const box = root?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  }

  function finish(selection: CaptureRegionSelection | null): void {
    if (settled) return;
    settled = true;
    onDone(selection);
  }

  function confirm(): void {
    if (!rect || rect.width < CAPTURE_REGION_MIN_SIZE || rect.height < CAPTURE_REGION_MIN_SIZE) {
      // A click without a drag starts over.
      rect = null;
      return;
    }
    finish({ ...rect, viewportWidth: viewport.width, viewportHeight: viewport.height });
  }

  function down(event: PointerEvent): void {
    if (event.button === 2) {
      event.preventDefault();
      finish(null);
      return;
    }
    if (event.button !== 0 || pointerId !== null) return;
    pointerId = event.pointerId;
    root?.setPointerCapture(event.pointerId);
    origin = point(event);
    rect = captureRegionRect(origin, origin, viewport);
  }

  function move(event: PointerEvent): void {
    if (event.pointerId !== pointerId || !origin) return;
    rect = captureRegionRect(origin, point(event), viewport);
  }

  function up(event: PointerEvent): void {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    origin = null;
    confirm();
  }

  function key(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(null);
    } else if (event.key === 'Enter' && rect) {
      event.preventDefault();
      confirm();
    }
  }

  // Ready once the frozen frame is decoded and painted, so the overlay never flashes empty.
  $effect(() => {
    const url = frame?.dataUrl;
    if (!url) return;
    let cancelled = false;
    const image = new Image();
    image.src = url;
    void image
      .decode()
      .catch(() => {})
      .then(() => {
        requestAnimationFrame(() => {
          if (!cancelled) onPainted?.();
        });
      });
    return () => {
      cancelled = true;
    };
  });

  onMount(() => {
    root?.focus({ preventScroll: true });
  });
</script>

<svelte:window onkeydown={key} />

<div
  bind:this={root}
  bind:clientWidth={viewport.width}
  bind:clientHeight={viewport.height}
  class="capture-region absolute inset-0 overflow-hidden bg-black"
  role="application"
  aria-label={m.dock_composer_captureRegion_label()}
  tabindex="-1"
  style:background-image={frame ? `url("${frame.dataUrl}")` : undefined}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  oncontextmenu={(event) => event.preventDefault()}
>
  {#if rect}
    <!-- Everything around the dragged area stays dimmed. -->
    <div
      class="pointer-events-none absolute bg-black/40"
      style:inset="0 0 auto 0"
      style:height="{rect.y}px"
    ></div>
    <div
      class="pointer-events-none absolute bg-black/40"
      style:inset="{rect.y + rect.height}px 0 0 0"
    ></div>
    <div
      class="pointer-events-none absolute bg-black/40"
      style:left="0"
      style:top="{rect.y}px"
      style:width="{rect.x}px"
      style:height="{rect.height}px"
    ></div>
    <div
      class="pointer-events-none absolute bg-black/40"
      style:left="{rect.x + rect.width}px"
      style:top="{rect.y}px"
      style:right="0"
      style:height="{rect.height}px"
    ></div>
    <div
      class="pointer-events-none absolute outline outline-1 outline-white"
      style:left="{rect.x}px"
      style:top="{rect.y}px"
      style:width="{rect.width}px"
      style:height="{rect.height}px"
    ></div>
    {#if size && readout}
      <span
        class="size type-caption pointer-events-none absolute whitespace-nowrap rounded-sm bg-popover px-1.5 py-0.5 tabular-nums text-popover-foreground"
        style:right="{readout.right}px"
        style:top="{readout.top}px"
      >
        {size}
      </span>
    {/if}
  {:else}
    <div class="pointer-events-none absolute bg-black/40" style:inset="0"></div>
  {/if}
</div>

<style>
  .capture-region {
    cursor: crosshair;
    user-select: none;
    touch-action: none;
    outline: none;
    background-size: 100% 100%;
    background-repeat: no-repeat;
  }
  .size {
    box-shadow: var(--elevation-overlay);
  }
</style>
