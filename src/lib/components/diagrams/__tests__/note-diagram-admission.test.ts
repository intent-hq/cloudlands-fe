// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiagramPrimitive } from '$shared/types/notes-primitives';
import {
  clearDiagramHeightCache,
  createNoteDiagramAdmissionController,
  diagramHeightCacheKey,
  estimateCustomDiagramHeight,
  estimateMermaidDiagramHeight,
  formatCustomDiagramPrintSummary,
  getCachedDiagramHeight,
  getNoteDiagramController,
  recordDiagramHeight,
  registerNoteDiagramController,
} from '../note-diagram-admission';

type MockIOCallback = IntersectionObserverCallback;

interface MockIOInstance {
  callback: MockIOCallback;
  observed: Set<Element>;
  options?: IntersectionObserverInit;
  trigger: (entries: Array<{ target: Element; isIntersecting: boolean; top?: number }>) => void;
}

let mockIOInstances: MockIOInstance[] = [];

function installMockIntersectionObserver() {
  mockIOInstances = [];
  class MockIntersectionObserver implements IntersectionObserver {
    readonly root: Element | Document | null;
    readonly rootMargin: string;
    readonly scrollMargin = '0px';
    readonly thresholds: ReadonlyArray<number>;
    private instance: MockIOInstance;

    constructor(callback: MockIOCallback, options?: IntersectionObserverInit) {
      this.root = options?.root ?? null;
      this.rootMargin = options?.rootMargin ?? '0px';
      this.thresholds = [0];
      const observed = new Set<Element>();
      this.instance = {
        callback,
        observed,
        options,
        trigger: (items) => {
          const entries = items
            .filter((item) => observed.has(item.target))
            .map((item) => {
              const top = item.top ?? 0;
              return {
                target: item.target,
                isIntersecting: item.isIntersecting,
                intersectionRatio: item.isIntersecting ? 1 : 0,
                boundingClientRect: new DOMRect(0, top, 600, 240),
                intersectionRect: item.isIntersecting
                  ? new DOMRect(0, top, 600, 240)
                  : new DOMRect(0, 0, 0, 0),
                rootBounds: new DOMRect(0, 0, 900, 600),
                time: performance.now(),
              } as IntersectionObserverEntry;
            });
          callback(entries, this);
        },
      };
      mockIOInstances.push(this.instance);
    }

    observe(target: Element) {
      this.instance.observed.add(target);
    }

    unobserve(target: Element) {
      this.instance.observed.delete(target);
    }

    disconnect() {
      this.instance.observed.clear();
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
}

function makeScrollRoot(height = 600): HTMLElement {
  const root = document.createElement('div');
  Object.defineProperty(root, 'clientHeight', { value: height, configurable: true });
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, height));
  document.body.append(root);
  return root;
}

function makeDiagramEl(parent: HTMLElement, top: number, height = 240): HTMLElement {
  const el = document.createElement('div');
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 600, height));
  parent.append(el);
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
  clearDiagramHeightCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  clearDiagramHeightCache();
});

