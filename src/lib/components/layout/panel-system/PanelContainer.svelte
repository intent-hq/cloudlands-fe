<script lang="ts">
  /**
   * PanelContainer - Recursive container for panels and splits
   *
   * Renders either a single panel or a split container with children.
   * Handles resizing between children.
   */

  import { useDesktopView } from '$features/desktop-views/context';
  import { onDestroy } from 'svelte';
  import type {
    PanelLayoutNode,
    PanelState,
    PanelTab,
  } from '$features/layout/panel-layout-adapter';
  import {
    resolvePaneColumnMove,
    resolvePaneVerticalMove,
  } from '$features/layout/panel-pane-column-move';
  import { countHorizontalPanelColumns } from '$store/renderer/slices/panel-layout/panel-layout-tabless';
  import { cn } from '$lib/utils';
  import Panel from './Panel.svelte';
  import PanelSplitHandle from './PanelSplitHandle.svelte';
  import PanelCornerHandle from './PanelCornerHandle.svelte';
  import PanelContainer from './PanelContainer.svelte';
  import {
    getElementContentBoxSize,
    getPanelFlexValue,
    getPanelReferenceSize,
    resizeAdjacentPanels,
  } from './panel-resize';
  import { translatePanel } from './panel-reorder-animation';
  import { getDraggedPane, type PaneDropPlacement } from './panel-drag';
  import { resize } from '$lib/components/layout/size-transition';
  import {
    MIN_PANEL_CANVAS_WIDTH,
    PANEL_SPLIT_GUTTER_WIDTH,
    resizePanelWidthsAtDivider,
  } from '$shared/panel-layout-sizing';
  import { getDominantPanelChildWidth } from './panel-dominant-flex';

  import type { DropZone } from './Panel.svelte';
  import type { HandleDropZone } from './PanelSplitHandle.svelte';

  interface Props {
    node: PanelLayoutNode;
    layoutRoot?: PanelLayoutNode;
    panels: Record<string, PanelState>;
    panelOrder: readonly string[];
    focusedPanelId: string | null;
    workspaceId: string;
    layoutId: string;
    active?: boolean;
    contained?: boolean;
    suppressLayoutMotion?: boolean;
    retainedRootPanelWidth?: number | null;
    rootPanelReferenceSize?: number | null;
    /** Canonical pixel widths for direct root-level horizontal children. */
    rootHorizontalPanelWidths?: readonly number[] | null;
    /** Live outer-canvas delta; only the final root panel absorbs it. */
    rootCanvasResizeDelta?: number;
    /** Live usable viewport width for structural column-count changes. */
    availableCanvasWidth?: number;
    /** Report the root split's gutter-exclusive content width. */
    onRootReferenceSizeChange?: (width: number) => void;
    nodePath?: number[]; // Path to this node in the tree (for size updates)
    /** Zoom state - if set, only this panel is visible */
    zoomedPanelId?: string | null;
    /** Expanded panel that owns the live width remainder after compact siblings. */
    dominantPanelId?: string | null;
    onFocusPanel?: (panelId: string) => void;
    onTabClick?: (panelId: string, tabId: string) => void;
    onTabClose?: (panelId: string, tabId: string) => void;
    onTabReorder?: (panelId: string, fromIndex: number, toIndex: number) => void;
    onCloseOtherTabs?: (panelId: string, tabId: string) => void;
    onCloseTabsToRight?: (panelId: string, tabId: string) => void;
    onCloseAllTabs?: (panelId: string) => void;
    onCloseAllOthersEverywhere?: (panelId: string, tabId: string) => void;
    onSplitPanel?: (panelId: string, direction: 'horizontal' | 'vertical') => void;
    onClosePanel?: (panelId: string) => void;
    onZoomToggle?: (panelId: string) => void;
    onUpdateSizes?: (nodePath: number[], sizes: number[]) => void;
    /** Commit a fixed-width proportional root-divider resize. */
    onResizeRootDivider?: (
      previousPanelWidths: readonly number[],
      finalPanelWidths: readonly number[],
    ) => void;
    /** Handler for dropping a tab to create a split */
    onTabDropToSplit?: (
      targetPanelId: string,
      tabId: string,
      fromPanelId: string,
      zone: DropZone,
    ) => void;
    /** Handler for moving a tab to another panel */
    onTabMoveToPanel?: (
      targetPanelId: string,
      tabId: string,
      fromPanelId: string,
      insertIndex?: number,
    ) => void;
    /** Reports the one valid destination for the active-pane drag. */
    onPaneDropPreview?: (placement: PaneDropPlacement | null) => void;
    /** Idempotently finishes the active-pane drag before layout mutation. */
    onPaneDragFinish?: () => void;
    /** Handler for moving the active pane to an adjacent column. */
    onMoveActivePane?: (panelId: string, direction: 'next' | 'prev') => void;
    onMoveActivePaneVertically?: (panelId: string, direction: 'up' | 'down') => void;
    /** Handler for reordering a whole panel relative to another panel */
    onPanelMove?: (
      draggedPanelId: string,
      targetPanelId: string,
      position: 'before' | 'after' | 'above' | 'below',
    ) => void;
    /** Handler for dropping a tab on a split handle (container-level insertion) */
    onTabDropToSplitHandle?: (
      tabId: string,
      fromPanelId: string,
      nodePath: number[],
      position: HandleDropZone,
      direction: 'horizontal' | 'vertical',
    ) => void;
    /** Handler for renaming a tab (note, agent, or file) */
    onTabRename?: (tab: PanelTab, newName: string) => void;
    /** Callbacks for creating new items */
    onCreateAgent?: (panelId?: string) => void;
    onCreateAgentWithSpecialist?: (specialistId: string | null, panelId?: string) => void;
    onCreateNote?: (panelId?: string) => void;
    onCreateTerminal?: (panelId?: string) => void;
    onOpenBrowser?: (panelId?: string) => void;
  }

  let {
    node,
    layoutRoot = node,
    panels,
    panelOrder,
    focusedPanelId,
    workspaceId,
    layoutId,
    active = true,
    contained = false,
    suppressLayoutMotion = false,
    retainedRootPanelWidth = null,
    rootPanelReferenceSize = null,
    rootHorizontalPanelWidths = null,
    rootCanvasResizeDelta = 0,
    availableCanvasWidth,
    onRootReferenceSizeChange,
    nodePath = [],
    zoomedPanelId = null,
    dominantPanelId = null,
    onFocusPanel,
    onTabClick,
    onTabClose,
    onTabReorder,
    onCloseOtherTabs,
    onCloseTabsToRight,
    onCloseAllTabs,
    onCloseAllOthersEverywhere,
    onSplitPanel,
    onClosePanel,
    onZoomToggle,
    onUpdateSizes,
    onResizeRootDivider,
    onTabDropToSplit,
    onTabMoveToPanel,
    onPaneDropPreview,
    onPaneDragFinish,
    onMoveActivePane,
    onMoveActivePaneVertically,
    onPanelMove,
    onTabDropToSplitHandle,
    onTabRename,
    onCreateAgent,
    onCreateAgentWithSpecialist,
    onCreateNote,
    onCreateTerminal,
    onOpenBrowser,
  }: Props = $props();

  const readView = useDesktopView();
  const narrowTools = $derived.by(() => {
    if (
      !readView().adjacentTools ||
      zoomedPanelId ||
      !availableCanvasWidth ||
      availableCanvasWidth >= 2 * MIN_PANEL_CANVAS_WIDTH + PANEL_SPLIT_GUTTER_WIDTH ||
      nodePath.length ||
      node.type !== 'split' ||
      node.direction !== 'horizontal' ||
      node.children.length !== 2 ||
      panelOrder.length !== 2
    )
      return false;
    const [left, right] = node.children;
    if (left.type !== 'panel' || right.type !== 'panel') return false;
    const chat = panels[left.panelId];
    const tool = panels[right.panelId];
    return (
      !!chat?.tabs.some((t) => t.id === chat.activeTabId && t.type === 'agent') &&
      !!tool?.tabs.some(
        (t) => t.id === tool.activeTabId && (t.type === 'browser' || t.type === 'terminal'),
      )
    );
  });
  const toolVisible = $derived(narrowTools && focusedPanelId === panelOrder[1]);

  // Check if this panel node should be hidden due to zoom
  function isPanelHiddenByZoom(nodeToCheck: PanelLayoutNode): boolean {
    if (!zoomedPanelId) return false;
    if (nodeToCheck.type === 'panel') {
      return nodeToCheck.panelId !== zoomedPanelId;
    }
    // For splits, hidden if zoomed panel is not a descendant
    return !containsPanel(nodeToCheck, zoomedPanelId);
  }

  // CSS-hidden split branches remain mounted; all descendant consumers need
  // the same effective visibility as the panel surface.
  const effectiveActive = $derived(active && !isPanelHiddenByZoom(node));

  function containsPanel(nodeToCheck: PanelLayoutNode, panelId: string): boolean {
    if (nodeToCheck.type === 'panel') {
      return nodeToCheck.panelId === panelId;
    }
    return nodeToCheck.children.some((child) => containsPanel(child, panelId));
  }

  function getNodeTransitionKey(nodeToKey: PanelLayoutNode): string {
    if (nodeToKey.type === 'panel') return nodeToKey.panelId;
    return `${nodeToKey.direction}:${nodeToKey.children.map(getNodeTransitionKey).join('|')}`;
  }

  type SplitLayoutItem =
    | { type: 'panel'; child: PanelLayoutNode; index: number; key: string }
    | { type: 'gutter'; index: number; key: string };

  function getSplitLayoutItems(): SplitLayoutItem[] {
    if (node.type !== 'split') return [];
    const items: SplitLayoutItem[] = [];
    node.children.forEach((child, index) => {
      const childKey = getNodeTransitionKey(child);
      items.push({ type: 'panel', child, index, key: `panel:${childKey}` });
      if (index < node.children.length - 1 && !zoomedPanelId && !narrowTools) {
        items.push({ type: 'gutter', index, key: `gutter:${index}` });
      }
    });
    return items;
  }

  let containerRef = $state<HTMLDivElement | null>(null);
  let liveResizeSizes: number[] | null = null;
  let panelReferenceSize = $state<number | null>(null);
  let lifecycleMotionReady = $state(false);
  let isResizing = $state(false);
  let suppressResizeCommitMotion = $state(false);
  let resizeCommitMotionFrame: number | null = null;
  const layoutMotionEnabled = $derived(
    !narrowTools &&
      lifecycleMotionReady &&
      !isResizing &&
      !suppressLayoutMotion &&
      !suppressResizeCommitMotion,
  );

  function resizePanelChild(
    nodeToResize: HTMLElement,
    params: Parameters<typeof resize>[1],
    options: Parameters<typeof resize>[2],
  ) {
    if (suppressLayoutMotion || getDraggedPane()) return { duration: 0 };
    return resize(nodeToResize, params, options);
  }

  $effect(() => {
    if (!effectiveActive) {
      lifecycleMotionReady = false;
      return;
    }
    const frame = requestAnimationFrame(() => {
      lifecycleMotionReady = true;
    });
    return () => cancelAnimationFrame(frame);
  });

  onDestroy(() => {
    if (resizeCommitMotionFrame !== null) cancelAnimationFrame(resizeCommitMotionFrame);
  });

  function suppressMotionThroughResizeCommit() {
    suppressResizeCommitMotion = true;
    if (resizeCommitMotionFrame !== null) cancelAnimationFrame(resizeCommitMotionFrame);
    resizeCommitMotionFrame = requestAnimationFrame(() => {
      resizeCommitMotionFrame = null;
      rootResizeStartChildWidths = null;
      rootResizeNextChildWidths = null;
      suppressResizeCommitMotion = false;
    });
  }

  function getPanelChildFlex(
    child: PanelLayoutNode,
    index: number,
    resizeSizes = node.type === 'split' ? node.sizes : [],
  ): string {
    if (node.type !== 'split') return '';
    if (rootResizeStartChildWidths !== null && rootResizeNextChildWidths !== null) {
      const pinnedWidth =
        rootResizeNextChildWidths[index] ?? rootResizeStartChildWidths[index] ?? 0;
      return `0 0 ${pinnedWidth}px`;
    }
    if (nodePath.length === 0 && node.direction === 'horizontal' && rootCanvasResizeDelta !== 0) {
      const previousReferenceSize = Math.max(0, (panelReferenceSize ?? 0) - rootCanvasResizeDelta);
      const previousWidth = previousReferenceSize * ((node.sizes[index] ?? 0) / 100);
      const pinnedWidth =
        index === node.children.length - 1
          ? Math.max(1, previousWidth + rootCanvasResizeDelta)
          : previousWidth;
      return `0 0 ${pinnedWidth}px`;
    }
    const hiddenByZoom = isPanelHiddenByZoom(child);
    if (zoomedPanelId && containsPanel(child, zoomedPanelId)) return '1 1 100%';
    if (hiddenByZoom) return '0 0 0%';
    const dominantWidth = getDominantPanelChildWidth(
      node,
      index,
      dominantPanelId,
      panelReferenceSize,
    );
    if (dominantWidth !== null) return `0 0 ${dominantWidth}px`;
    if (
      nodePath.length === 0 &&
      node.direction === 'horizontal' &&
      rootHorizontalPanelWidths?.length === node.children.length
    ) {
      return `0 0 ${rootHorizontalPanelWidths[index]}px`;
    }
    return getPanelFlexValue(
      resizeSizes[index] ?? node.sizes[index],
      panelReferenceSize,
      nodePath.length === 0 && node.children.length === 1 ? retainedRootPanelWidth : null,
    );
  }

  function applyLiveResizeSizes(resizeSizes: number[]) {
    if (node.type !== 'split') return;
    resizePanelElements.forEach((panelElement, index) => {
      const child = node.children[index];
      if (!child) return;
      const flex = getPanelChildFlex(child, index, resizeSizes);
      if (panelElement.style.flex !== flex) panelElement.style.flex = flex;
    });
  }

  function measurePanelReferenceSize() {
    if (node.type !== 'split' || !containerRef) return;

    // Derive the gutter total from the node structure rather than the DOM:
    // when a close collapses the split, exiting gutter wrappers are still in
    // the DOM mid-outro (a leaving cross-axis gutter can measure at full
    // container size), which would corrupt the reference size until an
    // unrelated resize re-measures — leaving the surviving panel near zero.
    const gutterCount = zoomedPanelId ? 0 : Math.max(0, node.children.length - 1);
    const gutterSize = gutterCount * PANEL_SPLIT_GUTTER_WIDTH;
    const rootViewport = containerRef.closest<HTMLElement>('[data-testid="panel-workspace-inset"]');
    const resizeTarget = nodePath.length === 0 ? rootViewport : containerRef.parentElement;
    // Measure the content box: split children live inside it, so a padded
    // resize target's clientWidth/clientHeight would oversize the stack.
    const availableSize =
      node.direction === 'horizontal'
        ? nodePath.length === 0 && rootPanelReferenceSize !== null
          ? rootPanelReferenceSize
          : resizeTarget
            ? getElementContentBoxSize(resizeTarget, 'horizontal')
            : containerRef.clientWidth
        : resizeTarget
          ? getElementContentBoxSize(resizeTarget, 'vertical')
          : containerRef.clientHeight;

    panelReferenceSize = getPanelReferenceSize(availableSize, gutterSize);
    if (nodePath.length === 0 && node.direction === 'horizontal') {
      onRootReferenceSizeChange?.(panelReferenceSize);
    }
  }

  $effect(() => {
    if (!effectiveActive || node.type !== 'split' || !containerRef) return;

    const observedElement =
      nodePath.length === 0
        ? containerRef.closest<HTMLElement>('[data-testid="panel-workspace-inset"]')
        : containerRef.parentElement;
    measurePanelReferenceSize();
    if (!observedElement) return;

    const observer = new ResizeObserver(measurePanelReferenceSize);
    observer.observe(observedElement);
    return () => observer.disconnect();
  });

  const resizesRootDivider = $derived(
    node.type === 'split' &&
      node.direction === 'horizontal' &&
      nodePath.length === 0 &&
      !!onResizeRootDivider,
  );
  let rootResizeStartChildWidths: number[] | null = null;
  let rootResizeNextChildWidths: number[] | null = null;
  let rootResizeRequestedDelta = 0;
  let rootResizeInlineScale = 1;
  let resizeReferenceSize = 1;
  let resizePanelElements: HTMLElement[] = [];

  function handleResize(index: number, delta: number) {
    if (node.type !== 'split' || !containerRef) return;

    if (resizesRootDivider && rootResizeStartChildWidths !== null) {
      rootResizeRequestedDelta += delta / rootResizeInlineScale;
      const resized = resizePanelWidthsAtDivider(
        rootResizeStartChildWidths,
        index,
        rootResizeRequestedDelta,
      );
      rootResizeNextChildWidths = resized.panelWidths;
      applyLiveRootResizeChildWidths(resized.panelWidths);
      return;
    }

    const deltaPercent = (delta / resizeReferenceSize) * 100;

    const newSizes = resizeAdjacentPanels(liveResizeSizes ?? node.sizes, index, deltaPercent);
    liveResizeSizes = newSizes;
    applyLiveResizeSizes(newSizes);
  }

  function applyLiveRootResizeChildWidths(widths: readonly number[]) {
    if (node.type !== 'split') return;
    resizePanelElements.forEach((panelElement, index) => {
      const flex = `0 0 ${widths[index] ?? 0}px`;
      if (panelElement.style.flex !== flex) panelElement.style.flex = flex;
    });
  }

  function measureRootResizeChildWidths(): number[] | null {
    if (
      node.type !== 'split' ||
      !resizesRootDivider ||
      !containerRef ||
      rootResizeInlineScale <= 0
    ) {
      return null;
    }
    const widths = resizePanelElements.map(
      (element) => element.getBoundingClientRect().width / rootResizeInlineScale,
    );
    return widths.length === node.children.length && widths.every((width) => width > 0)
      ? widths
      : null;
  }

  function handleResizeStart() {
    if (resizeCommitMotionFrame !== null) cancelAnimationFrame(resizeCommitMotionFrame);
    resizeCommitMotionFrame = null;
    suppressResizeCommitMotion = false;
    resizePanelElements = containerRef
      ? Array.from(containerRef.querySelectorAll<HTMLElement>(':scope > .panel-split-child'))
      : [];
    resizeReferenceSize = Math.max(
      1,
      panelReferenceSize ??
        (node.type === 'split' && containerRef
          ? node.direction === 'horizontal'
            ? containerRef.offsetWidth
            : containerRef.offsetHeight
          : 1),
    );
    const renderedContainerWidth = containerRef?.getBoundingClientRect().width ?? 0;
    const layoutContainerWidth = containerRef?.offsetWidth ?? 0;
    rootResizeInlineScale =
      resizesRootDivider &&
      renderedContainerWidth > 0 &&
      layoutContainerWidth > 0 &&
      Math.abs(renderedContainerWidth - layoutContainerWidth) > 1
        ? renderedContainerWidth / layoutContainerWidth
        : 1;
    rootResizeStartChildWidths = measureRootResizeChildWidths();
    rootResizeNextChildWidths = rootResizeStartChildWidths ? [...rootResizeStartChildWidths] : null;
    rootResizeRequestedDelta = 0;
    liveResizeSizes = node.type === 'split' ? [...node.sizes] : null;
    isResizing = true;
  }

  function handleResizeEnd() {
    const committedSizes = liveResizeSizes;
    const previousPanelWidths = rootResizeStartChildWidths;
    // Preview pixels are authoritative: the sizing helper owns minimums and
    // inline scaling already maps visual zoom back to layout coordinates.
    const nextPanelWidths = rootResizeNextChildWidths;
    const wasRootResize = resizesRootDivider && previousPanelWidths !== null;
    suppressMotionThroughResizeCommit();
    if (
      wasRootResize &&
      nextPanelWidths !== null &&
      nextPanelWidths.some((width, index) => width !== previousPanelWidths[index])
    ) {
      onResizeRootDivider?.(previousPanelWidths, nextPanelWidths);
    }
    liveResizeSizes = null;
    isResizing = false;
    rootResizeRequestedDelta = 0;
    rootResizeInlineScale = 1;
    resizeReferenceSize = 1;
    resizePanelElements = [];
    if (wasRootResize) return;
    if (!committedSizes) return;
    onUpdateSizes?.(nodePath, committedSizes);
  }

  // Corner resize handling - for resizing in both directions at once

  type CornerTarget = { childIndex: number; childHandleIndex: number };
  type CornerPosition = { position: number; targets: CornerTarget[] };

  /**
   * Get corner positions for a split handle at index i.
   * Returns positions (as percentages) where corners should appear along the handle.
   * A corner appears where a perpendicular child split's handle would intersect.
   * For 4-way intersections (both adjacent children have handles at same position),
   * the targets array will contain both children.
   *
   * This also looks through nested same-direction splits to find perpendicular splits
   * that should have corners visible at this level.
   */
  function getCornerPositions(handleIndex: number): CornerPosition[] {
    if (node.type !== 'split') return [];

    const POSITION_THRESHOLD = 2; // positions within 2% are considered the same
    const cornerMap = new Map<number, CornerTarget[]>();
    const perpendicularDirection = node.direction === 'horizontal' ? 'vertical' : 'horizontal';

    // Helper to add a corner, merging with existing if positions are close
    function addCorner(position: number, target: CornerTarget) {
      // Find existing corner within threshold
      for (const [existingPos, targets] of cornerMap) {
        if (Math.abs(existingPos - position) < POSITION_THRESHOLD) {
          targets.push(target);
          return;
        }
      }
      cornerMap.set(position, [target]);
    }

    // Type for split nodes
    type SplitNode = Extract<PanelLayoutNode, { type: 'split' }>;

    /**
     * Collect all handle positions from a perpendicular split, including handles
     * from nested same-direction children. Returns positions as percentages of the
     * total perpendicular split area.
     *
     * For example, if a horizontal split has children at [25%, 75%] and the second
     * child is also a horizontal split with [50%, 50%], we return:
     * - 25% (handle between child 0 and child 1)
     * - 25% + 75% * 50% = 62.5% (handle inside nested split)
     */
    function collectHandlePositions(
      splitNode: SplitNode,
      startOffset: number = 0,
      totalSize: number = 100,
    ): number[] {
      const positions: number[] = [];

      let accumulatedSize = 0;
      for (let i = 0; i < splitNode.children.length; i++) {
        const childSize = splitNode.sizes[i];
        const childStart = startOffset + (accumulatedSize / 100) * totalSize;
        const childTotalSize = (childSize / 100) * totalSize;

        // If there's a handle after this child (not the last child)
        if (i < splitNode.children.length - 1) {
          const handlePosition = startOffset + ((accumulatedSize + childSize) / 100) * totalSize;
          positions.push(handlePosition);
        }

        // If this child is a same-direction split, recurse into it
        const child = splitNode.children[i];
        if (child.type === 'split' && child.direction === splitNode.direction) {
          const nestedPositions = collectHandlePositions(child, childStart, childTotalSize);
          positions.push(...nestedPositions);
        }

        accumulatedSize += childSize;
      }

      return positions;
    }

    /**
     * Find perpendicular split in a child, looking through same-direction nested splits.
     * For childBefore (above/left of handle), we look at the LAST child of same-direction splits.
     * For childAfter (below/right of handle), we look at the FIRST child of same-direction splits.
     */
    function findPerpendicularSplit(
      child: PanelLayoutNode | undefined,
      lookAtFirst: boolean, // true = look at first child, false = look at last child
    ): SplitNode | null {
      if (!child) return null;
      if (child.type !== 'split') return null;

      // If this is a perpendicular split, return it
      if (child.direction === perpendicularDirection) {
        return child;
      }

      // Same direction split - look through it
      const nextChild = lookAtFirst ? child.children[0] : child.children[child.children.length - 1];

      return findPerpendicularSplit(nextChild, lookAtFirst);
    }

    // Check the child before the handle (at handleIndex)
    const childBefore = node.children[handleIndex];
    const perpSplitBefore = findPerpendicularSplit(childBefore, false);
    if (perpSplitBefore) {
      const handlePositions = collectHandlePositions(perpSplitBefore);
      for (const position of handlePositions) {
        addCorner(position, { childIndex: handleIndex, childHandleIndex: 0 });
      }
    }

    // Check the child after the handle (at handleIndex + 1)
    const childAfter = node.children[handleIndex + 1];
    const perpSplitAfter = findPerpendicularSplit(childAfter, true);
    if (perpSplitAfter) {
      const handlePositions = collectHandlePositions(perpSplitAfter);
      for (const position of handlePositions) {
        addCorner(position, { childIndex: handleIndex + 1, childHandleIndex: 0 });
      }
    }

    return Array.from(cornerMap.entries()).map(([position, targets]) => ({ position, targets }));
  }

  /**
   * Handle corner resize - resize the main split and all child splits at this corner.
   * For 4-way intersections, this resizes both adjacent child splits.
   */
  function handleCornerResize(
    handleIndex: number,
    targets: CornerTarget[],
    deltaX: number,
    deltaY: number,
  ) {
    if (node.type !== 'split' || !containerRef) return;

    // Determine which delta applies to which direction
    const mainDelta = node.direction === 'horizontal' ? deltaX : deltaY;
    const childDelta = node.direction === 'horizontal' ? deltaY : deltaX;

    // Resize the main split
    if (mainDelta !== 0) {
      handleResize(handleIndex, mainDelta);
    }

    // Resize all child splits at this corner
    if (childDelta !== 0) {
      for (const { childIndex, childHandleIndex } of targets) {
        const childNode = node.children[childIndex];
        if (childNode?.type === 'split') {
          // The child's container size in its layout direction
          const childContainerSize =
            childNode.direction === 'horizontal'
              ? containerRef.offsetWidth
              : containerRef.offsetHeight;
          const deltaPercent = (childDelta / childContainerSize) * 100;

          const childPath = [...nodePath, childIndex];
          const childSizes = resizeAdjacentPanels(childNode.sizes, childHandleIndex, deltaPercent);

          onUpdateSizes?.(childPath, childSizes);
        }
      }
    }
  }

  function handleCornerResizeEnd(_handleIndex: number) {
    handleResizeEnd();
  }
