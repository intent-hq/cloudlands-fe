// @verify-changed-triggers: vitest.config.ts, .gitignore, playwright.config.ts, test/actions-status-visual.spec.ts
// @verify-changed-triggers: scripts/check-i18n-completeness.mjs, scripts/check-i18n-completeness.test.ts
// @verify-changed-triggers: .github/workflows/intent-pr.yml, package.json, eslint.config.js, tsconfig.main.json, scripts/verify-main-runtime-imports.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'js-yaml';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireVerificationLock,
  checkEnvironment,
  classifyPackageJsonChange,
  collectChangedFiles,
  createVerificationPlan,
  CT_RELATED_CAP,
  ctFanOut,
  expandInputPaths,
  findRelatedCtTests,
  importBase,
  lockTimeout,
  parseArgs,
  printPlan,
  RENDERER_TSC_HEAP_MB,
  runCli,
  runVerificationPlan as runPlanWithDiscovery,
  STATIC_CI_PARITY,
  testRunner,
  TYPE_AWARE_LINT_FILES,
  verificationLockKey,
  vitestExcludePatterns,
} from './verify-changed.mjs';
import { IMPORT_ALIASES, IMPORT_EXACT_ALIASES } from '../playwright/ct-import-aliases.mjs';
import { SKIP_WORKFLOW_LINT_ENV } from './check-workflows.mjs';
import { digest } from './verify-changed-receipts.mjs';
import { TRIGGER_DETECTOR_FILES } from './verify-changed-triggers.mjs';
import { HELD_LOCK_ENV, lockOwner, worktreeCtPort } from './verification-lock.mjs';
import { createCtGateFixture } from './test-fixtures/ct-gate.mjs';
import { loadTransferSelectionFixtures } from './transfer-selection-fixtures.mjs';

const requireFromTest = createRequire(import.meta.url);

// These fixtures isolate orchestration with stubbed child commands. Real runner
// discovery and no-body budget rejection live in verify-unit-selection.test.ts.
function runVerificationPlan(
  ...[plan, root, options = {}]: Parameters<typeof runPlanWithDiscovery>
) {
  return runPlanWithDiscovery(plan, root, { resolveUnitSelections: async () => [], ...options });
}

function vitestList(root: string, filter: string, config = 'vitest.config.ts') {
  const bin = join(requireFromTest.resolve('vitest/package.json'), '..', 'vitest.mjs');
  return execFileSync(process.execPath, [bin, 'list', '--root', root, '--config', config, filter], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split('\n')
    .filter(Boolean);
}

const temporaryPaths: string[] = [];

function temporaryDirectory() {
  const path = join(tmpdir(), `verify-changed-test-${process.pid}-${temporaryPaths.length}`);
  mkdirSync(path, { recursive: true });
  temporaryPaths.push(path);
  return path;
}

function fixtureRoot(files: Record<string, string>) {
  const root = temporaryDirectory();
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'src/main'), { recursive: true });
  copyFileSync(
    join(process.cwd(), 'scripts/generate-build-config.cjs'),
    join(root, 'scripts/generate-build-config.cjs'),
  );
  return root;
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitFile(root: string, file: string, message: string) {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), '');
  git(root, 'add', file);
  git(root, 'commit', '-q', '-m', message);
}

