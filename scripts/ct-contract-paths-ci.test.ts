// @verify-changed-triggers: .github/workflows/intent-pr.yml, scripts/ct-contract-paths.mjs,
//   playwright/ct-spec-pattern.mjs, .github/workflows/browser-tests.yml,
//   .github/workflows/nightly-browser-tests.yml, scripts/browser-test-artifacts.mjs,
//   .github/workflows/preview-load.yml
// @vitest-environment node

/**
 * CI wiring of the browser-suite relevance checks and the CI Gate.
 *
 * Component tests no longer run on PRs or in the merge queue: the full suite
 * runs nightly and on manual dispatch (nightly-browser-tests.yml), so
 * intent-pr.yml neither runs `scripts/ct-contract-paths.mjs` (still used
 * locally by `verify:changed`) nor gates on a CT job. The root Playwright,
 * Electron and portable-fixture relevance steps and the gate script are
 * extracted from the workflow and executed under bash across a scenario
 * table, and the job `if:` expressions are evaluated the same way, so the
 * assertions hold against runtime behaviour rather than source spelling.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_ARTIFACTS } from './browser-test-artifacts.mjs';

const WORKFLOW_PATH = '.github/workflows/intent-pr.yml';
const MODULE_PATH = 'scripts/ct-contract-paths.mjs';
// The module's one local import; the workflow runs in a full checkout.
const SPEC_PATTERN_PATH = 'playwright/ct-spec-pattern.mjs';
const ROOT_PLAYWRIGHT_OUTPUT = 'needs.release-fast-path.outputs.root_playwright_required';
const FAST_PATH_OUTPUT = 'needs.release-fast-path.outputs.fast_path';
const ELECTRON_OUTPUT = 'needs.release-fast-path.outputs.electron_required';
const DEPENDENCY_OUTPUT = 'needs.release-fast-path.outputs.dependency_changed';

const workflow = readFileSync(resolve(WORKFLOW_PATH), 'utf-8');
const workflowLines = workflow.split('\n');

const isComment = (text: string) => text.trim().startsWith('#');

// Top-level job blocks live at a two-space indent under `jobs:`.
function jobLines(name: string, lines = workflowLines): string[] {
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) throw new Error(`job ${name} not found in ${WORKFLOW_PATH}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((text) => /^ {2}[\w-]+:/.test(text));
  return rest.slice(0, end === -1 ? rest.length : end);
}

function jobField(lines: string[], key: string): string {
  const line = lines.find((text) => text.startsWith(`    ${key}:`));
  if (!line) throw new Error(`field ${key} not found`);
  return line.slice(`    ${key}:`.length).trim();
}

// Body of a `run: |` block for the named step, dedented to column 0.
function stepRunBlock(lines: string[], stepName: string): string {
  const step = lines.indexOf(`      - name: ${stepName}`);
  if (step === -1) throw new Error(`step ${stepName} not found`);
  const run = lines.findIndex((text, index) => index > step && text === '        run: |');
  if (run === -1) throw new Error(`step ${stepName} has no run block`);
  const body: string[] = [];
  for (const text of lines.slice(run + 1)) {
    if (text.trim() !== '' && !text.startsWith('          ')) break;
    body.push(text.slice(10));
  }
  return body.join('\n');
}

const temporaryPaths: string[] = [];
afterEach(() => {
  for (const path of temporaryPaths.splice(0)) rmSync(path, { recursive: true, force: true });
});

function temporaryDirectory(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  temporaryPaths.push(root);
  return root;
}

function bash(script: string, env: Record<string, string>, cwd: string) {
  const result = spawnSync('bash', ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: cwd, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitFile(root: string, file: string, content: string) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  git(root, 'add', file);
  git(root, 'commit', '-q', '-m', `add ${file}`);
}

// A checkout shaped like the release-fast-path job: the real module under
// scripts/ (plus the shared spec-pattern module it imports) committed in the
// base, and one head commit on top of it. Extra `headFiles` land in the same
// head commit (`git diff --name-only` lists the commit's paths in sorted
// order), so the base..head diff names exactly the head files.
// Head-commit content for a fixture path. JSON files get valid JSON: a
// committed `package.json` sits in the matcher's cwd, and Node (under a host
// `--require` preload, e.g. an APM injector) fails to start on an invalid one,
// which would exercise the crash fallback instead of the path match.
function headContent(file: string) {
  return file.endsWith('.json') ? '{}\n' : '// head';
}

function checkoutWith(headFile: string, moduleSource?: string, headFiles: string[] = []) {
  const root = temporaryDirectory('ct-contract-paths-ci-');
  git(root, 'init', '-q');
  // Detached maintenance can remove a lock during rmSync and leave the fixture behind.
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'user.name', 'ct-contract-paths-ci test');
  git(root, 'config', 'user.email', 'ct-contract-paths-ci@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'playwright'), { recursive: true });
  copyFileSync(resolve(SPEC_PATTERN_PATH), join(root, SPEC_PATTERN_PATH));
  if (moduleSource === undefined) copyFileSync(resolve(MODULE_PATH), join(root, MODULE_PATH));
  else writeFileSync(join(root, MODULE_PATH), moduleSource);
  git(root, 'add', MODULE_PATH, SPEC_PATTERN_PATH);
  commitFile(root, 'src/base.ts', '');
  const base = git(root, 'rev-parse', 'HEAD');
  for (const file of headFiles) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, headContent(file));
  }
  if (headFiles.length > 0) git(root, 'add', '--all');
  commitFile(root, headFile, headContent(headFile));
  return { root, base };
}

// Enough paths that the diff listing exceeds the pipe buffer (64 KiB on
// Linux): the relevance step pipes it through grep, and a grep that stops
// reading at the first match leaves the writer with SIGPIPE under pipefail.
const LARGE_DIFF_FILLER = Array.from(
  { length: 2000 },
  (_, i) => `src/features/example/long/component-${String(i).padStart(5, '0')}.svelte`,
);

// Deletes `file` (committed by the base) in a head commit on top of it.
function checkoutDeleting(file: string) {
  const root = temporaryDirectory('ct-contract-paths-ci-');
  git(root, 'init', '-q');
  // Detached maintenance can remove a lock during rmSync and leave the fixture behind.
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'user.name', 'ct-contract-paths-ci test');
  git(root, 'config', 'user.email', 'ct-contract-paths-ci@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  commitFile(root, file, '// base');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'rm', '-q', file);
  git(root, 'commit', '-q', '-m', `delete ${file}`);
  return { root, base };
}

describe('disposable Git fixture ownership', () => {
  it.each(['addition', 'deletion'] as const)(
    'does not launch automatic maintenance for a %s checkout',
    (change) => {
      const trace = join(temporaryDirectory('ct-fixture-trace-'), 'events.json');
      // Exercise the real Git process tree without the developer's Git config.
      vi.stubEnv('GIT_CONFIG_GLOBAL', devNull);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      vi.stubEnv('GIT_TRACE2_EVENT', trace);
      try {
        if (change === 'addition') checkoutWith('test/example.spec.ts');
        else checkoutDeleting('test/example.spec.ts');

        const children = readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { event: string; argv?: string[] })
          .filter((event) => event.event === 'child_start')
          .map((event) => event.argv ?? []);
        // A synchronous commit waits for its direct child, but detached Git
        // housekeeping can still remove locks/objects during fixture cleanup.
        expect(
          children.filter((argv) => argv.includes('maintenance') || argv.includes('gc')),
        ).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

// The `outputs:` block of a job, one line per output.
function jobOutputs(lines: string[]): string[] {
  const outputs = lines.indexOf('    outputs:');
  expect(outputs).toBeGreaterThan(-1);
  return lines
    .slice(outputs + 1)
    .filter((text, index, rest) => rest.slice(0, index + 1).every((t) => t.startsWith('      ')));
}

const releaseFastPath = jobLines('release-fast-path');
const testPlaywright = jobLines('test-playwright');
const testElectron = jobLines('test-electron');
const gate = jobLines('gate');
const browserWorkflow = readFileSync(resolve('.github/workflows/browser-tests.yml'), 'utf8').split(
  '\n',
);
const nightlyWorkflow = readFileSync(
  resolve('.github/workflows/nightly-browser-tests.yml'),
  'utf8',
).split('\n');

describe(`${WORKFLOW_PATH} runs no component tests`, () => {
  it('has no CT job, CT relevance step or CT output', () => {
    for (const job of ['test-ct', 'test-ct-affected', 'test-ct-changed'])
      expect(workflowLines).not.toContain(`  ${job}:`);
    const code = workflowLines.filter((text) => !isComment(text)).join('\n');
    expect(code).not.toContain(MODULE_PATH);
    expect(code).not.toContain('ct-changed-specs.mjs');
    expect(code).not.toMatch(/\bct_(required|affected_specs|affected_over_budget)\b/);
    expect(code).not.toContain('CT_REQUIRED');
    expect(releaseFastPath).not.toContain('      - name: Evaluate CT relevance');
  });

  it('keeps the gate off every CT job', () => {
    const start = gate.indexOf('    needs:');
    const end = gate.findIndex((text, index) => index > start && text.trim() === ']');
    const needs = gate.slice(start, end).map((text) => text.trim());
    expect(needs).not.toContain('test-ct,');
    expect(needs).not.toContain('test-ct-affected,');
    expect(gate.join('\n')).not.toContain('needs.test-ct');
  });

  it('still runs the full CT suite nightly and on manual dispatch', () => {
    const nightly = jobLines('test-ct', nightlyWorkflow);
    expect(jobField(nightly, 'uses')).toBe('./.github/workflows/browser-tests.yml');
    expect(nightly).toContain('      suite: ct');
    expect(nightlyWorkflow).toContain("    - cron: '17 2 * * *'");
    expect(nightlyWorkflow).toContain('  workflow_dispatch:');
  });
});

describe(`${WORKFLOW_PATH} computes root Playwright relevance in release-fast-path`, () => {
  const STEP_NAME = 'Evaluate root Playwright relevance';

  it('exposes the step result as the root_playwright_required job output', () => {
    const output = jobOutputs(releaseFastPath).find((text) =>
      text.trim().startsWith('root_playwright_required:'),
    );
    expect(output).toBeDefined();
    const stepId = /steps\.([\w-]+)\.outputs\.root_playwright_required/.exec(output!)?.[1];
    expect(stepId).toBeDefined();
    const step = releaseFastPath.indexOf(`      - name: ${STEP_NAME}`);
    expect(step).toBeGreaterThan(-1);
    expect(releaseFastPath[step + 1]).toBe(`        id: ${stepId}`);
  });

  describe(`${STEP_NAME} step`, () => {
    const script = stepRunBlock(releaseFastPath, STEP_NAME);

    const runStep = (root: string, base: string) => {
      const output = join(root, 'github-output');
      writeFileSync(output, '');
      const result = bash(script, { BASE_SHA: base, GITHUB_OUTPUT: output }, root);
      return { ...result, output: readFileSync(output, 'utf8').trim() };
    };

    it.each([
      ['a root spec', 'test/agent-avatar.spec.ts'],
      ['a root snapshot', 'test/agent-avatar.spec.ts-snapshots/stack-light-chromium-linux.png'],
      ['a root harness helper', 'test/helpers/harness.ts'],
      ['a nested root fixture', 'test/fixtures/nested/data.json'],
      ['the root Playwright config', 'playwright.config.ts'],
      ['the root spec pattern module', 'playwright/root-spec-pattern.mjs'],
      ['the CT spec pattern module the root one builds on', 'playwright/ct-spec-pattern.mjs'],
    ])('writes root_playwright_required=true when the diff adds %s', (_name, file) => {
      const { root, base } = checkoutWith(file);
      const result = runStep(root, base);
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe('root_playwright_required=true');
    });

    it('writes root_playwright_required=true when the diff deletes a root spec', () => {
      const { root, base } = checkoutDeleting('test/removed.spec.ts');
      const result = runStep(root, base);
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe('root_playwright_required=true');
    });

    // Regression: playwright.config.ts sorts before src/, so it is the first
    // line grep sees; the step used to report false on this diff under
    // pipefail whenever printf was still writing when grep -q exited.
    it('writes root_playwright_required=true when the config leads a diff larger than the pipe buffer', () => {
      const { root, base } = checkoutWith('playwright.config.ts', undefined, LARGE_DIFF_FILLER);
      const listing = git(root, 'diff', '--name-only', base, 'HEAD');
      expect(listing.split('\n')[0]).toBe('playwright.config.ts');
      expect(Buffer.byteLength(listing)).toBeGreaterThan(65536);
      for (let attempt = 0; attempt < 5; attempt++) {
        const result = runStep(root, base);
        expect(result.status, result.stderr).toBe(0);
        expect(result.output, `attempt ${attempt}`).toBe('root_playwright_required=true');
      }
    });

    it('writes root_playwright_required=false on a diff larger than the pipe buffer with no root path', () => {
      const { root, base } = checkoutWith(
        'src/features/agent/view.svelte',
        undefined,
        LARGE_DIFF_FILLER,
      );
      const result = runStep(root, base);
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe('root_playwright_required=false');
    });

    it.each([
      ['a .svelte component only', 'src/features/agent/view.svelte'],
      ['a CT spec under src/', 'src/lib/components/ui/button/button.keyboard.ct.spec.ts'],
      ['a src/ path containing test/', 'src/test/helpers.ts'],
      ['a test-prefixed sibling directory', 'test-results/last-run.json'],
      ['the CT Playwright config', 'playwright-ct.config.ts'],
      ['a file merely named like the config', 'playwright.config.ts.bak'],
      ['another playwright/ source', 'playwright/ct-port.ts'],
      ['a spec pattern module test', 'playwright/root-spec-pattern.test.ts'],
      ['a CT-contract path', 'src/lib/styles/tokens.css'],
    ])('writes root_playwright_required=false when the diff touches %s', (_name, file) => {
      const { root, base } = checkoutWith(file);
      const result = runStep(root, base);
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe('root_playwright_required=false');
    });

    it('requires the suite when git diff fails (fail-safe)', () => {
      const { root } = checkoutWith('src/features/agent/view.svelte');
      const result = runStep(root, '0000000000000000000000000000000000000000');
      expect(result.status).toBe(0);
      expect(result.output).toBe('root_playwright_required=true');
    });
  });
});

type Context = {
  event: string;
  rootPlaywrightRequired: string;
  fastPath: string;
  route: string;
  linuxBurst?: string;
  cancelled?: boolean;
  failed?: boolean;
  electronRequired?: string;
  dependencyChanged?: string;
  suite?: string;
  fork?: boolean;
  shard?: number;
  buildOutcome?: string;
};

// Evaluates a workflow `if:` expression built from `!cancelled()`, context
// lookups, string literals, ==/!=, &&, ||, and parentheses — the only forms the
// browser-suite conditions may use — against a substituted context.
function evaluateCondition(expression: string, context: Context): boolean {
  const lookups: Record<string, string> = {
    'github.event_name': context.event,
    [ROOT_PLAYWRIGHT_OUTPUT]: context.rootPlaywrightRequired,
    [FAST_PATH_OUTPUT]: context.fastPath,
    'needs.route.result': context.route,
    'needs.route.outputs.linux_burst': context.linuxBurst ?? 'false',
    [ELECTRON_OUTPUT]: context.electronRequired ?? 'false',
    [DEPENDENCY_OUTPUT]: context.dependencyChanged ?? 'false',
    'inputs.suite': context.suite ?? '',
    'github.event.pull_request.head.repo.full_name': context.fork
      ? 'someone/fork'
      : 'intent-hq/cloudlands-fe',
    'github.repository': 'intent-hq/cloudlands-fe',
    'steps.ct-build.outcome': context.buildOutcome ?? 'success',
  };
  let source = expression.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
  source = source
    .replaceAll('cancelled()', String(context.cancelled ?? false))
    .replaceAll('failure()', String(context.failed ?? false))
    .replaceAll('always()', 'true')
    .replaceAll('matrix.shard', String(context.shard ?? 1));
  for (const [name, value] of Object.entries(lookups)) {
    source = source.replaceAll(name, JSON.stringify(value));
  }
  source = source.replaceAll('!=', ' NE ').replaceAll('==', '===').replaceAll(' NE ', '!==');
  const residue = source.replace(/"[^"]*"|'[^']*'|true|false|===|!==|&&|\|\||[!()\d\s]/g, '');
  if (residue !== '') throw new Error(`unsupported token(s) in if: expression: ${residue}`);
  return Boolean(new Function(`return (${source});`)());
}

describe(`${WORKFLOW_PATH} detects dependency changes in release-fast-path`, () => {
  const STEP_NAME = 'Evaluate dependency change';

  it('exposes the step result as the dependency_changed job output', () => {
    const output = jobOutputs(releaseFastPath).find((text) =>
      text.trim().startsWith('dependency_changed:'),
    );
    const stepId = /steps\.([\w-]+)\.outputs\.dependency_changed/.exec(output ?? '')?.[1];
    expect(stepId).toBeDefined();
    const step = releaseFastPath.indexOf(`      - name: ${STEP_NAME}`);
    expect(step).toBeGreaterThan(-1);
    expect(releaseFastPath[step + 1]).toBe(`        id: ${stepId}`);
  });

  const runStep = (root: string, env: Record<string, string>) => {
    const output = join(root, 'github-output');
    writeFileSync(output, '');
    const result = bash(
      stepRunBlock(releaseFastPath, STEP_NAME),
      { GITHUB_OUTPUT: output, ...env },
      root,
    );
    return { ...result, output: readFileSync(output, 'utf8').trim() };
  };

  it.each([
    ['package.json', true],
    ['pnpm-lock.yaml', true],
    ['src/features/agent/view.svelte', false],
    ['test/agent-avatar.spec.ts', false],
    ['playwright.config.ts', false],
    ['packages/nested/package.json', false],
    ['package.json.bak', false],
    ['.github/workflows/intent-pr.yml', false],
  ])('classifies %s as dependency_changed=%s', (file, changed) => {
    const { root, base } = checkoutWith(file);
    const result = runStep(root, { BASE_SHA: base });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout, 'classified by the matcher, not its fallback').not.toContain(
      '(fail-safe)',
    );
    expect(result.output).toBe(`dependency_changed=${changed}`);
  });

  it('reports a change when the lockfile is deleted', () => {
    const { root, base } = checkoutDeleting('pnpm-lock.yaml');
    const result = runStep(root, { BASE_SHA: base });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe('dependency_changed=true');
  });

  it('reports a change when git diff fails (fail-safe)', () => {
    const { root } = checkoutWith('src/features/agent/view.svelte');
    const result = runStep(root, { BASE_SHA: '0000000000000000000000000000000000000000' });
    expect(result.status).toBe(0);
    expect(result.output).toBe('dependency_changed=true');
  });

  it('reports a change when the matcher crashes (fail-safe)', () => {
    const { root, base } = checkoutWith('src/features/agent/view.svelte');
    const bin = join(root, 'crash-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = runStep(root, { BASE_SHA: base, PATH: `${bin}:${process.env.PATH ?? ''}` });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe('dependency_changed=true');
  });
});

describe('test-playwright runs on root-relevant merge_group entries and dependency PRs', () => {
  const condition = jobField(testPlaywright, 'if');

  it('depends on release-fast-path and route', () => {
    const needs = jobField(testPlaywright, 'needs');
    expect(needs).toContain('release-fast-path');
    expect(needs).toContain('route');
  });

  it('is keyed on root_playwright_required and dependency_changed', () => {
    expect(condition).toContain(ROOT_PLAYWRIGHT_OUTPUT);
    expect(condition).toContain(DEPENDENCY_OUTPUT);
  });

  const ok: Context = {
    event: 'merge_group',
    rootPlaywrightRequired: 'true',
    fastPath: 'false',
    route: 'success',
  };
  it.each<[string, Partial<Context>, boolean]>([
    ['root-relevant queue (test/** or playwright.config.ts)', {}, true],
    ['ordinary queue', { rootPlaywrightRequired: 'false' }, false],
    ['release-shaped queue touching package.json', { fastPath: 'true' }, false],
    [
      'queue whose relevance output is empty (fork / failed job)',
      { rootPlaywrightRequired: '' },
      false,
    ],
    ['queue whose route failed', { route: 'failure' }, false],
    ['fork queue whose route is skipped', { route: 'skipped' }, false],
    ['cancelled queue', { cancelled: true }, false],
    [
      'PR with empty outputs',
      { event: 'pull_request', rootPlaywrightRequired: '', fastPath: '' },
      false,
    ],
    [
      'pull_request whose route failed',
      { event: 'pull_request', rootPlaywrightRequired: '', fastPath: '', route: 'failure' },
      false,
    ],
    [
      'release-shaped pull_request entry',
      { event: 'pull_request', rootPlaywrightRequired: 'true', fastPath: 'true' },
      false,
    ],
    [
      'non-release pull_request entry with computed outputs',
      { event: 'pull_request', rootPlaywrightRequired: 'false', fastPath: 'false' },
      false,
    ],
    [
      'root-relevant pull_request',
      { event: 'pull_request', rootPlaywrightRequired: 'true' },
      false,
    ],
    [
      'dependency pull_request',
      { event: 'pull_request', rootPlaywrightRequired: 'true', dependencyChanged: 'true' },
      true,
    ],
    [
      'release-shaped dependency pull_request',
      { event: 'pull_request', dependencyChanged: 'true', fastPath: 'true' },
      false,
    ],
    [
      'dependency pull_request whose route failed',
      { event: 'pull_request', dependencyChanged: 'true', route: 'failure' },
      false,
    ],
    [
      'fork dependency pull_request (route skipped)',
      { event: 'pull_request', dependencyChanged: 'true', route: 'skipped', fork: true },
      false,
    ],
    [
      'cancelled dependency pull_request',
      { event: 'pull_request', dependencyChanged: 'true', cancelled: true },
      false,
    ],
    [
      'pull_request with empty dependency output',
      { event: 'pull_request', dependencyChanged: '' },
      false,
    ],
  ])('%s → runs=%s', (_name, overrides, expected) => {
    expect(evaluateCondition(condition, { ...ok, ...overrides })).toBe(expected);
  });
});

describe('portable fixture relevance', () => {
  const script = stepRunBlock(releaseFastPath, 'Evaluate portable fixture relevance');
  it.each([
    ['src/features/dev-console/TrafficInspector.test.ts', true],
    ['src/features/backend/main/backend-connection.test.ts', true],
    ['src/features/backend/main/__tests__/isolated-test-package.test.ts', true],
    ['src/main/isolated-test-profile.test.ts', true],
    ['src/test/fixtures/isolated-profile-home.ts', true],
    ['.github/workflows/intent-pr.yml', true],
    ['src/other.test.ts', false],
  ])('classifies %s without requiring unrelated native suites', (file, required) => {
    const { root, base } = checkoutWith(file);
    const output = join(root, 'github-output');
    const result = bash(script, { BASE_SHA: base, GITHUB_OUTPUT: output }, root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf8').trim()).toBe(`portable_fixtures_required=${required}`);
  });

  it('requires native tests if the diff cannot be read', () => {
    const { root } = checkoutWith('src/other.ts');
    const output = join(root, 'github-output');
    const result = bash(script, { BASE_SHA: 'missing-ref', GITHUB_OUTPUT: output }, root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf8').trim()).toBe('portable_fixtures_required=true');
  });
});

// A relevance matcher that crashes (Node startup failure under a host
// --require preload, an invalid package.json, a grep error) must require its
// suite, never skip it: only the matcher's explicit no-match status may
// report false (intent-hq/intent#8299).
describe('relevance matchers fail safe when the matcher itself crashes', () => {
  // Shadows `name` on PATH with a stub that exits `status`, so the crash does
  // not depend on the host's Node or grep.
  function crashingTool(root: string, name: string, status: number) {
    const bin = join(root, 'crash-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} crashed" >&2\nexit ${status}\n`, {
      mode: 0o755,
    });
    return `${bin}:${process.env.PATH ?? ''}`;
  }

  function runStep(stepName: string, root: string, env: Record<string, string>) {
    const output = join(root, 'github-output');
    writeFileSync(output, '');
    const result = bash(
      stepRunBlock(releaseFastPath, stepName),
      { GITHUB_OUTPUT: output, ...env },
      root,
    );
    return { ...result, output: readFileSync(output, 'utf8').trim() };
  }

  const NODE_STEPS = [
    ['Evaluate root Playwright relevance', 'root_playwright_required'],
    ['Evaluate Electron relevance', 'electron_required'],
  ] as const;

  it.each(NODE_STEPS)('%s requires the suite when node exits 1', (stepName, key) => {
    const { root, base } = checkoutWith('src/features/agent/view.svelte');
    const result = runStep(stepName, root, { BASE_SHA: base, PATH: crashingTool(root, 'node', 1) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe(`${key}=true`);
  });

  it.each(NODE_STEPS)(
    '%s requires the suite when a NODE_OPTIONS preload throws',
    (stepName, key) => {
      const { root, base } = checkoutWith('src/features/agent/view.svelte');
      const preload = join(root, 'throwing-preload.cjs');
      writeFileSync(preload, "throw new Error('preload failed');\n");
      const result = runStep(stepName, root, {
        BASE_SHA: base,
        NODE_OPTIONS: `--require ${preload}`,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe(`${key}=true`);
    },
  );

  it.each(NODE_STEPS)('%s still reports false on a genuine no-match', (stepName, key) => {
    const { root, base } = checkoutWith('src/features/agent/view.svelte');
    const result = runStep(stepName, root, { BASE_SHA: base });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe(`${key}=false`);
  });

  it('portable fixture relevance requires native tests when grep errors', () => {
    const { root, base } = checkoutWith('src/other.ts');
    const result = runStep('Evaluate portable fixture relevance', root, {
      BASE_SHA: base,
      PATH: crashingTool(root, 'grep', 2),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe('portable_fixtures_required=true');
  });
});

describe('preview load relevance', () => {
  const STEP = 'Evaluate preview load relevance';

  function classify(file: string, env: Record<string, string> = {}) {
    const { root, base } = checkoutWith(file);
    const output = join(root, 'github-output');
    writeFileSync(output, '');
    const result = bash(
      stepRunBlock(releaseFastPath, STEP),
      { BASE_SHA: base, GITHUB_OUTPUT: output, ...env },
      root,
    );
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(output, 'utf8').trim();
  }

  it.each([
    ['src/lib/components/workspace/sidebar-tabs.preview.svelte', true],
    ['src/store/renderer/store.ts', true],
    ['src/lib/component-catalog/CatalogScene.svelte', true],
    ['scripts/sandbox/preview-load-baseline.json', true],
    ['vite.config.mjs', true],
    ['pnpm-lock.yaml', true],
    ['.github/workflows/preview-load.yml', true],
    ['scripts/script-args.mjs', true],
    ['messages/en.json', true],
    ['project.inlang/settings.json', true],
    ['tailwind.config.js', true],
    ['postcss.config.mjs', true],
    ['tsconfig.json', true],
    ['patches/svelte.patch', true],
    ['.github/actions/pnpm-store-cache/action.yml', true],
    ['src/main/index.ts', false],
    ['docs/notes.md', false],
    ['scripts/release-pr-fast-path.mjs', false],
  ])('%s -> %s', (file, required) => {
    expect(classify(file)).toBe(`preview_load_required=${required}`);
  });

  it('requires the check when the matcher crashes', () => {
    const root = temporaryDirectory('preview-load-crash-');
    const bin = join(root, 'crash-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(classify('docs/notes.md', { PATH: `${bin}:${process.env.PATH ?? ''}` })).toBe(
      'preview_load_required=true',
    );
  });
});

describe('authored browser tests require their complete PR suites', () => {
  it.each([
    ['Evaluate root Playwright relevance', 'root_playwright_required', 'test/example.spec.ts'],
    [
      'Evaluate root Playwright relevance',
      'root_playwright_required',
      'test/example.spec.ts-snapshots/result.png',
    ],
    ['Evaluate Electron relevance', 'electron_required', 'test/electron-browser-lifetime.spec.ts'],
    [
      'Evaluate Electron relevance',
      'electron_required',
      'test/fixtures/browser-lifetime/Harness.svelte',
    ],
    ...['café', 'a"quote', 'a\\backslash', 'a\ttab', 'a\nnewline'].flatMap((name) => [
      ['Evaluate root Playwright relevance', 'root_playwright_required', `test/${name}.spec.ts`],
      [
        'Evaluate Electron relevance',
        'electron_required',
        `test/fixtures/browser-lifetime/${name}.svelte`,
      ],
    ]),
  ])('classifies additions, edits and moves: %s / %s / %s', (step, outputKey, file) => {
    const script = stepRunBlock(releaseFastPath, step);
    const { root, base: originalBase } = checkoutWith(file);
    git(root, 'config', 'core.quotePath', 'true');
    let base = originalBase;
    for (const change of ['add', 'edit', 'rename']) {
      if (change === 'edit') {
        base = git(root, 'rev-parse', 'HEAD');
        commitFile(root, file, '// edited browser test');
      } else if (change === 'rename') {
        base = git(root, 'rev-parse', 'HEAD');
        // Renaming out of a watched directory must still require the suite.
        git(root, 'mv', file, 'renamed-test.txt');
        git(root, 'commit', '-q', '-m', 'move browser test');
      }
      const output = join(root, 'github-output');
      writeFileSync(output, '');
      const result = bash(script, { BASE_SHA: base, GITHUB_OUTPUT: output }, root);
      expect(result.status, `${change}: ${result.stderr}`).toBe(0);
      expect(readFileSync(output, 'utf8').trim(), change).toBe(`${outputKey}=true`);
    }
  });

  it.each([
    ['Evaluate root Playwright relevance', 'root_playwright_required'],
    ['Evaluate Electron relevance', 'electron_required'],
  ])('does not split a newline in an irrelevant filename: %s', (step, outputKey) => {
    const { root, base } = checkoutWith('src/irrelevant\ntest/electron-browser-lifetime.spec.ts');
    const output = join(root, 'github-output');
    const result = bash(
      stepRunBlock(releaseFastPath, step),
      { BASE_SHA: base, GITHUB_OUTPUT: output },
      root,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf8').trim()).toBe(`${outputKey}=false`);
  });

  it.each([
    ['playwright.manual.config.ts', true],
    ['playwright.config.ts', true],
    ['playwright/root-spec-pattern.mjs', true],
    ['playwright/ct-spec-pattern.mjs', true],
    ['playwright/app-stubs/navigation.ts', true],
    ['test/vite-harness-cache.mjs', true],
    ['test/fixtures/browser-lifetime/main.cjs', true],
    ['test/fixtures/repository-checkout/playwright.config.ts', true],
    ['test/fixtures/repository-checkout/main.ts', true],
    ['test/fixtures/dock-placement-native/placement.electron.ts', true],
    ['src/features/backend/main/repository-checkout-feed.ts', true],
    ['src/lib/client/live/repository-checkout-transport.ts', true],
    ['src/shared/types/repository-checkout.ts', true],
    ['src/shared/dock-placement.ts', true],
    ['src/main/ipc-schemas.ts', true],
    ['test/fixtures/pr-monitor-native/main.ts', true],
    ['test/fixtures/pr-monitor-native/monitor.electron.ts', true],
    ['test/fixtures/pr-monitor-native/playwright.config.ts', true],
    ['src/features/backend/main/pr-monitor-lifecycle.ts', true],
    ['src/features/backend/main/backend.ipc.ts', true],
    ['src/features/backend/main/json-rpc-client.ts', true],
    ['src/lib/client/live/pr-monitor-transport.ts', true],
    ['src/lib/client/live/electron-ipc-transport.ts', true],
    ['src/shared/types/pr-monitor.ts', true],
    ['src/preload/index.template.ts', true],
    ['.github/workflows/browser-tests.yml', true],
    ['.github/workflows/intent-pr.yml', true],
    ['package.json', true],
    ['pnpm-lock.yaml', true],
    ['svelte.config.js', true],
    ['test/unrelated.spec.ts', false],
    ['src/features/browser/view.svelte', false],
    ['playwright-ct.config.ts', false],
    ['test/fixtures/browser-lifetime-other/main.cjs', false],
    ['test/fixtures/repository-checkout-other/main.ts', false],
    ['test/fixtures/dock-placement-native-other/placement.electron.ts', false],
    ['test/fixtures/pr-monitor-native-other/main.ts', false],
  ])('classifies Electron setup path %s as required=%s', (file, required) => {
    const { root, base } = checkoutWith(file);
    const output = join(root, 'github-output');
    const result = bash(
      stepRunBlock(releaseFastPath, 'Evaluate Electron relevance'),
      { BASE_SHA: base, GITHUB_OUTPUT: output },
      root,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout, 'classified by the matcher, not its crash fallback').not.toContain(
      '(fail-safe)',
    );
    expect(readFileSync(output, 'utf8').trim()).toBe(`electron_required=${required}`);
  });

  it('requires Electron if the relevance diff cannot be read', () => {
    const root = temporaryDirectory('electron-relevance-');
    const output = join(root, 'github-output');
    const result = bash(
      stepRunBlock(releaseFastPath, 'Evaluate Electron relevance'),
      { BASE_SHA: 'missing', GITHUB_OUTPUT: output },
      root,
    );
    expect(result.status).toBe(0);
    expect(readFileSync(output, 'utf8').trim()).toBe('electron_required=true');
  });

  it.each([
    'package.json',
    'pnpm-lock.yaml',
    'svelte.config.js',
    'playwright/app-stubs/navigation.ts',
  ])('requires the root suite for shared setup %s', (file) => {
    const { root, base } = checkoutWith(file);
    const output = join(root, 'github-output');
    const result = bash(
      stepRunBlock(releaseFastPath, 'Evaluate root Playwright relevance'),
      { BASE_SHA: base, GITHUB_OUTPUT: output },
      root,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout, 'classified by the matcher, not its crash fallback').not.toContain(
      '(fail-safe)',
    );
    expect(readFileSync(output, 'utf8').trim()).toBe('root_playwright_required=true');
  });
});

describe('selective Electron queue routing', () => {
  const ok: Context = {
    event: 'merge_group',
    rootPlaywrightRequired: 'false',
    electronRequired: 'true',
    fastPath: 'false',
    route: 'success',
  };
  it.each<[string, Partial<Context>, boolean]>([
    ['lifetime tests changed', {}, true],
    ['ordinary queue', { electronRequired: 'false' }, false],
    ['missing relevance output', { electronRequired: '' }, false],
    ['release-shaped queue', { fastPath: 'true' }, false],
    ['route failed', { route: 'failure' }, false],
    ['cancelled queue', { cancelled: true }, false],
    ['queue with relevant changes', { event: 'pull_request' }, false],
    ['queue with empty outputs', { event: 'pull_request', electronRequired: '' }, false],
  ])('%s → runs=%s', (_name, context, expected) => {
    expect(evaluateCondition(jobField(testElectron, 'if'), { ...ok, ...context })).toBe(expected);
  });
});

describe('shared browser jobs and nightly routing', () => {
  const suites = [
    ['test-ct', 'ct'],
    ['test-playwright', 'root'],
    ['test-electron', 'electron'],
  ];
  const context: Context = {
    event: 'pull_request',
    rootPlaywrightRequired: 'true',
    electronRequired: 'true',
    fastPath: 'false',
    route: 'success',
  };

  it('schedules complete nightly and manual runs without filter inputs', () => {
    const triggers = nightlyWorkflow.slice(
      nightlyWorkflow.indexOf('on:') + 1,
      nightlyWorkflow.indexOf('permissions:'),
    );
    expect(triggers.filter((line) => /^ {2}\w+:/.test(line)).map((line) => line.trim())).toEqual([
      'schedule:',
      'workflow_dispatch:',
    ]);
    expect(triggers.filter((line) => line.includes('cron:')).map((line) => line.trim())).toEqual([
      "- cron: '17 2 * * *'",
    ]);
    expect(triggers.some((line) => line.trimStart().startsWith('inputs:'))).toBe(false);
    for (const [job, suite] of suites) {
      const nightly = jobLines(job, nightlyWorkflow);
      expect(jobField(nightly, 'uses')).toBe('./.github/workflows/browser-tests.yml');
      expect(nightly).toContain(`      suite: ${suite}`);
      // Nightly suites wait only for the runner route and still run if it fails.
      expect(jobField(nightly, 'needs')).toBe('runner-route');
      expect(jobField(nightly, 'if')).toBe('${{ !cancelled() }}');
      expect(nightly).toContain('      cloud: ${{ needs.runner-route.outputs.cloud }}');
      // The queue runs the root and Electron suites selectively; CT runs
      // only nightly and on manual dispatch.
      if (job === 'test-ct') {
        expect(workflowLines).not.toContain(`  ${job}:`);
        continue;
      }
      expect(jobField(jobLines(job), 'uses')).toBe(jobField(nightly, 'uses'));
      expect(jobLines(job)).toContain(`      suite: ${suite}`);
      expect(jobLines(job)).toContain('      cloud: ${{ needs.route.outputs.cloud }}');
    }
  });

  it.each(suites)(
    '%s only executes on authorized PR, scheduled and manual events',
    (job, suite) => {
      const lines = jobLines(job, browserWorkflow);
      for (const event of [
        'pull_request',
        'schedule',
        'workflow_dispatch',
        'merge_group',
        'push',
      ]) {
        for (const fork of [false, true]) {
          const value = { ...context, suite, event, fork };
          // Only the root suite runs on same-repo PRs (dependency updates).
          expect(evaluateCondition(jobField(lines, 'if'), value)).toBe(
            ['schedule', 'workflow_dispatch'].includes(event) ||
              event === 'merge_group' ||
              (suite === 'root' && event === 'pull_request' && !fork),
          );
          expect(evaluateCondition(jobField(lines, 'if'), { ...value, cancelled: true })).toBe(
            false,
          );
          expect(evaluateCondition(jobField(lines, 'if'), { ...value, suite: 'unknown' })).toBe(
            false,
          );
        }
      }
      // Component Tests take the caller's burst runner (WarpBuild, or GitHub);
      // the lighter root and Electron suites run on the free standard runner.
      expect(jobField(lines, 'runs-on')).toBe(
        job === 'test-ct'
          ? "${{ fromJSON(inputs.cloud || '{}')['gh-linux-8x'] || fromJSON('[\"warp-ubuntu-2404-x64-8x\"]') }}"
          : 'ubuntu-24.04',
      );
    },
  );

  it('prevents forks from reaching the routed self-hosted jobs', () => {
    for (const name of ['route', 'release-fast-path']) {
      expect(evaluateCondition(jobField(jobLines(name), 'if'), { ...context, fork: true })).toBe(
        false,
      );
      expect(evaluateCondition(jobField(jobLines(name), 'if'), context)).toBe(true);
    }
  });

  function step(lines: string[], name: string) {
    const start = lines.indexOf(`      - name: ${name}`);
    if (start < 0) throw new Error(`Missing step: ${name}`);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith('      - '));
    return rest.slice(0, end < 0 ? rest.length : end);
  }
  function field(lines: string[], name: string) {
    const line = lines.find((value) => value.trimStart().startsWith(`${name}:`));
    if (!line) throw new Error(`Missing field: ${name}`);
    return line
      .trim()
      .slice(name.length + 1)
      .trim();
  }

  it('retains all four independent CT shards and their build/test memory budgets', () => {
    const ct = jobLines('test-ct', browserWorkflow);
    expect(JSON.parse(field(ct, 'shard'))).toEqual([1, 2, 3, 4]);
    expect(field(ct, 'fail-fast')).toBe('false');
    expect(jobField(ct, 'timeout-minutes')).toBe('50');
    expect(field(step(ct, 'Build CT bundle'), 'NODE_OPTIONS').replaceAll("'", '')).toBe(
      '--max-old-space-size=12288',
    );
    expect(field(step(ct, 'Component tests'), 'NODE_OPTIONS').replaceAll("'", '')).toBe(
      '--max-old-space-size=4096',
    );
  });

  it('keeps quarantine advisory and limited to shard one after a successful bundle build', () => {
    const ct = jobLines('test-ct', browserWorkflow);
    const quarantine = step(ct, 'Quarantined component tests (advisory)');
    expect(field(quarantine, 'continue-on-error')).toBe('true');
    for (const shard of [1, 2, 3, 4]) {
      for (const failed of [false, true]) {
        expect(evaluateCondition(field(quarantine, 'if'), { ...context, shard, failed })).toBe(
          shard === 1,
        );
        expect(
          evaluateCondition(field(quarantine, 'if'), {
            ...context,
            shard,
            failed,
            buildOutcome: 'failure',
          }),
        ).toBe(false);
      }
    }
    expect(field(quarantine, 'PLAYWRIGHT_JSON_OUTPUT_FILE')).toBe(
      'playwright-report-quarantine/results.json',
    );
  });

  it.each(BROWSER_ARTIFACTS)(
    'uploads complete $artifactName evidence on success, failure or cancellation',
    (artifact) => {
      const job =
        artifact.suite === 'ct' || artifact.suite === 'quarantine'
          ? 'test-ct'
          : artifact.suite === 'root'
            ? 'test-playwright'
            : 'test-electron';
      const lines = jobLines(job, browserWorkflow);
      const name =
        artifact.suite === 'quarantine'
          ? 'Upload quarantine report'
          : artifact.suite === 'electron'
            ? 'Upload electron lifetime report'
            : 'Upload playwright report';
      const upload = step(lines, name);
      expect(field(upload, 'name').replaceAll('${{ matrix.shard }}', String(artifact.shard))).toBe(
        artifact.artifactName,
      );
      const paths = upload.filter((line) => /^ {12}\S/.test(line)).map((line) => line.trim());
      expect(paths).toContain(artifact.outcomePath);
      expect(paths).toContain(`${dirname(artifact.reportPath)}/`);
      expect(paths).toContain(artifact.advisory ? 'test-results-quarantine/' : 'test-results/');
      expect(field(upload, 'overwrite')).toBe('true');
      expect(field(upload, 'if-no-files-found')).toBe('error');
      expect(field(upload, 'retention-days')).toBe('7');
      for (const status of [{}, { failed: true }, { cancelled: true }]) {
        expect(
          evaluateCondition(field(upload, 'if'), { ...context, shard: artifact.shard, ...status }),
        ).toBe(true);
      }
      const record = step(
        lines,
        artifact.advisory ? 'Record quarantine outcome' : 'Record browser outcome',
      );
      for (const status of [{}, { failed: true }, { cancelled: true }]) {
        expect(
          evaluateCondition(field(record, 'if'), { ...context, shard: artifact.shard, ...status }),
        ).toBe(true);
      }
      expect(field(record, 'BROWSER_TEST_OUTCOME')).toBe(
        `\${{ steps.${artifact.advisory ? 'quarantine' : 'tests'}.outcome }}`,
      );
      expect(field(record, 'run').replaceAll('${{ matrix.shard }}', String(artifact.shard))).toBe(
        `node scripts/browser-test-artifacts.mjs record ${artifact.suite} ${artifact.shard}`,
      );
    },
  );

  it.each([
    ['test-ct', 'Component tests'],
    ['test-playwright', 'Root Playwright tests'],
    ['test-electron', 'Electron browser lifetime tests'],
  ])(
    '%s preserves failed exits and forbids zero-test success in its required lane',
    (job, stepName) => {
      const lines = jobLines(job, browserWorkflow);
      const testStep = step(lines, stepName);
      expect(testStep.some((line) => line.trimStart().startsWith('continue-on-error:'))).toBe(
        false,
      );
      const run = field(testStep, 'run');
      const command = (run === '|' ? stepRunBlock(lines, stepName) : run).replaceAll(
        '${{ matrix.shard }}',
        '1',
      );
      const root = temporaryDirectory('browser-required-command-');
      writeFileSync(join(root, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS"\nexit 7\n', {
        mode: 0o755,
      });
      writeFileSync(join(root, 'xvfb-run'), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
      const argsFile = join(root, 'args');
      const result = bash(command, { PATH: `${root}:${process.env.PATH}`, ARGS: argsFile }, root);
      expect(result.status, result.stderr).toBe(7);
      const args = readFileSync(argsFile, 'utf8').trim().split('\n');
      expect(args).not.toContain('--pass-with-no-tests');
      expect(args).not.toContain('--only-changed=HEAD');
      expect(args).toContain('--reporter=list,html,json');
      expect(field(testStep, 'PLAYWRIGHT_JSON_OUTPUT_FILE')).toBe('playwright-report/results.json');
      if (job === 'test-ct') {
        expect(args).toContain('--shard=1/4');
        expect(args).toContain('--fail-on-flaky-tests');
      } else if (job === 'test-playwright') expect(args).toContain('--shard=1/4');
      // Exercise Playwright's real discovery/exit policy without starting a browser.
      // Reuse the required lane's flags with an isolated empty test directory.
      const config = join(root, 'empty.config.cjs');
      writeFileSync(
        config,
        "module.exports = { testDir: '.', testMatch: 'nothing.spec.ts', projects: [{ name: 'chromium' }] };\n",
      );
      const discovery = spawnSync(
        process.execPath,
        [
          createRequire(import.meta.url).resolve('@playwright/test/cli'),
          'test',
          '--config',
          config,
          ...args.slice(2),
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            CI: 'true',
            PLAYWRIGHT_HTML_OPEN: 'never',
            PLAYWRIGHT_JSON_OUTPUT_FILE: join(root, 'playwright-report/results.json'),
          },
        },
      );
      // Empty shards return zero in Playwright; the outcome recorder must turn
      // those into a failed required job while preserving the empty report.
      const recorded = spawnSync(
        process.execPath,
        [
          resolve('scripts/browser-test-artifacts.mjs'),
          'record',
          job === 'test-ct' ? 'ct' : job === 'test-playwright' ? 'root' : 'electron',
          '1',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            BROWSER_TEST_OUTCOME: discovery.status === 0 ? 'success' : 'failure',
            BROWSER_JOB_STATUS: discovery.status === 0 ? 'success' : 'failure',
          },
        },
      );
      expect(
        discovery.status === 0 ? recorded.status : discovery.status,
        discovery.stdout + discovery.stderr + recorded.stderr,
      ).toBe(1);
      expect(JSON.parse(readFileSync(join(root, 'browser-outcome.json'), 'utf8'))).toMatchObject({
        reportPresent: true,
        testCount: 0,
      });
    },
  );
});

describe('root Playwright hosted shards', () => {
  const testPlaywright = jobLines(
    'test-playwright',
    readFileSync(resolve('.github/workflows/browser-tests.yml'), 'utf8').split('\n'),
  );
  function step(name: string): string[] {
    const start = testPlaywright.indexOf(`      - name: ${name}`);
    if (start === -1) throw new Error(`root step ${name} not found`);
    const rest = testPlaywright.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith('      - '));
    return rest.slice(0, end === -1 ? rest.length : end);
  }

  function field(lines: string[], key: string): string {
    const line = lines.find((value) => value.trimStart().startsWith(`${key}:`));
    if (!line) throw new Error(`root field ${key} not found`);
    return line
      .trim()
      .slice(key.length + 1)
      .trim();
  }

  const expandShard = (value: string, shard: number) =>
    value.replaceAll('${{ matrix.shard }}', String(shard));
  const ok: Context = {
    event: 'pull_request',
    rootPlaywrightRequired: 'true',
    fastPath: 'false',
    route: 'success',
  };

  it('schedules four shards independently within the existing worker and memory budgets', () => {
    const shards: number[] = JSON.parse(field(testPlaywright, 'shard'));
    expect(shards).toEqual([1, 2, 3, 4]);
    expect(field(testPlaywright, 'fail-fast')).toBe('false');
    expect(
      new Set(shards.map((shard) => expandShard(jobField(testPlaywright, 'name'), shard))).size,
    ).toBe(shards.length);
    expect(jobField(testPlaywright, 'timeout-minutes')).toBe('45');
    expect(field(testPlaywright, 'NODE_OPTIONS').replaceAll("'", '')).toBe(
      '--max-old-space-size=4096',
    );
    expect(testPlaywright.some((line) => line.trimStart().startsWith('continue-on-error:'))).toBe(
      false,
    );
  });

  it.each([
    ['pull_request', 'false'],
    ['pull_request', 'true'],
    ['schedule', 'false'],
    ['workflow_dispatch', 'true'],
  ])('provisions hosted runners on %s with linux_burst=%s', (event, linuxBurst) => {
    const context = { ...ok, event, linuxBurst };
    // One worker per shard fits the free standard runner (WarpBuild: p90 16-27% of 8 CPUs).
    expect(jobField(testPlaywright, 'runs-on')).toBe('ubuntu-24.04');
    // The pnpm store is restored by the backend-selecting cache action (WarpBuild or GitHub).
    expect(field(step('Cache pnpm store'), 'uses')).toBe('./.github/actions/pnpm-store-cache');
    for (const name of ['Cache Playwright browsers', 'Install Playwright browsers']) {
      const condition = step(name).find((line) => line.trimStart().startsWith('if:'));
      expect(evaluateCondition(condition?.trim().slice(3).trim() ?? 'true', context)).toBe(true);
    }
    expect(field(step('Install Playwright browsers'), 'timeout-minutes')).toBe('8');
    expect(
      testPlaywright.some((line) => line.startsWith('      - name:') && line.includes('(tinybox)')),
    ).toBe(false);
  });

  it.each([1, 2, 3, 4])(
    'passes the complete selection for shard %i and preserves a failed exit',
    (shard) => {
      const root = temporaryDirectory('root-playwright-shard-');
      writeFileSync(join(root, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit "$TEST_EXIT"\n', {
        mode: 0o755,
      });
      expect(expandShard(jobField(testPlaywright, 'name'), shard)).toBe(
        `Playwright (root ${shard}/4)`,
      );
      const command = expandShard(field(step('Root Playwright tests'), 'run'), shard);
      for (const status of [0, 7]) {
        const result = bash(
          command,
          { PATH: `${root}:${process.env.PATH}`, TEST_EXIT: String(status) },
          root,
        );
        expect(result.status, result.stderr).toBe(status);
        expect(result.stdout.trim().split('\n')).toEqual([
          'run',
          'test:playwright',
          '--project=chromium',
          '--workers=1',
          `--shard=${shard}/4`,
          '--reporter=list,html,json',
        ]);
      }
      const install = bash(
        field(step('Install Playwright browsers'), 'run'),
        {
          PATH: `${root}:${process.env.PATH}`,
          TEST_EXIT: '7',
        },
        root,
      );
      expect(install.status).toBe(7);
      expect(install.stdout.trim().split('\n')).toEqual([
        'exec',
        'playwright',
        'install',
        'chromium',
      ]);
    },
  );

  it('retains separate reports for either failed or cancelled shards', () => {
    const upload = step('Upload playwright report');
    const name = field(upload, 'name');
    expect(new Set([expandShard(name, 1), expandShard(name, 2)]).size).toBe(2);
    expect(field(upload, 'retention-days')).toBe('7');
    expect(upload.filter((line) => /^ {12}\S/.test(line)).map((line) => line.trim())).toEqual([
      'playwright-report/',
      'test-results/',
      'browser-outcome.json',
    ]);
    for (const context of [{ failed: true }, { cancelled: true }, {}]) {
      expect(evaluateCondition(field(upload, 'if'), { ...ok, ...context })).toBe(true);
    }
  });
});

describe('CI Gate accepts browser skips only by event or explicit relevance output', () => {
  const script = stepRunBlock(gate, 'Check results')
    .replaceAll('${{ github.event_name }}', '"$EVENT_NAME"')
    .replace(
      /\$\{\{ needs\.([\w-]+)\.result \}\}/g,
      (_match, job: string) => `"$RESULT_${job.replaceAll('-', '_')}"`,
    );

  it('leaves no unsubstituted workflow expression', () => {
    expect(script).not.toContain('${{');
  });

  it('reads no CT relevance output', () => {
    const step = gate.indexOf('      - name: Check results');
    expect(gate.slice(step).some((text) => text.trim().startsWith('CT_'))).toBe(false);
  });

  it('depends on route', () => {
    const start = gate.indexOf('    needs:');
    expect(start).toBeGreaterThan(-1);
    const end = gate.findIndex((text, index) => index > start && text.trim() === ']');
    expect(gate.slice(start, end).some((text) => text.trim() === 'route,')).toBe(true);
  });

  // `browser` is the root Playwright suite's result; the Electron suite stays
  // skipped and irrelevant unless a row says otherwise.
  const results = (browser: string, event = 'merge_group') => ({
    EVENT_NAME: event,
    RESULT_route: 'success',
    RESULT_pr_static: event === 'pull_request' ? 'success' : 'skipped',
    RESULT_release_fast_path: 'success',
    RESULT_test_electron: 'skipped',
    RESULT_pr_title: event === 'merge_group' ? 'skipped' : 'success',
    RESULT_docs_pr_scope: event === 'merge_group' ? 'skipped' : 'success',
    RESULT_conflict_markers: event === 'merge_group' ? 'skipped' : 'success',
    RESULT_checks_lint: 'success',
    RESULT_checks_architecture: 'success',
    RESULT_checks_types: 'success',
    RESULT_build_web: 'success',
    RESULT_test: 'success',
    RESULT_test_portable_fixtures: 'skipped',
    PORTABLE_FIXTURES_REQUIRED: 'false',
    RESULT_test_integration: event === 'merge_group' ? 'success' : 'skipped',
    RESULT_test_playwright: browser,
    RESULT_monorepo_consumer_checks: 'success',
    // The @intent-hq/web package job ran and passed; its skip rules are
    // covered in scripts/test-ci-event-policy.py.
    RESULT_intent_web_package: 'success',
    INTENT_WEB_PACKAGE_REQUIRED: 'true',
    RESULT_test_previews: 'skipped',
    PREVIEW_LOAD_REQUIRED: 'false',
  });

  // What a route failure (or fork-PR skip) leaves behind: every job that
  // runs on route's runners is skipped, so its result is 'skipped'.
  const heavySkipped = {
    RESULT_checks_lint: 'skipped',
    RESULT_checks_architecture: 'skipped',
    RESULT_checks_types: 'skipped',
    RESULT_build_web: 'skipped',
    RESULT_test: 'skipped',
    RESULT_test_integration: 'skipped',
  };

  const runGate = (env: Record<string, string>) =>
    bash(
      script,
      {
        ROOT_PLAYWRIGHT_REQUIRED: '',
        ELECTRON_REQUIRED: 'false',
        DEPENDENCY_CHANGED: 'false',
        ...env,
      },
      tmpdir(),
    );

  it.each<[string, Record<string, string>, number]>([
    ['dependency PR, root passed', { RESULT_test_playwright: 'success' }, 0],
    ['dependency PR, root failed', { RESULT_test_playwright: 'failure' }, 1],
    ['dependency PR, root cancelled', { RESULT_test_playwright: 'cancelled' }, 1],
    ['dependency PR, root skipped', { RESULT_test_playwright: 'skipped' }, 1],
    ['dependency PR, root missing', { RESULT_test_playwright: '' }, 1],
    [
      'release-shaped dependency PR, root skipped',
      { RESULT_test_playwright: 'skipped', FAST_PATH: 'true' },
      0,
    ],
    [
      'code-only PR, root skipped',
      { RESULT_test_playwright: 'skipped', DEPENDENCY_CHANGED: 'false' },
      0,
    ],
    [
      'PR with missing dependency classification',
      { RESULT_test_playwright: 'skipped', DEPENDENCY_CHANGED: '' },
      1,
    ],
  ])('%s → gate exit %i', (_name, overrides, expected) => {
    const result = runGate({
      ...results('success', 'pull_request'),
      FAST_PATH: 'false',
      DEPENDENCY_CHANGED: 'true',
      ...overrides,
    });
    expect(result.status, result.stdout + result.stderr).toBe(expected);
  });

  it.each(['pull_request', 'merge_group'])(
    'requires native fixture success on relevant %s diffs',
    (event) => {
      for (const outcome of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const result = runGate({
          ...results('success', event),
          FAST_PATH: 'false',
          ROOT_PLAYWRIGHT_REQUIRED: 'true',
          PORTABLE_FIXTURES_REQUIRED: 'true',
          RESULT_test_portable_fixtures: outcome,
        });
        expect(result.status, result.stdout + result.stderr).toBe(
          outcome === 'success' || (event === 'pull_request' && outcome === 'skipped') ? 0 : 1,
        );
      }
    },
  );

  it('rejects missing native fixture classification even with a successful job', () => {
    const result = runGate({
      ...results('success'),
      FAST_PATH: 'false',
      ROOT_PLAYWRIGHT_REQUIRED: 'true',
      PORTABLE_FIXTURES_REQUIRED: '',
      RESULT_test_portable_fixtures: 'success',
    });
    expect(result.status, result.stdout + result.stderr).toBe(1);
  });

  it('waits for the root matrix and runs even when a shard fails or is cancelled', () => {
    const start = gate.indexOf('    needs:');
    const end = gate.findIndex((line, index) => index > start && line.trim() === ']');
    expect(gate.slice(start, end).some((line) => line.trim() === 'test-playwright,')).toBe(true);
    expect(jobField(gate, 'if')).toBe('always()');
  });

  it.each(['pull_request', 'merge_group'])(
    'requires root success or a deliberate queue skip on %s',
    (event) => {
      // GitHub supplies one aggregate result for a matrix in needs. With no
      // continue-on-error, any failed/cancelled leg must keep this gate red.
      for (const [aggregate, expected] of [
        ['success', 0],
        ['failure', 1],
        ['cancelled', 1],
        ['skipped', event === 'pull_request' ? 0 : 1],
        ['', 1],
      ] as const) {
        const result = runGate({
          ...results('success', event),
          RESULT_test_playwright: aggregate,
          FAST_PATH: 'false',
          ROOT_PLAYWRIGHT_REQUIRED: 'true',
        });
        expect(result.status, `${aggregate}: ${result.stdout}${result.stderr}`).toBe(expected);
      }
    },
  );

  it.each<[string, Record<string, string>, number]>([
    [
      'queue, no root path, root Playwright skipped',
      { ...results('skipped'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: 'false' },
      0,
    ],
    [
      'queue, root path, root Playwright passed',
      { ...results('success'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: 'true' },
      0,
    ],
    [
      'queue, root path, root Playwright failed',
      { ...results('failure'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: 'true' },
      1,
    ],
    [
      'queue, root path, root Playwright skipped (route failure)',
      { ...results('skipped'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: 'true' },
      1,
    ],
    [
      'queue, relevance output empty, root Playwright skipped',
      { ...results('skipped'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: '' },
      1,
    ],
    [
      'queue, release fast path, root Playwright skipped',
      { ...results('skipped'), FAST_PATH: 'true', ROOT_PLAYWRIGHT_REQUIRED: 'true' },
      0,
    ],
    [
      'queue, no root path, root Playwright cancelled',
      { ...results('cancelled'), FAST_PATH: 'false', ROOT_PLAYWRIGHT_REQUIRED: 'false' },
      1,
    ],
    [
      'PR, release fast path, route failed, heavy jobs skipped',
      { ...results('skipped'), ...heavySkipped, RESULT_route: 'failure', FAST_PATH: 'true' },
      1,
    ],
    [
      'merge_group, release fast path, route failed, heavy jobs skipped',
      {
        ...results('skipped', 'merge_group'),
        ...heavySkipped,
        RESULT_route: 'failure',
        FAST_PATH: 'true',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'fork PR, route skipped, heavy jobs skipped',
      { ...results('skipped'), ...heavySkipped, RESULT_route: 'skipped', FAST_PATH: '' },
      1,
    ],
    [
      'PR, release fast path, route cancelled, heavy jobs skipped',
      { ...results('skipped'), ...heavySkipped, RESULT_route: 'cancelled', FAST_PATH: 'true' },
      1,
    ],
    [
      'merge_group, root Playwright passed, relevance missing',
      { ...results('success', 'merge_group'), FAST_PATH: '', ROOT_PLAYWRIGHT_REQUIRED: '' },
      1,
    ],
    [
      'merge_group, root Playwright skipped, relevance missing',
      { ...results('skipped', 'merge_group'), FAST_PATH: '', ROOT_PLAYWRIGHT_REQUIRED: '' },
      1,
    ],
    [
      'merge_group, root Playwright failed, relevance missing',
      { ...results('failure', 'merge_group'), FAST_PATH: '', ROOT_PLAYWRIGHT_REQUIRED: '' },
      1,
    ],
    [
      'merge_group, release fast path, browser and heavy jobs skipped',
      {
        ...results('skipped', 'merge_group'),
        RESULT_checks_lint: 'skipped',
        RESULT_checks_architecture: 'skipped',
        RESULT_checks_types: 'skipped',
        RESULT_build_web: 'skipped',
        RESULT_test: 'skipped',
        RESULT_test_integration: 'skipped',
        FAST_PATH: 'true',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      0,
    ],
    [
      'merge_group, fast path false, irrelevant root Playwright skipped',
      {
        ...results('skipped', 'merge_group'),
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'false',
      },
      0,
    ],
    [
      'merge_group, fast path false, integration skipped',
      {
        ...results('success', 'merge_group'),
        RESULT_test_integration: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'false',
      },
      1,
    ],
    [
      'merge_group, release fast path, root Playwright failed',
      { ...results('failure', 'merge_group'), FAST_PATH: 'true', ROOT_PLAYWRIGHT_REQUIRED: 'true' },
      1,
    ],
    [
      'PR, release fast path, monorepo consumer checks failed',
      {
        ...results('skipped'),
        RESULT_monorepo_consumer_checks: 'failure',
        FAST_PATH: 'true',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'merge_group, monorepo consumer checks skipped',
      {
        ...results('success', 'merge_group'),
        RESULT_monorepo_consumer_checks: 'skipped',
        FAST_PATH: '',
        ROOT_PLAYWRIGHT_REQUIRED: '',
      },
      1,
    ],
    [
      'pull_request, docs-pr-scope passed',
      {
        ...results('success', 'pull_request'),
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      0,
    ],
    [
      'pull_request, docs-pr-scope failed',
      {
        ...results('success', 'pull_request'),
        RESULT_docs_pr_scope: 'failure',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'pull_request, docs-pr-scope skipped',
      {
        ...results('success', 'pull_request'),
        RESULT_docs_pr_scope: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'merge_group, docs-pr-scope skipped',
      {
        ...results('success', 'merge_group'),
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      0,
    ],
    [
      'queue, no test/ path, root Playwright skipped',
      {
        ...results('success'),
        RESULT_test_playwright: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'false',
      },
      0,
    ],
    [
      'queue, test/ path, root Playwright passed',
      {
        ...results('skipped'),
        RESULT_test_playwright: 'success',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      0,
    ],
    [
      'queue, test/ path, root Playwright failed',
      {
        ...results('success'),
        RESULT_test_playwright: 'failure',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'queue, test/ path, root Playwright skipped (route failure)',
      {
        ...results('success'),
        RESULT_test_playwright: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      },
      1,
    ],
    [
      'queue, root relevance output empty, root Playwright skipped',
      {
        ...results('success'),
        RESULT_test_playwright: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: '',
      },
      1,
    ],
    [
      'merge_group, fast path false, root Playwright skipped',
      {
        ...results('success', 'merge_group'),
        RESULT_test_playwright: 'skipped',
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'false',
      },
      0,
    ],
  ])('%s → exit %i', (_name, env, expected) => {
    const result = runGate(env);
    expect(result.status, result.stdout + result.stderr).toBe(expected);
  });

  it.each(['test_playwright', 'test_electron'])(
    'requires a relevant %s PR run to succeed',
    (job) => {
      for (const outcome of ['failure', 'cancelled', 'skipped', '']) {
        const result = runGate({
          ...results('success'),
          FAST_PATH: 'false',
          ROOT_PLAYWRIGHT_REQUIRED: 'true',
          ELECTRON_REQUIRED: 'true',
          RESULT_test_electron: 'success',
          [`RESULT_${job}`]: outcome,
        });
        expect(result.status, result.stdout + result.stderr).toBe(1);
      }
    },
  );

  it('requires the preview load check on relevant queue entries', () => {
    for (const [outcome, required, expected] of [
      ['success', 'true', 0],
      ['skipped', 'false', 0],
      ['skipped', 'true', 1],
      ['failure', 'true', 1],
      ['cancelled', 'true', 1],
      ['', 'true', 1],
      ['success', '', 1],
    ] as const) {
      const result = runGate({
        ...results('success'),
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
        RESULT_test_previews: outcome,
        PREVIEW_LOAD_REQUIRED: required,
      });
      expect(result.status, `${outcome}/${required}: ${result.stdout}${result.stderr}`).toBe(
        expected,
      );
    }
  });

  it.each(['ROOT_PLAYWRIGHT_REQUIRED', 'ELECTRON_REQUIRED'])(
    'rejects missing %s even when all jobs report success',
    (output) => {
      const result = runGate({
        ...results('success'),
        FAST_PATH: 'false',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
        ELECTRON_REQUIRED: 'true',
        RESULT_test_electron: 'success',
        [output]: '',
      });
      expect(result.status, result.stdout + result.stderr).toBe(1);
    },
  );

  it.each([
    'checks_lint',
    'checks_architecture',
    'checks_types',
    'build_web',
    'test',
    'test_integration',
    'monorepo_consumer_checks',
    'release_fast_path',
  ])('still requires %s in the queue when every browser suite skips', (job) => {
    for (const outcome of ['failure', 'cancelled', 'skipped']) {
      const result = runGate({
        ...results('skipped', 'merge_group'),
        FAST_PATH: 'false',
        [`RESULT_${job}`]: outcome,
      });
      expect(result.status, result.stdout + result.stderr).toBe(1);
    }
  });

  it.each(['pull_request', 'merge_group'])(
    'on %s a route failure is rejected by the route check, not by a heavy-job fall-through',
    (event) => {
      const result = runGate({
        ...results('skipped', event),
        ...heavySkipped,
        RESULT_route: 'failure',
        FAST_PATH: 'true',
        ROOT_PLAYWRIGHT_REQUIRED: 'true',
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/^route result 'failure' not acceptable/m);
    },
  );
});
