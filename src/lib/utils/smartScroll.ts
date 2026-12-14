/**
 * Smart scroll behavior for chat interfaces.
 * Based on Vercel AI Chatbot's use-scroll-to-bottom hook.
 *
 * Key behaviors:
 * - Auto-scrolls to bottom when content/size changes (if following)
 * - Stops auto-scroll when user scrolls UP (wheel, touch, keyboard)
 * - Resumes when user scrolls DOWN to the bottom
 * - Uses RAF for smooth scrolling during streaming
 *
 * Follow policy changes only from consumer intent or user input. Layout and
 * programmatic scroll events report geometry but never detach or re-lock it.
 */

import { isFocusInEditableElement } from './keyboardShortcuts';

export interface FollowBottomOptions {
  /** Detach all listeners and observers while the owning surface is inactive. */
  enabled?: boolean;
  /** Whether to follow (auto-scroll) - reactive */
  follow: boolean;
  /**
   * Whether user downward scroll or End may re-lock bottom follow (default: true).
   * Pass false while a detached historical window is rendered so reaching its
   * bottom does not transiently re-lock onto the unloaded gap.
   */
  canAutoFollow?: boolean;
  /**
   * Distance in pixels from bottom reported as `isAtBottom` (default: 100).
   * User input re-locks follow only at the true bottom, never inside this band.
   */
  threshold?: number;
  /** Callback when follow state changes due to user interaction */
  onFollowChange?: (follow: boolean) => void;
  /**
   * Reports live geometry for controls outside the scroll container.
   *
   * While following, this can fire synchronously inside ResizeObserver
   * delivery (see handleResizeDelivery), so it must stay layout-cheap:
   * reads of already-clean geometry and state writes are fine, but dirtying
   * style and then reading geometry here would force layout mid-broadcast.
   */
  onScrollStateChange?: (state: FollowBottomState) => void;
  /** Keep the native anchor active without contributing layout height. */
  layoutNeutralBottomAnchor?: boolean;
}

export interface FollowBottomState {
  distanceFromBottom: number;
  isAtBottom: boolean;
  isFollowing: boolean;
}

interface BottomFollower {
  followAndScroll: () => void;
  isFollowing: () => boolean;
  isNativeScrollAnchoringActive: () => boolean;
  hasActiveMutation: () => boolean;
  beforeMutation: (
    element: HTMLElement,
    options: FollowBottomMutationOptions,
  ) => FollowBottomMutation;
}

interface MutationLease {
  element: HTMLElement;
  expiresAt: number;
}

interface ScrollGeometry {
  maximum: number;
  scrollTop: number;
  /** The read before this one, when this geometry came from a fresh read. */
  previous?: { maximum: number; scrollTop: number };
}

export interface FollowBottomMutation {
  request: () => void;
  settle: () => void;
}

export interface FollowBottomMutationOptions {
  /**
   * Upper bound on the lease lifetime, in milliseconds from acquisition. A
   * lease whose terminal `settle()` never arrives (an aborted transition, a
   * throttled tick loop) releases itself once this elapses, so a missed
   * release can only ever delay the follower's settle and the hydration hold
   * by a bounded time.
   */
  maxHoldMs?: number;
}

const inertFollowBottomMutation: FollowBottomMutation = {
  request() {},
  settle() {},
};

const bottomFollowers = new WeakMap<HTMLElement, BottomFollower>();
const FOLLOW_BOTTOM_STABLE_FRAMES = 2;
const FOLLOW_BOTTOM_MUTATION_MAX_HOLD_MS = 2000;
// Absorbs fractional scrollTop under zoom; anything farther is a reader's chosen position.
const RESUME_FOLLOW_TOLERANCE_PX = 2;
const DOWNWARD_INTENT_WINDOW_MS = 1000;
// Touch momentum keeps scrolling after the finger lifts; scrollend still ends it early.
const DOWNWARD_TOUCH_INTENT_WINDOW_MS = 3000;

/**
 * Svelte action that follows the bottom of a scrollable container.
 *
 * The consumer owns the follow policy. Mutation and resize observers capture
 * that policy before they run and keep a followed viewport at the exact
 * maximum until the observed layout is stable. Enabling follow also snaps immediately.
 */
