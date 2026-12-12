import type { DiagramPrimitive } from '$shared/types/notes-primitives';

const MAX_HEIGHT_CACHE_ENTRIES = 400;
const diagramHeightCache = new Map<string, number>();

export function diagramHeightCacheKey(kind: 'mermaid' | 'custom', sourceKey: string): string {
  return `${kind}:${sourceKey}`;
}

export function getCachedDiagramHeight(key: string): number | undefined {
  return diagramHeightCache.get(key);
}

export function recordDiagramHeight(key: string, height: number): void {
  if (!key || !Number.isFinite(height) || height <= 0) return;
  const rounded = Math.round(height);
  if (diagramHeightCache.has(key)) {
    diagramHeightCache.delete(key);
  } else if (diagramHeightCache.size >= MAX_HEIGHT_CACHE_ENTRIES) {
    const oldestKey = diagramHeightCache.keys().next().value;
    if (oldestKey !== undefined) diagramHeightCache.delete(oldestKey);
  }
  diagramHeightCache.set(key, rounded);
}

/** @internal */
export function clearDiagramHeightCache(): void {
  diagramHeightCache.clear();
}

export function estimateCustomDiagramHeight(diagram: DiagramPrimitive | null | undefined): number {
  if (!diagram) return 200;
  const nodeCount = diagram.model?.nodes?.length ?? 0;
  const hasStates = Boolean(diagram.states && diagram.states.length > 0);
  let baseHeight: number;
  if (nodeCount <= 4) baseHeight = 240;
  else if (nodeCount <= 8) baseHeight = 320;
  else if (nodeCount <= 14) baseHeight = 400;
  else baseHeight = 480;
  return hasStates ? baseHeight + 88 : baseHeight;
}

export function estimateMermaidDiagramHeight(code: string): number {
  const trimmed = code.trim();
  if (!trimmed) return 0;
  const lines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('%%'));
  const firstLine = lines[0]?.toLowerCase() ?? '';
  if (firstLine.startsWith('sequencediagram')) {
    return Math.min(480, Math.max(220, 160 + lines.length * 22));
  }
  return Math.min(440, Math.max(200, 160 + lines.length * 14));
}

interface DiagramAdmissionRegistration {
  element: HTMLElement;
  admit: () => void;
}

interface NoteDiagramAdmissionOptions {
  scrollRoot: HTMLElement | null;
  rootMargin?: string;
  idleDelayMs?: number;
  idleStepDelayMs?: number;
  scrollCooldownMs?: number;
  initialScanFallbackMs?: number;
  /** Whether background idle trickle starts enabled (defaults to true; notes defer until revealed). */
  initialIdleEnabled?: boolean;
}

export interface NoteDiagramAdmissionController {
  register(entry: DiagramAdmissionRegistration): () => void;
  admitNow(element: HTMLElement): void;
  admitAll(): Promise<void>;
  admitAllSync(): void;
  setIdleEnabled(enabled: boolean): void;
  isAdmitAllActive(): boolean;
  hasCompletedInitialScan(): boolean;
  hasPendingVisible(): boolean;
  hasDeferred(): boolean;
  isDeferred(element: HTMLElement): boolean;
  onStateChange(listener: () => void): () => void;
  reset(): void;
  dispose(): void;
}

interface InternalEntry {
  element: HTMLElement;
  admit: () => void;
  admitted: boolean;
  visible: boolean;
  observed: boolean;
  order: number;
}

type IdleHandle = { cancel: () => void };

function scheduleIdleWork(
  callback: (deadline: { timeRemaining: () => number; didTimeout: boolean }) => void,
  timeoutMs: number,
): IdleHandle {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const id = globalThis.requestIdleCallback(callback, { timeout: timeoutMs });
    return {
      cancel: () => {
        if (typeof globalThis.cancelIdleCallback === 'function') {
          globalThis.cancelIdleCallback(id);
        }
      },
    };
  }
  const timer = setTimeout(() => {
    callback({ timeRemaining: () => 50, didTimeout: true });
  }, 50);
  return {
    cancel: () => clearTimeout(timer),
  };
}