function gitRepository() {
  const root = temporaryDirectory();
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(root, 'config', 'user.name', 'verify-changed test');
  git(root, 'config', 'user.email', 'verify-changed@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  commitFile(root, 'src/base.ts', 'base');
  return root;
}

function branchWithCommit(root: string, file = 'src/committed.ts') {
  git(root, 'checkout', '-q', '-b', 'feature');
  commitFile(root, file, 'feature');
  return file;
}

function trackOriginMain(root: string, ref = 'refs/heads/main') {
  git(root, 'update-ref', 'refs/remotes/origin/main', ref);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitUntil(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error('timed out waiting for test condition');
}

function testCheck(id: string, lockKind: string | null) {
  return { id, label: id, executable: 'noop', args: [], lockKind };
}

function testPlan(...checks: ReturnType<typeof testCheck>[]) {
  return { files: [], checks, fallbackReasons: [] };
}

function runnerOptions(
  lockRoot: string,
  runCheck: (
    check: ReturnType<typeof testCheck>,
    root: string,
    context?: { heldLock?: string },
  ) => Promise<void>,
  env: Record<string, string> = {},
) {
  return {
    env,
    lockPath: (key: string) => join(lockRoot, key),
    acquireLock: (options: Record<string, unknown>) =>
      acquireVerificationLock({ ...options, pollMs: 5 }),
    runCheck,
    log() {},
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of temporaryPaths.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('verify-changed arguments and paths', () => {
  it('parses explicit paths and dry-run', () => {
    expect(parseArgs(['--dry-run', '--', 'src/a.ts'])).toEqual({
      base: null,
      dryRun: true,
      help: false,
      keepGoing: false,
      paths: ['src/a.ts'],
      ctFull: false,
      resume: false,
      static: false,
    });
    expect(() => parseArgs(['--wat'])).toThrow('unknown option');
    expect(parseArgs(['--ct-full', 'src/app.css'])).toMatchObject({
      ctFull: true,
      paths: ['src/app.css'],
    });
    // The spelling an older monorepo Makefile passes names the default.
    expect(parseArgs(['--skip-ct-full', 'src/app.css'])).toMatchObject({
      ctFull: false,
      paths: ['src/app.css'],
    });
    expect(() => parseArgs(['--ct-full', '--skip-ct-full'])).toThrow(/--ct-full.*--skip-ct-full/);
  });

  it('parses --resume, allows a resolved-plan preview and rejects it with --dry-run', () => {
    expect(parseArgs(['--resume', 'src/a.ts'])).toMatchObject({
      resume: true,
      paths: ['src/a.ts'],
    });
    expect(parseArgs(['--resolved-plan', '--resume'])).toMatchObject({
      resolvedPlan: true,
      resume: true,
    });
    expect(() => parseArgs(['--dry-run', '--resume'])).toThrow(/--resolved-plan --resume/);
  });

  it('parses --keep-going, off by default and combinable with --resume', () => {
    expect(parseArgs([])).toMatchObject({ keepGoing: false });
    expect(parseArgs(['--keep-going', '--resume', 'src/a.ts'])).toMatchObject({
      keepGoing: true,
      resume: true,
      paths: ['src/a.ts'],
    });
  });

  it('parses --base in both spellings and requires a value', () => {
    expect(parseArgs(['--base', 'origin/main'])).toMatchObject({ base: 'origin/main', paths: [] });
    expect(parseArgs(['--base=origin/main', 'src/a.ts'])).toMatchObject({
      base: 'origin/main',
      paths: ['src/a.ts'],
    });
    expect(() => parseArgs(['--base'])).toThrow('--base');
    expect(() => parseArgs(['--base', '--dry-run'])).toThrow('--base');
  });

  it('collectChangedFiles includes committed branch files only when a base is given', () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    trackOriginMain(root);
    writeFileSync(join(root, 'src/untracked.ts'), '');

    expect(collectChangedFiles(root)).toEqual(['src/untracked.ts']);
    expect(collectChangedFiles(root, { base: 'main' })).toEqual([committed, 'src/untracked.ts']);

    writeFileSync(join(root, committed), 'export const changed = 1;');
    expect(collectChangedFiles(root)).toEqual([committed, 'src/untracked.ts']);
    expect(collectChangedFiles(root, { base: 'main' })).toEqual([committed, 'src/untracked.ts']);
    expect(() => collectChangedFiles(root, { base: 'no-such-ref' })).toThrow(
      /cannot resolve --base no-such-ref/,
    );
  });

  it('accepts package-prefixed paths and expands directories', () => {
    const root = fixtureRoot({ 'src/a.ts': '', 'src/nested/b.svelte': '' });
    expect(expandInputPaths(['packages/cloudlands-fe/src'], root)).toEqual([
      'src/a.ts',
      'src/nested/b.svelte',
    ]);
    expect(() => expandInputPaths(['../outside.ts'], root)).toThrow('outside');
  });

  it('rejects symlinks outside the package and keeps in-package and missing paths', () => {
    const root = fixtureRoot({ 'src/a.ts': '' });
    const outside = fixtureRoot({ 'outside.ts': '' });
    symlinkSync(outside, join(root, 'external'), 'dir');
    symlinkSync(join(root, 'src'), join(root, 'internal'), 'dir');

    expect(() => expandInputPaths(['external'], root)).toThrow('outside');
    expect(expandInputPaths(['internal'], root)).toEqual(['internal/a.ts']);
    expect(expandInputPaths(['src/deleted.ts'], root)).toEqual(['src/deleted.ts']);
  });
});

describe('verification planning', () => {
  describe('snapshot ownership', () => {
    const owner = 'src/lib/component-catalog/catalog-contract.test.ts';
    const snapshot = 'src/lib/component-catalog/__snapshots__/catalog-contract.test.ts.snap';

    function snapshotRoot(files: Record<string, string>) {
      return fixtureRoot({
        'vitest.config.ts': 'export default { test: { exclude: [] } };',
        'tests/integration/vitest.integration.config.ts':
          "export default { test: { include: ['tests/integration/**/*.test.ts'], exclude: [] } };",
        ...files,
      });
    }

    function planFor(files: string[], root: string) {
      return createVerificationPlan(files, { root, ctTests: [], declaredSuites: [] });
    }

    it('routes the existing catalog snapshot to its unit test without broad checks', () => {
      const plan = planFor([snapshot], process.cwd());
      expect(plan.files).toEqual([snapshot]);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.map((check) => check.id)).toEqual(['vitest-direct']);
      expect(plan.checks[0].args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.config.ts',
        owner,
      ]);
    });

    it.each(['present', 'deleted'])('runs the surviving owner of a %s snapshot', (state) => {
      const root = snapshotRoot({ [owner]: '', [snapshot]: '' });
      if (state === 'deleted') rmSync(join(root, snapshot));
      const plan = planFor([snapshot], root);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.map((check) => check.id)).toEqual(['vitest-direct']);
      expect(plan.checks[0].args).toContain(owner);
      expect(plan.checks[0].args).not.toContain(snapshot);
    });

    it('deduplicates an owner changed alongside its repeated snapshot path', () => {
      const root = snapshotRoot({ [owner]: '', [snapshot]: '' });
      const plan = planFor([snapshot, owner, snapshot], root);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.find((check) => check.id === 'vitest-direct')?.args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.config.ts',
        owner,
      ]);
      expect(plan.checks.map((check) => check.id)).toEqual([
        'prettier',
        'eslint',
        'architecture',
        'knip',
        'tsc-renderer',
        'vitest-direct',
      ]);
    });

    it('retains source, component, declared-trigger and deleted-test checks in a mixed plan', () => {
      const source = 'src/lib/Widget.svelte';
      const componentTest = 'src/lib/Widget.ct.spec.ts';
      const deletedTest = 'src/lib/other/removed.test.ts';
      const declaredTest = 'scripts/snapshot-contract.test.ts';
      const root = snapshotRoot({
        [owner]: '',
        [snapshot]: '',
        [source]: '<button />',
        [componentTest]: "import Widget from './Widget.svelte';",
        [declaredTest]: '',
        'src/lib/other/survivor.test.ts': '',
      });
      const plan = createVerificationPlan([source, snapshot, deletedTest], {
        root,
        ctTests: [componentTest],
        declaredSuites: [{ path: declaredTest, triggers: [snapshot] }],
      });
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.map((check) => check.id)).toEqual([
        'prettier',
        'eslint',
        'architecture',
        'knip',
        'svelte-check',
        'tsc-renderer',
        'vitest-direct',
        'vitest-related',
        'vitest-declared',
        'vitest-ui-invariants',
        'ct-related',
      ]);
      expect(plan.checks.find((check) => check.id === 'vitest-direct')?.args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.config.ts',
        owner,
        'src/lib/other',
      ]);
      expect(plan.checks.find((check) => check.id === 'vitest-related')?.args).toContain(source);
      expect(plan.checks.find((check) => check.id === 'ct-related')?.args).toContain(componentTest);
      expect(plan.checks.find((check) => check.id === 'vitest-declared')?.args).toContain(
        declaredTest,
      );
    });

    it('retains a fallback selected by another changed file', () => {
      const root = snapshotRoot({ [owner]: '', [snapshot]: '', 'native/tool.bin': '' });
      const plan = planFor([snapshot, 'native/tool.bin'], root);
      expect(plan.fallbackReasons).toEqual(['native/tool.bin']);
      expect(plan.checks.map((check) => check.id)).toEqual([
        'architecture',
        'svelte-check',
        'tsc-renderer',
        'generate-build-config',
        'tsc-main',
        'generate-ipc-channels',
        'tsc-preload',
        'build-main',
        'verify-main-runtime-imports',
        'vitest-full',
      ]);
    });

    it.each([
      ['tests/integration/example.test.ts', 'scripts/custom.snap'],
      ['tests/integration/__snapshots__/example.test.ts.snap', 'native/tool.bin'],
    ])('retains integration coverage for %s alongside fallback for %s', (changed, fallback) => {
      const integrationTest = 'tests/integration/example.test.ts';
      const root = snapshotRoot({ [integrationTest]: '', [changed]: '', [fallback]: '' });
      const plan = planFor([changed, fallback], root);
      expect(plan.fallbackReasons).toEqual([fallback]);
      expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
      expect(plan.checks.find((check) => check.id === 'vitest-integration')?.args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'tests/integration/vitest.integration.config.ts',
        integrationTest,
      ]);
    });

    it.each(['missing', 'deleted'])(
      'falls back for a %s owner even with surviving sibling tests',
      (state) => {
        const root = snapshotRoot({
          [owner]: '',
          [snapshot]: '',
          'src/lib/component-catalog/other.test.ts': '',
        });
        rmSync(join(root, owner));
        if (state === 'deleted') rmSync(join(root, snapshot));
        const plan = planFor(state === 'deleted' ? [snapshot, owner] : [snapshot], root);
        expect(plan.fallbackReasons).toEqual([snapshot]);
        expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
        for (const check of plan.checks) expect(check.args).not.toContain(owner);
      },
    );

    it.each([
      'src/lib/component-catalog/catalog-contract.test.ts.snap',
      'src/lib/component-catalog/__snapshots__/catalog-contract.snap',
      'src/lib/component-catalog/__snapshots__/nested/catalog-contract.test.ts.snap',
      'scripts/__snapshots__/missing.test.ts.snap',
      'tests/integration/__snapshots__/missing.test.ts.snap',
      'docs/custom.snap',
    ])('keeps an unsupported or unresolved path conservative: %s', (path) => {
      const root = snapshotRoot({ [owner]: '', [path]: '' });
      const plan = planFor([path], root);
      expect(plan.fallbackReasons).toEqual([path]);
      expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
    });

    it('requires the exact owner extension when similarly named tests exist', () => {
      const root = snapshotRoot({
        [snapshot]: '',
        'src/lib/component-catalog/catalog-contract.test.js': '',
        'src/lib/component-catalog/catalog-contract.spec.ts': '',
      });
      expect(planFor([snapshot], root).fallbackReasons).toEqual([snapshot]);
      writeFileSync(join(root, owner), '');
      const plan = planFor([snapshot], root);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks[0].args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.config.ts',
        owner,
      ]);
    });

    it('does not accept an owner that is a directory', () => {
      const root = snapshotRoot({ [snapshot]: '' });
      mkdirSync(join(root, owner));
      expect(planFor([snapshot], root).fallbackReasons).toEqual([snapshot]);
    });

    it.each([
      ['src/lib/Widget.ct.spec.ts', 'ct-related', ['run', 'test:ct', '--', '--retries=2']],
      ['src/.dev/Widget.ct.spec.ts', 'ct-related', ['run', 'test:ct', '--', '--retries=2']],
      ['test/browser.spec.ts', 'playwright-direct', ['exec', 'playwright', 'test', '--retries=2']],
      [
        'test/.dev/browser.spec.ts',
        'playwright-direct',
        ['exec', 'playwright', 'test', '--retries=2'],
      ],
      [
        'tests/integration/example.test.ts',
        'vitest-integration',
        ['exec', 'vitest', 'run', '--config', 'tests/integration/vitest.integration.config.ts'],
      ],
    ])('routes the snapshot of %s through its owning runner', (test, checkId, args) => {
      const path = test.replace(/([^/]+)$/, '__snapshots__/$1.snap');
      const root = snapshotRoot({ '.gitignore': '.dev/\n', [test]: '', [path]: '' });
      const plan = planFor([path], root);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.map((check) => check.id)).toEqual([checkId]);
      expect(plan.checks[0].args).toEqual([...args, test]);
    });

    it.each([
      'tests/remote-env/remote-env.test.ts',
      'src/lib/Widget.visual.spec.ts',
      'test/current-main-baseline.spec.ts',
      'scripts/probe.ct.spec.ts',
      'tests/integration/helper.spec.ts',
    ])('falls back when the owning test has no automatic runner: %s', (test) => {
      const path = test.replace(/([^/]+)$/, '__snapshots__/$1.snap');
      const root = snapshotRoot({ [test]: '', [path]: '' });
      const plan = planFor([path], root);
      expect(plan.fallbackReasons).toEqual([path]);
      expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
      for (const check of plan.checks) expect(check.args).not.toContain(test);
    });

    it('does not select a snapshot owner excluded by the unit config', () => {
      const root = snapshotRoot({
        'vitest.config.ts': `export default { test: { exclude: ['**/catalog-contract.test.ts'] } };`,
        [owner]: "import { test } from 'vitest'; test('excluded', () => {});",
        [snapshot]: '',
      });
      expect(vitestList(root, owner)).toEqual([]);
      const plan = planFor([snapshot], root);
      expect(plan.fallbackReasons).toEqual([snapshot]);
      expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
    });

    describe.each([
      ['unit', owner, 'vitest.config.ts'],
      [
        'integration',
        'tests/integration/example.test.ts',
        'tests/integration/vitest.integration.config.ts',
      ],
    ])('unresolved %s snapshot exclusion policies', (_, test, config) => {
      it.each(['missing', 'invalid'])('falls back for a %s runner config', (state) => {
        const path = test.replace(/([^/]+)$/, '__snapshots__/$1.snap');
        const root = snapshotRoot({ [test]: '', [path]: '' });
        if (state === 'missing') rmSync(join(root, config));
        else writeFileSync(join(root, config), 'export default { test: {');
        const plan = planFor([path], root);
        expect(plan.fallbackReasons).toEqual([path]);
        expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
      });

      it.each([
        ['callback config', "export default () => ({ test: { exclude: ['**/*.test.ts'] } });"],
        [
          'partly computed exclusions',
          "const excluded = ['**/*.test.ts']; export default { test: { exclude: ['**/node_modules/**', ...excluded] } };",
        ],
      ])('falls back when %s cannot establish a runnable owner', (_, configSource) => {
        const path = test.replace(/([^/]+)$/, '__snapshots__/$1.snap');
        const root = snapshotRoot({
          [config]: configSource,
          [test]: "import { test } from 'vitest'; test('excluded', () => {});",
          [path]: '',
        });
        expect(vitestList(root, test, config)).toEqual([]);
        const plan = planFor([path], root);
        expect(plan.fallbackReasons).toEqual([path]);
        expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
        for (const check of plan.checks) expect(check.args).not.toContain(test);
      });
    });

    it('respects the unit runner directory exclusions derived from gitignore', () => {
      const test = 'src/.dev/owner.test.ts';
      const path = 'src/.dev/__snapshots__/owner.test.ts.snap';
      const root = snapshotRoot({ '.gitignore': '.dev/\n', [test]: '', [path]: '' });
      const plan = planFor([path], root);
      expect(plan.fallbackReasons).toEqual([path]);
      expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
    });

    it.each([
      ['.dev', true],
      ['build', false],
    ])('uses integration exclusions for snapshot owners under %s', (directory, runnable) => {
      const test = `tests/integration/${directory}/example.test.ts`;
      const path = `tests/integration/${directory}/__snapshots__/example.test.ts.snap`;
      const config = 'tests/integration/vitest.integration.config.ts';
      const root = snapshotRoot({
        '.gitignore': '.dev/\n',
        [config]: `export default { test: {
          include: ['tests/integration/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/build/**'],
        } };`,
        [test]: "import { test } from 'vitest'; test('kept', () => {});",
        [path]: '',
      });
      expect(vitestList(root, test, config)).toEqual(runnable ? [`${test} > kept`] : []);
      const plan = planFor([path], root);
      if (runnable) {
        expect(plan.fallbackReasons).toEqual([]);
        expect(plan.checks.map((check) => check.id)).toEqual(['vitest-integration']);
        expect(plan.checks[0].args).toContain(test);
      } else {
        expect(plan.fallbackReasons).toEqual([path]);
        expect(plan.checks.map((check) => check.id)).toContain('vitest-full');
      }
    });

    it('treats glob characters in the owner path literally', () => {
      const test = 'src/routes/(app)/[id]/owner.test.ts';
      const path = 'src/routes/(app)/[id]/__snapshots__/owner.test.ts.snap';
      const root = snapshotRoot({ [test]: '', [path]: '' });
      const plan = planFor([path], root);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks[0].args).toContain(test);
    });
  });

  it('selects related Vitest and only the renderer boundary', () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const plan = createVerificationPlan(['src/lib/example.ts'], { root, ctTests: [] });
    expect(plan.checks.map((check) => check.id)).toEqual([
      'prettier',
      'eslint',
      'eslint-type-aware',
      'architecture',
      'knip',
      'tsc-renderer',
      'vitest-related',
      'vitest-ui-invariants',
    ]);
  });

  describe('required translation validation', () => {
    const inventorySuite = 'scripts/check-hardcoded-strings.test.ts';
    const source = 'src/lib/components/chat/reasoning-heading.ts';
    const translationChecks = (plan: ReturnType<typeof createVerificationPlan>) =>
      plan.checks.filter((check) => check.id === 'i18n-strings');

    it('covers the historical 16-file compact reasoning change from intent#5855', () => {
      // git diff --name-only d564268d7898ad35dbde206b8e94656c327184da...
      // b55c5be7a6118dbe2025bdb0c540145a0e38c7a3 (the merge-base comparison).
      const files = [
        'src/lib/components/chat/ReasoningHistoryBlock.svelte',
        'src/lib/components/chat/ThinkingBlock.svelte',
        'src/lib/components/chat/__tests__/AssistantProseGeometryHost.svelte',
        'src/lib/components/chat/__tests__/ReasoningHistoryGeometryHost.svelte',
        'src/lib/components/chat/__tests__/ThinkingBlock.test.ts',
        'src/lib/components/chat/__tests__/ThinkingSpacingGeometryHost.svelte',
        'src/lib/components/chat/__tests__/assistant-prose-geometry.ct.spec.ts',
        'src/lib/components/chat/__tests__/compact-reasoning-fixtures.ts',
        'src/lib/components/chat/__tests__/compact-reasoning-geometry.ts',
        'src/lib/components/chat/__tests__/reasoning-history-geometry.ct.spec.ts',
        'src/lib/components/chat/__tests__/thinking-block-rendering.test.ts',
        'src/lib/components/chat/__tests__/thinking-spacing-geometry.ct.spec.ts',
        'src/lib/components/chat/operational-disclosure-row.ts',
        'src/lib/components/chat/reasoning-heading.test.ts',
        source,
        'src/lib/components/chat/response-group-blocks.ts',
      ];
      const root = fixtureRoot(Object.fromEntries(files.map((file) => [file, ''])));
      const plan = createVerificationPlan(files, { root, ctTests: [] });
      expect(translationChecks(plan)).toMatchObject([
        { args: ['run', 'lint:i18n-strings'], lockKind: null },
      ]);
      expect(plan.fallbackReasons).toEqual([]);
      expect(plan.checks.map((check) => check.id)).toEqual(
        expect.arrayContaining(['vitest-direct', 'vitest-related', 'ct-related', 'svelte-check']),
      );
      expect(plan.checks.map((check) => check.id)).not.toContain('vitest-full');
    });

    it.each([
      source,
      'src/lib/components/chat/ThinkingBlock.svelte',
      'src/hooks.client.ts',
      'src/routes/(app)/+layout.svelte',
      'src/features/settings/labels.ts',
      'src/features/agent/main/agent-missing.ipc.ts',
      'src/shared/errors/messages.ts',
      'src/store/renderer/seeders/provider-status-bridge-seeder.ts',
      'src/lib/components/chat/streaming-status.preview-fixtures.svelte',
    ])('selects the full scan for enforced source %s, including deletion', (file) => {
      const root = fixtureRoot({ [file]: '' });
      for (const deleted of [false, true]) {
        if (deleted) rmSync(join(root, file));
        const plan = createVerificationPlan([file], { root, ctTests: [] });
        expect(translationChecks(plan)).toMatchObject([{ args: ['run', 'lint:i18n-strings'] }]);
      }
    });

    it.each([
      'src/lib/components/chat/__tests__/fixture.ts',
      'src/lib/components/chat/__mocks__/fixture.svelte',
      'src/lib/components/chat/node_modules/package/fixture.ts',
      'src/lib/components/chat/dist/fixture.ts',
      'src/lib/components/chat/build/fixture.ts',
      'src/lib/components/chat/.svelte-kit/fixture.ts',
      'src/lib/components/chat/.git/fixture.ts',
      'src/lib/components/chat/reasoning-heading.test.ts',
      'src/lib/components/chat/chat.spec.ts',
      'src/lib/components/chat/types.d.ts',
      'src/lib/components/chat/ChatHarness.svelte',
      'src/lib/components/chat/chat.test-harness.svelte',
      'src/lib/components/chat/chat.fixtures.ts',
      'src/lib/components/chat/chat.preview.ts',
      'src/lib/components/chat/chat.preview.svelte',
      'src/lib/components/chat/chat.preview-fixtures.ts',
      'src/lib/components/chat/chat.meta.ts',
      'src/lib/components/chat/chat.playwright.config.ts',
      'src/lib/components/chat/helper.js',
      'src/lib/components-extra/helper.ts',
      'src/hooks.client.ts-extra.ts',
      'src/features/agent/testing/prompt.ts',
      'src/features/agent/agent-launch-core/prompt.ts',
      'src/features/acp-official/main/server/prompt.ts',
      'src/features/cortex/cortex-acp/prompt.ts',
      'src/shared/errors/recovery.ts',
      'src/main/index.ts',
      'src/lib/utils/helper.ts',
      'messages/en.json',
      'docs/guide.md',
    ])('preserves the scanner enforcement boundary for %s', (file) => {
      const root = fixtureRoot({ [file]: '' });
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(translationChecks(plan)).toEqual([]);
    });

    it.each([
      ['direct', inventorySuite, 'vitest-direct'],
      ['declared', source, 'vitest-declared'],
      ['full suite', 'vitest.config.ts', 'vitest-full'],
      ['fallback', 'package.json', 'vitest-full'],
      ['surviving test directory', 'scripts/deleted.test.ts', 'vitest-direct'],
    ])('reuses %s inventory coverage without an additional scan', (kind, changed, checkId) => {
      const root = fixtureRoot({
        [source]: '',
        [inventorySuite]: '',
        'vitest.config.ts': 'export default { test: { exclude: [] } };',
        'package.json': '{}',
      });
      const plan = createVerificationPlan([source, changed], {
        root,
        ctTests: [],
        declaredSuites: kind === 'declared' ? [{ path: inventorySuite, triggers: [source] }] : [],
      });
      const coverage = plan.checks.find((check) => check.id === checkId);
      expect(coverage).toBeDefined();
      if (kind === 'direct' || kind === 'declared') {
        expect(coverage?.args).toContain(inventorySuite);
      }
      if (kind === 'surviving test directory') expect(coverage?.args).toContain('scripts');
      expect(translationChecks(plan)).toEqual([]);
    });

    it.each([
      ['surviving test directory', [], 'vitest-direct'],
      ['full unit fallback', ['vitest.config.ts'], 'vitest-full'],
    ])('keeps the scan when the inventory suite was deleted under %s', (_, extraFiles, checkId) => {
      const root = fixtureRoot({
        [source]: "export const label = 'Save your work';",
        'scripts/remaining.test.ts': '',
        'vitest.config.ts': '',
      });
      const plan = createVerificationPlan([source, inventorySuite, ...extraFiles], {
        root,
        ctTests: [],
        declaredSuites: [],
      });
      expect(plan.checks.find((check) => check.id === checkId)).toBeDefined();
      expect(translationChecks(plan)).toMatchObject([{ args: ['run', 'lint:i18n-strings'] }]);
    });

    it.each([
      ['direct', inventorySuite, 'vitest-direct'],
      ['declared', source, 'vitest-declared'],
      ['surviving test directory', 'scripts/deleted.test.ts', 'vitest-direct'],
      ['full unit fallback', 'vitest.config.ts', 'vitest-full'],
    ])('keeps the scan when the inventory suite is excluded under %s', (kind, changed, checkId) => {
      const root = fixtureRoot({
        [source]: "export const label = 'Save your work';",
        [inventorySuite]: "import { test } from 'vitest';\ntest('inventory', () => {});",
        'scripts/remaining.test.ts': "import { test } from 'vitest';\ntest('kept', () => {});",
        'vitest.config.ts':
          "export default { test: { exclude: ['**/check-hardcoded-strings.test.ts'] } };",
      });
      if (kind === 'surviving test directory') {
        expect(vitestList(root, 'scripts')).toEqual(['scripts/remaining.test.ts > kept']);
      }
      const plan = createVerificationPlan([source, changed], {
        root,
        ctTests: [],
        declaredSuites: kind === 'declared' ? [{ path: inventorySuite, triggers: [source] }] : [],
      });
      expect(plan.checks.find((check) => check.id === checkId)).toBeDefined();
      expect(translationChecks(plan)).toMatchObject([{ args: ['run', 'lint:i18n-strings'] }]);
    });

    describe('Vitest exclusion parsing', () => {
      const test = "import { test } from 'vitest';\ntest('kept', () => {});";
      const selections = [
        ['direct', inventorySuite],
        ['declared', source],
        ['directory', 'scripts/deleted.test.ts'],
        ['full', 'vitest.config.ts'],
      ];

      function inventoryRoot(config: string) {
        return fixtureRoot({
          [source]: "export const label = 'Save your work';",
          [inventorySuite]: test,
          'scripts/remaining.spec.ts': test,
          'vitest.config.ts': config,
        });
      }

      it.each([
        "['**/node_modules/**', '**/*.test.[tj]s']",
        '["**/node_modules/**", "**/*.test.[tj]s"]',
        '["**/node_modules/**", "scripts/check-hardcoded-strings.test.ts"]',
        `[
          '**/node_modules/**',
          /* ] 'ignore-this-comment' */ "**/*.test.[tj]s", // ] 'also-a-comment'
        ]`,
      ])('retains translation validation for excluded inventory: %s', (exclude) => {
        const root = inventoryRoot(`export default { test: { exclude: ${exclude} } };`);
        expect(vitestList(root, 'scripts')).toEqual(['scripts/remaining.spec.ts > kept']);
        for (const [kind, changed] of selections) {
          const plan = createVerificationPlan([source, changed], {
            root,
            ctTests: [],
            declaredSuites:
              kind === 'declared' ? [{ path: inventorySuite, triggers: [source] }] : [],
          });
          expect(translationChecks(plan), kind).toHaveLength(1);
        }
      });

      it('reads only the real test exclusions and preserves quoted glob contents', () => {
        const root = inventoryRoot(`
          // exclude: ['scripts/check-hardcoded-strings.test.ts']
          const example = "exclude: ['scripts/check-hardcoded-strings.test.ts']";
          export default {
            cacheDir: '.cache/vitest',
            test: { exclude: [
              '**/node_modules/**',
              '**/url//fixture.test.ts',
              "**/owner's/[tj]est.ts",
              '**/escaped\\u002dname.test.ts',
            ] },
          };
        `);
        expect(vitestExcludePatterns(root)).toEqual([
          '**/node_modules/**',
          '**/url//fixture.test.ts',
          "**/owner's/[tj]est.ts",
          '**/escaped-name.test.ts',
        ]);
        expect(vitestList(root, 'scripts').sort()).toEqual([
          `${inventorySuite} > kept`,
          'scripts/remaining.spec.ts > kept',
        ]);
        const plan = createVerificationPlan([source, 'vitest.config.ts'], { root, ctTests: [] });
        expect(translationChecks(plan)).toEqual([]);
      });

      it.each([
        "const excluded = ['**/*.test.ts']; export default { test: { exclude: excluded } };",
        "const excluded = ['**/*.test.ts']; export default { test: { exclude: [...excluded] } };",
        "export default { test: { exclude: [process.env.EXCLUDED_TEST || '**/*.test.ts'] } };",
        "const settings = { exclude: ['**/*.test.ts'] }; export default { test: { exclude: [], ...settings } };",
        "export default { test: { ['exclude']: ['**/*.test.ts'] } };",
        "const config = { test: { exclude: ['**/*.test.ts'] } }; export default config;",
        'export default () => ({ test: { exclude: [] } });',
        "export default { test: { exclude: [], include: ['**/*.spec.ts'] } };",
        "export default { test: { exclude: [], testNamePattern: 'surviving' } };",
        'export default { test: { exclude: [',
      ])('keeps the scan when exclusion coverage cannot be established: %s', (config) => {
        const root = inventoryRoot(config);
        for (const [kind, changed] of selections) {
          const plan = createVerificationPlan([source, changed], {
            root,
            ctTests: [],
            declaredSuites:
              kind === 'declared' ? [{ path: inventorySuite, triggers: [source] }] : [],
          });
          expect(translationChecks(plan), kind).toHaveLength(1);
        }
      });

      it.each([
        'typecheck: { enabled: true, only: true }, passWithNoTests: true',
        "related: ['scripts/remaining.spec.ts']",
        "shard: '2/2'",
        "tagsFilter: ['smoke']",
        "cliExclude: ['**/check-hardcoded-strings.test.ts']",
        'listTags: true',
        'changed: true',
        'clearCache: true',
        "mergeReports: './reports'",
      ])('keeps translation validation for built-in execution mode %s', (mode) => {
        const root = inventoryRoot(`export default { test: { exclude: [], ${mode} } };`);
        for (const [kind, changed] of selections) {
          const plan = createVerificationPlan([source, changed], {
            root,
            ctTests: [],
            declaredSuites:
              kind === 'declared' ? [{ path: inventorySuite, triggers: [source] }] : [],
          });
          expect(translationChecks(plan), kind).toHaveLength(1);
        }
      });

      it('reuses the repository exclusion policy without adding a duplicate inventory scan', () => {
        const plan = createVerificationPlan([source, inventorySuite], {
          root: process.cwd(),
          ctTests: [],
          declaredSuites: [],
        });
        expect(translationChecks(plan)).toEqual([]);
      });

      it.each([
        "const __dirname = '/different/config';",
        "const path = { join: () => '/different/.gitignore' };",
        "const gitignoreDirExcludes = () => ['**/*.test.ts'];",
      ])('does not trust a shadowed helper binding: %s', (binding) => {
        const root = inventoryRoot(`
          import { defineConfig } from 'vitest/config';
          import path from 'node:path';
          import { gitignoreDirExcludes } from './scripts/gitignore-dir-excludes.mjs';
          export default defineConfig(() => {
            ${binding}
            return { test: { exclude: [
              ...gitignoreDirExcludes(path.join(__dirname, '.gitignore')),
            ] } };
          });
        `);
        writeFileSync(join(root, '.gitignore'), 'node_modules/');
        const plan = createVerificationPlan([source, 'vitest.config.ts'], { root, ctTests: [] });
        expect(translationChecks(plan)).toHaveLength(1);
      });

      it('resolves only the known gitignore helper spread and respects its exclusions', () => {
        const root = inventoryRoot(`
          import path from 'node:path';
          import { gitignoreDirExcludes } from './scripts/gitignore-dir-excludes.mjs';
          export default { test: { exclude: [
            ...gitignoreDirExcludes(path.join(__dirname, '.gitignore')),
          ] } };
        `);
        symlinkSync(
          join(process.cwd(), 'scripts/gitignore-dir-excludes.mjs'),
          join(root, 'scripts/gitignore-dir-excludes.mjs'),
        );
        for (const [ignored, covered] of [
          ['node_modules/', true],
          ['node_modules/\nscripts/', false],
        ] as const) {
          writeFileSync(join(root, '.gitignore'), ignored);
          expect(vitestList(root, 'scripts').sort()).toEqual(
            covered ? [`${inventorySuite} > kept`, 'scripts/remaining.spec.ts > kept'] : [],
          );
          const plan = createVerificationPlan([source, 'vitest.config.ts'], { root, ctTests: [] });
          expect(translationChecks(plan)).toHaveLength(covered ? 0 : 1);
        }
      });

      it.each([
        ['a bracket glob', "exclude: ['**/node_modules/**', '**/*.test.[tj]s']"],
        ['testNamePattern', "testNamePattern: 'kept'"],
        ['typecheck.only', 'typecheck: { enabled: true, only: true }, passWithNoTests: true'],
        ['related', "related: ['scripts/remaining.spec.ts']"],
        ['shard', "shard: '2/2'"],
        ['tagsFilter', "tagsFilter: ['smoke']"],
        ['cliExclude', "cliExclude: ['**/check-hardcoded-strings.test.ts']"],
        ['listTags', 'listTags: true'],
      ])(
        'propagates a real scan failure when %s filters inventory from the full suite',
        async (mode, filtering) => {
          const root = inventoryRoot(`export default {
          cacheDir: '.cache/vitest',
          test: {
            ${mode === 'a bracket glob' ? '' : "exclude: ['**/node_modules/**'],"}
            tags: [{ name: 'smoke' }], ${filtering}
          },
        };`);
          writeFileSync(
            join(root, inventorySuite),
            `
          import { test } from 'vitest';
          import { execFileSync } from 'node:child_process';
          test('inventory', () => {
            execFileSync(process.execPath, [${JSON.stringify(join(process.cwd(), 'scripts/check-hardcoded-strings.mjs'))}, 'src/lib/components']);
          });
        `,
          );
          writeFileSync(
            join(root, 'scripts/remaining.spec.ts'),
            `
            import { test } from 'vitest';
            test('kept', { tags: ['smoke'] }, () => {});
          `,
          );
          if (mode === 'a bracket glob' || mode === 'testNamePattern')
            expect(vitestList(root, 'scripts')).toEqual(['scripts/remaining.spec.ts > kept']);
          writeFileSync(
            join(root, 'package.json'),
            JSON.stringify({
              scripts: {
                'lint:i18n-strings': 'node scripts/check-hardcoded-strings.mjs src/lib/components',
              },
            }),
          );
          symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
          symlinkSync(
            join(process.cwd(), 'scripts/check-hardcoded-strings.mjs'),
            join(root, 'scripts/check-hardcoded-strings.mjs'),
          );
          vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
          const options = {
            log() {},
            checkNode: () => ({ ok: true }),
            checkDeps: () => ({ ok: true }),
            ensureI18n: async () => ({ ok: true }),
            // Execute both actual selected gates, omitting only unrelated tooling.
            runPlan: (plan: ReturnType<typeof createVerificationPlan>, cwd: string) =>
              runVerificationPlan(
                {
                  ...plan,
                  checks: plan.checks.filter((check) =>
                    ['i18n-strings', 'vitest-full'].includes(check.id),
                  ),
                },
                cwd,
              ),
          };
          const plan = createVerificationPlan([source, 'vitest.config.ts'], {
            root,
            ctTests: [],
            declaredSuites: [],
          });
          // Prove the actual configured suite can pass without running inventory.
          await runVerificationPlan(
            {
              ...plan,
              checks: plan.checks.filter((check) => check.id === 'vitest-full'),
            },
            root,
          );
          await expect(runCli([source, 'vitest.config.ts'], root, options)).rejects.toThrow(
            /failed with exit code 1/,
          );
          writeFileSync(join(root, source), '');
          await expect(runCli([source, 'vitest.config.ts'], root, options)).resolves.toBe(0);
        },
      );
    });

    it('does not mistake unrelated declared or UI invariant suites for inventory coverage', () => {
      const root = fixtureRoot({ [source]: '', 'scripts/other.test.ts': '' });
      const plan = createVerificationPlan([source], {
        root,
        ctTests: [],
        declaredSuites: [{ path: 'scripts/other.test.ts', triggers: [source] }],
      });
      expect(plan.checks.map((check) => check.id)).toEqual(
        expect.arrayContaining(['architecture', 'vitest-declared', 'vitest-ui-invariants']),
      );
      expect(translationChecks(plan)).toHaveLength(1);
    });

    it.each([
      ['src/lib/components/label.ts', "export const label = 'Save your work';"],
      ['src/lib/components/Label.svelte', '<button>Save your work</button>'],
    ])('fails affected execution on actual translation violations in %s', async (file, content) => {
      const root = fixtureRoot({
        [file]: content,
        'package.json': JSON.stringify({
          scripts: {
            'lint:i18n-strings': 'node scripts/check-hardcoded-strings.mjs src/lib/components',
          },
        }),
      });
      mkdirSync(join(root, 'scripts'), { recursive: true });
      symlinkSync(
        join(process.cwd(), 'scripts/check-hardcoded-strings.mjs'),
        join(root, 'scripts/check-hardcoded-strings.mjs'),
      );
      // pnpm enables Node's compile cache; keep it inside this fixture's cleanup.
      vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
      const options = {
        log() {},
        checkNode: () => ({ ok: true }),
        checkDeps: () => ({ ok: true }),
        ensureI18n: async () => ({ ok: true }),
        // Isolate this gate from unrelated checks, but execute the selected
        // package command and real scanner through the production runner.
        runPlan: (plan: ReturnType<typeof createVerificationPlan>, cwd: string) =>
          runVerificationPlan({ ...plan, checks: translationChecks(plan) }, cwd),
      };
      await expect(runCli([file], root, options)).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, file), '');
      await expect(runCli([file], root, options)).resolves.toBe(0);
    });
  });

  describe('required locale completeness', () => {
    const checker = 'scripts/check-i18n-completeness.mjs';
    const suite = 'scripts/check-i18n-completeness.test.ts';
    const catalog = 'messages/en.json';
    const translated = { greeting: 'Hallo {name}' };
    const completenessChecks = (plan: ReturnType<typeof createVerificationPlan>) =>
      plan.checks.filter((check) => check.id === 'i18n-completeness');
    const fixture = (files: Record<string, string> = {}) =>
      fixtureRoot({
        'src/placeholder.ts': '',
        [checker]: readFileSync(join(process.cwd(), checker), 'utf8'),
        'package.json': JSON.stringify({
          scripts: {
            'lint:i18n-completeness': JSON.parse(
              readFileSync(join(process.cwd(), 'package.json'), 'utf8'),
            ).scripts['lint:i18n-completeness'],
          },
        }),
        'vitest.config.ts': "export default { test: { exclude: ['**/node_modules/**'] } };",
        'project.inlang/settings.json': JSON.stringify({ baseLocale: 'en', locales: ['en', 'de'] }),
        [catalog]: JSON.stringify({ greeting: 'Hello {name}' }),
        'messages/de.json': JSON.stringify(translated),
        ...files,
      });
    const planFor = (root: string, files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [] });
    const execute = (root: string, files: string[], withSuite = false) => {
      vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
      return runCli(files, root, {
        log() {},
        checkNode: () => ({ ok: true }),
        checkDeps: () => ({ ok: true }),
        ensureI18n: async () => ({ ok: true }),
        // Execute the selected package command and real checker/suite; omit unrelated tooling.
        runPlan: (plan: ReturnType<typeof createVerificationPlan>, cwd: string) =>
          runVerificationPlan(
            {
              ...plan,
              checks: plan.checks.filter(
                (check) =>
                  check.id === 'i18n-completeness' ||
                  (withSuite &&
                    ['vitest-direct', 'vitest-declared', 'vitest-full'].includes(check.id)),
              ),
            },
            cwd,
          ),
      });
    };

    it('rejects an English key missing from a registered locale during affected execution', async () => {
      const root = fixture({ 'messages/de.json': '{}' });
      await expect(execute(root, [catalog])).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, 'messages/de.json'), JSON.stringify(translated));
      await expect(execute(root, [catalog])).resolves.toBe(0);
    });

    it.each([
      ['extra keys', { ...translated, extra: 'Zusatz' }],
      ['placeholder mismatches', { greeting: 'Hallo {person}' }],
    ])('rejects %s from a locale-only edit and passes once repaired', async (_, messages) => {
      const root = fixture({ 'messages/de.json': JSON.stringify(messages) });
      await expect(execute(root, ['messages/de.json'])).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, 'messages/de.json'), JSON.stringify(translated));
      await expect(execute(root, ['messages/de.json'])).resolves.toBe(0);
    });

    it.each([
      [catalog],
      ['messages/de.json'],
      ['messages/removed.json', 'messages/renamed.json'],
      ['project.inlang/settings.json'],
      ['scripts/i18n-equal-allowlist.json'],
      [checker],
      [suite],
      ['package.json'],
      ['pnpm-lock.yaml'],
      [catalog, 'messages/de.json', checker, 'project.inlang/settings.json'],
    ])('selects one executable for inputs %j without an equivalent suite', (...files) => {
      expect(completenessChecks(planFor(fixture(), files))).toMatchObject([
        { args: ['run', 'lint:i18n-completeness'] },
      ]);
    });

    it.each([
      [
        'project.inlang/settings.json',
        JSON.stringify({ baseLocale: 'en', locales: ['en'] }),
        JSON.stringify({ baseLocale: 'en', locales: ['en', 'de'] }),
      ],
      ['scripts/i18n-equal-allowlist.json', JSON.stringify({ greeting: ['de'] }), '{}'],
    ])('executes registration and allowlist changes: %s', async (file, broken, fixed) => {
      const root = fixture({ [file]: broken });
      await expect(execute(root, [file])).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, file), fixed);
      await expect(execute(root, [file])).resolves.toBe(0);
    });

    it('rejects a deleted registered catalog', async () => {
      const root = fixture();
      rmSync(join(root, 'messages/de.json'));
      await expect(execute(root, ['messages/de.json'])).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, 'messages/de.json'), JSON.stringify(translated));
      await expect(execute(root, ['messages/de.json'])).resolves.toBe(0);
    });

    it('preserves scoped plans for unrelated files', () => {
      const root = fixture({
        'docs/guide.md': '# Guide',
        'src/main/helper.ts': '',
        [suite]: readFileSync(join(process.cwd(), suite), 'utf8'),
      });
      expect(planFor(root, ['docs/guide.md']).checks.map((check) => check.id)).toEqual([
        'prettier',
      ]);
      const plan = planFor(root, ['src/main/helper.ts']);
      expect(completenessChecks(plan)).toEqual([]);
      expect(plan.checks.find((check) => check.id === 'vitest-declared')).toBeUndefined();
    });

    const expectFirst = (plan: ReturnType<typeof createVerificationPlan>, laneId: string) => {
      const ids = plan.checks.map((check) => check.id);
      expect(ids[0]).toBe('i18n-completeness');
      expect(completenessChecks(plan)).toHaveLength(1);
      expect(ids).toContain(laneId);
    };

    it.each([
      ['declared', catalog, 'vitest-declared'],
      ['direct', suite, 'vitest-direct'],
      ['directory', 'scripts/deleted.test.ts', 'vitest-direct'],
      ['full', 'package.json', 'vitest-full'],
      ['wrapper type check', 'scripts/type-check.ts', 'type-check-wrapper'],
    ])('runs the fast check before %s lanes', (_, changed, checkId) => {
      const root = fixture({ [suite]: readFileSync(join(process.cwd(), suite), 'utf8') });
      const plan = planFor(root, [catalog, changed]);
      expectFirst(plan, checkId);
      if (checkId.startsWith('vitest-') && checkId !== 'vitest-declared')
        expect(plan.checks.some((check) => check.id === 'vitest-declared')).toBe(false);
    });

    it.each([
      catalog,
      'messages/de.json',
      'messages/deleted.json',
      'project.inlang/settings.json',
      'scripts/i18n-equal-allowlist.json',
      checker,
    ])('runs the fast check before the real-catalog suite for %s', (file) => {
      const root = fixture({ [suite]: readFileSync(join(process.cwd(), suite), 'utf8') });
      const plan = planFor(root, [file]);
      expect(plan.checks.find((check) => check.id === 'vitest-declared')?.args).toContain(suite);
      expectFirst(plan, 'vitest-declared');
    });

    it('retains the executable when config or the selected suite is missing', () => {
      const root = fixture({ [suite]: readFileSync(join(process.cwd(), suite), 'utf8') });
      rmSync(join(root, 'vitest.config.ts'));
      expect(completenessChecks(planFor(root, [catalog]))).toHaveLength(1);
      rmSync(join(root, suite));
      expect(completenessChecks(planFor(root, [catalog, suite]))).toHaveLength(1);
    });

    it('fails fast when a filtered real-catalog suite would pass', async () => {
      const root = fixture({
        [suite]: readFileSync(join(process.cwd(), suite), 'utf8'),
        'messages/de.json': '{}',
        'vitest.config.ts': `export default {
          cacheDir: '.cache/vitest',
          test: { exclude: ['**/node_modules/**'], maxWorkers: 1,
            testNamePattern: 'passes when every catalog matches' },
        };`,
      });
      symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
      vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
      const plan = planFor(root, [catalog]);
      expect(plan.checks[0]?.id).toBe('i18n-completeness');
      // The real suite can pass while its final real-catalog test is filtered out.
      await runVerificationPlan(
        { ...plan, checks: plan.checks.filter((check) => check.id === 'vitest-declared') },
        root,
      );
      await expect(execute(root, [catalog], true)).rejects.toThrow(/failed with exit code 1/);
      writeFileSync(join(root, 'messages/de.json'), JSON.stringify(translated));
      await expect(execute(root, [catalog], true)).resolves.toBe(0);
    });
  });

  it('runs the architecture gates for any code change under src/', () => {
    const root = fixtureRoot({
      'src/store/renderer/slices/unread-tracking/sagas/unread-tracking-saga.ts': '',
      'src/main/index.ts': '',
      'src/lib/__tests__/example.test.ts': '',
    });
    for (const file of [
      'src/store/renderer/slices/unread-tracking/sagas/unread-tracking-saga.ts',
      'src/main/index.ts',
      'src/lib/__tests__/example.test.ts',
    ]) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      const architecture = plan.checks.find((check) => check.id === 'architecture');
      expect(architecture?.args, file).toEqual(['run', 'lint:architecture']);
      expect(architecture?.lockKind, file).toBeNull();
    }
  });

  it('runs the architecture gates when a gate script itself changes', () => {
    const root = fixtureRoot({
      'scripts/check-saga-watcher-ownership.mjs': '',
      'scripts/type-check.ts': '',
      'scripts/verify-changed.mjs': '',
    });
    for (const file of ['scripts/check-saga-watcher-ownership.mjs', 'scripts/type-check.ts']) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(
        plan.checks.map((check) => check.id),
        file,
      ).toContain('architecture');
    }
    const otherScript = createVerificationPlan(['scripts/verify-changed.mjs'], {
      root,
      ctTests: [],
    });
    expect(otherScript.checks.map((check) => check.id)).not.toContain('architecture');
  });

  it('runs the architecture gates when an Electron helper or its tsconfig changes', () => {
    const changed = [
      'test/electron-browser-capture.fixture.ts',
      'test/fixtures/dock-placement-native/harness.ts',
      'tsconfig.electron-tests.json',
    ];
    const root = fixtureRoot({
      ...Object.fromEntries(changed.map((file) => [file, ''])),
      'test/catalog-shell.spec.ts': '',
    });
    for (const file of changed) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(
        plan.checks.map((check) => check.id),
        file,
      ).toContain('architecture');
    }
    const spec = createVerificationPlan(['test/catalog-shell.spec.ts'], { root, ctTests: [] });
    expect(spec.checks.map((check) => check.id)).not.toContain('architecture');
  });

  it('runs the architecture gates when a unit-test tsconfig or type baseline changes', () => {
    const changed = [
      'tsconfig.main-tests.json',
      'tsconfig.main.json',
      'tsconfig.renderer-tests.json',
      'scripts/check-test-types.mjs',
      'scripts/test-type-baselines/main/src/main/__tests__/a.test.ts.json',
    ];
    const root = fixtureRoot(Object.fromEntries(changed.map((file) => [file, '{}'])));
    for (const file of changed) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(
        plan.checks.map((check) => check.id),
        file,
      ).toContain('architecture');
    }
  });

  it('runs the architecture gates when a root spec with virtual-module stubs changes', () => {
    const root = fixtureRoot({
      'test/tab-strip.spec.ts': [
        "const stubs: Record<string, string> = { '$lib/a': 'export const a = 1;' };",
        'export const plugin = { load: (id: string) => stubs[id] };',
      ].join('\n'),
      'test/catalog-shell.spec.ts': "const labels = { '$lib/a': 'plain text' };",
    });
    const plan = (file: string) =>
      createVerificationPlan([file], { root, ctTests: [] }).checks.map((check) => check.id);
    expect(plan('test/tab-strip.spec.ts')).toContain('architecture');
    expect(plan('test/catalog-shell.spec.ts')).not.toContain('architecture');
  });

  // actionlint can hang on a loaded host (rhysd/actionlint#702) and failed the
  // architecture lane of a change with no workflow edits (cloudlands-fe#4332).
  const dryRun = (files: string[], root: string) => {
    const lines: string[] = [];
    printPlan(createVerificationPlan(files, { root, ctTests: [] }), true, (line: string) =>
      lines.push(line),
    );
    return lines.join('\n');
  };

  it('runs actionlint in its own lane only when a workflow lint input changes', () => {
    const changed = [
      '.github/workflows/promote-beta.yml',
      '.github/workflows/example.yaml',
      '.github/actionlint.yaml',
      '.github/actionlint.yml',
      '.github/actions/checkout-pinned/action.yml',
      'scripts/check-workflows.mjs',
    ];
    const root = fixtureRoot(Object.fromEntries(changed.map((file) => [file, ''])));
    for (const file of changed) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      const workflows = plan.checks.find((check) => check.id === 'workflows');
      expect(workflows?.args, file).toEqual(['run', 'lint:workflows']);
      expect(workflows?.env, file).toEqual({ [SKIP_WORKFLOW_LINT_ENV]: '0' });
      expect(dryRun([file], root), file).toContain('pnpm run lint:workflows');
    }
  });

  it('skips actionlint for changes that touch no workflow lint input', () => {
    const changed = [
      'src/main/index.ts',
      'AGENTS.md',
      'scripts/check-saga-watcher-ownership.mjs',
      'package.json',
      'unknown.toml',
      '.github/dependabot.yml',
    ];
    const root = fixtureRoot(Object.fromEntries(changed.map((file) => [file, ''])));
    for (const file of changed) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(
        plan.checks.map((check) => check.id),
        file,
      ).not.toContain('workflows');
      const architecture = plan.checks.find((check) => check.id === 'architecture');
      if (architecture) {
        expect(architecture.args, file).toEqual(['run', 'lint:architecture']);
        expect(architecture.env, file).toEqual({ [SKIP_WORKFLOW_LINT_ENV]: '1' });
      }
      expect(dryRun([file], root), file).not.toContain('lint:workflows');
    }
  });

  it('lints changed scripts/ files but not e2e/ or test/ files', () => {
    const root = fixtureRoot({
      'scripts/verify-changed.mjs': '',
      'scripts/type-check.ts': '',
      'scripts/legacy.cjs': '',
      'e2e/flow.spec.ts': '',
      'test/harness.mjs': '',
      'test/fixtures/legacy.cjs': '',
    });
    const plan = createVerificationPlan(
      [
        'scripts/verify-changed.mjs',
        'scripts/type-check.ts',
        'scripts/legacy.cjs',
        'e2e/flow.spec.ts',
        'test/harness.mjs',
        'test/fixtures/legacy.cjs',
      ],
      { root, ctTests: [] },
    );
    const eslint = plan.checks.find((check) => check.id === 'eslint');
    expect(eslint?.args).toEqual([
      'exec',
      'eslint',
      'scripts/verify-changed.mjs',
      'scripts/type-check.ts',
      'scripts/legacy.cjs',
    ]);
  });

  it('runs the type-check wrapper only when scripts/type-check.ts changes', () => {
    const root = fixtureRoot({
      'scripts/type-check.ts': '',
      'src/store/renderer/slices/unread-tracking/sagas/unread-tracking-saga.ts': '',
    });
    const wrapper = createVerificationPlan(['scripts/type-check.ts'], { root, ctTests: [] });
    const ids = wrapper.checks.map((check) => check.id);
    expect(ids).toContain('architecture');
    expect(ids).toContain('type-check-wrapper');
    expect(ids.indexOf('type-check-wrapper')).toBe(ids.indexOf('architecture') + 1);
    const validate = wrapper.checks.find((check) => check.id === 'type-check-wrapper');
    expect(validate?.args).toEqual(['run', 'type-check']);
    expect(validate?.lockKind).toBeNull();

    const saga = createVerificationPlan(
      ['src/store/renderer/slices/unread-tracking/sagas/unread-tracking-saga.ts'],
      { root, ctTests: [] },
    );
    expect(saga.checks.map((check) => check.id)).toContain('architecture');
    expect(saga.checks.map((check) => check.id)).not.toContain('type-check-wrapper');
  });

  it('runs the architecture gates when an AGENTS.md instruction file changes', () => {
    const root = fixtureRoot({
      'AGENTS.md': '# agents',
      'src/store/renderer/AGENTS.md': '# store agents',
      'docs/AGENTS-notes.md': '# notes',
    });
    for (const file of ['AGENTS.md', 'src/store/renderer/AGENTS.md']) {
      const plan = createVerificationPlan([file], { root, ctTests: [] });
      expect(plan.fallbackReasons, file).toEqual([]);
      expect(
        plan.checks.map((check) => check.id),
        file,
      ).toContain('architecture');
    }
    const other = createVerificationPlan(['docs/AGENTS-notes.md'], { root, ctTests: [] });
    expect(other.checks.map((check) => check.id)).not.toContain('architecture');
  });

  it('skips the architecture gates for docs, messages, and static changes', () => {
    const root = fixtureRoot({
      'README.md': '# readme',
      'docs/guide.md': '# guide',
      'messages/en.json': '{}',
      'static/icon.svg': '<svg />',
    });
    const plan = createVerificationPlan(
      ['README.md', 'docs/guide.md', 'messages/en.json', 'static/icon.svg'],
      { root, ctTests: [] },
    );
    expect(plan.fallbackReasons).toEqual([]);
    expect(plan.checks.map((check) => check.id)).not.toContain('architecture');
  });

  it('runs knip repo-wide for code and knip-config changes but not for docs', () => {
    const root = fixtureRoot({
      'src/lib/example.ts': 'export const value = 1;',
      'docs/guide.md': '# Guide',
      'knip.jsonc': '{}',
    });
    const ids = (files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [] }).checks.map((check) => check.id);

    const knip = createVerificationPlan(['src/lib/example.ts'], { root, ctTests: [] }).checks.find(
      (check) => check.id === 'knip',
    );
    expect(knip?.args).toEqual(['run', 'lint:dead-code']);
    expect(knip?.lockKind).toBeNull();

    expect(ids(['docs/guide.md'])).not.toContain('knip');
    expect(ids(['knip.jsonc'])).toEqual(['knip']);
  });

  it('runs the repo-wide UI invariant suites for renderer source changes', () => {
    const root = fixtureRoot({
      'src/features/example/Example.svelte': '<button />',
      'src/features/example/main/status.ts': '',
    });
    const rendererPlan = createVerificationPlan(['src/features/example/Example.svelte'], {
      root,
      ctTests: [],
    });
    const uiInvariants = rendererPlan.checks.find((check) => check.id === 'vitest-ui-invariants');
    expect(uiInvariants?.args).toEqual(['run', 'test:ui-invariants']);
    expect(uiInvariants?.lockKind).toBeNull();

    const mainPlan = createVerificationPlan(['src/features/example/main/status.ts'], {
      root,
      ctTests: [],
    });
    expect(mainPlan.checks.map((check) => check.id)).not.toContain('vitest-ui-invariants');
  });

  it('runs the repo-wide UI invariant suites for renderer stylesheet changes', () => {
    const root = fixtureRoot({
      'src/lib/styles/tokens.css': ':root { --color: red; }',
    });
    const existingPlan = createVerificationPlan(['src/lib/styles/tokens.css'], {
      root,
      ctTests: [],
    });
    expect(existingPlan.checks.map((check) => check.id)).toContain('vitest-ui-invariants');

    const deletedPlan = createVerificationPlan(['src/lib/styles/removed.css'], {
      root,
      ctTests: [],
    });
    expect(deletedPlan.checks.map((check) => check.id)).toContain('vitest-ui-invariants');
  });

  it('runs the full component suite for CT-contract paths and nothing else', () => {
    const root = fixtureRoot({
      'src/app.css': "@import '$lib/styles/tokens.css';",
      'src/lib/styles/tokens.css': ':root { --color: red; }',
      'scripts/run-ct-tests.mjs': '',
      'playwright-ct.config.ts': '',
      'playwright/index.ts': '',
      'src/lib/component-catalog/capture-stability.ts': '',
      'src/lib/component-catalog/geometry-probe.ts': '',
      'src/lib/component-catalog/preview-definition.ts': '',
      'src/lib/component-catalog/catalog.ts': '',
      'src/foo.test.ts': '',
      'src/lib/example.ts': '',
      'playwright/ct-port.ts': '',
      'playwright/ct-port.test.ts': '',
      'playwright/root-harness-import-guard.test.ts': '',
    });
    const ids = (files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [] }).checks.map((check) => check.id);
    for (const file of [
      'playwright/ct-port.ts',
      'src/lib/styles/tokens.css',
      'src/lib/styles/removed.css',
      'src/app.css',
      'scripts/run-ct-tests.mjs',
      'playwright-ct.config.ts',
      'playwright/index.ts',
      'src/lib/component-catalog/capture-stability.ts',
      'src/lib/component-catalog/preview-definition.ts',
      'package.json',
      'pnpm-lock.yaml',
    ]) {
      expect(ids([file]), file).toContain('ct-full');
      expect(ids([file]), file).not.toContain('ct-related');
    }
    for (const file of [
      'src/foo.test.ts',
      'src/lib/example.ts',
      'src/lib/component-catalog/catalog.ts',
      'src/lib/component-catalog/geometry-probe.ts',
      'scripts/verify-changed.mjs',
      // cloudlands-fe#4060: Vitest suites under playwright/ are not harness inputs.
      'playwright/ct-port.test.ts',
      'playwright/root-harness-import-guard.test.ts',
    ]) {
      expect(ids([file]), file).not.toContain('ct-full');
      expect(ids([file]), file).not.toContain('ct-related');
    }
    expect(ids(['playwright/ct-port.test.ts'])).toContain('vitest-direct');
  });

  it('keeps CT specs and their imported previews on the related lane, not the full suite', () => {
    const spec = 'src/lib/components/ui/button/button.keyboard.ct.spec.ts';
    const preview = 'src/lib/components/ui/button/button.preview.svelte';
    const root = fixtureRoot({
      [spec]: "import Preview from './button.preview.svelte';",
      [preview]: '<button />',
    });
    const ids = (files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [spec] }).checks.map((check) => check.id);
    for (const file of [spec, preview]) {
      expect(ids([file]), file).toContain('ct-related');
      expect(ids([file]), file).not.toContain('ct-full');
    }
  });

  // The hide-single-machine-rail workspace (cloudlands-fe#4777) changed one rule
  // in src/app.css and waited about an hour on the full component suite before
  // stopping it by hand.
  describe('full component suite notice and deferral', () => {
    const spec = 'src/lib/components/ui/button/button.keyboard.ct.spec.ts';
    const helperSpec = 'src/lib/components/ui/input/inline-edit.ct.spec.ts';
    const files = {
      'src/app.css': '.rail { display: none; }',
      'src/test/ct-test.ts': '',
      'playwright/inline-edit-assertions.ts': '',
      [spec]: "import { test } from '../../../../test/ct-test';",
      [helperSpec]:
        "import { test } from '../../../../test/ct-test';\nimport { x } from '../../../../../playwright/inline-edit-assertions';",
    };
    const plan = (changed: string[], skipCtFull = false) =>
      createVerificationPlan(changed, {
        root: fixtureRoot(files),
        ctTests: [spec, helperSpec],
        skipCtFull,
      });
    const printed = (changed: string[], skipCtFull = false) => {
      const lines: string[] = [];
      printPlan(plan(changed, skipCtFull), true, (line: string) => lines.push(line));
      return lines;
    };

    it('names the files that select the full suite and its run time before the checks', () => {
      const lines = printed(['src/app.css', 'src/test/ct-test.ts']);
      const notice = lines.findIndex((line) => line.includes('full component suite'));
      expect(lines[notice]).toContain('src/app.css, src/test/ct-test.ts');
      expect(lines[notice]).toContain('about 2h15m');
      expect(lines[notice]).toContain('--ct-full');
      expect(lines[notice]).not.toContain('--skip-ct-full');
      expect(notice).toBeLessThan(lines.findIndex((line) => / check\(s\)$/.test(line)));
    });

    it('prints no notice when the full suite is not selected', () => {
      expect(printed([spec]).join('\n')).not.toContain('full component suite');
    });

    it('drops only the full suite, keeps the rest of the plan and records why', () => {
      const full = plan(['src/app.css', 'src/lib/example.ts']);
      const skipped = plan(['src/app.css', 'src/lib/example.ts'], true);
      const ids = (value: typeof full) => value.checks.map((check) => check.id);
      expect(ids(full)).toContain('ct-full');
      expect(ids(skipped)).toEqual(ids(full).filter((id) => id !== 'ct-full'));
      expect(skipped.skipped).toEqual([
        expect.objectContaining({
          id: 'ct-full',
          reasons: ['src/app.css'],
          command: 'pnpm run test:ct:full',
        }),
      ]);
      expect(full.skipped).toEqual([]);
    });

    it('still runs changed specs, but not every spec through a skipped harness file', () => {
      const relatedArgs = (changed: string[]) =>
        plan(changed, true).checks.find((check) => check.id === 'ct-related')?.args ?? [];
      expect(relatedArgs(['src/app.css', spec])).toContain(spec);
      expect(relatedArgs(['src/test/ct-test.ts'])).toEqual([]);
      // A contract helper that only some specs import still selects them.
      const helper = relatedArgs(['playwright/inline-edit-assertions.ts']);
      expect(helper).toContain(helperSpec);
      expect(helper).not.toContain(spec);
    });

    it('rejects either full-suite flag with --static, which selects no component tests', () => {
      expect(() => parseArgs(['--static', '--ct-full'])).toThrow(/drop --ct-full/);
      expect(() => parseArgs(['--static', '--skip-ct-full'])).toThrow(/drop --skip-ct-full/);
    });

    it('names the files that deferred the suite and both ways to run it, before the checks', () => {
      const lines = printed(['src/app.css'], true);
      const notice = lines.findIndex((line) => line.includes('full component suite'));
      expect(lines[notice]).toContain('src/app.css');
      expect(lines[notice]).toContain('about 2h15m');
      expect(notice).toBeLessThan(lines.findIndex((line) => / check\(s\)$/.test(line)));
      const text = lines.join('\n');
      expect(text).toContain('--ct-full');
      expect(text).not.toContain('--skip-ct-full');
      expect(text).toContain('pnpm run test:ct:full');
      expect(text).not.toContain('pnpm run test:ct -- --retries=2');
    });
  });

  describe('suites declaring verify:changed triggers', () => {
    const driftTest = 'scripts/inline-ipc-channels.test.ts';
    const catalogTest = 'src/lib/components/__tests__/catalog.test.ts';
    const declaredSuites = [
      { path: driftTest, triggers: ['src/preload/index.ts', 'src/shared/ipc-registry.ts'] },
      { path: catalogTest, triggers: ['src/lib/components/**'] },
    ];
    const fixture = () =>
      fixtureRoot({
        'src/preload/index.ts': '',
        'src/preload/other.ts': '',
        'src/shared/ipc-registry.ts': '',
        'src/lib/components/ui/Button.svelte': '<button />',
        'src/lib/utils.ts': '',
        [driftTest]: '',
        [catalogTest]: '',
        'package.json': '{}',
      });
    const declared = (root: string, files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [], declaredSuites }).checks.find(
        (check) => check.id === 'vitest-declared',
      );
    const ids = (root: string, files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [], declaredSuites }).checks.map(
        (check) => check.id,
      );

    it('selects a suite whose exact trigger path changed', () => {
      const check = declared(fixture(), ['src/preload/index.ts']);
      expect(check?.args).toEqual([
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.config.ts',
        driftTest,
      ]);
      expect(check?.lockKind).toBeNull();
    });

    it('selects a suite whose glob trigger matches the changed path', () => {
      expect(declared(fixture(), ['src/lib/components/ui/Button.svelte'])?.args).toContain(
        catalogTest,
      );
    });

    it('skips suites whose triggers do not match', () => {
      const root = fixture();
      expect(ids(root, ['src/preload/other.ts'])).not.toContain('vitest-declared');
      expect(ids(root, ['src/lib/utils.ts'])).not.toContain('vitest-declared');
    });

    it('does not repeat a suite that already runs as a changed test', () => {
      const checks = ids(fixture(), ['src/preload/index.ts', driftTest]);
      expect(checks).toContain('vitest-direct');
      expect(checks).not.toContain('vitest-declared');
    });

    it('is omitted under the full-suite fallback', () => {
      const checks = ids(fixture(), ['src/preload/index.ts', 'package.json']);
      expect(checks).toContain('vitest-full');
      expect(checks).not.toContain('vitest-declared');
    });

    it('selects a suite for a deleted trigger path', () => {
      const root = fixtureRoot({ [driftTest]: '' });
      expect(declared(root, ['src/shared/ipc-registry.ts'])?.args).toContain(driftTest);
    });

    it('runs suites sharing a trigger in one sorted check', () => {
      const shared = 'src/shared/ipc-registry.ts';
      const suites = [
        { path: 'src/zeta.test.ts', triggers: [shared] },
        { path: 'scripts/alpha.test.ts', triggers: [shared] },
      ];
      const plan = createVerificationPlan([shared], {
        root: fixture(),
        ctTests: [],
        declaredSuites: suites,
      });
      const checks = plan.checks.filter((check) => check.id === 'vitest-declared');
      expect(checks).toHaveLength(1);
      expect(checks[0].args.slice(-2)).toEqual(['scripts/alpha.test.ts', 'src/zeta.test.ts']);
    });

    it('scans the tree for markers and warns about unchanged undeclared suites', () => {
      const root = fixtureRoot({
        'src/preload/index.ts': '',
        'scripts/declared.test.ts': `// @verify-changed-triggers: src/preload/index.ts\nimport { it } from 'vitest';`,
        'scripts/undeclared.test.ts': `import { readFileSync } from 'node:fs';\nreadFileSync(process.cwd() + '/package.json', 'utf8');`,
      });
      const plan = createVerificationPlan(['src/preload/index.ts'], { root, ctTests: [] });
      expect(plan.checks.find((check) => check.id === 'vitest-declared')?.args).toContain(
        'scripts/declared.test.ts',
      );
      expect(plan.triggerViolations).toEqual(['scripts/undeclared.test.ts']);

      const lines: string[] = [];
      printPlan(plan, true, (line: string) => lines.push(line));
      const warnings = lines.filter((line) => line.includes('warning'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('lint:verify-changed-triggers');
    });
  });

  it('never prints a regeneration hint for the untracked generated preload', () => {
    const root = fixtureRoot({
      'src/preload/index.ts': '',
      'src/preload/index.template.ts': '',
      'src/shared/ipc-registry.ts': '',
    });
    const linesFor = (files: string[]) => {
      const lines: string[] = [];
      printPlan(createVerificationPlan(files, { root, ctTests: [] }), true, (line: string) =>
        lines.push(line),
      );
      return lines;
    };
    const hint = (lines: string[]) =>
      lines.filter(
        (line) => line.includes('is generated from') || line.includes('regenerate with'),
      );

    expect(hint(linesFor(['src/preload/index.ts']))).toEqual([]);
    expect(hint(linesFor(['src/preload/index.template.ts']))).toEqual([]);
    expect(hint(linesFor(['src/shared/ipc-registry.ts', 'src/preload/index.ts']))).toEqual([]);
  });

  it('generates the preload IPC channels before every preload type check', () => {
    const root = fixtureRoot({
      'src/preload/index.template.ts': '',
      'src/shared/protocol.ts': '',
      'src/lib/example.ts': '',
      'tsconfig.preload.json': '{}',
      'package.json': '{}',
    });
    const ids = (files: string[]) =>
      createVerificationPlan(files, { root, ctTests: [] }).checks.map((check) => check.id);
    const generate = createVerificationPlan(['tsconfig.preload.json'], {
      root,
      ctTests: [],
    }).checks.find((check) => check.id === 'generate-ipc-channels');
    expect(generate?.args).toEqual(['run', 'generate:ipc-channels']);
    expect(generate?.lockKind).toBeNull();

    for (const files of [
      ['src/preload/index.template.ts'],
      ['src/shared/protocol.ts'],
      ['tsconfig.preload.json'],
      ['package.json'],
    ]) {
      const plan = ids(files);
      const generateIndex = plan.indexOf('generate-ipc-channels');
      const tscIndex = plan.indexOf('tsc-preload');
      expect(tscIndex, files.join()).toBeGreaterThan(-1);
      expect(generateIndex, files.join()).toBeGreaterThan(-1);
      expect(generateIndex, files.join()).toBeLessThan(tscIndex);
      expect(
        plan.filter((id) => id === 'generate-ipc-channels'),
        files.join(),
      ).toHaveLength(1);
    }

    expect(ids(['src/lib/example.ts'])).not.toContain('generate-ipc-channels');
  });

  it('prints every planned check as a pnpm invocation', () => {
    const root = fixtureRoot({ 'src/lib/example.ts': '' });
    const plan = createVerificationPlan(['src/lib/example.ts'], { root, ctTests: [] });
    expect(plan.checks.length).toBeGreaterThan(0);
    for (const check of plan.checks) expect(check.executable).toBe('pnpm');

    const lines: string[] = [];
    printPlan(plan, true, (line: string) => lines.push(line));
    const commandLines = lines.filter((line) => /: (?:[A-Z_]+=\S+ )*pnpm (?:exec|run) /.test(line));
    expect(commandLines).toHaveLength(plan.checks.length);
    for (const line of commandLines) expect(line).toMatch(/: (?:[A-Z_]+=\S+ )*pnpm (?:exec|run) /);
  });

  it('selects a component test that directly imports a changed Svelte component', () => {
    const root = fixtureRoot({
      'src/lib/Button.svelte': '<button />',
      'src/lib/__tests__/button.ct.spec.ts': "import Button from '../Button.svelte';",
    });
    const ctTests = ['src/lib/__tests__/button.ct.spec.ts'];
    expect(findRelatedCtTests(['src/lib/Button.svelte'], { root, ctTests })).toEqual(ctTests);
    const plan = createVerificationPlan(['src/lib/Button.svelte'], { root, ctTests });
    expect(plan.checks.map((check) => check.id)).toContain('ct-related');
    expect(plan.checks.map((check) => check.id)).toContain('svelte-check');
  });

  it.each(['tsconfig.json', 'scripts/run-svelte-check.mjs'])(
    'runs svelte-check when its own input %s changes',
    (file) => {
      const root = fixtureRoot({ [file]: '{}' });
      const plan = createVerificationPlan([file], { root });
      expect(plan.checks.map((check) => check.id)).toContain('svelte-check');
    },
  );

  it.each(['edit', 'delete', 'rename'])(
    'keeps a fixture %s on the focused component lane',
    (change) => {
      const host = 'src/lib/components/chat/input/__tests__/MemberMentionsHost.svelte';
      const spec = 'src/lib/components/chat/input/__tests__/member-mentions.ct.spec.ts';
      const unrelatedHost = 'src/lib/components/chat/input/__tests__/UnreferencedHost.svelte';
      const unrelatedSpec = 'src/lib/other/__tests__/other.ct.spec.ts';
      const renamed = 'src/lib/components/chat/input/__tests__/RenamedHost.svelte';
      const root = fixtureRoot({
        [host]: '<div />',
        [spec]: "import Host from './MemberMentionsHost.svelte';",
        [unrelatedHost]: '<div />',
        [unrelatedSpec]: "import Host from './OtherHost.svelte';",
      });
      if (change !== 'edit') rmSync(join(root, host));
      if (change === 'rename') writeFileSync(join(root, renamed), '<div />');
      const files = change === 'rename' ? [host, renamed] : [host];
      const options = { root, ctTests: [spec, unrelatedSpec] };
      expect(findRelatedCtTests(files, options)).toEqual([spec]);
      const plan = createVerificationPlan(files, options);
      expect(plan.checks.filter((check) => check.id.startsWith('ct-'))).toMatchObject([
        { id: 'ct-related', args: ['run', 'test:ct', '--', '--retries=2', spec] },
      ]);
      expect(findRelatedCtTests([unrelatedHost], options)).toEqual([]);
      expect(
        createVerificationPlan([unrelatedHost], options).checks.map((check) => check.id),
      ).not.toContain('ct-full');
    },
  );

  it('selects a component test through every module its host reaches', () => {
    const root = fixtureRoot({
      'src/lib/__tests__/progress.ct.spec.ts': "import Host from './ProgressHost.svelte';",
      'src/lib/__tests__/ProgressHost.svelte':
        "import Progress from '../Progress.svelte';\nimport { fixtures } from './fixtures';",
      'src/lib/__tests__/fixtures.ts': '',
      'src/lib/Progress.svelte': "import Button from './Button.svelte';",
      'src/lib/Button.svelte': '<button />',
      'src/lib/Unused.svelte': '<span />',
    });
    const ctTests = ['src/lib/__tests__/progress.ct.spec.ts'];
    const options = { root, ctTests };

    for (const file of [
      'src/lib/__tests__/ProgressHost.svelte',
      'src/lib/Progress.svelte',
      'src/lib/__tests__/fixtures.ts',
      'src/lib/Button.svelte',
    ]) {
      expect(findRelatedCtTests([file], options), file).toEqual(ctTests);
    }
    expect(findRelatedCtTests(['src/lib/Unused.svelte'], options)).toEqual([]);
  });

  // cloudlands-fe#5160: floating-scroll-to-bottom.ct.spec.ts mounts
  // ChatMessageNavigatorIntegrationHost.svelte, which reaches
  // ScrollToBottomButton.svelte several imports deep; one hop missed it.
  it('selects a component test that reaches a changed component through nested hosts', () => {
    const spec = 'src/lib/components/chat/__tests__/floating.ct.spec.ts';
    const unrelatedSpec = 'src/lib/components/chat/__tests__/other.ct.spec.ts';
    const root = fixtureRoot({
      'src/test/ct-test.ts': "import { motion } from './ct-motion';",
      'src/test/ct-motion.ts': '',
      [spec]:
        "import { test } from '../../../../test/ct-test';\nimport Host from './IntegrationHost.svelte';",
      'src/lib/components/chat/__tests__/IntegrationHost.svelte':
        "<script>import Navigator from '../Navigator.svelte';</script>",
      'src/lib/components/chat/Navigator.svelte':
        "<script>import { panel } from '$lib/components/chat/panel';</script>",
      'src/lib/components/chat/panel/index.ts':
        "export { default as panel } from './Panel.svelte';",
      'src/lib/components/chat/panel/Panel.svelte':
        "<script>import { scroll } from './scroll.js';\nimport Navigator from '../Navigator.svelte';</script>",
      'src/lib/components/chat/panel/scroll.ts':
        "export const scroll = () => import('../ScrollToBottomButton.svelte');",
      'src/lib/components/chat/ScrollToBottomButton.svelte': '<button />',
      [unrelatedSpec]: "import { test } from '../../../../test/ct-test';",
    });
    const options = { root, ctTests: [spec, unrelatedSpec] };
    const button = 'src/lib/components/chat/ScrollToBottomButton.svelte';

    expect(findRelatedCtTests([button], options)).toEqual([spec]);
    expect(createVerificationPlan([button], options).checks).toContainEqual(
      expect.objectContaining({
        id: 'ct-related',
        args: ['run', 'test:ct', '--', '--retries=2', spec],
      }),
    );
    expect(findRelatedCtTests(['src/test/ct-motion.ts'], options)).toEqual([]);
    // A helper the harness re-exports could matter to any spec: it is a full-suite input.
    const helper = createVerificationPlan(['src/test/ct-motion.ts'], options);
    expect(helper.fullCtReasons).toEqual(['src/test/ct-motion.ts']);
    expect(helper.checks.map((check) => check.id)).toContain('ct-full');
  });

  it('follows the icon compatibility aliases of the component test config', () => {
    const spec = 'src/lib/__tests__/avatar.ct.spec.ts';
    const root = fixtureRoot({
      [spec]: "import Avatar from '../Avatar.svelte';",
      'src/lib/Avatar.svelte':
        "<script>import Fa from 'svelte-fa';\nimport { faUser } from '@fortawesome/free-solid-svg-icons';</script>",
      'src/lib/components/shared/icons/fa-proxy.ts': '',
      'src/lib/icons/phosphor-icons.ts': '',
    });
    const options = { root, ctTests: [spec] };
    for (const file of [
      'src/lib/components/shared/icons/fa-proxy.ts',
      'src/lib/icons/phosphor-icons.ts',
    ]) {
      expect(findRelatedCtTests([file], options), file).toEqual([spec]);
    }
  });

  // Every alias playwright-ct.config.ts sets must resolve through the same
  // definitions the selection walk reads, or an edit to a shared source (such
  // as fa-proxy.ts) silently selects no component tests (cloudlands-fe#5173).
  it('resolves every component-test alias in the selection walk', () => {
    const root = fixtureRoot({});
    for (const [prefix, dir] of Object.entries(IMPORT_ALIASES)) {
      expect(importBase(`${prefix}example.svelte`, 'src/lib/example.svelte', root)).toBe(
        join(root, dir, 'example.svelte'),
      );
    }
    for (const [pattern, target, example] of IMPORT_EXACT_ALIASES) {
      expect(pattern.test(example)).toBe(true);
      expect(importBase(example, 'src/lib/example.svelte', root)).toBe(join(root, target));
    }
  });

  it('runs the full component suite, not a subset, when related specs pass the cap', () => {
    const ctTests = Array.from(
      { length: CT_RELATED_CAP + 1 },
      (_, index) => `src/lib/__tests__/spec-${index}.ct.spec.ts`,
    );
    const root = fixtureRoot({
      'src/lib/Shared.svelte': '<div />',
      'src/lib/__tests__/Host.svelte': "<script>import Shared from '../Shared.svelte';</script>",
      ...Object.fromEntries(ctTests.map((spec) => [spec, "import Host from './Host.svelte';"])),
    });
    const options = { root, ctTests };
    const reason = `${CT_RELATED_CAP + 1} related component test specs (over the ${CT_RELATED_CAP}-spec cap)`;

    const plan = createVerificationPlan(['src/lib/Shared.svelte'], options);
    const ctChecks = plan.checks.filter((check) => check.id.startsWith('ct-'));
    expect(ctChecks.map((check) => check.id)).toEqual(['ct-full']);
    expect(plan.fullCtReasons).toEqual([reason]);

    const skipped = createVerificationPlan(['src/lib/Shared.svelte'], {
      ...options,
      skipCtFull: true,
    });
    expect(skipped.checks.filter((check) => check.id.startsWith('ct-'))).toEqual([]);
    expect(skipped.skipped).toMatchObject([{ id: 'ct-full', reasons: [reason] }]);

    // A changed spec still runs when the sweep it is part of is deferred.
    const withSpec = createVerificationPlan(['src/lib/Shared.svelte', ctTests[3]], {
      ...options,
      skipCtFull: true,
    });
    expect(withSpec.checks.filter((check) => check.id.startsWith('ct-'))).toMatchObject([
      { id: 'ct-related', args: ['run', 'test:ct', '--', '--retries=2', ctTests[3]] },
    ]);

    const underCap = createVerificationPlan(['src/lib/Shared.svelte'], {
      ...options,
      ctTests: ctTests.slice(1),
    });
    expect(underCap.checks.find((check) => check.id === 'ct-related')?.args).toHaveLength(
      4 + CT_RELATED_CAP,
    );
    expect(underCap.ctFanOut).toEqual([]);
  });

  it('attributes a wide component test fan-out to the importer that causes it', () => {
    const hubSpecs = Array.from(
      { length: CT_RELATED_CAP },
      (_, index) => `src/lib/__tests__/hub-${index}.ct.spec.ts`,
    );
    const iconSpec = 'src/lib/__tests__/icon.ct.spec.ts';
    const ctTests = [...hubSpecs, iconSpec];
    const root = fixtureRoot({
      'src/lib/Icon.svelte': '<svg />',
      'src/lib/Unrelated.svelte': '<p />',
      'src/lib/Card.svelte': "<script>import Icon from './Icon.svelte';</script>",
      'src/lib/ToolLabel.svelte': "<script>import Icon from './Icon.svelte';</script>",
      'src/lib/Feed.svelte': "<script>import ToolLabel from './ToolLabel.svelte';</script>",
      [iconSpec]: "import Card from '../Card.svelte';",
      ...Object.fromEntries(hubSpecs.map((spec) => [spec, "import Feed from '../Feed.svelte';"])),
    });
    const options = { root, ctTests };
    const changed = ['src/lib/Icon.svelte', 'src/lib/Unrelated.svelte', iconSpec];

    const [entry, ...rest] = ctFanOut(changed, options);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      file: 'src/lib/Icon.svelte',
      specs: CT_RELATED_CAP + 1,
      via: 'src/lib/ToolLabel.svelte',
      viaSpecs: CT_RELATED_CAP,
    });
    expect(entry.path.slice(0, 3)).toEqual([
      'src/lib/Icon.svelte',
      'src/lib/ToolLabel.svelte',
      'src/lib/Feed.svelte',
    ]);
    expect(hubSpecs).toContain(entry.path[3]);
    expect(entry.path).toHaveLength(4);

    const plan = createVerificationPlan(changed, { ...options, skipCtFull: true });
    expect(plan.ctFanOut).toEqual([entry]);
    const lines: string[] = [];
    printPlan(plan, true, (line: string) => lines.push(line));
    expect(lines).toContain(
      `  - src/lib/Icon.svelte: ${CT_RELATED_CAP + 1} spec(s), ${CT_RELATED_CAP} via src/lib/ToolLabel.svelte`,
    );
    expect(lines).toContain(`      ${entry.path.join(' -> ')}`);
    expect(lines).toContainEqual(
      expect.stringContaining('Playwright component tests (changed specs)'),
    );
  });

  it('ignores comments and TypeScript type-only imports/exports in the CT import graph', () => {
    const spec = 'src/lib/__tests__/widget.ct.spec.ts';
    const root = fixtureRoot({
      [spec]: "import Widget from '../Widget.svelte';",
      'src/lib/Widget.svelte': `<script lang="ts">
        import type { WidgetState } from './widget-types';
        import { type HelperConfig, type ExtraType } from './helper-types';
        import { type MixedType, runtimeFn } from './mixed';
        // import { commented } from './commented-out';
        /* import { blockCommented } from './block-commented'; */
        void runtimeFn;
      </script>`,
      'src/lib/widget-types.ts':
        "export type { DeepType } from './deep-types';\nexport interface WidgetState {}",
      'src/lib/deep-types.ts': 'export type DeepType = string;',
      'src/lib/helper-types.ts': 'export type HelperConfig = {}; export type ExtraType = number;',
      'src/lib/mixed.ts': 'export type MixedType = string; export const runtimeFn = () => 1;',
      'src/lib/commented-out.ts': 'export const commented = 1;',
      'src/lib/block-commented.ts': 'export const blockCommented = 1;',
    });
    const options = { root, ctTests: [spec] };
    for (const ignored of [
      'src/lib/widget-types.ts',
      'src/lib/deep-types.ts',
      'src/lib/helper-types.ts',
      'src/lib/commented-out.ts',
      'src/lib/block-commented.ts',
    ]) {
      expect(findRelatedCtTests([ignored], options), ignored).toEqual([]);
    }
    expect(findRelatedCtTests(['src/lib/mixed.ts'], options)).toEqual([spec]);
  });

  it('selects preview-based behavior tests through imports without inferring sibling files', () => {
    const spec = 'src/lib/components/workspace/workspace-hover-card.keyboard.ct.spec.ts';
    const root = fixtureRoot({
      [spec]: "import Preview from './workspace-hover-card.preview.svelte';",
      'src/lib/components/workspace/workspace-hover-card.preview.svelte':
        "import HoverCard from '$lib/components/ui/HoverCard.svelte';\nimport WorkspaceHoverCard from './WorkspaceHoverCard.svelte';",
      'src/lib/components/workspace/workspace-hover-card.preview-fixtures.ts': '',
      'src/lib/components/ui/HoverCard.svelte': '<aside />',
      'src/lib/components/workspace/WorkspaceHoverCard.svelte': '<article />',
    });
    const options = { root, ctTests: [spec] };

    for (const file of [
      'src/lib/components/workspace/workspace-hover-card.preview.svelte',
      'src/lib/components/ui/HoverCard.svelte',
      'src/lib/components/workspace/WorkspaceHoverCard.svelte',
    ]) {
      expect(findRelatedCtTests([file], options), file).toEqual([spec]);
    }
    expect(
      findRelatedCtTests(
        ['src/lib/components/workspace/workspace-hover-card.preview-fixtures.ts'],
        options,
      ),
    ).toEqual([]);
  });

  it('keeps main and preload type checks scoped to their boundaries', () => {
    const root = fixtureRoot({
      'src/features/system/main/status.ts': '',
      'src/preload/index.template.ts': '',
    });
    const plan = createVerificationPlan(
      ['src/features/system/main/status.ts', 'src/preload/index.template.ts'],
      { root, ctTests: [] },
    );
    const ids = plan.checks.map((check) => check.id);
    expect(ids).toContain('tsc-main');
    expect(ids).toContain('tsc-preload');
    expect(ids).not.toContain('tsc-renderer');
    expect(ids).not.toContain('vitest-ui-invariants');
  });

  it('provisions the gitignored main build config before the main type check only', () => {
    const root = fixtureRoot({ 'src/main/index.ts': '', 'src/lib/utils.ts': '' });
    const mainPlan = createVerificationPlan(['src/main/index.ts'], { root, ctTests: [] });
    const ids = mainPlan.checks.map((check) => check.id);
    expect(ids.indexOf('generate-build-config')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('generate-build-config')).toBeLessThan(ids.indexOf('tsc-main'));
    expect(mainPlan.checks.find((check) => check.id === 'generate-build-config')?.args).toEqual([
      'run',
      'generate:build-config',
      '--',
      '--if-missing',
    ]);

    const rendererPlan = createVerificationPlan(['src/lib/utils.ts'], { root, ctTests: [] });
    expect(rendererPlan.checks.map((check) => check.id)).not.toContain('generate-build-config');
  });

  // A load-sensitive Vitest timeout must not hide a real type error behind it: the
  // run stops at the first failure, and a Mobile-tab type error surfaced only after
  // three ~17-minute runs when the type checks ran last (cloudlands-fe#4115).
  it.each([
    ['a selective plan', ['src/lib/Widget.svelte', 'src/shared/protocol.ts'], ['ct-related']],
    [
      'a plan with integration, full CT and full Playwright lanes',
      [
        'src/lib/Widget.svelte',
        'src/shared/protocol.ts',
        'src/app.css',
        'playwright.config.ts',
        'tests/integration/example.test.ts',
      ],
      ['vitest-integration', 'ct-full', 'playwright-full'],
    ],
    ['the safe fallback', ['native/tool.bin'], ['vitest-full']],
  ])('runs every static type check before any test lane in %s', (_name, files, lanes) => {
    const root = fixtureRoot({
      'src/lib/Widget.svelte': '<button />',
      'src/lib/Widget.ct.spec.ts': "import Widget from './Widget.svelte';",
      'src/shared/protocol.ts': '',
      'src/app.css': '',
      'playwright.config.ts': '',
      'tests/integration/example.test.ts': '',
      'native/tool.bin': 'data',
    });
    const ids = createVerificationPlan(files, {
      root,
      ctTests: ['src/lib/Widget.ct.spec.ts'],
    }).checks.map((check) => check.id);
    const staticChecks = ['svelte-check', 'tsc-renderer', 'tsc-main', 'tsc-preload'];
    const isTestLane = (id: string) => /^(?:vitest|ct|playwright)-/.test(id);
    expect(ids).toEqual(expect.arrayContaining([...staticChecks, ...lanes]));
    const lastStatic = Math.max(...staticChecks.map((id) => ids.indexOf(id)));
    expect(lastStatic).toBeLessThan(ids.findIndex(isTestLane));
  });

  it('checks all process boundaries for shared source', () => {
    const root = fixtureRoot({ 'src/shared/protocol.ts': '' });
    const plan = createVerificationPlan(['src/shared/protocol.ts'], { root, ctTests: [] });
    const ids = plan.checks.map((check) => check.id);
    expect(ids).toEqual(expect.arrayContaining(['tsc-renderer', 'tsc-main', 'tsc-preload']));
  });

  describe('main-process build and runtime-dependency scan', () => {
    const mainBuildIds = ['build-main', 'verify-main-runtime-imports'];

    it.each([
      'src/main/index.ts',
      'src/features/file/main/print-file.ts',
      'src/store/main/state.ts',
      'src/shared/protocol.ts',
      'src/store/utils/store-guard-middleware.ts',
      'src/features/ipc/ipc-validation.ts',
      'src/features/mcp/server.ts',
      'src/features/acp-official/utils/helper.ts',
      'src/features/agent/agent-context.ipc.ts',
      'src/features/file/print.service.ts',
      'src/features/observability/event-storage.ts',
      'src/features/agent/error-handler.ts',
      'tsconfig.main.json',
      'package.json',
      'pnpm-lock.yaml',
      'scripts/fix-esm-imports.ts',
      'scripts/verify-main-runtime-imports.mjs',
      'scripts/generate-build-config.cjs',
    ])('schedules build:main before verify:main-runtime-imports for %s', (file) => {
      const root = fixtureRoot({ [file]: file.endsWith('.json') ? '{}' : '' });
      const plan = createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] });
      const ids = plan.checks.map((check) => check.id);
      const buildIndex = ids.indexOf('build-main');
      const verifyIndex = ids.indexOf('verify-main-runtime-imports');
      expect(buildIndex, file).toBeGreaterThan(-1);
      expect(verifyIndex, file).toBe(buildIndex + 1);
      expect(plan.checks[buildIndex]).toMatchObject({
        executable: 'pnpm',
        args: ['run', 'build:main'],
        lockKind: null,
      });
      expect(plan.checks[verifyIndex]).toMatchObject({
        executable: 'pnpm',
        args: ['run', 'verify:main-runtime-imports'],
        lockKind: null,
      });
      const tscMainIndex = ids.indexOf('tsc-main');
      if (tscMainIndex !== -1) expect(tscMainIndex, file).toBeLessThan(buildIndex);
      const firstTestLane = ids.findIndex((id) => /^(?:vitest|ct|playwright)-/.test(id));
      if (firstTestLane !== -1) expect(verifyIndex, file).toBeLessThan(firstTestLane);
    });

    it.each([
      'src/lib/example.ts',
      'src/lib/components/Button.svelte',
      'src/store/renderer/slice.ts',
      'src/features/file/browser/preview.ts',
      'src/features/file/file.client.ts',
      'src/features/file/file.store.svelte.ts',
      'src/features/agent/agent.service.ts',
      'src/preload/index.template.ts',
      'docs/guide.md',
    ])('skips main build and runtime-dependency scan for %s', (file) => {
      const root = fixtureRoot({ [file]: '' });
      const ids = createVerificationPlan([file], {
        root,
        ctTests: [],
        declaredSuites: [],
      }).checks.map((check) => check.id);
      for (const id of mainBuildIds) expect(ids, file).not.toContain(id);
    });

    it.each(['src/main/index.ts', 'src/shared/protocol.ts', 'package.json'])(
      'keeps --static skipping build-output checks for %s',
      (file) => {
        const root = fixtureRoot({ [file]: file.endsWith('.json') ? '{}' : '' });
        const ids = createVerificationPlan([file], {
          root,
          ctTests: [],
          declaredSuites: [],
          static: true,
        }).checks.map((check) => check.id);
        for (const id of mainBuildIds) expect(ids, file).not.toContain(id);
      },
    );

    it('fails affected execution when main-process code imports a devDependency and passes once moved to dependencies', async () => {
      const manifest = (dependencies: Record<string, string>) =>
        JSON.stringify({
          type: 'module',
          scripts: {
            'build:main': 'node scripts/fake-build-main.mjs',
            'verify:main-runtime-imports': 'node scripts/verify-main-runtime-imports.mjs',
          },
          dependencies,
          devDependencies: { 'dev-only-pkg': '1.0.0' },
        });
      const root = fixtureRoot({
        'src/main/index.ts': "import 'dev-only-pkg';\n",
        'package.json': manifest({ 'runtime-pkg': '1.0.0' }),
        'scripts/fake-build-main.mjs': [
          "import { copyFileSync, mkdirSync } from 'node:fs';",
          "mkdirSync('dist/main', { recursive: true });",
          "copyFileSync('src/main/index.ts', 'dist/main/index.js');",
        ].join('\n'),
      });
      symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
      copyFileSync(
        join(process.cwd(), 'scripts/verify-main-runtime-imports.mjs'),
        join(root, 'scripts/verify-main-runtime-imports.mjs'),
      );
      vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
      const options = {
        log() {},
        checkNode: () => ({ ok: true }),
        checkDeps: () => ({ ok: true }),
        ensureI18n: async () => ({ ok: true }),
        runPlan: (plan: ReturnType<typeof createVerificationPlan>, cwd: string) =>
          runVerificationPlan(
            {
              ...plan,
              checks: plan.checks.filter((check) => mainBuildIds.includes(check.id)),
            },
            cwd,
          ),
      };

      await expect(runCli(['src/main/index.ts'], root, options)).rejects.toThrow(
        /dev-only-pkg is not in package\.json dependencies/,
      );

      writeFileSync(
        join(root, 'package.json'),
        manifest({ 'runtime-pkg': '1.0.0', 'dev-only-pkg': '1.0.0' }),
      );
      await expect(runCli(['src/main/index.ts'], root, options)).resolves.toBe(0);
    });

    it('detects transitive runtime imports reached from src/main/index.ts and ignores type-only imports', () => {
      const root = fixtureRoot({
        'src/main/index.ts': "import './boot';\n",
        'src/main/boot.ts': [
          "import { log } from '$lib/utils/logger';",
          "import type { OnlyType } from '$lib/utils/only-type';",
          "export const connect = () => import('../features/cdp/cdp-connection');",
          'export type Keep = OnlyType;',
          'void log;',
        ].join('\n'),
        'src/lib/utils/logger.ts': 'export const log = () => {};\n',
        'src/lib/utils/only-type.ts': 'export type OnlyType = string;\n',
        'src/features/cdp/cdp-connection.ts': 'export const open = () => {};\n',
        'src/lib/utils/renderer-only.ts': 'export const ui = 1;\n',
      });
      const ids = (file: string) =>
        createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] }).checks.map(
          (check) => check.id,
        );

      for (const file of ['src/lib/utils/logger.ts', 'src/features/cdp/cdp-connection.ts']) {
        expect(ids(file), file).toEqual(
          expect.arrayContaining(['tsc-renderer', 'tsc-main', ...mainBuildIds]),
        );
      }

      // A deleted module that src/main/index.ts still imports must still trigger the main checks.
      rmSync(join(root, 'src/lib/utils/logger.ts'));
      expect(ids('src/lib/utils/logger.ts')).toEqual(
        expect.arrayContaining(['tsc-main', ...mainBuildIds]),
      );

      for (const file of ['src/lib/utils/only-type.ts', 'src/lib/utils/renderer-only.ts']) {
        for (const id of mainBuildIds) expect(ids(file), file).not.toContain(id);
      }
    });

    it.each([
      'src/features/deeplink/deep-link-handler.ts',
      'src/features/cdp/cdp-connection.ts',
      'src/features/export/content-renderer.ts',
      'src/lib/utils/marked-strikethrough.ts',
      'src/lib/utils/logger.ts',
    ])('catches real transitive main-runtime module %s in the repository', (file) => {
      const ids = createVerificationPlan([file], {
        root: process.cwd(),
        ctTests: [],
        declaredSuites: [],
      }).checks.map((check) => check.id);
      expect(ids, file).toEqual(expect.arrayContaining(mainBuildIds));
    });

    it('covers every non-declaration include pattern in tsconfig.main.json', () => {
      const configPath = join(process.cwd(), 'tsconfig.main.json');
      const parsed = ts.parseConfigFileTextToJson(configPath, readFileSync(configPath, 'utf8'));
      expect(parsed.error).toBeUndefined();
      const includes: string[] = parsed.config.include ?? [];
      for (const pattern of includes) {
        if (pattern.startsWith('!') || pattern.endsWith('.d.ts')) continue;
        const sample = pattern
          .replaceAll('**/', 'nested/')
          .replace(/\/\*(\/|$)/g, '/example$1')
          .replace(/\*((?:\.[a-z]+)+)$/i, 'sample$1');
        const root = fixtureRoot({ [sample]: '' });
        const ids = createVerificationPlan([sample], {
          root,
          ctTests: [],
          declaredSuites: [],
        }).checks.map((check) => check.id);
        expect(ids, `${pattern} -> ${sample}`).toEqual(expect.arrayContaining(mainBuildIds));
      }
    });

    it('skips verify-main-runtime-imports under --keep-going when build-main fails and reruns both on --resume', async () => {
      const root = gitRepository();
      const plan = createVerificationPlan(['src/main/index.ts'], {
        root: fixtureRoot({ 'src/main/index.ts': '' }),
        ctTests: [],
        declaredSuites: [],
      });
      const buildMain = plan.checks.find((check) => check.id === 'build-main')!;
      const verifyMain = plan.checks.find((check) => check.id === 'verify-main-runtime-imports')!;
      expect(verifyMain.requiresChecks).toEqual(['build-main']);

      const subset = {
        files: ['src/main/index.ts'],
        prerequisites: [],
        checks: [buildMain, verifyMain, testCheck('after', null)],
        fallbackReasons: [],
      };
      const sourceFiles = { 'src/main/index.ts': 'hash-1' };
      const fixedIdentities = {
        source: { digest: digest(sourceFiles), files: sourceFiles },
        configuration: { digest: 'config-1', parts: {} },
        commands: [],
        selections: [],
      };

      const firstRan: string[] = [];
      const firstLines: string[] = [];
      await expect(
        runVerificationPlan(subset, root, {
          keepGoing: true,
          record: true,
          identities: () => fixedIdentities,
          sourceIdentity: () => fixedIdentities.source,
          log: (line: string) => firstLines.push(line),
          runCheck: async (check: { id: string; label: string }) => {
            firstRan.push(check.id);
            if (check.id === 'build-main') {
              throw Object.assign(new Error(`${check.label} failed with exit code 1`), {
                exitCode: 1,
              });
            }
          },
        }),
      ).rejects.toThrow(/1 of 2 check\(s\) failed/);

      expect(firstRan).toEqual(['build-main', 'after']);
      expect(firstLines.some((line) => line.includes('skipped (build-main failed'))).toBe(true);

      const firstRecord = firstLines.find((line) => line.startsWith('verify:changed: record: '))!;
      const firstCoverage = JSON.parse(
        readFileSync(
          join(root, firstRecord.slice('verify:changed: record: '.length), 'coverage.json'),
          'utf8',
        ),
      );
      expect(firstCoverage.complete).toBe(false);
      expect(
        Object.fromEntries(
          firstCoverage.checks.map((entry: { id: string; status: string }) => [
            entry.id,
            entry.status,
          ]),
        ),
      ).toEqual({
        'build-main': 'failed',
        'verify-main-runtime-imports': 'unfinished',
        after: 'executed-passed',
      });

      const secondRan: string[] = [];
      const secondLines: string[] = [];
      await runVerificationPlan(subset, root, {
        resume: true,
        record: true,
        identities: () => fixedIdentities,
        sourceIdentity: () => fixedIdentities.source,
        log: (line: string) => secondLines.push(line),
        runCheck: async (check: { id: string }) => {
          secondRan.push(check.id);
        },
      });
      expect(secondRan).toEqual(['build-main', 'verify-main-runtime-imports']);
      const secondRecord = secondLines.find((line) => line.startsWith('verify:changed: record: '))!;
      const secondCoverage = JSON.parse(
        readFileSync(
          join(root, secondRecord.slice('verify:changed: record: '.length), 'coverage.json'),
          'utf8',
        ),
      );
      expect(secondCoverage.complete).toBe(true);
    });
  });

  it('uses the conservative suite for an unknown high-risk change', () => {
    const root = fixtureRoot({ 'native/tool.bin': 'data' });
    const plan = createVerificationPlan(['native/tool.bin'], { root, ctTests: [] });
    expect(plan.fallbackReasons).toEqual(['native/tool.bin']);
    expect(plan.checks.map((check) => check.id)).toEqual([
      'architecture',
      'svelte-check',
      'tsc-renderer',
      'generate-build-config',
      'tsc-main',
      'generate-ipc-channels',
      'tsc-preload',
      'build-main',
      'verify-main-runtime-imports',
      'vitest-full',
    ]);
    expect(plan.checks.find((check) => check.id === 'vitest-full')?.lockKind).toBe('vitest-full');
    expect(plan.checks.find((check) => check.id === 'vitest-full')?.args).toEqual([
      'exec',
      'vitest',
      'run',
      '--config',
      'vitest.config.ts',
      '--maxWorkers=1',
    ]);
    expect(plan.checks.find((check) => check.id === 'svelte-check')?.lockKind).toBeNull();
    expect(plan.checks.find((check) => check.id === 'tsc-renderer')?.lockKind).toBeNull();
    expect(plan.checks.find((check) => check.id === 'generate-build-config')?.args).toEqual([
      'run',
      'generate:build-config',
      '--',
      '--if-missing',
    ]);
  });

  it('runs changed integration tests with their own Vitest config', () => {
    const root = fixtureRoot({ 'tests/integration/example.test.ts': '' });
    const plan = createVerificationPlan(['tests/integration/example.test.ts'], {
      root,
      ctTests: [],
    });
    expect(plan.checks.find((check) => check.id === 'vitest-integration')?.args).toContain(
      'tests/integration/vitest.integration.config.ts',
    );
  });

  it('classifies test paths by the runner that owns them', () => {
    expect(testRunner('test/splash-loader.spec.ts')).toBe('playwright');
    expect(testRunner('test/nested/geometry.spec.ts')).toBe('playwright');
    // playwright.config.ts `testIgnore` names (playwright/root-spec-pattern.mjs) run
    // only through playwright.manual.config.ts, so they are not the Playwright lane.
    expect(testRunner('test/current-main-baseline.spec.ts')).toBe('manual');
    expect(testRunner('test/catalog-manual-review.capture.spec.ts')).toBe('manual');
    expect(testRunner('test/electron-browser-lifetime.spec.ts')).toBe('manual');
    expect(testRunner('test/nested/electron-browser-lifetime.spec.ts')).toBe('manual');
    // Playwright matches testMatch with nocase + dot, so these are root specs too.
    expect(testRunner('test/Foo.SPEC.ts')).toBe('playwright');
    expect(testRunner('test/.hidden/x.spec.ts')).toBe('playwright');
    expect(testRunner('test/actions-status-visual.spec.ts')).toBe('playwright');
    expect(testRunner('test/added.visual.spec.ts')).toBe('playwright');
    expect(testRunner('test/added.ct.spec.ts')).toBe('playwright');
    expect(testRunner('test/helpers.test.ts')).toBe('manual');
    expect(testRunner('src/lib/components/ui/card/operate-patterns.visual.spec.ts')).toBe('manual');
    expect(testRunner('src/lib/components/ui/card/operate-patterns.visual.spec.tsx')).toBe(
      'vitest',
    );
    expect(testRunner('scripts/probe.ct.spec.ts')).toBe('manual');
    expect(testRunner('tests/remote-env/remote-env.test.ts')).toBe('manual');
    expect(testRunner('tests/integration/example.test.ts')).toBe('integration');
    expect(testRunner('tests/integration/example.spec.ts')).toBe('manual');
    expect(testRunner('tests/unit/edge-cases.test.ts')).toBe('vitest');
    expect(testRunner('src/test/factories/__tests__/workspace.factory.test.ts')).toBe('vitest');
    expect(testRunner('src/lib/__tests__/button.ct.spec.ts')).toBe('ct');
    // Playwright matches testMatch with nocase + dot, so these are CT specs too.
    expect(testRunner('src/.fixtures/button.ct.spec.ts')).toBe('ct');
    expect(testRunner('src/.hidden.ct.spec.ts')).toBe('ct');
    expect(testRunner('src/button.CT.spec.ts')).toBe('ct');
    expect(testRunner('src/button.CT.SPEC.TS')).toBe('ct');
    // Only the files playwright-ct.config.ts discovers (`**/*.ct.spec.ts`) are
    // CT; vitest.config.ts excludes just that pattern, so a `.ct.test.ts` under
    // `src/` is a Vitest suite, not a CT one.
    expect(testRunner('src/x/y.ct.test.ts')).toBe('vitest');
    expect(testRunner('src/x/y.ct.spec.tsx')).toBe('vitest');
    expect(testRunner('scripts/verify-changed.test.ts')).toBe('vitest');
    expect(testRunner('src/lib/example.ts')).toBeNull();
  });

  it('routes an added browser spec to Playwright instead of Vitest', () => {
    const root = fixtureRoot({ 'test/splash-loader.spec.ts': '' });
    const plan = createVerificationPlan(['test/splash-loader.spec.ts'], { root, ctTests: [] });
    const ids = plan.checks.map((check) => check.id);
    expect(ids).toContain('playwright-direct');
    expect(ids).not.toContain('vitest-direct');
    expect(plan.checks.find((check) => check.id === 'playwright-direct')?.args).toEqual([
      'exec',
      'playwright',
      'test',
      '--retries=2',
      'test/splash-loader.spec.ts',
    ]);
  });

  // A failing local run once sat ~2 h on "Serving HTML report ... Press Ctrl+C
  // to quit" (cloudlands-fe#3392): every Playwright stage must be
  // non-interactive and retry like CI.
  it.each([
    ['playwright-direct', ['test/splash-loader.spec.ts']],
    ['playwright-full', ['playwright.config.ts']],
    ['ct-related', ['src/lib/Widget.ct.spec.ts']],
    ['ct-full', ['playwright-ct.config.ts']],
  ])('runs %s non-interactively with CI-style retries', (checkId, files) => {
    const root = fixtureRoot(Object.fromEntries(files.map((file) => [file, ''])));
    const plan = createVerificationPlan(files, { root, ctTests: [] });
    const check = plan.checks.find((candidate) => candidate.id === checkId);
    expect(check, plan.checks.map((candidate) => candidate.id).join(', ')).toBeDefined();
    expect(check?.env).toEqual({ PLAYWRIGHT_HTML_OPEN: 'never' });
    expect(check?.args).toContain('--retries=2');
  });

  it('gives the spawned check its own env over the caller environment', () => {
    const check = { env: { PLAYWRIGHT_HTML_OPEN: 'never' } };
    expect(
      checkEnvironment(check, { heldLock: 'ct-3100', baseEnv: { PLAYWRIGHT_HTML_OPEN: 'always' } }),
    ).toEqual({
      PLAYWRIGHT_HTML_OPEN: 'never',
      GIT_TERMINAL_PROMPT: '0',
      [HELD_LOCK_ENV]: 'ct-3100',
    });
    expect(checkEnvironment({}, { baseEnv: { KEEP: '1' } })).toEqual({
      KEEP: '1',
      GIT_TERMINAL_PROMPT: '0',
    });
  });

  it('assigns the 8192 MB default heap floor only to tsc-renderer in normal and static plans', () => {
    const root = fixtureRoot({
      'src/shared/protocol.ts': '',
      'src/lib/Widget.svelte': '<p />',
    });
    for (const isStatic of [false, true]) {
      const plan = createVerificationPlan(['src/shared/protocol.ts', 'src/lib/Widget.svelte'], {
        root,
        ctTests: [],
        static: isStatic,
      });
      const byId = new Map(plan.checks.map((check) => [check.id, check]));
      expect(byId.get('tsc-renderer')?.defaultHeapMb).toBe(RENDERER_TSC_HEAP_MB);
      expect(byId.get('tsc-main')?.defaultHeapMb).toBeUndefined();
      expect(byId.get('tsc-preload')?.defaultHeapMb).toBeUndefined();
      expect(byId.get('svelte-check')?.defaultHeapMb).toBeUndefined();
    }
  });

  it('applies the renderer tsc heap floor when NODE_OPTIONS has no heap flag and preserves unrelated options', () => {
    const root = fixtureRoot({ 'src/lib/app.ts': '' });
    const plan = createVerificationPlan(['src/lib/app.ts'], { root, ctTests: [] });
    const tscRenderer = plan.checks.find((check) => check.id === 'tsc-renderer');
    expect(tscRenderer).toBeDefined();

    expect(checkEnvironment(tscRenderer, { baseEnv: {} }).NODE_OPTIONS).toBe(
      `--max-old-space-size=${RENDERER_TSC_HEAP_MB}`,
    );
    expect(checkEnvironment(tscRenderer, { baseEnv: { NODE_OPTIONS: '   ' } }).NODE_OPTIONS).toBe(
      `--max-old-space-size=${RENDERER_TSC_HEAP_MB}`,
    );
    expect(
      checkEnvironment(tscRenderer, {
        baseEnv: { NODE_OPTIONS: '--require "/tmp/preload with spaces.cjs"' },
      }).NODE_OPTIONS,
    ).toBe(`--require "/tmp/preload with spaces.cjs" --max-old-space-size=${RENDERER_TSC_HEAP_MB}`);
  });

  it.each([
    '--max-old-space-size=4096',
    '--max-old-space-size=12288',
    '--max_old_space_size=2048',
    '"--max-old-space-size=2048"',
    '--max-old-space-size-percentage=25',
    '"--max-old-space-size-percentage" "25"',
    '--require "/tmp/preload with spaces.cjs" --max-old-space-size=2048',
    '--max-old-space-size=invalid',
    '--max-old-space-size 192',
  ])('preserves an explicit caller heap flag for tsc-renderer: %s', (nodeOptions) => {
    const root = fixtureRoot({ 'src/lib/app.ts': '' });
    const plan = createVerificationPlan(['src/lib/app.ts'], { root, ctTests: [] });
    const tscRenderer = plan.checks.find((check) => check.id === 'tsc-renderer');
    expect(tscRenderer).toBeDefined();
    expect(
      checkEnvironment(tscRenderer, { baseEnv: { NODE_OPTIONS: nodeOptions } }).NODE_OPTIONS,
    ).toBe(nodeOptions);
  });

  it('never serves the root Playwright HTML report', async () => {
    const { default: config } = await import('../playwright.config');
    const reporters = Array.isArray(config.reporter) ? config.reporter : [[config.reporter]];
    const html = reporters.find(([name]) => name === 'html');
    expect(html, 'the html report is still written for CI artifacts').toBeDefined();
    expect(html?.[1]).toMatchObject({ open: 'never' });
  });

  it('does not hand a browser-owned CT-shaped spec to the component test runner', () => {
    const root = fixtureRoot({
      'test/added.ct.spec.ts': '',
      'src/lib/components/__tests__/button.ct.spec.ts': '',
    });
    const browser = createVerificationPlan(['test/added.ct.spec.ts'], { root, ctTests: [] });
    expect(browser.checks.map((check) => check.id)).toContain('playwright-direct');
    expect(browser.checks.map((check) => check.id)).not.toContain('ct-related');

    const component = createVerificationPlan(['src/lib/components/__tests__/button.ct.spec.ts'], {
      root,
      ctTests: [],
    });
    expect(component.checks.find((check) => check.id === 'ct-related')?.args).toContain(
      'src/lib/components/__tests__/button.ct.spec.ts',
    );
    expect(component.checks.map((check) => check.id)).not.toContain('playwright-direct');
  });

  it('plans a Playwright command whose filter selects only the changed spec', () => {
    const spec = 'test/actions-status-visual.spec.ts';
    const plan = createVerificationPlan([spec], { root: process.cwd(), ctTests: [] });
    const args = plan.checks.find((check) => check.id === 'playwright-direct')?.args ?? [];
    expect(args.slice(0, 2)).toEqual(['exec', 'playwright']);
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
    const output = execFileSync(
      process.execPath,
      [cli, ...args.slice(2), '--list', '--reporter=list'],
      { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const listed = output.split('\n').filter((line) => /\.spec\.ts:\d+:\d+/.test(line));
    expect(listed.length).toBeGreaterThan(0);
    for (const line of listed) expect(line).toContain('actions-status-visual.spec.ts:');
    expect(output).toMatch(/Total: \d+ tests? in 1 file/);
  });

  it('never passes a deleted unit test as a test path but keeps its directory covered', () => {
    const root = fixtureRoot({ 'src/lib/__tests__/sibling.test.ts': '' });
    const plan = createVerificationPlan(['src/lib/__tests__/removed.test.ts'], {
      root,
      ctTests: [],
    });
    const direct = plan.checks.find((check) => check.id === 'vitest-direct');
    expect(direct?.args).not.toContain('src/lib/__tests__/removed.test.ts');
    expect(direct?.args).toContain('src/lib/__tests__');
    for (const check of plan.checks) {
      expect(check.args).not.toContain('src/lib/__tests__/removed.test.ts');
    }
  });

  it('drops a deleted unit test whose directory is gone without running anything for it', () => {
    const root = fixtureRoot({ 'src/other.ts': '' });
    const plan = createVerificationPlan(['src/gone/__tests__/removed.test.ts'], {
      root,
      ctTests: [],
    });
    expect(plan.checks.map((check) => check.id)).not.toContain('vitest-direct');
    expect(plan.checks.map((check) => check.id)).toContain('tsc-renderer');
  });

  it('drops a deleted unit test whose surviving directory has no runnable unit tests', () => {
    const root = fixtureRoot({
      'src/lib/debug/__tests__/fixtures/sample.json': '{}',
      'src/lib/debug/__tests__/helpers.ts': 'export const helper = 1;',
      'src/lib/debug/__tests__/Widget.ct.spec.ts': '',
      'src/lib/debug/__tests__/harness.visual.spec.ts': '',
    });
    const plan = createVerificationPlan(['src/lib/debug/__tests__/removed.test.ts'], {
      root,
      ctTests: [],
    });
    expect(plan.checks.map((check) => check.id)).not.toContain('vitest-direct');
    for (const check of plan.checks) expect(check.args).not.toContain('src/lib/debug/__tests__');
  });

  it('reads the Vitest exclude list from the repository config', () => {
    const patterns = vitestExcludePatterns(process.cwd());
    expect(patterns).toEqual(
      expect.arrayContaining(['**/build/**', '**/dist/**', 'test/**', '**/*.ct.spec.ts']),
    );
    for (const pattern of patterns) expect(pattern).not.toMatch(/\/\/|\s/);
  });

  it('ignores survivors that Vitest excludes when deciding a deletion fallback', () => {
    const test = "import { test } from 'vitest';\ntest('kept', () => {});\n";
    const root = fixtureRoot({
      'vitest.config.ts': [
        'export default {',
        '  test: {',
        '    exclude: [',
        "      '**/node_modules/**',",
        "      '**/build/**', // build output",
        "      '**/dist/**',",
        "      '**/example/quarantined.test.ts',",
        '    ],',
        '  },',
        '};',
        '',
      ].join('\n'),
      'src/example/build/keep.test.ts': test,
      'src/example/dist/keep.test.ts': test,
      'src/example/quarantined.test.ts': test,
    });
    const deleted = 'src/example/removed.test.ts';

    expect(vitestList(root, 'src/example')).toEqual([]);
    const excludedOnly = createVerificationPlan([deleted], { root, ctTests: [] });
    expect(excludedOnly.checks.map((check) => check.id)).not.toContain('vitest-direct');

    writeFileSync(join(root, 'src/example/live.test.ts'), test);
    expect(vitestList(root, 'src/example')).toEqual(['src/example/live.test.ts > kept']);
    const withSurvivor = createVerificationPlan([deleted], { root, ctTests: [] });
    expect(withSurvivor.checks.find((check) => check.id === 'vitest-direct')?.args).toContain(
      'src/example',
    );
  });

  it('treats a deleted test directory with glob characters in its name literally', () => {
    const test = "import { test } from 'vitest';\ntest('kept', () => {});\n";
    const directory = 'src/routes/(app)/workspace/[id]';
    const root = fixtureRoot({
      'vitest.config.ts': "export default { test: { exclude: ['**/node_modules/**'] } };\n",
      [`${directory}/keep.test.ts`]: test,
    });

    expect(vitestList(root, directory)).toEqual([`${directory}/keep.test.ts > kept`]);
    const plan = createVerificationPlan([`${directory}/removed.test.ts`], { root, ctTests: [] });
    expect(plan.checks.find((check) => check.id === 'vitest-direct')?.args).toContain(directory);
  });

  it('keeps a deleted unit test directory when a nested runnable unit test survives', () => {
    const root = fixtureRoot({ 'src/lib/debug/__tests__/nested/keep.test.ts': '' });
    const plan = createVerificationPlan(['src/lib/debug/__tests__/removed.test.ts'], {
      root,
      ctTests: [],
    });
    expect(plan.checks.find((check) => check.id === 'vitest-direct')?.args).toContain(
      'src/lib/debug/__tests__',
    );
  });

  it('drops deleted component, integration, and browser specs from runnable lists', () => {
    const root = fixtureRoot({ 'src/lib/Button.svelte': '<button />' });
    const files = [
      'src/lib/__tests__/removed.ct.spec.ts',
      'tests/integration/removed.test.ts',
      'test/removed.spec.ts',
    ];
    const plan = createVerificationPlan(files, {
      root,
      ctTests: ['src/lib/__tests__/removed.ct.spec.ts'],
      readText: () => '',
    });
    const ids = plan.checks.map((check) => check.id);
    expect(ids).not.toContain('ct-related');
    expect(ids).not.toContain('vitest-integration');
    expect(ids).not.toContain('playwright-direct');
    for (const check of plan.checks) {
      for (const file of files) expect(check.args).not.toContain(file);
    }
  });

  it('plans the issue scenario: modified source, deleted unit test, added browser spec', () => {
    const root = fixtureRoot({
      'src/app.html': '<html></html>',
      'src/lib/splash/splash-loader.ts': 'export const ready = true;',
      'src/lib/splash/__tests__/other.test.ts': '',
      'test/splash-loader.spec.ts': '',
    });
    const files = [
      'src/app.html',
      'src/lib/splash/splash-loader.ts',
      'src/lib/splash/__tests__/splash-loader.test.ts',
      'test/splash-loader.spec.ts',
    ];
    const plan = createVerificationPlan(files, { root, ctTests: [] });
    const byId = Object.fromEntries(plan.checks.map((check) => [check.id, check]));

    expect(byId['playwright-direct']?.args).toEqual([
      'exec',
      'playwright',
      'test',
      '--retries=2',
      'test/splash-loader.spec.ts',
    ]);
    expect(byId['vitest-direct']?.args).toEqual([
      'exec',
      'vitest',
      'run',
      '--config',
      'vitest.config.ts',
      'src/lib/splash/__tests__',
    ]);
    expect(byId['vitest-related']?.args).toContain('src/lib/splash/splash-loader.ts');
    expect(plan.fallbackReasons).toEqual([]);

    const lines: string[] = [];
    printPlan(plan, true, (line: string) => lines.push(line));
    const commandLines = lines.filter(
      (line) => line.startsWith('  - ') && /: (?:[A-Z_]+=\S+ )*pnpm /.test(line),
    );
    expect(
      commandLines.some(
        (line) =>
          line.includes(': PLAYWRIGHT_HTML_OPEN=never pnpm exec playwright test --retries=2') &&
          line.includes('test/splash-loader.spec.ts'),
      ),
    ).toBe(true);
    for (const line of commandLines) {
      expect(line).not.toContain('src/lib/splash/__tests__/splash-loader.test.ts');
      expect(line.includes('vitest') && line.includes('test/splash-loader.spec.ts')).toBe(false);
    }
  });

  it('feeds playwright/ sources to vitest related so their colocated suites run', () => {
    const root = fixtureRoot({
      'playwright/ct-spec-pattern.mjs': 'export const CT_TEST_DIR = "src";',
      'playwright/ct-spec-pattern.test.ts': "import './ct-spec-pattern.mjs';",
    });
    const plan = createVerificationPlan(['playwright/ct-spec-pattern.mjs'], { root, ctTests: [] });
    const related = plan.checks.find((check) => check.id === 'vitest-related');
    expect(related?.args).toContain('playwright/ct-spec-pattern.mjs');
  });

  it.each([
    ['a shared test helper', 'tests/helpers/contrast.ts'],
    ['a nested test helper', 'tests/member-controls/harness.ts'],
    ['a lint rule', 'eslint-rules/no-example.js'],
    ['a lint rule library', 'eslint-rules/lib/scope.js'],
  ])('feeds %s to vitest related so the suites importing it run', (_name, file) => {
    const root = fixtureRoot({ [file]: 'export const value = 1;' });
    const plan = createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] });
    const related = plan.checks.find((check) => check.id === 'vitest-related');
    expect(related?.args.slice(-1)).toEqual([file]);
    expect(plan.checks.map((check) => check.id)).not.toContain('vitest-full');
    expect(plan.fallbackReasons).toEqual([]);
  });

  it('keeps tests, integration helpers and data files out of the related lane', () => {
    const files = [
      'tests/unit/example.test.ts',
      'eslint-rules/no-example.test.js',
      'tests/integration/helpers/server.ts',
      'eslint-rules/baselines/no-example.json',
    ];
    const root = fixtureRoot(Object.fromEntries(files.map((file) => [file, ''])));
    const plan = createVerificationPlan(files, { root, ctTests: [], declaredSuites: [] });
    expect(plan.checks.map((check) => check.id)).not.toContain('vitest-related');
  });

  it('runs the whole Playwright browser suite when its config changes', () => {
    const root = fixtureRoot({ 'playwright.config.ts': '', 'test/a.spec.ts': '' });
    const plan = createVerificationPlan(['playwright.config.ts', 'test/a.spec.ts'], {
      root,
      ctTests: [],
    });
    const ids = plan.checks.map((check) => check.id);
    expect(ids).toContain('playwright-full');
    expect(ids).not.toContain('playwright-direct');
    expect(plan.fallbackReasons).toEqual([]);
  });

  // playwright.config.ts reads testDir/testMatch/testIgnore from these modules, so
  // a change there can reroute root discovery the same way a config edit does.
  it.each(['playwright/root-spec-pattern.mjs', 'playwright/ct-spec-pattern.mjs'])(
    'runs the whole Playwright browser suite when %s changes',
    (module) => {
      const root = fixtureRoot({ [module]: 'export const ROOT_TEST_DIR = "test";' });
      const plan = createVerificationPlan([module], { root, ctTests: [] });
      const ids = plan.checks.map((check) => check.id);
      expect(ids).toContain('playwright-full');
      expect(plan.fallbackReasons).toEqual([]);
    },
  );

  it('does not run the whole Playwright browser suite for other playwright/ sources', () => {
    const root = fixtureRoot({ 'playwright/ct-port.ts': 'export const CT_PORT = 3100;' });
    const plan = createVerificationPlan(['playwright/ct-port.ts'], { root, ctTests: [] });
    expect(plan.checks.map((check) => check.id)).not.toContain('playwright-full');
  });
});