export function followBottom(container: HTMLElement, options: FollowBottomOptions) {
  let enabled = options.enabled ?? true;
  let isFollowing = options.follow;
  let canAutoFollow = options.canAutoFollow ?? true;
  let onFollowChange = options.onFollowChange;
  let onScrollStateChange = options.onScrollStateChange;
  let threshold = options.threshold ?? 100;
  let touchMovedDown = false;
  let lastRead: { maximum: number; scrollTop: number } | null = null;
  let lastReportedState: FollowBottomState | null = null;

  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let settleFrame: number | null = null;
  let reactivationFrame: number | null = null;
  let layoutReportFrame: number | null = null;
  let layoutFrame: number | null = null;
  let stableFrames = 0;
  let previousMaximum: number | null = null;
  let destroyed = false;
  // Whether native scroll anchoring on the container (via the follower's
  // bottom anchor) carries a followed viewport through a leased motion's
  // per-frame growth until the post-layout resize delivery snaps exactly.
  // Read from the container's computed `overflow-anchor` once per attach
  // (primed by the reactivation frame, so lease ticks normally never read).
  let nativeAnchorCarriesPin: boolean | null = null;
  const activeLeases = new Set<MutationLease>();
  const mutationElements = new Map<HTMLElement, number>();
  const persistentResizeElements = new WeakSet<HTMLElement>();
  const originalOverflowAnchors = new Map<HTMLElement, string>();
  const nativeBottomAnchor = document.createElement('div');
  nativeBottomAnchor.dataset.followBottomAnchor = '';
  nativeBottomAnchor.setAttribute('aria-hidden', 'true');
  // Zero-sized elements are rejected as scroll-anchor candidates by both
  // Chromium and Gecko (w3c/csswg-drafts#3483), so the layout-neutral form
  // keeps a 1px box and cancels it with a negative margin instead of
  // collapsing to 0px — net scrollHeight contribution stays zero while the
  // anchor remains eligible to hold a followed viewport pinned. Neutrality
  // holds in flex parents (margins don't collapse) and in block containers
  // via adjacent-margin collapsing — ChatPanel appends the anchor to its
  // block scroll viewport, where the -1px margin collapses with the
  // preceding sibling's bottom margin and the 1px height restores the
  // difference.
  nativeBottomAnchor.style.cssText =
    `height:1px;${options.layoutNeutralBottomAnchor ? 'margin-top:-1px;' : ''}` +
    'overflow-anchor:auto;pointer-events:none;flex:0 0 auto;';

  function excludeNativeAnchor(element: HTMLElement) {
    if (element === nativeBottomAnchor || originalOverflowAnchors.has(element)) return;
    originalOverflowAnchors.set(element, element.style.overflowAnchor);
    element.style.overflowAnchor = 'none';
  }

  function restoreNativeAnchor(element: HTMLElement) {
    const original = originalOverflowAnchors.get(element);
    if (original === undefined) return;
    element.style.overflowAnchor = original;
    originalOverflowAnchors.delete(element);
  }

  function setNativeBottomAnchorActive(active: boolean) {
    if (active) {
      for (const child of container.children) {
        if (child instanceof HTMLElement) excludeNativeAnchor(child);
      }
    } else {
      for (const element of originalOverflowAnchors.keys()) restoreNativeAnchor(element);
    }
    const overflowAnchor = active ? 'auto' : 'none';
    if (nativeBottomAnchor.style.overflowAnchor !== overflowAnchor) {
      nativeBottomAnchor.style.overflowAnchor = overflowAnchor;
    }
    if (!active) nativeBottomAnchor.remove();
    else if (nativeBottomAnchor.parentElement !== container || nativeBottomAnchor.nextSibling) {
      container.append(nativeBottomAnchor);
    }
  }

  function setupNativeBottomAnchor() {
    setNativeBottomAnchorActive(isFollowing);
  }

  function teardownNativeBottomAnchor() {
    nativeBottomAnchor.remove();
    for (const element of originalOverflowAnchors.keys()) restoreNativeAnchor(element);
  }

  function observePersistentResize(element: HTMLElement) {
    persistentResizeElements.add(element);
    resizeObserver?.observe(element);
  }

  function cancelSettle() {
    if (settleFrame !== null) cancelAnimationFrame(settleFrame);
    if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
    settleFrame = null;
    layoutFrame = null;
    stableFrames = 0;
    previousMaximum = null;
  }

  function maximumScrollTop(): number {
    return Math.max(0, container.scrollHeight - container.clientHeight);
  }

  function canNativeAnchorCarryPin(): boolean {
    nativeAnchorCarriesPin ??= getComputedStyle(container).overflowAnchor !== 'none';
    return nativeAnchorCarriesPin;
  }

  function readScrollGeometry(): ScrollGeometry {
    const maximum = maximumScrollTop();
    const scrollTop = container.scrollTop;
    const previous = lastRead ?? undefined;
    lastRead = { maximum, scrollTop };
    const geometry = { maximum, scrollTop, previous };
    gesture.observe(geometry);
    return geometry;
  }

  function setExactBottom(geometry = readScrollGeometry()): ScrollGeometry {
    if (geometry.scrollTop !== geometry.maximum) container.scrollTop = geometry.maximum;
    lastRead = { maximum: geometry.maximum, scrollTop: geometry.maximum };
    return { maximum: geometry.maximum, scrollTop: geometry.maximum };
  }

  function reportState(geometry = readScrollGeometry()) {
    const distance = Math.max(0, geometry.maximum - geometry.scrollTop);
    const isAtBottom = distance <= threshold;
    if (
      lastReportedState?.distanceFromBottom === distance &&
      lastReportedState.isAtBottom === isAtBottom &&
      lastReportedState.isFollowing === isFollowing
    ) {
      return;
    }
    lastReportedState = { distanceFromBottom: distance, isAtBottom, isFollowing };
    onScrollStateChange?.({
      distanceFromBottom: distance,
      isAtBottom,
      isFollowing,
    });
  }

  function setFollowing(value: boolean, notify = true) {
    gesture.cancel();
    if (!enabled) {
      isFollowing = value;
      return;
    }
    const changed = isFollowing !== value;
    if (changed) {
      isFollowing = value;
      setNativeBottomAnchorActive(value);
    }
    if (changed && notify) onFollowChange?.(value);
    if (!value) cancelSettle();
    reportState();
  }

  function releaseLease(lease: MutationLease, scheduleSettle = true): void {
    if (!activeLeases.delete(lease)) return;
    const remainingElementLocks = (mutationElements.get(lease.element) ?? 1) - 1;
    if (remainingElementLocks > 0) mutationElements.set(lease.element, remainingElementLocks);
    else {
      mutationElements.delete(lease.element);
      if (!persistentResizeElements.has(lease.element)) {
        resizeObserver?.unobserve?.(lease.element);
      }
    }
    stableFrames = 0;
    if (scheduleSettle) scheduleBottomSettle();
  }

  /**
   * Leases release from their motion's terminal tick, but Svelte's
   * `transition.stop()` aborts an animation without one and the destroyed
   * effect removes the node — so a lease whose element left the container,
   * or whose bounded lifetime elapsed, is released here instead. Neither
   * check reads geometry (`contains` is a tree walk), so the settle frame and
   * the hold query stay read-free during the motion.
   */
  function releaseStaleLeases(scheduleSettle = true): void {
    if (activeLeases.size === 0) return;
    const now = performance.now();
    for (const lease of activeLeases) {
      if (!container.contains(lease.element) || now >= lease.expiresAt) {
        releaseLease(lease, scheduleSettle);
      }
    }
  }

  function runSettleFrame() {
    settleFrame = null;
    if (destroyed || !enabled || !isFollowing) return;
    // Already inside the settle loop: a stale release must not arm a second one.
    releaseStaleLeases(false);
    if (activeLeases.size > 0) {
      // A leased element is resize-observed, so its per-frame growth arrives
      // post-layout through handleResizeDelivery — the frame's single clean
      // geometry read — while the native bottom anchor carries the pin
      // between layouts. Reading here too would add a pre-layout read every
      // frame (a forced layout whenever the frame's tick already dirtied
      // style); just keep the loop armed until the last lease settles.
      settleFrame = requestAnimationFrame(runSettleFrame);
      return;
    }
    const geometry = setExactBottom();
    const { maximum } = geometry;
    reportState(geometry);
    if (maximum === previousMaximum) stableFrames += 1;
    else {
      stableFrames = 0;
      previousMaximum = maximum;
    }
    if (stableFrames < FOLLOW_BOTTOM_STABLE_FRAMES) {
      settleFrame = requestAnimationFrame(runSettleFrame);
    }
  }

  function scheduleBottomSettle() {
    if (destroyed || !enabled || !isFollowing || settleFrame !== null) return;
    settleFrame = requestAnimationFrame(runSettleFrame);
  }

  function requestBottomSettle(scheduleTail = true) {
    if (destroyed || !enabled || !isFollowing) return;
    const geometry = setExactBottom();
    const { maximum } = geometry;
    reportState(geometry);
    stableFrames = 0;
    previousMaximum = maximum;
    if (scheduleTail) scheduleBottomSettle();
  }

  function scheduleLayoutReport() {
    if (layoutReportFrame !== null) return;
    layoutReportFrame = requestAnimationFrame(() => {
      layoutReportFrame = null;
      if (destroyed || !enabled) return;
      reportState();
    });
  }

  function reconcileLayoutChange() {
    layoutFrame = null;
    if (destroyed || !enabled) return;
    let geometry = readScrollGeometry();
    const correctedBottom = geometry.scrollTop !== geometry.maximum;
    geometry = setExactBottom(geometry);
    if (correctedBottom || geometry.maximum !== previousMaximum || activeLeases.size > 0) {
      stableFrames = 0;
      previousMaximum = geometry.maximum;
      scheduleBottomSettle();
    }
    reportState(geometry);
  }

  function handleLayoutChange() {
    // Mutation callbacks fire as microtasks on a dirty tree — e.g. when a
    // retained surface is revealed — where a synchronous
    // scrollHeight/clientHeight read forces layout. Defer all layout reads
    // to a single coalesced animation frame (still pre-paint); the native
    // bottom anchor keeps a followed viewport pinned until the settle frame
    // snaps exactly.
    if (destroyed || !enabled) return;
    if (isFollowing) {
      if (settleFrame !== null || layoutFrame !== null) return;
      layoutFrame = requestAnimationFrame(reconcileLayoutChange);
      return;
    }
    scheduleLayoutReport();
  }

  function handleResizeDelivery() {
    // ResizeObserver delivers after layout, pre-paint, on a clean tree, so
    // geometry reads here are cheap. Snap synchronously while following:
    // deferring to a rAF (which runs in the NEXT frame from an RO callback)
    // would paint one stale-scrollTop frame per resize burst — the footer
    // utility bar flicker under rapid streaming. ("Clean" is per broadcast
    // depth: an earlier ResizeObserver in the same broadcast that dirties
    // style forces one bounded re-layout here; the settle tail corrects any
    // residue.)
    if (destroyed || !enabled) return;
    if (isFollowing) {
      requestBottomSettle(layoutFrame === null);
      return;
    }
    scheduleLayoutReport();
  }

  const follower: BottomFollower = {
    followAndScroll() {
      setFollowing(true);
      requestBottomSettle();
    },
    isFollowing: () => isFollowing,
    isNativeScrollAnchoringActive: () =>
      !isFollowing && getComputedStyle(container).overflowAnchor !== 'none',
    hasActiveMutation: () => {
      // A lease acquired while following stays owned through wheel-up,
      // PageUp/Home or a consumer `follow: false` (so a later re-follow keeps
      // its pin), but an unfollowed viewport is not being swept by a bottom
      // pin, so it must not hold hydration.
      if (!isFollowing) return false;
      releaseStaleLeases();
      return activeLeases.size > 0;
    },
    beforeMutation(element, mutationOptions) {
      // The lease avoids reading geometry itself: acquisition, request() and
      // settle() are called from Svelte flushes and transition ticks that
      // have just dirtied style, where a scrollHeight/clientHeight read
      // forces layout. They only arm the settle loop; the pin comes from the
      // element's resize delivery (post-layout) and the tail frames, while
      // native anchoring holds the viewport in between. A container that
      // opts out of native anchoring (`overflow-anchor: none`) has no such
      // carrier — any rAF callback ordered after the transition tick would
      // read the grown content against the previous frame's scrollTop until
      // resize delivery — so there request() pins synchronously instead. The
      // same holds for settle(): the terminal tick restores the natural box
      // in the step that releases the lease, and releasing also ends the
      // element's resize observation, so nothing else pins before the next
      // frame.
      if (destroyed || !enabled || !isFollowing) return inertFollowBottomMutation;
      const lease: MutationLease = {
        element,
        expiresAt:
          performance.now() + (mutationOptions.maxHoldMs ?? FOLLOW_BOTTOM_MUTATION_MAX_HOLD_MS),
      };
      activeLeases.add(lease);
      const elementLocks = mutationElements.get(element) ?? 0;
      mutationElements.set(element, elementLocks + 1);
      if (elementLocks === 0 && !persistentResizeElements.has(element)) {
        resizeObserver?.observe(element);
      }
      stableFrames = 0;
      scheduleBottomSettle();
      return {
        request() {
          if (!activeLeases.has(lease) || destroyed) return;
          if (canNativeAnchorCarryPin()) scheduleBottomSettle();
          else requestBottomSettle();
        },
        settle() {
          if (destroyed || !activeLeases.has(lease)) return;
          if (canNativeAnchorCarryPin()) {
            releaseLease(lease);
            return;
          }
          releaseLease(lease, false);
          requestBottomSettle();
        },
      };
    },
  };

  /**
   * The single owner of user-driven re-lock. Input handlers start, move, land
   * or cancel a gesture, and every re-lock goes through `relockIfReached`, so
   * the scroll event, the frame check, scrollend and a scrollbar release all
   * apply one rule. Layout and programmatic scrolls never start a gesture.
   */
  function createGestureTracker() {
    // A downward wheel, key or touch whose scroll may still land on the bottom.
    let downward: { wheel?: WheelEvent; expiresAt: number } | null = null;
    // A held scrollbar thumb, measured against an unchanged bottom.
    let drag: { maximum: number; distance: number; movedTowardBottom: boolean } | null = null;
    let landFrame: number | null = null;
    let landFrameWheel: WheelEvent | undefined;

    function isLive(wheel?: WheelEvent): boolean {
      if (!downward) return false;
      if (wheel && downward.wheel !== wheel) return false;
      return !downward.wheel?.defaultPrevented && performance.now() < downward.expiresAt;
    }

    function hasReachedBottom(geometry: ScrollGeometry, landingDownward: boolean): boolean {
      if (geometry.maximum - geometry.scrollTop <= RESUME_FOLLOW_TOLERANCE_PX) return true;
      // A downward gesture clamps at the bottom it scrolled against. Streamed
      // output can grow the transcript before this read, so the bottom from
      // the previous read also counts — but only for a gesture that is landing.
      const previous = geometry.previous;
      return (
        landingDownward &&
        previous !== undefined &&
        previous.maximum < geometry.maximum &&
        previous.maximum - geometry.scrollTop <= RESUME_FOLLOW_TOLERANCE_PX
      );
    }

    function relockIfReached(geometry: ScrollGeometry, landingDownward: boolean): boolean {
      if (!canAutoFollow || !hasReachedBottom(geometry, landingDownward)) return false;
      follower.followAndScroll();
      return true;
    }

    function landDownward(wheel?: WheelEvent): boolean {
      // The read can end the gesture (see `observe`), so check it after.
      const geometry = readScrollGeometry();
      return isLive(wheel) && relockIfReached(geometry, true);
    }

    function landNextFrame(wheel?: WheelEvent) {
      landFrameWheel = wheel;
      if (landFrame !== null) return;
      landFrame = requestAnimationFrame(() => {
        landFrame = null;
        const wheel = landFrameWheel;
        landFrameWheel = undefined;
        if (destroyed || !enabled || !isLive(wheel)) return;
        if (!landDownward(wheel)) reportState();
      });
    }

    function moveDrag(current: NonNullable<typeof drag>, geometry: ScrollGeometry): boolean {
      const distance = Math.max(0, geometry.maximum - geometry.scrollTop);
      if (geometry.maximum !== current.maximum) {
        current.maximum = geometry.maximum;
        current.distance = distance;
        current.movedTowardBottom = false;
        return false;
      }
      const distanceDelta = distance - current.distance;
      current.distance = distance;
      if (distanceDelta > 0) {
        current.movedTowardBottom = false;
        setFollowing(false);
        return true;
      }
      if (distanceDelta === 0) return false;
      current.movedTowardBottom = true;
      return relockIfReached(geometry, false);
    }

    function moveDownward(geometry: ScrollGeometry): boolean {
      if (isFollowing || !downward) return false;
      const previous = geometry.previous;
      if (previous && geometry.scrollTop < previous.scrollTop) {
        // A downward gesture never moves up: this is a layout clamp, and the
        // gesture's later landing checks must not treat it as arriving.
        downward = null;
        return false;
      }
      // Re-lock as the gesture lands, before streamed growth can move the
      // bottom away ahead of the gesture's frame check.
      const movedDown = !previous || geometry.scrollTop > previous.scrollTop;
      return movedDown && isLive() && relockIfReached(geometry, true);
    }

    return {
      isDragging: () => drag !== null,
      /**
       * Bounds the gesture so an abandoned one (a descendant consuming the
       * wheel without moving) cannot lend its intent to a later unrelated
       * scroll. Repeated input refreshes the window for an ongoing gesture.
       */
      start(input: 'wheel' | 'keyboard' | 'touch', wheel?: WheelEvent) {
        const windowMs =
          input === 'touch' ? DOWNWARD_TOUCH_INTENT_WINDOW_MS : DOWNWARD_INTENT_WINDOW_MS;
        downward = { wheel, expiresAt: performance.now() + windowMs };
      },
      grab(onScrollbar: boolean) {
        downward = null;
        if (!onScrollbar) {
          drag = null;
          return;
        }
        const maximum = maximumScrollTop();
        drag = {
          maximum,
          distance: Math.max(0, maximum - container.scrollTop),
          movedTowardBottom: false,
        };
      },
      /** Applies a scroll event; true when it changed the follow state (already reported). */
      move(geometry: ScrollGeometry): boolean {
        return drag ? moveDrag(drag, geometry) : moveDownward(geometry);
      },
      /**
       * `frame` checks on the next animation frame, since the native scroll
       * lands after its input event. `scrollend` consumes the gesture even
       * when it stopped above the bottom. `release` ends a scrollbar drag.
       */
      land(source: 'frame' | 'scrollend' | 'release', wheel?: WheelEvent) {
        if (source === 'frame') {
          landNextFrame(wheel);
          return;
        }
        if (source === 'scrollend') {
          if (isLive()) landDownward();
          downward = null;
          return;
        }
        if (!drag) return;
        const { movedTowardBottom } = drag;
        drag = null;
        if (!(movedTowardBottom && relockIfReached(readScrollGeometry(), false))) reportState();
      },
      /**
       * Every geometry read passes through here. A read that finds the bottom
       * moved up with the reader on it cannot tell arrival from a collapse
       * that clamped the reader there (browsers merge both into one scroll
       * event), so it ends a downward gesture. A reader who did arrive
       * scrolls again or presses End.
       */
      observe(geometry: ScrollGeometry) {
        const previous = geometry.previous;
        if (
          downward &&
          previous !== undefined &&
          geometry.maximum < previous.maximum &&
          geometry.maximum - geometry.scrollTop <= RESUME_FOLLOW_TOLERANCE_PX
        )
          downward = null;
      },
      cancel() {
        downward = null;
      },
      /** An explicit request for the bottom (End) re-locks without a landing check. */
      requestBottom() {
        follower.followAndScroll();
      },
      reset() {
        downward = null;
        drag = null;
        landFrameWheel = undefined;
        if (landFrame !== null) cancelAnimationFrame(landFrame);
        landFrame = null;
      },
    };
  }

  const gesture = createGestureTracker();

  // Handle wheel events - user is scrolling with mouse/trackpad
  function handleWheel(e: WheelEvent) {
    if (e.deltaY < 0) {
      setFollowing(false);
    } else if (e.deltaY > 0) {
      gesture.start('wheel', e);
      gesture.land('frame', e);
    }
  }

  function handleScrollEnd(event: Event) {
    // A descendant's scroll ending still ends the gesture, but cannot re-lock.
    if (event.target === container) gesture.land('scrollend');
    else gesture.cancel();
  }

  // Handle touch events - user is scrolling on touch device
  let touchStartY = 0;
  function handleTouchStart(e: TouchEvent) {
    gesture.cancel();
    touchMovedDown = false;
    touchStartY = e.touches[0]?.clientY ?? 0;
  }

  function handleTouchMove(e: TouchEvent) {
    const touchY = e.touches[0]?.clientY ?? 0;
    const deltaY = touchStartY - touchY; // positive = scrolling down, negative = scrolling up

    touchMovedDown = deltaY > 0;
    if (deltaY < 0) {
      setFollowing(false);
    }
  }

  function handleTouchEnd() {
    // Momentum can carry a downward swipe to the bottom after the finger lifts.
    if (touchMovedDown) gesture.start('touch');
    gesture.land('frame');
  }

  // Handle keyboard events for scroll keys
  function handleKeyDown(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    gesture.cancel();
    if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) {
      setFollowing(false);
    } else if (['ArrowDown', 'PageDown', 'End'].includes(e.key)) {
      // These keys move the caret inside a field, not the transcript.
      if (e.target instanceof Element && isFocusInEditableElement(e.target)) return;
      if (e.key === 'End') {
        if (!canAutoFollow) return;
        gesture.requestBottom();
        return;
      }
      // Smooth keyboard scrolling lands over several frames.
      gesture.start('keyboard');
      gesture.land('frame');
    }
  }

  function isVerticalScrollbarPointer(e: PointerEvent): boolean {
    if (e.button !== 0 || e.target !== container) return false;
    if (container.scrollHeight <= container.clientHeight) return false;
    const gutterWidth = Math.max(0, container.offsetWidth - container.clientWidth);
    const rect = container.getBoundingClientRect();
    const visualGutterWidth =
      gutterWidth > 0 && container.offsetWidth > 0
        ? gutterWidth * (rect.width / container.offsetWidth)
        : 20;
    return getComputedStyle(container).direction === 'rtl'
      ? e.clientX <= rect.left + visualGutterWidth
      : e.clientX >= rect.right - visualGutterWidth;
  }

  function handleScroll() {
    const dragging = gesture.isDragging();
    // While the settle loop is armed it (or resize delivery) already owns
    // this frame's single geometry read and pin; a scroll event here is the
    // echo of that pin, and re-reading would double the layout work.
    if (!dragging && isFollowing && settleFrame !== null) return;
    let geometry = readScrollGeometry();
    if (gesture.move(geometry)) return;
    if (isFollowing && !dragging) geometry = setExactBottom(geometry);
    reportState(geometry);
  }

  function handlePointerDown(e: PointerEvent) {
    gesture.grab(isVerticalScrollbarPointer(e));
  }

  function handlePointerUp() {
    gesture.land('release');
  }

  function setupObservers() {
    if (mutationObserver) return;

    // Watch for DOM changes
    mutationObserver = new MutationObserver((mutations) => {
      // When new children are added, observe them for size changes too
      let removedNodes = false;
      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          for (const node of mutation.removedNodes) {
            removedNodes = true;
            if (node instanceof HTMLElement) restoreNativeAnchor(node);
          }
          for (const node of mutation.addedNodes) {
            if (node instanceof HTMLElement && node !== nativeBottomAnchor && resizeObserver) {
              observePersistentResize(node);
              if (isFollowing && node.parentElement === container) excludeNativeAnchor(node);
            }
          }
        }
      }
      if (removedNodes) releaseStaleLeases();
      setNativeBottomAnchorActive(isFollowing);
      handleLayoutChange();
    });
    mutationObserver.observe(container, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });

    // Watch for size changes
    resizeObserver = new ResizeObserver(handleResizeDelivery);
    observePersistentResize(container);

    // Also observe children for size changes
    for (const child of container.children) {
      if (child instanceof HTMLElement && child !== nativeBottomAnchor) {
        observePersistentResize(child);
      }
    }
  }

  function teardownObservers() {
    mutationObserver?.disconnect();
    mutationObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
  }

  function attachLifecycle(deferSnap = false) {
    if (!enabled || destroyed) return;
    bottomFollowers.set(container, follower);
    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('scrollend', handleScrollEnd, { passive: true, capture: true });
    container.addEventListener('wheel', handleWheel, { passive: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('keydown', handleKeyDown);
    container.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('pointerup', handlePointerUp, { passive: true });
    window.addEventListener('pointercancel', handlePointerUp, { passive: true });
    setupNativeBottomAnchor();
    setupObservers();
    if (deferSnap) {
      // Re-enable of a retained surface: its DOM and scroll position were
      // preserved while detached, and the surface was just revealed, so a
      // synchronous scrollHeight/clientHeight read here forces layout on a
      // dirty tree. Defer the snap/report to the frame (still pre-paint).
      reactivationFrame = requestAnimationFrame(() => {
        reactivationFrame = null;
        if (destroyed || !enabled) return;
        canNativeAnchorCarryPin();
        if (isFollowing) requestBottomSettle();
        else reportState();
      });
      return;
    }
    canNativeAnchorCarryPin();
    let initialGeometry = readScrollGeometry();
    if (isFollowing) {
      initialGeometry = setExactBottom(initialGeometry);
      previousMaximum = initialGeometry.maximum;
    }
    reportState(initialGeometry);
  }

  function detachLifecycle() {
    gesture.reset();
    touchMovedDown = false;
    lastRead = null;
    activeLeases.clear();
    mutationElements.clear();
    cancelSettle();
    if (reactivationFrame !== null) cancelAnimationFrame(reactivationFrame);
    reactivationFrame = null;
    if (layoutReportFrame !== null) cancelAnimationFrame(layoutReportFrame);
    layoutReportFrame = null;
    lastReportedState = null;
    nativeAnchorCarriesPin = null;
    if (bottomFollowers.get(container) === follower) bottomFollowers.delete(container);
    teardownObservers();
    teardownNativeBottomAnchor();
    container.removeEventListener('scroll', handleScroll);
    container.removeEventListener('scrollend', handleScrollEnd, true);
    container.removeEventListener('wheel', handleWheel);
    container.removeEventListener('touchstart', handleTouchStart);
    container.removeEventListener('touchmove', handleTouchMove);
    container.removeEventListener('touchend', handleTouchEnd);
    container.removeEventListener('keydown', handleKeyDown);
    container.removeEventListener('pointerdown', handlePointerDown);
    window.removeEventListener('pointerup', handlePointerUp);
    window.removeEventListener('pointercancel', handlePointerUp);
  }

  // Initial mount runs inside the component mount flush on a dirty tree, so
  // the same deferred snap/report as a retained-surface re-enable applies: a
  // synchronous scrollHeight/clientHeight read here forces layout mid-flush.
  attachLifecycle(true);

  return {
    update(newOptions: FollowBottomOptions) {
      canAutoFollow = newOptions.canAutoFollow ?? true;
      onFollowChange = newOptions.onFollowChange;
      onScrollStateChange = newOptions.onScrollStateChange;
      threshold = newOptions.threshold ?? 100;
      const nextEnabled = newOptions.enabled ?? true;

      if (enabled !== nextEnabled) {
        if (!nextEnabled) detachLifecycle();
        enabled = nextEnabled;
        if (enabled) {
          // Sync the consumer's follow policy first (no onFollowChange echo),
          // then attach with the bottom snap/report deferred — the reveal of
          // a retained surface must not force layout synchronously.
          isFollowing = newOptions.follow;
          attachLifecycle(true);
          return;
        }
      }

      // Consumer-driven changes do not echo through onFollowChange. That
      // callback is reserved for wheel, touch, keyboard, and scrollbar input.
      if (!enabled) {
        isFollowing = newOptions.follow;
      } else if (newOptions.follow && !isFollowing) {
        setFollowing(true, false);
        requestBottomSettle();
      } else if (!newOptions.follow && isFollowing) setFollowing(false, false);
      else if (reactivationFrame === null) {
        // Svelte can update the action's options repeatedly during one DOM
        // flush without changing follow policy. Do not force layout for each
        // update, or bypass the deferred initial/reactivation report above.
        scheduleLayoutReport();
      }
    },

    destroy() {
      destroyed = true;
      detachLifecycle();
    },
  };
}

export function isFollowingBottom(element: HTMLElement): boolean {
  return bottomFollowers.get(element)?.isFollowing() ?? false;
}

export function isNativeScrollAnchoringActive(element: HTMLElement): boolean {
  return bottomFollowers.get(element)?.isNativeScrollAnchoringActive() ?? false;
}

/**
 * True while a descendant mutation lease (see beforeFollowBottomMutation) is
 * held on this followed container — i.e. a disclosure motion or similar
 * layout change is still moving content under a bottom-pinned viewport.
 */
export function hasActiveFollowBottomMutation(element: HTMLElement): boolean {
  return bottomFollowers.get(element)?.hasActiveMutation() ?? false;
}

/**
 * Capture the nearest followed scroll container before descendant layout changes.
 * The returned lease asks that single authority to keep its settle active.
 * `settle()` is idempotent; the follower also releases the lease itself once
 * the element leaves the container or `maxHoldMs` elapses.
 */
export function beforeFollowBottomMutation(
  element: HTMLElement,
  options: FollowBottomMutationOptions = {},
): FollowBottomMutation {
  let current: HTMLElement | null = element;
  while (current) {
    const follower = bottomFollowers.get(current);
    if (follower) return follower.beforeMutation(element, options);
    current = current.parentElement;
  }
  return inertFollowBottomMutation;
}

/**
 * Distance from scroll bottom in pixels
 */
function distanceFromBottom(element: HTMLElement): number {
  const { scrollTop, scrollHeight, clientHeight } = element;
  return scrollHeight - scrollTop - clientHeight;
}

/**
 * Check if scroll position is near the bottom
 */
function isScrollNearBottom(element: HTMLElement, threshold = 100): boolean {
  return distanceFromBottom(element) <= threshold;
}

/**
 * Force scroll to bottom (for button clicks)
 */
export function scrollToBottom(element: HTMLElement, smooth = false): void {
  element.scrollTo({
    top: element.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto',
  });
}

/**
 * Enable the active follow action and settle at the exact maximum scroll position.
 * Observer callbacks retain the lock while immediate nested content mounts or resizes.
 */
export function followToBottom(element: HTMLElement): void {
  const follower = bottomFollowers.get(element);
  if (follower) {
    follower.followAndScroll();
    return;
  }
  scrollToBottom(element);
}

/**
 * Animate `scrollTop` toward `targetScrollTop` with an easeOutCubic curve.
 *
 * `getContainer` is re-read on every frame; the animation stops cleanly (no
 * write, no further frame scheduled) as soon as it returns null/undefined —
 * e.g. when the container is unmounted mid-animation.
 */
export function animateScrollTo(
  getContainer: () => HTMLElement | null | undefined,
  targetScrollTop: number | ((container: HTMLElement) => number),
  duration = 150,
  onComplete?: (container: HTMLElement) => void,
): void {
  const container = getContainer();
  if (!container) return;

  const startScrollTop = container.scrollTop;
  const startTime = performance.now();

  function easeOutCubic(t: number): number {
    return 1 - Math.pow(1 - t, 3);
  }

  function animate(currentTime: number) {
    const current = getContainer();
    if (!current) return;

    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);

    // Message destinations can move as earlier lazy rows hydrate. Resolve
    // after checking ownership so a superseded navigation never reads or writes.
    const target =
      typeof targetScrollTop === 'function' ? targetScrollTop(current) : targetScrollTop;
    current.scrollTop = startScrollTop + (target - startScrollTop) * easeOutCubic(progress);

    if (progress < 1) {
      requestAnimationFrame(animate);
    } else {
      onComplete?.(current);
    }
  }

  requestAnimationFrame(animate);
}

