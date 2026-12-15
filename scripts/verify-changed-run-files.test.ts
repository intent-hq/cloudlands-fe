// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  hasSingleWorkerArg,
  isSerialUnitSuite,
  planUnitFileBatches,
  runUnitFileBatches,
  SERIAL_UNIT_SUITES,
} from './verify-changed-run-files.mjs';

const BUDGET_SUITE = 'src/routes/__tests__/daemon-request-budgets.test.ts';
const RESTORED_BUDGET_SUITE =
  'src/routes/__tests__/daemon-request-budgets-restored-session.test.ts';

describe('verify-changed-run-files', () => {
  it('identifies both full-app daemon request-budget suites regardless of path separator', () => {
    expect(SERIAL_UNIT_SUITES.has(BUDGET_SUITE)).toBe(true);
    expect(SERIAL_UNIT_SUITES.has(RESTORED_BUDGET_SUITE)).toBe(true);
    expect(isSerialUnitSuite(BUDGET_SUITE)).toBe(true);
    expect(isSerialUnitSuite(RESTORED_BUDGET_SUITE.replaceAll('/', '\\'))).toBe(true);
    expect(isSerialUnitSuite('src/lib/components/chat/ChatPanel.test.ts')).toBe(false);
  });

  it('detects single-worker CLI args', () => {
    expect(hasSingleWorkerArg(['--config', 'vitest.config.ts', '--maxWorkers=1'])).toBe(true);
    expect(hasSingleWorkerArg(['--config', 'vitest.config.ts', '--maxWorkers', '1'])).toBe(true);
    expect(hasSingleWorkerArg(['--config', 'vitest.config.ts', '--no-file-parallelism'])).toBe(
      true,
    );
    expect(hasSingleWorkerArg(['--config', 'vitest.config.ts', '--maxWorkers=2'])).toBe(false);
    expect(hasSingleWorkerArg(['--config', 'vitest.config.ts'])).toBe(false);
  });

  it('keeps regular unit files in a single parallel batch', () => {
    const files = ['src/a.test.ts', 'src/b.test.ts'];
    const options = { config: 'vitest.config.ts' };
    expect(planUnitFileBatches(files, options)).toEqual([{ files, options }]);
  });

  it('splits regular and serial suites into a parallel pass followed by a single-worker serial pass', () => {
    const files = ['src/a.test.ts', BUDGET_SUITE, 'src/b.test.ts', RESTORED_BUDGET_SUITE];
    const options = { config: 'vitest.config.ts' };
    expect(planUnitFileBatches(files, options)).toEqual([
      { files: ['src/a.test.ts', 'src/b.test.ts'], options },
      {
        files: [BUDGET_SUITE, RESTORED_BUDGET_SUITE],
        options: { config: 'vitest.config.ts', maxWorkers: 1, fileParallelism: false },
      },
    ]);
  });

  it('runs serial-only selections (such as --resume retries) in one single-worker pass', () => {
    const files = [BUDGET_SUITE, RESTORED_BUDGET_SUITE];
    const options = { config: 'vitest.config.ts' };
    expect(planUnitFileBatches(files, options)).toEqual([
      {
        files,
        options: { config: 'vitest.config.ts', maxWorkers: 1, fileParallelism: false },
      },
    ]);
  });

  it('does not split when options already constrain execution to a single worker', () => {
    const files = ['src/a.test.ts', BUDGET_SUITE];
    const single = { config: 'vitest.config.ts', maxWorkers: 1 };
    expect(planUnitFileBatches(files, single)).toEqual([{ files, options: single }]);
    const noParallel = { config: 'vitest.config.ts', fileParallelism: false };
    expect(planUnitFileBatches(files, noParallel)).toEqual([{ files, options: noParallel }]);
  });

  it('closes intermediate Vitest instances with close() and exits only on the final batch while preserving failure status', async () => {
    const events: string[] = [];
    const savedExitCode = process.exitCode;
    const savedEnv = process.env.VITEST_MAX_WORKERS;
    process.env.VITEST_MAX_WORKERS = '4';
    try {
      const startVitest = vi
        .fn()
        .mockImplementationOnce(async (_mode, filters, opts) => {
          events.push(
            `start:1:${filters.length}:maxWorkers=${opts.maxWorkers ?? 'default'}:env=${process.env.VITEST_MAX_WORKERS}:exitCode=${String(process.exitCode)}`,
          );
          process.exitCode = 1;
          return {
            isCancelling: false,
            shouldKeepServer: () => false,
            close: async () => {
              events.push('close:1');
            },
            exit: async () => {
              events.push('exit:1');
            },
          };
        })
        .mockImplementationOnce(async (_mode, filters, opts) => {
          events.push(
            `start:2:${filters.length}:maxWorkers=${opts.maxWorkers}:env=${process.env.VITEST_MAX_WORKERS}:exitCode=${String(process.exitCode)}`,
          );
          return {
            isCancelling: false,
            shouldKeepServer: () => false,
            close: async () => {
              events.push('close:2');
            },
            exit: async () => {
              events.push(`exit:2:exitCode=${String(process.exitCode)}`);
            },
          };
        });

      const failed = await runUnitFileBatches(
        planUnitFileBatches(['src/a.test.ts', BUDGET_SUITE], { config: 'vitest.config.ts' }),
        { cwd: '/repo', startVitest },
      );

      expect(failed).toBe(true);
      expect(process.env.VITEST_MAX_WORKERS).toBe('4');
      expect(events).toEqual([
        'start:1:1:maxWorkers=default:env=4:exitCode=undefined',
        'close:1',
        'start:2:1:maxWorkers=1:env=1:exitCode=undefined',
        'exit:2:exitCode=1',
      ]);
    } finally {
      process.exitCode = savedExitCode;
      if (savedEnv === undefined) delete process.env.VITEST_MAX_WORKERS;
      else process.env.VITEST_MAX_WORKERS = savedEnv;
    }
  });

  it('preserves signal exit codes instead of overwriting them with 1', async () => {
    const savedExitCode = process.exitCode;
    try {
      const startVitest = vi
        .fn()
        .mockImplementationOnce(async () => {
          process.exitCode = 1;
          return {
            isCancelling: false,
            shouldKeepServer: () => false,
            close: async () => {},
            exit: async () => {},
          };
        })
        .mockImplementationOnce(async () => {
          process.exitCode = 143;
          return {
            isCancelling: true,
            shouldKeepServer: () => false,
            close: async () => {},
            exit: async () => {},
          };
        });

      const failed = await runUnitFileBatches(
        planUnitFileBatches(['src/a.test.ts', BUDGET_SUITE], { config: 'vitest.config.ts' }),
        { cwd: '/repo', startVitest },
      );

      expect(failed).toBe(true);
      expect(process.exitCode).toBe(143);
    } finally {
      process.exitCode = savedExitCode;
    }
  });

  it('stops before running the serial batch when the parallel batch is cancelled', async () => {
    const events: string[] = [];
    const savedExitCode = process.exitCode;
    try {
      const startVitest = vi.fn().mockImplementationOnce(async () => {
        events.push('start:1');
        return {
          isCancelling: true,
          shouldKeepServer: () => false,
          close: async () => {
            events.push('close:1');
          },
          exit: async () => {
            events.push('exit:1');
          },
        };
      });

      await runUnitFileBatches(
        planUnitFileBatches(['src/a.test.ts', BUDGET_SUITE], { config: 'vitest.config.ts' }),
        { cwd: '/repo', startVitest },
      );

      expect(startVitest).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['start:1', 'close:1']);
    } finally {
      process.exitCode = savedExitCode;
    }
  });
});
