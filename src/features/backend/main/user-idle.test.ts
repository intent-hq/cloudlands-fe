import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchUserIdle, type IdleMonitorLike } from './user-idle';

const USER_IDLE_SECONDS = 120;

type PowerEvent = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume';

function fakeMonitor() {
  const listeners = new Map<PowerEvent, () => void>();
  const monitor = {
    idleSeconds: 0,
    getSystemIdleTime: () => monitor.idleSeconds,
    on: (event: PowerEvent, listener: () => void) => listeners.set(event, listener),
    emit: (event: PowerEvent) => listeners.get(event)?.(),
  };
  return monitor satisfies IdleMonitorLike & { emit: (event: PowerEvent) => void };
}

describe('watchUserIdle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('goes idle after two minutes without input and back on input', () => {
    const monitor = fakeMonitor();
    const changes: boolean[] = [];
    const stop = watchUserIdle(monitor, (idle) => changes.push(idle));
    monitor.idleSeconds = USER_IDLE_SECONDS - 1;
    vi.advanceTimersByTime(15_000);
    monitor.idleSeconds = USER_IDLE_SECONDS;
    vi.advanceTimersByTime(15_000);
    vi.advanceTimersByTime(15_000);
    monitor.idleSeconds = 0;
    vi.advanceTimersByTime(15_000);
    expect(changes).toEqual([true, false]);
    stop();
  });

  it('stays idle when a locked computer wakes and gets input, until it is unlocked', () => {
    const monitor = fakeMonitor();
    const changes: boolean[] = [];
    watchUserIdle(monitor, (idle) => changes.push(idle));
    monitor.emit('lock-screen');
    monitor.emit('suspend');
    monitor.emit('resume');
    monitor.idleSeconds = 0;
    vi.advanceTimersByTime(15_000);
    expect(changes).toEqual([true]);
    monitor.emit('unlock-screen');
    expect(changes).toEqual([true, false]);
  });

  it('is idle while asleep even without a lock', () => {
    const monitor = fakeMonitor();
    const changes: boolean[] = [];
    watchUserIdle(monitor, (idle) => changes.push(idle));
    monitor.emit('suspend');
    monitor.emit('resume');
    expect(changes).toEqual([true, false]);
  });
});
