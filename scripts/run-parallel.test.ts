// @verify-changed-triggers: scripts/run-parallel.mjs
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { labelForCommand, parseArgs, runParallel } from './run-parallel.mjs';

describe('run-parallel', () => {
  it('derives clean labels from pnpm-run and script invocations', () => {
    expect(labelForCommand('node scripts/pnpm-run.mjs lint:workflows')).toBe('lint:workflows');
    expect(labelForCommand('node scripts/check-workspace-event-dispatchers.mjs')).toBe(
      'check-workspace-event-dispatchers.mjs',
    );
    expect(labelForCommand('echo hello')).toBe('echo hello');
  });

  it('parses concurrency flags and LINT_CONCURRENCY env var', () => {
    expect(parseArgs(['--concurrency=2', 'cmd1', 'cmd2', 'cmd3'], {})).toEqual({
      commands: ['cmd1', 'cmd2', 'cmd3'],
      concurrency: 2,
    });
    expect(parseArgs(['-j', '4', 'cmd1', 'cmd2'], {})).toEqual({
      commands: ['cmd1', 'cmd2'],
      concurrency: 2,
    });
    expect(parseArgs(['cmd1', 'cmd2'], { LINT_CONCURRENCY: '1' })).toEqual({
      commands: ['cmd1', 'cmd2'],
      concurrency: 1,
    });
    expect(() => parseArgs([], {})).toThrow(/No commands provided/);
    expect(() => parseArgs(['--concurrency=0', 'cmd1'], {})).toThrow(/Invalid concurrency/);
  });

  it('runs commands concurrently up to the limit and returns 0 when all pass', async () => {
    const logs: string[] = [];
    const errors: string[] = [];
    let active = 0;
    let peak = 0;

    const code = await runParallel(
      [
        'node scripts/pnpm-run.mjs lint:a',
        'node scripts/pnpm-run.mjs lint:b',
        'node scripts/pnpm-run.mjs lint:c',
      ],
      {
        concurrency: 2,
        log: (msg: string) => logs.push(msg),
        errorLog: (msg: string) => errors.push(msg),
        runner: async (command: string) => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 10));
          active -= 1;
          return {
            command,
            label: labelForCommand(command),
            exitCode: 0,
            durationMs: 10,
            output: '',
          };
        },
      },
    );

    expect(code).toBe(0);
    expect(peak).toBe(2);
    expect(errors).toEqual([]);
    expect(logs[0]).toContain('All 3 parallel checks passed');
  });

  it('groups failure output cleanly and propagates non-zero exit codes', async () => {
    const logs: string[] = [];
    const errors: string[] = [];

    const code = await runParallel(
      [
        'node -e "process.exit(0)"',
        'node -e "console.error(\'boom-1\'); process.exit(2)"',
        'node -e "console.log(\'boom-2\'); process.exit(1)"',
      ],
      {
        concurrency: 3,
        log: (msg: string) => logs.push(msg),
        errorLog: (msg: string) => errors.push(msg),
      },
    );

    expect(code).toBe(2);
    expect(logs).toEqual([]);
    const combined = errors.join('\n');
    expect(combined).toContain('boom-1');
    expect(combined).toContain('boom-2');
    expect(combined).toContain('2/3 parallel checks failed');
  });
});
