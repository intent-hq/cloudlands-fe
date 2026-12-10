// Resolve with the installed runner, not a second approximation of its import graph.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listUiInvariantSuites } from './ui-invariant-suites.mjs';

const self = fileURLToPath(import.meta.url);
export const UNIT_SELECTION_IDS = new Set([
  'vitest-direct',
  'vitest-related',
  'vitest-declared',
  'vitest-full',
  'vitest-ui-invariants',
]);

// Invalidation discovery may legitimately select nothing (for example, a change
// no test imports); ordinary plans keep refusing an empty selection.
const ALLOW_EMPTY_ENV = 'VERIFY_UNIT_SELECTION_ALLOW_EMPTY';
const NO_CACHE_ENV = 'VERIFY_UNIT_SELECTION_NO_CACHE';
const CACHE_VERSION = 1;
const CACHE_REL_PATH = '.dev/verify-changed/vitest-related-deps.json';
// Files modified within this window of when the cache was written are re-parsed
// to guard against coarse filesystem mtime granularity (racy-clean writes).
const RACY_CLEAN_MS = 2_000;
const CACHE_CONFIG_FILES = [
  'vitest.config.ts',
  'package.json',
  'pnpm-lock.yaml',
  'svelte.config.js',
  'tsconfig.json',
  'scripts/vitest-native-deps.mjs',
];

function laneArgsForCheck(check, root) {
  if (check.id === 'vitest-ui-invariants') {
    const inventory = listUiInvariantSuites(root);
    if (inventory.violations.length || !inventory.suites.length) {
      throw new Error(inventory.violations.join('\n') || 'No UI invariant suites found');
    }
    return ['run', '--config', 'vitest.config.ts', ...inventory.suites];
  }
  return check.args.slice(2);
}

