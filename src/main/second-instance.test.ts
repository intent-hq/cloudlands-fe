import { describe, expect, it } from 'vitest';
import {
  secondInstanceArgv,
  secondInstanceData,
  stopHelperProcessesBeforeExit,
  type ProcFs,
} from './second-instance';

/** A fake /proc: pid -> [ppid, state]. */
function fakeProc(table: Record<number, [number, string]>): ProcFs & { table: typeof table } {
  return {
    table,
    listPids: () => Object.keys(table).map(Number),
    readStat: (pid) => {
      const entry = table[pid];
      return entry ? `${pid} (intent (x) y) ${entry[1]} ${entry[0]} 0 0` : null;
    },
  };
}

describe('second-instance argv', () => {
  const forwarded = [
    '/m/intent',
    '--open-app',
    '--ozone-platform=wayland',
    '--js-flags=--expose-gc',
    'notes',
  ];

  it('prefers the launch argv sent as additional data', () => {
    const data = secondInstanceData(['/m/intent', '--open-app', 'notes']);
    expect(secondInstanceArgv(forwarded, data)).toEqual(['/m/intent', '--open-app', 'notes']);
  });

  it('falls back to the forwarded command line for launches without data', () => {
    expect(secondInstanceArgv(forwarded, undefined)).toEqual(forwarded);
    expect(secondInstanceArgv(forwarded, {})).toEqual(forwarded);
    expect(secondInstanceArgv(forwarded, { argv: [] })).toEqual(forwarded);
    expect(secondInstanceArgv(forwarded, { argv: ['/m/intent', 3] })).toEqual(forwarded);
  });
});

describe('stopping helper processes', () => {
  it('finds live descendants through any depth and skips zombies', () => {
    const proc = fakeProc({
      100: [1, 'S'],
      101: [100, 'S'],
      102: [100, 'S'],
      103: [102, 'S'],
      104: [100, 'Z'],
      200: [1, 'S'],
    });
    const killed: number[] = [];
    stopHelperProcessesBeforeExit({
      pid: 100,
      procFs: proc,
      kill: (pid) => {
        killed.push(pid);
        delete proc.table[pid];
      },
    });
    expect(killed.sort()).toEqual([101, 102, 103]);
  });

  it('kills each helper and waits until they are gone', () => {
    const proc = fakeProc({ 100: [1, 'S'], 101: [100, 'S'], 102: [101, 'S'] });
    const killed: number[] = [];
    stopHelperProcessesBeforeExit({
      pid: 100,
      procFs: proc,
      kill: (pid) => {
        killed.push(pid);
        delete proc.table[pid];
      },
      timeoutMs: 1000,
    });
    expect(killed.sort()).toEqual([101, 102]);
  });

  it('gives up after the timeout when a helper does not exit', () => {
    const proc = fakeProc({ 100: [1, 'S'], 101: [100, 'D'] });
    let clock = 0;
    let ticks = 0;
    stopHelperProcessesBeforeExit({
      pid: 100,
      procFs: proc,
      kill: () => {
        throw new Error('EPERM');
      },
      timeoutMs: 50,
      now: () => {
        ticks += 1;
        clock += 20;
        return clock;
      },
    });
    // One read for the deadline, then one per loop check: 50 ms at 20 ms a tick.
    expect(ticks).toBe(4);
  });
});