describe('empty change set guard', () => {
  function capture() {
    const lines: string[] = [];
    return { lines, options: { log: (line: string) => lines.push(line) } };
  }

  const UNRESOLVED =
    "verify:changed: nothing to verify — the worktree is clean; cannot compare HEAD with origin/main, pass --base <ref> to verify this branch's commits";
  const NOT_AHEAD =
    'verify:changed: nothing to verify — the worktree is clean and HEAD is not ahead of origin/main';

  async function expectNothingToVerify(root: string, message: string) {
    for (const argv of [[], ['--dry-run']]) {
      const { lines, options } = capture();
      expect(await runCli(argv, root, options), argv.join(' ')).toBe(2);
      expect(lines).toEqual([message]);
    }
  }

  it('exits 2 with the --base hint when a clean worktree has no origin/main ref', async () => {
    await expectNothingToVerify(gitRepository(), UNRESOLVED);
  });

  it('exits 2 without a --base hint when a clean worktree is not ahead of origin/main', async () => {
    const root = gitRepository();
    trackOriginMain(root);
    await expectNothingToVerify(root, NOT_AHEAD);

    branchWithCommit(root);
    trackOriginMain(root, 'refs/heads/feature');
    await expectNothingToVerify(root, NOT_AHEAD);
  });

  it('exits 2 without throwing when a clean branch is ahead but origin/main is missing', async () => {
    const root = gitRepository();
    branchWithCommit(root);
    await expectNothingToVerify(root, UNRESOLVED);
  });

  it('defaults to origin/main as the base on a clean branch that is ahead of it', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    trackOriginMain(root);
    for (const argv of [[], ['--dry-run']]) {
      const { lines, options } = capture();
      const planned: string[][] = [];
      const gates = {
        checkNode: () => ({ ok: true, reason: null }),
        checkDeps: () => ({ ok: true, reason: null }),
        ensureI18n: async () => ({ ok: true, reason: null }),
        runPlan: async (plan: { files: string[] }) => {
          planned.push(plan.files);
        },
      };
      expect(await runCli(argv, root, { ...options, ...gates }), argv.join(' ')).toBe(0);
      expect(lines[0]).toBe(
        'verify:changed: worktree clean; verifying commits since merge-base with origin/main',
      );
      expect(lines).toContain(`  - ${committed}`);
      expect(lines.some((line) => /verify:changed: [1-9][0-9]* check\(s\)/.test(line))).toBe(true);
      expect(lines.some((line) => line.includes('nothing to verify'))).toBe(false);
      expect(planned).toEqual(argv.includes('--dry-run') ? [] : [[committed]]);
    }
  });

  // cloudlands-fe#4431: a dirty tree used to hide the branch's committed files.
  it('adds the committed branch diff to uncommitted changes when HEAD is ahead', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    trackOriginMain(root);
    writeFileSync(join(root, 'src/base.ts'), 'edited');
    writeFileSync(join(root, 'src/untracked.ts'), '');
    for (const argv of [[], ['--dry-run']]) {
      const { lines, options } = capture();
      const planned: string[][] = [];
      const gates = {
        checkNode: () => ({ ok: true, reason: null }),
        checkDeps: () => ({ ok: true, reason: null }),
        ensureI18n: async () => ({ ok: true, reason: null }),
        runPlan: async (plan: { files: string[] }) => {
          planned.push(plan.files);
        },
      };
      expect(await runCli(argv, root, { ...options, ...gates }), argv.join(' ')).toBe(0);
      expect(lines[0]).toBe(
        'verify:changed: verifying uncommitted changes plus commits since merge-base with origin/main',
      );
      expect(lines.some((line) => line.includes('worktree clean'))).toBe(false);
      for (const file of [committed, 'src/base.ts', 'src/untracked.ts'])
        expect(lines).toContain(`  - ${file}`);
      expect(planned).toEqual(
        argv.includes('--dry-run') ? [] : [[committed, 'src/base.ts', 'src/untracked.ts'].sort()],
      );
    }
  });

  it('verifies only uncommitted changes when HEAD is not ahead of origin/main', async () => {
    const root = gitRepository();
    trackOriginMain(root);
    writeFileSync(join(root, 'src/untracked.ts'), '');
    const { lines, options } = capture();
    expect(await runCli(['--dry-run'], root, options)).toBe(0);
    expect(lines[0]).toBe(
      'verify:changed: verifying uncommitted changes only; HEAD is not ahead of origin/main',
    );
    expect(lines).toContain('  - src/untracked.ts');
  });

  it('verifies only uncommitted changes and says why when HEAD cannot be compared', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    writeFileSync(join(root, 'src/untracked.ts'), '');
    const { lines, options } = capture();
    expect(await runCli(['--dry-run'], root, options)).toBe(0);
    expect(lines[0]).toBe(
      'verify:changed: verifying uncommitted changes only; cannot compare HEAD with origin/main, pass --base <ref> to include commits',
    );
    expect(lines).toContain('  - src/untracked.ts');
    expect(lines).not.toContain(`  - ${committed}`);
  });

  it('reports the explicit --base mode', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    writeFileSync(join(root, 'src/untracked.ts'), '');
    const { lines, options } = capture();
    expect(await runCli(['--dry-run', '--base', 'main'], root, options)).toBe(0);
    expect(lines[0]).toBe(
      'verify:changed: verifying uncommitted changes plus commits since merge-base with main',
    );
    expect(lines).toContain(`  - ${committed}`);
    expect(lines).toContain('  - src/untracked.ts');
  });

  it('rejects an explicit --base that cannot be resolved', async () => {
    const root = gitRepository();
    writeFileSync(join(root, 'src/untracked.ts'), '');
    const { options } = capture();
    await expect(runCli(['--dry-run', '--base', 'no-such-ref'], root, options)).rejects.toThrow(
      /cannot resolve --base no-such-ref/,
    );
  });

  it('reports explicit paths without reading git', async () => {
    const root = gitRepository();
    const { lines, options } = capture();
    expect(await runCli(['--dry-run', 'src/base.ts'], root, options)).toBe(0);
    expect(lines[0]).toBe('verify:changed: verifying the given paths');
  });

  it('omits the hint when --base was already supplied', async () => {
    const root = gitRepository();
    const { lines, options } = capture();
    expect(await runCli(['--base', 'main'], root, options)).toBe(2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('nothing to verify');
    expect(lines[0]).toContain('no files changed relative to the merge-base with main');
    expect(lines[0]).not.toContain('pass --base');
  });

  it('plans the committed files of a branch against --base', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    const { lines, options } = capture();
    expect(await runCli(['--dry-run', '--base', 'main'], root, options)).toBe(0);
    expect(lines).toContain(`  - ${committed}`);
    expect(lines.some((line) => /verify:changed: [1-9][0-9]* check\(s\)/.test(line))).toBe(true);
  });

  it('keeps explicit-path runs on the plain exit path', async () => {
    const root = gitRepository();
    const { options } = capture();
    expect(await runCli(['--dry-run', 'src/missing.ts'], root, options)).toBe(0);
  });
});