export function createNoteDiagramAdmissionController(
  options: NoteDiagramAdmissionOptions,
): NoteDiagramAdmissionController {
  const {
    scrollRoot,
    rootMargin = '250px 0px',
    idleDelayMs = 250,
    idleStepDelayMs = 80,
    scrollCooldownMs = 200,
    initialScanFallbackMs = 5000,
    initialIdleEnabled = true,
  } = options;

  const hasIntersectionObserver = typeof globalThis.IntersectionObserver === 'function';
  const entriesByElement = new Map<HTMLElement, InternalEntry>();
  const visibleQueue: InternalEntry[] = [];
  const stateChangeListeners = new Set<() => void>();
  const admitAllResolvers: Array<() => void> = [];

  let disposed = false;
  let seq = 0;
  let admitAllActive = false;
  let idleEnabled = initialIdleEnabled;
  let initialScanComplete = !hasIntersectionObserver;
  let lastScrollTime = 0;

  let visibleDrainTimer: ReturnType<typeof setTimeout> | null = null;
  let idleDelayTimer: ReturnType<typeof setTimeout> | null = null;
  let idleHandle: IdleHandle | null = null;
  let initialScanTimer: ReturnType<typeof setTimeout> | null = null;
  const scrollCompensationCleanups = new Set<() => void>();

  function notifyStateChange() {
    for (const listener of stateChangeListeners) {
      try {
        listener();
      } catch {
        // Keep other listeners running.
      }
    }
  }

  function resolveAdmitAllIfDone() {
    if (admitAllResolvers.length === 0) return;
    if (hasDeferredEntries()) return;
    const resolvers = admitAllResolvers.splice(0);
    for (const resolve of resolvers) resolve();
  }

  function hasDeferredEntries(): boolean {
    for (const entry of entriesByElement.values()) {
      if (!entry.admitted) return true;
    }
    return false;
  }

  function clearScheduledIdle() {
    if (idleDelayTimer !== null) {
      clearTimeout(idleDelayTimer);
      idleDelayTimer = null;
    }
    if (idleHandle !== null) {
      idleHandle.cancel();
      idleHandle = null;
    }
  }

  function clearScheduledVisibleDrain() {
    if (visibleDrainTimer !== null) {
      clearTimeout(visibleDrainTimer);
      visibleDrainTimer = null;
    }
  }

  function clearInitialScanTimer() {
    if (initialScanTimer !== null) {
      clearTimeout(initialScanTimer);
      initialScanTimer = null;
    }
  }

  function clearScrollCompensations() {
    for (const cleanup of scrollCompensationCleanups) cleanup();
    scrollCompensationCleanups.clear();
  }

  function enqueueVisible(entry: InternalEntry) {
    if (entry.admitted) return;
    if (!visibleQueue.includes(entry)) {
      visibleQueue.push(entry);
    }
  }

  function trackAboveViewportScrollCompensation(element: HTMLElement) {
    if (!scrollRoot || scrollRoot.scrollTop <= 0) return;
    const rootRect = scrollRoot.getBoundingClientRect();
    const initialRect = element.getBoundingClientRect();
    if (initialRect.bottom > rootRect.top) return;
    if (typeof globalThis.ResizeObserver !== 'function') return;

    let previousHeight = element.offsetHeight;
    let settled = false;
    const stop = () => {
      if (settled) return;
      settled = true;
      resizeObserver.disconnect();
      clearTimeout(expireTimer);
      scrollRoot.removeEventListener('wheel', stop);
      scrollRoot.removeEventListener('touchstart', stop);
      scrollCompensationCleanups.delete(stop);
    };
    const resizeObserver = new ResizeObserver(() => {
      if (settled || disposed) return;
      const currentHeight = element.offsetHeight;
      const delta = currentHeight - previousHeight;
      if (delta === 0) return;
      previousHeight = currentHeight;
      const currentRootRect = scrollRoot.getBoundingClientRect();
      const currentRect = element.getBoundingClientRect();
      if (currentRect.bottom <= currentRootRect.top && scrollRoot.scrollTop > 0) {
        scrollRoot.scrollTop = Math.max(0, scrollRoot.scrollTop + delta);
      } else {
        stop();
      }
    });
    resizeObserver.observe(element);
    scrollRoot.addEventListener('wheel', stop, { passive: true });
    scrollRoot.addEventListener('touchstart', stop, { passive: true });
    const expireTimer = setTimeout(stop, 800);
    scrollCompensationCleanups.add(stop);
  }

  function admitEntry(entry: InternalEntry, compensateScroll = false) {
    if (disposed || entry.admitted) return;
    if (compensateScroll) {
      trackAboveViewportScrollCompensation(entry.element);
    }
    entry.admitted = true;
    observer?.unobserve(entry.element);
    entry.admit();
    notifyStateChange();
    resolveAdmitAllIfDone();
  }

  function popNextVisible(): InternalEntry | undefined {
    while (visibleQueue.length > 0) {
      const candidate = visibleQueue.shift();
      if (
        candidate &&
        !candidate.admitted &&
        entriesByElement.get(candidate.element) === candidate
      ) {
        return candidate;
      }
    }
    return undefined;
  }

  function pickNextDeferredEntry(): { entry: InternalEntry; aboveViewport: boolean } | undefined {
    const deferred: InternalEntry[] = [];
    for (const entry of entriesByElement.values()) {
      if (!entry.admitted) deferred.push(entry);
    }
    if (deferred.length === 0) return undefined;

    if (!scrollRoot) {
      deferred.sort((a, b) => a.order - b.order);
      return { entry: deferred[0], aboveViewport: false };
    }

    const rootRect = scrollRoot.getBoundingClientRect();
    const belowOrInView: Array<{ entry: InternalEntry; distance: number }> = [];
    const aboveView: Array<{ entry: InternalEntry; distance: number }> = [];

    for (const entry of deferred) {
      const rect = entry.element.getBoundingClientRect();
      if (rect.bottom > rootRect.top) {
        const distance = rect.top >= rootRect.bottom ? rect.top - rootRect.bottom : 0;
        belowOrInView.push({ entry, distance });
      } else {
        aboveView.push({ entry, distance: rootRect.top - rect.bottom });
      }
    }

    if (belowOrInView.length > 0) {
      belowOrInView.sort((a, b) => a.distance - b.distance || a.entry.order - b.entry.order);
      return { entry: belowOrInView[0].entry, aboveViewport: false };
    }

    aboveView.sort((a, b) => a.distance - b.distance || a.entry.order - b.entry.order);
    return { entry: aboveView[0].entry, aboveViewport: true };
  }

  function scheduleIdleTrickle(delayMs = idleDelayMs) {
    if (disposed || !idleEnabled || admitAllActive || visibleDrainTimer !== null) return;
    if (!hasDeferredEntries()) return;
    // Pause background trickle while the scroll container is hidden (e.g. background tab).
    if (scrollRoot && scrollRoot.clientHeight === 0) return;

    clearScheduledIdle();
    idleDelayTimer = setTimeout(() => {
      idleDelayTimer = null;
      if (disposed || !idleEnabled || admitAllActive || visibleDrainTimer !== null) return;
      if (scrollRoot && scrollRoot.clientHeight === 0) return;

      const elapsedSinceScroll = Date.now() - lastScrollTime;
      if (lastScrollTime > 0 && elapsedSinceScroll < scrollCooldownMs) {
        scheduleIdleTrickle(scrollCooldownMs - elapsedSinceScroll);
        return;
      }

      idleHandle = scheduleIdleWork((deadline) => {
        idleHandle = null;
        if (disposed || !idleEnabled || admitAllActive || visibleDrainTimer !== null) return;
        if (scrollRoot && scrollRoot.clientHeight === 0) return;

        const nowSinceScroll = Date.now() - lastScrollTime;
        if (lastScrollTime > 0 && nowSinceScroll < scrollCooldownMs) {
          scheduleIdleTrickle(scrollCooldownMs - nowSinceScroll);
          return;
        }

        if (!deadline.didTimeout && deadline.timeRemaining() < 12) {
          scheduleIdleTrickle(idleStepDelayMs);
          return;
        }

        const next = pickNextDeferredEntry();
        if (!next) return;

        admitEntry(next.entry, next.aboveViewport);
        if (hasDeferredEntries()) {
          scheduleIdleTrickle(idleStepDelayMs);
        }
      }, 500);
    }, delayMs);
  }

  function scheduleVisibleDrain() {
    if (disposed || visibleDrainTimer !== null) return;
    clearScheduledIdle();
    visibleDrainTimer = setTimeout(() => {
      visibleDrainTimer = null;
      if (disposed) return;

      const nextVisible = popNextVisible();
      if (nextVisible) {
        admitEntry(nextVisible);
        if (visibleQueue.length > 0 || (admitAllActive && hasDeferredEntries())) {
          scheduleVisibleDrain();
        } else if (hasDeferredEntries()) {
          scheduleIdleTrickle(idleDelayMs);
        }
        return;
      }

      if (admitAllActive) {
        const nextDeferred = pickNextDeferredEntry();
        if (nextDeferred) {
          admitEntry(nextDeferred.entry, nextDeferred.aboveViewport);
          if (hasDeferredEntries()) {
            scheduleVisibleDrain();
          }
          return;
        }
        resolveAdmitAllIfDone();
        return;
      }

      if (hasDeferredEntries()) {
        scheduleIdleTrickle(idleDelayMs);
      }
    }, 0);
  }

  const handleScroll = () => {
    lastScrollTime = Date.now();
    if (idleDelayTimer !== null || idleHandle !== null) {
      clearScheduledIdle();
      scheduleIdleTrickle(scrollCooldownMs);
    }
  };

  scrollRoot?.addEventListener('scroll', handleScroll, { passive: true });

  const observer = hasIntersectionObserver
    ? new IntersectionObserver(
        (ioEntries) => {
          if (disposed) return;
          const newlyVisible: Array<{ entry: InternalEntry; top: number }> = [];

          for (const ioEntry of ioEntries) {
            const target = ioEntry.target as HTMLElement;
            const entry = entriesByElement.get(target);
            if (!entry || entry.admitted) continue;
            entry.observed = true;
            entry.visible = ioEntry.isIntersecting;
            if (ioEntry.isIntersecting) {
              newlyVisible.push({ entry, top: ioEntry.boundingClientRect.top });
            }
          }

          if (newlyVisible.length > 0) {
            newlyVisible.sort((a, b) => a.top - b.top || a.entry.order - b.entry.order);
            for (const item of newlyVisible) {
              enqueueVisible(item.entry);
            }
          }

          if (!initialScanComplete) {
            initialScanComplete = true;
            clearInitialScanTimer();
          }

          notifyStateChange();

          if (visibleQueue.length > 0) {
            scheduleVisibleDrain();
          } else if (hasDeferredEntries()) {
            scheduleIdleTrickle(idleDelayMs);
          }
        },
        {
          root: scrollRoot,
          rootMargin,
          threshold: 0,
        },
      )
    : null;

  function armInitialScanFallback() {
    if (!hasIntersectionObserver || initialScanComplete || initialScanTimer !== null) return;
    initialScanTimer = setTimeout(() => {
      initialScanTimer = null;
      if (disposed || initialScanComplete) return;
      if (scrollRoot && scrollRoot.clientHeight > 0) {
        const rootRect = scrollRoot.getBoundingClientRect();
        const margin = 250;
        const visibleFallback: Array<{ entry: InternalEntry; top: number }> = [];
        for (const entry of entriesByElement.values()) {
          if (entry.admitted) continue;
          const rect = entry.element.getBoundingClientRect();
          if (rect.bottom >= rootRect.top - margin && rect.top <= rootRect.bottom + margin) {
            entry.visible = true;
            visibleFallback.push({ entry, top: rect.top });
          }
        }
        visibleFallback.sort((a, b) => a.top - b.top || a.entry.order - b.entry.order);
        for (const item of visibleFallback) enqueueVisible(item.entry);
      }
      initialScanComplete = true;
      notifyStateChange();
      if (visibleQueue.length > 0) {
        scheduleVisibleDrain();
      } else if (hasDeferredEntries()) {
        scheduleIdleTrickle(idleDelayMs);
      }
    }, initialScanFallbackMs);
  }

  return {
    register(registration) {
      const { element, admit } = registration;
      const entry: InternalEntry = {
        element,
        admit,
        admitted: false,
        visible: false,
        observed: false,
        order: ++seq,
      };
      entriesByElement.set(element, entry);

      if (disposed || !hasIntersectionObserver) {
        entry.admitted = true;
        admit();
        return () => {
          entriesByElement.delete(element);
        };
      }

      if (admitAllActive) {
        enqueueVisible(entry);
        scheduleVisibleDrain();
      } else {
        armInitialScanFallback();
        // TipTap node views run Svelte onMount before ProseMirror attaches
        // nodeView.dom to .ProseMirror. Wait until the element is connected so
        // IntersectionObserver evaluates real geometry against scrollRoot rather
        // than reporting a transient disconnected false intersection.
        if (element.isConnected) {
          observer?.observe(element);
        } else {
          queueMicrotask(() => {
            if (disposed || entry.admitted) return;
            if (entriesByElement.get(element) !== entry) return;
            observer?.observe(element);
          });
        }
      }

      return () => {
        if (entriesByElement.get(element) === entry) {
          entriesByElement.delete(element);
        }
        observer?.unobserve(element);
        const queuedIndex = visibleQueue.indexOf(entry);
        if (queuedIndex !== -1) visibleQueue.splice(queuedIndex, 1);
        resolveAdmitAllIfDone();
        notifyStateChange();
      };
    },

    admitNow(element) {
      if (disposed) return;
      const entry = entriesByElement.get(element);
      if (!entry || entry.admitted) return;
      admitEntry(entry);
    },

    admitAll() {
      if (disposed || !hasDeferredEntries()) {
        admitAllActive = true;
        return Promise.resolve();
      }
      admitAllActive = true;
      clearScheduledIdle();
      scheduleVisibleDrain();
      return new Promise<void>((resolve) => {
        if (!hasDeferredEntries()) {
          resolve();
        } else {
          admitAllResolvers.push(resolve);
        }
      });
    },

    admitAllSync() {
      if (disposed) return;
      admitAllActive = true;
      clearScheduledIdle();
      clearScheduledVisibleDrain();
      const pending = [...entriesByElement.values()]
        .filter((entry) => !entry.admitted)
        .sort((a, b) => a.order - b.order);
      for (const entry of pending) {
        admitEntry(entry);
      }
      resolveAdmitAllIfDone();
    },

    setIdleEnabled(enabled) {
      if (disposed || idleEnabled === enabled) return;
      idleEnabled = enabled;
      if (!enabled) {
        clearScheduledIdle();
      } else if (visibleQueue.length === 0 && !admitAllActive && hasDeferredEntries()) {
        scheduleIdleTrickle(idleDelayMs);
      }
    },

    isAdmitAllActive() {
      return admitAllActive;
    },

    hasCompletedInitialScan() {
      return initialScanComplete || entriesByElement.size === 0;
    },

    hasPendingVisible() {
      for (const entry of visibleQueue) {
        if (!entry.admitted && entriesByElement.get(entry.element) === entry) {
          return true;
        }
      }
      for (const entry of entriesByElement.values()) {
        if (entry.visible && !entry.admitted) return true;
      }
      return false;
    },

    hasDeferred() {
      return hasDeferredEntries();
    },

    isDeferred(element) {
      const entry = entriesByElement.get(element);
      return Boolean(entry && !entry.admitted);
    },

    onStateChange(listener) {
      stateChangeListeners.add(listener);
      return () => {
        stateChangeListeners.delete(listener);
      };
    },

    reset() {
      admitAllActive = false;
      idleEnabled = initialIdleEnabled;
      initialScanComplete = !hasIntersectionObserver;
      visibleQueue.length = 0;
      clearScheduledVisibleDrain();
      clearScheduledIdle();
      clearInitialScanTimer();
      clearScrollCompensations();
      const resolvers = admitAllResolvers.splice(0);
      for (const resolve of resolvers) resolve();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      visibleQueue.length = 0;
      clearScheduledVisibleDrain();
      clearScheduledIdle();
      clearInitialScanTimer();
      clearScrollCompensations();
      observer?.disconnect();
      scrollRoot?.removeEventListener('scroll', handleScroll);
      entriesByElement.clear();
      stateChangeListeners.clear();
      const resolvers = admitAllResolvers.splice(0);
      for (const resolve of resolvers) resolve();
    },
  };
}

const noteDiagramControllers = new WeakMap<Element, NoteDiagramAdmissionController>();

export function registerNoteDiagramController(
  editorElement: Element,
  controller: NoteDiagramAdmissionController,
): () => void {
  noteDiagramControllers.set(editorElement, controller);
  return () => {
    if (noteDiagramControllers.get(editorElement) === controller) {
      noteDiagramControllers.delete(editorElement);
    }
  };
}

export function getNoteDiagramController(
  editorElement:
    Element | { mount: HTMLElement } | ((editor: HTMLElement) => void) | null | undefined,
): NoteDiagramAdmissionController | undefined {
  if (!editorElement || typeof editorElement === 'function') return undefined;
  const target = editorElement instanceof Element ? editorElement : editorElement.mount;
  return target ? noteDiagramControllers.get(target) : undefined;
}
