import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MountStager,
  queueStagedTask,
  setMountStageScheduler,
  type MountStageScheduler,
} from '../staged-mount.svelte';

function manualScheduler() {
  const frames: Array<() => void> = [];
  const tasks: Array<() => void> = [];
  const scheduler: MountStageScheduler = {
    afterNextFrame: (fn) => frames.push(fn),
    nextTask: (fn) => tasks.push(fn),
  };
  return {
    scheduler,
    frames,
    tasks,
    /** Runs the next queued callback: a pending frame first, then tasks. */
    step() {
      const next = frames.shift() ?? tasks.shift();
      if (!next) throw new Error('nothing queued');
      next();
    },
    get idle() {
      return frames.length === 0 && tasks.length === 0;
    },
  };
}

describe('staged mount', () => {
  let clock: ReturnType<typeof manualScheduler>;
  let restore: () => void;

  beforeEach(() => {
    clock = manualScheduler();
    restore = setMountStageScheduler(clock.scheduler);
  });
  afterEach(() => restore());

  it('opens gates one per task, the first after the next frame', () => {
    const stager = new MountStager();
    const first = stager.gate();
    const second = stager.gate();
    expect(first.ready).toBe(false);
    expect(second.ready).toBe(false);
    expect(clock.frames).toHaveLength(1);
    expect(clock.tasks).toHaveLength(0);

    clock.step();
    expect(first.ready).toBe(true);
    expect(second.ready).toBe(false);
    expect(clock.tasks).toHaveLength(1);

    clock.step();
    expect(second.ready).toBe(true);
    expect(stager.settled).toBe(false);
    clock.step();
    expect(stager.settled).toBe(true);
    expect(clock.idle).toBe(true);
  });

  it('queues gates created while an earlier stage mounts, then settles', () => {
    const stager = new MountStager();
    const panels = stager.gate();
    clock.step();
    expect(panels.ready).toBe(true);
    // A descendant mounted by the panels stage asks for its own gate.
    const tab = stager.gate();
    expect(stager.settled).toBe(false);
    expect(tab.ready).toBe(false);

    while (!clock.idle) clock.step();
    expect(tab.ready).toBe(true);
    expect(stager.settled).toBe(true);
    // Content opened after the first mount is not staged.
    expect(stager.gate().ready).toBe(true);
  });

  it('opens every gate at once when disabled', () => {
    const stager = new MountStager(false);
    expect(stager.gate().ready).toBe(true);
    expect(clock.idle).toBe(true);
  });

  it('cancels queued gates of a destroyed stager without stalling other stagers', () => {
    const leaving = new MountStager();
    const leavingGate = leaving.gate();
    const arriving = new MountStager();
    const arrivingGate = arriving.gate();
    leaving.destroy();

    while (!clock.idle) clock.step();
    expect(leavingGate.ready).toBe(false);
    expect(arrivingGate.ready).toBe(true);
    expect(arriving.settled).toBe(true);
  });

  it('runs queued tasks after the stages queued before them', () => {
    const order: string[] = [];
    const stager = new MountStager();
    stager.gate();
    queueStagedTask(() => order.push('evict'));
    const cancelled = queueStagedTask(() => order.push('cancelled'));
    cancelled();

    while (!clock.idle) clock.step();
    expect(order).toEqual(['evict']);
    expect(stager.settled).toBe(true);
  });

  it('lets the active surface go before inactive surfaces, with plain tasks in between', () => {
    const order: string[] = [];
    const leaving = new MountStager();
    const leavingGate = leaving.gate();
    const arriving = new MountStager();
    const arrivingGate = arriving.gate();
    queueStagedTask(() => order.push('evict'));
    leaving.setActive(false);

    clock.step();
    expect(arrivingGate.ready).toBe(true);
    expect(leavingGate.ready).toBe(false);
    // The arriving stager's settle check also outranks the rest.
    clock.step();
    expect(arriving.settled).toBe(true);
    clock.step();
    expect(order).toEqual(['evict']);
    expect(leavingGate.ready).toBe(false);
    clock.step();
    expect(leavingGate.ready).toBe(true);
  });

  it('stops a loop scheduled against a replaced scheduler', () => {
    const stager = new MountStager();
    const gate = stager.gate();
    const staleFrames = clock.frames;
    const next = manualScheduler();
    const restoreNext = setMountStageScheduler(next.scheduler);
    try {
      staleFrames.shift()!();
      expect(gate.ready).toBe(false);
      expect(next.idle).toBe(true);
    } finally {
      restoreNext();
    }
  });
});