describe('dependency freshness gate', () => {
  type StepResult = { ok: boolean; reason: string | null };
  const PASSING = { ok: true, reason: null };
  function cliOptions(
    depsResult: StepResult,
    i18nResult: StepResult = PASSING,
    nodeResult: StepResult = PASSING,
  ) {
    const calls: string[] = [];
    return {
      calls,
      options: {
        log() {},
        checkNode({ root }: { root: string }) {
          calls.push(`checkNode:${root}`);
          return nodeResult;
        },
        checkDeps() {
          calls.push('checkDeps');
          return depsResult;
        },
        async ensureI18n(root: string) {
          calls.push(`ensureI18n:${root}`);
          return i18nResult;
        },
        async runPlan() {
          calls.push('runPlan');
        },
      },
    };
  }

  it('checks Node, then the install, then the i18n bundle, before running a plan', async () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const reason = 'node_modules is out of sync';
    const stale = cliOptions({ ok: false, reason });
    await expect(runCli(['src/lib/example.ts'], root, stale.options)).rejects.toThrow(reason);
    expect(stale.calls).toEqual([`checkNode:${root}`, 'checkDeps']);

    const fresh = cliOptions({ ok: true, reason: null });
    await runCli(['src/lib/example.ts'], root, fresh.options);
    expect(fresh.calls).toEqual([
      `checkNode:${root}`,
      'checkDeps',
      `ensureI18n:${root}`,
      'runPlan',
    ]);
  });

  it('always records the attempt and passes --resume through to the plan runner', async () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const received: Array<Record<string, unknown>> = [];
    const { options } = cliOptions(PASSING);
    const runPlan = async (_plan: unknown, _root: string, planOptions: Record<string, unknown>) => {
      received.push(planOptions);
    };
    await runCli(['src/lib/example.ts'], root, { ...options, runPlan });
    await runCli(['--resume', 'src/lib/example.ts'], root, { ...options, runPlan });
    expect(received.map(({ record, resume }) => ({ record, resume }))).toEqual([
      { record: true, resume: false },
      { record: true, resume: true },
    ]);
    expect(received[1].argv).toEqual(['--resume', 'src/lib/example.ts']);
  });

  it('refuses before touching node_modules when the running Node is unsupported', async () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const reason = 'Unsupported Node v20.19.0 — cloudlands-fe requires Node >=22';
    const { calls, options } = cliOptions(PASSING, PASSING, { ok: false, reason });
    await expect(runCli(['src/lib/example.ts'], root, options)).rejects.toThrow(reason);
    expect(calls).toEqual([`checkNode:${root}`]);
  });

  it('runs the dependency-free Node and install-presence preflight before this module resolves node_modules', () => {
    const scripts = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).scripts;
    expect(scripts['verify:changed']).toMatch(
      /^node scripts\/check-deps-fresh\.mjs --installed-only && node scripts\/verify-changed\.mjs\b/,
    );
  });

  it('refuses to run a plan when the i18n bundle cannot be provisioned', async () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const reason = 'messages kept changing while compiling';
    const { calls, options } = cliOptions({ ok: true, reason: null }, { ok: false, reason });
    await expect(runCli(['src/lib/example.ts'], root, options)).rejects.toThrow(reason);
    expect(calls).toEqual([`checkNode:${root}`, 'checkDeps', `ensureI18n:${root}`]);
  });

  it('skips the install check for dry runs', async () => {
    const root = fixtureRoot({ 'src/lib/example.ts': 'export const value = 1;' });
    const stale = cliOptions({ ok: false, reason: 'node_modules is out of sync' });
    await runCli(['--dry-run', 'src/lib/example.ts'], root, stale.options);
    expect(stale.calls).toEqual([]);
  });

  it('refuses with the remediation when the installed lockfile copy is unreadable', async () => {
    const root = fixtureRoot({
      'src/lib/example.ts': 'export const value = 1;',
      'package.json': JSON.stringify({ engines: { node: `>=${process.versions.node}` } }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    });
    mkdirSync(join(root, 'node_modules', '.pnpm', 'lock.yaml'), { recursive: true });
    const calls: string[] = [];
    const options = {
      log() {},
      async runPlan() {
        calls.push('runPlan');
      },
    };
    await expect(runCli(['src/lib/example.ts'], root, options)).rejects.toThrow(
      /could not be read \(EISDIR\).*pnpm install --frozen-lockfile/,
    );
    expect(calls).toEqual([]);
  });
});

