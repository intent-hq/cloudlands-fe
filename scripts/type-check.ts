#!/usr/bin/env tsx
/**
 * Type-checks every TypeScript program the app ships, without emitting files:
 * renderer (tsconfig.json), Electron main (tsconfig.main.json) and preload
 * (tsconfig.preload.json). tsconfig.json excludes src/main and src/preload, so a
 * renderer-only check misses them.
 *
 * Usage: tsx scripts/type-check.ts [--quiet] [--project=<renderer|main|preload>]...
 *   --project  Check only the named programs. `type-check:renderer` (prebuild, CI) uses
 *              it because build:main and build:preload compile their own programs.
 *   --quiet    Print nothing on success and only the diagnostics on failure.
 *
 * TYPE_CHECK_SKIP_RENDERER=1 drops the renderer program, but only under GitHub Actions: the
 * PR workflow's "Architecture validation" step sets it because its own "Type check
 * (renderer)" step already ran it. Local runs ignore it, so a stray export never hides errors.
 */

import { spawn } from 'child_process';
import { existsSync, realpathSync } from 'fs';
import { createRequire } from 'module';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { envWithHeapFloor, RENDERER_TSC_HEAP_MB } from './node-heap-options.mjs';
import { scriptArgs } from './script-args.mjs';

export { RENDERER_TSC_HEAP_MB };

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);

type Command = { label: string; args: string[]; env?: NodeJS.ProcessEnv };
type Project = { tsconfig: string; generate: Command[]; heapMb?: number };

const PROJECTS: Record<string, Project> = {
  renderer: { tsconfig: 'tsconfig.json', generate: [], heapMb: RENDERER_TSC_HEAP_MB },
  main: {
    tsconfig: 'tsconfig.main.json',
    generate: [
      {
        label: 'Generate main build config',
        args: ['scripts/generate-build-config.cjs', '--if-missing'],
      },
      // tsconfig.main.json includes the gitignored src/shared/paraglide output.
      {
        label: 'Generate i18n messages (if stale)',
        args: ['scripts/paraglide-inputs-hash.mjs', '--if-stale'],
      },
    ],
  },
  preload: {
    tsconfig: 'tsconfig.preload.json',
    generate: [
      {
        label: 'Generate preload IPC channels',
        args: [require.resolve('tsx/cli'), 'scripts/inline-ipc-channels.ts'],
      },
    ],
  },
};

const USAGE = `Usage: tsx scripts/type-check.ts [--quiet] [--project=<${Object.keys(PROJECTS).join('|')}>]...`;

function parseArgs(argv: string[]) {
  let quiet = false;
  const selected: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--quiet') quiet = true;
    else if (arg === '--project') selected.push(argv[++i] ?? '');
    else if (arg.startsWith('--project=')) selected.push(arg.slice('--project='.length));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  for (const name of selected) {
    if (!(name in PROJECTS)) throw new Error(`Unknown project: ${name || '(none)'}`);
  }
  return { quiet, names: selected.length ? [...new Set(selected)] : Object.keys(PROJECTS) };
}

function run({ args, env }: Command): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env ? { env } : {}),
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ code: 1, output: `${error.message}\n` }));
    child.on('close', (code, signal) =>
      resolve({ code: code ?? 1, output: signal ? `${output}Killed by ${signal}\n` : output }),
    );
  });
}

async function main() {
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(scriptArgs());
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const { quiet } = options;
  const log = (line: string) => quiet || console.log(line);
  const skipRenderer =
    process.env.TYPE_CHECK_SKIP_RENDERER === '1' && process.env.GITHUB_ACTIONS === 'true';
  const names = options.names.filter((name) => !(skipRenderer && name === 'renderer'));
  if (names.length < options.names.length) {
    log('⏭️  Renderer type check skipped (TYPE_CHECK_SKIP_RENDERER=1): CI ran it as its own step.');
  }
  if (!names.length) return 0;

  for (const name of names) {
    for (const step of PROJECTS[name].generate) {
      const { code, output } = await run(step);
      if (code !== 0) {
        process.stderr.write(output);
        console.error(`❌ ${step.label} failed`);
        return 1;
      }
    }
  }

  log(`🔍 Type checking ${names.join(', ')}...`);
  const tsc = require.resolve('typescript/bin/tsc');
  // Independent programs: run them together so the wall time is the slowest one.
  const results = await Promise.all(
    names.map(async (name) => {
      const { tsconfig, heapMb } = PROJECTS[name];
      return {
        name,
        tsconfig,
        ...(await run({
          label: name,
          // Own build info: the tsconfig's file under dist/ belongs to build:main/build:preload.
          args: [
            tsc,
            '-p',
            tsconfig,
            '--noEmit',
            '--incremental',
            '--tsBuildInfoFile',
            `.cache/type-check/${name}.tsbuildinfo`,
          ],
          env: heapMb ? envWithHeapFloor(process.env, heapMb) : undefined,
        })),
      };
    }),
  );

  // Quiet hides progress, never the diagnostics (manual signed build run 43173439392).
  const failed = results.filter((result) => result.code !== 0);
  for (const { name, tsconfig, output } of failed) {
    process.stderr.write(output || `tsc -p ${tsconfig} failed without output\n`);
    console.error(`❌ Type check failed: ${name} (${tsconfig})`);
  }
  if (failed.length) return 1;
  log('✅ Type check passed');
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isDirectRun) {
  // exitCode, not exit(): a piped stderr may still be flushing the diagnostics.
  main().then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