</script>

{#if node.type === 'panel'}
  {@const panel = panels[node.panelId]}
  {@const panelIndex = panelOrder.indexOf(node.panelId)}
  {@const left = panels[panelOrder[0]]}
  <div class="h-full w-full min-h-0 min-w-0">
    {#if panel}
      <Panel
        {panel}
        {workspaceId}
        {layoutId}
        active={effectiveActive}
        {availableCanvasWidth}
        canCreateColumn={countHorizontalPanelColumns(layoutRoot) < 4}
        isRightmostPanel={panelOrder.at(-1) === node.panelId}
        isFocused={focusedPanelId === node.panelId}
        showFocusBorder={panelOrder.length > 1 && zoomedPanelId === null}
        isZoomed={zoomedPanelId === node.panelId}
        onFocus={() => onFocusPanel?.(node.panelId)}
        onTabClick={(tabId) => onTabClick?.(node.panelId, tabId)}
        onTabClose={(tabId) => onTabClose?.(node.panelId, tabId)}
        onTabReorder={(fromIndex, toIndex) => onTabReorder?.(node.panelId, fromIndex, toIndex)}
        onCloseOtherTabs={(tabId) => onCloseOtherTabs?.(node.panelId, tabId)}
        onCloseTabsToRight={(tabId) => onCloseTabsToRight?.(node.panelId, tabId)}
        onCloseAllTabs={() => onCloseAllTabs?.(node.panelId)}
        onCloseAllOthersEverywhere={(tabId) => onCloseAllOthersEverywhere?.(node.panelId, tabId)}
        onClosePanel={() => onClosePanel?.(node.panelId)}
        onZoomToggle={() => onZoomToggle?.(node.panelId)}
        onCollapseTool={panelOrder.length === 2 &&
        panelIndex === 1 &&
        !zoomedPanelId &&
        left?.tabs.some((tab) => tab.id === left.activeTabId && tab.type === 'agent') &&
        onFocusPanel &&
        onZoomToggle
          ? () => {
              onFocusPanel?.(left.id);
              onZoomToggle?.(left.id);
            }
          : undefined}
        onTabDrop={(tabId, fromPanelId, zone) =>
          onTabDropToSplit?.(node.panelId, tabId, fromPanelId, zone)}
        onTabMoveToPanel={(tabId, fromPanelId, insertIndex?: number) =>
          onTabMoveToPanel?.(node.panelId, tabId, fromPanelId, insertIndex)}
        {onPaneDropPreview}
        {onPaneDragFinish}
        onMovePaneUp={onMoveActivePaneVertically && resolvePaneVerticalMove(layoutRoot, panel, 'up')
          ? () => onMoveActivePaneVertically(node.panelId, 'up')
          : undefined}
        onMovePaneDown={onMoveActivePaneVertically &&
        resolvePaneVerticalMove(layoutRoot, panel, 'down')
          ? () => onMoveActivePaneVertically(node.panelId, 'down')
          : undefined}
        onMovePaneLeft={onMoveActivePane &&
        resolvePaneColumnMove(panelOrder, panel, 'prev', layoutRoot)
          ? () => onMoveActivePane(node.panelId, 'prev')
          : undefined}
        onMovePaneRight={onMoveActivePane &&
        resolvePaneColumnMove(panelOrder, panel, 'next', layoutRoot)
          ? () => onMoveActivePane(node.panelId, 'next')
          : undefined}
        onMoveLeft={panelIndex > 0
          ? () => onPanelMove?.(node.panelId, panelOrder[panelIndex - 1], 'before')
          : undefined}
        onMoveRight={panelIndex >= 0 && panelIndex < panelOrder.length - 1
          ? () => onPanelMove?.(node.panelId, panelOrder[panelIndex + 1], 'after')
          : undefined}
        {onTabRename}
        {onCreateAgent}
        {onCreateAgentWithSpecialist}
        {onCreateNote}
        {onCreateTerminal}
        {onOpenBrowser}
        {contained}
        onSplitHorizontal={countHorizontalPanelColumns(layoutRoot) < 4
          ? () => onSplitPanel?.(node.panelId, 'horizontal')
          : undefined}
      />
    {:else}
      <div class="h-full w-full bg-background text-foreground" data-missing-panel-surface></div>
    {/if}
  </div>
{:else if node.type === 'split'}
  <div
    bind:this={containerRef}
    class:bench-overlay-host={narrowTools}
    class={cn(
      'panel-split-container flex h-full w-full',
      contained && 'contained',
      node.direction,
      node.direction === 'vertical' && 'flex-col',
    )}
  >
    {#each getSplitLayoutItems() as item (item.key)}
      <div
        class={item.type === 'panel'
          ? 'panel-split-child'
          : cn('panel-split-handle-wrapper relative', node.direction)}
        data-bench-tool-overlay={toolVisible && item.index === 1 ? true : undefined}
        inert={toolVisible && item.index === 0}
        class:hidden={item.type === 'panel' &&
          (isPanelHiddenByZoom(item.child) || (narrowTools && !toolVisible && item.index === 1))}
        style:flex={item.type === 'panel' ? getPanelChildFlex(item.child, item.index) : undefined}
        data-split-gutter={item.type === 'gutter' ? node.direction : undefined}
        animate:translatePanel={{ enabled: layoutMotionEnabled, tier: 'moderate' }}
        in:resizePanelChild={{
          axis: node.direction === 'horizontal' ? 'x' : 'y',
          enabled: layoutMotionEnabled,
          tier: 'moderate',
        }}
        out:resizePanelChild={{
          axis: node.direction === 'horizontal' ? 'x' : 'y',
          enabled: layoutMotionEnabled,
          tier: 'moderate',
        }}
      >
        {#if item.type === 'panel'}
          <!-- Pixel bases resolve percentages against the mode-aware canvas width;
               explicit root-handle resizing owns intrinsic overflow. -->
          <PanelContainer
            node={item.child}
            {layoutRoot}
            {panels}
            {panelOrder}
            {focusedPanelId}
            {workspaceId}
            {layoutId}
            active={effectiveActive && (!narrowTools || (item.index === 1) === toolVisible)}
            {availableCanvasWidth}
            {contained}
            {suppressLayoutMotion}
            nodePath={[...nodePath, item.index]}
            zoomedPanelId={narrowTools && !toolVisible ? panelOrder[0] : zoomedPanelId}
            {dominantPanelId}
            {onFocusPanel}
            {onTabClick}
            {onTabClose}
            {onTabReorder}
            {onCloseOtherTabs}
            {onCloseTabsToRight}
            {onCloseAllTabs}
            {onCloseAllOthersEverywhere}
            {onSplitPanel}
            {onClosePanel}
            onZoomToggle={narrowTools && onFocusPanel
              ? toolVisible
                ? (id) => {
                    if (id === panelOrder[1]) onZoomToggle?.(id);
                  }
                : () => onFocusPanel?.(panelOrder[1])
              : onZoomToggle}
            {onUpdateSizes}
            {onResizeRootDivider}
            {onTabDropToSplit}
            {onTabMoveToPanel}
            {onPaneDropPreview}
            {onPaneDragFinish}
            {onMoveActivePane}
            {onMoveActivePaneVertically}
            {onPanelMove}
            {onTabDropToSplitHandle}
            {onTabRename}
            {onCreateAgent}
            {onCreateAgentWithSpecialist}
            {onCreateNote}
            {onCreateTerminal}
            {onOpenBrowser}
          />
        {:else}
          <!-- i18n-ignore (scanner false positive on the < comparison) -->
          {#if effectiveActive}
            <PanelSplitHandle
              direction={node.direction}
              {nodePath}
              handleIndex={item.index}
              onResizeStart={handleResizeStart}
              onResize={(delta) => handleResize(item.index, delta)}
              onResizeEnd={handleResizeEnd}
              onTabDropToHandle={onTabDropToSplitHandle}
            />
            <!-- Corner handles at intersection points -->
            {#each getCornerPositions(item.index) as corner (corner.position)}
              <PanelCornerHandle
                onResizeStart={handleResizeStart}
                onResize={(deltaX, deltaY) =>
                  handleCornerResize(item.index, corner.targets, deltaX, deltaY)}
                onResizeEnd={() => handleCornerResizeEnd(item.index)}
                style={node.direction === 'horizontal'
                  ? `top: ${corner.position}%; left: 50%;`
                  : `left: ${corner.position}%; top: 50%;`}
              />
            {/each}
          {/if}
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .panel-split-container {
    /* The canvas alone owns horizontal overflow. Split containers never add a
       second implicit content-width constraint. */
    min-width: 0;
    min-height: 0;
    gap: 0;
  }

  .panel-split-child {
    min-width: 0;
    min-height: 0;
  }

  :global(body.panel-resizing) .panel-split-child,
  :global(body.panel-resizing) .panel-split-handle-wrapper {
    animation: none !important;
    transition: none !important;
  }

  .bench-overlay-host {
    position: relative;
    isolation: isolate;
  }

  .bench-overlay-host > .panel-split-child {
    position: absolute;
    z-index: 0;
    inset: 0;
  }

  .bench-overlay-host > [data-bench-tool-overlay] {
    inset-inline-start: min(var(--space-4), 4%);
    z-index: 1;
    background: var(--color-sidebar);
    box-shadow: var(--surface-shadow-4);
  }

  .panel-split-container.contained {
    min-width: 0;
  }

  .panel-split-handle-wrapper {
    position: relative;
    display: flex;
    flex-shrink: 0;
    /* Stretch to fill cross-axis so corner handles can position with percentages */
    align-self: stretch;
  }

  /* The centered 16px resize target uses negative margins to occupy an exact 8px gutter. */
  .panel-split-handle-wrapper.horizontal {
    width: var(--space-2);
  }

  .panel-split-handle-wrapper.vertical {
    height: var(--space-2);
  }
</style>
