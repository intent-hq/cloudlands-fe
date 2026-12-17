// @verify-changed-triggers: patches/bits-ui@*.patch, package.json, pnpm-lock.yaml
/**
 * Regression test for the bits-ui BodyScrollLock patch (patches/bits-ui@2.24.1.patch).
 *
 * SharedState.get() registers its disposal $effect before BodyScrollLock registers
 * its onDestroyEffect, and Svelte 5 tears down sibling effects in FIFO order. When
 * the last BodyScrollLock unmounts, bodyLockStackCount disposes first; BodyScrollLock's
 * teardown must not then re-arm isInCleanupTransition and schedule a new 24 ms timer
 * (which leaks a timer after unmount and causes an immediate remount within 24 ms to
 * skip ensureInitialStyleCaptured and strip pre-existing inline body styles on close).
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { flushSync, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const bodyScrollLockPath = path.join(
  path.dirname(require.resolve('bits-ui')),
  'internal/body-scroll-lock.svelte.js',
);

const loadBodyScrollLock = async () => {
  const mod = (await import(/* @vite-ignore */ bodyScrollLockPath)) as {
    BodyScrollLock: new (
      initialState?: boolean,
      restoreScrollDelay?: () => number | null,
      blockPointer?: () => boolean,
    ) => { locked: { current: boolean } };
  };
  return mod.BodyScrollLock;
};

describe('bits-ui BodyScrollLock patch teardown lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.removeAttribute('style');
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    document.body.removeAttribute('style');
  });

  it('resets body styles synchronously on last unmount and leaves no pending cleanup timer', async () => {
    const BodyScrollLock = await loadBodyScrollLock();
    document.body.setAttribute('style', 'padding-right: 12px; overflow-y: scroll;');

    const cleanup = $effect.root(() => {
      new BodyScrollLock(true);
    });
    flushSync();
    await tick();

    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.pointerEvents).toBe('none');

    cleanup();

    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.overflowY).toBe('scroll');
    expect(document.body.style.paddingRight).toBe('12px');
    expect(document.body.style.pointerEvents).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves and restores pre-existing inline body styles across an unmount + immediate remount within 24 ms', async () => {
    const BodyScrollLock = await loadBodyScrollLock();
    document.body.setAttribute('style', 'padding-right: 12px; overflow-y: scroll; color: red;');

    const cleanupFirst = $effect.root(() => {
      new BodyScrollLock(true);
    });
    flushSync();
    await tick();

    expect(document.body.style.overflow).toBe('hidden');
    cleanupFirst();

    vi.advanceTimersByTime(5);

    const cleanupSecond = $effect.root(() => {
      new BodyScrollLock(true);
    });
    flushSync();
    await tick();

    expect(document.body.style.overflow).toBe('hidden');
    cleanupSecond();

    expect(document.body.style.paddingRight).toBe('12px');
    expect(document.body.style.overflowY).toBe('scroll');
    expect(document.body.style.color).toBe('red');
    expect(document.body.style.overflow).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the 24 ms handover delay when another BodyScrollLock subscriber remains mounted', async () => {
    const BodyScrollLock = await loadBodyScrollLock();
    document.body.setAttribute('style', 'padding-right: 12px; overflow-y: scroll;');

    const cleanupIdle = $effect.root(() => {
      new BodyScrollLock(false);
    });
    const cleanupActive = $effect.root(() => {
      new BodyScrollLock(true);
    });
    flushSync();
    await tick();

    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.pointerEvents).toBe('none');

    cleanupActive();

    // Pointer blocking clears immediately; overflow waits for the 24 ms handover window.
    expect(document.body.style.pointerEvents).toBe('');
    expect(document.body.style.overflow).toBe('hidden');
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(24);
    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.overflowY).toBe('scroll');
    expect(document.body.style.paddingRight).toBe('12px');

    cleanupIdle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not re-apply overflow: hidden when unmounted before afterTick flushes', async () => {
    const BodyScrollLock = await loadBodyScrollLock();
    document.body.setAttribute('style', 'overflow-y: scroll;');

    const cleanup = $effect.root(() => {
      new BodyScrollLock(true);
    });
    flushSync();
    cleanup();
    await tick();

    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.overflowY).toBe('scroll');
    expect(document.body.style.pointerEvents).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });
});
