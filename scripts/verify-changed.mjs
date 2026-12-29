#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { escape as escapeGlob, globSync } from 'glob';
import { IMPORT_ALIASES, IMPORT_EXACT_ALIASES } from '../playwright/ct-import-aliases.mjs';
import { CT_TEST_DIR, hasCtSpecSuffix, isCtSpec } from '../playwright/ct-spec-pattern.mjs';
import { isIgnoredRootSpec, isRootSpec, ROOT_TEST_DIR } from '../playwright/root-spec-pattern.mjs';
import { CANARY_DIR } from './check-dead-code-lib.mjs';
import { checkDepsFresh, checkNodeSupport, ensureI18nFresh } from './check-deps-fresh.mjs';
import { isElectronTestPathInput } from './check-electron-test-paths.mjs';
import { isTestTypeCheckInput } from './check-test-types.mjs';
import { isRootSpecStubInput } from './check-root-spec-stubs.mjs';
import { SKIP_WORKFLOW_LINT_ENV } from './check-workflows.mjs';
import { isCtContractPath } from './ct-contract-paths.mjs';
import { gitignoreDirExcludes } from './gitignore-dir-excludes.mjs';
import { isEnforcedFile } from './hardcoded-strings-scope.mjs';
import { pnpmChildEnv, pnpmInvocation } from './pnpm-launcher.mjs';
import { hasSingleWorkerArg, isSerialUnitSuite } from './verify-changed-run-files.mjs';
import { resolveUnitSelections } from './verify-unit-selection.mjs';
import {
  generatedBuildConfigPrerequisite,
  requiresTransferSelectionFixtures,
} from './unit-test-prerequisites.mjs';
import {
  acquireVerificationLock,
  ctLockKey,
  defaultLockPath,
  HELD_LOCK_ENV,
  lockTimeout,
} from './verification-lock.mjs';
import {
  EXEMPT_MARKER,
  formatViolations,
  inspectDeclaredSuites,
  listDeclaredSuites,
  selectDeclaredSuites,
  TRIGGER_DETECTOR_FILES,
  TRIGGER_MARKER,
} from './verify-changed-triggers.mjs';
import { collectTestFiles, VITEST_INCLUDE_GLOB, vitestExclusions } from './vitest-suite-files.mjs';
import {
  buildCoverage,
  laneConfig,
  obligationsFor,
  reconcile,
  remainingLaneFiles,
  UNIT_LANES,
} from './verify-changed-coverage.mjs';
import {
  commandIdentity,
  CONFIG_ENV,
  configurationIdentity,
  createAttempt,
  diffSources,
  INVOCATION_ENV,
  LANE_ENV,
  loadAttempts,
  loadTree,
  readResults,
  RESULTS_ENV,
  sourceIdentity,
} from './verify-changed-receipts.mjs';
import { nodeOptionsWithHeapFloor, RENDERER_TSC_HEAP_MB } from './node-heap-options.mjs';
import { scriptArgs } from './script-args.mjs';

export { acquireVerificationLock, defaultLockPath, lockTimeout, RENDERER_TSC_HEAP_MB };

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND_PREFIX = 'packages/cloudlands-fe/';
const CT_FULL_LABEL = 'Playwright component suite (safe fallback)';
// cloudlands-fe#3752 measured 2h12m for the full suite (AGENTS.md: about 2h15m).
export const CT_FULL_EXPECTED_DURATION = 'about 2h15m';
export const CT_FULL_SEPARATE_COMMAND = 'pnpm run test:ct:full';
const CT_HARNESS_WIDE_FILES = new Set(['src/test/ct-test.ts']);
const SKIP_DIRS = new Set([
  '.demo-artifacts',
  '.git',
  '.playwright-cli',
  '.svelte-kit',
  'build',
  'ct-full-runs',
  'dist',
  'node_modules',
  'playwright-report',
  'test-reports',
]);
const CODE_EXTENSIONS = new Set(['.cjs', '.js', '.jsx', '.mjs', '.svelte', '.ts', '.tsx']);
const LINT_EXTENSIONS = new Set(['.cjs', '.js', '.jsx', '.mjs', '.svelte', '.ts', '.tsx']);
const FORMAT_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.jsx',
  '.md',
  '.mjs',
  '.scss',
  '.svelte',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
]);
const UNIT_TEST_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// This suite executes the full required scan with the checked-in baseline.
const TRANSLATION_INVENTORY_SUITE = 'scripts/check-hardcoded-strings.test.ts';
// The suite also checks the real catalogs, so its edits re-run the fast check too.
const LOCALE_COMPLETENESS_SUITE = 'scripts/check-i18n-completeness.test.ts';
const LOCALE_COMPLETENESS_INPUTS = new Set([
  'project.inlang/settings.json',
  'scripts/i18n-equal-allowlist.json',
  'scripts/check-i18n-completeness.mjs',
  LOCALE_COMPLETENESS_SUITE,
  'package.json',
  'pnpm-lock.yaml',
]);
// Mirrors the runner-owned excludes in vitest.config.ts /
// tests/integration/vitest.integration.config.ts. Neither Playwright pattern is
// mirrored: `isCtSpec` and playwright-ct.config.ts both read
// playwright/ct-spec-pattern.mjs; `isRootSpec` / `isIgnoredRootSpec` and
// playwright.config.ts both read playwright/root-spec-pattern.mjs.
const VISUAL_TEST_RE = /\.visual\.spec\.ts$/;
const INTEGRATION_TEST_RE = /^tests\/integration\/.*\.test\.ts$/;
const VITEST_EXCLUDED_RE = /(?:^|\/)remote-(?:env|git)\.test\.ts$/;
// Non-test code whose unit-suite importers `vitest related` follows: shared test
// helpers and lint rules as well as product and script sources. The unit config
// excludes tests/integration/, so its helpers have no importers there; changed
// integration tests run directly in their own lane. A file nothing imports
// resolves to an empty, passing selection (`vitest related` sets passWithNoTests).
const RELATED_SOURCE_RE = /^(?:(?:src|scripts|playwright|eslint-rules)\/|tests\/(?!integration\/))/;
const FULL_RISK_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'svelte.config.js',
  'vite.config.mjs',
  'vitest.config.ts',
  'scripts/vitest-native-deps.mjs',
]);
// package.json is a full-risk file only for what it changes. An edit confined
// to "scripts" cannot change a dependency, the module type or the toolchain, so
// it selects the lanes that read scripts (lint:package-scripts, the
// architecture gates, knip, and the suites declaring package.json as a trigger)
// instead of the full Vitest and component suites. cloudlands-fe#4632 added one
// lint script and paid a 100-minute full local run. Any other top-level change,
// or a baseline that cannot be read, keeps the full fallback.
// A changed script still selects the lane that runs it: each entry names a
// script this planner invokes. `scriptsReaching` adds its pre/post hooks and
// every script it calls through `pnpm run` / `npm run` / pnpm-run.mjs.
const SCRIPT_LANES = Object.freeze({
  check: 'svelte-check',
  'generate:build-config': 'main',
  'build:main': 'main-runtime-imports',
  'verify:main-runtime-imports': 'main-runtime-imports',
  'generate:ipc-channels': 'preload',
  'type-check': 'type-check-wrapper',
  'lint:workflows': 'workflows',
  'lint:i18n-strings': 'i18n-strings',
  'test:ui-invariants': 'ui-invariants',
  'test:ct': 'ct',
});
const SCRIPT_REFERENCE_RE = /(?:pnpm-run\.mjs|pnpm(?:\s+run)?|npm\s+run)\s+([\w:.@/-]+)/g;

function scriptsReaching(name, scripts) {
  const reached = new Set();
  const pending = [name];
  while (pending.length) {
    const current = pending.pop();
    for (const candidate of [current, `pre${current}`, `post${current}`]) {
      if (reached.has(candidate)) continue;
      reached.add(candidate);
      const body = scripts[candidate];
      if (typeof body !== 'string') continue;
      for (const match of body.matchAll(SCRIPT_REFERENCE_RE)) pending.push(match[1]);
    }
  }
  return reached;
}

/** Planner lanes whose script, or a script it reaches, changed. */
export function lanesForChangedScripts(change) {
  const scripts = change.current ?? {};
  const changed = new Set(change.scripts);
  const lanes = new Set();
  for (const [name, lane] of Object.entries(SCRIPT_LANES)) {
    if ([...scriptsReaching(name, scripts)].some((script) => changed.has(script))) lanes.add(lane);
  }
  return lanes;
}

// A scripts-only edit replaces the full unit fallback, so every unit suite that
// mentions package.json runs, declared as a trigger or not (a suite asserting
// what `dist:all` or `test:ct` runs reads the real scripts).
function packageJsonReaderSuites(root, exclude) {
  return globSync(VITEST_INCLUDE_GLOB, { cwd: root, ignore: exclude, nodir: true, posix: true })
    .filter((file) => testRunner(file) === 'vitest')
    .filter((file) => {
      try {
        return readFileSync(resolve(root, file), 'utf8').includes('package.json');
      } catch {
        return false;
      }
    })
    .sort();
}

/**
 * Classifies a package.json edit from its baseline and current text:
 * `{ kind: 'scripts-only', scripts }` with the added, removed or changed script
 * names, or `{ kind: 'other', reason }` for anything else (dependencies,
 * engines, config, unparsable JSON, a non-object "scripts").
 */
export function classifyPackageJsonChange(before, after) {
  let previous;
  let current;
  try {
    previous = JSON.parse(before);
    current = JSON.parse(after);
  } catch {
    return { kind: 'other', reason: 'unparsable package.json' };
  }
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(previous) || !isObject(current))
    return { kind: 'other', reason: 'package.json is not an object' };
  const keys = [...new Set([...Object.keys(previous), ...Object.keys(current)])].sort();
  const changedKeys = keys.filter(
    (key) => key !== 'scripts' && !isDeepStrictEqual(previous[key], current[key]),
  );
  if (changedKeys.length) return { kind: 'other', reason: `changed ${changedKeys.join(', ')}` };
  const previousScripts = previous.scripts ?? {};
  const currentScripts = current.scripts ?? {};
  if (!isObject(previousScripts) || !isObject(currentScripts))
    return { kind: 'other', reason: 'scripts is not an object' };
  const names = [...new Set([...Object.keys(previousScripts), ...Object.keys(currentScripts)])];
  const scripts = names
    .filter(
      (name) =>
        !Object.hasOwn(previousScripts, name) ||
        !Object.hasOwn(currentScripts, name) ||
        previousScripts[name] !== currentScripts[name],
    )
    .sort();
  return { kind: 'scripts-only', scripts, current: currentScripts };
}

/**
 * Classifies the worktree package.json against `rev` (the merge-base for a
 * branch, HEAD otherwise). Unreadable input classifies as `other`, which keeps
 * the full fallback.
 */
export function readPackageJsonChange(root, rev) {
  let before;
  let after;
  try {
    before = gitRevision(['show', `${rev}:./package.json`], root);
  } catch {
    return { kind: 'other', reason: `no package.json at ${rev}` };
  }
  try {
    after = readFileSync(resolve(root, 'package.json'), 'utf8');
  } catch {
    return { kind: 'other', reason: 'package.json was deleted' };
  }
  return classifyPackageJsonChange(before, after);
}

// svelte-check's own inputs: its tsconfig decides which files it checks (an
// over-wide include can silently drop the whole project past the size limit),
// and the wrapper decides how the run is guarded.
const SVELTE_CHECK_INPUT_FILES = new Set(['tsconfig.json', 'scripts/run-svelte-check.mjs']);
// Files that decide which root specs playwright.config.ts runs: the config and the
// modules it reads its testDir/testMatch/testIgnore from (root-spec-pattern.mjs
// builds on ct-spec-pattern.mjs's matchers). The pull_request workflow's root
// relevance step names the same set (`Evaluate root Playwright relevance`).
const ROOT_PLAYWRIGHT_CONFIG_FILES = new Set([
  'playwright.config.ts',
  'playwright/root-spec-pattern.mjs',
  'playwright/ct-spec-pattern.mjs',
]);

function slash(path) {
  return path.split(sep).join('/');
}

function canonicalExistingPath(path) {
  let candidate = path;
  while (true) {
    try {
      return realpathSync(candidate);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      candidate = parent;
    }
  }
}

