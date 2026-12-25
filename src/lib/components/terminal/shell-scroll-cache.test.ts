import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureXtermScroll,
  clearCachedTerminalScroll,
  clearShellScrollCacheForTests,
  getCachedMachineRunScroll,
  getCachedScriptScroll,
  getCachedTerminalScroll,
  isSameScriptRun,
  restoreXtermScroll,
  setCachedMachineRunScroll,
  setCachedScriptScroll,
  setCachedTerminalScroll,
} from './shell-scroll-cache';

describe('shell-scroll-cache', () => {
  beforeEach(() => {
    clearShellScrollCacheForTests();
  });

  it('stores and retrieves script, machine-run, and terminal scroll states by composite key', () => {
    setCachedScriptScroll('ws-1', 'script-a', {
      following: false,
      viewportY: 42,
      streamKey: 'boot-1\u0000run-1',
      startedAt: '2026-12-24T10:00:00Z',
    });
    expect(getCachedScriptScroll('ws-1', 'script-a')).toEqual({
      following: false,
      viewportY: 42,
      streamKey: 'boot-1\u0000run-1',
      startedAt: '2026-12-24T10:00:00Z',
    });
    expect(getCachedScriptScroll('ws-2', 'script-a')).toBeUndefined();

    setCachedMachineRunScroll('ws-1', 'script-a', 'agent-1', {
      following: false,
      scrollTop: 310,
      startedAt: '2026-12-24T10:00:00Z',
    });
    expect(getCachedMachineRunScroll('ws-1', 'script-a', 'agent-1')).toEqual({
      following: false,
      scrollTop: 310,
      startedAt: '2026-12-24T10:00:00Z',
    });
    expect(getCachedMachineRunScroll('ws-1', 'script-a', 'agent-2')).toBeUndefined();

    setCachedTerminalScroll('ws-1', 'term-1', { following: true, viewportY: 120 });
    expect(getCachedTerminalScroll('ws-1', 'term-1')).toEqual({ following: true, viewportY: 120 });
    clearCachedTerminalScroll('ws-1', 'term-1');
    expect(getCachedTerminalScroll('ws-1', 'term-1')).toBeUndefined();
  });

  it('compares script runs by streamKey first, then startedAt', () => {
    expect(
      isSameScriptRun(
        { streamKey: 'b\u0000r1', startedAt: 't1' },
        { streamKey: 'b\u0000r1', startedAt: 't2' },
      ),
    ).toBe(true);
    expect(
      isSameScriptRun(
        { streamKey: 'b\u0000r1', startedAt: 't1' },
        { streamKey: 'b\u0000r2', startedAt: 't1' },
      ),
    ).toBe(false);
    expect(
      isSameScriptRun(
        { streamKey: 'b\u0000r1', startedAt: 't1' },
        { streamKey: null, startedAt: 't1' },
      ),
    ).toBe(true);
    expect(
      isSameScriptRun(
        { streamKey: 'b\u0000r1', startedAt: 't1' },
        { streamKey: null, startedAt: null },
      ),
    ).toBe(false);
    expect(
      isSameScriptRun({ streamKey: null, startedAt: null }, { streamKey: null, startedAt: null }),
    ).toBe(true);
  });

  it('captures and restores xterm scroll state cleanly', () => {
    expect(captureXtermScroll(null)).toBeNull();
    expect(captureXtermScroll({ buffer: { active: {} } })).toBeNull();

    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const xterm = {
      buffer: { active: { viewportY: 100, baseY: 100 } },
      scrollToBottom,
      scrollToLine,
    };

    expect(captureXtermScroll(xterm)).toEqual({ following: true, viewportY: 100 });

    // Already at bottom: no redundant call.
    restoreXtermScroll(xterm, { following: true, viewportY: 100 });
    expect(scrollToBottom).not.toHaveBeenCalled();

    // Behind bottom while following: scrollToBottom is called.
    xterm.buffer.active.viewportY = 40;
    restoreXtermScroll(xterm, { following: true, viewportY: 100 });
    expect(scrollToBottom).toHaveBeenCalledTimes(1);

    // Scrolled up target is clamped into [0, baseY].
    restoreXtermScroll(xterm, { following: false, viewportY: 250 });
    expect(scrollToLine).toHaveBeenCalledWith(100);

    restoreXtermScroll(xterm, { following: false, viewportY: 25 });
    expect(scrollToLine).toHaveBeenCalledWith(25);
  });
});
