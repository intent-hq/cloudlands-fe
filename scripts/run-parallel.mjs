#!/usr/bin/env node
// Runs independent shell commands concurrently across CPU cores with buffered,
// grouped output and non-zero exit propagation.
//
// Usage: node scripts/run-parallel.mjs [--concurrency=N] <cmd1> <cmd2> ...

import { spawn } from 'node:child_process';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pnpmChildEnv } from './pnpm-launcher.mjs';

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_CPU_COUNT =
  typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
// Cap default fan-out so 64-core dev hosts do not spawn 26 concurrent Node/tsc
// processes and exhaust user pipe limits (actionlint#702), while 4-vCPU CI
// runners still saturate all cores.
const DEFAULT_CONCURRENCY = Math.min(8, Math.max(1, DEFAULT_CPU_COUNT));

export const USAGE = 'Usage: node scripts/run-parallel.mjs [--concurrency=N] <cmd1> <cmd2> ...';

export function parseArgs(argv, env = process.env) {
  let concurrency;
  const commands = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      commands.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length));
      continue;
    }
    if (arg === '--concurrency' || arg === '-j') {
      concurrency = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    commands.push(arg);
  }

  if (concurrency === undefined && env.LINT_CONCURRENCY) {
    concurrency = Number(env.LINT_CONCURRENCY);
  }

  if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) {
    throw new Error(`Invalid concurrency value.\n${USAGE}`);
  }

  if (commands.length === 0) {
    throw new Error(`No commands provided.\n${USAGE}`);
  }

  return {
    commands,
    concurrency: Math.min(commands.length, concurrency ?? DEFAULT_CONCURRENCY),
  };
}

export function labelForCommand(command) {
  const pnpmRun = /scripts\/pnpm-run\.mjs\s+([\w:.-]+)/.exec(command);
  if (pnpmRun) return pnpmRun[1];
  const script = /scripts\/([\w.-]+)/.exec(command);
  if (script) return script[1];
  return command;
}

function runCommand(command, { cwd, env }) {
  return new Promise((resolveResult) => {
    const startedAt = Date.now();
    const chunks = [];
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child.stdout?.on('data', (chunk) => chunks.push(chunk));
    child.stderr?.on('data', (chunk) => chunks.push(chunk));

    child.on('error', (error) => {
      resolveResult({
        command,
        label: labelForCommand(command),
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        output: `${Buffer.concat(chunks).toString('utf8')}\n${error.message}`.trim(),
      });
    });

    child.on('close', (code, signal) => {
      const output = Buffer.concat(chunks).toString('utf8').trim();
      const exitCode = code ?? 1;
      const suffix = signal ? `\nTerminated by signal ${signal}` : '';
      resolveResult({
        command,
        label: labelForCommand(command),
        exitCode,
        durationMs: Date.now() - startedAt,
        output: `${output}${suffix}`.trim(),
      });
    });
  });
}

export async function runParallel(
  commands,
  {
    concurrency = DEFAULT_CONCURRENCY,
    cwd = PACKAGE_ROOT,
    env = process.env,
    runner = runCommand,
    log = console.log,
    errorLog = console.error,
  } = {},
) {
  const childEnv = pnpmChildEnv(env);
  const limit = Math.max(1, Math.min(concurrency, commands.length));
  const results = new Array(commands.length);
  let nextIndex = 0;
  const startedAt = Date.now();

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= commands.length) return;
      results[index] = await runner(commands[index], { cwd, env: childEnv });
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));

  const failed = results.filter((result) => result.exitCode !== 0);
  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  if (failed.length > 0) {
    for (const result of failed) {
      errorLog(
        `\n--- FAIL: ${result.label} (exit ${result.exitCode}, ${(result.durationMs / 1000).toFixed(1)}s) ---`,
      );
      if (result.output) errorLog(result.output);
    }
    errorLog(
      `\n${failed.length}/${results.length} parallel checks failed in ${totalSec}s (concurrency=${limit}): ${failed.map((r) => r.label).join(', ')}`,
    );
    return failed[0].exitCode || 1;
  }

  log(`All ${results.length} parallel checks passed in ${totalSec}s (concurrency=${limit}).`);
  return 0;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`run-parallel: ${error.message}`);
    return 2;
  }
  return runParallel(parsed.commands, { concurrency: parsed.concurrency });
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isDirectRun) {
  main().then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error) => {
      console.error(`run-parallel: ${error.message}`);
      process.exitCode = 1;
    },
  );
}