function assertCanonicalPathInsideRoot(path, root, displayPath) {
  const canonicalRoot = realpathSync(root);
  const canonicalPath = canonicalExistingPath(path);
  const rel = relative(canonicalRoot, canonicalPath);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`path is outside the frontend package: ${displayPath}`);
  }
}

export function parseArgs(args) {
  const argv = scriptArgs(args);
  const result = {
    base: null,
    ctFull: false,
    dryRun: false,
    help: false,
    keepGoing: false,
    paths: [],
    resume: false,
    static: false,
  };
  // The full component suite is deferred unless --ct-full asks for it.
  // --skip-ct-full names that default; older monorepo Makefiles pass it.
  let skipCtFull = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--resolved-plan') result.resolvedPlan = true;
    else if (arg === '--resume') result.resume = true;
    else if (arg === '--keep-going') result.keepGoing = true;
    else if (arg === '--ct-full') result.ctFull = true;
    else if (arg === '--skip-ct-full') skipCtFull = true;
    else if (arg === '--static') result.static = true;
    else if (arg === '--max-unit-files' || arg.startsWith('--max-unit-files=')) {
      const value =
        arg === '--max-unit-files' ? argv[(index += 1)] : arg.slice('--max-unit-files='.length);
      if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(Number(value)))
        throw new Error('--max-unit-files requires a nonnegative safe integer');
      result.maxUnitFiles = Number(value);
    } else if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg === '--base' || arg.startsWith('--base=')) {
      const value = arg === '--base' ? argv[(index += 1)] : arg.slice('--base='.length);
      if (!value || value.startsWith('-')) throw new Error('missing value for option: --base');
      result.base = value;
    } else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    else result.paths.push(arg);
  }
  if (result.dryRun && (result.resolvedPlan || result.maxUnitFiles !== undefined))
    throw new Error('Use --resolved-plan instead of --dry-run to resolve or bound unit files');
  if (result.static && (result.resolvedPlan || result.maxUnitFiles !== undefined))
    throw new Error(
      '--static runs only the fixed UI invariant suites; drop --resolved-plan and --max-unit-files',
    );
  if (result.ctFull && skipCtFull)
    throw new Error(
      '--ct-full runs the full component suite and --skip-ct-full defers it; pass one',
    );
  if (result.static && (result.ctFull || skipCtFull))
    throw new Error(
      `--static selects no component tests; drop ${result.ctFull ? '--ct-full' : '--skip-ct-full'}`,
    );
  if (result.dryRun && result.resume)
    throw new Error('Use --resolved-plan --resume instead of --dry-run to preview a continuation');
  return result;
}

export function normalizeInputPath(input, root = REPO_ROOT) {
  let candidate = input.replaceAll('\\', '/').replace(/^\.\//, '');
  if (candidate.startsWith(FRONTEND_PREFIX)) candidate = candidate.slice(FRONTEND_PREFIX.length);
  const absolute = resolve(root, candidate);
  const rel = slash(relative(root, absolute));
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`path is outside the frontend package: ${input}`);
  }
  assertCanonicalPathInsideRoot(absolute, root, input);
  return rel || '.';
}

function walk(directory, root, files) {
  assertCanonicalPathInsideRoot(directory, root, slash(relative(root, directory)) || '.');
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) walk(absolute, root, files);
    else if (entry.isFile()) {
      assertCanonicalPathInsideRoot(absolute, root, slash(relative(root, absolute)));
      files.push(slash(relative(root, absolute)));
    }
  }
}

export function expandInputPaths(inputs, root = REPO_ROOT) {
  const files = [];
  for (const input of inputs) {
    const rel = normalizeInputPath(input, root);
    const absolute = resolve(root, rel);
    if (existsSync(absolute) && statSync(absolute).isDirectory()) walk(absolute, root, files);
    else files.push(rel);
  }
  return [...new Set(files)].sort();
}

function gitNames(args, root) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .map((file) => slash(file));
}

const DEFAULT_BASE = 'origin/main';

function gitRevision(args, root) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function mergeBase(ref, root) {
  try {
    return gitRevision(['merge-base', ref, 'HEAD'], root);
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? error).trim();
    throw new Error(`cannot resolve --base ${ref}: ${detail}`, { cause: error });
  }
}

// 'ahead' when HEAD has commits that `ref` does not; 'unresolved' when git
// cannot compare them (missing ref, shallow clone without the merge-base), so
// the caller falls back to the uncommitted set instead of throwing.
function aheadState(ref, root) {
  try {
    return mergeBase(ref, root) === gitRevision(['rev-parse', 'HEAD'], root)
      ? 'not-ahead'
      : 'ahead';
  } catch {
    return 'unresolved';
  }
}

function uncommittedFiles(root) {
  return [
    ...gitNames(['diff', '--name-only', '-z', '--diff-filter=ACMRTUXBD', 'HEAD', '--'], root),
    ...gitNames(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRTUXBD', '--'], root),
    ...gitNames(['ls-files', '--others', '--exclude-standard', '-z'], root),
  ];
}

function committedFiles(ref, root) {
  const base = mergeBase(ref, root);
  return gitNames(
    ['diff', '--name-only', '-z', '--diff-filter=ACMRTUXBD', base, 'HEAD', '--'],
    root,
  );
}

export function collectChangedFiles(root = REPO_ROOT, options = {}) {
  const files = uncommittedFiles(root);
  if (options.base) files.push(...committedFiles(options.base, root));
  return [...new Set(files)].sort();
}

function listCtTests(root) {
  const files = [];
  walk(resolve(root, CT_TEST_DIR), root, files);
  return files.filter(isCtSpec);
}

const IMPORT_SUFFIXES = ['', '.svelte', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js'];

// Exported so the parity test can resolve every shared alias through the walk.
export function importBase(specifier, file, root) {
  const exact = IMPORT_EXACT_ALIASES.find(([pattern]) => pattern.test(specifier));
  if (exact) return resolve(root, exact[1]);
  const alias = Object.entries(IMPORT_ALIASES).find(([prefix]) => specifier.startsWith(prefix));
  if (alias) return resolve(root, alias[1], specifier.slice(alias[0].length));
  return specifier.startsWith('.') ? resolve(root, dirname(file), specifier) : null;
}

// Strips comments and TypeScript type-only imports/exports so pure type
// references (erased before Vite bundles the CT graph) do not drag unrelated
// component tests into the import walk.
function stripTypeOnlyImports(source) {
  const noComments = source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => (match.startsWith('/') ? ' ' : match),
  );
  const withoutTypeDecls = noComments.replace(
    /\b(?:import|export)\s+type\s+(?:\*[^;\n]*?|\{[^}]*\}|[\w$]+(?:\s*,\s*\{[^}]*\})?)\s+from\s+["'][^"']+["']/g,
    '',
  );
  return withoutTypeDecls.replace(
    /\b(?:import|export)\s+\{([^}]*)\}\s+from\s+["'][^"']+["']/g,
    (full, inner) => {
      const parts = inner
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      return parts.length > 0 && parts.every((part) => /^type\s+/.test(part)) ? '' : full;
    },
  );
}

// Every repo path a relative or aliased runtime import resolves to. When a
// target exists on disk, only that resolved path is returned (avoiding 8x
// speculative stat calls); when none exists, every candidate suffix is returned
// so a spec importing a now-deleted file still matches it.
function importTargets(source, file, root, sourceFileCheck) {
  const targets = new Set();
  const importRe = /(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g;
  for (const match of stripTypeOnlyImports(source).matchAll(importRe)) {
    const base = importBase(match[1], file, root);
    if (!base) continue;
    const candidates = IMPORT_SUFFIXES.map((suffix) => slash(relative(root, `${base}${suffix}`)));
    // TypeScript ESM style: `./store.js` names `./store.ts`.
    if (/\.[cm]?js$/.test(base)) candidates.push(slash(relative(root, base.replace(/js$/, 'ts'))));
    const existing = candidates.find((candidate) => sourceFileCheck(candidate));
    if (existing) targets.add(existing);
    else for (const candidate of candidates) targets.add(candidate);
  }
  return targets;
}

// Above this many selected specs the full suite is selected instead, which the
// command line defers unless --ct-full; specs are never dropped to fit. Of 465 specs, most
// components reach 0-40 (about 10 minutes locally) and the rest jump past 100:
// McpIcon.svelte reached 162 through AgentPreviewToolLabel.svelte, 42 minutes
// that the old 200-spec cap could not defer (cloudlands-fe#5414).
export const CT_RELATED_CAP = 40;

function isSourceFile(file, root) {
  try {
    return CODE_EXTENSIONS.has(extname(file)) && statSync(resolve(root, file)).isFile();
  } catch {
    return false;
  }
}

function cachedSourceFileCheck(root) {
  const cache = new Map();
  return (file) => {
    if (!CODE_EXTENSIONS.has(extname(file))) return false;
    let known = cache.get(file);
    if (known === undefined) {
      known = isSourceFile(file, root);
      cache.set(file, known);
    }
    return known;
  };
}

// Walks static and dynamic runtime imports from `entries`. Returns each reached
// module mapped to the files that import it. `stopAt` files are reached but not read.
function importGraph(entries, root, readText, stopAt = new Set()) {
  const sourceFileCheck = cachedSourceFileCheck(root);
  const importers = new Map();
  const visited = new Set(entries);
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    for (const target of importTargets(readText(file), file, root, sourceFileCheck)) {
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(file);
      if (visited.has(target) || stopAt.has(target)) continue;
      visited.add(target);
      if (sourceFileCheck(target)) queue.push(target);
    }
  }
  return importers;
}

const defaultReadText = (root) => (file) => readFileSync(resolve(root, file), 'utf8');

const MAIN_ENTRY_POINT = 'src/main/index.ts';

function mainImportedChanges(files, options = {}) {
  const root = options.root ?? REPO_ROOT;
  const candidates = files.filter(
    (file) =>
      file.startsWith('src/') &&
      CODE_EXTENSIONS.has(extname(file)) &&
      !file.endsWith('.svelte') &&
      !UNIT_TEST_RE.test(file),
  );
  if (!candidates.length || !isSourceFile(MAIN_ENTRY_POINT, root)) return [];
  const readText = options.readText ?? defaultReadText(root);
  const reached = importGraph([MAIN_ENTRY_POINT], root, readText);
  return candidates.filter((file) => reached.has(file));
}

// Changed files the harness every spec imports reaches, such as the src/test
// helpers ct-test.ts re-exports. Like the harness, they select the full suite:
// the CT walk does not follow the harness, or every spec would match.
export function ctHarnessChanges(files, options = {}) {
  const root = options.root ?? REPO_ROOT;
  const readText = options.readText ?? defaultReadText(root);
  if (!files.some((file) => CODE_EXTENSIONS.has(extname(file)))) return [];
  const harness = [...CT_HARNESS_WIDE_FILES].filter((file) => isSourceFile(file, root));
  if (!harness.length) return [];
  const reached = importGraph(harness, root, readText);
  return files.filter((file) => reached.has(file) && !CT_HARNESS_WIDE_FILES.has(file));
}

// CT specs a change reaches through the full import graph: a spec mounts a
// host, which composes components, which import stores and helpers. One hop
// through the host missed floating-scroll-to-bottom.ct.spec.ts for a
// ScrollToBottomButton.svelte edit (cloudlands-fe#5160).
export function findRelatedCtTests(files, options = {}) {
  const root = options.root ?? REPO_ROOT;
  const selected = new Set(
    files.filter((file) => testRunner(file) === 'ct' && existsSync(resolve(root, file))),
  );
  const queue = files.filter(
    (file) => CODE_EXTENSIONS.has(extname(file)) && !UNIT_TEST_RE.test(file),
  );
  if (!queue.length) return [...selected].sort();
  const { specs, importers } = ctImportGraph(root, options);
  const seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const importer of importers.get(file) ?? []) {
      if (specs.has(importer)) selected.add(importer);
      queue.push(importer);
    }
  }
  return [...selected].sort();
}

function ctImportGraph(root, options) {
  if (options.graph) return options.graph;
  const ctTests = options.ctTests ?? listCtTests(root);
  const readText = options.readText ?? defaultReadText(root);
  return {
    specs: new Set(ctTests),
    importers: importGraph(ctTests, root, readText, CT_HARNESS_WIDE_FILES),
  };
}

