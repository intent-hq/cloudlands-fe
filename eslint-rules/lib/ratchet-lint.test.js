// @vitest-environment node
// The type-information guard reads every ratcheted rule's source and its local imports.
// @verify-changed-triggers: eslint-rules/**/*.js, scripts/**/*.{js,mjs}
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchesTrigger, readTriggerHeader } from '../../scripts/verify-changed-triggers.mjs';
import ratchetLintGlobalSetup from './ratchet-lint-global-setup.js';
import {
  RATCHET_LINT_DIR_KEY,
  ratchetLintCounts,
  ratchetedRuleIds,
  sharedLintPaths,
} from './ratchet-lint.js';

const cwd = '/repo';
const [ruleA, ruleB] = ratchetedRuleIds;

const tmpDirs = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchet-lint-'));
  tmpDirs.push(dir);
  return dir;
}

function countingLint(result = { [ruleA]: { 'src/a.ts': 2 }, [ruleB]: {} }) {
  const calls = [];
  const lint = async (options) => {
    calls.push(options);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return result;
  };
  return { calls, lint };
}

describe('ratchetLintCounts with a shared run directory', () => {
  it('lints every ratcheted rule once for concurrent callers and returns each its own rule', async () => {
    const dir = makeDir();
    const { calls, lint } = countingLint();

    const results = await Promise.all([
      ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 }),
      ratchetLintCounts(ruleB, { cwd, dir, lint, pollMs: 5 }),
      ratchetLintCounts([ruleA, ruleB], { cwd, dir, lint, pollMs: 5 }),
    ]);

    expect(calls).toEqual([{ cwd, ruleIds: ratchetedRuleIds, typeInformation: false }]);
    expect(results).toEqual([
      { [ruleA]: { 'src/a.ts': 2 } },
      { [ruleB]: {} },
      { [ruleA]: { 'src/a.ts': 2 }, [ruleB]: {} },
    ]);
    expect(await ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 })).toEqual({
      [ruleA]: { 'src/a.ts': 2 },
    });
    expect(calls).toHaveLength(1);
  });

  it('gives every caller the leader’s lint failure instead of leaving them waiting', async () => {
    const dir = makeDir();
    let calls = 0;
    const lint = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error('eslint.config.js: Unexpected token');
    };

    const results = await Promise.allSettled([
      ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 }),
      ratchetLintCounts(ruleB, { cwd, dir, lint, pollMs: 5 }),
    ]);

    expect(calls).toBe(1);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      expect(result.reason.message).toContain('eslint.config.js: Unexpected token');
    }
  });

  it('waits for a live leader’s result without linting again', async () => {
    const dir = makeDir();
    const { lock, result } = sharedLintPaths(dir, cwd);
    fs.writeFileSync(lock, String(process.pid));
    const { calls, lint } = countingLint();

    const pending = ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    fs.writeFileSync(result, JSON.stringify({ counts: { [ruleA]: { 'src/b.ts': 1 } } }));

    await expect(pending).resolves.toEqual({ [ruleA]: { 'src/b.ts': 1 } });
    expect(calls).toHaveLength(0);
  });

  it('treats a lock whose pid is not written yet as held', async () => {
    const dir = makeDir();
    const { lock, result } = sharedLintPaths(dir, cwd);
    fs.writeFileSync(lock, '');
    const { calls, lint } = countingLint();

    const pending = ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    fs.writeFileSync(result, JSON.stringify({ counts: { [ruleA]: {} } }));

    await expect(pending).resolves.toEqual({ [ruleA]: {} });
    expect(calls).toHaveLength(0);
  });

  // A takeover would start a second full lint after the waiting suites spent their budget.
  it('fails with a clear error when the leader exited without a result', async () => {
    const dir = makeDir();
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    fs.writeFileSync(sharedLintPaths(dir, cwd).lock, String(pid));
    const { calls, lint } = countingLint();

    await expect(ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 })).rejects.toThrow(
      new RegExp(`leader \\(pid ${pid}\\) exited without writing counts`),
    );
    expect(calls).toHaveLength(0);
  });

  it('treats an old lock that never got a pid as a dead leader', async () => {
    const dir = makeDir();
    const { lock } = sharedLintPaths(dir, cwd);
    fs.writeFileSync(lock, '');
    const old = new Date(vi.getRealSystemTime() - 120_000);
    fs.utimesSync(lock, old, old);
    const { calls, lint } = countingLint();

    await expect(ratchetLintCounts(ruleA, { cwd, dir, lint, pollMs: 5 })).rejects.toThrow(
      /exited without writing counts/,
    );
    expect(calls).toHaveLength(0);
  });

  it.each([
    { direction: 'forward', offsetMs: 20 * 60 * 60 * 1000 },
    { direction: 'backward', offsetMs: -20 * 60 * 60 * 1000 },
  ])(
    'checks pidless lock age against the real clock when Date.now is shifted $direction',
    async ({ offsetMs }) => {
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => vi.getRealSystemTime() + offsetMs);
      try {
        const freshDir = makeDir();
        const fresh = sharedLintPaths(freshDir, cwd);
        fs.writeFileSync(fresh.lock, '');
        const { calls: freshCalls, lint: freshLint } = countingLint();
        const pending = ratchetLintCounts(ruleA, {
          cwd,
          dir: freshDir,
          lint: freshLint,
          pollMs: 5,
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
        fs.writeFileSync(fresh.result, JSON.stringify({ counts: { [ruleA]: {} } }));
        await expect(pending).resolves.toEqual({ [ruleA]: {} });
        expect(freshCalls).toHaveLength(0);

        const staleDir = makeDir();
        const stale = sharedLintPaths(staleDir, cwd);
        fs.writeFileSync(stale.lock, '');
        const old = new Date(vi.getRealSystemTime() - 120_000);
        fs.utimesSync(stale.lock, old, old);
        const { calls: staleCalls, lint: staleLint } = countingLint();
        await expect(
          ratchetLintCounts(ruleA, { cwd, dir: staleDir, lint: staleLint, pollMs: 5 }),
        ).rejects.toThrow(/exited without writing counts/);
        expect(staleCalls).toHaveLength(0);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('keeps results for different package roots apart', async () => {
    const dir = makeDir();
    expect(sharedLintPaths(dir, '/repo-a').result).not.toBe(sharedLintPaths(dir, '/repo-b').result);
  });
});

describe('ratchetLintCounts without a shared run directory', () => {
  it('lints only the requested rules', async () => {
    const { calls, lint } = countingLint({ [ruleA]: { 'src/a.ts': 1 } });
    await expect(ratchetLintCounts(ruleA, { cwd, dir: undefined, lint })).resolves.toEqual({
      [ruleA]: { 'src/a.ts': 1 },
    });
    expect(calls).toEqual([{ cwd, ruleIds: [ruleA], typeInformation: false }]);
  });
});

describe('ratchetLintCounts rule registry', () => {
  // The shared pass lints only registered rules; an unregistered one would read as
  // zero offenders and pass every ratchet.
  it('rejects a rule the shared lint does not cover', async () => {
    const { calls, lint } = countingLint();
    for (const dir of [makeDir(), undefined]) {
      await expect(
        ratchetLintCounts('intent/not-ratcheted', { cwd, dir, lint, pollMs: 5 }),
      ).rejects.toThrow(/intent\/not-ratcheted.*ratchetedRuleIds/);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('ratchet lint global setup', () => {
  function fakeProject() {
    const provided = {};
    const reruns = [];
    return {
      provided,
      reruns,
      provide: (key, value) => {
        provided[key] = value;
      },
      onTestsRerun: (cb) => reruns.push(cb),
    };
  }

  it('provides a fresh directory per run and per watch rerun, and removes them on teardown', async () => {
    const project = fakeProject();
    const teardown = ratchetLintGlobalSetup(project);
    const first = project.provided[RATCHET_LINT_DIR_KEY];
    const root = path.dirname(first);
    tmpDirs.push(root);

    expect(fs.readdirSync(first)).toEqual([]);
    fs.writeFileSync(path.join(first, 'stale.json'), '{}');
    for (const rerun of project.reruns) await rerun();
    const second = project.provided[RATCHET_LINT_DIR_KEY];
    // A lint still running from the cancelled run cannot write into the new run's directory.
    expect(second).not.toBe(first);
    expect(fs.existsSync(first)).toBe(false);
    expect(fs.readdirSync(second)).toEqual([]);

    await teardown();
    expect(fs.existsSync(root)).toBe(false);
  });
});

// The shared lint parses without a TypeScript program. A rule that reads parser
// services would then fail, or with optional chaining count differently from
// `pnpm lint` without any test noticing.
const typeAwareRead = /\b(?:parserServices|getParserServices|getTypeChecker)\b/;
const localImport = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * Package-relative files reachable from `entry` through relative imports (`visited`),
 * and those among them that read types (`readers`).
 */
function walkLocalImports(entry, root) {
  const visited = [];
  const readers = [];
  const visit = (file, importer, specifier) => {
    const relative = path.relative(root, file);
    if (visited.includes(relative)) return;
    let source;
    try {
      source = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (!importer) throw error;
      throw new Error(
        `${path.relative(root, importer)} imports '${specifier}', which the type-information guard cannot resolve; use a relative path with its extension`,
        { cause: error },
      );
    }
    visited.push(relative);
    if (typeAwareRead.test(source)) readers.push(relative);
    for (const [, next] of source.matchAll(localImport)) {
      visit(path.resolve(path.dirname(file), next), file, next);
    }
  };
  visit(entry);
  return { visited, readers };
}

function ruleSource(ruleId, root) {
  const name = ruleId.replace(/^intent\//, '');
  const candidates = [`eslint-rules/${name}.js`, `eslint-rules/design-system/${name}.js`]
    .map((file) => path.join(root, file))
    .filter((file) => fs.existsSync(file));
  expect(candidates, `${ruleId} source file`).toHaveLength(1);
  return candidates[0];
}

describe('ratcheted rules without type information', () => {
  it('finds a parser-services read in an imported helper', () => {
    const root = makeDir();
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, 'rule.js'), "import { check } from './lib/helper.js';\n");
    fs.writeFileSync(
      path.join(root, 'lib/helper.js'),
      "import { ESLintUtils } from '@typescript-eslint/utils';\n" +
        'export const check = (context) => ESLintUtils.getParserServices(context);\n',
    );
    expect(walkLocalImports(path.join(root, 'rule.js'), root).readers).toEqual(['lib/helper.js']);
  });

  it('names the importer of a path it cannot follow', () => {
    const root = makeDir();
    fs.writeFileSync(path.join(root, 'rule.js'), "import { check } from './lib/helper';\n");
    expect(() => walkLocalImports(path.join(root, 'rule.js'), root)).toThrow(
      /rule\.js imports '\.\/lib\/helper'/,
    );
  });

  const root = process.cwd();
  const walks = ratchetedRuleIds.map((ruleId) => [
    ruleId,
    walkLocalImports(ruleSource(ruleId, root), root),
  ]);

  it('never reads parser services in a ratcheted rule or anything it imports', () => {
    const readers = Object.fromEntries(
      walks.filter(([, { readers }]) => readers.length).map(([id, { readers }]) => [id, readers]),
    );
    expect(
      readers,
      'the shared ratchet lint has no TypeScript program; lint this rule in its own suite with lintRuleFromRepoConfig instead',
    ).toEqual({});
  });

  // Otherwise verify:changed would skip this suite when an unlisted file it scans changes.
  it('lists every file it scans in its own trigger header', () => {
    const suite = 'eslint-rules/lib/ratchet-lint.test.js';
    const header = readTriggerHeader(fs.readFileSync(path.join(root, suite), 'utf8'), suite);
    const scanned = [...new Set(walks.flatMap(([, { visited }]) => visited))];
    expect(
      scanned.filter((file) => !header.triggers.some((trigger) => matchesTrigger(trigger, file))),
      `add these paths to the @verify-changed-triggers header of ${suite}`,
    ).toEqual([]);
  });
});