describe('expensive-check coordination', () => {
  it.each(['ct-full', 'ct-related'])('rejects a real passing retry through %s', async (id) => {
    const root = temporaryDirectory();
    vi.stubEnv('NODE_COMPILE_CACHE', join(root, 'node-compile-cache'));
    vi.stubEnv('CT_PORT', String(10000 + (process.pid % 50000)));
    const fixture = createCtGateFixture(root);
    const changed = id === 'ct-full' ? 'playwright-ct.config.ts' : fixture.spec;
    const plan = createVerificationPlan([changed], { root, ctTests: [fixture.spec] });
    const check = plan.checks.find((check) => check.id === id);
    expect(check).toMatchObject({ executable: 'pnpm', lockKind: 'ct' });
    expect(check?.args).toEqual(
      id === 'ct-full'
        ? ['run', 'test:ct', '--', '--retries=2']
        : ['run', 'test:ct', '--', '--retries=2', fixture.spec],
    );
    // Execute only the selected CT gate: the fixture package routes the real
    // test:ct script to a tiny aligned-runner control, not the application suite.
    await expect(runVerificationPlan({ ...plan, checks: [check] }, root)).rejects.toThrow(
      /failed with exit code 1/,
    );
    expect(fixture.report().stats).toMatchObject({ flaky: 1, unexpected: 0 });
    // The retry count reaches Playwright as an option, not a file filter after `--`.
    const argv = fixture.argv();
    expect(argv).toContain('--retries=2');
    expect(argv).not.toContain('--');
  });

  it('releases only its own acquired lock', async () => {
    const parent = temporaryDirectory();
    const lockPath = join(parent, 'lock');
    const cwd = '/current/worktree';
    const release = await acquireVerificationLock({ lockPath, timeoutMs: 15, pollMs: 5, cwd });
    expect(lockOwner(lockPath)).toMatchObject({ pid: process.pid, cwd });
    release();
    expect(existsSync(lockPath)).toBe(false);
    expect(readdirSync(parent)).toEqual([]);
  });

  it('times out without removing or stopping a live owner', async () => {
    const lockPath = temporaryDirectory();
    const ownerCwd = '/other/worktree';
    writeFileSync(
      join(lockPath, 'owner.json'),
      JSON.stringify({ pid: process.pid, cwd: ownerCwd, token: 'other' }),
    );
    await expect(acquireVerificationLock({ lockPath, timeoutMs: 15, pollMs: 5 })).rejects.toThrow(
      new RegExp(`owner pid ${process.pid} cwd ${ownerCwd}; waited [0-9]+ms`),
    );
    expect(lockOwner(lockPath).token).toBe('other');
  });

  it('reclaims a lock whose owner process is gone', async () => {
    const lockPath = temporaryDirectory();
    const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;
    writeFileSync(
      join(lockPath, 'owner-dead.json'),
      JSON.stringify({ pid: deadPid, cwd: '/gone', token: 'dead' }),
    );

    const release = await acquireVerificationLock({ lockPath, timeoutMs: 15, pollMs: 5 });
    expect(lockOwner(lockPath).pid).toBe(process.pid);
    release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('never removes a lock another contender re-created while reclaiming the same stale owner', async () => {
    const lockPath = temporaryDirectory();
    writeFileSync(join(lockPath, 'owner-dead.json'), 'not json');
    let inspections = 0;

    await expect(
      acquireVerificationLock({
        lockPath,
        timeoutMs: 15,
        pollMs: 5,
        statLock(path: string) {
          // Between this contender judging the owner stale and acting on it, another
          // contender finishes the same reclaim and acquires the lock.
          if (inspections++ === 0) {
            rmSync(path, { recursive: true, force: true });
            mkdirSync(path);
            writeFileSync(
              join(path, 'owner-fresh.json'),
              JSON.stringify({ pid: process.pid, cwd: '/other/worktree', token: 'fresh' }),
            );
          }
          return { mtimeMs: Date.now() - 5 * 60 * 60 * 1000 } as ReturnType<typeof statSync>;
        },
      }),
    ).rejects.toThrow(new RegExp(`owner pid ${process.pid} cwd /other/worktree; waited [0-9]+ms`));

    expect(inspections).toBe(1);
    expect(lockOwner(lockPath).token).toBe('fresh');
  });

  it('retries when the lock disappears before its metadata can be inspected', async () => {
    const parent = temporaryDirectory();
    const lockPath = join(parent, 'lock');
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'owner.json'), 'not json');

    const release = await acquireVerificationLock({
      lockPath,
      timeoutMs: 15,
      pollMs: 5,
      statLock(path: string) {
        rmSync(path, { recursive: true, force: true });
        return statSync(path);
      },
    });

    expect(lockOwner(lockPath).pid).toBe(process.pid);
    release();
  });

  it('preserves unexpected lock inspection errors', async () => {
    const lockPath = temporaryDirectory();
    writeFileSync(join(lockPath, 'owner.json'), 'not json');
    const error = Object.assign(new Error('lock inspection failed'), { code: 'EACCES' });

    await expect(
      acquireVerificationLock({
        lockPath,
        timeoutMs: 15,
        pollMs: 5,
        statLock() {
          throw error;
        },
      }),
    ).rejects.toBe(error);
  });

  it('uses per-kind keys and bounded default waits', () => {
    const worktreeKey = `ct-${worktreeCtPort()}`;
    expect(worktreeKey).not.toBe('ct-3100');
    expect(verificationLockKey(testCheck('ct', 'ct'), {})).toBe(worktreeKey);
    expect(verificationLockKey(testCheck('ct', 'ct'), { CT_PORT: '03101' })).toBe('ct-3101');
    expect(verificationLockKey(testCheck('ct', 'ct'), { CT_PORT: ' 3102 ' })).toBe('ct-3102');
    expect(verificationLockKey(testCheck('ct', 'ct'), { CT_PORT: '3100' })).toBe('ct-3100');
    expect(verificationLockKey(testCheck('ct', 'ct'), { CT_PORT: '' })).toBe(worktreeKey);
    expect(verificationLockKey(testCheck('ct', 'ct'), { CT_PORT: ' ' })).toBe(worktreeKey);
    expect(verificationLockKey(testCheck('ct', 'ct'), { CI: 'true' })).toBe('ct-3100');
    expect(verificationLockKey(testCheck('ct', 'ct'), { CI: 'true', CT_PORT: '3999' })).toBe(
      'ct-3999',
    );
    expect(verificationLockKey(testCheck('vitest', 'vitest-full'), {})).toBe('vitest-full');
    expect(verificationLockKey(testCheck('tsc', null), {})).toBeNull();
    expect(lockTimeout('ct-3100', undefined)).toBe(240_000);
    expect(lockTimeout('vitest-full', undefined)).toBe(120_000);
    expect(lockTimeout('ct-3100', '999999')).toBe(300_000);
  });

  it('allows unlocked tsc and Svelte runs to proceed concurrently', async () => {
    const lockRoot = temporaryDirectory();
    const gate = deferred();
    const started: string[] = [];
    const options = runnerOptions(lockRoot, async (check) => {
      started.push(check.id);
      await gate.promise;
    });

    const runs = [
      runVerificationPlan(testPlan(testCheck('tsc-renderer', null)), lockRoot, options),
      runVerificationPlan(testPlan(testCheck('svelte-check', null)), lockRoot, options),
    ];
    await waitUntil(() => started.length === 2);
    expect(started).toEqual(['tsc-renderer', 'svelte-check']);
    gate.resolve();
    await Promise.all(runs);
  });

  it('serializes CT runs on the same port', async () => {
    const lockRoot = temporaryDirectory();
    const firstGate = deferred();
    const started: string[] = [];
    const options = runnerOptions(
      lockRoot,
      async (check) => {
        started.push(check.id);
        if (check.id === 'first') await firstGate.promise;
      },
      { CT_PORT: '3200' },
    );

    const first = runVerificationPlan(testPlan(testCheck('first', 'ct')), lockRoot, options);
    await waitUntil(() => started.length === 1);
    const second = runVerificationPlan(testPlan(testCheck('second', 'ct')), lockRoot, options);
    await new Promise((done) => setTimeout(done, 20));
    expect(started).toEqual(['first']);
    firstGate.resolve();
    await Promise.all([first, second]);
    expect(started).toEqual(['first', 'second']);
  });

  it('releases a CT lock before running the next unlocked check', async () => {
    const lockRoot = temporaryDirectory();
    const cheapGate = deferred();
    const started: string[] = [];
    const options = runnerOptions(lockRoot, async (check) => {
      started.push(check.id);
      if (check.id === 'cheap') await cheapGate.promise;
    });

    const first = runVerificationPlan(
      testPlan(testCheck('first-ct', 'ct'), testCheck('cheap', null)),
      lockRoot,
      options,
    );
    await waitUntil(() => started.includes('cheap'));
    const second = runVerificationPlan(testPlan(testCheck('second-ct', 'ct')), lockRoot, options);
    await waitUntil(() => started.includes('second-ct'));
    expect(started).toEqual(['first-ct', 'cheap', 'second-ct']);
    cheapGate.resolve();
    await Promise.all([first, second]);
  });

  it('allows CT runs on different ports to proceed concurrently', async () => {
    const lockRoot = temporaryDirectory();
    const gate = deferred();
    const started: string[] = [];
    const runCheck = async (check: ReturnType<typeof testCheck>) => {
      started.push(check.id);
      await gate.promise;
    };

    const runs = [
      runVerificationPlan(
        testPlan(testCheck('ct-3200', 'ct')),
        lockRoot,
        runnerOptions(lockRoot, runCheck, { CT_PORT: '3200' }),
      ),
      runVerificationPlan(
        testPlan(testCheck('ct-3201', 'ct')),
        lockRoot,
        runnerOptions(lockRoot, runCheck, { CT_PORT: '3201' }),
      ),
    ];
    await waitUntil(() => started.length === 2);
    expect(started).toEqual(expect.arrayContaining(['ct-3200', 'ct-3201']));
    gate.resolve();
    await Promise.all(runs);
  });

  it('tells only locked checks which lock the runner already holds', async () => {
    const lockRoot = temporaryDirectory();
    const heldLocks: Array<string | null> = [];
    const options = runnerOptions(
      lockRoot,
      async (_check, _root, context) => {
        heldLocks.push(context?.heldLock ?? null);
      },
      { CT_PORT: '3210' },
    );

    await runVerificationPlan(
      testPlan(testCheck('ct', 'ct'), testCheck('tsc', null), testCheck('vitest', 'vitest-full')),
      lockRoot,
      options,
    );
    expect(heldLocks).toEqual(['ct-3210', null, 'vitest-full']);
  });

  it('allows full Vitest and CT to proceed concurrently', async () => {
    const lockRoot = temporaryDirectory();
    const gate = deferred();
    const started: string[] = [];
    const options = runnerOptions(lockRoot, async (check) => {
      started.push(check.id);
      await gate.promise;
    });

    const runs = [
      runVerificationPlan(testPlan(testCheck('vitest', 'vitest-full')), lockRoot, options),
      runVerificationPlan(testPlan(testCheck('ct', 'ct')), lockRoot, options),
    ];
    await waitUntil(() => started.length === 2);
    expect(started).toEqual(expect.arrayContaining(['vitest', 'ct']));
    gate.resolve();
    await Promise.all(runs);
  });
});

