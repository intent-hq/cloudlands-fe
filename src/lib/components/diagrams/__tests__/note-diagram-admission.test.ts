// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiagramPrimitive } from '$shared/types/notes-primitives';
import {
  clearDiagramHeightCache,
  createNoteDiagramAdmissionController,
  diagramHeightCacheKey,
  estimateCustomDiagramHeight,
  estimateMermaidDiagramHeight,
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

  it('cancels queued offscreen admissions on dispose and reset (rapid navigation)', () => {
    installMockIntersectionObserver();
    const root = makeScrollRoot(600);
    const controller = createNoteDiagramAdmissionController({
      scrollRoot: root,
      idleDelayMs: 100,
    });

    const admitted: string[] = [];
    const el1 = makeDiagramEl(root, 40);
    const el2 = makeDiagramEl(root, 1800);
    controller.register({ element: el1, admit: () => admitted.push('d1') });
    controller.register({ element: el2, admit: () => admitted.push('d2') });

    mockIOInstances[0].trigger([
      { target: el1, isIntersecting: true, top: 40 },
      { target: el2, isIntersecting: false, top: 1800 },
    ]);

    vi.advanceTimersByTime(0);
    expect(admitted).toEqual(['d1']);

    controller.dispose();
    vi.advanceTimersByTime(2000);
    expect(admitted).toEqual(['d1']);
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
