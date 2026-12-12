import { scriptBrowserUrl } from '$features/scripts/utils/running-script-browser-target';
import type { ScriptListEntry } from '$features/scripts/types';
import type { ScriptOperationState } from '$store/renderer/slices/scripts/scripts-types';
import { m } from '$shared/paraglide/messages.js';

export interface BrowserScriptRecovery {
  scriptId: string;
  name: string;
  running: boolean;
  busy: boolean;
  onRestart: () => void;
}

export interface ScriptRestartWait {
  scriptId: string;
  prevStartedAt: string | null;
  sawTransition: boolean;
}

export type ScriptRestartStep =
  | { kind: 'wait'; next: ScriptRestartWait }
  | { kind: 'wait-for-url'; next: ScriptRestartWait }
  | { kind: 'reload'; targetUrl: string }
  | { kind: 'cancel' };

/**
 * Advance the post-click wait after starting or restarting a backing script.
 * Requires either an observed lifecycle transition (`starting`/`restarting`) or
 * a newer `startedAt` timestamp before treating a `running` script as ready, so
 * restarting an already-running script never reloads synchronously before the
 * restart begins.
 */
export function stepScriptRestartWait(
  wait: ScriptRestartWait,
  script: ScriptListEntry | undefined,
  operation: ScriptOperationState | undefined,
): ScriptRestartStep {
  if (!script) return { kind: 'cancel' };
  if (operation?.error && !operation.pending) return { kind: 'cancel' };

  const status = script.runtime.status;
  if (status === 'starting' || status === 'restarting') {
    return { kind: 'wait', next: { ...wait, sawTransition: true } };
  }
  if (status === 'running') {
    const restarted =
      wait.sawTransition ||
      (script.runtime.startedAt != null && script.runtime.startedAt !== wait.prevStartedAt);
    if (!restarted) return { kind: 'wait', next: wait };
    const targetUrl = scriptBrowserUrl(script.runtime);
    if (targetUrl) return { kind: 'reload', targetUrl };
    return { kind: 'wait-for-url', next: { ...wait, sawTransition: true } };
  }
  if (wait.sawTransition) return { kind: 'cancel' };
  return { kind: 'wait', next: wait };
}

/**
 * Rebase a tab's current path/query/hash onto a restarted script's current
 * origin so a port change (e.g. 4321 → 4322) navigates to the new server
 * instead of retrying the stale port. Preserves an explicit `daemon.localhost`
 * alias when the tab used one.
 */
export function resolveRecoveredTabUrl(
  currentUrl: string | undefined,
  scriptTargetUrl: string | undefined,
): string | undefined {
  const targetTrimmed = scriptTargetUrl?.trim();
  if (!targetTrimmed) return currentUrl;
  let target: URL;
  try {
    target = new URL(targetTrimmed);
  } catch {
    return currentUrl;
  }
  const currentTrimmed = currentUrl?.trim();
  if (!currentTrimmed) return target.toString();
  let current: URL;
  try {
    current = new URL(currentTrimmed);
  } catch {
    return target.toString();
  }
  const next = new URL(target.toString());
  if (current.hostname.toLowerCase() === 'daemon.localhost') {
    next.hostname = 'daemon.localhost';
  }
  if (current.pathname && current.pathname !== '/') {
    next.pathname = current.pathname;
  }
  next.search = current.search;
  next.hash = current.hash;
  return next.toString();
}

export function formatBrowserLoadError(
  errorCode: number | undefined,
  errorDescription: string | undefined,
  failedUrl: string | undefined,
): string {
  const isLocalhost =
    failedUrl?.includes('localhost') ||
    failedUrl?.includes('127.0.0.1') ||
    failedUrl?.includes('[::1]');
  if (errorCode === -102 && isLocalhost) {
    const port = failedUrl?.match(/:(\d+)/)?.[1];
    return port
      ? m.browser_embedded_localhostRefusedPort_error({ port })
      : m.browser_embedded_localhostRefused_error();
  }
  return errorDescription || m.browser_embedded_loadFailed_error();
}