/**
 * Scroll anchor - preserves scroll position relative to a visible element.
 * This prevents "scroll jump to top" when content changes above the viewport.
 *
 * Usage:
 * 1. Call captureScrollAnchor() before DOM changes
 * 2. DOM changes occur (e.g., messages array update)
 * 3. Call restoreScrollAnchor() after DOM settles (use requestAnimationFrame)
 *
 * The anchor works by finding the first visible element in the scroll container
 * and tracking its offset from the viewport top. After DOM changes, it scrolls
 * to maintain the same offset, preventing apparent "jumps".
 */
export interface ScrollAnchor {
  /** The anchored element (first visible in viewport) */
  element: Element | null;
  /** The element's offset from viewport top before changes */
  offsetFromViewport: number;
  /** Original scroll position (fallback) */
  scrollTop: number;
  /** Whether bottom following owns scroll (defaults to geometric proximity). */
  isNearBottom: boolean;
  /**
   * First visible message row, the fallback when `element` is replaced
   * (e.g. a prepended row regroups the anchored turn).
   */
  message?: { id: string; offsetFromViewport: number };
}

/**
 * Capture scroll anchor before DOM changes.
 * Finds the first visible element with data-message-id attribute
 * and records its position relative to the viewport.
 */
export function captureScrollAnchor(
  container: HTMLElement,
  selector = '[data-message-id], [data-lazy-turn-key]',
  options: { isFollowingBottom?: boolean } = {},
): ScrollAnchor {
  const scrollTop = container.scrollTop;
  const containerRect = container.getBoundingClientRect();
  const isNearBottom =
    options.isFollowingBottom ??
    (isScrollNearBottom(container, 100) && bottomFollowers.get(container)?.isFollowing() !== false);

  // An explicit reader/follower decision takes precedence over proximity in
  // short conversations, where scrolling up can still leave the bottom close.
  // Without an explicit decision, upward input still releases automatic follow.
  if (isNearBottom) {
    return { element: null, offsetFromViewport: 0, scrollTop, isNearBottom };
  }

  // Find first visible element with the selector
  const elements = container.querySelectorAll(selector);
  let anchorElement: Element | null = null;
  let offsetFromViewport = 0;

  let message: ScrollAnchor['message'];

  for (const el of elements) {
    const rect = el.getBoundingClientRect();
    // Folded event sources remain mounted for navigation, but cannot anchor
    // the reader's position when older history arrives.
    if (rect.height <= 0) continue;
    // Rows are in document order: nothing past the viewport bottom can anchor.
    if (rect.top >= containerRect.bottom) break;
    // Element is at least partially visible in the container
    if (rect.top >= containerRect.top) {
      if (!anchorElement) {
        anchorElement = el;
        offsetFromViewport = rect.top - containerRect.top;
      }
      // Also record the first visible message row: a prepended row can
      // regroup it into a new turn (re-creating the row and its wrapper) or
      // shift index-keyed turn wrappers onto different content, while the
      // message id keeps identifying the reader's row.
      const messageId = el.getAttribute('data-message-id');
      if (messageId) {
        message = { id: messageId, offsetFromViewport: rect.top - containerRect.top };
        break;
      }
    }
  }

  return {
    element: anchorElement,
    offsetFromViewport,
    scrollTop,
    isNearBottom,
    ...(message ? { message } : {}),
  };
}