// Breadth-first through importers: every spec `start` reaches, and the
// shortest import chain from `start` to the nearest one.
function reachSpecs(start, specs, importers) {
  const parent = new Map([[start, null]]);
  const queue = [start];
  const reached = new Set();
  let nearest = null;
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    if (specs.has(file)) {
      reached.add(file);
      nearest ??= file;
    }
    for (const importer of importers.get(file) ?? []) {
      if (parent.has(importer)) continue;
      parent.set(importer, file);
      queue.push(importer);
    }
  }
  const path = [];
  for (let file = nearest; file !== null; file = parent.get(file)) path.unshift(file);
  return { reached, path };
}

// Which changed files select the related specs, widest first. Each names the
// direct importer that reaches the most specs and the shortest chain through
// it, so a wide fan-out points at the shared module that causes it.
export function ctFanOut(files, options = {}) {
  const { specs, importers } = ctImportGraph(options.root ?? REPO_ROOT, options);
  const entries = [];
  for (const file of new Set(files)) {
    if (specs.has(file)) continue;
    const { reached } = reachSpecs(file, specs, importers);
    if (!reached.size) continue;
    let widest = null;
    for (const importer of [...(importers.get(file) ?? [])].sort()) {
      const reach = reachSpecs(importer, specs, importers);
      if (reach.reached.size > (widest?.reached.size ?? 0)) widest = { importer, ...reach };
    }
    entries.push({
      file,
      specs: reached.size,
      via: widest?.importer ?? null,
      viaSpecs: widest?.reached.size ?? 0,
      path: widest ? [file, ...widest.path] : [file],
    });
  }
  return entries.sort((a, b) => b.specs - a.specs || a.file.localeCompare(b.file));
}

function isExisting(file, root) {
  return existsSync(resolve(root, file));
}

export function testRunner(file) {
  // Before UNIT_TEST_RE: Playwright discovers specs case-insensitively, so a
  // `.CT.SPEC.TS` under src/ or a `.SPEC.ts` under test/ is a Playwright spec
  // although no unit-test pattern sees it.
  if (isCtSpec(file)) return 'ct';
  if (isRootSpec(file)) return 'playwright';
  if (isIgnoredRootSpec(file)) return 'manual';
  if (!UNIT_TEST_RE.test(file)) return null;
  if (file.startsWith(`${ROOT_TEST_DIR}/`)) return 'manual';
  if (file.startsWith('tests/integration/')) {
    return INTEGRATION_TEST_RE.test(file) ? 'integration' : 'manual';
  }
  if (hasCtSpecSuffix(file)) return 'manual';
  if (VISUAL_TEST_RE.test(file) || VITEST_EXCLUDED_RE.test(file)) return 'manual';
  return 'vitest';
}

export function vitestExcludePatterns(root = REPO_ROOT) {
  return vitestExclusions(root).patterns;
}

function snapshotOwner(file, root) {
  // Vitest's default external snapshot path preserves the complete test basename.
  // Do not guess custom layouts or search for similarly named tests.
  if (basename(dirname(file)) !== '__snapshots__') return null;
  const owner = slash(join(dirname(dirname(file)), basename(file, '.snap')));
  const runner = testRunner(owner);
  if (!runner || runner === 'manual' || !CODE_EXTENSIONS.has(extname(owner))) return null;
  try {
    assertCanonicalPathInsideRoot(resolve(root, owner), root, owner);
    if (!statSync(resolve(root, owner), { throwIfNoEntry: false })?.isFile()) return null;
  } catch {
    return null;
  }

  const exclusions =
    runner === 'vitest'
      ? vitestExclusions(root)
      : runner === 'integration'
        ? vitestExclusions(root, 'tests/integration/vitest.integration.config.ts')
        : { patterns: ['**/node_modules/**'], exclusionsKnown: true };
  // Unknown excludes must not look like an empty policy. Integration's supported
  // root/include settings do not make its literal exclusion policy unknown.
  if (!exclusions.exclusionsKnown) return null;
  const exclude = exclusions.patterns;
  const gitignore = resolve(root, '.gitignore');
  // Only the unit config derives exclusions from .gitignore. The integration
  // config has its own excludes; both Playwright configs set an explicit testDir.
  if (runner === 'vitest' && existsSync(gitignore)) {
    exclude.push(...gitignoreDirExcludes(gitignore));
  }
  const matches = globSync(escapeGlob(owner, { windowsPathsNoEscape: true }), {
    cwd: root,
    ignore: exclude,
    nodir: true,
    dot: true,
    posix: true,
  });
  return matches.includes(owner) ? owner : null;
}

function hasRunnableUnitTests(directory, root, exclude) {
  const absolute = resolve(root, directory);
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) return false;
  const literalDirectory = escapeGlob(directory, { windowsPathsNoEscape: true });
  return globSync(`${literalDirectory}/${VITEST_INCLUDE_GLOB}`, {
    cwd: root,
    ignore: exclude,
    nodir: true,
    posix: true,
  }).some((file) => testRunner(file) === 'vitest');
}

function survivingUnitTestDirectory(file, root, exclude) {
  const directory = dirname(file);
  return directory !== '.' && hasRunnableUnitTests(directory, root, exclude) ? directory : null;
}

function isLintable(file) {
  if (!LINT_EXTENSIONS.has(extname(file))) return false;
  return !/^(?:e2e|test)\//.test(file);
}

function isKnownNonCode(file) {
  return (
    file === 'AGENTS.md' ||
    file.startsWith('docs/') ||
    file.startsWith('messages/') ||
    file.startsWith('static/') ||
    ['.css', '.html', '.json', '.md', '.scss', '.svg', '.yaml', '.yml'].includes(extname(file))
  );
}

// `lint:workflows` (actionlint) inputs: the workflows, the local actions they
// use, the lint config and the gate itself. Only these select its lane.
function isWorkflowLintInput(file) {
  return (
    file.startsWith('.github/workflows/') ||
    /^\.github\/actions\/.+\/action\.ya?ml$/.test(file) ||
    /^\.github\/actionlint\.ya?ml$/.test(file) ||
    file === 'scripts/check-workflows.mjs'
  );
}

function isArchitectureSource(file, root) {
  return (
    (file.startsWith('src/') && CODE_EXTENSIONS.has(extname(file))) ||
    /^scripts\/check-[^/]+\.mjs$/.test(file) ||
    file === 'scripts/type-check.ts' ||
    // Electron helpers run only in the merge queue; lint:electron-test-paths checks them.
    isElectronTestPathInput(file) ||
    // Unit test programs and their error baselines; lint:test-types checks them.
    isTestTypeCheckInput(file) ||
    // Root specs run only nightly; lint:root-spec-stubs checks their virtual-module stubs.
    isRootSpecStubInput(file, root) ||
    basename(file) === 'AGENTS.md'
  );
}

function isRendererSource(file) {
  return (
    file.startsWith('src/') &&
    !file.startsWith('src/main/') &&
    !file.startsWith('src/preload/') &&
    !/^src\/features\/[^/]+\/main\//.test(file) &&
    (CODE_EXTENSIONS.has(extname(file)) || extname(file) === '.css') &&
    !UNIT_TEST_RE.test(file)
  );
}

const MAIN_SHARED_EXACT_FILES = new Set([
  'src/features/observability/event-storage.ts',
  'src/features/observability/event-collector.ts',
  'src/features/line-changes/line-changes.store.ts',
  'src/features/agent/agent-context-registry.ts',
  'src/features/agent/error-handler.ts',
]);

const MAIN_EXCLUDED_SERVICE_FILES = new Set([
  'src/features/agent/agent.service.ts',
  'src/features/accept-changes/background-git-actions.service.ts',
  'src/features/agent/services/unified-agent-creator.ts',
  'src/features/agent/services/batch-operations.service.ts',
]);

const MAIN_RUNTIME_IMPORT_INPUTS = new Set([
  'scripts/fix-esm-imports.ts',
  'scripts/verify-main-runtime-imports.mjs',
  'scripts/generate-build-config.cjs',
]);

function isMainCompiledSharedSource(file) {
  if (
    file.endsWith('.svelte') ||
    UNIT_TEST_RE.test(file) ||
    file.includes('/__tests__/') ||
    /^src\/features\/.*\/browser\//.test(file) ||
    /^src\/features\/.*\.(?:client|store\.svelte)\.ts$/.test(file)
  ) {
    return false;
  }
  return (
    file.startsWith('src/store/utils/') ||
    file.startsWith('src/features/ipc/') ||
    file.startsWith('src/features/mcp/') ||
    file.startsWith('src/features/acp-official/') ||
    file.startsWith('src/features/agent/agent-providers/') ||
    (/^src\/features\/.*\.(?:ipc|service)\.ts$/.test(file) &&
      !MAIN_EXCLUDED_SERVICE_FILES.has(file)) ||
    MAIN_SHARED_EXACT_FILES.has(file)
  );
}

function addBoundary(boundaries, file) {
  if (!file.startsWith('src/')) return;
  if (file.startsWith('src/shared/')) {
    boundaries.add('renderer');
    boundaries.add('main');
    boundaries.add('preload');
  } else if (file.startsWith('src/preload/')) boundaries.add('preload');
  else if (
    file.startsWith('src/main/') ||
    file.startsWith('src/store/main/') ||
    /^src\/features\/[^/]+\/main\//.test(file)
  ) {
    boundaries.add('main');
  } else {
    boundaries.add('renderer');
    if (isMainCompiledSharedSource(file)) boundaries.add('main');
  }
}

function command(id, label, args, lockKind = null) {
  return {
    id,
    label,
    executable: 'pnpm',
    args,
    lockKind,
  };
}

// Playwright's html reporter defaults to `open: 'on-failure'`, which serves the
// report and waits for Ctrl+C: a local run with one failure sat ~2 h on
// "Serving HTML report" and never exited (cloudlands-fe#3392). Every browser
// stage therefore runs non-interactively and retries like CI (retries: 2 in
// both Playwright configs under CI), without CI=1's other effects
// (forbidOnly, one worker).
// CT stages pass it after `--`: npm drops unknown flags before the separator,
// pnpm forwards the separator literally, and the CT launcher strips it only as
// its first argument (a later `--` would turn `--retries=2` into a file filter).
export const PLAYWRIGHT_RETRIES_ARG = '--retries=2';
export const PLAYWRIGHT_CHECK_ENV = Object.freeze({ PLAYWRIGHT_HTML_OPEN: 'never' });

function playwrightCommand(id, label, args, lockKind = null) {
  return { ...command(id, label, args, lockKind), env: { ...PLAYWRIGHT_CHECK_ENV } };
}

function typeChecks(boundaries, svelteCheck) {
  const checks = [];
  if (svelteCheck) checks.push(command('svelte-check', 'Svelte check', ['run', 'check']));
  if (boundaries.has('renderer')) {
    checks.push({
      ...command('tsc-renderer', 'TypeScript (renderer)', [
        'exec',
        'tsc',
        '-p',
        'tsconfig.json',
        '--noEmit',
        '--incremental',
        '--tsBuildInfoFile',
        '.cache/type-check/renderer.tsbuildinfo',
      ]),
      defaultHeapMb: RENDERER_TSC_HEAP_MB,
    });
  }
  if (boundaries.has('main')) {
    checks.push(
      command('generate-build-config', 'Generate main build config (if missing)', [
        'run',
        'generate:build-config',
        '--',
        '--if-missing',
      ]),
      command('tsc-main', 'TypeScript (main)', [
        'exec',
        'tsc',
        '-p',
        'tsconfig.main.json',
        '--noEmit',
        '--incremental',
        '--tsBuildInfoFile',
        '.cache/type-check/main.tsbuildinfo',
      ]),
    );
  }
  if (boundaries.has('preload')) {
    checks.push(
      command('generate-ipc-channels', 'Generate preload IPC channels', [
        'run',
        'generate:ipc-channels',
      ]),
      command('tsc-preload', 'TypeScript (preload)', [
        'exec',
        'tsc',
        '-p',
        'tsconfig.preload.json',
        '--noEmit',
        '--incremental',
        '--tsBuildInfoFile',
        '.cache/type-check/preload.tsbuildinfo',
      ]),
    );
  }
  return checks;
}

function formatAndLintChecks(existing) {
  const formatFiles = existing.filter((file) => FORMAT_EXTENSIONS.has(extname(file)));
  const lintFiles = existing.filter(isLintable);
  const checks = [];
  if (formatFiles.length)
    checks.push(
      command('prettier', 'Prettier (changed files)', [
        'exec',
        'prettier',
        '--check',
        ...formatFiles,
      ]),
    );
  if (lintFiles.length)
    checks.push(command('eslint', 'ESLint (changed files)', ['exec', 'eslint', ...lintFiles]));
  return checks;
}