describe('skipped full component suite', () => {
  const identities = () => ({
    source: { digest: 'source', files: {} },
    configuration: 'configuration',
    commands: [],
    selections: [],
  });
  const skipped = {
    id: 'ct-full',
    label: 'Playwright component suite (safe fallback)',
    reasons: ['src/app.css'],
    command: 'pnpm run test:ct:full',
  };

  it('passes, records the skip in the receipt and repeats the command to run it', async () => {
    const root = temporaryDirectory();
    const ran: string[] = [];
    const lines: string[] = [];
    await runVerificationPlan(
      { ...testPlan(testCheck('tsc-renderer', null)), skipped: [skipped] },
      root,
      {
        runCheck: async (check: ReturnType<typeof testCheck>) => {
          ran.push(check.id);
        },
        record: true,
        identities,
        sourceIdentity: () => identities().source,
        log: (line: string) => lines.push(line),
      },
    );
    expect(ran).toEqual(['tsc-renderer']);
    const record = lines.find((line) => line.startsWith('verify:changed: record: '));
    const coverage = JSON.parse(
      readFileSync(
        join(root, record!.slice('verify:changed: record: '.length), 'coverage.json'),
        'utf8',
      ),
    );
    expect(coverage.complete).toBe(true);
    expect(coverage.skipped).toEqual([
      {
        id: 'ct-full',
        reason: 'deferred: --ct-full not given',
        selectedBy: ['src/app.css'],
        command: 'pnpm run test:ct:full',
      },
    ]);
    expect(lines.at(-1)).toContain('pnpm run test:ct:full');
    expect(lines.at(-1)).toContain('--ct-full');
    expect(lines.join('\n')).not.toContain('--skip-ct-full');
  });

  it('tells a run that asked for the suite how to defer it', async () => {
    const lines: string[] = [];
    await runVerificationPlan(testPlan(testCheck('ct-full', null)), temporaryDirectory(), {
      runCheck: async () => {},
      log: (line: string) => lines.push(line),
    });
    const notice = lines.find((line) => line.includes('about 2h15m'));
    expect(notice).toContain('--resume');
    expect(notice).toContain('--ct-full');
    expect(notice).not.toContain('--skip-ct-full');
  });
});

