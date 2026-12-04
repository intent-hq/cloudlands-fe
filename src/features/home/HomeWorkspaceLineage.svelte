<!--
  Home's Lineage view (workspace lineage): Board cards laid out as sideways trees on a pannable
  canvas. Roots sit at the left, a first child on its parent's row, later siblings below.
  Ancestors of a filter or search match stay as faded context. Cards behave exactly as on Board.
  Pan by dragging the background, with the wheel or trackpad, or with the arrow keys.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { EmptyState } from '$lib/components/patterns/screen';
  import type { Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import HomeWorkspaceCard from './HomeWorkspaceCard.svelte';
  import { layoutHomeLineage, type HomeLineageNode } from './home-lineage-layout';
  import { clampLineagePan, foldLineageScroll, lineagePressPans } from './home-lineage-pan';
  import type { HomeDoubleClickOpener } from './home-workspace-opening';

  let {
    workspaces,
    matches,
    pinnedIds = [],
    selectedIds,
    showRepository = true,
    showRepositoryOwner = true,
    onselect,
    ontoggleselect,
    onrangeselect,
    onopen,
    onopenbackground,
    doubleClick,
    oncontextmenu,
  }: {
    /** Home's scope in Home's order: lineage structure and context come from it. */
    workspaces: Workspace[];
    /** The workspaces that match Home's filter and search. */
    matches: readonly Workspace[];
    pinnedIds?: readonly string[];
    selectedIds: readonly string[];
    showRepository?: boolean;
    showRepositoryOwner?: boolean;
    onselect: (id: string) => void;
    ontoggleselect: (id: string) => void;
    onrangeselect: (id: string) => void;
    onopen: (id: string) => void;
    onopenbackground: (id: string) => void;
    doubleClick: HomeDoubleClickOpener;
    oncontextmenu?: (event: MouseEvent | KeyboardEvent, workspace: Workspace) => void;
  } = $props();

  /** Grid in px: card width and height, column gap, row pitch, connector height on a card. */
  const CARD_WIDTH = 256;
  const CARD_HEIGHT = 140;
  const COLUMN_GAP = 56;
  const ROW_PITCH = CARD_HEIGHT + 16;
  const ANCHOR = 22;
  const EDGE = 24;
  const KEY_STEP = 48;
  const CORNER = 8;

  const x = (node: HomeLineageNode) => node.column * (CARD_WIDTH + COLUMN_GAP);
  const y = (node: HomeLineageNode) => Math.round(node.row * ROW_PITCH);

  const layout = $derived(
    layoutHomeLineage(workspaces, new Set(matches.map((workspace) => workspace.id))),
  );
  const nodesById = $derived(
    new Map<string, HomeLineageNode>(layout.nodes.map((node) => [node.workspace.id, node])),
  );
  const worldWidth = $derived(
    layout.columns * CARD_WIDTH + Math.max(0, layout.columns - 1) * COLUMN_GAP,
  );
  const worldHeight = $derived(
    layout.nodes.length ? Math.max(...layout.nodes.map((node) => y(node))) + CARD_HEIGHT : 0,
  );

  /** An elbow from the parent's right edge to the child's left edge, on the column gap's middle. */
  function connector(parent: HomeLineageNode, child: HomeLineageNode): string {
    const x1 = x(parent) + CARD_WIDTH;
    const y1 = y(parent) + ANCHOR;
    const x2 = x(child);
    const y2 = y(child) + ANCHOR;
    if (y1 === y2) return `M${x1} ${y1}H${x2}`;
    const middle = x1 + COLUMN_GAP / 2;
    const radius = Math.min(CORNER, Math.abs(y2 - y1) / 2);
    return `M${x1} ${y1}H${middle - radius}Q${middle} ${y1} ${middle} ${y1 + radius}V${y2 - radius}Q${middle} ${y2} ${middle + radius} ${y2}H${x2}`;
  }

  let canvas = $state<HTMLDivElement | null>(null);
  let viewport = $state({ width: 0, height: 0 });
  let pan = $state({ x: EDGE, y: EDGE });
  /** A press in progress (`lineagePressPans` decides when it starts to pan). */
  let drag: {
    pointerId: number;
    onCard: boolean;
    start: { x: number; y: number };
    x: number;
    y: number;
    panning: boolean;
  } | null = null;
  let dragging = $state(false);
  /** Shared with every card: the click that ends a pan from a card is swallowed. */
  const panClick = { active: false };

  function panTo(next: { x: number; y: number }) {
    pan = clampLineagePan(next, viewport, { width: worldWidth, height: worldHeight }, EDGE);
  }
  /** Focus scrolled the canvas: keep the trees where the browser put them, through the pan. */
  function onscroll() {
    if (!canvas || (!canvas.scrollLeft && !canvas.scrollTop)) return;
    const scroll = { left: canvas.scrollLeft, top: canvas.scrollTop };
    canvas.scrollLeft = 0;
    canvas.scrollTop = 0;
    panTo(foldLineageScroll(pan, scroll));
  }
  // Keep the trees in view when the canvas or the trees change size.
  $effect(() => {
    void viewport.width;
    void viewport.height;
    void worldWidth;
    void worldHeight;
    untrack(() => panTo(pan));
  });
  $effect(() => {
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      viewport = { width: entry.contentRect.width, height: entry.contentRect.height };
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  function startPanning(pointerId: number) {
    if (!drag) return;
    drag.panning = true;
    dragging = true;
    canvas?.setPointerCapture?.(pointerId);
    window.getSelection()?.removeAllRanges();
  }
  function onpointerdown(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const start = { x: event.clientX, y: event.clientY };
    const onCard = !!event.target.closest('[data-home-lineage-card]');
    drag = {
      pointerId: event.pointerId,
      onCard,
      start,
      x: start.x - pan.x,
      y: start.y - pan.y,
      panning: false,
    };
    if (lineagePressPans(drag, start).pans) startPanning(event.pointerId);
  }
  function onpointermove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.panning) {
      const press = lineagePressPans(drag, { x: event.clientX, y: event.clientY });
      if (!press.pans) return;
      panClick.active = press.swallowClick;
      startPanning(event.pointerId);
    }
    event.preventDefault();
    panTo({ x: event.clientX - drag.x, y: event.clientY - drag.y });
  }
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    dragging = false;
  }
  function onwheel(event: WheelEvent) {
    event.preventDefault();
    const horizontal = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
    const vertical = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
    panTo({ x: pan.x - horizontal, y: pan.y - vertical });
  }
  function onkeydown(event: KeyboardEvent) {
    if (event.target !== canvas) return;
    const step: Record<string, [number, number]> = {
      ArrowLeft: [KEY_STEP, 0],
      ArrowRight: [-KEY_STEP, 0],
      ArrowUp: [0, KEY_STEP],
      ArrowDown: [0, -KEY_STEP],
    };
    const delta = step[event.key];
    if (!delta) return;
    event.preventDefault();
    panTo({ x: pan.x + delta[0], y: pan.y + delta[1] });
  }