// The trigger-header violations this change introduced, which CI's
// lint:verify-changed-triggers fails on: those in changed or added suites, or
// all of them when the change edits the detector. The rest predate the change
// and only warn, so an unrelated regression on main does not block local work.
function blockingTriggerViolations(violations, files) {
  if (files.some((file) => TRIGGER_DETECTOR_FILES.has(file))) return violations;
  const changed = new Set(files);
  return violations.filter((entry) => changed.has(entry.path));
}

function changedSuiteViolations(files, root) {
  const changed = new Set(files);
  const detector = files.some((file) => TRIGGER_DETECTOR_FILES.has(file));
  const suites = collectTestFiles(root, (file) => detector || changed.has(file));
  return blockingTriggerViolations(inspectDeclaredSuites(suites).violations, files);
}

const architectureCheck = () => ({
  ...command('architecture', 'Architecture gates (repo-wide static scans)', [
    'run',
    'lint:architecture',
  ]),
  env: { [SKIP_WORKFLOW_LINT_ENV]: '1' },
});

const workflowLintCheck = () => ({
  ...command('workflows', 'Workflow lint (actionlint)', ['run', 'lint:workflows']),
  // An inherited skip from the caller's shell must not pass this lane unlinted.
  env: { [SKIP_WORKFLOW_LINT_ENV]: '0' },
});

const packageScriptsCheck = () =>
  command('package-scripts', 'Package scripts lint', ['run', 'lint:package-scripts']);
const i18nCompletenessCheck = () =>
  command('i18n-completeness', 'Locale catalog completeness', ['run', 'lint:i18n-completeness']);
const i18nStringsCheck = () =>
  command('i18n-strings', 'Translation strings (required inventory scan)', [
    'run',
    'lint:i18n-strings',
  ]);
const deadCodeCheck = () =>
  command('knip', 'Dead code (knip, repo-wide)', ['run', 'lint:dead-code']);
const mainRuntimeImportChecks = () => [
  command('build-main', 'Build main process', ['run', 'build:main']),
  {
    ...command(
      'verify-main-runtime-imports',
      'Verify main process imports only runtime dependencies',
      ['run', 'verify:main-runtime-imports'],
    ),
    requiresChecks: ['build-main'],
  },
];

const uiInvariantsCheck = () =>
  command('vitest-ui-invariants', 'Vitest UI invariants (repo-wide ratchets)', [
    'run',
    'test:ui-invariants',
  ]);

// The files ESLint lints with type information (eslint.config.js): their
// rules read types from other files, so an edit anywhere in the main or preload
// program can fail an unchanged file. Both the full and static plans lint them;
// verify-changed.test.ts pins this list to the config.
export const TYPE_AWARE_LINT_FILES = Object.freeze([
  'src/main/**/*.ts',
  'src/features/*/main/**/*.ts',
  'src/shared/main/**/*.ts',
  'src/shared/git/**/*.ts',
  'src/preload/**/*.ts',
]);

// Those programs follow imports out of the /main/ folders (src/store/main,
// src/types, feature IPC modules, shared utils), but never include `.svelte`
// components, renderer store slices, `src/lib/components/`, or test files.
const TYPE_AWARE_LINT_INPUT_RE = /^tsconfig\.(?:main|preload(?:\.lint)?)\.json$/;
const TYPE_AWARE_LINT_EXCLUDED_RE = /^(?:src\/store\/renderer\/|src\/lib\/components\/)/;

function canAffectTypeAwareLint(file) {
  if (TYPE_AWARE_LINT_INPUT_RE.test(file)) return true;
  if (!file.startsWith('src/') || !CODE_EXTENSIONS.has(extname(file))) return false;
  if (file.endsWith('.svelte') || UNIT_TEST_RE.test(file)) return false;
  return !TYPE_AWARE_LINT_EXCLUDED_RE.test(file);
}

function typeAwareLintCheck(files) {
  if (!files.some(canAffectTypeAwareLint)) return [];
  return [
    command('eslint-type-aware', 'ESLint (type-aware main and preload files)', [
      'exec',
      'eslint',
      '--no-error-on-unmatched-pattern',
      ...TYPE_AWARE_LINT_FILES,
    ]),
  ];
}

// Static lane: what CI's Type Check & Lint job runs, minus what
// STATIC_CI_PARITY names as skipped. Prettier and ESLint follow the change set;
// the rest is repo-wide, since an edit in one process can break a consumer in
// another. The UI invariant suites run last, after every type check.
function createStaticVerificationPlan(files, root) {
  const existing = files.filter((file) => isExisting(file, root));
  return {
    files,
    prerequisites: [],
    checks: [
      ...formatAndLintChecks(existing),
      ...typeAwareLintCheck(files),
      i18nStringsCheck(),
      i18nCompletenessCheck(),
      packageScriptsCheck(),
      deadCodeCheck(),
      command('ui-components', 'UI component audit', ['run', 'lint:ui-components']),
      command('design-cheatsheet', 'Design cheatsheet freshness', [
        'run',
        'lint:design-cheatsheet',
      ]),
      {
        ...command('accessibility', 'Accessibility lint', []),
        executable: 'bash',
        args: ['scripts/check-accessibility.sh'],
      },
      architectureCheck(),
      ...(files.some(isWorkflowLintInput) ? [workflowLintCheck()] : []),
      ...typeChecks(new Set(['renderer', 'main', 'preload']), true),
      uiInvariantsCheck(),
    ],
    fallbackReasons: [],
    triggerViolations: [],
    blockingTriggerViolations: changedSuiteViolations(files, root),
  };
}

const CI_SETUP = Object.freeze({ skip: 'CI runner setup, not a check' });
const INSTALL_CHECKED = Object.freeze({
  skip: 'verify:static checks the install (check-deps-fresh --installed-only) before any check',
});
const CHANGED_FILES_ONLY =
  'checks only the changed files; main is clean, so only they can add a finding (after a lint config edit, run pnpm run lint)';
const ESLINT_SCOPE =
  'lints the changed files, and every type-aware main and preload file (eslint-type-aware) when a source file or their tsconfig changes; main is clean, so nothing else can add a finding (after a lint config edit, run pnpm run lint)';

const RENDERER_TSC = Object.freeze({
  check: 'tsc-renderer',
  note: 'runs tsc on the same tsconfig.json program, without the type-check.ts wrapper',
});

// CI's split static check jobs (Lint, Architecture Validation, Type Check &
// Main Build), step by step: the static check that covers each step, or why
// verify:static does not run it. A bare check id must run the step's own
// command or package script; `note` says how a check differs. A step that runs
// a chained package script maps each link under `parts`. verify:static passed
// twice on cloudlands-fe#5283 and then CI failed on a UI invariant suite;
// verify-changed.test.ts fails when this table and the jobs drift.
export const STATIC_CI_PARITY = Object.freeze({
  workflow: '.github/workflows/intent-pr.yml',
  jobs: Object.freeze(['checks-lint', 'checks-architecture', 'checks-types']),
  steps: Object.freeze({
    Checkout: CI_SETUP,
    'Setup pnpm': CI_SETUP,
    'Wait before retrying pnpm setup': CI_SETUP,
    'Retry pnpm setup': CI_SETUP,
    'Setup Node.js': CI_SETUP,
    'Cache pnpm store': CI_SETUP,
    'Install dependencies': CI_SETUP,
    'Cache ESLint': CI_SETUP,
    'actions/setup-python': CI_SETUP,
    "python3 -m pip install 'PyYAML==6.0.3'": CI_SETUP,
    'python3 -I -B scripts/test-ci-event-policy.py': {
      skip: 'tests the workflow job conditions and needs PyYAML; run it after a workflow edit',
    },
    'Cold-checkout gates': {
      parts: {
        'node scripts/check-deps-fresh.mjs': INSTALL_CHECKED,
        'eslint --cache --cache-strategy content .': { check: 'eslint', note: ESLINT_SCOPE },
        'lint:i18n-strings': 'i18n-strings',
        'lint:i18n-completeness': 'i18n-completeness',
        'lint:package-scripts': 'package-scripts',
        'lint:dead-code': 'knip',
        'lint:ui-components': 'ui-components',
        'lint:design-cheatsheet': 'design-cheatsheet',
        'format:check': { check: 'prettier', note: CHANGED_FILES_ONLY },
      },
    },
    'Generate build config': 'generate-build-config',
    'Generate IPC channels': 'generate-ipc-channels',
    'Generate i18n messages': {
      skip: 'setup, not a check: verify:changed generates the i18n messages before the first check',
    },
    'Svelte check': 'svelte-check',
    'Type check (renderer)': RENDERER_TSC,
    'Type check (preload)': {
      check: 'tsc-preload',
      note: 'runs tsc on the same tsconfig.preload.json program with incremental build info under .cache/type-check/',
    },
    'Accessibility lint': 'accessibility',
    'Architecture validation': {
      parts: {
        'node scripts/check-deps-fresh.mjs': INSTALL_CHECKED,
        'lint:architecture': {
          check: 'architecture',
          note: 'actionlint runs as its own workflows check, only when a workflow input changes: it can hang on a loaded host (cloudlands-fe#4332)',
        },
        'lint:verify-changed-triggers': {
          skip: 'verify:static blocks the trigger-header violations of changed suites before any check; older ones only warn',
        },
        'type-check:renderer': RENDERER_TSC,
        'test:ui-invariants': 'vitest-ui-invariants',
      },
    },
    'Build main process': {
      check: 'tsc-main',
      note: 'type-checks tsconfig.main.json without emitting dist/main',
    },
    'Verify main process imports only runtime dependencies': {
      skip: 'reads the dist/main bundle that build:main emits; verify:static writes no build output (run in verify:changed)',
    },
  }),
});

