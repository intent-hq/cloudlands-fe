// @vitest-environment node
// @verify-changed-triggers: scripts/verify-changed.mjs, scripts/verify-unit-selection.mjs
// @verify-changed-triggers: scripts/verify-changed-receipts.mjs, scripts/verify-changed-coverage.mjs
// @verify-changed-triggers: scripts/verify-changed-receipt-reporter.mjs, scripts/verify-changed-run-files.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVerificationPlan, runVerificationPlan } from './verify-changed.mjs';

const plannerUrl = new URL('./verify-changed.mjs', import.meta.url).href;
const UNIT_LANES = new Set([
  'vitest-direct',
  'vitest-related',
  'vitest-declared',
  'vitest-ui-invariants',
]);
const FIXTURE_CONFIG =
  "export default { test: { environment: 'node', maxWorkers: 2, include: ['src/**/*.test.ts'] } };\n";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
afterEach(() => vi.unstubAllEnvs());

type Coverage = {
  attempt: string;
  complete: boolean;
  checks: Array<{ id: string; status: string; source_attempt?: string }>;
  unitFiles: Array<{ lane: string; file: string; status: string; source_attempt?: string }>;
};

// A tiny real package: git, the installed Vitest, an import graph, a declared
// disk-reading suite and a UI-invariant suite. Every test body appends its
// file name to an ignored journal, which is the execution oracle.
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'verify-resume-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'verify-resume-flags-')));
  roots.push(root, outside);
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  write('.gitignore', 'node_modules\n.dev/\nbodies.jsonl\n');
  vi.stubEnv('NODE_COMPILE_CACHE', join(outside, 'compile-cache'));
  write(
    'package.json',
    JSON.stringify({
      type: 'module',
      scripts: {
        'test:ui-invariants': `node ${JSON.stringify(resolve('scripts/ui-invariant-suites.mjs'))}`,
      },
    }),
  );
  write('vitest.config.ts', FIXTURE_CONFIG);
  const body = (name: string, extra = '') =>
    `import { appendFileSync } from 'node:fs';
${extra}
it('runs', async () => { appendFileSync(${JSON.stringify(join(root, 'bodies.jsonl'))}, ${JSON.stringify(name)} + '\\n'); BODY });`;
  const test = (name: string, imports: string, assertion = 'expect(1).toBe(1);', header = '') =>
    write(
      name,
      `${header}import { it, expect } from 'vitest';\n${imports}\n${body(name).replace('BODY', assertion)}`,
    );
  write('src/a.ts', 'export const a = 1;\n');
  write('src/b.ts', 'export const b = 2;\n');
  test('src/a.test.ts', "import { a } from './a';", 'expect(a).toBe(1);');
  // Fails while a flag outside the package exists; the flag is not source.
  const failFlag = join(outside, 'fail-b');
  test(
    'src/b.test.ts',
    `import { b } from './b';\nimport { existsSync } from 'node:fs';`,
    `expect(existsSync(${JSON.stringify(failFlag)})).toBe(false); expect(b).toBe(2);`,
    '// @verify-changed-exempt: reads only an external fixture flag\n',
  );
  // A declared suite that reads src/b.ts from disk; `expected` makes it pass or fail.
  const writeContract = (expected: string) =>
    test(
      'src/contract.test.ts',
      "import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';",
      `expect(readFileSync(join(process.cwd(), 'src/b.ts'), 'utf8')).toContain(${JSON.stringify(expected)});`,
      '// @verify-changed-triggers: src/b.ts\n',
    );
  writeContract('b');
  test('src/ui.test.ts', '', 'expect(true).toBe(true);', '// @ui-invariant\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  const bodies = () => {
    const path = join(root, 'bodies.jsonl');
    const lines = existsSync(path)
      ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
      : [];
    rmSync(path, { force: true });
    return lines.sort();
  };
  return { root, write, writeContract, bodies, failFlag, outside };
}

function marker() {
  return {
    id: 'fixture-check',
    label: 'fixture-check',
    executable: process.execPath,
    args: ['-e', "require('fs').appendFileSync('bodies.jsonl', 'fixture-check\\n')"],
    lockKind: null,
  };
}

