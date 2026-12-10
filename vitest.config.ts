import { defineConfig } from 'vitest/config';
import path from 'path';
import os from 'os';
import { readFileSync } from 'fs';
import { execFileSync } from 'node:child_process';
import { gitignoreDirExcludes } from './scripts/gitignore-dir-excludes.mjs';
import { PARAGLIDE_STALE_MESSAGE, ensureRepoParaglide } from './scripts/paraglide-inputs-hash.mjs';
import { FORK_EXEC_ARGV } from './scripts/vitest-fork-exec-argv.mjs';
import { nativeLoadedGeneratedModules } from './scripts/vitest-native-deps.mjs';
import { defaultTestTimeoutMs, isCiEnv } from './scripts/vitest-timeouts.mjs';

// CI-only tuning for shared self-hosted runners (intent-hq/monorepo#3082; the
// recurrence class #3032/#2586/#1406/#1171/#545). On a shared 64-core
// self-hosted host running up to 8 concurrent jobs across repos (including
// intentd cargo builds), 50% of cores meant 32 jsdom forks on an
// already-loaded box, and under external load rotating test files blow the 30s
// budget (observed ~34s for tests that take ~8s locally) while passing in
// isolation. CI caps workers at min(50%, 16) — halving the fork count on the
// big shared box while leaving the 8-core GH-hosted burst runner (4 workers)
// unchanged. Local runs keep the plain 50% cap.
// std-env semantics (what vitest itself uses): CI=false in a dev shell means
// "not CI", so the local path keeps the plain 50% cap there too.
const isCI = isCiEnv();
// Math.round matches how vitest resolves '50%' (getWorkersCountByPercentage),
// so on any core count the CI path differs from '50%' only via the 16 cap.
const ciMaxWorkers = Math.max(1, Math.min(16, Math.round(os.availableParallelism() / 2)));

/**
 * Produces src/shared/paraglide through the locked, staged publisher when it is
 * missing or stale, so tests can import m.* functions without a separate
 * generate:i18n run. Upstream's paraglideVitePlugin is deliberately not used:
 * it writes into the outdir on its own and races the publisher when several
 * Vitest/Vite processes start together (intent-hq/intent#4565).
 */
export function generatedParaglidePlugin({ ensure = ensureRepoParaglide } = {}) {
  return {
    name: 'ensure-generated-paraglide',
    enforce: 'pre' as const,
    async buildStart() {
      if (!(await ensure({ rootDir: __dirname, ifStale: true }))) {
        throw new Error(`[generate:i18n] ${PARAGLIDE_STALE_MESSAGE}`);
      }
    },
  };
}

/** Main-process imports need the same generated input in a cold unit checkout. */
export function generatedBuildConfigPlugin({ rootDir = __dirname } = {}) {
  return {
    name: 'ensure-generated-build-config',
    enforce: 'pre' as const,
    buildStart() {
      execFileSync(
        process.execPath,
        [path.join(rootDir, 'scripts/generate-build-config.cjs'), '--if-missing'],
        { cwd: rootDir, stdio: 'pipe' },
      );
    },
  };
}

