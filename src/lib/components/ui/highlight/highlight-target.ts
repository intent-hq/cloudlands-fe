import { store as appStore } from '$store/renderer/store';
import {
  selectUiHighlightDurationMs,
  selectUiHighlightToken,
} from '$store/renderer/slices/ui-highlight/ui-highlight-selectors';
import { UI_HIGHLIGHT_DURATION_MS } from '$store/renderer/slices/ui-highlight/ui-highlight-slice';

export type HighlightTargetParams = {
  id?: string;
};

const HIGHLIGHT_CLASS = 'ui-highlight-pulse-ring';

type UiHighlightSlice = (typeof appStore.state)['uiHighlight'];

const listenersById = new Map<string, Set<() => void>>();
let unsubscribeStore: (() => void) | null = null;
let prevUiHighlight: UiHighlightSlice | undefined;

function normalizeHighlightId(id: string | null | undefined): string {
  return (id ?? '').trim();
}

function handleStoreState(state: typeof appStore.state | undefined): void {
  const uiHighlight = state?.uiHighlight;
  if (uiHighlight === prevUiHighlight) return;
  const prevActive = prevUiHighlight?.activeById;
  prevUiHighlight = uiHighlight;

  const nextActive = uiHighlight?.activeById;
  if (!nextActive) return;

  for (const id of Object.keys(nextActive)) {
    const token = nextActive[id] ?? 0;
    if (token > 0 && token !== prevActive?.[id]) {
      const callbacks = listenersById.get(id);
      if (callbacks) {
        for (const callback of callbacks) callback();
      }
    }
  }
}

function ensureStoreSubscription(): void {
  if (unsubscribeStore || listenersById.size === 0) return;
  if (typeof appStore.getReadableState !== 'function') return;
  try {
    unsubscribeStore = appStore.getReadableState().subscribe(handleStoreState);
  } catch {
    // Preserve fail-soft behavior when appStore is uninitialized in isolated tests.
    unsubscribeStore = null;
  }
}

function teardownStoreSubscriptionIfEmpty(): void {
  if (listenersById.size > 0) return;
  if (unsubscribeStore) {
    try {
      unsubscribeStore();
    } catch {
      // Ignore unsubscribe errors during test teardown.
    }
    unsubscribeStore = null;
  }
  prevUiHighlight = undefined;
}

function registerListener(id: string, callback: () => void): void {
  if (!id) return;
  let callbacks = listenersById.get(id);
  if (!callbacks) {
    callbacks = new Set();
    listenersById.set(id, callbacks);
  }
  callbacks.add(callback);
  ensureStoreSubscription();
}

function unregisterListener(id: string, callback: () => void): void {
  if (!id) return;
  const callbacks = listenersById.get(id);
  if (!callbacks) return;
  callbacks.delete(callback);
  if (callbacks.size === 0) {
    listenersById.delete(id);
  }
  teardownStoreSubscriptionIfEmpty();
}

export function highlightTarget(node: HTMLElement, params: HighlightTargetParams = {}) {
  let highlightId = normalizeHighlightId(params.id ?? node.dataset.highlightId);
  let lastToken = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function clearPulse() {
    node.classList.remove(HIGHLIGHT_CLASS);
  }

  function applyPulse(durationMs?: number) {
    node.classList.remove(HIGHLIGHT_CLASS);
    void node.offsetWidth;
    node.classList.add(HIGHLIGHT_CLASS);

    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(clearPulse, durationMs ?? UI_HIGHLIGHT_DURATION_MS);
  }

  function syncHighlight() {
    if (!highlightId) return;
    let state: typeof appStore.state;
    try {
      state = appStore.state;
    } catch {
      return;
    }
    if (!state?.uiHighlight) return;
    const token = selectUiHighlightToken.select(state, highlightId);
    if (token > 0 && token !== lastToken) {
      lastToken = token;
      applyPulse(selectUiHighlightDurationMs.select(state, highlightId));
    }
  }

  if (highlightId) {
    registerListener(highlightId, syncHighlight);
    syncHighlight();
  }

  return {
    update(nextParams: HighlightTargetParams = {}) {
      const nextId = normalizeHighlightId(nextParams.id ?? node.dataset.highlightId);
      if (nextId === highlightId) return;
      unregisterListener(highlightId, syncHighlight);
      highlightId = nextId;
      lastToken = 0;
      clearPulse();
      if (highlightId) {
        registerListener(highlightId, syncHighlight);
        syncHighlight();
      }
    },
    destroy() {
      unregisterListener(highlightId, syncHighlight);
      if (timeout) clearTimeout(timeout);
      clearPulse();
    },
  };
}