export function createVerificationPlan(files, options = {}) {
  const root = options.root ?? REPO_ROOT;
  if (options.static) return createStaticVerificationPlan(files, root);
  const declared = options.declaredSuites
    ? { suites: options.declaredSuites, violations: [] }
    : listDeclaredSuites(root);
  const existing = files.filter((file) => isExisting(file, root));
  const snapshots = new Map(
    files
      .filter((file) => extname(file) === '.snap')
      .map((file) => [file, snapshotOwner(file, root)]),
  );
  const testFiles = [...new Set([...existing, ...[...snapshots.values()].filter(Boolean)])];
  const directTests = (runner) => testFiles.filter((file) => testRunner(file) === runner);
  const directCt = directTests('ct');
  const directIntegration = directTests('integration');
  const directPlaywright = directTests('playwright');
  const deletedUnitTests = files.filter(
    (file) => testRunner(file) === 'vitest' && !isExisting(file, root),
  );
  const vitestExclude = vitestExclusions(root);
  const deletedUnitDirectories = deletedUnitTests
    .map((file) => survivingUnitTestDirectory(file, root, vitestExclude.patterns))
    .filter(Boolean);
  const directUnit = [...new Set([...directTests('vitest'), ...deletedUnitDirectories])];
  const relatedSources = existing.filter(
    (file) =>
      RELATED_SOURCE_RE.test(file) &&
      CODE_EXTENSIONS.has(extname(file)) &&
      !UNIT_TEST_RE.test(file),
  );
  const packageScripts = files.includes('package.json');
  const packageScriptsOnly = packageScripts && options.packageJsonChange?.kind === 'scripts-only';
  const scriptLanes = packageScriptsOnly
    ? lanesForChangedScripts(options.packageJsonChange)
    : new Set();
  const uiInvariants = files.some(isRendererSource) || scriptLanes.has('ui-invariants');
  const declaredSelection = selectDeclaredSuites(declared.suites, files);
  if (packageScriptsOnly && vitestExclude.complete)
    declaredSelection.push(...packageJsonReaderSuites(root, vitestExclude.patterns));
  const declaredUnit = [...new Set(declaredSelection)]
    .sort()
    .filter(
      (suite) => !directUnit.some((direct) => suite === direct || suite.startsWith(`${direct}/`)),
    );
  let architecture = files.some((file) => isArchitectureSource(file, root));
  const workflowLint = files.some(isWorkflowLintInput) || scriptLanes.has('workflows');
  const typeCheckWrapper =
    files.includes('scripts/type-check.ts') || scriptLanes.has('type-check-wrapper');
  const deadCode = files.some(
    (file) =>
      CODE_EXTENSIONS.has(extname(file)) ||
      file === 'knip.jsonc' ||
      file === 'package.json' ||
      /^tsconfig[^/]*\.json$/.test(file),
  );
  const boundaries = new Set();
  let svelteCheck = false;
  let fullUnit = false;
  const fullCtReasons = [];
  let fullPlaywright = false;
  const fallbackReasons = [];
  if (scriptLanes.has('svelte-check')) svelteCheck = true;
  if (scriptLanes.has('main')) boundaries.add('main');
  if (scriptLanes.has('preload')) boundaries.add('preload');

  for (const file of files) {
    // A resolved snapshot selects its runner above; it did not change source or types.
    if (snapshots.get(file)) continue;
    if (file === 'package.json' && packageScriptsOnly) {
      architecture = true;
      if (scriptLanes.has('ct')) fullCtReasons.push(file);
      continue;
    }
    addBoundary(boundaries, file);
    if (file.endsWith('.svelte') || SVELTE_CHECK_INPUT_FILES.has(file)) svelteCheck = true;
    if (file === 'tsconfig.json') boundaries.add('renderer');
    else if (file === 'tsconfig.main.json') boundaries.add('main');
    else if (file === 'tsconfig.preload.json') boundaries.add('preload');
    else if (ROOT_PLAYWRIGHT_CONFIG_FILES.has(file)) fullPlaywright = true;
    else if (file === 'vitest.config.ts') fullUnit = true;
    // The one CT-contract list (scripts/ct-contract-paths.mjs).
    if (isCtContractPath(file)) fullCtReasons.push(file);

    const known =
      CODE_EXTENSIONS.has(extname(file)) ||
      isKnownNonCode(file) ||
      file === 'knip.jsonc' ||
      /^(?:scripts|tests\/integration)\//.test(file) ||
      /^(?:eslint|playwright|postcss|prettier|svelte|tailwind|tsconfig|vite|vitest)[^/]*\./.test(
        file,
      );
    if (snapshots.has(file) || FULL_RISK_FILES.has(file) || !known) {
      fallbackReasons.push(file);
      architecture = true;
      fullUnit = true;
      boundaries.add('renderer');
      boundaries.add('main');
      boundaries.add('preload');
      svelteCheck = true;
    }
  }
  if (
    !boundaries.has('main') &&
    mainImportedChanges(files, { root, readText: options.readText }).length
  ) {
    boundaries.add('main');
  }

  // Runs first, even when a later Vitest lane covers it: it takes seconds, and the
  // suite lane reported a stale allowlist entry ~29 minutes in (cloudlands-fe#5048).
  const checks = files.some(
    (file) => /^messages\/[^/]+\.json$/.test(file) || LOCALE_COMPLETENESS_INPUTS.has(file),
  )
    ? [i18nCompletenessCheck()]
    : [];
  checks.push(...formatAndLintChecks(existing), ...typeAwareLintCheck(files));
  // actionlint can hang on a loaded host (rhysd/actionlint#702; cloudlands-fe#4332),
  // so the architecture lane skips it and it runs only for its own inputs.
  if (architecture) checks.push(architectureCheck());
  if (workflowLint) checks.push(workflowLintCheck());
  if (packageScripts) checks.push(packageScriptsCheck());
  if (typeCheckWrapper)
    checks.push(
      command('type-check-wrapper', 'Type check (wrapper, all programs)', ['run', 'type-check']),
    );
  // Selected test coverage is only equivalent if the real-repository test can run.
  const suiteCovered = (requiredSuite) =>
    vitestExclude.complete &&
    (fullUnit ||
      [...directUnit, ...declaredUnit].some(
        (suite) => suite === requiredSuite || requiredSuite.startsWith(`${suite}/`),
      )) &&
    globSync(requiredSuite, {
      cwd: root,
      ignore: vitestExclude.patterns,
      nodir: true,
    }).length > 0;
  if (
    scriptLanes.has('i18n-strings') ||
    (files.some(isEnforcedFile) && !suiteCovered(TRANSLATION_INVENTORY_SUITE))
  )
    checks.push(i18nStringsCheck());
  if (deadCode) checks.push(deadCodeCheck());
  // Static type checks run before every test lane. A run stops at its first
  // failure, so a load-sensitive test timeout would otherwise hide a real type
  // error until it passed (cloudlands-fe#4115 needed three runs to see one).
  checks.push(...typeChecks(boundaries, svelteCheck));
  if (
    boundaries.has('main') ||
    scriptLanes.has('main-runtime-imports') ||
    files.some((file) => MAIN_RUNTIME_IMPORT_INPUTS.has(file))
  ) {
    checks.push(...mainRuntimeImportChecks());
  }
  if (fullUnit)
    checks.push(
      command(
        'vitest-full',
        'Vitest unit suite (safe fallback)',
        ['exec', 'vitest', 'run', '--config', 'vitest.config.ts', '--maxWorkers=1'],
        'vitest-full',
      ),
    );
  else {
    if (directUnit.length) {
      checks.push(
        command('vitest-direct', 'Vitest (changed tests)', [
          'exec',
          'vitest',
          'run',
          '--config',
          'vitest.config.ts',
          ...directUnit,
        ]),
      );
    }
  }
  // The unit fallback excludes integration tests, so it cannot replace this lane.
  if (directIntegration.length) {
    checks.push(
      command('vitest-integration', 'Vitest integration (changed tests)', [
        'exec',
        'vitest',
        'run',
        '--config',
        'tests/integration/vitest.integration.config.ts',
        ...directIntegration,
      ]),
    );
  }
  if (!fullUnit) {
    if (relatedSources.length) {
      checks.push(
        command('vitest-related', 'Vitest (tests related to changed sources)', [
          'exec',
          'vitest',
          'related',
          '--run',
          '--config',
          'vitest.config.ts',
          ...relatedSources,
        ]),
      );
    }
    if (declaredUnit.length) {
      checks.push(
        command('vitest-declared', 'Vitest (suites declaring changed paths as triggers)', [
          'exec',
          'vitest',
          'run',
          '--config',
          'vitest.config.ts',
          ...declaredUnit,
        ]),
      );
    }
    if (uiInvariants) checks.push(uiInvariantsCheck());
  }

  for (const file of ctHarnessChanges(files, { root, readText: options.readText })) {
    if (!fullCtReasons.includes(file)) fullCtReasons.push(file);
  }
  // A skipped full suite still runs the specs that import a changed file, except
  // through the harness every spec imports, which would select them all again.
  // Past CT_RELATED_CAP the related specs become a full-suite sweep, so a
  // skipped full suite runs only the changed specs.
  const ctInputs = [...files.filter((file) => !CT_HARNESS_WIDE_FILES.has(file)), ...directCt];
  const needsCtGraph =
    (fullCtReasons.length === 0 || options.skipCtFull) &&
    ctInputs.some((file) => CODE_EXTENSIONS.has(extname(file)) && !UNIT_TEST_RE.test(file));
  const sharedCtGraph = needsCtGraph
    ? ctImportGraph(root, { ctTests: options.ctTests, readText: options.readText })
    : undefined;
  const ctOptions = {
    root,
    ctTests: options.ctTests,
    readText: options.readText,
    graph: sharedCtGraph,
  };
  let relatedCt =
    fullCtReasons.length > 0 && !options.skipCtFull ? [] : findRelatedCtTests(ctInputs, ctOptions);
  let ctFanOutEntries = [];
  if (relatedCt.length > CT_RELATED_CAP) {
    fullCtReasons.push(
      `${relatedCt.length} related component test specs (over the ${CT_RELATED_CAP}-spec cap)`,
    );
    ctFanOutEntries = ctFanOut(ctInputs, ctOptions);
    relatedCt = directCt;
  }
  const fullCt = fullCtReasons.length > 0 && !options.skipCtFull;
  if (fullCt)
    checks.push(
      playwrightCommand(
        'ct-full',
        CT_FULL_LABEL,
        ['run', 'test:ct', '--', PLAYWRIGHT_RETRIES_ARG],
        'ct',
      ),
    );
  else if (relatedCt.length) {
    checks.push(
      playwrightCommand(
        'ct-related',
        ctFanOutEntries.length
          ? 'Playwright component tests (changed specs)'
          : 'Playwright component tests (import graph)',
        ['run', 'test:ct', '--', PLAYWRIGHT_RETRIES_ARG, ...relatedCt],
        'ct',
      ),
    );
  }
  if (fullPlaywright)
    checks.push(
      playwrightCommand('playwright-full', 'Playwright browser suite (config changed)', [
        'run',
        'test:playwright',
        PLAYWRIGHT_RETRIES_ARG,
      ]),
    );
  else if (directPlaywright.length) {
    checks.push(
      playwrightCommand('playwright-direct', 'Playwright browser tests (changed specs)', [
        'exec',
        'playwright',
        'test',
        PLAYWRIGHT_RETRIES_ARG,
        ...directPlaywright,
      ]),
    );
  }
  // These are planner-owned selections using the standard unit config. Pass only
  // their file filters to the shared launcher policy; related selection remains
  // conservative because it can reach any consumer through the import graph.
  const unitSelections = new Map([
    ['vitest-direct', directUnit],
    ['vitest-declared', declaredUnit],
    ['vitest-full', []],
    ['vitest-related', ['related', ...relatedSources]],
  ]);
  const prerequisiteId = 'transfer-selection-fixtures';
  const prerequisites = [];
  const buildConfig = generatedBuildConfigPrerequisite({ root });
  for (const check of checks) {
    // Every unit lane imports generated config, including repo-wide UI invariants.
    if (!check.id.startsWith('vitest-')) continue;
    check.dependsOn = [buildConfig.id];
    const selection = unitSelections.get(check.id);
    if (selection && requiresTransferSelectionFixtures(selection, { root })) {
      check.dependsOn.push(prerequisiteId);
    }
  }
  if (checks.some((check) => check.dependsOn?.includes(buildConfig.id))) {
    prerequisites.push(buildConfig);
  }
  if (checks.some((check) => check.dependsOn?.includes(prerequisiteId))) {
    prerequisites.push({
      id: prerequisiteId,
      label: 'Validate canonical transfer-selection fixtures',
      executable: process.execPath,
      args: [resolve(REPO_ROOT, 'scripts/transfer-selection-fixtures.mjs')],
      lockKind: null,
    });
  }
  return {
    files,
    prerequisites,
    checks,
    fullCtReasons,
    ctFanOut: ctFanOutEntries,
    skipped:
      fullCtReasons.length && options.skipCtFull
        ? [
            {
              id: 'ct-full',
              label: CT_FULL_LABEL,
              reasons: fullCtReasons,
              command: CT_FULL_SEPARATE_COMMAND,
            },
          ]
        : [],
    fallbackReasons: [...new Set(fallbackReasons)].sort(),
    triggerViolations: declared.violations.map((entry) => entry.path),
    blockingTriggerViolations: blockingTriggerViolations(declared.violations, files),
    ...(packageScripts && options.packageJsonChange
      ? { packageJsonChange: options.packageJsonChange }
      : {}),
  };
}

export function verificationLockKey(check, env = process.env) {
  if (check.lockKind === 'vitest-full') return 'vitest-full';
  if (check.lockKind === 'ct') return ctLockKey(env);
  return null;
}

function ctFullDeferredHint(skipped) {
  return `Run it separately with: ${skipped.command}, or inline by adding --ct-full`;
}

function shellQuote(value) {
  return /^[A-Za-z0-9_./:=+-]+$/.test(value) ? value : JSON.stringify(value);
}