/**
 * Restore scroll position based on anchor after DOM changes.
 * Should be called after DOM settles (e.g., in requestAnimationFrame).
 */
function resolveScrollAnchorTarget(
  container: HTMLElement,
  anchor: ScrollAnchor,
): { element: Element; offsetFromViewport: number } | null {
  if (anchor.message) {
    const row = container.querySelector(`[data-message-id="${CSS.escape(anchor.message.id)}"]`);
    if (row) return { element: row, offsetFromViewport: anchor.message.offsetFromViewport };
  }
  if (anchor.element?.isConnected) {
    return { element: anchor.element, offsetFromViewport: anchor.offsetFromViewport };
  }
  return null;
}

/** True when {@link restoreScrollAnchor} has a rendered element to restore against. */
export function canRestoreScrollAnchor(container: HTMLElement, anchor: ScrollAnchor): boolean {
  return resolveScrollAnchorTarget(container, anchor) !== null;
}

export function restoreScrollAnchor(container: HTMLElement, anchor: ScrollAnchor): void {
  // Skip when bottom following owned scroll at capture time.
  if (anchor.isNearBottom) {
    return;
  }

  // Restore relative to the recorded message row when it is rendered (it
  // survives turn regrouping and index-keyed wrapper reuse), otherwise to the
  // anchor element (e.g. the row is now a LazyTurn placeholder).
  const target = resolveScrollAnchorTarget(container, anchor);
  if (target) {
    const { element, offsetFromViewport: targetOffset } = target;
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    const currentOffset = elementRect.top - containerRect.top;
    const offsetDifference = currentOffset - targetOffset;

    if (Math.abs(offsetDifference) > 5) {
      // Threshold to avoid jitter
      container.scrollTop += offsetDifference;
    }
  }
}