export default defineConfig(async () => {
  const { svelte } = await import('@sveltejs/vite-plugin-svelte');

  // Mirror vite.config.mjs's __APP_VERSION__ define so components that render
  // the app version (e.g. HudFooter) resolve it under vitest.
  const packageJson = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

  return {
    plugins: [generatedBuildConfigPlugin(), generatedParaglidePlugin(), svelte()],
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
      // As on CI, a missing snapshot fails instead of being written mid-run;
      // create or update snapshots deliberately with `-u`.
      update: 'none',
      // Node 24's V8 Sparkplug/GC regression (nodejs/node#62393) SIGSEGVs long
      // test runs: forks surface it as dropped files, while threads crash the
      // controller directly. Keep process isolation and disable only Sparkplug
      // in workers until the pinned runtime contains the upstream fix. The
      // setup file strips these flags from process.execArgv again inside each
      // fork so worker_threads constructed with an explicit execArgv (e.g. by
      // @lix-js/sdk) are not rejected with ERR_WORKER_INVALID_EXEC_ARGV.
      pool: 'forks',
      execArgv: [...FORK_EXEC_ARGV],
      // Redirects every worker's os.tmpdir() into a private root and fails the
      // run if a test leaves a temp entry behind (see src/test-global-setup.ts). The
      // ratchet-lint setup runs first, so its shared-lint directory sits outside that root.
      globalSetup: [
        './eslint-rules/lib/ratchet-lint-global-setup.js',
        './src/test-global-setup.ts',
      ],
      // Cap workers at 50% of logical cores. Vitest defaults to one worker per
      // core; ~20 jsdom workers oversubscribe the CPU and, when the machine is
      // under external load (builds, other agents), heavy component suites blow
      // past their timeouts in full-suite runs while passing in isolation.
      // See intent-hq/monorepo#545. On CI the cap is further bounded at 16
      // workers for shared self-hosted runners (see ciMaxWorkers above).
      maxWorkers: isCI ? ciMaxWorkers : '50%',
      // 30s (up from 10s) gives slow-machine/loaded-machine headroom for the
      // heavy sidebar/component suites (intent-hq/monorepo#545). Genuine hangs
      // still fail, just a bit later. CI doubles the budget to 60s: external
      // runner load can starve a worker ~4x (intent-hq/monorepo#3082), and the
      // concurrency cap alone cannot absorb every load spike.
      testTimeout: defaultTestTimeoutMs(),
      hookTimeout: defaultTestTimeoutMs(),
      teardownTimeout: 10000,
      // Pin typescript-eslint's single-run inference off in every worker so the
      // ESLint rule tests behave the same locally and on CI (cloudlands-fe#2506).
      // typescript-estree's `inferSingleRun` turns single-run mode on under
      // `CI=true` and then builds its TypeScript Program from the files on disk,
      // so a type-aware `lintText` probe whose content differs from the on-disk
      // file is typed against the disk file and type-aware rules cannot fire —
      // a deterministic CI-only failure of tests that pass locally. `'false'`
      // matches the local default (a watch Program over the probe's own text).
      env: { TSESTREE_SINGLE_RUN: 'false' },
      // Hand the 31 MB generated paraglide bundle to Node's native loader: Vitest
      // spends 5-30+ s transforming it per cold fork, which tests that reset
      // modules and then import translated code paid inside a hook or test
      // (cloudlands-fe#3859). Caveats for mocks and locale state: see
      // scripts/vitest-native-deps.mjs.
      server: { deps: { external: nativeLoadedGeneratedModules(__dirname) } },
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/.{idea,git,cache,output,temp}/**',
        // Scratch/sandbox excludes (worktrees, probes, .dev/, etc.) come from .gitignore.
        ...gitignoreDirExcludes(path.join(__dirname, '.gitignore')),
        'test/**', // Exclude Playwright tests directory (package-root only; do not swallow src/test/**)
        // Required CI runs this suite separately with its Node-specific setup.
        'tests/integration/**',
        // node:test suite shared with intent and intentd; scripts/test_runner_policy.py runs it.
        'scripts/runner-policy.test.cjs',
        // Transient lint:dead-code canaries; the stub test there exists only for knip.
        '**/__knip-canary__/**',
        '**/*.ct.spec.ts', // Exclude Playwright component tests
        '**/*.visual.spec.ts', // Exclude Playwright visual harnesses (browser-owned environment)
        // Remote-environment suites need a real daemon/host; not part of the unit gate.
        '**/remote-env.test.ts',
        '**/remote-git.test.ts',
        // ================================================================================
        // Known-broken tests kept excluded until triaged (repair, migrate, or delete).
        // Only list files that exist; drop the entry when the file is fixed or removed.
        // ================================================================================
        // Missing schema export (NoteDependencySchema undefined).
        '**/features/notes/__tests__/dependency-types.test.ts',
        // Pre-existing failures in notes/task helper coverage.
        '**/features/notes/utils/__tests__/task-agent-message-builder.test.ts',
        '**/features/notes/__tests__/notes-primitives-roundtrip.test.ts',
        // Legacy top-level unit tests with pre-existing failures.
        '**/tests/unit/edge-cases.test.ts',
        // Pre-existing test-fixture bug newly surfaced by the `**/test/**` →
        // `test/**` exclude narrowing (unrelated to the scripted-transport
        // fixture): the faker workspace-name assertion expects "Workspace"
        // but the factory now generates arbitrary faker names.
        '**/src/test/factories/__tests__/workspace.factory.test.ts',
      ],
    },
    resolve: {
      alias: [
        // Match the complete worker specifiers before the API alias. Consume ?worker
        // so Vite loads the stub as a module, not as a browser Worker wrapper.
        {
          find: /^monaco-editor\/editor\/editor\.worker\?worker$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-worker.ts'),
        },
        {
          find: /^monaco-editor\/language\/json\/json\.worker\?worker$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-worker.ts'),
        },
        {
          find: /^monaco-editor\/language\/css\/css\.worker\?worker$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-worker.ts'),
        },
        {
          find: /^monaco-editor\/language\/html\/html\.worker\?worker$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-worker.ts'),
        },
        {
          find: /^monaco-editor\/language\/typescript\/ts\.worker\?worker$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-worker.ts'),
        },
        // Test-only stub: avoid resolving the real monaco-editor (heavy and ESM-export sensitive)
        // Exact matching keeps other Monaco subpaths out of the bare API mock.
        {
          find: /^monaco-editor$/,
          replacement: path.resolve(__dirname, './src/__mocks__/monaco-editor'),
        },
        { find: '@', replacement: path.resolve(__dirname, './src') },
        { find: '$lib', replacement: path.resolve(__dirname, './src/lib') },
        { find: '$store', replacement: path.resolve(__dirname, './src/store') },
        { find: '$features', replacement: path.resolve(__dirname, './src/features') },
        { find: '$shared', replacement: path.resolve(__dirname, './src/shared') },
        { find: '$app', replacement: path.resolve(__dirname, './src/__mocks__/$app') },
        {
          find: '@fortawesome/fontawesome-common-types',
          replacement: path.resolve(__dirname, './src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: '@fortawesome/fontawesome-svg-core',
          replacement: path.resolve(__dirname, './src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: '@fortawesome/free-brands-svg-icons',
          replacement: path.resolve(__dirname, './src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: '@fortawesome/free-regular-svg-icons',
          replacement: path.resolve(__dirname, './src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: '@fortawesome/free-solid-svg-icons',
          replacement: path.resolve(__dirname, './src/lib/icons/phosphor-icons.ts'),
        },
        {
          find: 'svelte-fa',
          replacement: path.resolve(__dirname, './src/lib/components/shared/icons/fa-proxy.ts'),
        },
        // Test-only stub: avoid resolving protocol-adapter's complex dependency chain
        {
          find: '$features/protocol/protocol-adapter',
          replacement: path.resolve(__dirname, './src/__mocks__/protocol-adapter'),
        },
        // Test-only stub: avoid resolving ws browser bundle (missing createWebSocketStream)
        { find: 'ws', replacement: path.resolve(__dirname, './src/__mocks__/ws') },
        // Test-only stubs: avoid promisify(exec) at module load time (breaks jsdom)
        {
          find: '$shared/git/git-env',
          replacement: path.resolve(__dirname, './src/__mocks__/git-env'),
        },
        {
          find: '$shared/main/async-utils',
          replacement: path.resolve(__dirname, './src/__mocks__/async-utils'),
        },
        // Test-only stub: lru_map module doesn't provide proper ESM exports
        { find: 'lru_map', replacement: path.resolve(__dirname, './src/__mocks__/lru_map') },
        // Test-only stub: @pierre/diffs/worker has lru_map ESM import issues
        {
          find: '@pierre/diffs/worker',
          replacement: path.resolve(__dirname, './src/__mocks__/@pierre/diffs/worker'),
        },
      ],
      conditions: ['import', 'module', 'browser', 'default'],
      // Do not list '.svelte' here: knip turns non-default extensions into `src/**/*.<ext>` entries, hiding every unused Svelte component from `pnpm lint:dead-code`.
      extensions: ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json'],
    },
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
    },
  };
});
