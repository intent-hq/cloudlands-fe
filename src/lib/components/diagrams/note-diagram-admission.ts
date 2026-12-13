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

interface DiagramPrintSummary {
  nodes: string[];
  edges: string[];
  groups: string[];
  states: string[];
}

export function formatCustomDiagramPrintSummary(
  diagram: DiagramPrimitive | null | undefined,
): DiagramPrintSummary {
  if (!diagram) return { nodes: [], edges: [], groups: [], states: [] };
  const nodeLabelById = new Map<string, string>();
  const nodes: string[] = [];
  for (const node of diagram.model?.nodes ?? []) {
    const label = node.label?.trim() || node.id;
    nodeLabelById.set(node.id, label);
    if (label) nodes.push(label);
  }
  const edges: string[] = [];
  for (const edge of diagram.model?.edges ?? []) {
    const from = nodeLabelById.get(edge.from) ?? edge.from;
    const to = nodeLabelById.get(edge.to) ?? edge.to;
    const edgeLabel = edge.label?.trim();
    edges.push(edgeLabel ? `${from} → ${to}: ${edgeLabel}` : `${from} → ${to}`);
  }
  const groups: string[] = [];
  for (const group of diagram.model?.groups ?? []) {
    const label = group.label?.trim() || group.id;
    const members = (group.nodeIds ?? []).map((id) => nodeLabelById.get(id) ?? id).filter(Boolean);
    groups.push(members.length > 0 ? `${label}: ${members.join(', ')}` : label);
  }
  const states: string[] = [];
  for (const state of diagram.states ?? []) {
    const parts: string[] = [];
    if (state.label?.trim()) parts.push(state.label.trim());
    if (typeof state.narrative === 'string') {
      if (state.narrative.trim()) parts.push(state.narrative.trim());
    } else if (state.narrative) {
      if (state.narrative.title?.trim()) parts.push(state.narrative.title.trim());
      if (state.narrative.text?.trim()) parts.push(state.narrative.text.trim());
    }
    if (parts.length > 0) states.push(parts.join(' — '));
  }
  return { nodes, edges, groups, states };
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
  order: number;
}