export function printPlan(plan, dryRun, log = console.log) {
  log(`verify:changed: ${plan.files.length} file(s)`);
  for (const file of plan.files) log(`  - ${file}`);
  if (plan.packageJsonChange?.kind === 'scripts-only') {
    const names = plan.packageJsonChange.scripts;
    log(
      `verify:changed: package.json changes only scripts${names.length ? ` (${names.join(', ')})` : ''}; no full-suite fallback`,
    );
  } else if (plan.packageJsonChange?.kind === 'other') {
    log(`verify:changed: package.json ${plan.packageJsonChange.reason}; full-suite fallback`);
  }
  if (plan.fallbackReasons.length) {
    log(`verify:changed: safe fallback for ${plan.fallbackReasons.join(', ')}`);
  }
  const ctFullBy = plan.fullCtReasons?.join(', ');
  if (plan.checks.some((check) => check.id === 'ct-full')) {
    log(
      `verify:changed: --ct-full: running the full component suite selected by ${ctFullBy}; expect ${CT_FULL_EXPECTED_DURATION} for it alone. Leave out --ct-full to defer it to a separate run (the nightly run covers it too)`,
    );
  }
  for (const skipped of plan.skipped ?? []) {
    log(
      `verify:changed: full component suite deferred, not run here: selected by ${skipped.reasons.join(', ')}, it takes ${CT_FULL_EXPECTED_DURATION} (the nightly run covers it too). ${ctFullDeferredHint(skipped)}`,
    );
  }
  printCtFanOut(plan.ctFanOut ?? [], log);
  const blocking = new Set((plan.blockingTriggerViolations ?? []).map((entry) => entry.path));
  const outside = (plan.triggerViolations ?? []).filter((file) => !blocking.has(file));
  if (outside.length) {
    log(
      `verify:changed: warning: ${outside.length} vitest suite(s) outside the verified files read the tree from disk without a ${TRIGGER_MARKER} header and are never selected here; CI fails on them too, see pnpm run lint:verify-changed-triggers`,
    );
  }
  if (plan.prerequisites?.length) {
    log('verify:changed: prerequisites (before all selected checks)');
    for (const prerequisite of plan.prerequisites) {
      log(
        `  - ${prerequisite.id}: ${[prerequisite.executable, ...prerequisite.args].map(shellQuote).join(' ')}`,
      );
    }
  }
  log(`verify:changed: ${plan.checks.length} check(s)`);
  for (const check of plan.checks) {
    const dependencies = check.dependsOn?.length
      ? ` [requires: ${check.dependsOn.join(', ')}]`
      : '';
    const env = Object.entries(check.env ?? {}).map(([key, value]) => `${key}=${value}`);
    log(
      `  - ${check.label}${dependencies}: ${[...env, check.executable, ...check.args].map(shellQuote).join(' ')}`,
    );
  }
  if (dryRun) log('verify:changed: dry-run; no commands were run');
}

const CT_FAN_OUT_SHOWN = 5;

function printCtFanOut(entries, log) {
  if (!entries.length) return;
  log('verify:changed: component test fan-out by changed file:');
  for (const entry of entries.slice(0, CT_FAN_OUT_SHOWN)) {
    const via = entry.via ? `, ${entry.viaSpecs} via ${entry.via}` : '';
    log(`  - ${entry.file}: ${entry.specs} spec(s)${via}`);
    if (entry.path.length > 1) log(`      ${entry.path.join(' -> ')}`);
  }
  const more = entries.length - CT_FAN_OUT_SHOWN;
  if (more > 0) log(`  ... and ${more} more file(s)`);
}

const activeChildren = new Set();
// Set once a termination signal arrives; no further check starts afterwards.
let terminating = false;

/**
 * The environment a check's child process runs with: the caller's env, no git
 * prompts, the check's own pinned variables (which win, so an inherited
 * `PLAYWRIGHT_HTML_OPEN=always` cannot reintroduce the hang), and the
 * held-lock marker when the parent already owns the lock.
 */
export function checkEnvironment(check, { heldLock = null, baseEnv = process.env } = {}) {
  const env = { ...baseEnv, GIT_TERMINAL_PROMPT: '0', ...(check.env ?? {}) };
  if (check.defaultHeapMb) {
    env.NODE_OPTIONS = nodeOptionsWithHeapFloor(env.NODE_OPTIONS, check.defaultHeapMb);
  }
  if (heldLock) env[HELD_LOCK_ENV] = heldLock;
  return env;
}

/** Retained tail of a captured check's output, enough to explain a failure. */
const CAPTURED_OUTPUT_LIMIT = 256 * 1024;
const CAPTURE_DRAIN_MS = 2_000;
const EXCERPT_LINES = 15;
const EXCERPT_LINE_WIDTH = 240;
const PENDING_LINE_LIMIT = 64 * 1024;

/** Terminal text as it reads on screen: no escape codes, and only the last redraw of a `\r` line. */
function plainLines(text) {
  return text
    .split('\n')
    .map((line) => stripVTControlCharacters(line.replace(/\r$/, '')).split('\r').pop());
}

/** The last non-blank lines of a failed check's output, for the failure summary. */
export function failureExcerpt(output, limit = EXCERPT_LINES) {
  return plainLines(output ?? '')
    .filter((line) => line.trim() && !/\bELIFECYCLE\b/.test(line))
    .slice(-limit)
    .map((line) =>
      line.length > EXCERPT_LINE_WIDTH ? `${line.slice(0, EXCERPT_LINE_WIDTH - 1)}…` : line,
    );
}

/** Appends a check's output to its log as plain text, one complete line at a time per stream. */
function openCheckLog(path, header) {
  mkdirSync(dirname(path), { recursive: true });
  let fd = openSync(path, 'a');
  writeSync(fd, header);
  const pending = new Map();
  const put = (text) => writeSync(fd, `${plainLines(text).join('\n')}\n`);
  return {
    write(stream, chunk) {
      if (fd === null) return;
      const lines = `${pending.get(stream) ?? ''}${chunk}`.split('\n');
      let rest = lines.pop();
      // A redraw-only stream never ends a line; do not hold it in memory unbounded.
      if (rest.length > PENDING_LINE_LIMIT) {
        lines.push(rest.split('\r').pop());
        rest = '';
      }
      pending.set(stream, rest);
      if (lines.length) put(lines.join('\n'));
    },
    close() {
      if (fd === null) return;
      for (const rest of pending.values()) if (rest) put(rest);
      closeSync(fd);
      fd = null;
    },
  };
}

/**
 * How a check's child process writes its output. Real runs stream it to the
 * terminal. Under Vitest a check is a practice run that a script test starts
 * on purpose (often expected to fail), so its output is captured and attached
 * to the failure instead: its FAIL lines and failure counts must not appear in
 * the parent suite's log, where they read as real failures (cloudlands-fe#3939).
 */
export function checkOutputMode(env = process.env) {
  return env.VITEST ? 'capture' : 'inherit';
}

/**
 * Runs one check. With `logPath`, its stdout and stderr are also written to that
 * file, so a failure can be read later without rerunning the check.
 */
async function runCheck(
  check,
  root,
  { heldLock = null, output = checkOutputMode(), logPath = null } = {},
) {
  const capture = output === 'capture';
  const piped = capture || !!logPath;
  if (!capture) console.log(`\n[verify:changed] ${check.label}`);
  const launcher =
    check.executable === 'pnpm'
      ? pnpmInvocation(check.args)
      : { executable: check.executable, args: check.args, shell: false };
  // A locked check spawns the CT launcher, which takes the same `ct-<port>`
  // lock for direct runs; tell it the lock is already held so it does not
  // wait on its own parent.
  const rawEnv = checkEnvironment(check, { heldLock });
  const env = check.executable === 'pnpm' ? pnpmChildEnv(rawEnv) : rawEnv;
  // A piped child no longer sees a terminal; keep the colors the terminal showed.
  if (piped && !capture && process.stdout.isTTY && env.NO_COLOR === undefined)
    env.FORCE_COLOR ??= '1';
  const checkLog = logPath
    ? openCheckLog(logPath, `$ ${[check.executable, ...check.args].map(shellQuote).join(' ')}\n\n`)
    : null;
  await new Promise((resolveRun, reject) => {
    const child = spawn(launcher.executable, launcher.args, {
      cwd: root,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : piped ? ['inherit', 'pipe', 'pipe'] : 'inherit',
      shell: launcher.shell,
      env,
    });
    let captured = '';
    for (const [stream, terminal] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ]) {
      // Decode per stream so a multibyte character split across chunks survives.
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk) => {
        captured = (captured + chunk).slice(-CAPTURED_OUTPUT_LIMIT);
        checkLog?.write(stream, chunk);
        if (!capture) terminal.write(chunk);
      });
    }
    activeChildren.add(child);
    child.on('error', (error) => {
      activeChildren.delete(child);
      checkLog?.close();
      reject(error);
    });
    let settled = false;
    const settle = (code, signal) => {
      if (settled) return;
      settled = true;
      activeChildren.delete(child);
      checkLog?.close();
      if (code === 0) resolveRun();
      else {
        const reason = `${check.label} failed${signal ? ` with ${signal}` : ` with exit code ${code ?? 1}`}`;
        const details = capture
          ? `\n--- captured output of ${check.label} ---\n${captured.trimEnd()}\n--- end of captured output ---`
          : '';
        reject(
          Object.assign(new Error(reason + details), {
            exitCode: code,
            signal,
            ...(piped ? { output: captured } : {}),
            ...(logPath ? { logPath } : {}),
          }),
        );
      }
    };
    child.on('exit', (code, signal) => {
      if (!piped) return settle(code, signal);
      // Let the pipes drain, but never wait on a grandchild (a CT server, a
      // Playwright worker) that inherited them and outlives the check.
      const drained = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(code, signal);
      }, CAPTURE_DRAIN_MS);
      child.once('close', () => {
        clearTimeout(drained);
        settle(code, signal);
      });
    });
  });
}

const REPORTER_PATH = resolve(REPO_ROOT, 'scripts/verify-changed-receipt-reporter.mjs');
const RUN_FILES_PATH = resolve(REPO_ROOT, 'scripts/verify-changed-run-files.mjs');
// Generated modules that tests import, keyed by the tracked inputs that regenerate
// them; `vitest related` cannot see through the generator otherwise.
const GENERATED_MODULES = [
  {
    input: (file) => /^messages\/[^/]+\.json$/.test(file) || file.startsWith('project.inlang/'),
    modules: ['src/shared/paraglide/messages.js', 'src/shared/paraglide/runtime.js'],
  },
  { input: (file) => file === 'src/preload/index.template.ts', modules: ['src/preload/index.ts'] },
];

/**
 * Unit test files whose earlier results the changes in `changed` can affect,
 * using the planner's own selection rules (direct edits, the Vitest import
 * graph, declared triggers, UI invariants and full-risk fallbacks). Anything
 * the rules cannot attribute returns `{ all: true }`.
 */
export async function invalidatedUnitFiles(changed, root = REPO_ROOT, options = {}) {
  const resolveSelections = options.resolveUnitSelections ?? resolveUnitSelections;
  // A deleted module or asset (.json, .css, ?raw import) can break an unchanged
  // importer that the current graph no longer shows. Only tests and docs are exempt.
  const deleted = changed.find(
    (file) => !isExisting(file, root) && testRunner(file) === null && extname(file) !== '.md',
  );
  if (deleted) return { all: true, reason: `deleted module ${deleted}` };
  const plan = createVerificationPlan(changed, { root, ctTests: [] });
  if (plan.checks.some((check) => check.id === 'vitest-full'))
    return { all: true, reason: `full unit fallback (${plan.fallbackReasons.join(', ')})` };
  const checks = plan.checks.filter((check) =>
    ['vitest-direct', 'vitest-declared', 'vitest-ui-invariants'].includes(check.id),
  );
  const generated = GENERATED_MODULES.filter((entry) => changed.some(entry.input))
    .flatMap((entry) => entry.modules)
    .filter((file) => isExisting(file, root));
  const related = [
    ...changed.filter((file) => isExisting(file, root) && testRunner(file) === null),
    ...generated,
  ];
  if (related.length)
    checks.push(
      command('vitest-related', 'Invalidation (related)', [
        'exec',
        'vitest',
        'related',
        '--run',
        '--config',
        'vitest.config.ts',
        ...related,
      ]),
    );
  // Undeclared disk-reading suites cannot be attributed to any change.
  const files = new Set(plan.triggerViolations ?? []);
  for (const file of changed) if (testRunner(file) === 'vitest') files.add(file);
  if (checks.length) {
    try {
      const selections = await resolveSelections({ ...plan, checks }, root, { allowEmpty: true });
      for (const selection of selections) for (const file of selection.files) files.add(file);
    } catch (error) {
      return { all: true, reason: `invalidation discovery failed: ${error.message}` };
    }
  }
  return { all: false, files };
}

/**
 * Package files edited since the attempt hashed its source. Each check reads the
 * live worktree, so after an edit a check can pass on a tree the attempt never
 * recorded (cloudlands-fe#5290: knip passed on a fix committed mid-run).
 * knip's canaries exist only while a dead-code scan (possibly another run's) is live.
 */
