#!/usr/bin/env node
// Runs an explicit, already-resolved list of Vitest files for a
// `verify:changed` lane. The list is read from a file, so no command-line
// length limit applies. Full-app boot suites are isolated into a trailing
// single-worker pass so they never contend with parallel forks or each other
// on Vitest's single-threaded Vite transform server.
// Usage: verify-changed-run-files.mjs <list.json> [vitest options]
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERIAL_UNIT_SUITES = new Set([
  'src/routes/__tests__/daemon-request-budgets.test.ts',
  'src/routes/__tests__/daemon-request-budgets-restored-session.test.ts',
]);

function normalizeSuitePath(file) {
  return file.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function isSerialUnitSuite(file) {
  return SERIAL_UNIT_SUITES.has(normalizeSuitePath(file));
}

export function hasSingleWorkerArg(args) {
  if (!Array.isArray(args)) return false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--no-file-parallelism' || arg === '--fileParallelism=false') return true;
    if (arg === '--maxWorkers=1') return true;
    if (arg === '--maxWorkers' && args[index + 1] === '1') return true;
  }
  return false;
}

function isSingleWorkerOption(options) {
  return (
    options?.fileParallelism === false || options?.maxWorkers === 1 || options?.maxWorkers === '1'
  );
}

export function planUnitFileBatches(files, options = {}) {
  if (!files.length) return [];
  if (isSingleWorkerOption(options)) return [{ files, options }];
  const parallel = [];
  const serial = [];
  for (const file of files) {
    if (isSerialUnitSuite(file)) serial.push(file);
    else parallel.push(file);
  }
  if (!serial.length) return [{ files: parallel, options }];
  const batches = [];
  if (parallel.length) batches.push({ files: parallel, options });
  batches.push({
    files: serial,
    options: { ...options, maxWorkers: 1, fileParallelism: false },
  });
  return batches;
}

export async function runUnitFileBatches(batches, { cwd = process.cwd(), startVitest } = {}) {
  let failed = false;
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const isLast = index === batches.length - 1;
    // Absolute filters keep each selection to its intended file.
    const filters = batch.files.map((file) => resolve(cwd, file));
    // Vitest applies VITEST_MAX_WORKERS after fileParallelism: false, so pin it
    // to 1 around single-worker batches and restore the prior env afterward.
    const singleWorker = isSingleWorkerOption(batch.options);
    const hadMaxWorkersEnv = Object.prototype.hasOwnProperty.call(
      process.env,
      'VITEST_MAX_WORKERS',
    );
    const prevMaxWorkersEnv = process.env.VITEST_MAX_WORKERS;
    if (singleWorker) process.env.VITEST_MAX_WORKERS = '1';
    try {
      // Leave exitCode undefined so Vitest's signal cleanup handler sets
      // 128 + signal on SIGINT/SIGTERM instead of preserving a pre-assigned 0.
      process.exitCode = undefined;
      const ctx = await startVitest('test', filters, { ...batch.options, watch: false, run: true });
      if (process.exitCode && process.exitCode !== 0) failed = true;
      const cancelled = !!ctx.isCancelling;
      if (!ctx.shouldKeepServer()) {
        // Only the final batch may call ctx.exit(): Vitest's exit() starts an
        // uncancelled teardownTimeout that calls process.exit() and would kill a
        // later batch mid-run. Restore any prior-batch failure before ctx.exit()
        // so a teardownTimeout exit still exits non-zero, without clobbering
        // signal exit codes such as 130 or 143.
        if (isLast && !cancelled) {
          if (failed && (process.exitCode == null || process.exitCode === 0)) process.exitCode = 1;
          await ctx.exit();
        } else {
          await ctx.close();
        }
      }
      if (cancelled) break;
    } finally {
      if (singleWorker) {
        if (hadMaxWorkersEnv) process.env.VITEST_MAX_WORKERS = prevMaxWorkersEnv;
        else delete process.env.VITEST_MAX_WORKERS;
      }
    }
  }
  return failed;
}

const isDirectRun =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isDirectRun) {
  const [listPath, ...argv] = process.argv.slice(2);
  try {
    const files = JSON.parse(readFileSync(listPath, 'utf8'));
    if (!Array.isArray(files) || !files.length || files.some((file) => typeof file !== 'string'))
      throw new Error(`invalid file list: ${listPath}`);
    const { parseCLI, startVitest } = await import('vitest/node');
    // Match the Vitest CLI environment before user configuration is evaluated.
    process.env.TEST = 'true';
    process.env.VITEST = 'true';
    process.env.NODE_ENV ??= 'test';
    const { options } = parseCLI(['vitest', 'run', ...argv]);
    if (options.exclude) {
      options.cliExclude = options.exclude;
      delete options.exclude;
    }
    const batches = planUnitFileBatches(files, options);
    const failed = await runUnitFileBatches(batches, { cwd: process.cwd(), startVitest });
    if (failed && (process.exitCode == null || process.exitCode === 0)) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    if (process.exitCode == null || process.exitCode === 0) process.exitCode = 1;
  }
}
