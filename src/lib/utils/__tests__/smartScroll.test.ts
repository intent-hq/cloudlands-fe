import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  animateScrollTo,
  beforeFollowBottomMutation,
  captureScrollAnchor,
  canRestoreScrollAnchor,
  followBottom,
  followToBottom,
  hasActiveFollowBottomMutation,
  isFollowingBottom,
  isNativeScrollAnchoringActive,
  restoreScrollAnchor,
  type FollowBottomState,
} from '../smartScroll';
import { safeDisclosureTransition } from '../../components/chat/disclosure-motion';

describe('animateScrollTo', () => {
  let rafCallbacks: FrameRequestCallback[];
  let now: number;

  beforeEach(() => {
    rafCallbacks = [];
    now = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Run all currently scheduled frames at the given timestamp. */
  function runFrames(time: number) {
    const cbs = rafCallbacks;
    rafCallbacks = [];
    for (const cb of cbs) cb(time);
  }

  function makeContainer(scrollTop = 0): HTMLElement {
    return { scrollTop } as HTMLElement;
  }

  it('does nothing when the container is null at start', () => {
    animateScrollTo(() => null, 100);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('animates scrollTop to the target and stops scheduling at completion', () => {
    const container = makeContainer(0);
    const onComplete = vi.fn();
    animateScrollTo(() => container, 100, 150, onComplete);
    expect(rafCallbacks).toHaveLength(1);

    runFrames(75);
    expect(container.scrollTop).toBeGreaterThan(0);
    expect(container.scrollTop).toBeLessThan(100);
    expect(rafCallbacks).toHaveLength(1);
    expect(onComplete).not.toHaveBeenCalled();

    runFrames(150);
    expect(container.scrollTop).toBe(100);
    expect(rafCallbacks).toHaveLength(0);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onComplete).toHaveBeenCalledWith(container);
  });

  it('tracks a destination that moves during the animation', () => {
    const container = makeContainer(300);
    let destination = 100;
    const resolveDestination = vi.fn(() => destination);
    const onComplete = vi.fn();
    animateScrollTo(() => container, resolveDestination, 150, onComplete);

    runFrames(75);
    expect(container.scrollTop).toBeGreaterThan(100);
    expect(container.scrollTop).toBeLessThan(300);
    // A lazy row above the destination contracts while navigation owns scroll.
    destination = 40;
    runFrames(150);
    expect(container.scrollTop).toBe(40);
    expect(onComplete).toHaveBeenCalledExactlyOnceWith(container);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('tracks a moving destination through preceding layout changes', () => {
    const container = makeContainer(400);
    let target = 700;
    const onComplete = vi.fn();
    animateScrollTo(
      () => container,
      () => target,
      150,
      onComplete,
    );
    runFrames(75);
    expect(container.scrollTop).toBeGreaterThan(400);
    target -= 112;
    runFrames(150);
    expect(container.scrollTop).toBe(588);
    expect(onComplete).toHaveBeenCalledExactlyOnceWith(container);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('does not resolve a moving destination after navigation is superseded', () => {
    let current: HTMLElement | null = makeContainer(300);
    const container = current;
    const resolveDestination = vi.fn(() => 100);
    const onComplete = vi.fn();
    animateScrollTo(() => current, resolveDestination, 150, onComplete);
    runFrames(75);
    const readingPosition = container.scrollTop;
    resolveDestination.mockClear();

    current = null;
    runFrames(150);
    expect(resolveDestination).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    expect(container.scrollTop).toBe(readingPosition);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('stops cleanly when the container becomes null mid-animation', () => {
    let container: HTMLElement | null = makeContainer(0);
    animateScrollTo(() => container, 100, 150);

    runFrames(75);
    const scrollTopAtUnmount = container!.scrollTop;
    expect(rafCallbacks).toHaveLength(1);

    const detached = container!;
    container = null;
    runFrames(100);

    expect(detached.scrollTop).toBe(scrollTopAtUnmount);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('stops cleanly when the container is undefined mid-animation', () => {
    let container: HTMLElement | undefined = makeContainer(50);
    animateScrollTo(() => container, 0, 150);

    container = undefined;
    runFrames(75);

    expect(rafCallbacks).toHaveLength(0);
  });
});

describe('captureScrollAnchor / restoreScrollAnchor', () => {
  /**
   * jsdom performs no layout, so scroll geometry and client rects are stubbed.
   * The container is a real DOM node (so querySelectorAll/isConnected behave
   * normally) with scrollTop/scrollHeight/clientHeight defined explicitly.
   */
  function makeScrollContainer(opts: {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
  }): HTMLElement {
    const container = document.createElement('div');
    let scrollTop = opts.scrollTop;
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(container, 'scrollHeight', {
      configurable: true,
      value: opts.scrollHeight,
    });
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      value: opts.clientHeight,
    });
    container.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: opts.clientHeight,
        left: 0,
        right: 0,
        width: 0,
        height: opts.clientHeight,
      }) as DOMRect;
    document.body.appendChild(container);
    return container;
  }

  function addMessage(container: HTMLElement, id: string, top: number): HTMLElement {
    const el = document.createElement('div');
    el.setAttribute('data-message-id', id);
    el.getBoundingClientRect = () =>
      ({ top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40 }) as DOMRect;
    container.appendChild(el);
    return el;
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('skips anchoring near the bottom and restore leaves scrollTop untouched', () => {
    // distance from bottom = 1000 - 550 - 400 = 50 <= 100 threshold
    const container = makeScrollContainer({
      scrollTop: 550,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    addMessage(container, 'm1', 20);

    const anchor = captureScrollAnchor(container);
    expect(anchor.isNearBottom).toBe(true);
    expect(anchor.element).toBeNull();

    restoreScrollAnchor(container, anchor);
    expect(container.scrollTop).toBe(550);
  });

  it('preserves a reader near the bottom after upward input releases follow', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const container = makeScrollContainer({
      scrollTop: 550,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    const row = addMessage(container, 'reading', 20);
    const action = followBottom(container, { follow: true });
    try {
      expect(canRestoreScrollAnchor(container, captureScrollAnchor(container))).toBe(false);
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: -50 }));
      container.scrollTop = 550;
      expect(isFollowingBottom(container)).toBe(false);
      const anchor = captureScrollAnchor(container);
      expect(anchor.isNearBottom).toBe(false);
      expect(canRestoreScrollAnchor(container, anchor)).toBe(true);
      row.getBoundingClientRect = () =>
        ({ top: 320, bottom: 360, left: 0, right: 0, width: 0, height: 40 }) as DOMRect;
      restoreScrollAnchor(container, anchor);
      expect(container.scrollTop).toBe(850);
    } finally {
      action.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('anchors the first visible element and compensates scrollTop by its movement', () => {
    // distance from bottom = 2000 - 500 - 400 = 1100 > 100 threshold
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    addMessage(container, 'above-viewport', -60); // above viewport, not eligible
    const anchorEl = addMessage(container, 'first-visible', 20);
    addMessage(container, 'second-visible', 80);

    const anchor = captureScrollAnchor(container);
    expect(anchor.isNearBottom).toBe(false);
    expect(anchor.element).toBe(anchorEl);
    expect(anchor.offsetFromViewport).toBe(20);

    // Simulate a 300px prepend above the anchor pushing it down in the viewport.
    anchorEl.getBoundingClientRect = () =>
      ({ top: 320, bottom: 360, left: 0, right: 0, width: 0, height: 40 }) as DOMRect;
    restoreScrollAnchor(container, anchor);
    expect(container.scrollTop).toBe(800);

    // Movement within the 5px jitter threshold is not compensated.
    anchorEl.getBoundingClientRect = () =>
      ({ top: 23, bottom: 63, left: 0, right: 0, width: 0, height: 40 }) as DOMRect;
    restoreScrollAnchor(container, { ...anchor, element: anchorEl });
    expect(container.scrollTop).toBe(800);
  });

  it.each([
    { following: false, scrollHeight: 650, expectedAnchor: true },
    { following: true, scrollHeight: 2000, expectedAnchor: false },
  ])(
    'honors explicit bottom-follow state ($following) over proximity',
    ({ following, scrollHeight, expectedAnchor }) => {
      const container = makeScrollContainer({ scrollTop: 0, scrollHeight, clientHeight: 600 });
      const reading = addMessage(container, 'reading', 20);
      const anchor = captureScrollAnchor(container, undefined, { isFollowingBottom: following });
      expect(anchor.isNearBottom).toBe(following);
      expect(anchor.element).toBe(expectedAnchor ? reading : null);
      reading.getBoundingClientRect = () =>
        ({ top: 52, bottom: 92, left: 0, right: 0, width: 0, height: 40 }) as DOMRect;
      restoreScrollAnchor(container, anchor);
      expect(container.scrollTop).toBe(expectedAnchor ? 32 : 0);
    },
  );

  it('restores gracefully when the anchor element was removed from the DOM', () => {
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    const anchorEl = addMessage(container, 'doomed', 20);

    const anchor = captureScrollAnchor(container);
    expect(anchor.element).toBe(anchorEl);

    anchorEl.remove();
    expect(anchorEl.isConnected).toBe(false);

    expect(() => restoreScrollAnchor(container, anchor)).not.toThrow();
    expect(container.scrollTop).toBe(500);
  });

  it('re-resolves a replaced anchor row by its message id', () => {
    // A prepended older row can regroup the anchored row into a new turn,
    // which re-creates its element under the same data-message-id.
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    const original = addMessage(container, 'reading', 20);
    const anchor = captureScrollAnchor(container);
    expect(anchor.element).toBe(original);

    original.remove();
    // The replacement sits 62px lower after the prepend.
    addMessage(container, 'reading', 82);
    restoreScrollAnchor(container, anchor);
    expect(container.scrollTop).toBe(562);
  });

  it('follows the first visible message when the anchored turn wrapper is replaced', () => {
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    const turn = document.createElement('div');
    turn.setAttribute('data-lazy-turn-key', 'turn-a');
    turn.getBoundingClientRect = () =>
      ({ top: 10, bottom: 90, left: 0, right: 0, width: 0, height: 80 }) as DOMRect;
    container.appendChild(turn);
    addMessage(turn, 'reading', 20);
    const anchor = captureScrollAnchor(container);
    expect(anchor.element).toBe(turn);

    // Regrouping re-keys the turn: wrapper and row are both re-created, and
    // the row lands 62px lower.
    turn.remove();
    const regrouped = document.createElement('div');
    regrouped.setAttribute('data-lazy-turn-key', 'turn-b');
    container.appendChild(regrouped);
    addMessage(regrouped, 'reading', 82);
    restoreScrollAnchor(container, anchor);
    expect(container.scrollTop).toBe(562);
  });

  it('prefers the message row over a connected wrapper reused for other content', () => {
    // Index-keyed turn wrappers stay connected across a prepend but render a
    // different turn; the reader's message row is the reliable reference.
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-lazy-turn-key', 'group-0-turn-1');
    wrapper.getBoundingClientRect = () =>
      ({ top: 10, bottom: 90, left: 0, right: 0, width: 0, height: 80 }) as DOMRect;
    container.appendChild(wrapper);
    const row = addMessage(wrapper, 'reading', 20);
    const anchor = captureScrollAnchor(container);
    expect(anchor.element).toBe(wrapper);

    // The wrapper is unmoved but now holds an older turn; the row moved down.
    row.remove();
    addMessage(container, 'reading', 120);
    expect(canRestoreScrollAnchor(container, anchor)).toBe(true);
    restoreScrollAnchor(container, anchor);
    expect(container.scrollTop).toBe(600);
  });

  it('reports no restorable target when neither the row nor the element is rendered', () => {
    const container = makeScrollContainer({
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    const el = addMessage(container, 'gone', 20);
    const anchor = captureScrollAnchor(container);
    expect(canRestoreScrollAnchor(container, anchor)).toBe(true);
    el.remove();
    expect(canRestoreScrollAnchor(container, anchor)).toBe(false);
  });
});

describe('followToBottom', () => {
  it('synchronously enables an attached follower before settling at the exact maximum', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const container = document.createElement('div');
    Object.defineProperties(container, {
      scrollHeight: { configurable: true, value: 900 },
      clientHeight: { configurable: true, value: 300 },
    });
    const changes: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => changes.push(follow),
    });

    followToBottom(container);

    expect(container.scrollTop).toBe(600);
    expect(changes).toEqual([true]);
    action.destroy();
    vi.unstubAllGlobals();
  });
});

describe('followBottom policy', () => {
  let animationFrames: FrameRequestCallback[];
  let resizeCallbacks: ResizeObserverCallback[];
  let resizeObserved: Element[];
  let resizeUnobserved: Element[];
  let resizeActive: Set<Element>;
  let mutationCallbacks: MutationCallback[];
  let mutationDisconnects: number;
  let scrollHeight: number;
  let clientHeight: number;
  let scrollTop: number;
  let container: HTMLElement;

  beforeEach(() => {
    animationFrames = [];
    resizeCallbacks = [];
    resizeObserved = [];
    resizeUnobserved = [];
    resizeActive = new Set();
    mutationCallbacks = [];
    mutationDisconnects = 0;
    scrollHeight = 900;
    clientHeight = 300;
    scrollTop = 600;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrames.push(callback);
      return animationFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallbacks.push(callback);
        }
        observe(element: Element) {
          resizeObserved.push(element);
          resizeActive.add(element);
        }
        unobserve(element: Element) {
          resizeUnobserved.push(element);
          resizeActive.delete(element);
        }
        disconnect() {
          resizeActive.clear();
        }
      },
    );
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(callback: MutationCallback) {
          mutationCallbacks.push(callback);
        }
        observe() {}
        disconnect() {
          mutationDisconnects += 1;
        }
      },
    );
    container = document.createElement('div');
    Object.defineProperties(container, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, get: () => clientHeight },
      clientWidth: { configurable: true, value: 300 },
      offsetWidth: { configurable: true, value: 320 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight));
        },
      },
      getBoundingClientRect: {
        configurable: true,
        value: () => ({
          bottom: 300,
          height: 300,
          left: 0,
          right: 320,
          top: 0,
          width: 320,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function runFrame() {
    const callbacks = animationFrames;
    animationFrames = [];
    callbacks.forEach((callback) => callback(performance.now()));
  }

  function fireResize() {
    resizeCallbacks[0]?.([], {} as ResizeObserver);
  }

  function fireResizeFor(element: Element) {
    if (resizeActive.has(element)) fireResize();
  }

  function fireMutation() {
    mutationCallbacks[0]?.([], {} as MutationObserver);
  }

  function fireAttributeMutation(target: Node = container) {
    mutationCallbacks[0]?.(
      [{ type: 'attributes', target } as MutationRecord],
      {} as MutationObserver,
    );
  }

  function touchEvent(type: string, clientY: number) {
    const event = new TouchEvent(type);
    Object.defineProperty(event, 'touches', { value: [{ clientY }] });
    return event;
  }

  function runSettleTail() {
    for (let frame = 0; frame < 10 && animationFrames.length > 0; frame += 1) runFrame();
  }

  function fireAddedMutation(node: Node) {
    mutationCallbacks[0]?.(
      [
        {
          type: 'childList',
          addedNodes: [node],
          removedNodes: [],
        } as unknown as MutationRecord,
      ],
      {} as MutationObserver,
    );
  }

  it('detaches and restores every listener and observer when disabled', () => {
    const removeContainerListener = vi.spyOn(container, 'removeEventListener');
    const removeWindowListener = vi.spyOn(window, 'removeEventListener');
    const action = followBottom(container, { enabled: true, follow: true });

    expect(isFollowingBottom(container)).toBe(true);
    expect(resizeActive.size).toBeGreaterThan(0);

    action.update({ enabled: false, follow: true });
    expect(isFollowingBottom(container)).toBe(false);
    expect(resizeActive.size).toBe(0);
    expect(mutationDisconnects).toBe(1);
    expect(removeContainerListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    expect(removeWindowListener).toHaveBeenCalledWith('pointerup', expect.any(Function));

    action.update({ enabled: true, follow: true });
    expect(isFollowingBottom(container)).toBe(true);
    expect(resizeActive.size).toBeGreaterThan(0);

    action.destroy();
  });

  function fireRemovedMutation(node: Node) {
    mutationCallbacks[0]?.(
      [
        {
          type: 'childList',
          addedNodes: [],
          removedNodes: [node],
        } as unknown as MutationRecord,
      ],
      {} as MutationObserver,
    );
  }

  it('owns one native bottom anchor and restores existing child styles on destroy', () => {
    const child = document.createElement('div');
    const nested = document.createElement('div');
    child.style.overflowAnchor = 'auto';
    child.append(nested);
    container.append(child);

    const action = followBottom(container, { follow: true });
    const anchor = container.querySelector<HTMLElement>('[data-follow-bottom-anchor]');

    expect(anchor).not.toBeNull();
    expect(container.querySelectorAll('[data-follow-bottom-anchor]')).toHaveLength(1);
    expect(container.lastElementChild).toBe(anchor);
    expect(anchor?.getAttribute('aria-hidden')).toBe('true');
    expect(anchor?.style.height).toBe('1px');
    expect(anchor?.style.overflowAnchor).toBe('auto');
    expect(child.style.overflowAnchor).toBe('none');
    expect(nested.style.overflowAnchor).toBe('');

    action.destroy();
    expect(container.querySelector('[data-follow-bottom-anchor]')).toBeNull();
    expect(child.style.overflowAnchor).toBe('auto');
  });

  it('keeps the layout-neutral anchor a viable non-zero-sized anchor candidate', () => {
    const action = followBottom(container, { follow: true, layoutNeutralBottomAnchor: true });
    const anchor = container.querySelector<HTMLElement>('[data-follow-bottom-anchor]')!;

    // Zero-sized boxes are rejected as scroll-anchor candidates by Chromium
    // and Gecko (w3c/csswg-drafts#3483): the declared box must be non-zero
    // and its margin must cancel that height exactly so the net scrollable
    // extent is unchanged. jsdom has no layout, so assert the numeric
    // invariant here; real-browser eligibility + neutrality is covered by
    // bottom-anchoring.ct.spec.ts ("layout-neutral bottom anchor is a real
    // anchor candidate with zero net scroll height").
    const declaredHeight = Number.parseFloat(anchor.style.height);
    const cancellingMargin = Number.parseFloat(anchor.style.marginTop);
    expect(declaredHeight).toBeGreaterThan(0);
    expect(declaredHeight + cancellingMargin).toBe(0);
    action.destroy();
  });

  it('defers the initial mount snap and layout reads to an animation frame', () => {
    // Start the viewport away from the bottom so the deferred path must
    // actually snap it there — a no-op attach would leave it at 100.
    scrollTop = 100;
    let layoutReads = 0;
    Object.defineProperty(container, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return scrollHeight;
      },
    });
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return clientHeight;
      },
    });
    const action = followBottom(container, { follow: true });

    // Initial mount runs inside the component mount flush on a dirty tree:
    // no synchronous layout read, snap deferred to the frame (pre-paint).
    expect(layoutReads).toBe(0);
    expect(scrollTop).toBe(100);
    expect(animationFrames).toHaveLength(1);

    runSettleTail();
    expect(layoutReads).toBeGreaterThan(0);
    expect(scrollTop).toBe(600);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('deduplicates unchanged geometry reports during repeated scroll events', () => {
    const states: FollowBottomState[] = [];
    const action = followBottom(container, {
      follow: true,
      onScrollStateChange: (state) => states.push(state),
    });
    runSettleTail();
    const initialReports = states.length;

    container.dispatchEvent(new Event('scroll'));
    container.dispatchEvent(new Event('scroll'));
    container.dispatchEvent(new Event('scroll'));

    expect(states).toHaveLength(initialReports);
    action.destroy();
  });

  it('attaches the native anchor only while following', () => {
    const child = document.createElement('div');
    child.style.overflowAnchor = 'auto';
    container.append(child);
    const action = followBottom(container, { follow: false });
    expect(container.querySelector('[data-follow-bottom-anchor]')).toBeNull();
    expect(child.style.overflowAnchor).toBe('auto');
    expect(isNativeScrollAnchoringActive(container)).toBe(true);

    action.update({ follow: true });
    const anchor = container.querySelector<HTMLElement>('[data-follow-bottom-anchor]')!;
    expect(anchor.style.overflowAnchor).toBe('auto');
    expect(child.style.overflowAnchor).toBe('none');
    expect(isNativeScrollAnchoringActive(container)).toBe(false);

    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }));
    expect(container.querySelector('[data-follow-bottom-anchor]')).toBeNull();
    expect(anchor.style.overflowAnchor).toBe('none');
    expect(child.style.overflowAnchor).toBe('auto');
    action.destroy();
  });

  it('keeps the native anchor last and restores mutation-added child styles', () => {
    const action = followBottom(container, { follow: true });
    const anchor = container.querySelector<HTMLElement>('[data-follow-bottom-anchor]')!;
    const child = document.createElement('div');
    child.style.overflowAnchor = 'auto';
    container.append(child);

    fireAddedMutation(child);
    expect(child.style.overflowAnchor).toBe('none');
    expect(container.lastElementChild).toBe(anchor);

    child.remove();
    fireRemovedMutation(child);
    expect(child.style.overflowAnchor).toBe('auto');
    action.destroy();
  });

  it('restores a detached child when destroy precedes mutation delivery', () => {
    const child = document.createElement('div');
    child.style.overflowAnchor = 'auto';
    container.append(child);
    const action = followBottom(container, { follow: true });

    child.remove();
    action.destroy();

    expect(child.style.overflowAnchor).toBe('auto');
  });

  it('keeps a captured bottom lock exact through mutation and resize frames', () => {
    const distances: number[] = [];
    const action = followBottom(container, {
      follow: true,
      onScrollStateChange: (state) => distances.push(state.distanceFromBottom),
    });
    runSettleTail();

    scrollHeight += 120;
    fireMutation();
    expect(animationFrames).toHaveLength(1);
    runFrame();
    expect(scrollTop).toBe(720);
    expect(distances.at(-1)).toBe(0);

    scrollHeight += 30;
    fireResize();
    runFrame();
    expect(scrollTop).toBe(750);
    runFrame();
    expect(scrollTop).toBe(750);
    expect(distances.every((distance) => distance === 0)).toBe(true);
    action.destroy();
  });

  it('repairs a non-user scroll without releasing the captured lock', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });

    scrollTop = 420;
    container.dispatchEvent(new Event('scroll'));

    expect(scrollTop).toBe(600);
    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([]);
    action.destroy();
  });

  it('keeps a descendant mutation lease exact until its final settle', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);

    // While leased, the pin arrives with the leased element's post-layout
    // resize delivery; the settle frame and the lease calls stay read-free.
    scrollHeight += 12;
    runFrame();
    expect(scrollTop).toBe(600);
    fireResizeFor(child);
    expect(scrollTop).toBe(612);

    scrollHeight += 18;
    mutation.request();
    expect(scrollTop).toBe(612);
    fireResizeFor(child);
    expect(scrollTop).toBe(630);

    scrollHeight += 24;
    mutation.settle();
    expect(scrollTop).toBe(630);
    runFrame();
    expect(scrollTop).toBe(654);
    runSettleTail();
    expect(scrollTop).toBe(654);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('reports an active lease from acquisition until the last lease settles', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);

    const first = beforeFollowBottomMutation(child);
    const second = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    first.settle();
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    second.settle();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);

    action.destroy();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
  });

  it('reports no active lease on an unfollowed container', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: false });
    const mutation = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    mutation.settle();
    action.destroy();
  });

  it('stops reporting an active lease once user input leaves the bottom', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    expect(isFollowingBottom(container)).toBe(false);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);

    // The lease stays owned: re-following restores the hold until it settles.
    followToBottom(container);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    mutation.settle();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    followToBottom(container);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    action.destroy();
  });

  it('stops reporting an active lease when the consumer drops follow mode', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    action.update({ follow: false });
    expect(hasActiveFollowBottomMutation(container)).toBe(false);

    action.update({ follow: true });
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    mutation.settle();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    action.destroy();
  });

  it('drops active leases when disabled and re-enables without a hold', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    action.update({ enabled: false, follow: true });
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    expect(resizeActive.size).toBe(0);

    action.update({ enabled: true, follow: true });
    expect(isFollowingBottom(container)).toBe(true);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    // The pre-disable lease is inert: neither its ticks nor its settle re-arm a hold.
    mutation.request();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    mutation.settle();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    action.destroy();
  });

  it('keeps a lease scoped to its own root across a root swap', () => {
    const child = document.createElement('div');
    container.append(child);
    const replacement = document.createElement('div');
    Object.defineProperties(replacement, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, writable: true, value: 600 },
    });
    document.body.append(replacement);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    // The consumer swaps roots: the new root never inherits the old hold, and
    // destroying the old follower retires it.
    const swapped = followBottom(replacement, { follow: true });
    expect(hasActiveFollowBottomMutation(replacement)).toBe(false);
    action.destroy();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    expect(hasActiveFollowBottomMutation(replacement)).toBe(false);
    mutation.settle();
    swapped.destroy();
    replacement.remove();
  });

  it('releases a lease whose element leaves the container before its motion ends', () => {
    const wrapper = document.createElement('div');
    const row = document.createElement('div');
    wrapper.append(row);
    container.append(wrapper);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(row);
    mutation.request();
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    expect(resizeActive.has(row)).toBe(true);

    row.remove();
    fireRemovedMutation(row);

    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    expect(resizeActive.has(row)).toBe(false);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    // The late terminal release is idempotent.
    mutation.settle();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('releases a detached lease from the settle frame when no removal record is delivered', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    beforeFollowBottomMutation(child);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    child.remove();
    runFrame();

    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('expires a lease a bounded time after its declared motion', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    beforeFollowBottomMutation(child, { maxHoldMs: 500 });
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    now = 1499;
    runFrame();
    expect(hasActiveFollowBottomMutation(container)).toBe(true);
    expect(animationFrames).toHaveLength(1);

    now = 1500;
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('expires a lease from the settle frame without a hold query', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    beforeFollowBottomMutation(child, { maxHoldMs: 500 });

    now = 1600;
    runSettleTail();

    expect(animationFrames).toHaveLength(0);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    action.destroy();
  });

  it('retains persistent direct-child observation across overlapping leases', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    expect(resizeActive.has(child)).toBe(true);
    const persistentObserveCalls = resizeObserved.filter((element) => element === child).length;
    const first = beforeFollowBottomMutation(child);
    const second = beforeFollowBottomMutation(child);

    expect(resizeObserved.filter((element) => element === child)).toHaveLength(
      persistentObserveCalls,
    );
    first.settle();
    expect(resizeActive.has(child)).toBe(true);
    expect(resizeUnobserved).not.toContain(child);
    second.settle();
    expect(resizeActive.has(child)).toBe(true);
    expect(resizeUnobserved).not.toContain(child);

    scrollHeight += 21;
    fireResizeFor(child);
    runFrame();
    expect(scrollTop).toBe(621);
    action.destroy();
  });

  it('retains mutation-added persistent observation after lease settlement', () => {
    const action = followBottom(container, { follow: true });
    const child = document.createElement('div');
    container.append(child);
    fireAddedMutation(child);
    expect(resizeActive.has(child)).toBe(true);
    const mutation = beforeFollowBottomMutation(child);

    mutation.settle();
    expect(resizeActive.has(child)).toBe(true);
    expect(resizeUnobserved).not.toContain(child);
    scrollHeight += 17;
    fireResizeFor(child);
    runFrame();
    expect(scrollTop).toBe(617);
    action.destroy();
  });

  it('releases a nested lease-only target only after its final lease', () => {
    const wrapper = document.createElement('div');
    const row = document.createElement('div');
    wrapper.append(row);
    container.append(wrapper);
    const action = followBottom(container, { follow: true });
    expect(resizeActive.has(row)).toBe(false);
    const first = beforeFollowBottomMutation(row);
    const second = beforeFollowBottomMutation(row);

    expect(resizeObserved.filter((element) => element === row)).toHaveLength(1);
    expect(resizeActive.has(row)).toBe(true);
    first.settle();
    expect(resizeActive.has(row)).toBe(true);
    expect(resizeUnobserved).not.toContain(row);
    second.settle();
    expect(resizeActive.has(row)).toBe(false);
    expect(resizeUnobserved.filter((element) => element === row)).toHaveLength(1);
    action.destroy();
  });

  it('corrects narrow leased growth when its resize observation delivers', () => {
    const wrapper = document.createElement('div');
    const row = document.createElement('div');
    wrapper.append(row);
    container.append(wrapper);
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const trace: Array<{
      phase: string;
      maximum: number;
      scrollTop: number;
      distance: number;
      settleFrames: number;
    }> = [];
    requestAnimationFrame(() => {
      const maximum = scrollHeight - clientHeight;
      trace.push({
        phase: 'edit-grow-first-frame',
        maximum,
        scrollTop,
        distance: maximum - scrollTop,
        settleFrames: animationFrames.length,
      });
    });

    const mutation = beforeFollowBottomMutation(row);
    expect(resizeObserved).toContain(row);
    expect(animationFrames).toHaveLength(2);
    scrollHeight += 13;
    fireResizeFor(row);
    runFrame();

    // Resize delivery snaps synchronously (post-layout, pre-paint), so the
    // trace callback already sees the corrected position in the same frame.
    expect(trace).toEqual([
      {
        phase: 'edit-grow-first-frame',
        maximum: 613,
        scrollTop: 613,
        distance: 0,
        settleFrames: 0,
      },
    ]);
    expect(scrollTop).toBe(613);
    mutation.settle();
    expect(resizeUnobserved).toContain(row);
    action.destroy();
  });

  it('invalidates descendant leases when the follow action is destroyed', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: true });
    const mutation = beforeFollowBottomMutation(child);
    action.destroy();
    const framesAfterDestroy = animationFrames.length;
    expect(resizeActive.size).toBe(0);

    scrollHeight = 1000;
    mutation.request();
    mutation.settle();

    expect(scrollTop).toBe(600);
    expect(animationFrames).toHaveLength(framesAfterDestroy);
    runFrame();
    expect(scrollTop).toBe(600);
    expect(animationFrames).toHaveLength(0);
  });

  it('releases a single-tick disclosure outro lease so the settle loop drains', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    // Fresh outro config: Svelte discards the cached options after introend,
    // so a `transition:` outro re-enters safeDisclosureTransition here.
    const outro = safeDisclosureTransition(child, {}, { direction: 'both' });
    expect(outro.tick).toBeDefined();

    // Throttled rAF delivers the whole outro as one tick at its end.
    outro.tick?.(0, 1);
    runSettleTail();

    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('recovers a fresh outro whose first tick lands exactly on its start time', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    const outro = safeDisclosureTransition(child, {}, { direction: 'both' });
    expect(outro.tick).toBeDefined();

    // rAF timestamp exactly on the start time: easing(0) = 0 ⇒ t = 1, which
    // the t < 1 first-tick guard excludes — the early settle fires and the
    // falling ticks re-acquire through the reversal path.
    outro.tick?.(1, 0);
    scrollHeight -= 20;
    outro.tick?.(0.5, 0.5);
    fireResizeFor(child);
    expect(scrollTop).toBe(580);
    scrollHeight -= 20;
    outro.tick?.(0, 1);
    fireResizeFor(child);
    expect(scrollTop).toBe(560);
    runSettleTail();

    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('keeps a both-direction intro pinned from its first tick and drains at rest', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    const intro = safeDisclosureTransition(child, {}, { direction: 'both' });
    expect(intro.tick).toBeDefined();

    intro.tick?.(0, 1);
    scrollHeight += 20;
    intro.tick?.(0.5, 0.5);
    fireResizeFor(child);
    expect(scrollTop).toBe(620);
    scrollHeight += 20;
    intro.tick?.(1, 0);
    fireResizeFor(child);
    expect(scrollTop).toBe(640);
    runSettleTail();

    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('reads container geometry at most once per frame during a leased disclosure motion', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
    const clientReads = vi.spyOn(container, 'clientHeight', 'get');
    const topReads = vi.spyOn(container, 'scrollTop', 'get');
    const readCount = () =>
      Math.max(
        heightReads.mock.calls.length,
        clientReads.mock.calls.length,
        topReads.mock.calls.length,
      );
    const intro = safeDisclosureTransition(child, {}, { direction: 'in' });
    expect(intro.tick).toBeDefined();

    // One browser frame while the lease is held: the previous frame's snap
    // echoes as a scroll event, rAF callbacks run (settle loop, then the
    // Svelte tick that dirties style), layout happens, then ResizeObserver
    // delivers on the clean tree.
    const frameReads: number[] = [];
    const frame = (t: number, u: number, growth: number) => {
      const atFrameStart = readCount();
      container.dispatchEvent(new Event('scroll'));
      runFrame();
      const beforeTick = readCount();
      intro.tick?.(t, u);
      expect(readCount()).toBe(beforeTick);
      scrollHeight += growth;
      fireResizeFor(child);
      frameReads.push(readCount() - atFrameStart);
      expect(scrollTop).toBe(scrollHeight - clientHeight);
    };

    frame(0, 1, 0);
    frame(0.25, 0.75, 10);
    frame(0.5, 0.5, 10);
    frame(0.75, 0.25, 10);
    frame(1, 0, 10);
    expect(frameReads.every((reads) => reads <= 1)).toBe(true);

    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    expect(scrollTop).toBe(640);
    action.destroy();
  });

  it('pins from the lease request when the container opts out of native anchoring', () => {
    const child = document.createElement('div');
    container.append(child);
    container.style.overflowAnchor = 'none';
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(child);

    // No native anchor carries the viewport between the tick's write and the
    // post-layout resize delivery, so the request itself snaps to the new
    // maximum instead of only arming the settle loop.
    scrollHeight += 18;
    mutation.request();
    expect(scrollTop).toBe(618);
    fireResizeFor(child);
    expect(scrollTop).toBe(618);

    scrollHeight += 24;
    mutation.settle();
    runSettleTail();
    expect(scrollTop).toBe(642);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('pins from the lease settle when the container opts out of native anchoring', () => {
    // The disclosure body sits inside a message, not directly under the
    // scroller, so only its lease observes it for resizes.
    const message = document.createElement('div');
    const body = document.createElement('div');
    message.append(body);
    container.append(message);
    container.style.overflowAnchor = 'none';
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const mutation = beforeFollowBottomMutation(body);
    expect(resizeActive.has(body)).toBe(true);
    scrollHeight += 18;
    mutation.request();
    expect(scrollTop).toBe(618);

    // The terminal tick restores the natural box in the same step that
    // releases the lease, and the release ends the body's resize
    // observation. Without a native anchor the only pin left would be the
    // next settle frame, so the settle itself must snap to the new maximum
    // before a same-frame reader runs.
    scrollHeight += 24;
    mutation.settle();
    expect(scrollTop).toBe(642);
    expect(resizeActive.has(body)).toBe(false);
    runSettleTail();
    expect(scrollTop).toBe(642);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('keeps an opted-out container at the bottom through a disclosure intro end', () => {
    const message = document.createElement('div');
    const child = document.createElement('div');
    message.append(child);
    container.append(message);
    container.style.overflowAnchor = 'none';
    const action = followBottom(container, { follow: true });
    runSettleTail();
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const intro = safeDisclosureTransition(child, {}, { direction: 'in' });

    // Regression (intent#5373): a late final frame lands the intro end from a
    // low t, so the natural-height restore is the round's largest growth. A
    // same-frame reader ordered after the tick must still see an exact pin.
    intro.tick?.(0.6, 0.4);
    scrollHeight += 24;
    intro.tick?.(0.6, 0.4);
    expect(scrollTop).toBe(624);
    scrollHeight += 16;
    intro.tick?.(1, 0);
    expect(scrollTop).toBe(640);
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    runSettleTail();
    expect(scrollTop).toBe(640);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('re-acquires a reversed disclosure lease without reading geometry inside the tick', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const outro = safeDisclosureTransition(child, {}, { direction: 'both' });
    outro.tick?.(1, 0);
    outro.tick?.(0.5, 0.5);
    const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
    const clientReads = vi.spyOn(container, 'clientHeight', 'get');
    const topReads = vi.spyOn(container, 'scrollTop', 'get');

    // Reversal back toward shown re-enters the lease from inside the tick.
    outro.tick?.(0.75, 0.25);
    expect(heightReads).not.toHaveBeenCalled();
    expect(clientReads).not.toHaveBeenCalled();
    expect(topReads).not.toHaveBeenCalled();

    scrollHeight += 10;
    fireResizeFor(child);
    expect(scrollTop).toBe(610);
    outro.tick?.(1, 0);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('releases an aborted outro lease once its element leaves the container', () => {
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const outro = safeDisclosureTransition(child, {}, { direction: 'out' });
    outro.tick?.(0.6, 0.4);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    // Svelte's transition.stop() cancels the animation without a terminal
    // tick, then the destroyed effect removes the node.
    child.remove();
    fireRemovedMutation(child);

    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('bounds a disclosure lease whose terminal tick never arrives', () => {
    let now = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const child = document.createElement('div');
    container.append(child);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      height: '40px',
      opacity: '1',
      paddingTop: '0px',
      paddingBottom: '0px',
      marginTop: '0px',
      marginBottom: '0px',
    } as CSSStyleDeclaration);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const intro = safeDisclosureTransition(child, { duration: 200 }, { direction: 'in' });
    intro.tick?.(0.5, 0.5);
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    now += 200;
    runFrame();
    expect(hasActiveFollowBottomMutation(container)).toBe(true);

    now += 2000;
    runSettleTail();
    expect(hasActiveFollowBottomMutation(container)).toBe(false);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('leaves an unlocked viewport unchanged through descendant mutation requests', () => {
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, { follow: false });
    const mutation = beforeFollowBottomMutation(child);

    scrollHeight += 120;
    mutation.request();
    runFrame();
    mutation.settle();

    expect(scrollTop).toBe(600);
    expect(isFollowingBottom(container)).toBe(false);
    action.destroy();
  });

  it('unlocks before upward input and preserves the viewport through later layout changes', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });

    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }));
    expect(isFollowingBottom(container)).toBe(false);
    scrollHeight += 200;
    fireResize();
    runFrame();

    expect(scrollTop).toBe(600);
    expect(followChanges).toEqual([false]);
    action.destroy();
  });

  it('re-locks only after user input reaches the bottom', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    scrollTop = 600;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 20 }));
    runFrame();

    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([true]);
    action.destroy();
  });

  it('resumes following when a downward wheel scroll completes after its animation-frame check', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    scrollTop = 100;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 1000 }));
    runFrame();
    expect(isFollowingBottom(container)).toBe(false);

    // Native scrolling can land after the wheel event's animation frame.
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    container.dispatchEvent(new Event('scrollend'));
    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([true]);
    scrollHeight += 80;
    fireResize();
    runSettleTail();
    expect(scrollTop).toBe(680);
    action.destroy();
  });

  it.each(['wheel', 'keyboard', 'touch', 'scrollbar'])(
    'leaves a reader who %s-scrolls near, but not to, the bottom where they stopped',
    (input) => {
      const followChanges: boolean[] = [];
      const action = followBottom(container, {
        follow: false,
        onFollowChange: (follow) => followChanges.push(follow),
      });
      scrollTop = 300;
      if (input === 'scrollbar')
        container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
      if (input === 'wheel') container.dispatchEvent(new WheelEvent('wheel', { deltaY: 260 }));
      if (input === 'keyboard')
        container.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
      if (input === 'touch') {
        container.dispatchEvent(touchEvent('touchstart', 400));
        container.dispatchEvent(touchEvent('touchmove', 300));
      }

      // The gesture stops inside the "near bottom" reporting threshold.
      scrollTop = 560;
      container.dispatchEvent(new Event('scroll'));
      if (input === 'touch') container.dispatchEvent(new TouchEvent('touchend'));
      if (input === 'scrollbar') window.dispatchEvent(new MouseEvent('pointerup'));
      runFrame();
      container.dispatchEvent(new Event('scrollend'));
      scrollHeight += 80;
      fireResize();
      runSettleTail();

      expect(scrollTop).toBe(560);
      expect(isFollowingBottom(container)).toBe(false);
      expect(followChanges).toEqual([]);
      action.destroy();
    },
  );

  it('resumes following when a downward wheel reaches the bottom before content grows', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }));
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    // Streaming output grows the transcript before the gesture's frame check.
    scrollHeight += 40;
    runFrame();

    expect(isFollowingBottom(container)).toBe(true);
    fireResize();
    runSettleTail();
    expect(scrollTop).toBe(640);
    action.destroy();
  });

  it('resumes following when streamed growth lands before the downward scroll event', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    runFrame();
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }));
    // The browser clamps the wheel at the old bottom, then output grows
    // before the scroll event reads geometry.
    scrollTop = 600;
    scrollHeight += 40;
    container.dispatchEvent(new Event('scroll'));

    expect(isFollowingBottom(container)).toBe(true);
    fireResize();
    runSettleTail();
    expect(scrollTop).toBe(640);
    action.destroy();
  });

  it('does not treat an already measured older bottom as the bottom', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 560;
    runFrame();
    scrollHeight += 80;
    fireResize();
    runFrame();
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }));
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    runFrame();
    container.dispatchEvent(new Event('scrollend'));

    expect(isFollowingBottom(container)).toBe(false);
    expect(scrollTop).toBe(600);
    action.destroy();
  });

  it('re-locks when a downward wheel lands a fraction of a pixel above the bottom', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }));
    scrollTop = 598.5;
    container.dispatchEvent(new Event('scroll'));

    expect(isFollowingBottom(container)).toBe(true);
    action.destroy();
  });

  it('does not re-lock when a collapse clamps the reader to the bottom mid-gesture', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 260 }));
    scrollTop = 560;
    container.dispatchEvent(new Event('scroll'));
    runFrame();
    // A disclosure above collapses; the browser clamps scrollTop to the new maximum.
    scrollHeight = 760;
    scrollTop = 460;
    container.dispatchEvent(new Event('scroll'));
    scrollHeight += 80;
    fireResize();
    runSettleTail();

    expect(isFollowingBottom(container)).toBe(false);
    expect(scrollTop).toBe(460);
    action.destroy();
  });

  it.each(['scrollend', 'frame check'])(
    'does not re-lock from the %s after a collapse clamps the reader to the bottom',
    (completion) => {
      const action = followBottom(container, { follow: false });
      scrollTop = 300;
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: 260 }));
      scrollTop = 560;
      container.dispatchEvent(new Event('scroll'));
      if (completion === 'scrollend') runFrame();
      scrollHeight = 760;
      scrollTop = 460;
      container.dispatchEvent(new Event('scroll'));
      if (completion === 'scrollend') container.dispatchEvent(new Event('scrollend'));
      else runFrame();
      scrollHeight += 80;
      fireResize();
      runSettleTail();

      expect(isFollowingBottom(container)).toBe(false);
      expect(scrollTop).toBe(460);
      action.destroy();
    },
  );

  it('re-locks on End without waiting for the scroll to land', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    scrollTop = 100;
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));

    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([true]);
    expect(scrollTop).toBe(600);
    action.destroy();
  });

  it.each(['End', 'PageDown'])('ignores %s typed into an editable field in the chat', (key) => {
    const action = followBottom(container, { follow: false });
    const field = document.createElement('textarea');
    container.append(field);
    scrollTop = 300;
    field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    runFrame();
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    runFrame();

    expect(isFollowingBottom(container)).toBe(false);
    action.destroy();
  });

  it('resumes following when touch momentum reaches the bottom after the finger lifts', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    container.dispatchEvent(touchEvent('touchstart', 400));
    container.dispatchEvent(touchEvent('touchmove', 200));
    container.dispatchEvent(new TouchEvent('touchend'));
    scrollTop = 450;
    container.dispatchEvent(new Event('scroll'));
    runFrame();
    expect(isFollowingBottom(container)).toBe(false);

    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    expect(isFollowingBottom(container)).toBe(true);
    action.destroy();
  });

  it.each([
    'upward wheel',
    'content pointer',
    'keyboard',
    'touch',
    'prevented wheel',
    'disable',
    'completed away',
    'expired gesture',
    'descendant completion',
  ])('does not carry downward wheel intent past %s', (cancel) => {
    const action = followBottom(container, { follow: false });
    scrollTop = 100;
    const wheel = new WheelEvent('wheel', { deltaY: 1000, cancelable: true });
    container.dispatchEvent(wheel);
    if (cancel === 'upward wheel')
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }));
    if (cancel === 'content pointer')
      container.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100 }));
    if (cancel === 'keyboard')
      container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    if (cancel === 'touch') container.dispatchEvent(new TouchEvent('touchstart', { touches: [] }));
    if (cancel === 'prevented wheel') wheel.preventDefault();
    if (cancel === 'disable') {
      action.update({ enabled: false, follow: false });
      action.update({ enabled: true, follow: false });
    }
    runFrame();
    if (cancel === 'completed away') container.dispatchEvent(new Event('scrollend'));
    if (cancel === 'expired gesture')
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1001);
    if (cancel === 'descendant completion') {
      const child = document.createElement('div');
      container.append(child);
      child.dispatchEvent(new Event('scrollend'));
    }

    // A later unrelated programmatic scroll must not resume following.
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));
    container.dispatchEvent(new Event('scrollend'));
    expect(isFollowingBottom(container)).toBe(false);
    scrollHeight += 80;
    fireResize();
    runSettleTail();
    expect(scrollTop).toBe(600);
    action.destroy();
  });

  it.each(['wheel', 'keyboard'])(
    'uses the latest downward %s input when checks share a frame',
    (input) => {
      const action = followBottom(container, { follow: false });
      scrollTop = 600;
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: 20 }));
      if (input === 'wheel') container.dispatchEvent(new WheelEvent('wheel', { deltaY: 20 }));
      else container.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
      runFrame();
      expect(isFollowingBottom(container)).toBe(true);
      scrollHeight += 80;
      fireResize();
      runSettleTail();
      expect(scrollTop).toBe(680);
      action.destroy();
    },
  );

  it('stays unlocked after a content click, collapse clamp, and later growth', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -20 }));
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));

    scrollHeight = 600;
    scrollTop = 300;
    container.dispatchEvent(new Event('scroll'));
    scrollHeight = 700;
    fireResize();
    runFrame();

    expect(scrollTop).toBe(300);
    expect(isFollowingBottom(container)).toBe(false);
    expect(followChanges).toEqual([false]);
    action.destroy();
  });

  it('re-locks after a downward scrollbar drag reaches the bottom', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    scrollTop = 300;
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
    scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));

    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([true]);
    action.destroy();
  });

  it('unlocks after an upward scrollbar drag moves away from the bottom', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
    scrollTop = 300;
    container.dispatchEvent(new Event('scroll'));

    expect(scrollTop).toBe(300);
    expect(isFollowingBottom(container)).toBe(false);
    expect(followChanges).toEqual([false]);
    action.destroy();
  });

  it('does not re-lock after a scrollbar interaction moves upward because of a clamp', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: false,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    scrollTop = 500;
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
    scrollHeight = 600;
    scrollTop = 300;
    container.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new MouseEvent('pointerup'));
    scrollHeight = 700;
    fireResize();

    expect(scrollTop).toBe(300);
    expect(isFollowingBottom(container)).toBe(false);
    expect(followChanges).toEqual([]);
    action.destroy();
  });

  it('keeps a followed scrollbar hold locked through shrink and later growth', () => {
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
    scrollHeight = 600;
    scrollTop = 300;
    container.dispatchEvent(new Event('scroll'));
    scrollHeight = 700;
    fireResize();
    runFrame();

    expect(scrollTop).toBe(400);
    expect(isFollowingBottom(container)).toBe(true);
    expect(followChanges).toEqual([]);
    action.destroy();
  });

  it.each(['frame check', 'scrollend'])(
    'does not re-lock from the %s after a collapse clamps a short scroll back to where it began',
    (completion) => {
      const action = followBottom(container, { follow: false });
      scrollTop = 460;
      runFrame();
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
      // The wheel moves the reader to 560, then a collapse in the same frame
      // clamps them to the new bottom at 460: one scroll event, no net move.
      scrollHeight = 760;
      container.dispatchEvent(new Event('scroll'));
      if (completion === 'frame check') runFrame();
      else container.dispatchEvent(new Event('scrollend'));
      scrollHeight += 80;
      fireResize();
      runSettleTail();

      expect(isFollowingBottom(container)).toBe(false);
      expect(scrollTop).toBe(460);
      action.destroy();
    },
  );

  it('does not re-lock after a layout report reads a collapse before its scroll event', () => {
    const action = followBottom(container, { follow: false });
    scrollTop = 300;
    runFrame();
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 260 }));
    scrollTop = 560;
    container.dispatchEvent(new Event('scroll'));
    runFrame();
    // A block collapses; the layout report's read observes the clamp first.
    scrollHeight = 760;
    scrollTop = 460;
    fireResize();
    runFrame();
    container.dispatchEvent(new Event('scroll'));
    container.dispatchEvent(new Event('scrollend'));
    scrollHeight += 80;
    fireResize();
    runSettleTail();

    expect(isFollowingBottom(container)).toBe(false);
    expect(scrollTop).toBe(460);
    action.destroy();
  });

  describe('in every gesture event order', () => {
    type GestureInput = 'wheel' | 'keyboard' | 'touch' | 'scrollbar';
    type GestureEvent = 'scroll' | 'frame check' | 'scrollend' | 'growth' | 'clamp';

    function permutations<T>(items: T[]): T[][] {
      if (items.length <= 1) return [items];
      return items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );
    }

    const orders = permutations<GestureEvent>([
      'scroll',
      'frame check',
      'scrollend',
      'growth',
      'clamp',
    ]);

    function maximum() {
      return scrollHeight - clientHeight;
    }

    function startGesture(input: GestureInput) {
      if (input === 'wheel') container.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }));
      if (input === 'keyboard')
        container.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
      if (input === 'touch') {
        container.dispatchEvent(touchEvent('touchstart', 400));
        container.dispatchEvent(touchEvent('touchmove', 100));
        container.dispatchEvent(new TouchEvent('touchend'));
      }
      if (input === 'scrollbar')
        container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 315 }));
    }

    /**
     * Replays one order from a reader at 300 of 600. The gesture's own scroll
     * lands on `target`, clamped by the bottom as it stands at that moment;
     * growth adds 40px below, and a clamp collapses 140px and moves the
     * reader up onto the new bottom when it is now past it.
     *
     * With `delivery: 'next frame'`, a moved reader's scroll event waits for
     * the next frame check (or scrollend), as browsers dispatch scroll events
     * in the frame's rendering steps. Moves in one frame merge into one event.
     */
    function replay(
      input: GestureInput,
      order: GestureEvent[],
      target: number,
      delivery: 'immediate' | 'next frame',
    ) {
      animationFrames = [];
      resizeCallbacks = [];
      mutationCallbacks = [];
      scrollHeight = 900;
      scrollTop = 300;
      const followChanges: boolean[] = [];
      const action = followBottom(container, {
        follow: false,
        onFollowChange: (follow) => followChanges.push(follow),
      });
      runFrame();
      startGesture(input);

      let reached = false;
      let scrolled = false;
      let delivered = false;
      let scrollEventPending = false;
      let scrollendFirst = false;
      let layoutFirst = false;
      // A collapse that no frame or scroll event has observed yet. When the
      // gesture's scroll event is the first to observe it, the reader on the
      // bottom may be a clamp, so that arrival is ambiguous.
      let collapseUnseen = false;
      let ambiguous = false;
      const moveReader = (top: number) => {
        scrollTop = top;
        if (delivery === 'next frame') scrollEventPending = true;
        else dispatchScroll();
      };
      const dispatchScroll = () => {
        scrollEventPending = false;
        if (scrolled && !delivered) ambiguous = collapseUnseen;
        delivered ||= scrolled;
        collapseUnseen = false;
        container.dispatchEvent(new Event('scroll'));
      };
      for (const event of order) {
        if (event === 'scroll') {
          scrolled = true;
          reached = target >= maximum();
          moveReader(Math.min(target, maximum()));
        }
        if (event === 'frame check') {
          if (scrollEventPending) dispatchScroll();
          runFrame();
          collapseUnseen = false;
        }
        if (event === 'scrollend') {
          scrollendFirst ||= !scrolled;
          if (scrollEventPending) dispatchScroll();
          container.dispatchEvent(new Event('scrollend'));
        }
        if (event === 'growth') {
          layoutFirst ||= !delivered;
          scrollHeight += 40;
          fireResize();
        }
        if (event === 'clamp') {
          layoutFirst ||= !delivered;
          collapseUnseen = true;
          scrollHeight -= 140;
          if (scrollTop > maximum()) moveReader(maximum());
          fireResize();
        }
      }
      if (scrollEventPending) dispatchScroll();
      if (input === 'scrollbar') window.dispatchEvent(new MouseEvent('pointerup'));

      const readerTop = scrollTop;
      scrollHeight += 80;
      fireResize();
      runSettleTail();
      const following = isFollowingBottom(container);
      action.destroy();

      // A scroll always lands before its scrollend. A drag measures its
      // progress against an unchanged bottom, so layout before its scroll
      // event voids it. An ambiguous arrival never re-locks.
      const mustStay = !reached || ambiguous;
      const mustRelock =
        reached && !ambiguous && (input === 'scrollbar' ? !layoutFirst : !scrollendFirst);
      const steps = order.join(' → ');
      if (mustStay && (following || followChanges.includes(true) || scrollTop !== readerTop))
        return `${steps}: pulled the reader down from ${readerTop} to ${scrollTop}`;
      if (mustRelock && (!following || scrollTop !== maximum()))
        return `${steps}: stayed at ${scrollTop} of ${maximum()} after reaching the bottom`;
      return null;
    }

    it.each(
      (['wheel', 'keyboard', 'touch', 'scrollbar'] as const).flatMap((input) =>
        (['reaches', 'stops short of'] as const).flatMap((scenario) =>
          (['immediate', 'next frame'] as const).map(
            (delivery) => [input, scenario, delivery] as const,
          ),
        ),
      ),
    )(
      're-locks a %s gesture that %s the bottom only when it arrives (%s scroll events)',
      (input, scenario, delivery) => {
        const target = scenario === 'reaches' ? Number.POSITIVE_INFINITY : 560;
        const failures = orders
          .map((order) => replay(input, order, target, delivery))
          .filter((failure) => failure !== null);
        expect(failures).toEqual([]);
      },
    );
  });

  it('keeps an active lease pinned beyond 80 frames, settles idle, and restarts later', () => {
    const followChanges: boolean[] = [];
    const child = document.createElement('div');
    container.append(child);
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    const mutation = beforeFollowBottomMutation(child);
    for (let frame = 0; frame < 81; frame += 1) {
      runFrame();
      scrollHeight += 1;
      fireResizeFor(child);
      expect(scrollTop).toBe(scrollHeight - clientHeight);
      expect(isFollowingBottom(container)).toBe(true);
    }

    expect(animationFrames).toHaveLength(1);
    mutation.settle();
    runSettleTail();
    expect(animationFrames).toHaveLength(0);

    scrollHeight += 17;
    fireMutation();
    expect(animationFrames).toHaveLength(1);
    runFrame();
    expect(scrollTop).toBe(scrollHeight - clientHeight);
    runSettleTail();
    expect(scrollTop).toBe(scrollHeight - clientHeight);
    expect(animationFrames).toHaveLength(0);
    expect(followChanges).toEqual([]);
    action.destroy();
  });

  it('restarts an idle settle tail for attribute and resize observations', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    expect(animationFrames).toHaveLength(0);

    scrollHeight += 11;
    fireAttributeMutation();
    expect(animationFrames).toHaveLength(1);
    runFrame();
    expect(scrollTop).toBe(611);
    runSettleTail();
    expect(scrollTop).toBe(611);
    expect(animationFrames).toHaveLength(0);

    scrollHeight += 13;
    fireResize();
    expect(animationFrames).toHaveLength(1);
    runFrame();
    expect(scrollTop).toBe(624);
    runSettleTail();
    expect(scrollTop).toBe(624);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('coalesces same-frame mutation bursts into one geometry read and scroll write', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
    const clientReads = vi.spyOn(container, 'clientHeight', 'get');
    const topReads = vi.spyOn(container, 'scrollTop', 'get');
    const topWrites = vi.spyOn(container, 'scrollTop', 'set');
    scrollHeight += 40;

    fireMutation();
    fireMutation();
    fireMutation();

    expect(animationFrames).toHaveLength(1);
    expect(heightReads).not.toHaveBeenCalled();
    expect(clientReads).not.toHaveBeenCalled();
    expect(topReads).not.toHaveBeenCalled();
    runFrame();
    expect(heightReads).toHaveBeenCalledOnce();
    expect(clientReads).toHaveBeenCalledOnce();
    expect(topReads).toHaveBeenCalledOnce();
    expect(topWrites).toHaveBeenCalledOnce();
    expect(scrollTop).toBe(640);
    action.destroy();
  });

  it('does not restart settling or write scrollTop for unchanged mutation geometry', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    const topWrites = vi.spyOn(container, 'scrollTop', 'set');

    fireMutation();
    fireMutation();
    runFrame();

    expect(topWrites).not.toHaveBeenCalled();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('defers the reactivation snap and layout reads to an animation frame', () => {
    const distances: number[] = [];
    const options = {
      enabled: true,
      follow: true,
      onScrollStateChange: (state: { distanceFromBottom: number }) =>
        distances.push(state.distanceFromBottom),
    };
    const action = followBottom(container, options);
    runSettleTail();
    action.update({ ...options, enabled: false });

    // Content grew while the surface was retained/disabled.
    scrollHeight += 100;
    let layoutReads = 0;
    Object.defineProperty(container, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return scrollHeight;
      },
    });
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return clientHeight;
      },
    });
    distances.length = 0;

    action.update({ ...options, enabled: true });
    expect(layoutReads).toBe(0);
    expect(scrollTop).toBe(600);
    expect(distances).toEqual([]);
    expect(isFollowingBottom(container)).toBe(true);
    expect(animationFrames).toHaveLength(1);

    runFrame();
    expect(layoutReads).toBeGreaterThan(0);
    expect(scrollTop).toBe(700);
    expect(distances).toEqual([0]);
    action.destroy();
  });

  it('applies an unfollowed reactivation without snapping to the bottom', () => {
    const options = { enabled: true, follow: true };
    const action = followBottom(container, options);
    action.update({ ...options, enabled: false });
    scrollTop = 300;

    action.update({ ...options, enabled: true, follow: false });
    expect(isFollowingBottom(container)).toBe(false);
    runFrame();

    expect(scrollTop).toBe(300);
    action.destroy();
  });

  it.each([true, false])(
    'keeps repeated activation updates layout-free before the first frame (follow=%s)',
    (follow) => {
      const options = { enabled: true, follow };
      const action = followBottom(container, options);
      runSettleTail();
      action.update({ ...options, enabled: false });
      scrollHeight += 100;
      const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
      const viewportReads = vi.spyOn(container, 'clientHeight', 'get');

      action.update(options);
      for (let update = 0; update < 20; update += 1) action.update({ ...options });

      expect(heightReads).not.toHaveBeenCalled();
      expect(viewportReads).not.toHaveBeenCalled();
      expect(animationFrames).toHaveLength(1);
      runFrame();
      expect(heightReads).toHaveBeenCalledTimes(1);
      expect(viewportReads).toHaveBeenCalledTimes(1);
      expect(scrollTop).toBe(follow ? 700 : 600);
      action.destroy();
    },
  );

  it('coalesces unchanged follow updates and reports the latest threshold without scrolling', () => {
    const onScrollStateChange = vi.fn();
    const options = { follow: false, threshold: 100, onScrollStateChange };
    scrollTop = 480;
    const action = followBottom(container, options);
    runSettleTail();
    expect(onScrollStateChange).toHaveBeenLastCalledWith({
      distanceFromBottom: 120,
      isAtBottom: false,
      isFollowing: false,
    });
    onScrollStateChange.mockClear();
    const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
    const viewportReads = vi.spyOn(container, 'clientHeight', 'get');
    const topWrites = vi.spyOn(container, 'scrollTop', 'set');

    for (let update = 0; update < 20; update += 1) action.update({ ...options });
    action.update({ ...options, threshold: 150 });
    expect(heightReads).not.toHaveBeenCalled();
    expect(viewportReads).not.toHaveBeenCalled();
    expect(onScrollStateChange).not.toHaveBeenCalled();
    expect(animationFrames).toHaveLength(1);
    runFrame();
    expect(heightReads).toHaveBeenCalledTimes(1);
    expect(viewportReads).toHaveBeenCalledTimes(1);
    expect(topWrites).not.toHaveBeenCalled();
    expect(onScrollStateChange).toHaveBeenCalledExactlyOnceWith({
      distanceFromBottom: 120,
      isAtBottom: true,
      isFollowing: false,
    });
    action.destroy();
  });

  it.each(['disable', 'destroy'])('cancels coalesced update reporting on %s', (operation) => {
    const onScrollStateChange = vi.fn();
    const options = { follow: false, onScrollStateChange };
    const action = followBottom(container, options);
    runSettleTail();
    onScrollStateChange.mockClear();
    const heightReads = vi.spyOn(container, 'scrollHeight', 'get');
    action.update(options);
    if (operation === 'disable') action.update({ ...options, enabled: false });
    else action.destroy();
    runFrame();
    expect(heightReads).not.toHaveBeenCalled();
    expect(onScrollStateChange).not.toHaveBeenCalled();
    action.destroy();
  });

  it('abandons a pending reactivation snap when disabled before the frame', () => {
    const options = { enabled: true, follow: true };
    const action = followBottom(container, options);
    runSettleTail();
    action.update({ ...options, enabled: false });
    scrollTop = 300;

    action.update({ ...options, enabled: true });
    expect(animationFrames).toHaveLength(1);
    action.update({ ...options, enabled: false });
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    runFrame();

    expect(scrollTop).toBe(300);
    action.destroy();
  });

  it('defers mutation-driven layout work out of the reveal frame', () => {
    const options = { enabled: true, follow: true };
    const action = followBottom(container, options);
    action.update({ ...options, enabled: false });

    // Content grew while the surface was retained/disabled.
    scrollHeight += 100;
    let layoutReads = 0;
    Object.defineProperty(container, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return scrollHeight;
      },
    });
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return clientHeight;
      },
    });

    action.update({ ...options, enabled: true });
    // Mutation observers fire as microtasks during the reveal on the
    // still-dirty tree — their layout work stays deferred to the frame.
    fireMutation();
    fireMutation();
    expect(layoutReads).toBe(0);
    expect(scrollTop).toBe(600);

    runSettleTail();
    expect(layoutReads).toBeGreaterThan(0);
    expect(scrollTop).toBe(700);
    action.destroy();
  });

  it('snaps synchronously on resize delivery while following', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    expect(animationFrames).toHaveLength(0);

    // ResizeObserver delivers after layout, pre-paint, on a clean tree. The
    // snap must land in the same frame: deferring it to a rAF (which runs in
    // the NEXT frame from an RO callback) paints one stale-scrollTop frame
    // per resize burst — the footer utility bar flicker under rapid streaming.
    scrollHeight += 40;
    fireResize();
    expect(scrollTop).toBe(640);

    scrollHeight += 25;
    fireResize();
    expect(scrollTop).toBe(665);

    runSettleTail();
    expect(scrollTop).toBe(665);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('coalesces a burst of mutation callbacks into one deferred settle', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    expect(animationFrames).toHaveLength(0);

    scrollHeight += 40;
    fireMutation();
    fireAttributeMutation();
    expect(animationFrames).toHaveLength(1);
    expect(scrollTop).toBe(600);

    fireResize();
    expect(animationFrames).toHaveLength(1);
    expect(scrollTop).toBe(640);

    runFrame();
    expect(scrollTop).toBe(640);
    runSettleTail();
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('coalesces unfollowed observer reports into one deferred frame without snapping', () => {
    const distances: number[] = [];
    const action = followBottom(container, {
      follow: false,
      onScrollStateChange: (state) => distances.push(state.distanceFromBottom),
    });
    runSettleTail();
    distances.length = 0;
    scrollTop = 300;
    scrollHeight += 100;
    fireMutation();
    fireResize();
    expect(animationFrames).toHaveLength(1);
    expect(distances).toEqual([]);

    runFrame();
    expect(scrollTop).toBe(300);
    expect(distances).toEqual([400]);
    expect(animationFrames).toHaveLength(0);
    action.destroy();
  });

  it('cancels a deferred observer settle on destroy', () => {
    const action = followBottom(container, { follow: true });
    runSettleTail();
    scrollHeight += 50;
    fireMutation();
    expect(animationFrames).toHaveLength(1);

    action.destroy();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    runFrame();
    expect(scrollTop).toBe(600);
  });

  it('cancels a pending unfollowed report frame when disabled', () => {
    const distances: number[] = [];
    const options = {
      enabled: true,
      follow: false,
      onScrollStateChange: (state: { distanceFromBottom: number }) =>
        distances.push(state.distanceFromBottom),
    };
    const action = followBottom(container, options);
    runSettleTail();
    distances.length = 0;
    fireResize();
    expect(animationFrames).toHaveLength(1);

    action.update({ ...options, enabled: false });
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    runFrame();
    expect(distances).toEqual([]);
    action.destroy();
  });

  it('does not echo consumer follow updates and snaps on consumer re-lock', () => {
    const followChanges: boolean[] = [];
    const options = {
      follow: false,
      onFollowChange: (follow: boolean) => followChanges.push(follow),
    };
    const action = followBottom(container, options);
    scrollTop = 100;
    action.update({ ...options, follow: true });

    expect(scrollTop).toBe(600);
    expect(followChanges).toEqual([]);
    action.destroy();
  });

  it('refuses user auto-relock on downward scroll and End while canAutoFollow is false', () => {
    const followChanges: boolean[] = [];
    const options = {
      follow: false,
      canAutoFollow: false,
      onFollowChange: (follow: boolean) => followChanges.push(follow),
    };
    const action = followBottom(container, options);
    runSettleTail();

    // Downward wheel reaching exact bottom must not re-lock while detached.
    scrollTop = 600;
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }));
    container.dispatchEvent(new Event('scroll'));
    runFrame();
    expect(followChanges).toEqual([]);

    // Pressing End must also not re-lock while canAutoFollow is false.
    scrollTop = 100;
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(followChanges).toEqual([]);
    expect(scrollTop).toBe(100);

    // Once re-attached (canAutoFollow: true), End re-locks normally.
    action.update({ ...options, canAutoFollow: true });
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(followChanges).toEqual([true]);
    expect(scrollTop).toBe(600);
    action.destroy();
  });

  it('detaches bottom-follow on upward drag over macOS overlay scrollbar edge (offsetWidth === clientWidth)', () => {
    Object.defineProperty(container, 'offsetWidth', { configurable: true, value: 300 });
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(container, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        ({ left: 0, right: 300, top: 0, bottom: 400, width: 300, height: 400 }) as DOMRect,
    });
    const followChanges: boolean[] = [];
    const action = followBottom(container, {
      follow: true,
      onFollowChange: (follow) => followChanges.push(follow),
    });
    runSettleTail();

    // Pointer down in the 20px right edge band where macOS renders overlay scrollbars.
    container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 292 }));
    scrollTop = 450;
    container.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new MouseEvent('pointerup'));

    expect(isFollowingBottom(container)).toBe(false);
    expect(followChanges).toEqual([false]);
    expect(scrollTop).toBe(450);
    action.destroy();
  });
});
