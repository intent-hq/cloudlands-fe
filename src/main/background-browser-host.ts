/**
 * Hidden background browser host windows (intent-hq/intent#11974).
 *
 * When a connected desktop client has no open window/renderer running the
 * workspace shell for a backend (for example on macOS after all windows are
 * closed, or a connected backend not in any open frame), agent `browser.exec`
 * ops spin up one hidden host window bound to that backend so background
 * workspace hosting and OffscreenWebviewHost still work without showing a
 * visible window.
 *
 * Dependency-light on purpose, like offscreen-window.ts and
 * machine-rail-state.ts, so main modules can check identity or trigger startup
 * without importing window.ts's module graph.
 */

import type { BrowserWindow as BrowserWindowType } from 'electron';

type BackgroundHostCreator = (backendId: string) => Promise<BrowserWindowType | null>;

const backgroundHostWindows = new WeakSet<BrowserWindowType>();
const hostsByBackend = new Map<string, BrowserWindowType>();
const pendingStarts = new Map<string, Promise<boolean>>();
const backendDestroyGeneration = new Map<string, number>();
let globalDestroyGeneration = 0;
let creatingBackgroundHost = 0;
let hostCreator: BackgroundHostCreator | null = null;

function currentDestroyGeneration(backendId: string): { global: number; backend: number } {
  return {
    global: globalDestroyGeneration,
    backend: backendDestroyGeneration.get(backendId) ?? 0,
  };
}

/** Whether `window` is a hidden background browser host (excluded from visible app windows). */
export function isBackgroundBrowserHostWindow(window: BrowserWindowType): boolean {
  return backgroundHostWindows.has(window);
}

/**
 * True while `new BrowserWindow(...)` is synchronously constructing a hidden
 * background browser host. Electron fires `browser-window-created` inside the
 * constructor before callers can mark the instance, so listeners check this
 * alongside `isBackgroundBrowserHostWindow(window)`.
 */
export function isCreatingBackgroundBrowserHost(): boolean {
  return creatingBackgroundHost > 0;
}

/** Run a synchronous `BrowserWindow` construction under the background-host creation guard. */
export function runWhileCreatingBackgroundBrowserHost<T>(create: () => T): T {
  creatingBackgroundHost += 1;
  try {
    return create();
  } finally {
    creatingBackgroundHost -= 1;
  }
}

/** Register `window` as the hidden background browser host for `backendId`. */
export function markBackgroundBrowserHostWindow(
  window: BrowserWindowType,
  backendId: string,
): void {
  backgroundHostWindows.add(window);
  hostsByBackend.set(backendId, window);
  window.once('closed', () => {
    if (hostsByBackend.get(backendId) === window) {
      hostsByBackend.delete(backendId);
    }
  });
}

/** Wire the window factory from main/index.ts. */
export function setBackgroundBrowserHostCreator(creator: BackgroundHostCreator | null): void {
  hostCreator = creator;
}

/**
 * Ensure a hidden background browser host window exists for `backendId`.
 * Deduplicates concurrent starts per backend and returns whether a host window
 * is running (false when no creator is registered or creation failed).
 */
export async function startBackgroundBrowserHost(backendId: string): Promise<boolean> {
  const existing = hostsByBackend.get(backendId);
  if (existing && !existing.isDestroyed()) return true;
  if (!hostCreator) return false;
  const inflight = pendingStarts.get(backendId);
  if (inflight) return inflight;
  const creator = hostCreator;
  const startGen = currentDestroyGeneration(backendId);
  let pending: Promise<boolean> | null = null;
  pending = (async () => {
    try {
      const window = await creator(backendId);
      if (!window || window.isDestroyed()) return false;
      const nowGen = currentDestroyGeneration(backendId);
      if (nowGen.global !== startGen.global || nowGen.backend !== startGen.backend) {
        if (hostsByBackend.get(backendId) === window) {
          hostsByBackend.delete(backendId);
        }
        window.destroy();
        return false;
      }
      if (hostsByBackend.get(backendId) !== window) {
        markBackgroundBrowserHostWindow(window, backendId);
      }
      return true;
    } catch {
      return false;
    } finally {
      if (pendingStarts.get(backendId) === pending) {
        pendingStarts.delete(backendId);
      }
    }
  })();
  pendingStarts.set(backendId, pending);
  return pending;
}

/** Backend ids currently backed by a hidden background browser host window. */
export function getBackgroundBrowserHostBackendIds(): string[] {
  return [...hostsByBackend.keys()];
}

/** Destroy the hidden background browser host for `backendId`, if any. */
export function destroyBackgroundBrowserHost(backendId: string): void {
  backendDestroyGeneration.set(backendId, (backendDestroyGeneration.get(backendId) ?? 0) + 1);
  pendingStarts.delete(backendId);
  const window = hostsByBackend.get(backendId);
  hostsByBackend.delete(backendId);
  if (window && !window.isDestroyed()) {
    window.destroy();
  }
}

/** Destroy every live hidden background browser host window (shutdown / non-macOS last close). */
export function destroyAllBackgroundBrowserHosts(): void {
  globalDestroyGeneration += 1;
  pendingStarts.clear();
  for (const backendId of [...hostsByBackend.keys()]) {
    destroyBackgroundBrowserHost(backendId);
  }
}

/** @internal Test-only reset of module state. */
export function __resetBackgroundBrowserHostForTesting(): void {
  hostCreator = null;
  hostsByBackend.clear();
  pendingStarts.clear();
  backendDestroyGeneration.clear();
  globalDestroyGeneration = 0;
  creatingBackgroundHost = 0;
}