describe('note-diagram-admission', () => {
  it('admits visible diagrams in top-to-bottom order one per task and keeps offscreen diagrams deferred initially', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 500,
    });

    const admitted: string[] = [];
    const elBottom = makeDiagramEl(root, 2000);
    const elSecond = makeDiagramEl(root, 320);
    const elFirst = makeDiagramEl(root, 40);

    controller.register({ element: elBottom, admit: () => admitted.push('bottom') });
    controller.register({ element: elSecond, admit: () => admitted.push('second') });
    controller.register({ element: elFirst, admit: () => admitted.push('first') });

    expect(admitted).toEqual([]);
    expect(controller.hasCompletedInitialScan()).toBe(false);

    mockIOInstances[0].trigger([
      { target: elBottom, isIntersecting: false, top: 2000 },
      { target: elSecond, isIntersecting: true, top: 320 },
      { target: elFirst, isIntersecting: true, top: 40 },
    ]);

    expect(controller.hasCompletedInitialScan()).toBe(true);
    expect(controller.hasPendingVisible()).toBe(true);
    // Visible admissions yield to separate macrotasks instead of running synchronously.
    expect(admitted).toEqual([]);

    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['first']);
    expect(controller.hasPendingVisible()).toBe(true);

    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['first', 'second']);
    expect(controller.hasPendingVisible()).toBe(false);
    expect(controller.hasDeferred()).toBe(true);

    // Offscreen diagram remains deferred until idle trickle runs.
    vi.advanceTimersByTime(200);
    expect(admitted).toEqual(['first', 'second']);

    // Eventual completion via idle trickle.
    vi.advanceTimersByTime(400);
    expect(admitted).toEqual(['first', 'second', 'bottom']);
    expect(controller.hasDeferred()).toBe(false);

    controller.dispose();
  });

  it('promotes newly scrolled-into-view diagrams ahead of idle trickle and pauses idle during active scrolling', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 150,
      scrollCooldownMs: 250,
    });

    const admitted: string[] = [];
    const el1 = makeDiagramEl(root, 40);
    const el2 = makeDiagramEl(root, 1200);
    const el3 = makeDiagramEl(root, 2400);

    controller.register({ element: el1, admit: () => admitted.push('d1') });
    controller.register({ element: el2, admit: () => admitted.push('d2') });
    controller.register({ element: el3, admit: () => admitted.push('d3') });

    mockIOInstances[0].trigger([
      { target: el1, isIntersecting: true, top: 40 },
      { target: el2, isIntersecting: false, top: 1200 },
      { target: el3, isIntersecting: false, top: 2400 },
    ]);

    vi.advanceTimersByTime(0);
    expect(admitted).toEqual(['d1']);

    // User scrolls: idle trickle is pushed out past cooldown.
    vi.advanceTimersByTime(100);
    root.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(100);
    expect(admitted).toEqual(['d1']);

    // User jumps straight to d3 — IO admits d3 immediately before d2.
    mockIOInstances[0].trigger([{ target: el3, isIntersecting: true, top: 100 }]);
    vi.advanceTimersByTime(0);
    expect(admitted).toEqual(['d1', 'd3']);

    controller.dispose();
  });

  it('holds offscreen idle trickle until setIdleEnabled(true) is called', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 100,
      initialIdleEnabled: false,
    });

    const admitted: string[] = [];
    const elVisible = makeDiagramEl(root, 40);
    const elOffscreen = makeDiagramEl(root, 2000);
    controller.register({ element: elVisible, admit: () => admitted.push('visible') });
    controller.register({ element: elOffscreen, admit: () => admitted.push('offscreen') });

    mockIOInstances[0].trigger([
      { target: elVisible, isIntersecting: true, top: 40 },
      { target: elOffscreen, isIntersecting: false, top: 2000 },
    ]);

    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['visible']);

    // Offscreen diagram stays deferred no matter how long initial render takes
    // until idle trickle is enabled after note reveal.
    vi.advanceTimersByTime(2000);
    expect(admitted).toEqual(['visible']);

    controller.setIdleEnabled(true);
    vi.advanceTimersByTime(300);
    expect(admitted).toEqual(['visible', 'offscreen']);

    controller.dispose();
  });

  it('cancels queued offscreen admissions on reset and dispose, and re-observes surviving deferred entries', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 100,
      initialIdleEnabled: false,
    });

    const admitted: string[] = [];
    const el1 = makeDiagramEl(root, 40);
    const el2 = makeDiagramEl(root, 1800);
    const el3 = makeDiagramEl(root, 2400);
    controller.register({ element: el1, admit: () => admitted.push('d1') });
    controller.register({ element: el2, admit: () => admitted.push('d2') });
    controller.register({ element: el3, admit: () => admitted.push('d3') });

    mockIOInstances[0].trigger([
      { target: el1, isIntersecting: true, top: 40 },
      { target: el2, isIntersecting: true, top: 1800 },
      { target: el3, isIntersecting: false, top: 2400 },
    ]);

    // Only d1 has been drained; d2 is still queued and marked visible.
    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['d1']);

    // Reset clears queued work and re-observes surviving deferred entries (d2, d3)
    // without stranding hasPendingVisible() or hasCompletedInitialScan().
    controller.reset();
    expect(controller.hasPendingVisible()).toBe(false);
    expect(controller.hasCompletedInitialScan()).toBe(false);
    expect(mockIOInstances[0].observed.has(el2)).toBe(true);
    expect(mockIOInstances[0].observed.has(el3)).toBe(true);

    // No queued admission fires while waiting for the new note's scan.
    vi.advanceTimersByTime(500);
    expect(admitted).toEqual(['d1']);

    // Fresh IO scan on the switched note admits visible entries cleanly.
    mockIOInstances[0].trigger([
      { target: el2, isIntersecting: true, top: 60 },
      { target: el3, isIntersecting: false, top: 2400 },
    ]);
    expect(controller.hasCompletedInitialScan()).toBe(true);
    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['d1', 'd2']);

    // Dispose cancels any remaining deferred work permanently.
    controller.setIdleEnabled(true);
    controller.dispose();
    vi.advanceTimersByTime(2000);
    expect(admitted).toEqual(['d1', 'd2']);
  });

  it('does not deadlock hasCompletedInitialScan after reset when all surviving entries are already admitted', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 100,
    });

    const el1 = makeDiagramEl(root, 40);
    controller.register({ element: el1, admit: () => {} });
    mockIOInstances[0].trigger([{ target: el1, isIntersecting: true, top: 40 }]);
    vi.advanceTimersToNextTimer();
    expect(controller.hasDeferred()).toBe(false);

    controller.reset();
    expect(controller.hasCompletedInitialScan()).toBe(true);
    expect(controller.hasPendingVisible()).toBe(false);

    controller.dispose();
  });

  it('completes scan via fallback after reset when surviving deferred entries get no new register or IO event', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      initialScanFallbackMs: 500,
      initialIdleEnabled: false,
    });

    const admitted: string[] = [];
    const elVisible = makeDiagramEl(root, 40);
    const elOffscreen = makeDiagramEl(root, 2000);
    controller.register({ element: elVisible, admit: () => admitted.push('visible') });
    controller.register({ element: elOffscreen, admit: () => admitted.push('offscreen') });

    // Initial scan marks both observed; only elVisible is queued and drained.
    mockIOInstances[0].trigger([
      { target: elVisible, isIntersecting: true, top: 40 },
      { target: elOffscreen, isIntersecting: false, top: 2000 },
    ]);
    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['visible']);

    // Simulate switching to an identical-HTML note: reset() runs with surviving
    // deferred elOffscreen and neither register() nor IO callback fires again.
    controller.reset();
    expect(controller.hasCompletedInitialScan()).toBe(false);
    expect(controller.hasPendingVisible()).toBe(false);

    vi.advanceTimersByTime(500);
    expect(controller.hasCompletedInitialScan()).toBe(true);
    expect(admitted).toEqual(['visible']);

    controller.dispose();
  });

  it('drains all deferred diagrams via admitAll() and synchronously via admitAllSync()', async () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 5000,
    });

    const admitted: string[] = [];
    const el1 = makeDiagramEl(root, 1200);
    const el2 = makeDiagramEl(root, 2200);
    controller.register({ element: el1, admit: () => admitted.push('d1') });
    controller.register({ element: el2, admit: () => admitted.push('d2') });

    const done = controller.admitAll();
    expect(controller.isAdmitAllActive()).toBe(true);
    expect(admitted).toEqual([]);

    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['d1']);
    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['d1', 'd2']);
    await done;
    expect(controller.isAdmitAllActive()).toBe(false);

    // Now test synchronous admission (used for beforeprint).
    controller.reset();
    const syncAdmitted: string[] = [];
    const el3 = makeDiagramEl(root, 3200);
    const el4 = makeDiagramEl(root, 4200);
    controller.register({ element: el3, admit: () => syncAdmitted.push('d3') });
    controller.register({ element: el4, admit: () => syncAdmitted.push('d4') });

    controller.admitAllSync();
    expect(syncAdmitted).toEqual(['d3', 'd4']);
    expect(controller.hasDeferred()).toBe(false);
    expect(controller.isAdmitAllActive()).toBe(false);

    controller.dispose();
  });

  it('compensates scrollTop above viewport without double-anchoring and handles growth past root top', () => {
    installMockIntersectionObserver();
    const resizeCallbacks = new Map<Element, ResizeObserverCallback>();
    class MockResizeObserver {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        resizeCallbacks.set(target, this.callback);
      }
      unobserve(target: Element) {
        resizeCallbacks.delete(target);
      }
      disconnect() {
        for (const [el, cb] of resizeCallbacks) {
          if (cb === this.callback) resizeCallbacks.delete(el);
        }
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const root = makeScrollRoot(600);
    root.scrollTop = 1000;
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 50,
    });

    // Diagram sits 100px above rootRect.top (top=-300, height=200 => bottom=-100).
    let height = 200;
    const elAbove = makeDiagramEl(root, -300, 200);
    Object.defineProperty(elAbove, 'offsetHeight', {
      configurable: true,
      get: () => height,
    });
    elAbove.getBoundingClientRect = () =>
      ({
        top: -300,
        bottom: -300 + height,
        left: 0,
        right: 800,
        width: 800,
        height,
        x: 0,
        y: -300,
        toJSON: () => ({}),
      }) as DOMRect;

    const admitted: string[] = [];
    controller.register({ element: elAbove, admit: () => admitted.push('above') });
    mockIOInstances[0].trigger([{ target: elAbove, isIntersecting: false, top: -300 }]);

    vi.advanceTimersByTime(150);
    expect(admitted).toEqual(['above']);
    // Scroll anchoring is suppressed while compensating.
    expect(root.style.getPropertyValue('overflow-anchor')).toBe('none');

    // Diagram grows by +250px (200 -> 450), crossing rootRect.top (bottom = +150).
    // Pre-resize bottom was -100 <= 0, so scrollTop must still be compensated by +250.
    height = 450;
    const cb = resizeCallbacks.get(elAbove);
    expect(cb).toBeDefined();
    cb?.([], {} as ResizeObserver);
    expect(root.scrollTop).toBe(1250);

    // After compensation window expires, overflow-anchor is restored cleanly.
    vi.advanceTimersByTime(900);
    expect(root.style.getPropertyValue('overflow-anchor')).toBe('');

    controller.dispose();
  });

  it('pauses idle trickle when scrollRoot is hidden and resumes when it becomes visible again', () => {
    installMockIntersectionObserver();
    const resizeCallbacks = new Map<Element, ResizeObserverCallback>();
    class MockResizeObserver {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        resizeCallbacks.set(target, this.callback);
      }
      unobserve(target: Element) {
        resizeCallbacks.delete(target);
      }
      disconnect() {
        for (const [el, cb] of resizeCallbacks) {
          if (cb === this.callback) resizeCallbacks.delete(el);
        }
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    let rootHeight = 0;
    const root = document.createElement('div');
    Object.defineProperty(root, 'clientHeight', {
      configurable: true,
      get: () => rootHeight,
    });
    root.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: rootHeight,
        left: 0,
        right: 800,
        width: 800,
        height: rootHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(root);

    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 50,
    });

    const admitted: string[] = [];
    const elOffscreen = makeDiagramEl(root, 1800);
    controller.register({ element: elOffscreen, admit: () => admitted.push('offscreen') });
    mockIOInstances[0].trigger([{ target: elOffscreen, isIntersecting: false, top: 1800 }]);

    vi.advanceTimersByTime(500);
    expect(admitted).toEqual([]);

    // Container becomes visible again -> ResizeObserver resumes idle trickle.
    rootHeight = 600;
    resizeCallbacks.get(root)?.([], {} as ResizeObserver);
    vi.advanceTimersByTime(200);
    expect(admitted).toEqual(['offscreen']);

    controller.dispose();
  });

  it('defers initial scan completion while scrollRoot is hidden and re-observes when shown', () => {
    installMockIntersectionObserver();
    const resizeCallbacks = new Map<Element, ResizeObserverCallback>();
    class MockResizeObserver {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        resizeCallbacks.set(target, this.callback);
      }
      unobserve(target: Element) {
        resizeCallbacks.delete(target);
      }
      disconnect() {
        for (const [el, cb] of resizeCallbacks) {
          if (cb === this.callback) resizeCallbacks.delete(el);
        }
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    let rootHeight = 0;
    const root = document.createElement('div');
    Object.defineProperty(root, 'clientHeight', {
      configurable: true,
      get: () => rootHeight,
    });
    root.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: rootHeight,
        left: 0,
        right: 800,
        width: 800,
        height: rootHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(root);

    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      initialIdleEnabled: false,
      initialScanFallbackMs: 200,
    });

    const admitted: string[] = [];
    const elVisible = makeDiagramEl(root, 100, 200);
    controller.register({ element: elVisible, admit: () => admitted.push('visible') });

    // An IO callback delivered while display:none (clientHeight === 0) must not
    // complete the initial scan or trigger early note reveal.
    mockIOInstances[0].trigger([{ target: elVisible, isIntersecting: false, top: 0 }]);
    vi.advanceTimersByTime(1000);
    expect(controller.hasCompletedInitialScan()).toBe(false);
    expect(admitted).toEqual([]);

    // Once the panel is shown (clientHeight > 0), ResizeObserver re-observes
    // deferred elements so IO delivers a real visibility scan and admits them.
    const observeAddSpy = vi.spyOn(mockIOInstances[0].observed, 'add');
    rootHeight = 600;
    resizeCallbacks.get(root)?.([], {} as ResizeObserver);
    expect(observeAddSpy).toHaveBeenCalledWith(elVisible);

    mockIOInstances[0].trigger([{ target: elVisible, isIntersecting: true, top: 100 }]);
    expect(controller.hasCompletedInitialScan()).toBe(true);
    vi.advanceTimersByTime(50);
    expect(admitted).toEqual(['visible']);

    controller.dispose();
  });

  it('uses configured rootMargin in initialScanFallback and defers observation for disconnected elements', async () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      rootMargin: '100px 0px',
      initialScanFallbackMs: 500,
      initialIdleEnabled: false,
    });

    const admitted: string[] = [];
    // Disconnected at registration time (simulates TipTap SvelteNodeView.mount).
    const elNear = document.createElement('div');
    elNear.getBoundingClientRect = () =>
      ({
        top: 680,
        bottom: 880,
        left: 0,
        right: 800,
        width: 800,
        height: 200,
        x: 0,
        y: 680,
        toJSON: () => ({}),
      }) as DOMRect;
    const elFar = makeDiagramEl(root, 750);

    controller.register({ element: elNear, admit: () => admitted.push('near') });
    controller.register({ element: elFar, admit: () => admitted.push('far') });

    // Disconnected element is not observed synchronously; observed on microtask.
    expect(mockIOInstances[0].observed.has(elNear)).toBe(false);
    root.appendChild(elNear);
    await Promise.resolve();
    expect(mockIOInstances[0].observed.has(elNear)).toBe(true);

    // IO never fires -> fallback uses rootMargin (100px): elNear (top 680 <= 700)
    // is admitted while elFar (top 750 > 700) stays deferred.
    vi.advanceTimersByTime(500);
    expect(controller.hasCompletedInitialScan()).toBe(true);
    vi.advanceTimersToNextTimer();
    expect(admitted).toEqual(['near']);

    controller.dispose();
  });

  it('falls back to immediate admission when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({ scrollRoot: root });

    const admitted: string[] = [];
    const el = makeDiagramEl(root, 2000);
    controller.register({ element: el, admit: () => admitted.push('d1') });

    expect(admitted).toEqual(['d1']);
    expect(controller.hasCompletedInitialScan()).toBe(true);
    expect(controller.hasDeferred()).toBe(false);

    controller.dispose();
  });

  it('estimates placeholder heights and caches measured heights', () => {
    const simple: DiagramPrimitive = {
      id: 'd-simple',
      type: 'diagram',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: 'agent',
      grammar: 'flowchart',
      model: {
        nodes: [
          { id: 'a', label: 'A', kind: 'step' },
          { id: 'b', label: 'B', kind: 'step' },
        ],
        edges: [{ id: 'e1', from: 'a', to: 'b' }],
      },
      baseView: { layout: { type: 'layered', direction: 'LR' } },
    };
    const stateful: DiagramPrimitive = {
      ...simple,
      id: 'd-stateful',
      states: [{ id: 's1', label: 'Step 1' }],
    };

    expect(estimateCustomDiagramHeight(simple)).toBe(240);
    expect(estimateCustomDiagramHeight(stateful)).toBe(328);
    expect(estimateMermaidDiagramHeight('')).toBe(0);
    expect(estimateMermaidDiagramHeight('flowchart LR\n  A --> B')).toBeGreaterThanOrEqual(200);
    expect(
      estimateMermaidDiagramHeight(
        'sequenceDiagram\n  A->>B: 1\n  B->>C: 2\n  C->>D: 3\n  D->>A: 4',
      ),
    ).toBeGreaterThanOrEqual(220);

    const key = diagramHeightCacheKey('custom', 'd-simple');
    expect(getCachedDiagramHeight(key)).toBeUndefined();
    recordDiagramHeight(key, 312.6);
    expect(getCachedDiagramHeight(key)).toBe(313);
  });

  it('formats custom diagram print summaries with nodes, directed edges/labels, groups, and states', () => {
    const diagram: DiagramPrimitive = {
      id: 'd-flow',
      type: 'diagram',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: 'agent',
      grammar: 'flowchart',
      model: {
        nodes: [
          { id: 'valid', label: 'Source valid?' },
          { id: 'inspect', label: 'Inspect diagram' },
          { id: 'repair', label: 'Inspect error source' },
        ],
        edges: [
          { id: 'e1', from: 'valid', to: 'inspect', label: 'yes' },
          { id: 'e2', from: 'valid', to: 'repair', label: 'no' },
          { id: 'e3', from: 'repair', to: 'valid', label: 'retry', flowDirection: 'backward' },
          { id: 'e4', from: 'inspect', to: 'repair', flowDirection: 'bidirectional' },
        ],
        groups: [{ id: 'g1', label: 'Review loop', nodeIds: ['valid', 'repair'] }],
      },
      baseView: { layout: { type: 'layered', direction: 'TB' } },
      states: [
        {
          id: 's1',
          label: 'Step 1',
          narrative: { title: 'Validate', text: 'Check diagram syntax first.' },
        },
      ],
    };

    const summary = formatCustomDiagramPrintSummary(diagram);
    expect(summary.nodes).toEqual(['Source valid?', 'Inspect diagram', 'Inspect error source']);
    expect(summary.edges).toEqual([
      'Source valid? → Inspect diagram: yes',
      'Source valid? → Inspect error source: no',
      'Inspect error source → Source valid?: retry',
      'Inspect diagram → Inspect error source',
    ]);
    expect(summary.groups).toEqual(['Review loop: Source valid?, Inspect error source']);
    expect(summary.states).toEqual(['Step 1 — Validate — Check diagram syntax first.']);
  });

  it('registers and unregisters controllers by editor element', () => {
    const editorEl = document.createElement('div');
    const controller = createNoteDiagramAdmissionController({ scrollRoot: null });
    const unregister = registerNoteDiagramController(editorEl, controller);

    expect(getNoteDiagramController(editorEl)).toBe(controller);
    unregister();
    expect(getNoteDiagramController(editorEl)).toBeUndefined();
    controller.dispose();
  });
});
