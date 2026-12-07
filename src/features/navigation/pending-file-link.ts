import { parseFilePathLineSuffix } from '$shared/utils/link-helpers';

export interface FileLinkLoadingTarget {
  readonly isConnected: boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

interface PendingClickEntry {
  element: FileLinkLoadingTarget;
  registeredAt: number;
}

const REGISTRATION_TTL_MS = 10_000;
const LOADING_SAFETY_TIMEOUT_MS = 30_000;

const pendingClicks = new Map<string, PendingClickEntry[]>();
const activeLoadingCounts = new WeakMap<FileLinkLoadingTarget, number>();

function normalizeFileLinkKey(workspaceId: string, filePath: string): string {
  const basePath = parseFilePathLineSuffix(filePath.trim()).path;
  const normalized = basePath
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
  return `${workspaceId}\0${normalized}`;
}

function pruneStaleRegistrations(now: number): void {
  for (const [key, entries] of pendingClicks.entries()) {
    const fresh = entries.filter(
      (entry) => entry.element.isConnected && now - entry.registeredAt <= REGISTRATION_TTL_MS,
    );
    if (fresh.length === 0) {
      pendingClicks.delete(key);
    } else if (fresh.length !== entries.length) {
      pendingClicks.set(key, fresh);
    }
  }
}

function popRegisteredElement(workspaceId: string, filePath: string): FileLinkLoadingTarget | null {
  const now = Date.now();
  pruneStaleRegistrations(now);
  const key = normalizeFileLinkKey(workspaceId, filePath);
  const entries = pendingClicks.get(key);
  if (!entries || entries.length === 0) return null;

  while (entries.length > 0) {
    const next = entries.shift();
    if (entries.length === 0) pendingClicks.delete(key);
    if (next && next.element.isConnected && now - next.registeredAt <= REGISTRATION_TTL_MS) {
      return next.element;
    }
  }
  return null;
}

export function findClickableFileLinkElement(
  target: EventTarget | null | undefined,
): HTMLElement | null {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return null;
  return target.closest<HTMLElement>('a, [data-mention], code[data-file-path], [data-file-path]');
}

export function registerClickedFileLink(
  element: FileLinkLoadingTarget | null | undefined,
  workspaceId: string | undefined,
  filePath: string,
): void {
  if (!element || !workspaceId || !filePath) return;
  const now = Date.now();
  pruneStaleRegistrations(now);
  const key = normalizeFileLinkKey(workspaceId, filePath);
  const entries = pendingClicks.get(key) ?? [];
  entries.push({ element, registeredAt: now });
  pendingClicks.set(key, entries);
}

export function clearClickedFileLink(workspaceId: string, filePath: string): void {
  popRegisteredElement(workspaceId, filePath);
}

export function startFileLinkLoading(workspaceId: string, filePath: string): () => void {
  const target = popRegisteredElement(workspaceId, filePath);
  if (!target) return () => {};

  const activeTarget: FileLinkLoadingTarget = target;
  const currentCount = activeLoadingCounts.get(activeTarget) ?? 0;
  activeLoadingCounts.set(activeTarget, currentCount + 1);
  activeTarget.setAttribute('data-file-link-loading', 'true');
  activeTarget.setAttribute('aria-busy', 'true');

  let stopped = false;
  let safetyTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    stop();
  }, LOADING_SAFETY_TIMEOUT_MS);

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (safetyTimer !== null) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    const remaining = (activeLoadingCounts.get(activeTarget) ?? 1) - 1;
    if (remaining <= 0) {
      activeLoadingCounts.delete(activeTarget);
      activeTarget.removeAttribute('data-file-link-loading');
      activeTarget.removeAttribute('aria-busy');
    } else {
      activeLoadingCounts.set(activeTarget, remaining);
    }
  }

  return stop;
}
