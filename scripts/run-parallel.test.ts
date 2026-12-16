// @verify-changed-triggers: scripts/run-parallel.mjs, scripts/pnpm-run.mjs, scripts/pnpm-launcher.mjs, pnpm-workspace.yaml
// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pnpmInvocation } from './pnpm-launcher.mjs';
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

  it('sanitizes pnpm verify-deps env vars before passing env to parallel runners', async () => {
    const seenEnvs: Array<Record<string, string | undefined>> = [];

    const code = await runParallel(['node scripts/pnpm-run.mjs lint:a'], {
      concurrency: 1,
      env: {
        PATH: '/usr/bin',
        pnpm_config_verify_deps_before_run: 'false',
        npm_config_verify_deps_before_run: 'warn',
      },
      log: () => {},
      errorLog: () => {},
      runner: async (
        command: string,
        opts: { cwd: string; env: Record<string, string | undefined> },
      ) => {
        seenEnvs.push(opts.env);
        return {
          command,
          label: labelForCommand(command),
          exitCode: 0,
          durationMs: 1,
          output: '',
        };
      },
    });

    expect(code).toBe(0);
    expect(seenEnvs).toHaveLength(1);
    expect(seenEnvs[0]).not.toHaveProperty('pnpm_config_verify_deps_before_run');
    expect(seenEnvs[0].npm_config_verify_deps_before_run).toBe('false');
  });

  it('runs concurrent nested pnpm-run scripts after a fresh install without racing on workspace state', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-parallel-pnpm-state-'));
    try {
      mkdirSync(join(root, 'scripts'), { recursive: true });
      copyFileSync(resolve('scripts/run-parallel.mjs'), join(root, 'scripts/run-parallel.mjs'));
      copyFileSync(resolve('scripts/pnpm-run.mjs'), join(root, 'scripts/pnpm-run.mjs'));
      copyFileSync(resolve('scripts/pnpm-launcher.mjs'), join(root, 'scripts/pnpm-launcher.mjs'));
      copyFileSync(resolve('pnpm-workspace.yaml'), join(root, 'pnpm-workspace.yaml'));

      const { packageManager } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
      const workers = Array.from(
        { length: 8 },
        (_, index) => `"node scripts/pnpm-run.mjs worker:${index}"`,
      );
      workers.push('"node scripts/pnpm-run.mjs worker:nested"');

      const workerScripts = Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [
          `worker:${index}`,
          `node -e "process.stdout.write('ok-${index}\\n')"`,
        ]),
      );

      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          name: 'run-parallel-pnpm-state-fixture',
          private: true,
          packageManager,
          scripts: {
            ...workerScripts,
            'worker:nested': 'node scripts/pnpm-run.mjs worker:0',
            'lint:parallel': `node scripts/run-parallel.mjs --concurrency=8 ${workers.join(' ')}`,
          },
        }),
      );

      const env = {
        ...process.env,
        CI: 'true',
        TMPDIR: root,
        TEMP: root,
        TMP: root,
      };
      delete env.pnpm_config_verify_deps_before_run;
      delete env.npm_config_verify_deps_before_run;

      // Fresh install creates node_modules/.pnpm-workspace-state-v1.json and lockfile.
      const installCmd = pnpmInvocation(['install', '--store-dir', join(root, 'store')], { env });
      const installResult = spawnSync(installCmd.executable, installCmd.args, {
        cwd: root,
        env,
        encoding: 'utf8',
        shell: installCmd.shell,
        windowsVerbatimArguments: installCmd.shell,
      });
      expect(installResult.status, `${installResult.stdout}\n${installResult.stderr}`).toBe(0);

      const statePath = join(root, 'node_modules/.pnpm-workspace-state-v1.json');
      const stateBefore = readFileSync(statePath, 'utf8');
      const parsedBefore = JSON.parse(stateBefore) as { lastValidatedTimestamp: number };

      // Advance package.json mtime past lastValidatedTimestamp (as happens when a script is
      // edited after pnpm install). Without the fix, every nested pnpm child enters
      // checkDepsStatus -> updateWorkspaceState and non-atomically rewrites the state file
      // while siblings call loadWorkspaceState -> JSON.parse.
      const futureSeconds = (parsedBefore.lastValidatedTimestamp + 60_000) / 1000;
      utimesSync(join(root, 'package.json'), futureSeconds, futureSeconds);

      const runCmd = pnpmInvocation(['run', 'lint:parallel'], { env });
      const runResult = spawnSync(runCmd.executable, runCmd.args, {
        cwd: root,
        env,
        encoding: 'utf8',
        shell: runCmd.shell,
        windowsVerbatimArguments: runCmd.shell,
      });

      expect(runResult.status, `${runResult.stdout}\n${runResult.stderr}`).toBe(0);
      expect(runResult.stdout).toContain('All 9 parallel checks passed');
      // Structural proof: no nested child touched or rewrote the workspace state file.
      expect(readFileSync(statePath, 'utf8')).toBe(stateBefore);

      // Even if the state file is truncated mid-write by an external writer, parallel
      // nested pnpm runs never read it via loadWorkspaceState.
      writeFileSync(statePath, '');
      const truncatedResult = spawnSync(runCmd.executable, runCmd.args, {
        cwd: root,
        env,
        encoding: 'utf8',
        shell: runCmd.shell,
        windowsVerbatimArguments: runCmd.shell,
      });
      expect(truncatedResult.status, `${truncatedResult.stdout}\n${truncatedResult.stderr}`).toBe(
        0,
      );
      expect(truncatedResult.stdout).toContain('All 9 parallel checks passed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
