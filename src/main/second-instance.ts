/**
 * Single-instance handoff helpers. No Electron imports, so tests can load them.
 *
 * A second launch (`intent --open-app <id>`, an `intent://` link, `--open-url=`)
 * forwards its command line to the running instance and exits.
 */
import * as fs from 'fs';

/** What a second launch sends with `app.requestSingleInstanceLock`. */
export interface SecondInstanceData {
  argv: string[];
}

export function secondInstanceData(argv: readonly string[]): SecondInstanceData {
  return { argv: [...argv] };
}

/**
 * The second launch's command line as it was typed. Chromium rebuilds the
 * forwarded `commandLine` with its own switches inserted before the first
 * positional argument, which splits `--open-app <id>`; the launch's own argv
 * (sent as additional data) keeps the order. Older launches send no data, so
 * fall back to `commandLine`.
 */
export function secondInstanceArgv(
  commandLine: readonly string[],
  additionalData: unknown,
): string[] {
  const argv = (additionalData as Partial<SecondInstanceData> | null | undefined)?.argv;
  if (Array.isArray(argv) && argv.length > 0 && argv.every((value) => typeof value === 'string')) {
    return argv;
  }
  return [...commandLine];
}

export interface ProcFs {
  listPids(): number[];
  /** The `/proc/<pid>/stat` line, or null when the process is gone. */
  readStat(pid: number): string | null;
}

const realProcFs: ProcFs = {
  listPids: () =>
    fs
      .readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map(Number),
  readStat: (pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    } catch {
      return null;
    }
  },
};

/** Parent pid and state from a `/proc/<pid>/stat` line (the name may hold spaces). */
function parseStat(stat: string): { ppid: number; state: string } | null {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) ? { ppid, state: fields[0] } : null;
}

/** Every live descendant of `rootPid`, at any depth. */
export function descendantPids(rootPid: number, procFs: ProcFs = realProcFs): number[] {
  const childrenOf = new Map<number, number[]>();
  for (const pid of procFs.listPids()) {
    const stat = procFs.readStat(pid);
    const parsed = stat ? parseStat(stat) : null;
    if (!parsed || parsed.state === 'Z') continue;
    const siblings = childrenOf.get(parsed.ppid) ?? [];
    siblings.push(pid);
    childrenOf.set(parsed.ppid, siblings);
  }
  const result: number[] = [];
  const queue = [...(childrenOf.get(rootPid) ?? [])];
  for (let index = 0; index < queue.length; index += 1) {
    result.push(queue[index]);
    queue.push(...(childrenOf.get(queue[index]) ?? []));
  }
  return result;
}

/**
 * Stop this exiting copy's helper processes (zygotes, a GPU process) and wait
 * for them, up to `timeoutMs`. An AppImage unmounts its image when the main
 * process exits; a helper still running then faults on its next page-in
 * (SIGBUS, a coredump per launch). Linux AppImage only.
 */
export function stopHelperProcessesBeforeExit(
  options: {
    pid?: number;
    procFs?: ProcFs;
    kill?: (pid: number) => void;
    timeoutMs?: number;
    now?: () => number;
  } = {},
): void {
  const pid = options.pid ?? process.pid;
  const procFs = options.procFs ?? realProcFs;
  const kill = options.kill ?? ((target: number) => process.kill(target, 'SIGKILL'));
  const helpers = descendantPids(pid, procFs);
  for (const helper of helpers) {
    try {
      kill(helper);
    } catch {
      // Already gone, or not ours to stop.
    }
  }
  const isAlive = (helper: number) => {
    const stat = procFs.readStat(helper);
    return stat !== null && parseStat(stat)?.state !== 'Z';
  };
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeoutMs ?? 2000);
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (helpers.some(isAlive) && now() < deadline) {
    Atomics.wait(sleeper, 0, 0, 10);
  }
}