// cloudlands-fe#5688 changed a file that 166 component specs import. The bare
// command ran the full suite for 44 minutes after 8 minutes of scoped checks,
// while `make fe-verify-changed` deferred it.
describe('full component suite default on the command line', () => {
  type CliPlan = { checks: Array<{ id: string }>; skipped?: unknown[] };
  const planned = async (argv: string[], root: string) => {
    const plans: CliPlan[] = [];
    await runCli(argv, root, {
      log: () => {},
      checkNode: () => ({ ok: true }),
      checkDeps: () => ({ ok: true }),
      ensureI18n: async () => ({ ok: true }),
      runPlan: async (plan: CliPlan) => {
        plans.push(plan);
      },
    });
    return plans[0];
  };
  const wideRoot = () => {
    const specs = Array.from(
      { length: CT_RELATED_CAP + 1 },
      (_, index) => `src/lib/__tests__/spec-${index}.ct.spec.ts`,
    );
    return fixtureRoot({
      'src/lib/shared.ts': 'export const shared = 1;',
      ...Object.fromEntries(specs.map((spec) => [spec, "import { shared } from '../shared';"])),
    });
  };

  it.each([
    ['a plain run', []],
    ['--resume', ['--resume']],
    ['--resolved-plan', ['--resolved-plan']],
    ['--keep-going', ['--keep-going']],
    ['--skip-ct-full, which an older monorepo Makefile passes', ['--skip-ct-full']],
  ])('defers the suite a CT-contract path selects on %s', async (_name, flags) => {
    const plan = await planned([...flags, 'src/app.css'], fixtureRoot({ 'src/app.css': '' }));
    expect(plan.checks.map((check) => check.id)).not.toContain('ct-full');
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        id: 'ct-full',
        reasons: ['src/app.css'],
        command: 'pnpm run test:ct:full',
      }),
    ]);
  });

  it('runs the suite inline with --ct-full', async () => {
    const plan = await planned(['--ct-full', 'src/app.css'], fixtureRoot({ 'src/app.css': '' }));
    expect(plan.checks.map((check) => check.id)).toContain('ct-full');
    expect(plan.skipped).toEqual([]);
  });

  it('defers a change that reaches more specs than the cap, and --ct-full lists it', async () => {
    const root = wideRoot();
    const dryRun = async (argv: string[]) => {
      const lines: string[] = [];
      expect(
        await runCli(['--dry-run', ...argv, 'src/lib/shared.ts'], root, {
          log: (line: string) => lines.push(line),
        }),
      ).toBe(0);
      const listed = lines.slice(lines.findIndex((line) => / check\(s\)$/.test(line)));
      return { text: lines.join('\n'), checks: listed.join('\n') };
    };

    const deferred = await dryRun([]);
    expect(deferred.checks).not.toContain('Playwright component');
    expect(deferred.text).toContain(`${CT_RELATED_CAP + 1} related component test specs`);
    expect(deferred.text).toContain('pnpm run test:ct:full');
    expect(deferred.text).toContain('--ct-full');

    const inline = await dryRun(['--ct-full']);
    expect(inline.checks).toContain('Playwright component suite');
    expect(inline.checks).toContain('pnpm run test:ct -- --retries=2');
  });
});

// A slow or flaky lane must not hide later checks: with --keep-going one run
// reports every failure (an i18n timeout hid a real type error for three runs
// on cloudlands-fe#4115).
describe('keep-going runs', () => {
  function failing(ids: string[]) {
    const ran: string[] = [];
    const runCheck = async (check: ReturnType<typeof testCheck>) => {
      ran.push(check.id);
      if (ids.includes(check.id))
        throw Object.assign(new Error(`${check.label} failed with exit code 1\ndetails`), {
          exitCode: 1,
        });
    };
    return { ran, runCheck };
  }
  const plan = () =>
    testPlan(
      testCheck('vitest-related', null),
      testCheck('tsc-renderer', null),
      testCheck('ct-related', null),
      testCheck('playwright-related', null),
    );

  it('stops at the first failing check by default', async () => {
    const { ran, runCheck } = failing(['vitest-related']);
    await expect(
      runVerificationPlan(plan(), temporaryDirectory(), { runCheck, log: () => {} }),
    ).rejects.toThrow(/^vitest-related failed with exit code 1/);
    expect(ran).toEqual(['vitest-related']);
  });

  it('runs every selected check after a failure, then lists all failures', async () => {
    const { ran, runCheck } = failing(['vitest-related', 'ct-related']);
    const lines: string[] = [];
    const run = runVerificationPlan(plan(), temporaryDirectory(), {
      runCheck,
      keepGoing: true,
      log: (line: string) => lines.push(line),
    });
    await expect(run).rejects.toThrow(
      /2 of 4 check\(s\) failed:\n {2}- vitest-related failed with exit code 1\n {2}- ct-related failed with exit code 1\n/,
    );
    expect(ran).toEqual(['vitest-related', 'tsc-renderer', 'ct-related', 'playwright-related']);
    // Each failure's full message is logged when it happens, before later checks start.
    expect(lines).toContain(
      '[verify:changed] vitest-related failed with exit code 1\ndetails\n[verify:changed] --keep-going: continuing with the remaining checks',
    );
  });

  // Ctrl+C reaches the running check and the parent together; the child's exit can
  // be handled before the parent's own signal handler runs, so the loop must not
  // treat an interrupted check as an ordinary failure and start the next one.
  it.each([
    ['killed by SIGINT', { signal: 'SIGINT', exitCode: null }],
    ['killed by SIGTERM', { signal: 'SIGTERM', exitCode: null }],
    ['exiting 130 after Ctrl+C', { signal: null, exitCode: 130 }],
    ['exiting 143 after SIGTERM', { signal: null, exitCode: 143 }],
  ])('stops instead of continuing when a check was %s', async (_name, fields) => {
    const ran: string[] = [];
    const runCheck = async (check: ReturnType<typeof testCheck>) => {
      ran.push(check.id);
      if (check.id === 'tsc-renderer')
        throw Object.assign(new Error(`${check.label} interrupted`), fields);
    };
    await expect(
      runVerificationPlan(plan(), temporaryDirectory(), {
        runCheck,
        keepGoing: true,
        log: () => {},
      }),
    ).rejects.toThrow(/^tsc-renderer interrupted/);
    expect(ran).toEqual(['vitest-related', 'tsc-renderer']);
  });

  it('names the check when its failure message does not, as for a lock timeout', async () => {
    const runCheck = async (check: ReturnType<typeof testCheck>) => {
      if (check.id === 'ct-related')
        throw new Error('verification lock /tmp/ct-3100.lock: held by pid 1; waited 5ms');
    };
    await expect(
      runVerificationPlan(plan(), temporaryDirectory(), {
        runCheck,
        keepGoing: true,
        log: () => {},
      }),
    ).rejects.toThrow(
      /1 of 4 check\(s\) failed:\n {2}- ct-related: verification lock \/tmp\/ct-3100\.lock: held by pid 1; waited 5ms\n/,
    );
  });

  it('passes when every check passes', async () => {
    const { ran, runCheck } = failing([]);
    await runVerificationPlan(plan(), temporaryDirectory(), {
      runCheck,
      keepGoing: true,
      log: () => {},
    });
    expect(ran).toHaveLength(4);
  });

  it('still stops on a failed prerequisite, which every dependent lane needs', async () => {
    const { ran, runCheck } = failing(['generated-build-config']);
    const withPrerequisite = {
      ...plan(),
      prerequisites: [testCheck('generated-build-config', null)],
      checks: plan().checks.map((check) => ({ ...check, dependsOn: ['generated-build-config'] })),
    };
    await expect(
      runVerificationPlan(withPrerequisite, temporaryDirectory(), {
        runCheck,
        keepGoing: true,
        log: () => {},
      }),
    ).rejects.toThrow(/^generated-build-config failed/);
    expect(ran).toEqual(['generated-build-config']);
  });

  it('forwards --keep-going from the command line to the plan runner', async () => {
    const root = fixtureRoot({ 'src/lib/utils.ts': '' });
    const seen: Array<Record<string, unknown>> = [];
    await runCli(['--keep-going', 'src/lib/utils.ts'], root, {
      log: () => {},
      checkNode: () => ({ ok: true }),
      checkDeps: () => ({ ok: true }),
      ensureI18n: async () => ({ ok: true }),
      runPlan: async (_plan: unknown, _root: string, options: Record<string, unknown>) => {
        seen.push(options);
      },
    });
    expect(seen).toEqual([expect.objectContaining({ keepGoing: true })]);
  });
});

describe('transfer fixture plan prerequisites', () => {
  const consumer = 'src/lib/components/chat/input/ModelPicker.transfer-selection-contract.test.ts';
  const unrelated = 'scripts/unrelated.test.ts';
  const prerequisiteId = 'transfer-selection-fixtures';
  const selections = [
    ['direct', [consumer], 'vitest-direct'],
    ['declared', [unrelated, 'docs/contract.md'], 'vitest-declared'],
    ['full', ['vitest.config.ts'], 'vitest-full'],
    ['broad', ['src/lib/components/chat/input/deleted.test.ts'], 'vitest-direct'],
    ['related', [unrelated, 'src/lib/source.ts'], 'vitest-related'],
  ] as const;

  function planFixture(files: readonly string[]) {
    const root = fixtureRoot({
      [consumer]: '',
      [unrelated]: '',
      'docs/contract.md': '',
      'src/lib/source.ts': '',
      'vitest.config.ts': "export default { test: { exclude: ['**/node_modules/**'] } };",
    });
    const plan = createVerificationPlan([...files], {
      root,
      ctTests: [],
      declaredSuites: [{ path: consumer, triggers: ['docs/contract.md'] }],
    });
    return { root, plan };
  }

  it.each(selections)(
    'emits ordered prerequisite relationships for %s selection',
    (_name, files, lane) => {
      const { plan } = planFixture(files);
      expect(plan.prerequisites).toHaveLength(2);
      expect(plan.prerequisites[1]).toMatchObject({ id: prerequisiteId, lockKind: null });
      expect(plan.checks.find((check) => check.id === lane)?.dependsOn).toEqual([
        'generated-build-config',
        prerequisiteId,
      ]);
      const lines: string[] = [];
      printPlan(plan, true, (line: string) => lines.push(line));
      expect(lines.find((line) => line.includes('before all selected checks'))).toBeDefined();
      expect(
        lines.find((line) => line.includes(`requires: generated-build-config, ${prerequisiteId}`)),
      ).toBeDefined();
      const preflightIndex = lines.findIndex((line) =>
        line.includes('transfer-selection-fixtures.mjs'),
      );
      const testIndex = lines.findIndex((line) => line.includes('pnpm exec vitest'));
      expect(preflightIndex).toBeGreaterThanOrEqual(0);
      expect(preflightIndex).toBeLessThan(testIndex);
    },
  );

  it.each([
    'scripts/run-unit-tests.test.ts',
    'scripts/transfer-selection-fixtures.test.ts',
    'scripts/verify-changed.test.ts',
  ])('requires fixtures for the focused tooling consumer %s', (file) => {
    const root = fixtureRoot({ [file]: '' });
    const plan = createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] });
    expect(plan.checks.find((check) => check.id === 'vitest-direct')?.dependsOn).toEqual([
      'generated-build-config',
      prerequisiteId,
    ]);
  });

  it('keeps unrelated focused direct and declared plans independent of shared fixtures', async () => {
    const { root } = planFixture([]);
    const plan = createVerificationPlan([unrelated, 'docs/other.md'], {
      root,
      ctTests: [],
      declaredSuites: [{ path: 'scripts/another.test.ts', triggers: ['docs/other.md'] }],
    });
    expect(plan.prerequisites.map((entry) => entry.id)).toEqual(['generated-build-config']);
    expect(plan.checks.every((check) => !check.dependsOn?.includes(prerequisiteId))).toBe(true);
    vi.stubEnv('TRANSFER_SELECTION_FIXTURE_ROOT', join(root, 'absent'));
    const ran: string[] = [];
    await runVerificationPlan(plan, root, {
      runCheck: async (check: { id: string }) => {
        ran.push(check.id);
      },
    });
    expect(ran).toEqual(['generated-build-config', ...plan.checks.map((check) => check.id)]);
  });

  it.each(selections)(
    'prints %s dry-runs without loading missing shared fixtures',
    async (_name, files) => {
      const { root } = planFixture(files);
      vi.stubEnv('TRANSFER_SELECTION_FIXTURE_ROOT', join(root, 'absent'));
      const runPlan = vi.fn();
      await expect(runCli(['--dry-run', ...files], root, { runPlan, log() {} })).resolves.toBe(0);
      expect(runPlan).not.toHaveBeenCalled();
    },
  );

  async function observeChildren(root: string) {
    const canonical = await loadTransferSelectionFixtures();
    const shared = join(root, 'shared');
    const fixtures = join(shared, 'docs/protocol/fixtures/transfer-selection');
    mkdirSync(fixtures, { recursive: true });
    mkdirSync(join(shared, 'scripts'), { recursive: true });
    copyFileSync(join(canonical.paths.root, 'contract.json'), join(fixtures, 'contract.json'));
    copyFileSync(canonical.paths.generated, join(fixtures, 'public-sessions.json'));
    copyFileSync(
      canonical.paths.validator,
      join(shared, 'scripts/check-transfer-selection-contract.mjs'),
    );
    const observer = join(root, 'pnpm-observer.cjs');
    writeFileSync(
      observer,
      "require('node:fs').appendFileSync('children.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');",
    );
    vi.stubEnv('npm_execpath', observer);
    vi.stubEnv('npm_config_user_agent', 'pnpm/10');
    vi.stubEnv('TRANSFER_SELECTION_FIXTURE_ROOT', fixtures);
    vi.stubEnv('TRANSFER_SELECTION_GENERATED', undefined);
    return {
      fixtures,
      children: () =>
        existsSync(join(root, 'children.jsonl'))
          ? readFileSync(join(root, 'children.jsonl'), 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line))
          : [],
    };
  }

  for (const damage of ['missing', 'invalid'] as const) {
    it.each(selections)(
      `${damage} fixtures stop %s before ANY selected check child`,
      async (_name, files) => {
        const { root, plan } = planFixture(files);
        const { fixtures, children } = await observeChildren(root);
        const golden = join(fixtures, 'public-sessions.json');
        if (damage === 'missing') rmSync(golden);
        else {
          const data = JSON.parse(readFileSync(golden, 'utf8'));
          data.provenance.payloadSha256 = '0'.repeat(64);
          writeFileSync(golden, JSON.stringify(data));
        }
        await expect(runVerificationPlan(plan, root)).rejects.toThrow(/failed.*exit code 1/);
        expect(children()).toEqual([]);
      },
    );
  }

  it.each(selections)(
    'custom %s lane execution retains preflight and original argv/lock',
    async (_name, files, lane) => {
      const { root, plan } = planFixture(files);
      const selected = { ...plan, checks: plan.checks.filter((check) => check.id === lane) };
      const { fixtures, children } = await observeChildren(root);
      const golden = join(fixtures, 'public-sessions.json');
      const valid = readFileSync(golden);
      rmSync(golden);
      const acquireLock = vi.fn(async () => vi.fn());
      await expect(runVerificationPlan(selected, root, { acquireLock })).rejects.toThrow(
        /failed.*exit code 1/,
      );
      expect(children()).toEqual([]);
      expect(acquireLock).not.toHaveBeenCalled();
      writeFileSync(golden, valid);
      await runVerificationPlan(selected, root, { acquireLock });
      expect(children()).toEqual(selected.checks.map((check) => check.args));
      expect(acquireLock).toHaveBeenCalledTimes(lane === 'vitest-full' ? 1 : 0);
      expect(selected.checks[0].lockKind).toBe(lane === 'vitest-full' ? 'vitest-full' : null);
    },
  );

  it('runs a shared prerequisite once before an earlier unrelated test lane', async () => {
    const { root, plan } = planFixture([unrelated, 'src/lib/source.ts', 'docs/contract.md']);
    const { children } = await observeChildren(root);
    expect(plan.checks.filter((check) => check.dependsOn?.includes(prerequisiteId))).toHaveLength(
      2,
    );
    const selected = {
      ...plan,
      checks: plan.checks.filter((check) => check.id.startsWith('vitest-')),
    };
    await runVerificationPlan(selected, root);
    expect(children()).toEqual(selected.checks.map((check) => check.args));
    const ran: string[] = [];
    await runVerificationPlan(selected, root, {
      runCheck: async (check: { id: string }) => {
        ran.push(check.id);
      },
    });
    expect(ran).toEqual([
      'generated-build-config',
      prerequisiteId,
      ...selected.checks.map((check) => check.id),
    ]);
  });

  it('does not execute discarded lanes prerequisites but fails closed if required metadata is lost', async () => {
    const { root, plan } = planFixture([unrelated, 'src/lib/source.ts']);
    const { fixtures, children } = await observeChildren(root);
    rmSync(join(fixtures, 'public-sessions.json'));
    const directOnly = {
      ...plan,
      checks: plan.checks.filter((check) => check.id === 'vitest-direct'),
    };
    await runVerificationPlan(directOnly, root);
    expect(children()).toEqual(directOnly.checks.map((check) => check.args));
    rmSync(join(root, 'children.jsonl'));
    await expect(
      runVerificationPlan(
        {
          ...plan,
          prerequisites: plan.prerequisites.filter((entry) => entry.id !== prerequisiteId),
        },
        root,
      ),
    ).rejects.toThrow(/missing prerequisite.*transfer-selection-fixtures/i);
    expect(children()).toEqual([]);
  });
});

describe.each(['missing', 'obsolete'])('generated build input plan prerequisite (%s)', (state) => {
  it.each([
    ['direct', 'scripts/probe.test.ts', 'vitest-direct'],
    ['related', 'src/main/probe.ts', 'vitest-related'],
    ['UI-only', 'src/lib/probe.ts', 'vitest-ui-invariants'],
    ['renderer-deletion', 'src/lib/deleted.ts', 'vitest-ui-invariants'],
  ])(
    'prepares output before a selected %s test child and rejects invalid inputs',
    async (_name, file, lane) => {
      const root = fixtureRoot({
        [file]: '',
        'src/main/build-config.generated.ts':
          'export const BUILD_CONFIG = { GIT_COMMIT_HASH: "1515d8f61" } as const;',
        'package.json': '{"type":"module"}',
        'observe.mjs':
          "import { BUILD_CONFIG } from './src/main/build-config.generated.ts'; import { writeFileSync } from 'node:fs'; writeFileSync('observed.json', JSON.stringify(BUILD_CONFIG));",
      });
      if (state === 'missing') rmSync(join(root, 'src/main/build-config.generated.ts'));
      if (_name === 'renderer-deletion') rmSync(join(root, file));
      const plan = createVerificationPlan([file], { root, ctTests: [], declaredSuites: [] });
      const check = plan.checks.find((entry) => entry.id === lane)!;
      if (lane === 'vitest-ui-invariants') {
        expect(check.dependsOn ?? []).not.toContain('transfer-selection-fixtures');
      }
      const selected = {
        ...plan,
        checks: [{ ...check, executable: process.execPath, args: ['observe.mjs'] }],
      };
      vi.stubEnv('INTENT_ISOLATED_TEST_BUILD_ID', 'manual-123-1');
      vi.stubEnv('INTENT_ISOLATED_TEST_BACKEND_SHA', 'a'.repeat(40));
      await runVerificationPlan(selected, root);
      expect(JSON.parse(readFileSync(join(root, 'observed.json'), 'utf8'))).toMatchObject({
        ISOLATED_TEST_BUILD_ID: 'manual-123-1',
        ISOLATED_TEST_BACKEND_SHA: 'a'.repeat(40),
      });
      rmSync(join(root, 'observed.json'));
      vi.stubEnv('INTENT_ISOLATED_TEST_BACKEND_SHA', '');
      await expect(runVerificationPlan(selected, root)).rejects.toThrow(/failed/);
      expect(existsSync(join(root, 'observed.json'))).toBe(false);
    },
  );
});

describe('static-only lane (--static)', () => {
  const REPO_WIDE = [
    'i18n-strings',
    'i18n-completeness',
    'package-scripts',
    'knip',
    'ui-components',
    'design-cheatsheet',
    'accessibility',
    'architecture',
    'svelte-check',
    'tsc-renderer',
    'generate-build-config',
    'tsc-main',
    'generate-ipc-channels',
    'tsc-preload',
    'vitest-ui-invariants',
  ];
  const gates = {
    checkNode: () => ({ ok: true, reason: null }),
    checkDeps: () => ({ ok: true, reason: null }),
    ensureI18n: async () => ({ ok: true, reason: null }),
  };

  it('parses --static and rejects the unit-selection options with it', () => {
    expect(parseArgs(['--static', '--base', 'main', 'src/a.ts'])).toMatchObject({
      static: true,
      base: 'main',
      paths: ['src/a.ts'],
    });
    expect(parseArgs(['--static', '--dry-run'])).toMatchObject({ static: true, dryRun: true });
    expect(parseArgs(['--static', '--keep-going', '--resume'])).toMatchObject({
      static: true,
      keepGoing: true,
      resume: true,
    });
    expect(() => parseArgs(['--static', '--resolved-plan'])).toThrow(/--static/);
    expect(() => parseArgs(['--static', '--max-unit-files', '3'])).toThrow(/--static/);
  });

  it('scopes Prettier and ESLint to changed files and selects no test from the change', () => {
    const root = fixtureRoot({
      'src/lib/Widget.svelte': '<button />',
      'src/lib/Widget.test.ts': '',
      'src/lib/Widget.ct.spec.ts': "import Widget from './Widget.svelte';",
      'docs/guide.md': '# Guide',
    });
    const files = [
      'docs/guide.md',
      'src/lib/Widget.ct.spec.ts',
      'src/lib/Widget.svelte',
      'src/lib/Widget.test.ts',
      'src/lib/deleted.ts',
    ];
    const plan = createVerificationPlan(files, {
      root,
      ctTests: ['src/lib/Widget.ct.spec.ts'],
      static: true,
    });
    expect(plan.checks.map((check) => check.id)).toEqual([
      'prettier',
      'eslint',
      'eslint-type-aware',
      ...REPO_WIDE,
    ]);
    expect(plan.checks[0].args).toEqual(['exec', 'prettier', '--check', ...files.slice(0, 4)]);
    expect(plan.checks[1].args).toEqual(['exec', 'eslint', ...files.slice(1, 4)]);
    expect(plan.prerequisites).toEqual([]);
  });

  // Each of these failed CI after a scoped local run skipped it (cloudlands-fe#4491).
  it.each([
    ['a main-process change', 'src/main/index.ts'],
    ['a docs-only change', 'docs/guide.md'],
    ['an unknown high-risk change', 'native/tool.bin'],
  ])('runs every repo-wide type check and knip for %s', (_name, file) => {
    const root = fixtureRoot({ [file]: 'x' });
    const ids = createVerificationPlan([file], { root, ctTests: [], static: true }).checks.map(
      (check) => check.id,
    );
    expect(ids).toEqual(expect.arrayContaining(REPO_WIDE));
    expect(ids.filter((id) => !REPO_WIDE.includes(id))).toEqual(
      ids.filter((id) => ['prettier', 'eslint', 'eslint-type-aware'].includes(id)),
    );
  });

  // A type-aware rule (no-floating-promises) can fail an unchanged caller when
  // any module its program imports changes; CI's eslint lints every file. Pure
  // renderer surfaces (.svelte, src/store/renderer/, src/lib/components/, tests)
  // are excluded from tsconfig.main.json and tsconfig.preload.lint.json and skip it.
  it.each(
    (
      [
        ['src/main/index.ts', true],
        ['src/features/chat/main/handler.ts', true],
        ['src/shared/types.ts', true],
        ['src/preload/index.template.ts', true],
        // In tsconfig.main.json's program, outside the /main/ folders (review of #5296).
        ['src/features/agent/agent-context.ipc.ts', true],
        ['src/store/main/state.ts', true],
        ['src/lib/utils/helper.ts', true],
        ['src/lib/Widget.svelte', false],
        ['src/lib/components/chat/ChatPanel.svelte', false],
        ['src/lib/components/chat/response-activity.ts', false],
        ['src/store/renderer/slices/agent-session/agent-session-slice.ts', false],
        ['src/main/__tests__/handler.test.ts', false],
        ['tsconfig.main.json', true],
        ['tsconfig.preload.lint.json', true],
        ['docs/guide.md', false],
        ['scripts/tool.mjs', false],
      ] as const
    ).flatMap(([file, expected]) => [
      ['static', file, expected] as const,
      ['full', file, expected] as const,
    ]),
  )(
    'the %s plan lints every type-aware main and preload file when %s changes: %s',
    (mode, file, expected) => {
      const root = fixtureRoot({ [file]: 'x' });
      const check = createVerificationPlan([file], {
        root,
        ctTests: [],
        declaredSuites: [],
        static: mode === 'static',
      }).checks.find((entry) => entry.id === 'eslint-type-aware');
      expect(check?.args.slice(3) ?? null).toEqual(expected ? [...TYPE_AWARE_LINT_FILES] : null);
    },
  );

  it('lints exactly the files that eslint.config.js lints with type information', () => {
    // A child process: Vitest's transform rewrites the config's import.meta.url.
    const source = `const { default: config } = await import(${JSON.stringify(
      pathToFileURL(join(process.cwd(), 'eslint.config.js')).href,
    )});
console.log(JSON.stringify(config.filter((block) => block.languageOptions?.parserOptions?.project).flatMap((block) => block.files ?? [])));`;
    const files = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' }),
    );
    expect(files.sort()).toEqual([...TYPE_AWARE_LINT_FILES].sort());
  });

  it('lints workflows only when a workflow input changes, like the full plan', () => {
    const workflow = '.github/workflows/ci.yml';
    const root = fixtureRoot({ [workflow]: 'on: push', 'src/a.ts': '' });
    const plan = (file: string) =>
      createVerificationPlan([file], { root, ctTests: [], static: true }).checks;
    const architecture = plan(workflow).find((check) => check.id === 'architecture');
    expect(architecture?.env).toEqual({ [SKIP_WORKFLOW_LINT_ENV]: '1' });
    expect(plan(workflow).find((check) => check.id === 'workflows')?.env).toEqual({
      [SKIP_WORKFLOW_LINT_ENV]: '0',
    });
    expect(plan('src/a.ts').map((check) => check.id)).not.toContain('workflows');
  });

  it('runs the repo-wide checks on a clean worktree instead of exiting 2', async () => {
    const root = gitRepository();
    trackOriginMain(root);
    const lines: string[] = [];
    const planned: string[][] = [];
    const runPlan = async (plan: { checks: Array<{ id: string }> }) => {
      planned.push(plan.checks.map((check) => check.id));
    };
    expect(
      await runCli(['--static'], root, { log: (line) => lines.push(line), ...gates, runPlan }),
    ).toBe(0);
    expect(lines[0]).toBe(
      'verify:changed: static checks; nothing changed, running the repo-wide checks only',
    );
    expect(planned).toEqual([REPO_WIDE]);
  });

  it('still runs the repo-wide checks when the given paths match no existing file', async () => {
    const root = gitRepository();
    const planned: string[][] = [];
    const runPlan = async (plan: { checks: Array<{ id: string }> }) => {
      planned.push(plan.checks.map((check) => check.id));
    };
    expect(
      await runCli(['--static', 'src/missing.ts'], root, { log: () => {}, ...gates, runPlan }),
    ).toBe(0);
    // A deleted source file can still change the type-aware programs.
    expect(planned).toEqual([['eslint-type-aware', ...REPO_WIDE]]);
  });

  it('names the static mode on the first line of a run with changes', async () => {
    const root = gitRepository();
    const committed = branchWithCommit(root);
    trackOriginMain(root);
    const lines: string[] = [];
    expect(await runCli(['--static', '--dry-run'], root, { log: (line) => lines.push(line) })).toBe(
      0,
    );
    expect(lines[0]).toBe(
      'verify:changed: static checks; worktree clean; verifying commits since merge-base with origin/main',
    );
    expect(lines).toContain(`  - ${committed}`);
  });
});