function plan(root: string, changed: string[]) {
  const planned = createVerificationPlan(changed, { root, ctTests: [] });
  return {
    ...planned,
    prerequisites: [],
    checks: [
      ...planned.checks
        .filter((check: { id: string }) => UNIT_LANES.has(check.id))
        .map((check: { dependsOn?: string[] }) => ({ ...check, dependsOn: [] })),
      marker(),
    ],
  };
}

function attempts(root: string) {
  const directory = join(root, '.dev/verify-changed/attempts');
  return existsSync(directory) ? readdirSync(directory).sort() : [];
}

function coverageOf(root: string, attempt: string): Coverage {
  return JSON.parse(
    readFileSync(join(root, '.dev/verify-changed/attempts', attempt, 'coverage.json'), 'utf8'),
  );
}

async function verify(root: string, changed: string[], options: Record<string, unknown> = {}) {
  const before = new Set(attempts(root));
  const lines: string[] = [];
  let error: string | undefined;
  try {
    await runVerificationPlan(plan(root, changed), root, {
      record: true,
      log: (line: string) => lines.push(line),
      ...options,
    });
  } catch (cause) {
    error = (cause as Error).message;
  }
  const created = attempts(root).filter((attempt) => !before.has(attempt));
  const attempt = created[0];
  const coverage = attempt ? coverageOf(root, attempt) : undefined;
  return { lines, error, attempt, coverage };
}

const statuses = (coverage: Coverage | undefined) =>
  Object.fromEntries(
    (coverage?.unitFiles ?? []).map((entry) => [`${entry.lane} ${entry.file}`, entry.status]),
  );

