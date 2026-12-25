/**
 * Process-lifetime scroll state caches for script output viewers and terminals.
 *
 * Workspace switches unmount `QuakeTerminalOverlay` and inactive panel tabs
 * (`TerminalTabType`). Storing transient reading position and follow-tail state
 * here lets remounted or reattached views return to the user's position or keep
 * following new output at the end.
 */

export interface CachedScriptScroll {
  /** Whether the viewport was following the bottom (tail). */
  following: boolean;
  /** Top visible buffer line (`xterm.buffer.active.viewportY`) when scrolled up. */
  viewportY: number;
  /** Positioned stream identity (`bootId\0runId`) when known. */
  streamKey: string | null;
  /** Script run `startedAt` timestamp when known. */
  startedAt: string | null;
}

export interface CachedMachineRunScroll {
  /** Whether the scroll container was following the bottom. */
  following: boolean;
  /** Container `scrollTop` in pixels when scrolled up. */
  scrollTop: number;
  /** Run `startedAt` timestamp when known. */
  startedAt: string | null;
}

export interface CachedTerminalScroll {
  /** Whether the terminal viewport was following the bottom. */
  following: boolean;
  /** Top visible buffer line (`xterm.buffer.active.viewportY`) when scrolled up. */
  viewportY: number;
}

export interface XtermScrollTarget {
  following: boolean;
  viewportY: number;
}

export interface XtermScrollLike {
  buffer?: {
    active?: {
      viewportY?: number;
      baseY?: number;
    };
  };
  scrollToBottom?: () => void;
  scrollToLine?: (line: number) => void;
}

const scriptScrollCache = new Map<string, CachedScriptScroll>();
const machineRunScrollCache = new Map<string, CachedMachineRunScroll>();
const terminalScrollCache = new Map<string, CachedTerminalScroll>();

function pairKey(a: string, b: string): string {
  return `${a}\u0000${b}`;
}

function tripleKey(a: string, b: string, c: string): string {
  return `${a}\u0000${b}\u0000${c}`;
}

export function getCachedScriptScroll(
  workspaceId: string,
  scriptId: string,
): CachedScriptScroll | undefined {
  return scriptScrollCache.get(pairKey(workspaceId, scriptId));
}

export function setCachedScriptScroll(
  workspaceId: string,
  scriptId: string,
  scroll: CachedScriptScroll,
): void {
  scriptScrollCache.set(pairKey(workspaceId, scriptId), scroll);
}

export function isSameScriptRun(
  cached: Pick<CachedScriptScroll, 'streamKey' | 'startedAt'>,
  current: { streamKey: string | null; startedAt: string | null },
): boolean {
  if (cached.streamKey !== null && current.streamKey !== null) {
    return cached.streamKey === current.streamKey;
  }
  if (cached.startedAt !== null && current.startedAt !== null) {
    return cached.startedAt === current.startedAt;
  }
  if (cached.startedAt !== null || current.startedAt !== null) {
    return false;
  }
  return true;
}

export function getCachedMachineRunScroll(
  workspaceId: string,
  scriptId: string,
  remoteAgentId: string,
): CachedMachineRunScroll | undefined {
  return machineRunScrollCache.get(tripleKey(workspaceId, scriptId, remoteAgentId));
}

export function setCachedMachineRunScroll(
  workspaceId: string,
  scriptId: string,
  remoteAgentId: string,
  scroll: CachedMachineRunScroll,
): void {
  machineRunScrollCache.set(tripleKey(workspaceId, scriptId, remoteAgentId), scroll);
}

export function getCachedTerminalScroll(
  workspaceId: string,
  terminalId: string,
): CachedTerminalScroll | undefined {
  return terminalScrollCache.get(pairKey(workspaceId, terminalId));
}

export function setCachedTerminalScroll(
  workspaceId: string,
  terminalId: string,
  scroll: CachedTerminalScroll,
): void {
  terminalScrollCache.set(pairKey(workspaceId, terminalId), scroll);
}

export function clearCachedTerminalScroll(workspaceId: string, terminalId: string): void {
  terminalScrollCache.delete(pairKey(workspaceId, terminalId));
}

export function captureXtermScroll(
  xterm: XtermScrollLike | null | undefined,
): XtermScrollTarget | null {
  const active = xterm?.buffer?.active;
  if (typeof active?.viewportY !== 'number' || typeof active?.baseY !== 'number') {
    return null;
  }
  return {
    following: active.viewportY >= active.baseY,
    viewportY: Math.max(0, active.viewportY),
  };
}

export function restoreXtermScroll(
  xterm: XtermScrollLike | null | undefined,
  target: XtermScrollTarget,
): void {
  const active = xterm?.buffer?.active;
  if (typeof active?.viewportY !== 'number' || typeof active?.baseY !== 'number') {
    return;
  }
  if (target.following) {
    if (active.viewportY < active.baseY) {
      xterm?.scrollToBottom?.();
    }
    return;
  }
  const clamped = Math.max(0, Math.min(Math.round(target.viewportY), active.baseY));
  if (active.viewportY !== clamped) {
    xterm?.scrollToLine?.(clamped);
  }
}

/** @internal Test-only: reset the process-lifetime caches between test cases. */
export function clearShellScrollCacheForTests(): void {
  scriptScrollCache.clear();
  machineRunScrollCache.clear();
  terminalScrollCache.clear();
}