function parseVerticalRootMarginPx(rootMargin: string, fallback: number): number {
  const firstToken = rootMargin.trim().split(/\s+/)[0];
  if (!firstToken) return fallback;
  const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(firstToken);
  if (!match) return fallback;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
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
  let activeScrollAnchorSuppressions = 0;
  let savedOverflowAnchor: { value: string; priority: string } | null = null;
  let ignoreProgrammaticScroll = false;
  let programmaticScrollTop = 0;

  function suppressScrollAnchoring() {
    if (!scrollRoot) return;
    if (activeScrollAnchorSuppressions === 0) {
      savedOverflowAnchor = {
        value: scrollRoot.style.getPropertyValue('overflow-anchor'),
        priority: scrollRoot.style.getPropertyPriority('overflow-anchor'),
      };
      scrollRoot.style.setProperty('overflow-anchor', 'none');
    }
    activeScrollAnchorSuppressions += 1;
  }

  function releaseScrollAnchoring() {
    if (!scrollRoot || activeScrollAnchorSuppressions === 0) return;
    activeScrollAnchorSuppressions -= 1;
    if (activeScrollAnchorSuppressions === 0) {
      if (savedOverflowAnchor?.value) {
        scrollRoot.style.setProperty(
          'overflow-anchor',
          savedOverflowAnchor.value,
          savedOverflowAnchor.priority,
        );
      } else {
        scrollRoot.style.removeProperty('overflow-anchor');
      }
      savedOverflowAnchor = null;
    }
  }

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
    if (hasDeferredEntries()) return;
    admitAllActive = false;
    if (admitAllResolvers.length === 0) return;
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

    // Disable browser scroll anchoring while we own above-viewport height
    // compensation so Chromium does not double-adjust scrollTop.
    suppressScrollAnchoring();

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
      releaseScrollAnchoring();
    };
    const resizeObserver = new ResizeObserver(() => {
      if (settled || disposed) return;
      if (!element.isConnected) {
        stop();
        return;
      }
      const currentHeight = element.offsetHeight;
      const delta = currentHeight - previousHeight;
      if (delta === 0) return;
      previousHeight = currentHeight;
      const currentRootRect = scrollRoot.getBoundingClientRect();
      const currentRect = element.getBoundingClientRect();
      // With overflow-anchor disabled, growth expands downward from the same
      // top edge; use pre-resize bottom so a diagram that grows past
      // rootRect.top still gets compensated instead of jumping the viewport.
      const preResizeBottom = currentRect.bottom - delta;
      if (preResizeBottom <= currentRootRect.top + 1 && scrollRoot.scrollTop > 0) {
        const nextScrollTop = Math.max(0, scrollRoot.scrollTop + delta);
        programmaticScrollTop = nextScrollTop;
        ignoreProgrammaticScroll = true;
        scrollRoot.scrollTop = nextScrollTop;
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
    if (
      ignoreProgrammaticScroll &&
      scrollRoot &&
      Math.abs(scrollRoot.scrollTop - programmaticScrollTop) <= 1
    ) {
      ignoreProgrammaticScroll = false;
      return;
    }
    ignoreProgrammaticScroll = false;
    lastScrollTime = Date.now();
    if (
      idleDelayTimer !== null ||
      idleHandle !== null ||
      (idleEnabled && !admitAllActive && visibleDrainTimer === null && hasDeferredEntries())
    ) {
      clearScheduledIdle();
      scheduleIdleTrickle(scrollCooldownMs);
    }
  };

  scrollRoot?.addEventListener('scroll', handleScroll, { passive: true });

  let lastScrollRootHeight = scrollRoot?.clientHeight ?? 0;
  const scrollRootResizeObserver =
    scrollRoot && typeof globalThis.ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (disposed) return;
          const nextHeight = scrollRoot.clientHeight;
          const becameVisible = lastScrollRootHeight === 0 && nextHeight > 0;
          lastScrollRootHeight = nextHeight;
          if (!becameVisible) return;
          if (!initialScanComplete && hasDeferredEntries()) {
            for (const entry of entriesByElement.values()) {
              if (entry.admitted) continue;
              entry.visible = false;
              observer?.unobserve(entry.element);
              observeEntryWhenConnected(entry);
            }
            armInitialScanFallback();
          }
          if (
            idleEnabled &&
            !admitAllActive &&
            visibleDrainTimer === null &&
            hasDeferredEntries()
          ) {
            scheduleIdleTrickle(idleDelayMs);
          }
        })
      : null;
  if (scrollRoot) {
    scrollRootResizeObserver?.observe(scrollRoot);
  }

  function isScrollRootHidden(): boolean {
    return Boolean(scrollRoot && scrollRootResizeObserver && scrollRoot.clientHeight === 0);
  }

  const observer = hasIntersectionObserver
    ? new IntersectionObserver(
        (ioEntries) => {
          if (disposed) return;
          if (isScrollRootHidden()) {
            clearInitialScanTimer();
            return;
          }
          const newlyVisible: Array<{ entry: InternalEntry; top: number }> = [];

          for (const ioEntry of ioEntries) {
            const target = ioEntry.target as HTMLElement;
            const entry = entriesByElement.get(target);
            if (!entry || entry.admitted) continue;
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
    if (
      !hasIntersectionObserver ||
      initialScanComplete ||
      initialScanTimer !== null ||
      isScrollRootHidden()
    )
      return;
    initialScanTimer = setTimeout(() => {
      initialScanTimer = null;
      if (disposed || initialScanComplete || isScrollRootHidden()) return;
      if (scrollRoot && scrollRoot.clientHeight > 0) {
        const rootRect = scrollRoot.getBoundingClientRect();
        const margin = parseVerticalRootMarginPx(rootMargin, 250);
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

  function observeEntryWhenConnected(entry: InternalEntry) {
    if (!observer) return;
    // TipTap node views run Svelte onMount before ProseMirror attaches
    // nodeView.dom to .ProseMirror. Wait until the element is connected so
    // IntersectionObserver evaluates real geometry against scrollRoot rather
    // than reporting a transient disconnected false intersection.
    if (entry.element.isConnected) {
      observer.observe(entry.element);
    } else {
      queueMicrotask(() => {
        if (disposed || entry.admitted) return;
        if (entriesByElement.get(entry.element) !== entry) return;
        observer.observe(entry.element);
      });
    }
  }

  return {
    register(registration) {
      const { element, admit } = registration;
      const entry: InternalEntry = {
        element,
        admit,
        admitted: false,
        visible: false,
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
        observeEntryWhenConnected(entry);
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
      if (disposed) return Promise.resolve();
      if (!hasDeferredEntries()) {
        return Promise.resolve();
      }
      admitAllActive = true;
      clearScheduledIdle();
      scheduleVisibleDrain();
      return new Promise<void>((resolve) => {
        if (!hasDeferredEntries()) {
          admitAllActive = false;
          resolve();
        } else {
          admitAllResolvers.push(resolve);
        }
      });
    },

    admitAllSync() {
      if (disposed) return;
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
      return initialScanComplete || !hasDeferredEntries();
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
      if (disposed) return;
      admitAllActive = false;
      idleEnabled = initialIdleEnabled;
      initialScanComplete = !hasIntersectionObserver;
      lastScrollRootHeight = scrollRoot?.clientHeight ?? 0;
      visibleQueue.length = 0;
      clearScheduledVisibleDrain();
      clearScheduledIdle();
      clearInitialScanTimer();
      clearScrollCompensations();
      const resolvers = admitAllResolvers.splice(0);
      for (const resolve of resolvers) resolve();

      // Re-observe surviving unadmitted entries (e.g. reused ProseMirror
      // NodeViews or identical-HTML note switches) so IntersectionObserver
      // delivers a fresh scan and note reveal cannot deadlock.
      let hasSurvivingDeferred = false;
      for (const entry of entriesByElement.values()) {
        if (entry.admitted) continue;
        hasSurvivingDeferred = true;
        entry.visible = false;
        observer?.unobserve(entry.element);
        observeEntryWhenConnected(entry);
      }
      if (hasSurvivingDeferred) {
        armInitialScanFallback();
      }
      notifyStateChange();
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
      scrollRootResizeObserver?.disconnect();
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