function sourceDrift(source, current) {
  return diffSources(source.files, current.files).filter(
    (path) => !path.startsWith(`${CANARY_DIR}/`),
  );
}

const DRIFT_LIST_LIMIT = 20;

function sourceDriftMessage(check, drift, failures) {
  const listed = drift.slice(0, DRIFT_LIST_LIMIT).map((path) => `  - ${path}`);
  if (drift.length > DRIFT_LIST_LIMIT)
    listed.push(`  … and ${drift.length - DRIFT_LIST_LIMIT} more`);
  return [
    `${check.label}: files changed while verify:changed was running (an edit, or a check that wrote files such as a new snapshot), so this check and the rest no longer verify the tree it started on:`,
    ...listed,
    'Rerun once edits are finished; --resume reuses only the checks that finished before the change.',
    ...(failures.length
      ? [
          `Earlier failures (${failures.length}):`,
          ...failures.map(({ check: failed }) => `  - ${failed.label}`),
        ]
      : []),
  ].join('\n');
}

/** Source, configuration, command and resolved-selection identities of a plan. */
export function planIdentities(plan, selections, root) {
  return {
    source: sourceIdentity(root),
    configuration: configurationIdentity(root),
    commands: plan.checks.map((check) => ({
      id: check.id,
      digest: commandIdentity(check),
      executable: check.executable,
      args: check.args,
    })),
    selections: selections.map((selection) => ({
      id: selection.id,
      config: laneConfig(plan.checks.find((check) => check.id === selection.id) ?? { args: [] }),
      files: selection.files,
    })),
  };
}

// Options of a planner-owned unit command, or null when its shape is unknown
// and the lane must run unchanged.
function plannedVitestOptions(check) {
  if (check.id === 'vitest-ui-invariants') return ['--config', 'vitest.config.ts'];
  if (check.args[0] !== 'exec' || check.args[1] !== 'vitest') return null;
  const args = check.args.slice(2);
  if (args[0] !== 'run' && args[0] !== 'related') return null;
  const options = [];
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--run') continue;
    if (arg === '--config') options.push(arg, args[(index += 1)]);
    else if (/^--maxWorkers=\S+$/.test(arg)) options.push(arg);
    else if (arg.startsWith('-')) return null;
  }
  return options;
}

function executionFor(check, selections, credits, attempt, invocation) {
  if (credits?.checks.has(check.id)) {
    const source = credits.checks.get(check.id);
    return {
      skip: source ? `passed in ${source}` : 'every selected file passed in compatible attempts',
    };
  }
  if (!UNIT_LANES.has(check.id) || !attempt) return { check };
  let next = check;
  const selection = selections.find((entry) => entry.id === check.id);
  const laneFiles = selection?.files ?? [];
  const remaining = remainingLaneFiles(check.id, selections, credits) ?? laneFiles;
  const options = plannedVitestOptions(check);
  const needsSerialIsolation =
    remaining.length > 0 &&
    options !== null &&
    !hasSingleWorkerArg(options) &&
    remaining.some((file) => isSerialUnitSuite(file));
  if (check.id === 'vitest-related' && selection && options) {
    if (remaining.length === 0) {
      return { emptyPass: true };
    }
    const list = attempt.writeFile(
      `${remaining.length < laneFiles.length ? 'remaining' : 'selected'}-${check.id}.json`,
      JSON.stringify(remaining),
    );
    next = {
      ...check,
      label:
        remaining.length < laneFiles.length
          ? `${check.label} [resume: ${remaining.length} of ${laneFiles.length} file(s)]`
          : check.label,
      executable: process.execPath,
      args: [RUN_FILES_PATH, list, ...options],
    };
  } else if ((remaining.length < laneFiles.length || needsSerialIsolation) && options) {
    const list = attempt.writeFile(
      `${remaining.length < laneFiles.length ? 'remaining' : 'selected'}-${check.id}.json`,
      JSON.stringify(remaining),
    );
    next = {
      ...check,
      label:
        remaining.length < laneFiles.length
          ? `${check.label} [resume: ${remaining.length} of ${laneFiles.length} file(s)]`
          : check.label,
      executable: process.execPath,
      args: [RUN_FILES_PATH, list, ...options],
    };
  }
  return {
    check: {
      ...next,
      args: [...next.args, '--reporter=default', `--reporter=${REPORTER_PATH}`],
      env: {
        ...(next.env ?? {}),
        [RESULTS_ENV]: attempt.resultsPath,
        [LANE_ENV]: check.id,
        [INVOCATION_ENV]: invocation,
        [CONFIG_ENV]: laneConfig(check),
      },
    },
  };
}

function printResume(plan, selections, credits, log) {
  const remaining = new Set();
  const lines = [];
  for (const check of plan.checks) {
    if (credits.checks.has(check.id)) {
      lines.push(`  - ${check.id}: satisfied by compatible receipts`);
      continue;
    }
    const files = remainingLaneFiles(check.id, selections, credits);
    if (!UNIT_LANES.has(check.id) || !files) {
      lines.push(`  - ${check.id}: to run`);
      continue;
    }
    const total = selections.find((selection) => selection.id === check.id).files.length;
    for (const file of files) remaining.add(file);
    lines.push(`  - ${check.id}: ${files.length} of ${total} file(s) to run`);
  }
  const checks = credits.obligations.checks.length;
  log(
    `verify:changed: resume: ${credits.checks.size} of ${checks} check(s) and ${credits.files.size} of ${credits.obligations.files.length} unit file obligation(s) satisfied by compatible receipts; ${remaining.size} unique unit file(s) to run`,
  );
  for (const line of lines) log(line);
}

function describeCoverage(coverage) {
  const part = (counts) =>
    `${counts['executed-passed']} executed, ${counts['resumed-passed']} resumed, ${counts.failed} failed, ${counts.unfinished} unfinished`;
  return `checks ${part(coverage.counts.checks)}; unit files ${part(coverage.counts.unitFiles)}`;
}

/** A failed check's log path and the last lines of its output, as indented summary lines. */
function failureDetails(error, root) {
  if (!error?.logPath) return [];
  return [
    `  log: ${slash(relative(root, error.logPath))}`,
    ...failureExcerpt(error.output).map((line) => `    | ${line}`),
  ];
}

/** Whether a check ended because it was interrupted (Ctrl+C or SIGTERM), not because it failed. */
function isInterruption(error) {
  return (
    error?.signal === 'SIGINT' ||
    error?.signal === 'SIGTERM' ||
    error?.exitCode === 130 ||
    error?.exitCode === 143
  );
}

export async function runVerificationPlan(plan, root, options = {}) {
  const env = options.env ?? process.env;
  const run = options.runCheck ?? runCheck;
  const acquireLock = options.acquireLock ?? acquireVerificationLock;
  const lockPath = options.lockPath ?? defaultLockPath;
  const log = options.log ?? console.log;
  const skipped = plan.skipped ?? [];

  // Keep prerequisites separate from checks so {...plan, checks: selectedChecks}
  // retains them. Resolve every reference before spawning anything, then validate
  // once before ALL selected checks, including an earlier unrelated test lane.
  const required = new Set(plan.checks.flatMap((check) => check.dependsOn ?? []));
  const prerequisites = [...required].map((id) => {
    const prerequisite = plan.prerequisites?.find((entry) => entry.id === id);
    if (!prerequisite) throw new Error(`Missing prerequisite ${id} in verification plan`);
    return prerequisite;
  });
  for (const prerequisite of prerequisites) await run(prerequisite, root);

  let selections;
  const printSelections = (resolved, complete) => {
    const files = [...new Set(resolved.flatMap((selection) => selection.files))].sort();
    log(
      `verify:changed: ${complete ? 'resolved' : 'partially resolved'} unit files: ${files.length} unique`,
    );
    for (const file of files) log(`  - ${file}`);
    for (const selection of resolved) {
      log(`  ${selection.id}: ${selection.files.length} file(s)`);
      for (const file of selection.files) log(`    - ${file}`);
    }
    return files;
  };
  try {
    selections = await (options.resolveUnitSelections ?? resolveUnitSelections)(plan, root);
  } catch (error) {
    printSelections(error.selections ?? [], false);
    throw new Error(
      `${error.message}\nNo selected checks ran. Repair discovery and retry --resolved-plan; for an explicit full unit run: pnpm run test:unit --maxWorkers=1`,
      { cause: error },
    );
  }
  const unitFiles = printSelections(selections, true);
  if (options.maxUnitFiles !== undefined && unitFiles.length > options.maxUnitFiles) {
    throw new Error(
      `${unitFiles.length} unit files exceed --max-unit-files ${options.maxUnitFiles}. No selected checks ran; no coverage was truncated.\nReview --resolved-plan, then rerun the same command with --max-unit-files ${unitFiles.length} (or omit the limit). Explicit full unit run: pnpm run test:unit --maxWorkers=1`,
    );
  }

  // Receipts are recorded whenever requested; resuming requires them. Without
  // identities nothing can be proven compatible, so everything runs.
  let identities = null;
  if (options.resume || (options.record && !options.resolvedPlan)) {
    try {
      identities = (options.identities ?? planIdentities)(plan, selections, root);
    } catch (error) {
      log(
        `verify:changed: warning: receipts unavailable (${error.message}); every selected check runs and nothing is recorded`,
      );
    }
  }
  let credits = null;
  if (options.resume && identities) {
    credits = await reconcile({
      plan,
      selections,
      configuration: identities.configuration,
      source: identities.source,
      attempts: loadAttempts(root),
      loadTree: (treeDigest) => loadTree(root, treeDigest),
      invalidatedFiles: (changed) =>
        invalidatedUnitFiles(changed, root, {
          resolveUnitSelections: options.resolveUnitSelections,
        }),
    });
    printResume(plan, selections, credits, log);
  }
  if (options.resolvedPlan) {
    log('verify:changed: resolved-plan; prerequisites and discovery only, no selected checks ran');
    return;
  }

  const attempt = identities
    ? createAttempt(root, { argv: options.argv ?? [], resume: !!options.resume, identities })
    : null;
  let coverage = null;
  const finish = () => {
    if (!attempt || coverage) return coverage;
    coverage = {
      ...buildCoverage({
        attemptId: attempt.id,
        obligations: credits?.obligations ?? obligationsFor(plan, selections),
        credits,
        results: readResults(attempt.resultsPath) ?? [],
      }),
      // Deferred, so not an obligation of this attempt; a later run with
      // --ct-full selects (and --resume reruns) the suite again.
      skipped: skipped.map(({ id, reasons, command }) => ({
        id,
        reason: 'deferred: --ct-full not given',
        selectedBy: reasons,
        command,
      })),
    };
    attempt.writeFile('coverage.json', `${JSON.stringify(coverage, null, 2)}\n`);
    log(
      `verify:changed: coverage ${coverage.complete ? 'complete' : 'incomplete'}: ${describeCoverage(coverage)}`,
    );
    log(`verify:changed: record: ${attempt.path}`);
    return coverage;
  };
  options.onAttempt?.({ attempt, finish });
  if (attempt) log(`verify:changed: record: ${attempt.path}`);

  // With keepGoing a failed check is recorded and the remaining checks still run,
  // so one attempt reports (and records) every failure instead of the first.
  const failures = [];
  const failedCheckIds = new Set();
  let executed = 0;
  try {
    for (const check of plan.checks) {
      if (terminating) throw new Error('verification interrupted');
      const blockedBy = (check.requiresChecks ?? []).find((id) => failedCheckIds.has(id));
      if (blockedBy) {
        failedCheckIds.add(check.id);
        log(
          `\n[verify:changed] ${check.label}: skipped (${blockedBy} failed; output would be stale)`,
        );
        continue;
      }
      const invocation = attempt?.nextInvocation(check.id) ?? null;
      const execution = executionFor(check, selections, credits, attempt, invocation);
      if (execution.skip) {
        log(`\n[verify:changed] ${check.label}: resumed (${execution.skip})`);
        continue;
      }
      if (execution.emptyPass) {
        log(`\n[verify:changed] ${check.label}: 0 related test file(s)`);
        const command = commandIdentity(check);
        attempt?.append({
          type: 'check-start',
          id: check.id,
          invocation,
          command,
          executed: { executable: check.executable, args: check.args },
        });
        attempt?.append({
          type: 'check-end',
          id: check.id,
          invocation,
          command,
          status: 'passed',
          exitCode: 0,
        });
        continue;
      }
      if (check.id === 'ct-full')
        log(
          `\n[verify:changed] ${check.label}: expect ${CT_FULL_EXPECTED_DURATION}; to defer it, stop here and rerun with --resume and without --ct-full`,
        );
      const command = commandIdentity(check);
      executed += 1;
      attempt?.append({
        type: 'check-start',
        id: check.id,
        invocation,
        command,
        executed: { executable: execution.check.executable, args: execution.check.args },
      });
      const logPath = attempt ? join(attempt.directory, 'logs', `${check.id}.log`) : null;
      // Passed or failed, a check that overlapped an edit earns no credit.
      const stopOnDrift = () => {
        const drift = attempt
          ? sourceDrift(identities.source, (options.sourceIdentity ?? sourceIdentity)(root))
          : [];
        if (!drift.length) return;
        attempt.append({
          type: 'check-end',
          id: check.id,
          invocation,
          command,
          status: 'source-changed',
          changed: drift,
        });
        throw new Error(sourceDriftMessage(check, drift, failures));
      };
      try {
        const lockKey = verificationLockKey(check, env);
        if (!lockKey) await run(execution.check, root, { logPath });
        else {
          const timeoutMs = lockTimeout(lockKey, env.VERIFY_CHANGED_LOCK_TIMEOUT_MS);
          log(`\n[verify:changed] waiting up to ${timeoutMs}ms for ${lockKey} lock`);
          const releaseLock = await acquireLock({
            lockPath: lockPath(lockKey),
            timeoutMs,
            cwd: root,
          });
          try {
            await run(execution.check, root, { heldLock: lockKey, logPath });
          } finally {
            releaseLock();
          }
        }
      } catch (error) {
        // Ctrl+C reaches the check and this process together, and the check's
        // exit can be handled before our own signal handler sets `terminating`.
        const interrupted = terminating || isInterruption(error);
        if (!interrupted) stopOnDrift();
        attempt?.append({
          type: 'check-end',
          id: check.id,
          invocation,
          command,
          // A check stopped by a termination signal is unfinished, not failed.
          status: interrupted ? 'interrupted' : 'failed',
          exitCode: error?.exitCode ?? null,
          signal: error?.signal ?? null,
        });
        if (interrupted) throw error;
        if (!options.keepGoing) {
          const where = failureDetails(error, root);
          if (where.length && error instanceof Error)
            error.message = `${error.message}\n${where.join('\n')}`;
          throw error;
        }
        failedCheckIds.add(check.id);
        failures.push({ check, error });
        log(
          `[verify:changed] ${error instanceof Error ? error.message : error}\n[verify:changed] --keep-going: continuing with the remaining checks`,
        );
        continue;
      }
      stopOnDrift();
      attempt?.append({
        type: 'check-end',
        id: check.id,
        invocation,
        command,
        status: 'passed',
        exitCode: 0,
      });
    }
  } finally {
    finish();
  }
  if (failures.length) {
    const lines = failures.map(({ check, error }) => {
      const reason = String(error instanceof Error ? error.message : error).split('\n')[0];
      // A lock timeout, for one, does not name the check it was waiting for.
      return [
        `  - ${reason.startsWith(check.label) ? reason : `${check.label}: ${reason}`}`,
        ...failureDetails(error, root).map((line) => `  ${line}`),
      ].join('\n');
    });
    const next = attempt
      ? `See ${attempt.path}/coverage.json; rerun with --resume to run only what did not pass.`
      : 'Rerun to verify again.';
    throw new Error(
      `${failures.length} of ${executed} check(s) failed:\n${lines.join('\n')}\n${next}`,
    );
  }
  if (coverage && !coverage.complete) {
    const missing = [...coverage.checks, ...coverage.unitFiles].filter(
      (entry) => entry.status !== 'executed-passed' && entry.status !== 'resumed-passed',
    );
    const first = missing[0];
    throw new Error(
      `coverage incomplete: ${missing.length} obligation(s) not satisfied (first: ${first.file ? `${first.lane} ${first.file}` : first.id}, ${first.status}). See ${attempt.path}/coverage.json`,
    );
  }
  for (const entry of skipped)
    log(`verify:changed: ${entry.label} deferred, not run here. ${ctFullDeferredHint(entry)}`);
}

