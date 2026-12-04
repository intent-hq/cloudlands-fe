/**
 * Staged mounting for heavy subtrees.
 *
 * Opening a workspace whose surface is not retained used to mount the whole
 * surface (sidebar, panel layout, chat composer, note editor) in one Svelte
 * flush inside the click handler, freezing the frame for hundreds of
 * milliseconds on slower machines. A staged mount commits a light shell
 * (skeletons) first and releases each heavy subtree in its own later task, so
 * the click paints at once and no single task carries the whole mount.
 *
 * A `MountStager` is owned by the subtree root (the workspace surface) and
 * shared with descendants through context. Each gate a component creates while
 * the stager is still staging waits its turn in one global FIFO queue; the
 * first gate opens after the next frame (so the shell paints first) and each
 * later gate opens in its own task. Once every gate created during the initial
 * mount has opened, the stager settles and later gates (a tab opened by the
 * user afterwards) open synchronously. Components without a stager in context
 * mount synchronously, as before.
 */
import { getContext, onDestroy, setContext } from 'svelte';

const STAGER_CONTEXT = Symbol('mount-stager');

export interface MountGate {
  /** True once the gated subtree may mount. Never flips back to false. */
  readonly ready: boolean;
}

interface QueueEntry {
  open: () => void;
  cancelled: boolean;
}

/** @internal Test seam: how queued stages are scheduled. */
export interface MountStageScheduler {
  /** Runs `fn` after the next frame has been produced. */
  afterNextFrame(fn: () => void): void;
  /** Runs `fn` in a new task, letting the browser handle input and paint first. */
  nextTask(fn: () => void): void;
}

function postTask(fn: () => void): void {
  const scheduler = (globalThis as { scheduler?: { postTask?: (cb: () => void) => unknown } })
    .scheduler;
  if (typeof scheduler?.postTask === 'function') {
    scheduler.postTask(fn);
    return;
  }
  if (typeof MessageChannel === 'function') {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      fn();
    };
    channel.port2.postMessage(null);
    return;
  }
  setTimeout(fn, 0);
}

const browserMountStageScheduler: MountStageScheduler = {
  afterNextFrame(fn) {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(fn, 0);
      return;
    }
    // rAF runs before the frame paints; the posted task runs after it.
    requestAnimationFrame(() => postTask(fn));
  },
  nextTask: postTask,
};

/** @internal Opens every gate as soon as it is created (tests that assert a full mount). */
export const immediateMountStageScheduler: MountStageScheduler = {
  afterNextFrame: (fn) => fn(),
  nextTask: (fn) => fn(),
};

let scheduler: MountStageScheduler = browserMountStageScheduler;
let queue: QueueEntry[] = [];
let running = false;

/** @internal Test seam: replace the scheduler; returns a restore function. */
export function setMountStageScheduler(next: MountStageScheduler): () => void {
  const previous = scheduler;
  scheduler = next;
  queue = [];
  running = false;
  return () => {
    scheduler = previous;
    queue = [];
    running = false;
  };
}

function drainOne(): void {
  let entry = queue.shift();
  while (entry?.cancelled) entry = queue.shift();
  if (!entry) {
    running = false;
    return;
  }
  try {
    entry.open();
  } finally {
    if (queue.some((candidate) => !candidate.cancelled)) scheduler.nextTask(drainOne);
    else {
      queue = [];
      running = false;
    }
  }
}

function enqueue(entry: QueueEntry): void {
  queue.push(entry);
  if (running) return;
  running = true;
  scheduler.afterNextFrame(drainOne);
}

/**
 * Runs `fn` in its own task through the same queue, after any staged mounts
 * already queued (for example, tearing down a surface the switch evicted).
 * Returns a cancel function.
 */
export function queueStagedTask(fn: () => void): () => void {
  const entry: QueueEntry = { cancelled: false, open: fn };
  enqueue(entry);
  return () => {
    entry.cancelled = true;
  };
}

export class MountStager {
  #pending = 0;
  #settled = false;
  #destroyed = false;
  #entries = new Set<QueueEntry>();

  constructor(enabled = true) {
    this.#settled = !enabled;
  }

  get settled(): boolean {
    return this.#settled;
  }

  /**
   * Creates a gate. While the stager is staging, the gate opens in a later
   * task; once settled (or when disabled) it is open immediately.
   */
  gate(): MountGate {
    const state = $state({ ready: this.#settled || this.#destroyed });
    if (state.ready) return state;
    this.#pending += 1;
    const entry: QueueEntry = {
      cancelled: false,
      open: () => {
        this.#entries.delete(entry);
        state.ready = true;
        this.#pending -= 1;
        if (this.#pending === 0) this.#queueSettleCheck();
      },
    };
    this.#entries.add(entry);
    enqueue(entry);
    return state;
  }

  // The stage that just opened mounts its subtree in this task's microtask
  // flush, and that subtree may ask for gates of its own. Settle one queue turn
  // later, and only if no such gate arrived.
  #queueSettleCheck(): void {
    const check: QueueEntry = {
      cancelled: false,
      open: () => {
        this.#entries.delete(check);
        if (this.#pending === 0) this.#settled = true;
      },
    };
    this.#entries.add(check);
    enqueue(check);
  }

  /** Cancels queued gates; the owning subtree is going away. */
  destroy(): void {
    this.#destroyed = true;
    this.#settled = true;
    for (const entry of this.#entries) entry.cancelled = true;
    this.#entries.clear();
    this.#pending = 0;
  }
}

/**
 * Creates a stager for the current component, shares it with descendants, and
 * cancels its queued gates when the component is destroyed.
 */
export function provideMountStager(enabled = true): MountStager {
  const stager = new MountStager(enabled);
  setContext(STAGER_CONTEXT, stager);
  onDestroy(() => stager.destroy());
  return stager;
}

const OPEN_GATE: MountGate = { ready: true };

/**
 * Returns a gate for a heavy subtree of the current component. Without a
 * stager in context the gate is already open.
 */
export function useMountGate(): MountGate {
  const stager = getContext<MountStager | undefined>(STAGER_CONTEXT);
  return stager ? stager.gate() : OPEN_GATE;
}