describe('verify:changed continuation with real fixture graphs', { timeout: 180_000 }, () => {
  it('records every obligation, then an unchanged resume reruns nothing and credits each source', async () => {
    const { root, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    const first = await verify(root, changed);
    expect(first.error).toBeUndefined();
    expect(first.coverage?.complete).toBe(true);
    expect(bodies()).toEqual([
      'fixture-check',
      'src/a.test.ts',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ]);
    const run = JSON.parse(
      readFileSync(join(root, '.dev/verify-changed/attempts', first.attempt!, 'run.json'), 'utf8'),
    );
    expect(Object.keys(run.identities)).toEqual(
      expect.arrayContaining(['source', 'configuration', 'commands', 'selections']),
    );

    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.error).toBeUndefined();
    expect(bodies()).toEqual([]);
    expect(resumed.coverage?.complete).toBe(true);
    expect(resumed.coverage?.unitFiles.length).toBe(first.coverage?.unitFiles.length);
    for (const entry of resumed.coverage!.unitFiles) {
      expect(entry.status).toBe('resumed-passed');
      expect(entry.source_attempt).toBe(first.attempt);
    }
    expect(resumed.coverage?.checks.find((check) => check.id === 'fixture-check')).toMatchObject({
      status: 'resumed-passed',
      source_attempt: first.attempt,
    });
  });

  it('reruns an edited declared test in its new direct lane and credits unaffected passes (cloudlands-fe#3439)', async () => {
    const { root, writeContract, bodies } = fixture();
    // The declared source contract fails after the related lane passed.
    writeContract('zzz');
    const failed = await verify(root, ['src/b.ts']);
    expect(failed.error).toMatch(/failed/);
    expect(statuses(failed.coverage)['vitest-declared src/contract.test.ts']).toBe('failed');
    expect(statuses(failed.coverage)['vitest-related src/b.test.ts']).toBe('executed-passed');
    bodies();

    // Test-only correction: the edited suite is now a changed test (direct lane).
    writeContract('b');
    const resumed = await verify(root, ['src/b.ts', 'src/contract.test.ts'], { resume: true });
    expect(resumed.error).toBeUndefined();
    // The UI-invariant lane never ran after the earlier failure, so it runs now.
    expect(bodies()).toEqual(['fixture-check', 'src/contract.test.ts', 'src/ui.test.ts']);
    expect(resumed.coverage?.complete).toBe(true);
    expect(statuses(resumed.coverage)).toMatchObject({
      'vitest-direct src/contract.test.ts': 'executed-passed',
      'vitest-related src/b.test.ts': 'resumed-passed',
      'vitest-ui-invariants src/ui.test.ts': 'executed-passed',
    });
    expect(Object.keys(statuses(resumed.coverage))).not.toContain(
      'vitest-declared src/contract.test.ts',
    );
  });

  it('reruns only tests related to an edited source, plus triggered declared and UI-invariant suites', async () => {
    const { root, write, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    expect((await verify(root, changed)).coverage?.complete).toBe(true);
    bodies();

    write('src/a.ts', 'export const a = 1; // edited\n');
    const afterA = await verify(root, changed, { resume: true });
    expect(afterA.error).toBeUndefined();
    expect(bodies()).toEqual(['fixture-check', 'src/a.test.ts', 'src/ui.test.ts']);
    expect(statuses(afterA.coverage)).toMatchObject({
      'vitest-related src/a.test.ts': 'executed-passed',
      'vitest-related src/b.test.ts': 'resumed-passed',
      'vitest-declared src/contract.test.ts': 'resumed-passed',
      'vitest-ui-invariants src/ui.test.ts': 'executed-passed',
    });

    write('src/b.ts', 'export const b = 2; // edited\n');
    const afterB = await verify(root, changed, { resume: true });
    expect(afterB.coverage?.complete).toBe(true);
    expect(bodies()).toEqual([
      'fixture-check',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ]);
  });

  it('credits nothing after a configuration change', async () => {
    const { root, write, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    expect((await verify(root, changed)).coverage?.complete).toBe(true);
    bodies();
    write('vitest.config.ts', `${FIXTURE_CONFIG}// configuration edit\n`);
    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.coverage?.complete).toBe(true);
    expect(bodies()).toEqual([
      'fixture-check',
      'src/a.test.ts',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ]);
    expect(
      [...resumed.coverage!.checks, ...resumed.coverage!.unitFiles].every(
        (entry) => entry.status === 'executed-passed',
      ),
    ).toBe(true);
  });

  it('never credits a failed file, and a later compatible failure supersedes an earlier pass', async () => {
    const { root, bodies, failFlag } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    writeFileSync(failFlag, '');
    const failed = await verify(root, changed);
    expect(failed.error).toMatch(/failed/);
    expect(statuses(failed.coverage)['vitest-related src/b.test.ts']).toBe('failed');
    bodies();
    rmSync(failFlag);

    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.coverage?.complete).toBe(true);
    // The failed lane stopped the run, so later lanes and the marker never ran.
    expect(bodies()).toEqual([
      'fixture-check',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ]);
    expect(statuses(resumed.coverage)['vitest-related src/a.test.ts']).toBe('resumed-passed');
    expect(statuses(resumed.coverage)['vitest-related src/b.test.ts']).toBe('executed-passed');

    // A later recorded failure (not resumed) must win over the earlier pass.
    writeFileSync(failFlag, '');
    expect((await verify(root, changed)).error).toMatch(/failed/);
    rmSync(failFlag);
    bodies();
    const again = await verify(root, changed, { resume: true });
    expect(again.coverage?.complete).toBe(true);
    expect(statuses(again.coverage)['vitest-related src/b.test.ts']).toBe('executed-passed');
  });

  it('with keepGoing records a failure, runs and records every later check, then resumes only the failure', async () => {
    const { root, bodies, failFlag } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    writeFileSync(failFlag, '');
    const failed = await verify(root, changed, { keepGoing: true });
    expect(failed.error).toMatch(
      /1 of \d+ check\(s\) failed:\n {2}- Vitest \(tests related to changed sources\) failed/,
    );
    expect(failed.error).toMatch(/--resume/);
    // The summary names the failed check's own log and quotes its last lines.
    const logs = join(root, '.dev/verify-changed/attempts', failed.attempt!, 'logs');
    expect(failed.error).toContain(
      `log: .dev/verify-changed/attempts/${failed.attempt}/logs/vitest-related.log`,
    );
    expect(failed.error).toMatch(/\| .*Test Files .*1 failed/);
    expect(readFileSync(join(logs, 'vitest-related.log'), 'utf8')).toMatch(
      /FAIL[\s\S]*src\/b\.test\.ts[\s\S]*AssertionError/,
    );
    // Every executed check keeps its output, passed or failed.
    expect(readdirSync(logs).sort()).toEqual([
      'fixture-check.log',
      'vitest-declared.log',
      'vitest-related.log',
      'vitest-ui-invariants.log',
    ]);
    // The lanes after the failed one still ran, and so did the marker check.
    expect(bodies()).toEqual([
      'fixture-check',
      'src/a.test.ts',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ]);
    expect(failed.coverage?.complete).toBe(false);
    expect(statuses(failed.coverage)).toMatchObject({
      'vitest-related src/a.test.ts': 'executed-passed',
      'vitest-related src/b.test.ts': 'failed',
      'vitest-declared src/contract.test.ts': 'executed-passed',
      'vitest-ui-invariants src/ui.test.ts': 'executed-passed',
    });
    const checkStatus = (id: string) =>
      failed.coverage?.checks.find((check) => check.id === id)?.status;
    expect(checkStatus('vitest-related')).toBe('failed');
    expect(checkStatus('vitest-ui-invariants')).toBe('executed-passed');
    expect(checkStatus('fixture-check')).toBe('executed-passed');
    rmSync(failFlag);

    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.error).toBeUndefined();
    expect(resumed.coverage?.complete).toBe(true);
    expect(bodies()).toEqual(['src/b.test.ts']);
    expect(statuses(resumed.coverage)).toMatchObject({
      'vitest-related src/a.test.ts': 'resumed-passed',
      'vitest-related src/b.test.ts': 'executed-passed',
      'vitest-declared src/contract.test.ts': 'resumed-passed',
      'vitest-ui-invariants src/ui.test.ts': 'resumed-passed',
    });
    expect(resumed.coverage?.checks.find((check) => check.id === 'fixture-check')).toMatchObject({
      status: 'resumed-passed',
      source_attempt: failed.attempt,
    });
  });

  // An edit made while a run is in progress (an agent keeps working) must not
  // let later checks pass on a tree the attempt never recorded (cloudlands-fe#5290).
  it('stops when the source changes mid-run and credits nothing that ran on the edited tree', async () => {
    const { root, write, bodies } = fixture();
    const edited = 'export const b = 2; // edited mid-run\n';
    // A live knip scan's canary is not an edit.
    const canary = 'src/lib/components/__knip-canary__/unused.ts';
    mkdirSync(dirname(join(root, canary)), { recursive: true });
    write(
      'src/edit.test.ts',
      `import { appendFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
it('edits a source', () => {
  appendFileSync(${JSON.stringify(join(root, 'bodies.jsonl'))}, 'src/edit.test.ts\\n');
  writeFileSync(${JSON.stringify(join(root, 'src/b.ts'))}, ${JSON.stringify(edited)});
  writeFileSync(${JSON.stringify(join(root, canary))}, '');
});\n`,
    );
    const changed = ['src/a.ts', 'src/b.ts', 'src/edit.test.ts'];
    const stopped = await verify(root, changed);
    expect(stopped.error).toMatch(/changed while verify:changed was running/);
    expect(stopped.error).toContain('  - src/b.ts');
    expect(stopped.error).not.toContain('__knip-canary__');
    // The direct lane ran first; nothing ran after the edit was seen.
    expect(bodies()).toEqual(['src/edit.test.ts']);
    expect(stopped.coverage?.complete).toBe(false);
    expect(statuses(stopped.coverage)['vitest-direct src/edit.test.ts']).toBe('unfinished');
    const checkStatus = (id: string) =>
      stopped.coverage?.checks.find((check) => check.id === id)?.status;
    expect(checkStatus('vitest-direct')).toBe('unfinished');
    expect(checkStatus('fixture-check')).toBe('unfinished');

    // The edited test does not import src/b.ts, so only the voided credit reruns it.
    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.error).toBeUndefined();
    expect(resumed.coverage?.complete).toBe(true);
    expect(bodies()).toContain('src/edit.test.ts');
    expect(statuses(resumed.coverage)['vitest-direct src/edit.test.ts']).toBe('executed-passed');
  });

  it('voids the passing files of a failed lane that ran on an edited tree', async () => {
    const { root, write, bodies, outside } = fixture();
    const flag = join(outside, 'fail-flagged');
    writeFileSync(flag, '');
    write(
      'src/edit.test.ts',
      `import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
it('edits a source', () => {
  writeFileSync(${JSON.stringify(join(root, 'src/b.ts'))}, 'export const b = 2; // edited\\n');
});\n`,
    );
    write(
      'src/flagged.test.ts',
      `import { existsSync } from 'node:fs';
import { it } from 'vitest';
it('fails while flagged', () => {
  if (existsSync(${JSON.stringify(flag)})) throw new Error('flagged');
});\n`,
    );
    const changed = ['src/a.ts', 'src/b.ts', 'src/edit.test.ts', 'src/flagged.test.ts'];
    const stopped = await verify(root, changed, { keepGoing: true });
    expect(stopped.error).toMatch(/changed while verify:changed was running/);
    expect(statuses(stopped.coverage)['vitest-direct src/edit.test.ts']).toBe('unfinished');
    expect(stopped.coverage?.checks.find((check) => check.id === 'fixture-check')?.status).toBe(
      'unfinished',
    );
    bodies();
    rmSync(flag);

    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.error).toBeUndefined();
    expect(statuses(resumed.coverage)['vitest-direct src/edit.test.ts']).toBe('executed-passed');
  });

  // Outside Vitest a check streams to the terminal; the log must not take that away.
  it('streams a real run to the terminal and saves the same output as plain text in its log', () => {
    const { root, failFlag } = fixture();
    writeFileSync(failFlag, '');
    const driver = join(root, 'real-run.mjs');
    writeFileSync(
      driver,
      `import { writeFileSync } from 'node:fs';
import { runVerificationPlan } from ${JSON.stringify(plannerUrl)};
let error = null;
try { await runVerificationPlan(${JSON.stringify(plan(root, ['src/b.ts']))}, process.cwd(), { record: true, log() {} }); }
catch (cause) { error = cause.message; }
writeFileSync('real-result.json', JSON.stringify(error));`,
    );
    const env = { ...process.env, FORCE_COLOR: '1' };
    delete env.VITEST;
    delete env.TEST;
    delete env.NODE_ENV;
    const child = spawnSync(process.execPath, [driver], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(child.error, child.stdout + child.stderr).toBeUndefined();
    // Vitest prints failure details on stderr.
    expect(stripVTControlCharacters(child.stdout + child.stderr)).toMatch(
      /FAIL[\s\S]*src\/b\.test\.ts/,
    );
    const error = JSON.parse(readFileSync(join(root, 'real-result.json'), 'utf8')) as string;
    const [attempt] = attempts(root);
    expect(error).toMatch(/^Vitest \(tests related to changed sources\) failed with exit code 1\n/);
    expect(error).toContain(`log: .dev/verify-changed/attempts/${attempt}/logs/vitest-related.log`);
    expect(error).toMatch(/\| .*Test Files .*1 failed/);
    const log = readFileSync(
      join(root, '.dev/verify-changed/attempts', attempt, 'logs/vitest-related.log'),
      'utf8',
    );
    expect(log).toMatch(/^\$ .*verify-changed-run-files\.mjs .*selected-vitest-related\.json/);
    expect(log).toMatch(/FAIL[\s\S]*src\/b\.test\.ts[\s\S]*AssertionError/);
    expect(log).not.toContain('\u001b[');
  });

  it('reruns everything when earlier evidence is missing, corrupt or from another schema', async () => {
    const { root, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    const first = await verify(root, changed);
    expect(first.coverage?.complete).toBe(true);
    bodies();
    const runPath = join(root, '.dev/verify-changed/attempts', first.attempt!, 'run.json');
    const original = readFileSync(runPath, 'utf8');
    const all = [
      'fixture-check',
      'src/a.test.ts',
      'src/b.test.ts',
      'src/contract.test.ts',
      'src/ui.test.ts',
    ];

    writeFileSync(runPath, original.replace('"schema": 1', '"schema": 999'));
    await verify(root, changed, { resume: true });
    expect(bodies()).toEqual(all);
    for (const attempt of attempts(root).filter((id) => id !== first.attempt))
      rmSync(join(root, '.dev/verify-changed/attempts', attempt), { recursive: true });

    writeFileSync(runPath, '{ torn');
    await verify(root, changed, { resume: true });
    expect(bodies()).toEqual(all);
    for (const attempt of attempts(root).filter((id) => id !== first.attempt))
      rmSync(join(root, '.dev/verify-changed/attempts', attempt), { recursive: true });

    writeFileSync(runPath, original);
    rmSync(join(root, '.dev/verify-changed/trees'), { recursive: true });
    const missingTree = await verify(root, changed, { resume: true });
    expect(bodies()).toEqual(all);
    expect(missingTree.coverage?.complete).toBe(true);
  });

  it('credits a non-unit check only for identical sources, while unaffected unit files stay credited', async () => {
    const { root, write, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    expect((await verify(root, changed)).coverage?.complete).toBe(true);
    bodies();
    write('docs/notes.md', '# unrelated\n');
    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.coverage?.complete).toBe(true);
    expect(bodies()).toEqual(['fixture-check']);
    expect(resumed.coverage?.checks.find((check) => check.id === 'fixture-check')?.status).toBe(
      'executed-passed',
    );
  });

  it('keeps the selection budget on the full resolved plan and never truncates', async () => {
    const { root, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    expect((await verify(root, changed)).coverage?.complete).toBe(true);
    bodies();
    const capped = await verify(root, changed, { resume: true, maxUnitFiles: 2 });
    expect(capped.error).toMatch(/4 unit files exceed --max-unit-files 2/);
    expect(capped.attempt).toBeUndefined();
    expect(bodies()).toEqual([]);
  });

  it('previews a continuation with --resolved-plan --resume without running or recording', async () => {
    const { root, write, bodies } = fixture();
    const changed = ['src/a.ts', 'src/b.ts'];
    expect((await verify(root, changed)).coverage?.complete).toBe(true);
    bodies();
    write('src/a.ts', 'export const a = 1; // edited\n');
    const preview = await verify(root, changed, { resume: true, resolvedPlan: true });
    expect(preview.error).toBeUndefined();
    expect(preview.attempt).toBeUndefined();
    expect(bodies()).toEqual([]);
    expect(preview.lines).toContain('  - vitest-related: 1 of 2 file(s) to run');
    expect(preview.lines).toContain('  - vitest-declared: satisfied by compatible receipts');
  });

  it('keeps finished files from an interrupted attempt and reruns only unfinished work', async () => {
    const { root, write, bodies, outside } = fixture();
    const hold = join(outside, 'hold');
    write(
      'src/slow.test.ts',
      `// @verify-changed-exempt: waits on an external fixture flag
import { it } from 'vitest';
import { appendFileSync, existsSync } from 'node:fs';
import { b } from './b';
it('waits', async () => {
  if (b !== 2) throw new Error('unexpected fixture value');
  while (existsSync(${JSON.stringify(hold)})) await new Promise((done) => setTimeout(done, 50));
  appendFileSync(${JSON.stringify(join(root, 'bodies.jsonl'))}, 'src/slow.test.ts\\n');
}, 120_000);`,
    );
    writeFileSync(hold, '');
    const changed = ['src/a.ts', 'src/b.ts'];
    const driver = join(outside, 'driver.mjs');
    writeFileSync(
      driver,
      `import { installTerminationHandlers, runVerificationPlan } from ${JSON.stringify(plannerUrl)};
const { onAttempt } = installTerminationHandlers();
// Like the CLI, a failed run sets the exit code; the signal handler owns the exit.
try {
  await runVerificationPlan(${JSON.stringify(plan(root, changed))}, process.cwd(), { record: true, onAttempt, log() {} });
} catch (cause) {
  console.error(cause);
  process.exitCode = 1;
}`,
    );
    // A killed runner cannot clean its own temp files; keep them in the fixture.
    const scratch = join(outside, 'tmp');
    mkdirSync(scratch);
    const child = spawn(process.execPath, [driver], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own the worker process group so an interrupted runner cannot leak children.
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        TMPDIR: scratch,
        TMP: scratch,
        TEMP: scratch,
        // One held test must not prevent another file from finishing. Vitest's
        // inherited environment override takes precedence over fixture config.
        VITEST_MAX_WORKERS: '2',
      },
    });
    let childOutput = '';
    const captureOutput = (chunk: Buffer) => {
      childOutput = (childOutput + chunk.toString()).slice(-32_768);
    };
    child.stdout.on('data', captureOutput);
    child.stderr.on('data', captureOutput);
    const exited = new Promise<number | null>((done) => {
      child.once('exit', (code) => done(code));
      child.once('error', () => done(null));
    });
    const resultsFile = () => {
      const [attempt] = attempts(root);
      return attempt ? join(root, '.dev/verify-changed/attempts', attempt, 'results.jsonl') : '';
    };
    try {
      const deadline = Date.now() + 90_000;
      while (!(
        resultsFile() &&
        existsSync(resultsFile()) &&
        readFileSync(resultsFile(), 'utf8').includes('"file":"src/b.test.ts"')
      )) {
        if (Date.now() > deadline)
          throw new Error(`fixture lane never reported a finished file\n${childOutput}`);
        await new Promise((done) => setTimeout(done, 100));
      }
      child.kill('SIGTERM');
      expect(await exited, childOutput).toBe(143);
    } finally {
      rmSync(hold, { force: true });
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      await exited;
    }
    const [interrupted] = attempts(root);
    const partial = coverageOf(root, interrupted);
    expect(partial.complete).toBe(false);
    expect(statuses(partial)['vitest-related src/b.test.ts']).toBe('executed-passed');
    expect(statuses(partial)['vitest-related src/slow.test.ts']).toBe('unfinished');
    bodies();

    const resumed = await verify(root, changed, { resume: true });
    expect(resumed.error).toBeUndefined();
    expect(resumed.coverage?.complete).toBe(true);
    const ran = bodies();
    expect(ran).toContain('src/slow.test.ts');
    expect(ran).not.toContain('src/b.test.ts');
    expect(statuses(resumed.coverage)['vitest-related src/b.test.ts']).toBe('resumed-passed');
  });

  it('isolates and serializes full-app request-budget suites across vitest-related and vitest-direct with complete receipts', async () => {
    const { root, write } = fixture();
    const budget1 = 'src/routes/__tests__/daemon-request-budgets.test.ts';
    const budget2 = 'src/routes/__tests__/daemon-request-budgets-restored-session.test.ts';
    const timelinePath = join(root, 'budget-timeline.jsonl');
    write('.gitignore', 'node_modules\n.dev/\nbodies.jsonl\nbudget-timeline.jsonl\n');
    const budgetSuiteSource = (name: string) =>
      `import { appendFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { a } from '../../a';
it('runs serially', async () => {
  appendFileSync(${JSON.stringify(timelinePath)}, JSON.stringify({ file: ${JSON.stringify(name)}, event: 'start' }) + '\\n');
  await new Promise((done) => setTimeout(done, 150));
  appendFileSync(${JSON.stringify(timelinePath)}, JSON.stringify({ file: ${JSON.stringify(name)}, event: 'end' }) + '\\n');
  expect(a).toBe(1);
});`;
    write(budget1, budgetSuiteSource(budget1));
    write(budget2, budgetSuiteSource(budget2));

    // Related lane with a regular file plus both full-app suites: both budget suites must
    // run strictly one at a time after the parallel batch even when VITEST_MAX_WORKERS=2
    // is inherited, and every file gets a passing receipt.
    vi.stubEnv('VITEST_MAX_WORKERS', '2');
    const related = await verify(root, ['src/a.ts']);
    expect(related.error).toBeUndefined();
    expect(related.coverage?.complete).toBe(true);
    expect(statuses(related.coverage)[`vitest-related ${budget1}`]).toBe('executed-passed');
    expect(statuses(related.coverage)[`vitest-related ${budget2}`]).toBe('executed-passed');
    expect(statuses(related.coverage)['vitest-related src/a.test.ts']).toBe('executed-passed');

    const events = readFileSync(timelinePath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { file: string; event: 'start' | 'end' });
    expect(events).toHaveLength(4);
    expect(events[0].event).toBe('start');
    expect(events[1]).toEqual({ file: events[0].file, event: 'end' });
    expect(events[2].event).toBe('start');
    expect(events[2].file).not.toBe(events[0].file);
    expect(events[3]).toEqual({ file: events[2].file, event: 'end' });

    // Direct lane editing both budget suites also routes through serial execution.
    rmSync(timelinePath, { force: true });
    const direct = await verify(root, [budget1, budget2]);
    expect(direct.error).toBeUndefined();
    expect(direct.coverage?.complete).toBe(true);
    expect(statuses(direct.coverage)[`vitest-direct ${budget1}`]).toBe('executed-passed');
    expect(statuses(direct.coverage)[`vitest-direct ${budget2}`]).toBe('executed-passed');

    const directEvents = readFileSync(timelinePath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { file: string; event: 'start' | 'end' });
    expect(directEvents).toHaveLength(4);
    expect(directEvents[0].event).toBe('start');
    expect(directEvents[1]).toEqual({ file: directEvents[0].file, event: 'end' });
    expect(directEvents[2].event).toBe('start');
    expect(directEvents[2].file).not.toBe(directEvents[0].file);
    expect(directEvents[3]).toEqual({ file: directEvents[2].file, event: 'end' });
  });
});