export async function runCli(argv = process.argv.slice(2), root = REPO_ROOT, options = {}) {
  const log = options.log ?? console.log;
  const checkNode = options.checkNode ?? checkNodeSupport;
  const checkDeps = options.checkDeps ?? checkDepsFresh;
  const ensureI18n = options.ensureI18n ?? ensureI18nFresh;
  const runPlan = options.runPlan ?? runVerificationPlan;
  const args = parseArgs(argv);
  if (args.help) {
    log(
      'Usage: pnpm run verify:changed -- [--static] [--dry-run | --resolved-plan] [--resume] [--keep-going] [--ct-full] [--max-unit-files N] [--base <ref>] [paths...]',
    );
    log(
      "  --static: what CI's Type Check & Lint job runs: Prettier and ESLint on the changed files (and every type-aware main and preload file, as in a full run, when a source file changes), then the lint scans, knip, the accessibility and architecture gates, svelte-check and every type check repo-wide, and the UI invariant suites; STATIC_CI_PARITY names each skipped step. Runs even with nothing changed. Like a full run, fails first when a changed vitest suite reads the tree without a trigger header.",
    );
    log(
      '  --resume: reuse compatible passing receipts from earlier attempts and run only what remains; completes only when every current check and unit file is covered.',
    );
    log(
      '  --keep-going: after a failed check, still run (and record) every remaining check, then fail listing all failed checks; prerequisites still stop the run.',
    );
    log(
      `  --ct-full: run inline the full Playwright component suite (${CT_FULL_EXPECTED_DURATION}) that CT-contract paths such as src/app.css, or changes reaching more than ${CT_RELATED_CAP} component specs, select. Without it the suite is deferred: changed specs still run, the plan names what selected it and coverage.json records the skip. Run the deferred suite separately with ${CT_FULL_SEPARATE_COMMAND}, the sharded full run, which like CI leaves out @quarantine tests and fails on flaky ones. --skip-ct-full is accepted and names this default.`,
    );
    log(
      "  Each check's output is saved to <record>/logs/<check id>.log; a failure prints its log path and last lines.",
    );
    log(
      `  With no paths: verifies the uncommitted changes plus, when HEAD is ahead of ${DEFAULT_BASE}, the commits since its merge-base (as --base ${DEFAULT_BASE}). The first line names the mode used, also when nothing is left to verify (exit 2).`,
    );
    return 0;
  }
  let base = args.base;
  let ahead = null;
  let mode;
  if (args.paths.length) mode = 'verifying the given paths';
  else if (base) mode = `verifying uncommitted changes plus commits since merge-base with ${base}`;
  else {
    ahead = aheadState(DEFAULT_BASE, root);
    if (ahead === 'ahead') {
      base = DEFAULT_BASE;
      mode = `verifying uncommitted changes plus commits since merge-base with ${base}`;
    } else if (ahead === 'not-ahead') {
      mode = `verifying uncommitted changes only; HEAD is not ahead of ${DEFAULT_BASE}`;
    } else {
      mode = `verifying uncommitted changes only; cannot compare HEAD with ${DEFAULT_BASE}, pass --base <ref> to include commits`;
    }
  }
  const uncommitted = args.paths.length ? [] : uncommittedFiles(root);
  const files = args.paths.length
    ? expandInputPaths(args.paths, root)
    : [...new Set([...uncommitted, ...(base ? committedFiles(base, root) : [])])].sort();
  const prefix = args.static ? 'static checks; ' : '';
  if (args.static && !args.paths.length && files.length === 0) {
    mode = 'nothing changed, running the repo-wide checks only';
  } else if (!args.paths.length && files.length === 0) {
    const hint = base
      ? ` and no files changed relative to the merge-base with ${base}`
      : ahead === 'not-ahead'
        ? ` and HEAD is not ahead of ${DEFAULT_BASE}`
        : `; cannot compare HEAD with ${DEFAULT_BASE}, pass --base <ref> to verify this branch's commits`;
    log(`verify:changed: nothing to verify — the worktree is clean${hint}`);
    return 2;
  }
  if (!args.base && base && uncommitted.length === 0 && files.length) {
    mode = `worktree clean; verifying commits since merge-base with ${base}`;
  }
  log(`verify:changed: ${prefix}${mode}`);
  const plan = createVerificationPlan(files, {
    root,
    static: args.static,
    skipCtFull: !args.ctFull,
    packageJsonChange:
      !args.static && files.includes('package.json')
        ? packageJsonChangeFor(root, {
            base: args.paths.length ? args.base : base,
            ahead,
            requireBase: args.paths.length > 0,
          })
        : undefined,
  });
  printPlan(plan, args.dryRun, log);
  const blocking = plan.blockingTriggerViolations ?? [];
  if (blocking.length) {
    throw new Error(
      `${blocking.length} vitest suite(s) in this change need a ${TRIGGER_MARKER} or ${EXEMPT_MARKER} header; CI's pnpm run lint:verify-changed-triggers fails on them:\n${formatViolations(blocking)}`,
    );
  }
  if (args.dryRun || plan.checks.length === 0) return 0;

  const node = checkNode({ root });
  if (!node.ok) throw new Error(node.reason);
  const deps = checkDeps(root);
  if (!deps.ok) throw new Error(deps.reason);
  const i18n = await ensureI18n(root);
  if (!i18n.ok) throw new Error(i18n.reason);
  await runPlan(plan, root, {
    resolvedPlan: args.resolvedPlan,
    maxUnitFiles: args.maxUnitFiles,
    resume: args.resume,
    keepGoing: args.keepGoing,
    record: true,
    argv,
    onAttempt: options.onAttempt,
    log,
  });
  return 0;
}

// The baseline package.json: the merge-base with the branch base (explicit
// --base, else origin/main when HEAD is ahead of it), else HEAD. Comparing the
// worktree with it covers committed and uncommitted edits alike. Explicit-path
// runs resolve the default base here, since only package.json needs git; when
// origin/main cannot be compared, HEAD could hide this branch's committed
// edits, so they keep the full fallback. Change-set runs then verify only the
// uncommitted edits, so HEAD is their baseline.
function packageJsonChangeFor(root, { base, ahead, requireBase }) {
  let ref = base;
  if (!ref) {
    const state = ahead ?? aheadState(DEFAULT_BASE, root);
    if (state === 'ahead') ref = DEFAULT_BASE;
    else if (state === 'unresolved' && requireBase)
      return {
        kind: 'other',
        reason: `baseline unresolved; cannot compare HEAD with ${DEFAULT_BASE}, pass --base <ref>`,
      };
  }
  try {
    return readPackageJsonChange(root, ref ? mergeBase(ref, root) : 'HEAD');
  } catch (error) {
    return { kind: 'other', reason: `baseline unreadable (${error.message})` };
  }
}

/**
 * On SIGINT/SIGTERM, forwards the signal to running checks and writes the
 * current attempt's coverage so a later --resume can continue from it.
 */
export function installTerminationHandlers({ graceMs = 10_000 } = {}) {
  let current = null;
  const stop = async (signal, code) => {
    terminating = true;
    // A terminal Ctrl+C already reached the whole process group; forwarding it
    // again can force Vitest into a hard exit that drops in-flight records.
    if (signal !== 'SIGINT') for (const child of activeChildren) child.kill(signal);
    // Let checks settle so their final records land before coverage is written.
    const deadline = Date.now() + graceMs;
    while (activeChildren.size && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 50));
    for (const child of activeChildren) child.kill('SIGKILL');
    try {
      current?.finish();
    } catch (error) {
      console.error(`[verify:changed] could not write coverage: ${error.message}`);
    }
    process.exit(code);
  };
  process.once('SIGINT', () => stop('SIGINT', 130));
  process.once('SIGTERM', () => stop('SIGTERM', 143));
  return {
    onAttempt: (attempt) => {
      current = attempt;
    },
  };
}

const isDirectRun =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isDirectRun) {
  const { onAttempt } = installTerminationHandlers();
  runCli(process.argv.slice(2), REPO_ROOT, { onAttempt })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`[verify:changed] ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    });
}
