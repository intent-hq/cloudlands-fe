// @vitest-environment node
// @verify-changed-triggers: scripts/verify-changed.mjs, scripts/verify-unit-selection.mjs
// @verify-changed-triggers: scripts/generate-build-config.cjs, scripts/unit-test-prerequisites.mjs
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createVerificationPlan,
  parseArgs,
  runCli,
  runVerificationPlan,
} from './verify-changed.mjs';

const plannerUrl = new URL('./verify-changed.mjs', import.meta.url).href;
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
afterEach(() => vi.unstubAllEnvs());
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'resolved-unit-')));
  roots.push(root);
  vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'compile-cache'));
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  write('package.json', '{"type":"module"}');
  const config = `export default { resolve: { alias: { '@source': ${JSON.stringify(join(root, 'src'))} } }, test: { environment: 'node', exclude: ['**/node_modules/**', '**/excluded/**'], maxWorkers: 1 } };`;
  write('vitest.config.ts', config);
  write('src/source.ts', 'export const value = 1;');
  write('src/middle.ts', "export { value } from '@source/source';");
  for (const file of [
    'direct.test.ts',
    'related.test.ts',
    'declared.test.ts',
    'excluded/no.test.ts',
  ]) {
    write(
      file,
      `import { it, expect } from 'vitest';
import { appendFileSync } from 'node:fs';
appendFileSync('imports.jsonl', 'imported\\n');
${file === 'related.test.ts' ? "import { value } from './src/middle';" : 'const value = 1;'}
it('selected name', () => { appendFileSync('bodies.jsonl', JSON.stringify(${JSON.stringify(file)}) + '\\n'); expect(value).toBe(1); });`,
    );
  }
  const bodies = () =>
    existsSync(join(root, 'bodies.jsonl'))
      ? readFileSync(join(root, 'bodies.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
          .sort()
      : [];
  return { root, write, bodies, config };
}
function check(id: string, ...args: string[]) {
  return {
    id,
    label: id,
    executable: 'pnpm',
    args: ['exec', 'vitest', ...args, '--config', 'vitest.config.ts', '--maxWorkers=1'],
    lockKind: null,
  };
}
function plan(...checks: Array<ReturnType<typeof check> & { dependsOn?: string[] }>) {
  return { files: [], checks, prerequisites: [], fallbackReasons: [] };
}
const selection = () =>
  plan(
    check('vitest-direct', 'run', 'direct.test.ts', 'related.test.ts'),
    check('vitest-related', 'related', '--run', 'src/source.ts'),
    check('vitest-declared', 'run', 'declared.test.ts', 'direct.test.ts'),
  );
function isolatedRun(
  root: string,
  selected: ReturnType<typeof plan>,
  maxUnitFiles: number,
  nodeEnv?: string,
) {
  const driver = join(root, 'run-plan.mjs');
  writeFileSync(
    driver,
    `import { writeFileSync } from 'node:fs';
import { runVerificationPlan } from ${JSON.stringify(plannerUrl)};
const lines = [];
let error;
try { await runVerificationPlan(${JSON.stringify(selected)}, process.cwd(), { maxUnitFiles: ${maxUnitFiles}, log: line => lines.push(line) }); }
catch (cause) { error = cause.message; process.exitCode = 1; }
writeFileSync('plan-result.json', JSON.stringify({ lines, error }));`,
  );
  const env = { ...process.env };
  // An outer Vitest worker already supplies these; a real CLI invocation need not.
  delete env.VITEST;
  delete env.TEST;
  delete env.NODE_ENV;
  if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
  const child = spawnSync(process.execPath, [driver], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(child.error, child.stdout + child.stderr).toBeUndefined();
  expect(child.signal).toBeNull();
  return {
    ...JSON.parse(readFileSync(join(root, 'plan-result.json'), 'utf8')),
    status: child.status,
  };
}

// Runs a failing practice check through the real runner in a child process and
// returns what reached that process's own stdout, where an inherited Vitest
// child would print its FAIL lines into the parent suite's log.
function practiceRunOutput(root: string, underVitest: boolean) {
  const driver = join(root, 'practice-run.mjs');
  const failing = plan(check('vitest-direct', 'run', 'failure.test.ts'));
  writeFileSync(
    driver,
    `import { writeFileSync } from 'node:fs';
import { runVerificationPlan } from ${JSON.stringify(plannerUrl)};
let error = null;
try { await runVerificationPlan(${JSON.stringify(failing)}, process.cwd(), { log() {} }); }
catch (cause) { error = { message: cause.message, output: cause.output ?? null }; }
writeFileSync('practice-result.json', JSON.stringify(error));`,
  );
  const env = { ...process.env };
  delete env.VITEST;
  delete env.TEST;
  delete env.NODE_ENV;
  if (underVitest) env.VITEST = 'true';
  const child = spawnSync(process.execPath, [driver], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(child.error, child.stdout + child.stderr).toBeUndefined();
  const result = JSON.parse(readFileSync(join(root, 'practice-result.json'), 'utf8'));
  // CI colors Vitest output; compare text, not escape codes.
  const plain = (text: string | null) => (text === null ? null : stripVTControlCharacters(text));
  const error = result && { message: plain(result.message), output: plain(result.output) };
  return { stdout: stripVTControlCharacters(child.stdout + child.stderr), error };
}

describe('practice check output', () => {
  it('keeps a failing practice run out of the parent log under Vitest but in the failure', () => {
    const { root, write } = fixture();
    write(
      'failure.test.ts',
      "import { it, expect } from 'vitest'; it('fails', () => expect(1).toBe(2));",
    );
    const { stdout, error } = practiceRunOutput(root, true);
    expect(stdout, stdout).not.toMatch(/FAIL|failure\.test\.ts|Test Files/);
    expect(error?.message).toMatch(/vitest-direct failed with exit code 1/);
    expect(error?.message).toMatch(
      /captured output of vitest-direct[\s\S]*FAIL[\s\S]*failure\.test\.ts/,
    );
    expect(error?.output).toMatch(/Test Files\s+1 failed/);
  });

  it('does not wait on a grandchild that keeps a captured pipe open', async () => {
    const { root } = fixture();
    const lingering = `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(() => process.stdout.write("."), 200); setTimeout(() => process.exit(), 60000)'], { stdio: 'inherit' });
require('node:fs').writeFileSync('lingering.pid', String(child.pid));
console.log('FAIL lingering practice output');
process.exit(3);`;
    try {
      const error = await runVerificationPlan(
        plan({
          ...check('lingering', 'run'),
          executable: process.execPath,
          args: ['-e', lingering],
        }),
        root,
        { log() {} },
      ).catch((cause: Error & { exitCode?: number; output?: string }) => cause);
      // The grandchild lives 60s; waiting on it would exceed the test timeout.
      expect(error).toMatchObject({ exitCode: 3 });
      expect(stripVTControlCharacters((error as { output?: string }).output ?? '')).toContain(
        'FAIL lingering practice output',
      );
    } finally {
      // The grandchild also exits on EPIPE once its pipe is destroyed.
      const pidFile = join(root, 'lingering.pid');
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, 'utf8')));
        } catch {}
      }
    }
  });

  it('still streams check output to the terminal for a real verify:changed run', () => {
    const { root, write } = fixture();
    write(
      'failure.test.ts',
      "import { it, expect } from 'vitest'; it('fails', () => expect(1).toBe(2));",
    );
    const { stdout, error } = practiceRunOutput(root, false);
    expect(stdout).toMatch(/FAIL[\s\S]*failure\.test\.ts/);
    expect(error?.message).toBe('vitest-direct failed with exit code 1');
    expect(error?.output).toBeNull();
  });
});