// verify:static passed twice on cloudlands-fe#5283, then CI's Type Check & Lint
// failed on a UI invariant suite (validate:architecture) that it never ran.
describe('static lane parity with CI Type Check & Lint', () => {
  type Mapping = string | { check: string; note: string } | { skip: string };
  type Entry = Mapping | { parts: Record<string, Mapping> };
  type Step = { name?: string; run?: string; uses?: string };
  type Check = { id: string; executable: string; args: string[] };

  const label = (step: Step) => step.name ?? step.run?.trim() ?? step.uses!.replace(/@.*$/, '');
  const PNPM_RUN = /^pnpm run ([\w:.-]+)$/;
  const PNPM_RUN_LINK = /^node scripts\/pnpm-run\.mjs ([\w:.-]+)$/;

  function parityGaps(
    steps: Step[],
    parity: Record<string, Entry>,
    scripts: Record<string, string>,
    checks: Check[],
  ) {
    const gaps: string[] = [];
    const planned = new Map(checks.map((check) => [check.id, check]));
    const words = (command: string[]) => [...command].sort().join(' ');
    const verify = (where: string, mapping: Mapping, script?: string, run?: string) => {
      if (typeof mapping === 'object' && 'skip' in mapping) {
        if (!mapping.skip.trim()) gaps.push(`${where}: a skip needs a reason`);
        return;
      }
      const id = typeof mapping === 'string' ? mapping : mapping.check;
      const check = planned.get(id);
      if (!check) gaps.push(`${where}: verify:static plans no ${id} check`);
      else if (typeof mapping === 'object') {
        if (!mapping.note.trim()) gaps.push(`${where}: a note needs a reason`);
      } else if (script && (check.args[0] !== 'run' || check.args[1] !== script))
        gaps.push(`${where}: ${id} does not run ${script}; add a note or map its parts`);
      else if (
        !script &&
        run &&
        words(run.trim().split(/\s+/)) !== words([check.executable, ...check.args])
      )
        gaps.push(`${where}: ${id} does not run \`${run.trim()}\`; add a note`);
    };
    const labels = steps.map(label);
    for (const name of labels)
      if (!(name in parity)) gaps.push(`${name}: neither covered nor skipped`);
    for (const name of Object.keys(parity))
      if (!labels.includes(name)) gaps.push(`${name}: no longer a step of the job`);
    for (const step of steps) {
      const name = label(step);
      const entry = parity[name];
      if (!entry) continue;
      const script = step.run?.trim().match(PNPM_RUN)?.[1];
      if (typeof entry !== 'object' || !('parts' in entry)) {
        verify(name, entry, script, step.run);
        continue;
      }
      const links = (script ? (scripts[script] ?? '').split('&&') : []).map((part) => {
        const command = part.trim();
        return {
          key: command.match(PNPM_RUN_LINK)?.[1] ?? command,
          script: command.match(PNPM_RUN_LINK)?.[1],
        };
      });
      const keys = links.map((link) => link.key);
      for (const link of links)
        if (link.key in entry.parts)
          verify(`${name} > ${link.key}`, entry.parts[link.key], link.script);
        else gaps.push(`${name} > ${link.key}: neither covered nor skipped`);
      for (const key of Object.keys(entry.parts))
        if (!keys.includes(key)) gaps.push(`${name} > ${key}: no longer part of the step`);
    }
    return gaps;
  }

  const root = process.cwd();
  const workflowJobs = (
    load(readFileSync(join(root, STATIC_CI_PARITY.workflow), 'utf8')) as {
      jobs: Record<string, { name: string; steps: Step[] }>;
    }
  ).jobs;
  const staticJobs = STATIC_CI_PARITY.jobs.map((id) => workflowJobs[id]);
  const allSteps = staticJobs.flatMap((job) => job.steps);
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  // A changed script and workflow plan every conditional static check.
  const checks: Check[] = createVerificationPlan(
    ['scripts/verify-changed.mjs', STATIC_CI_PARITY.workflow],
    { root, ctTests: [], static: true },
  ).checks;

  it('covers or names a reason for skipping every step of the static check jobs', () => {
    expect(staticJobs.map((job) => job.name)).toEqual([
      'Lint',
      'Architecture Validation',
      'Type Check & Main Build',
    ]);
    expect(parityGaps(allSteps, STATIC_CI_PARITY.steps, scripts, checks)).toEqual([]);
  });

  it('reports a step that the static lane neither covers nor skips', () => {
    const withoutArchitecture = checks.filter(
      (check) => !['architecture', 'vitest-ui-invariants'].includes(check.id),
    );
    expect(parityGaps(allSteps, STATIC_CI_PARITY.steps, scripts, withoutArchitecture)).toEqual([
      'Architecture validation > lint:architecture: verify:static plans no architecture check',
      'Architecture validation > test:ui-invariants: verify:static plans no vitest-ui-invariants check',
    ]);
    const added = [...allSteps, { name: 'New gate', run: 'pnpm run lint:new' }];
    expect(parityGaps(added, STATIC_CI_PARITY.steps, scripts, checks)).toEqual([
      'New gate: neither covered nor skipped',
    ]);
    const chained = {
      ...scripts,
      'validate:architecture': `${scripts['validate:architecture']} && node scripts/pnpm-run.mjs lint:new`,
    };
    expect(parityGaps(allSteps, STATIC_CI_PARITY.steps, chained, checks)).toEqual([
      'Architecture validation > lint:new: neither covered nor skipped',
    ]);
  });

  it('rejects a bare check id that does not run the step command, and an empty reason', () => {
    const steps = [
      { name: 'A', run: 'pnpm run lint:dead-code' },
      { name: 'B', run: 'pnpm run check' },
      { name: 'C', run: 'true' },
      { name: 'D', run: 'bash scripts/other.sh' },
    ];
    const parity = { A: 'knip', B: 'knip', C: { skip: ' ' }, D: 'accessibility' };
    expect(parityGaps(steps, parity, scripts, checks)).toEqual([
      'B: knip does not run check; add a note or map its parts',
      'C: a skip needs a reason',
      'D: accessibility does not run `bash scripts/other.sh`; add a note',
    ]);
  });
});

// CI's lint:verify-changed-triggers fails on these; a local warning alone let
// cloudlands-fe#5256 reach review and fail CI (Type Check & Lint run 46810401886).
describe('trigger header gate', () => {
  const undeclared = 'scripts/undeclared.test.ts';
  const reads = `import { readFileSync } from 'node:fs';\nreadFileSync(process.cwd() + '/package.json', 'utf8');`;
  const gates = {
    checkNode: () => ({ ok: true, reason: null }),
    checkDeps: () => ({ ok: true, reason: null }),
    ensureI18n: async () => ({ ok: true, reason: null }),
  };
  const blocking = (files: string[], root: string, isStatic: boolean) =>
    createVerificationPlan(files, {
      root,
      ctTests: [],
      static: isStatic,
    }).blockingTriggerViolations.map((entry: { path: string }) => entry.path);

  it.each([false, true])('blocks a changed undeclared suite (static: %s)', (isStatic) => {
    const root = fixtureRoot({ [undeclared]: reads });
    const plan = createVerificationPlan([undeclared], { root, ctTests: [], static: isStatic });
    expect(plan.blockingTriggerViolations).toEqual([
      {
        path: undeclared,
        message: expect.stringContaining('declares no @verify-changed-triggers:'),
        hint: expect.stringContaining('@verify-changed-exempt: <reason>'),
      },
    ]);
  });

  it.each([false, true])('accepts changed suites with a header (static: %s)', (isStatic) => {
    const declared = 'scripts/declared.test.ts';
    const exempt = 'scripts/exempt.test.ts';
    const root = fixtureRoot({
      [declared]: `// @verify-changed-triggers: package.json\n${reads}`,
      [exempt]: `// @verify-changed-exempt: reads only its fixture\n${reads}`,
    });
    expect(blocking([declared, exempt], root, isStatic)).toEqual([]);
  });

  it.each([false, true])('only warns about an unchanged suite (static: %s)', (isStatic) => {
    const root = fixtureRoot({ [undeclared]: reads, 'src/lib/a.ts': '' });
    expect(blocking(['src/lib/a.ts'], root, isStatic)).toEqual([]);
    if (isStatic) return;
    const plan = createVerificationPlan(['src/lib/a.ts'], { root, ctTests: [] });
    const lines: string[] = [];
    printPlan(plan, true, (line: string) => lines.push(line));
    expect(lines.filter((line) => line.includes('warning'))).toHaveLength(1);
  });

  it.each([...TRIGGER_DETECTOR_FILES].flatMap((file) => [false, true].map((s) => [file, s])))(
    'blocks every violation when %s changes (static: %s)',
    (detector, isStatic) => {
      const root = fixtureRoot({ [undeclared]: reads, [detector]: '' });
      expect(blocking([detector], root, isStatic)).toEqual([undeclared]);
    },
  );

  it.each(['untracked', 'renamed'])('fails on an undeclared suite that is %s', async (kind) => {
    const root = gitRepository();
    const target = kind === 'renamed' ? 'scripts/renamed.test.ts' : undeclared;
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, undeclared), reads);
    if (kind === 'renamed') {
      git(root, 'add', undeclared);
      git(root, 'commit', '-q', '-m', 'an undeclared suite on main');
      trackOriginMain(root);
      git(root, 'checkout', '-q', '-b', 'feature');
      git(root, 'mv', undeclared, target);
      git(root, 'commit', '-q', '-m', 'rename it');
    } else {
      trackOriginMain(root);
    }
    await expect(runCli(['--dry-run'], root, { log: () => {}, ...gates })).rejects.toThrow(
      new RegExp(`\\n  ${target.replaceAll('.', '\\.')}\\n`),
    );
  });

  it.each([[[]], [['--static']], [['--dry-run']], [['--resolved-plan']]])(
    'prints the plan, then fails naming the file and the fix before any check runs (%j)',
    async (argv: string[]) => {
      const root = gitRepository();
      trackOriginMain(root);
      git(root, 'checkout', '-q', '-b', 'feature');
      mkdirSync(join(root, 'scripts'), { recursive: true });
      writeFileSync(join(root, undeclared), reads);
      git(root, 'add', undeclared);
      git(root, 'commit', '-q', '-m', 'add an undeclared suite');
      const lines: string[] = [];
      const planned: unknown[] = [];
      const runPlan = async (plan: unknown) => {
        planned.push(plan);
      };
      await expect(
        runCli(argv, root, { log: (line) => lines.push(line), ...gates, runPlan }),
      ).rejects.toThrow(
        /1 vitest suite\(s\) in this change[\s\S]*lint:verify-changed-triggers[\s\S]*scripts\/undeclared\.test\.ts\n[\s\S]*fix: add `\/\/ @verify-changed-triggers:/,
      );
      expect(lines).toContain(`  - ${undeclared}`);
      expect(planned).toEqual([]);
    },
  );
});

describe('package.json lane selection', () => {
  const manifest = {
    name: 'fixture',
    type: 'module',
    scripts: { lint: 'eslint .', 'test:ct': 'node scripts/run-ct-tests.mjs' },
    dependencies: { svelte: '5.0.0' },
    engines: { node: '>=22' },
  };
  const text = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const withScripts = (scripts: Record<string, string>) =>
    text({ ...manifest, scripts: { ...manifest.scripts, ...scripts } });
  const ids = (plan: { checks: { id: string }[] }) => plan.checks.map((check) => check.id);

  describe('classifyPackageJsonChange', () => {
    it('reports the added, changed and removed script names of a scripts-only edit', () => {
      const { lint: _lint, ...rest } = manifest.scripts;
      const after = text({
        ...manifest,
        scripts: { ...rest, 'test:ct': 'node other.mjs', 'lint:new': 'node new.mjs' },
      });
      expect(classifyPackageJsonChange(text(manifest), after)).toMatchObject({
        kind: 'scripts-only',
        scripts: ['lint', 'lint:new', 'test:ct'],
      });
    });

    it('treats formatting and top-level key order as no change', () => {
      const { scripts, ...rest } = manifest;
      expect(
        classifyPackageJsonChange(text(manifest), JSON.stringify({ scripts, ...rest })),
      ).toMatchObject({ kind: 'scripts-only', scripts: [] });
    });

    it.each([
      ['dependencies', { ...manifest, dependencies: { svelte: '5.1.0' } }],
      ['devDependencies', { ...manifest, devDependencies: { vitest: '4.0.0' } }],
      ['engines', { ...manifest, engines: { node: '>=24' } }],
      ['type', { ...manifest, type: 'commonjs' }],
      ['pnpm', { ...manifest, pnpm: { overrides: { a: '1' } } }],
      [
        'scripts and dependencies',
        { ...manifest, scripts: { lint: 'x' }, dependencies: { svelte: '6.0.0' } },
      ],
    ])('classifies a %s edit as other', (_, after) => {
      expect(classifyPackageJsonChange(text(manifest), text(after)).kind).toBe('other');
    });

    it.each([
      ['unparsable JSON', '{'],
      ['a non-object manifest', '[]'],
      ['a non-object scripts value', text({ ...manifest, scripts: 'lint' })],
    ])('classifies %s as other', (_, after) => {
      expect(classifyPackageJsonChange(text(manifest), after).kind).toBe('other');
    });
  });

  describe('createVerificationPlan', () => {
    function planFor(packageJsonChange?: unknown) {
      const root = fixtureRoot({ 'package.json': text(manifest) });
      return createVerificationPlan(['package.json'], {
        root,
        ctTests: [],
        declaredSuites: [
          { path: 'scripts/reads-package.test.ts', triggers: ['package.json'] },
          { path: 'scripts/unrelated.test.ts', triggers: ['src/other.ts'] },
        ],
        packageJsonChange,
      });
    }

    it('selects the script readers but no full Vitest or CT fallback for a scripts-only edit', () => {
      const plan = planFor(scriptsOnly(['lint:root-spec-stubs']));
      expect(plan.fallbackReasons).toEqual([]);
      expect(ids(plan)).not.toContain('vitest-full');
      expect(ids(plan)).not.toContain('ct-full');
      expect(ids(plan)).not.toContain('svelte-check');
      expect(ids(plan)).not.toContain('build-main');
      expect(ids(plan)).not.toContain('verify-main-runtime-imports');
      expect(ids(plan)).toEqual(
        expect.arrayContaining(['prettier', 'architecture', 'package-scripts', 'knip']),
      );
      const declared = plan.checks.find((check) => check.id === 'vitest-declared');
      expect(declared?.args).toContain('scripts/reads-package.test.ts');
      expect(declared?.args).not.toContain('scripts/unrelated.test.ts');
    });

    const scriptsOnly = (scripts: string[], current: Record<string, string> = {}) => ({
      kind: 'scripts-only',
      scripts,
      current: { ...manifest.scripts, ...current },
    });

    it.each([
      ['test:ct', {}],
      ['pretest:ct', {}],
      ['ct:helper', { 'test:ct': 'node scripts/pnpm-run.mjs ct:helper && node run.mjs' }],
    ])(
      'still selects the full CT suite when %s, which test:ct runs, changes',
      (script, current) => {
        const plan = planFor(scriptsOnly([script], current));
        expect(ids(plan)).toContain('ct-full');
        expect(ids(plan)).not.toContain('vitest-full');
      },
    );

    it.each([
      ['check', 'svelte-check'],
      ['generate:build-config', 'tsc-main'],
      ['build:main', 'build-main'],
      ['build:main', 'verify-main-runtime-imports'],
      ['verify:main-runtime-imports', 'build-main'],
      ['verify:main-runtime-imports', 'verify-main-runtime-imports'],
      ['generate:ipc-channels', 'tsc-preload'],
      ['type-check', 'type-check-wrapper'],
      ['lint:workflows', 'workflows'],
      ['lint:i18n-strings', 'i18n-strings'],
      ['test:ui-invariants', 'vitest-ui-invariants'],
    ])('reruns the lane that runs a changed %s script', (script, lane) => {
      const before = ids(planFor(scriptsOnly(['lint'])));
      expect(before).not.toContain(lane);
      const plan = planFor(scriptsOnly([script]));
      expect(ids(plan)).toContain(lane);
      expect(ids(plan)).not.toContain('vitest-full');
    });

    it('follows script references transitively to the lane that runs them', () => {
      const plan = planFor(
        scriptsOnly(['inner'], {
          check: 'npm run middle',
          middle: 'pnpm run inner && svelte-check',
          inner: 'node x.mjs',
        }),
      );
      expect(ids(plan)).toContain('svelte-check');
    });

    it('runs every unit suite that mentions package.json, declared or not', () => {
      const root = fixtureRoot({
        'package.json': text(manifest),
        'vitest.config.ts': 'export default { test: { exclude: [] } };',
        'scripts/reads-scripts.test.ts': "readFileSync('package.json', 'utf8');",
        'tests/unit/pkg.test.ts': "import pkg from '../../package.json';",
        'scripts/unrelated.test.ts': "readFileSync('README.md', 'utf8');",
        'scripts/reads.visual.spec.ts': "readFileSync('package.json', 'utf8');",
      });
      const plan = createVerificationPlan(['package.json'], {
        root,
        ctTests: [],
        declaredSuites: [],
        packageJsonChange: scriptsOnly(['lint']),
      });
      const declared = plan.checks.find((check) => check.id === 'vitest-declared');
      expect(declared?.args).toEqual(
        expect.arrayContaining(['scripts/reads-scripts.test.ts', 'tests/unit/pkg.test.ts']),
      );
      expect(declared?.args).not.toContain('scripts/unrelated.test.ts');
      expect(declared?.args).not.toContain('scripts/reads.visual.spec.ts');
    });

    it.each([
      ['a dependency edit', { kind: 'other', reason: 'changed dependencies' }],
      ['an unclassified edit', undefined],
    ])('keeps the full Vitest and CT fallback for %s', (_, change) => {
      const plan = planFor(change);
      expect(plan.fallbackReasons).toEqual(['package.json']);
      expect(ids(plan)).toEqual(
        expect.arrayContaining([
          'build-main',
          'verify-main-runtime-imports',
          'vitest-full',
          'ct-full',
          'architecture',
          'package-scripts',
        ]),
      );
    });

    it('keeps other files on their own lanes beside a scripts-only edit', () => {
      const root = fixtureRoot({ 'package.json': text(manifest), 'vitest.config.ts': '' });
      const plan = createVerificationPlan(['package.json', 'vitest.config.ts'], {
        root,
        ctTests: [],
        declaredSuites: [],
        packageJsonChange: { kind: 'scripts-only', scripts: ['lint'], current: manifest.scripts },
      });
      expect(plan.fallbackReasons).toEqual(['vitest.config.ts']);
      expect(ids(plan)).toContain('vitest-full');
    });
  });

  describe('runCli', () => {
    function repository({ origin = true } = {}) {
      const root = gitRepository();
      writeFileSync(join(root, 'package.json'), text(manifest));
      git(root, 'add', 'package.json');
      git(root, 'commit', '-q', '-m', 'manifest');
      if (origin) trackOriginMain(root);
      return root;
    }

    async function dryRun(root: string, argv: string[]) {
      const lines: string[] = [];
      expect(await runCli(['--dry-run', ...argv], root, { log: (line) => lines.push(line) })).toBe(
        0,
      );
      return lines;
    }

    const fallback = (lines: string[]) => lines.some((line) => line.includes('safe fallback'));
    const full = (lines: string[]) =>
      ['vitest run --config vitest.config.ts --maxWorkers=1', 'pnpm run test:ct'].every((command) =>
        lines.some((line) => line.includes(command)),
      );

    it.each([[['package.json']], [[]]])(
      'plans no full suite for an uncommitted scripts-only edit (paths %j)',
      async (argv) => {
        const root = repository();
        writeFileSync(join(root, 'package.json'), withScripts({ 'lint:new': 'node new.mjs' }));
        const lines = await dryRun(root, argv);
        expect(lines).toContain(
          'verify:changed: package.json changes only scripts (lint:new); no full-suite fallback',
        );
        expect(fallback(lines)).toBe(false);
        expect(full(lines)).toBe(false);
      },
    );

    it.each([[['package.json']], [[]]])(
      'keeps the full fallback for an uncommitted dependency edit (paths %j)',
      async (argv) => {
        const root = repository();
        writeFileSync(
          join(root, 'package.json'),
          text({ ...manifest, dependencies: { svelte: '6.0.0' } }),
        );
        const lines = await dryRun(root, argv);
        expect(lines).toContain(
          'verify:changed: package.json changed dependencies; full-suite fallback',
        );
        expect(fallback(lines)).toBe(true);
        expect(full(lines)).toBe(true);
      },
    );

    it.each([[['package.json']], [[]]])(
      'compares a committed branch edit with the origin/main merge-base (paths %j)',
      async (argv) => {
        const root = repository();
        trackOriginMain(root);
        git(root, 'checkout', '-q', '-b', 'feature');
        writeFileSync(
          join(root, 'package.json'),
          text({ ...manifest, dependencies: { svelte: '6.0.0' } }),
        );
        git(root, 'commit', '-q', '-am', 'bump');
        writeFileSync(
          join(root, 'package.json'),
          text({
            ...manifest,
            dependencies: { svelte: '6.0.0' },
            scripts: { ...manifest.scripts, lint: 'x' },
          }),
        );
        const lines = await dryRun(root, argv);
        expect(fallback(lines)).toBe(true);
        expect(full(lines)).toBe(true);
      },
    );

    it('keeps the full fallback for a new package.json with no baseline', async () => {
      const root = gitRepository();
      trackOriginMain(root);
      writeFileSync(join(root, 'package.json'), text(manifest));
      const lines = await dryRun(root, ['package.json']);
      expect(lines).toContain(
        'verify:changed: package.json no package.json at HEAD; full-suite fallback',
      );
      expect(full(lines)).toBe(true);
    });

    function branchWithScriptsEdit() {
      const root = repository({ origin: false });
      git(root, 'checkout', '-q', '-b', 'feature');
      writeFileSync(join(root, 'package.json'), withScripts({ lint: 'x' }));
      git(root, 'commit', '-q', '-am', 'scripts');
      return root;
    }

    it('compares with the merge-base of an explicit --base, ignoring later base commits', async () => {
      const root = branchWithScriptsEdit();
      git(root, 'checkout', '-q', 'main');
      writeFileSync(join(root, 'package.json'), text({ ...manifest, engines: { node: '>=99' } }));
      git(root, 'commit', '-q', '-am', 'main moves on');
      git(root, 'checkout', '-q', 'feature');
      for (const argv of [
        ['--base', 'main'],
        ['--base', 'main', 'package.json'],
      ]) {
        const lines = await dryRun(root, argv);
        expect(lines, argv.join(' ')).toContain(
          'verify:changed: package.json changes only scripts (lint); no full-suite fallback',
        );
        expect(fallback(lines)).toBe(false);
      }
    });

    it('keeps the full fallback for explicit paths when origin/main cannot be compared', async () => {
      const root = branchWithScriptsEdit();
      writeFileSync(join(root, 'package.json'), withScripts({ lint: 'y' }));
      const lines = await dryRun(root, ['package.json']);
      expect(lines.some((line) => line.includes('baseline unresolved'))).toBe(true);
      expect(full(lines)).toBe(true);
    });

    it('compares uncommitted edits with HEAD when no base can be compared and no paths are given', async () => {
      const root = branchWithScriptsEdit();
      writeFileSync(join(root, 'package.json'), withScripts({ lint: 'y' }));
      const lines = await dryRun(root, []);
      expect(lines).toContain(
        'verify:changed: package.json changes only scripts (lint); no full-suite fallback',
      );
    });
  });
});