</script>

{#if layout.nodes.length === 0}
  <EmptyState class="flex-1" emphasis="prominent">
    {#snippet title()}<h2>{m.home_no_matches()}</h2>{/snippet}
    {#snippet description()}<p>{m.home_lineage_noMatch_description()}</p>{/snippet}
  </EmptyState>
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (the canvas pans with the arrow keys) -->
  <div
    bind:this={canvas}
    class="home-lineage-canvas relative min-h-0 min-w-0 flex-1 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    class:home-lineage-dragging={dragging}
    role="group"
    tabindex="0"
    aria-label={m.home_lineage_view()}
    data-home-lineage
    {onpointerdown}
    {onpointermove}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    {onwheel}
    {onkeydown}
    {onscroll}
  >
    <div
      class="absolute top-0 left-0"
      style:width="{worldWidth}px"
      style:height="{worldHeight}px"
      style:transform="translate({pan.x}px, {pan.y}px)"
      data-home-lineage-world
    >
      <svg
        class="home-lineage-links pointer-events-none absolute top-0 left-0"
        width={worldWidth}
        height={worldHeight}
        aria-hidden="true"
      >
        {#each layout.links as link (link.childId)}
          {@const parent = nodesById.get(link.parentId)}
          {@const child = nodesById.get(link.childId)}
          {#if parent && child}<path d={connector(parent, child)} />{/if}
        {/each}
      </svg>
      {#each layout.nodes as node (node.workspace.id)}
        <div
          class="absolute flex flex-col"
          class:home-lineage-context={node.context}
          style:left="{x(node)}px"
          style:top="{y(node)}px"
          style:width="{CARD_WIDTH}px"
          style:height="{CARD_HEIGHT}px"
          data-home-lineage-card={node.workspace.id}
          data-home-lineage-context={node.context || undefined}
          data-home-lineage-column={node.column}
        >
          <HomeWorkspaceCard
            workspace={node.workspace}
            pinned={pinnedIds.includes(node.workspace.id)}
            selected={selectedIds.includes(node.workspace.id)}
            {showRepository}
            {showRepositoryOwner}
            {onselect}
            {ontoggleselect}
            {onrangeselect}
            {onopen}
            {onopenbackground}
            {doubleClick}
            {oncontextmenu}
            suppressClick={panClick}
            class="max-h-full overflow-hidden"
          />
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .home-lineage-canvas {
    cursor: grab;
    touch-action: none;
  }

  .home-lineage-dragging {
    cursor: grabbing;
    user-select: none;
  }

  .home-lineage-links path {
    fill: none;
    stroke: hsl(var(--muted-foreground) / 0.45);
    stroke-width: 1.5;
  }

  /* An ancestor kept only for context: present, but quieter than the matches. */
  .home-lineage-context {
    opacity: 0.55;
  }

  @media (forced-colors: active) {
    .home-lineage-links path {
      stroke: CanvasText;
    }
  }
</style>