describe('resolved unit selections with installed Vitest', () => {
  it('resolves direct, transitive alias-related and declared paths without executing bodies, and counts their union', async () => {
    const { root, bodies } = fixture();
    const lines: string[] = [];
    await runVerificationPlan(selection(), root, {
      resolvedPlan: true,
      log: (line: string) => lines.push(line),
    });
    expect(bodies()).toEqual([]);
    expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
    expect(lines).toContain('verify:changed: resolved unit files: 3 unique');
    for (const file of ['direct.test.ts', 'related.test.ts', 'declared.test.ts'])
      expect(lines).toContain(`  - ${file}`);
    expect(lines).toContain('  vitest-related: 1 file(s)');
  });
  it('resolves changed test helpers and lint rules to their importers, and an unimported one to an empty passing lane', async () => {
    const { root, write } = fixture();
    write('tests/helpers/shared.ts', 'export const value = 1;');
    write('tests/helpers/orphan.ts', 'export const unused = 1;');
    write('eslint-rules/rule.js', 'export default { meta: {} };');
    write(
      'helper.test.ts',
      `import { it, expect } from 'vitest';
import { value } from './tests/helpers/shared';
import rule from './eslint-rules/rule.js';
it('uses both', () => expect([value, typeof rule.meta]).toEqual([1, 'object']));`,
    );
    // The planner's own command, without the generated-config prerequisite the
    // fixture has no generator for.
    const relatedLane = (file: string) => {
      const planned = createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] });
      const lane = planned.checks.find((entry) => entry.id === 'vitest-related');
      expect(lane?.args.slice(-1)).toEqual([file]);
      return plan({ ...lane!, dependsOn: undefined } as ReturnType<typeof check>);
    };
    const resolved = async (file: string) => {
      const lines: string[] = [];
      await runVerificationPlan(relatedLane(file), root, {
        resolvedPlan: true,
        log: (line: string) => lines.push(line),
      });
      return lines;
    };

    for (const file of ['tests/helpers/shared.ts', 'eslint-rules/rule.js']) {
      const lines = await resolved(file);
      expect(lines).toContain('  vitest-related: 1 file(s)');
      expect(lines).toContain('    - helper.test.ts');
    }
    expect(await resolved('tests/helpers/orphan.ts')).toEqual(
      expect.arrayContaining([
        'verify:changed: resolved unit files: 0 unique',
        '  vitest-related: 0 file(s)',
      ]),
    );
    await expect(
      runVerificationPlan(relatedLane('tests/helpers/orphan.ts'), root, { log() {} }),
    ).resolves.toBeUndefined();
  });
  it('rejects an exceeded union budget before even an earlier check can run', async () => {
    const { root, bodies } = fixture();
    const p = selection();
    p.checks.unshift({
      ...check('earlier', 'run', 'direct.test.ts'),
      executable: process.execPath,
      args: ['-e', "require('fs').writeFileSync('earlier-ran','yes')"],
    });
    await expect(runVerificationPlan(p, root, { maxUnitFiles: 2, log() {} })).rejects.toThrow(
      /3.*--max-unit-files 2/,
    );
    expect(bodies()).toEqual([]);
    expect(existsSync(join(root, 'earlier-ran'))).toBe(false);
  });
  it.each([3, undefined])(
    'executes the entire resolved union with budget %s, preserving assertion failures and filters',
    async (maxUnitFiles) => {
      const { root, bodies, write } = fixture();
      await runVerificationPlan(selection(), root, { maxUnitFiles, log() {} });
      expect(bodies()).toEqual([
        'declared.test.ts',
        'direct.test.ts',
        'direct.test.ts',
        'related.test.ts',
        'related.test.ts',
      ]);
      write(
        'failure.test.ts',
        "import { it, expect } from 'vitest'; it('wanted', () => expect(1).toBe(2));",
      );
      await expect(
        runVerificationPlan(
          plan(check('vitest-direct', 'run', 'failure.test.ts', '-t', 'wanted')),
          root,
          { log() {} },
        ),
      ).rejects.toThrow(/exit code 1/);
    },
  );
  it('resolves full fallback and refuses missing direct selections or broken related discovery without bodies', async () => {
    const { root, bodies, write } = fixture();
    const lines: string[] = [];
    await runVerificationPlan(plan(check('vitest-full', 'run')), root, {
      resolvedPlan: true,
      log: (line: string) => lines.push(line),
    });
    expect(lines).toContain('verify:changed: resolved unit files: 3 unique');
    await expect(
      runVerificationPlan(plan(check('vitest-direct', 'run', 'absent.test.ts')), root, {
        log() {},
      }),
    ).rejects.toThrow(/resolve|selected no/i);
    write('src/middle.ts', 'export const = ;');
    await expect(runVerificationPlan(selection(), root, { log() {} })).rejects.toThrow(/resolve/i);
    expect(bodies()).toEqual([]);
  });

  it.each(['missing', 'obsolete'])(
    'prepares %s build config before discovery and budget rejection',
    async (state) => {
      const { root, write, bodies } = fixture();
      write(
        'scripts/generate-build-config.cjs',
        readFileSync('scripts/generate-build-config.cjs', 'utf8'),
      );
      mkdirSync(join(root, 'src/main'), { recursive: true });
      if (state === 'obsolete') {
        write('src/main/build-config.generated.ts', 'export const BUILD_CONFIG = {};');
      }
      write(
        'vitest.config.ts',
        `import { BUILD_CONFIG } from './src/main/build-config.generated';
if (BUILD_CONFIG.ISOLATED_TEST_BUILD_ID !== 'manual-123-1') throw new Error('stale build config');
export default { test: { environment: 'node', maxWorkers: 1 } };`,
      );
      vi.stubEnv('INTENT_ISOLATED_TEST_BUILD_ID', 'manual-123-1');
      vi.stubEnv('INTENT_ISOLATED_TEST_BACKEND_SHA', 'a'.repeat(40));
      const planned = createVerificationPlan(['direct.test.ts', 'declared.test.ts'], {
        root,
        ctTests: [],
        declaredSuites: [],
      });
      const selected = {
        ...planned,
        checks: planned.checks.filter((entry) => entry.id === 'vitest-direct'),
      };
      expect(selected.checks).toHaveLength(1);
      const lines: string[] = [];
      await expect(
        runVerificationPlan(selected, root, {
          maxUnitFiles: 1,
          log: (line: string) => lines.push(line),
        }),
      ).rejects.toThrow(/2.*--max-unit-files 1/);
      expect(lines).toContain('verify:changed: resolved unit files: 2 unique');
      expect(bodies()).toEqual([]);
      expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
      await runVerificationPlan(selected, root, { maxUnitFiles: 2, log() {} });
      expect(bodies()).toEqual(['declared.test.ts', 'direct.test.ts']);
      rmSync(join(root, 'imports.jsonl'));
      rmSync(join(root, 'bodies.jsonl'));
      vi.stubEnv('INTENT_ISOLATED_TEST_BACKEND_SHA', '');
      const discover = vi.fn();
      await expect(
        runVerificationPlan(selected, root, {
          maxUnitFiles: 2,
          resolveUnitSelections: discover,
          log() {},
        }),
      ).rejects.toThrow(/failed/);
      expect(discover).not.toHaveBeenCalled();
      expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
      expect(bodies()).toEqual([]);
    },
  );
  it('fails before discovery when prerequisites fail, and before bodies on an invalid config', async () => {
    const { root, write, bodies } = fixture();
    const lines: string[] = [];
    const p = {
      ...plan({ ...check('vitest-direct', 'run', 'direct.test.ts'), dependsOn: ['fixture'] }),
      prerequisites: [
        {
          id: 'fixture',
          label: 'fixture',
          executable: process.execPath,
          args: ['-e', 'process.exit(1)'],
          lockKind: null,
        },
      ],
    };
    await expect(
      runVerificationPlan(p, root, { log: (line: string) => lines.push(line) }),
    ).rejects.toThrow(/fixture failed/);
    expect(lines).toEqual([]);
    expect(bodies()).toEqual([]);
    write('vitest.config.ts', 'throw new Error("broken config"); export default {};');
    await expect(runVerificationPlan(selection(), root, { log() {} })).rejects.toThrow(
      /broken config/,
    );
    expect(bodies()).toEqual([]);
  });

  it('includes UI invariant suites in the union and preserves marker validation', async () => {
    const { root, write, bodies } = fixture();
    write(
      'scripts/invariant.test.ts',
      `// @ui-invariant
import { it } from 'vitest';
import { appendFileSync } from 'node:fs';
it('invariant', () => appendFileSync('bodies.jsonl', JSON.stringify('scripts/invariant.test.ts') + '\\n'));`,
    );
    const ui = { ...check('vitest-ui-invariants'), args: ['run', 'test:ui-invariants'] };
    const p = plan(check('vitest-direct', 'run', 'scripts/invariant.test.ts'), ui);
    const lines: string[] = [];
    await runVerificationPlan(p, root, {
      resolvedPlan: true,
      maxUnitFiles: 1,
      log: (line: string) => lines.push(line),
    });
    expect(lines).toContain('verify:changed: resolved unit files: 1 unique');
    expect(lines).toContain('  vitest-ui-invariants: 1 file(s)');
    expect(bodies()).toEqual([]);
    write('scripts/unmarked.test.ts', 'const inventory = buildUiComponentInventory();');
    await expect(runVerificationPlan(p, root, { resolvedPlan: true, log() {} })).rejects.toThrow(
      /marker/,
    );
    expect(bodies()).toEqual([]);
  });

  it('forwards resolved-plan and the budget through the CLI after environment checks', async () => {
    const { root, bodies, write } = fixture();
    write(
      'scripts/generate-build-config.cjs',
      readFileSync('scripts/generate-build-config.cjs', 'utf8'),
    );
    mkdirSync(join(root, 'src/main'), { recursive: true });
    const calls: string[] = [];
    const lines: string[] = [];
    const options = {
      checkNode: () => {
        calls.push('node');
        return { ok: true };
      },
      checkDeps: () => {
        calls.push('deps');
        return { ok: true };
      },
      ensureI18n: async () => {
        calls.push('i18n');
        return { ok: true };
      },
      log: (line: string) => lines.push(line),
    };
    await expect(
      runCli(['--resolved-plan', '--max-unit-files=1', 'direct.test.ts'], root, options),
    ).resolves.toBe(0);
    expect(calls).toEqual(['node', 'deps', 'i18n']);
    expect(lines).toContain('verify:changed: resolved unit files: 1 unique');
    await expect(runCli(['--max-unit-files=0', 'direct.test.ts'], root, options)).rejects.toThrow(
      /--max-unit-files 0/,
    );
    expect(bodies()).toEqual([]);
  });

  it('allows an empty related result at a zero budget and preserves name-filter arguments', async () => {
    const { root, write, bodies } = fixture();
    write('src/unreferenced.ts', 'export const value = 2;');
    await runVerificationPlan(
      plan(check('vitest-related', 'related', '--run', 'src/unreferenced.ts')),
      root,
      { maxUnitFiles: 0, log() {} },
    );
    expect(bodies()).toEqual([]);
    write(
      'filtered.test.ts',
      `import { it } from 'vitest'; import { writeFileSync } from 'node:fs';
it('name with spaces', () => writeFileSync('filtered-ran', 'yes'));
it('unselected', () => { throw new Error('name filter lost'); });`,
    );
    await runVerificationPlan(
      plan(check('vitest-direct', 'run', 'filtered.test.ts', '-t', 'name with spaces')),
      root,
      { maxUnitFiles: 1, log() {} },
    );
    expect(existsSync(join(root, 'filtered-ran'))).toBe(true);
  });

  it.each([undefined, 'production'])(
    'matches CLI environment defaults outside a Vitest worker (NODE_ENV=%s)',
    (nodeEnv) => {
      const { root, write, bodies } = fixture();
      write(
        'vitest.config.ts',
        `export default { test: { environment: 'node', maxWorkers: 1,
include: process.env.VITEST === 'true' && process.env.TEST === 'true' && process.env.NODE_ENV === ${JSON.stringify(nodeEnv ?? 'test')} ? ['direct.test.ts', 'declared.test.ts'] : ['direct.test.ts'] } };`,
      );
      const selected = plan(check('vitest-full', 'run'));
      const rejected = isolatedRun(root, selected, 1, nodeEnv);
      expect(rejected.status).toBe(1);
      expect(rejected.error).toMatch(/2 unit files exceed/);
      expect(bodies()).toEqual([]);
      expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
      const accepted = isolatedRun(root, selected, 2, nodeEnv);
      expect(accepted.status).toBe(0);
      const paths = accepted.lines
        .filter((line: string) => line.startsWith('  - '))
        .map((line: string) => line.slice(4));
      expect(paths).toEqual(bodies());
    },
  );

  it.each([{ extraArgs: [] }, { extraArgs: ['--shard=2/2'] }])(
    'matches config sharding and CLI overrides outside a worker: %j',
    ({ extraArgs }) => {
      const { root, write, bodies, config } = fixture();
      write('vitest.config.ts', config.replace('maxWorkers: 1', "maxWorkers: 1, shard: '1/2'"));
      const result = isolatedRun(root, plan(check('vitest-full', 'run', ...extraArgs)), 3);
      expect(result.status).toBe(0);
      const paths = result.lines
        .filter((line: string) => line.startsWith('  - '))
        .map((line: string) => line.slice(4));
      expect(paths).toEqual(bodies());
      expect(paths).toHaveLength(extraArgs.length ? 1 : 2);
      rmSync(join(root, 'bodies.jsonl'));
      const bounded = isolatedRun(
        root,
        plan(check('vitest-full', 'run', ...extraArgs)),
        paths.length,
      );
      expect(bounded.status).toBe(0);
      expect(bodies()).toEqual(paths);
    },
  );

  it('uses the configured shard sequencer and rejects invalid shard counts before imports', () => {
    const { root, write, bodies, config } = fixture();
    write('vitest.config.ts', config.replace('maxWorkers: 1', "maxWorkers: 1, shard: '1/9'"));
    const selected = plan(check('vitest-full', 'run'));
    const rejected = isolatedRun(root, selected, 3);
    expect(rejected.status).toBe(1);
    expect(rejected.error).toMatch(/shard count exceeds/);
    expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
    write(
      'vitest.config.ts',
      `import { BaseSequencer } from 'vitest/node';
class FocusedShard extends BaseSequencer { async shard(files) { return files.filter(file => file.moduleId.endsWith('/direct.test.ts')); } }
${config.replace('maxWorkers: 1', "maxWorkers: 1, shard: '1/2', sequence: { sequencer: FocusedShard }")}`,
    );
    const accepted = isolatedRun(root, selected, 1);
    expect(accepted.status).toBe(0);
    expect(accepted.lines).toContain('verify:changed: resolved unit files: 1 unique');
    expect(bodies()).toEqual(['direct.test.ts']);
  });

  it('matches static pre-parse file selection without importing skipped suites', () => {
    const { root, write, bodies, config } = fixture();
    write(
      'vitest.config.ts',
      config.replace('maxWorkers: 1', 'maxWorkers: 1, experimental: { preParse: true }'),
    );
    write(
      'declared.test.ts',
      `import { it } from 'vitest'; import { writeFileSync } from 'node:fs';
writeFileSync('skipped-imported', 'yes'); it.skip('skip', () => { throw new Error('skipped body ran'); });`,
    );
    const result = isolatedRun(root, plan(check('vitest-full', 'run')), 3);
    expect(result.status).toBe(0);
    const paths = result.lines
      .filter((line: string) => line.startsWith('  - '))
      .map((line: string) => line.slice(4));
    expect(paths).toEqual(bodies());
    expect(paths).toEqual(['direct.test.ts', 'related.test.ts']);
    expect(existsSync(join(root, 'skipped-imported'))).toBe(false);
  });

  it.each([
    { name: 'configured Vite root', testRoot: false, cliRoot: false },
    { name: 'explicit CLI root', testRoot: false, cliRoot: true },
    { name: 'configured test.root', testRoot: true, cliRoot: false },
    { name: 'test.root over CLI root', testRoot: true, cliRoot: true },
  ])('preserves root precedence and execution identity: $name', ({ testRoot, cliRoot }) => {
    const { root, write, bodies } = fixture();
    write(
      'vitest.config.ts',
      'export default ' +
        JSON.stringify({
          root: join(root, 'suite'),
          test: {
            environment: 'node',
            maxWorkers: 1,
            include: ['[abc].test.ts'],
            ...(testRoot ? { root: join(root, 'test-suite') } : {}),
          },
        }),
    );
    for (const file of [
      'a.test.ts',
      'suite/b.test.ts',
      'suite/c.test.ts',
      'test-suite/b.test.ts',
      'test-suite/c.test.ts',
    ]) {
      write(
        file,
        `import { it } from 'vitest'; import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(root, 'imports.jsonl'))}, 'imported\\n');
it('body', () => appendFileSync(${JSON.stringify(join(root, 'bodies.jsonl'))}, ${JSON.stringify(JSON.stringify(file) + '\n')}));`,
      );
    }
    const expected = testRoot
      ? ['test-suite/b.test.ts', 'test-suite/c.test.ts']
      : cliRoot
        ? ['a.test.ts']
        : ['suite/b.test.ts', 'suite/c.test.ts'];
    const selected = plan(check('vitest-full', 'run', ...(cliRoot ? ['--root', root] : [])));
    const rejected = isolatedRun(root, selected, expected.length - 1);
    expect(rejected.status).toBe(1);
    expect(rejected.error).toMatch(/unit files exceed/);
    expect(bodies()).toEqual([]);
    expect(existsSync(join(root, 'imports.jsonl'))).toBe(false);
    const accepted = isolatedRun(root, selected, expected.length);
    expect(accepted.status).toBe(0);
    const paths = accepted.lines
      .filter((line: string) => line.startsWith('  - '))
      .map((line: string) => line.slice(4));
    expect(paths).toEqual(expected);
    expect(bodies()).toEqual(expected);
  });

  it('caches vitest related dependencies across runs and invalidates when sources or imports change', async () => {
    const { root, write } = fixture();
    const past = new Date(vi.getRealSystemTime() - 10_000);
    const backdate = (...rels: string[]) => {
      for (const rel of rels) utimesSync(join(root, rel), past, past);
    };
    backdate('related.test.ts', 'src/middle.ts', 'src/source.ts', 'src', '.');
    const relatedPlan = () => plan(check('vitest-related', 'related', '--run', 'src/source.ts'));
    const resolveFiles = async () => {
      const lines: string[] = [];
      await runVerificationPlan(relatedPlan(), root, {
        resolvedPlan: true,
        log: (line: string) => lines.push(line),
      });
      return lines;
    };
    const cachePath = join(root, '.dev/verify-changed/vitest-related-deps.json');

    const beforeScan = vi.getRealSystemTime();
    expect(await resolveFiles()).toContain('    - related.test.ts');
    const afterScan = vi.getRealSystemTime();
    expect(existsSync(cachePath)).toBe(true);
    const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
    expect(cached.writtenAt).toBeGreaterThanOrEqual(beforeScan);
    expect(cached.writtenAt).toBeLessThanOrEqual(afterScan);
    expect(cached.files[join(root, 'related.test.ts')]).toBeDefined();

    // Second run hydrates seeded EnvironmentModuleNode entries from cache.
    expect(await resolveFiles()).toContain('    - related.test.ts');

    // Editing an importer so it re-transforms while importing a still-cached
    // module (./src/middle) must work cleanly with Vite's updateModuleInfo().
    write(
      'related.test.ts',
      "import { it, expect } from 'vitest';\nimport { value } from './src/middle';\nit('edited', () => expect(value).toBe(1));",
    );
    expect(await resolveFiles()).toContain('    - related.test.ts');

    // Removing the import invalidates the cached dependency entry for related.test.ts.
    write(
      'related.test.ts',
      "import { it, expect } from 'vitest';\nit('alone', () => expect(1).toBe(1));",
    );
    expect(await resolveFiles()).toContain('  vitest-related: 0 file(s)');

    // Restoring it re-selects the suite.
    write(
      'related.test.ts',
      "import { it, expect } from 'vitest';\nimport { value } from './src/middle';\nit('back', () => expect(value).toBe(1));",
    );
    expect(await resolveFiles()).toContain('    - related.test.ts');
  });

  it('invalidates a cached directory-index import when a higher-priority sibling module is added', async () => {
    const { root, write } = fixture();
    write('src/widget/index.ts', 'export const widget = "index";\n');
    write(
      'tests/example.test.ts',
      "import { it, expect } from 'vitest';\nimport { widget } from '../src/widget';\nit('uses widget', () => expect(widget).toBeTruthy());\n",
    );
    const past = new Date(vi.getRealSystemTime() - 10_000);
    for (const rel of [
      'src/widget/index.ts',
      'src/widget',
      'src',
      'tests/example.test.ts',
      'tests',
    ]) {
      utimesSync(join(root, rel), past, past);
    }

    const resolveSelected = async (target: string, noCache = false) => {
      const lines: string[] = [];
      if (noCache) vi.stubEnv('VERIFY_UNIT_SELECTION_NO_CACHE', '1');
      else vi.unstubAllEnvs();
      await runVerificationPlan(plan(check('vitest-related', 'related', '--run', target)), root, {
        resolvedPlan: true,
        log: (line: string) => lines.push(line),
      });
      return lines.filter((line) => line.startsWith('    - ')).map((line) => line.slice(6));
    };

    // Warm the cache on the initial barrel resolution (`src/widget/index.ts`).
    expect(await resolveSelected('src/widget/index.ts')).toEqual(['tests/example.test.ts']);
    const cachePath = join(root, '.dev/verify-changed/vitest-related-deps.json');
    const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
    expect(cached.files[join(root, 'tests/example.test.ts')]).toBeDefined();
    expect(cached.dirs[join(root, 'src')]).toBeDefined();

    // Add `src/widget.ts` without touching `tests/example.test.ts` or `src/widget/index.ts`.
    write('src/widget.ts', 'export const widget = "sibling";\n');

    // Warm selection must match cold selection and pick up `tests/example.test.ts`.
    const warm = await resolveSelected('src/widget.ts', false);
    const cold = await resolveSelected('src/widget.ts', true);
    expect(warm).toEqual(['tests/example.test.ts']);
    expect(warm).toEqual(cold);
  });

  it.each([
    { direction: 'forward', offsetMs: 20 * 60 * 60 * 1000 },
    { direction: 'backward', offsetMs: -20 * 60 * 60 * 1000 },
  ])(
    'caches related dependencies against real filesystem and child-process clocks when Date.now is shifted $direction',
    async ({ offsetMs }) => {
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => vi.getRealSystemTime() + offsetMs);
      try {
        const { root } = fixture();
        const past = new Date(vi.getRealSystemTime() - 10_000);
        for (const rel of ['related.test.ts', 'src/middle.ts', 'src/source.ts', 'src', '.']) {
          utimesSync(join(root, rel), past, past);
        }
        const cachePath = join(root, '.dev/verify-changed/vitest-related-deps.json');
        const lines: string[] = [];
        const beforeScan = vi.getRealSystemTime();
        await runVerificationPlan(
          plan(check('vitest-related', 'related', '--run', 'src/source.ts')),
          root,
          { resolvedPlan: true, log: (line: string) => lines.push(line) },
        );
        const afterScan = vi.getRealSystemTime();
        expect(lines).toContain('    - related.test.ts');
        const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
        expect(cached.writtenAt).toBeGreaterThanOrEqual(beforeScan);
        expect(cached.writtenAt).toBeLessThanOrEqual(afterScan);
        expect(cached.files[join(root, 'related.test.ts')]).toBeDefined();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('accepts explicit planning and nonnegative integer budgets; rejects ambiguous or malformed limits', () => {
    expect(parseArgs(['--resolved-plan', '--max-unit-files', '0', 'src/source.ts'])).toMatchObject({
      resolvedPlan: true,
      maxUnitFiles: 0,
      paths: ['src/source.ts'],
    });
    expect(parseArgs(['--max-unit-files=3'])).toMatchObject({ maxUnitFiles: 3 });
    for (const args of [
      ['--max-unit-files'],
      ['--max-unit-files=-1'],
      ['--max-unit-files=1.5'],
      ['--max-unit-files=wat'],
      ['--dry-run', '--max-unit-files=1'],
    ])
      expect(() => parseArgs(args)).toThrow();
  });
});