export async function resolveUnitSelections(plan, root, options = {}) {
  const unitChecks = plan.checks.filter((check) => UNIT_SELECTION_IDS.has(check.id));
  if (!unitChecks.length) return [];

  const lanes = [];
  for (const check of unitChecks) {
    try {
      lanes.push({ id: check.id, args: laneArgsForCheck(check, root) });
    } catch (error) {
      error.message = `Cannot resolve ${check.id}: ${error.message}`;
      error.selections = [];
      throw error;
    }
  }

  const directory = mkdtempSync(join(tmpdir(), 'verify-unit-selection-'));
  const requestPath = join(directory, 'request.json');
  const outputPath = join(directory, 'result.json');
  try {
    writeFileSync(requestPath, JSON.stringify({ lanes }));
    await new Promise((done, reject) => {
      const env = { ...process.env };
      if (options.allowEmpty) env[ALLOW_EMPTY_ENV] = '1';
      else delete env[ALLOW_EMPTY_ENV];
      const child = spawn(process.execPath, [self, '--batch', requestPath, outputPath], {
        cwd: root,
        env,
        stdio: ['ignore', 'inherit', 'pipe'],
      });
      let diagnostic = '';
      child.stderr.on('data', (chunk) => {
        diagnostic += chunk;
      });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        if (code === 0) return done();
        if (existsSync(outputPath)) {
          try {
            const payload = JSON.parse(readFileSync(outputPath, 'utf8'));
            if (payload?.error?.id) {
              const err = new Error(
                `Cannot resolve ${payload.error.id}: ${payload.error.message || diagnostic.trim() || `exit ${code}`}`,
              );
              err.selections = Array.isArray(payload.selections) ? payload.selections : [];
              return reject(err);
            }
          } catch {
            // Fall through to generic diagnostic below.
          }
        }
        const err = new Error(
          `Cannot resolve ${lanes[0].id}: ${diagnostic.trim() || `exit ${code}, signal ${signal}`}`,
        );
        err.selections = [];
        reject(err);
      });
    });
    const payload = JSON.parse(readFileSync(outputPath, 'utf8'));
    const selections = payload?.selections;
    if (
      !Array.isArray(selections) ||
      selections.some(
        (entry) =>
          typeof entry?.id !== 'string' ||
          !Array.isArray(entry.files) ||
          entry.files.some((file) => typeof file !== 'string'),
      )
    ) {
      throw new Error('Invalid Vitest file discovery result');
    }
    return selections.map((entry) => ({
      id: entry.id,
      files: [...new Set(entry.files)].sort(),
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function cacheConfigDigest(root, configPath) {
  const hash = createHash('sha256');
  hash.update(`v${CACHE_VERSION}\0`);
  const candidates = new Set(CACHE_CONFIG_FILES.map((file) => resolve(root, file)));
  if (configPath) candidates.add(resolve(root, configPath));
  for (const file of [...candidates].sort()) {
    hash.update(file);
    hash.update('\0');
    try {
      hash.update(readFileSync(file));
    } catch {
      hash.update('<absent>');
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

function depToFsPath(dep, projectRoot) {
  if (dep.includes('?') || dep.includes('#') || dep.startsWith('/@id/') || dep.startsWith('\0')) {
    return null;
  }
  if (dep.startsWith('/@fs/')) return dep.slice(process.platform === 'win32' ? 5 : 4);
  if (dep.startsWith('/')) return join(projectRoot, dep);
  return null;
}

function depWatchedDirs(fsPath) {
  const dir = dirname(fsPath);
  const dirs = [dir];
  // A barrel resolution (e.g. `src/widget/index.ts` from `./widget`) can be
  // shadowed by adding a sibling module (`src/widget.ts`), which updates the
  // parent directory's mtime without touching `src/widget/`.
  if (/^index\./.test(basename(fsPath))) {
    const parent = dirname(dir);
    if (parent !== dir) dirs.push(parent);
  }
  return dirs;
}

function keepLocalDeps(deps, projectRoot) {
  if (!Array.isArray(deps)) return [];
  const kept = [];
  for (const dep of deps) {
    const fsPath = depToFsPath(dep, projectRoot);
    if (!fsPath || fsPath.includes('node_modules')) continue;
    if (existsSync(fsPath)) kept.push(dep);
  }
  return kept;
}

function loadRelatedDepsCache(root, configDigest, project) {
  const cachePath = join(root, CACHE_REL_PATH);
  if (!existsSync(cachePath)) return { seeded: new Map() };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
  } catch {
    return { seeded: new Map() };
  }
  if (
    parsed?.version !== CACHE_VERSION ||
    parsed.configDigest !== configDigest ||
    typeof parsed.writtenAt !== 'number' ||
    !parsed.dirs ||
    !parsed.files
  ) {
    return { seeded: new Map() };
  }
  const mg = project?.vite?.environments?.ssr?.moduleGraph;
  if (!mg?.idToModuleMap) return { seeded: new Map() };

  const validDirs = new Set();
  for (const [dir, mtimeMs] of Object.entries(parsed.dirs)) {
    try {
      const st = statSync(dir);
      if (
        st.isDirectory() &&
        st.mtimeMs === mtimeMs &&
        st.mtimeMs < parsed.writtenAt - RACY_CLEAN_MS
      ) {
        validDirs.add(dir);
      }
    } catch {
      // Directory gone or unreadable.
    }
  }

  const seeded = new Map();
  const projectRoot = project.config.root;
  for (const [filepath, entry] of Object.entries(parsed.files)) {
    if (!validDirs.has(dirname(filepath))) continue;
    let st;
    try {
      st = statSync(filepath);
    } catch {
      continue;
    }
    if (
      !st.isFile() ||
      st.mtimeMs !== entry.mtimeMs ||
      st.size !== entry.size ||
      st.mtimeMs >= parsed.writtenAt - RACY_CLEAN_MS
    ) {
      continue;
    }
    const deps = Array.isArray(entry.deps) ? entry.deps : [];
    const dynamicDeps = Array.isArray(entry.dynamicDeps) ? entry.dynamicDeps : [];
    let depsValid = true;
    for (const dep of [...deps, ...dynamicDeps]) {
      const fsPath = depToFsPath(dep, projectRoot);
      if (!fsPath || fsPath.includes('node_modules')) continue;
      if (!depWatchedDirs(fsPath).every((dir) => validDirs.has(dir)) || !existsSync(fsPath)) {
        depsValid = false;
        break;
      }
    }
    if (!depsValid) continue;
    if (mg.idToModuleMap.has(filepath)) continue;
    const mod =
      typeof mg.createFileOnlyEntry === 'function'
        ? mg.createFileOnlyEntry(filepath)
        : {
            id: filepath,
            file: filepath,
            importers: new Set(),
            importedModules: new Set(),
            acceptedHmrDeps: new Set(),
            acceptedHmrExports: new Set(),
          };
    mod.id = filepath;
    mod.transformResult = { deps, dynamicDeps };
    mg.idToModuleMap.set(filepath, mod);
    seeded.set(filepath, entry);
  }
  return { seeded };
}

function saveRelatedDepsCache(root, configDigest, project, seeded, scanStartedAt) {
  const mg = project?.vite?.environments?.ssr?.moduleGraph;
  if (!mg?.idToModuleMap) return;
  const projectRoot = project.config.root;
  const files = {};
  const dirs = {};
  const recordDir = (dir) => {
    if (dir in dirs) return;
    try {
      const st = statSync(dir);
      if (st.isDirectory()) dirs[dir] = st.mtimeMs;
    } catch {
      // Ignore vanished directories.
    }
  };
  const recordDepDirs = (depList) => {
    for (const dep of depList) {
      const fsPath = depToFsPath(dep, projectRoot);
      if (!fsPath || fsPath.includes('node_modules')) continue;
      for (const dir of depWatchedDirs(fsPath)) recordDir(dir);
    }
  };
  for (const [id, mod] of mg.idToModuleMap.entries()) {
    if (
      !isAbsolute(id) ||
      id.includes('?') ||
      id.includes('\0') ||
      id.includes('node_modules') ||
      !mod?.transformResult
    ) {
      continue;
    }
    const prior = seeded.get(id);
    if (prior) {
      files[id] = prior;
      recordDir(dirname(id));
      recordDepDirs([...prior.deps, ...prior.dynamicDeps]);
      continue;
    }
    let st;
    try {
      st = statSync(id);
    } catch {
      continue;
    }
    // Never pair a post-scan stat with a pre-edit transformResult (TOCTOU).
    if (!st.isFile() || st.mtimeMs >= scanStartedAt) continue;
    const deps = keepLocalDeps(mod.transformResult.deps, projectRoot);
    const dynamicDeps = keepLocalDeps(mod.transformResult.dynamicDeps, projectRoot);
    files[id] = { mtimeMs: st.mtimeMs, size: st.size, deps, dynamicDeps };
    recordDir(dirname(id));
    recordDepDirs([...deps, ...dynamicDeps]);
  }
  const cachePath = join(root, CACHE_REL_PATH);
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(
      tmpPath,
      JSON.stringify({
        version: CACHE_VERSION,
        configDigest,
        writtenAt: scanStartedAt,
        dirs,
        files,
      }),
    );
    renameSync(tmpPath, cachePath);
  } catch {
    // Non-fatal: discovery results are still valid without persisting cache.
  }
}

async function resolveLaneWithVitest(vitest, filter, laneOptions) {
  const previousRelated = vitest.config.related;
  const previousPassWithNoTests = vitest.config.passWithNoTests;
  const resolvedRelated = Array.isArray(laneOptions.related)
    ? laneOptions.related.map((file) => resolve(vitest.config.root, file).split(sep).join('/'))
    : undefined;
  vitest.config.related = resolvedRelated;
  if (laneOptions.passWithNoTests !== undefined) {
    vitest.config.passWithNoTests = laneOptions.passWithNoTests;
  }
  try {
    const useCache =
      Array.isArray(resolvedRelated) &&
      resolvedRelated.length > 0 &&
      process.env[NO_CACHE_ENV] !== '1' &&
      vitest.projects.length === 1;
    let cacheDigest = null;
    let seeded = null;
    const scanStartedAt = Date.now();
    if (useCache) {
      cacheDigest = cacheConfigDigest(process.cwd(), laneOptions.config);
      ({ seeded } = loadRelatedDepsCache(process.cwd(), cacheDigest, vitest.projects[0]));
    }

    let specifications = await vitest.getRelevantTestSpecifications(filter);

    if (useCache && cacheDigest && seeded) {
      saveRelatedDepsCache(process.cwd(), cacheDigest, vitest.projects[0], seeded, scanStartedAt);
    }

    if (vitest.config.experimental.preParse) {
      // The runner can discard statically skipped files before sharding. Its
      // parser reads syntax only; it does not import suites or execute bodies.
      await vitest.experimental_parseSpecifications(specifications);
      specifications = specifications.filter(
        (spec) => !spec.testModule || spec.testModule.task.mode !== 'skip',
      );
    }
    if (
      !specifications.length &&
      !vitest.config.passWithNoTests &&
      process.env[ALLOW_EMPTY_ENV] !== '1'
    )
      throw new Error('Vitest selected no test files');
    // Discovery is pre-shard. Use the configured runner sequencer, including
    // custom implementations, so the file budget describes the actual shard.
    if (specifications.length && vitest.config.shard) {
      const { index, count } = vitest.config.shard;
      if (!vitest.config.passWithNoTests && count > specifications.length) {
        throw new Error(
          `Resolved ${specifications.length} test files for --shard=${index}/${count}; shard count exceeds test file count`,
        );
      }
      await vitest.cache.stats.populateStats(vitest.config.root, specifications);
      const sequencer = new vitest.config.sequence.sequencer(vitest);
      specifications = await sequencer.shard([...specifications]);
    }
    return specifications.map((spec) =>
      relative(process.cwd(), spec.moduleId).split(sep).join('/'),
    );
  } finally {
    vitest.config.related = previousRelated;
    vitest.config.passWithNoTests = previousPassWithNoTests;
  }
}

function vitestInstanceKey(options) {
  const { related: _related, passWithNoTests: _pass, ...rest } = options;
  return JSON.stringify(rest);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const instances = new Map();
  try {
    const { createVitest, parseCLI } = await import('vitest/node');
    // Match prepareVitest's CLI defaults before evaluating user configuration.
    process.env.TEST = 'true';
    process.env.VITEST = 'true';
    process.env.NODE_ENV ??= 'test';

    const getInstance = async (options) => {
      const { related: _related, passWithNoTests: _pass, ...baseOptions } = options;
      const key = vitestInstanceKey(options);
      if (!instances.has(key)) {
        const vitest = await createVitest('test', {
          ...baseOptions,
          watch: false,
          run: true,
        });
        instances.set(key, vitest);
      }
      return instances.get(key);
    };

    const parseLane = (argv) => {
      const { filter, options } = parseCLI(['vitest', ...argv]);
      // Match the CLI normalization; discovery never collects/imports test bodies.
      if (options.exclude) {
        options.cliExclude = options.exclude;
        delete options.exclude;
      }
      if (filter.some((file) => file.includes(':'))) options.includeTaskLocation ??= true;
      return { filter, options };
    };

    if (process.argv[2] === '--batch') {
      const [, , , requestPath, outputPath] = process.argv;
      const { lanes } = JSON.parse(readFileSync(requestPath, 'utf8'));
      const selections = [];
      for (const lane of lanes) {
        try {
          const { filter, options } = parseLane(lane.args);
          const vitest = await getInstance(options);
          const files = await resolveLaneWithVitest(vitest, filter, options);
          selections.push({ id: lane.id, files: [...new Set(files)].sort() });
        } catch (error) {
          writeFileSync(
            outputPath,
            JSON.stringify({
              selections,
              error: {
                id: lane.id,
                message: error instanceof Error ? error.message : String(error),
              },
            }),
          );
          console.error(error);
          process.exitCode = 1;
          break;
        }
      }
      if (!process.exitCode) {
        writeFileSync(outputPath, JSON.stringify({ selections }));
      }
    } else {
      const [output, ...argv] = process.argv.slice(2);
      const { filter, options } = parseLane(argv);
      const vitest = await getInstance(options);
      const files = await resolveLaneWithVitest(vitest, filter, options);
      writeFileSync(output, JSON.stringify(files));
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    for (const vitest of instances.values()) await vitest?.close();
  }
}
