// Environment knobs (all optional):
// - SANDBOX_DEBUG=1 prints runner diagnostics to stderr.
// - SANDBOX_GOMAXPROCS=<n> exports GOMAXPROCS to the esbuild service the
//   in-process Vite server spawns, bounding its Go runtime threads. This is a
//   diagnostic knob for the dependency-scan crashes tracked in
//   intent-hq/intent#4617, not a fix; leave it unset for normal runs.
import { glob } from 'node:fs/promises';
import { settleDepsOptimizer, viteHarnessCacheDir } from '../../test/vite-harness-cache.mjs';
import { scriptArgs } from '../script-args.mjs';

const DEFAULT_SANDBOX_WIDTH = 720;
const DEFAULT_SANDBOX_TIMEOUT_MS = 30_000;
const SANDBOX_HARNESS_NAME = 'sandbox';
// Liveness bound for compiling the whole preview graph, not a speed budget: a
// CPU-limited run with a stale dependency cache took under three minutes.
const WARM_TIMEOUT_MS = 600_000;
const MAX_WARM_PASSES = 5;

const THEMES = new Set(['light', 'dark', 'system']);
const MOTIONS = new Set(['reduced', 'full']);
const SCALES = new Set([1, 2]);

// eslint-disable-next-line no-control-regex -- strips ANSI color escapes from dev-server output
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
const OUTDATED_OPTIMIZE_DEP_STATUS = 'Outdated Optimize Dep';
const OPTIMIZE_DEPS_PROCESSING_ERROR_STATUS = 'Optimize Deps Processing Error';
const SERVER_LOG_FAILURES = [
  { kind: 'dependency-scan-failed', pattern: /Failed to scan for dependencies/ },
  { kind: 'dependency-optimize-failed', pattern: /error while updating dependencies/ },
  {
    kind: 'esbuild-crashed',
    pattern: /\bpanic:|The service (?:was stopped|is no longer running)|SIGSEGV|ENOSPC/,
  },
];

function debug(message) {
  if (process.env.SANDBOX_DEBUG) console.error(`sandbox: ${message}`);
}

export function sandboxProcessEnvironment(env = process.env) {
  const overrides = {};
  const goMaxProcs = env.SANDBOX_GOMAXPROCS;
  if (goMaxProcs !== undefined && goMaxProcs !== '') {
    if (!/^[1-9][0-9]*$/.test(goMaxProcs)) {
      throw new Error('SANDBOX_GOMAXPROCS must be a positive integer.');
    }
    overrides.GOMAXPROCS = goMaxProcs;
  }
  return overrides;
}

export function classifyModuleResponse({ url, status, statusText }) {
  if (status !== 504) return null;
  if (statusText === OUTDATED_OPTIMIZE_DEP_STATUS) return { kind: 'outdated-optimize-dep', url };
  if (statusText === OPTIMIZE_DEPS_PROCESSING_ERROR_STATUS) {
    return { kind: 'optimize-deps-processing-error', url };
  }
  return null;
}

export function classifyServerLog(message) {
  const text = String(message ?? '')
    .replace(ANSI_PATTERN, '')
    .trim();
  for (const { kind, pattern } of SERVER_LOG_FAILURES) {
    if (pattern.test(text)) return { kind, message: text };
  }
  return null;
}

export function describeReadinessFailure(failure) {
  switch (failure.kind) {
    case 'outdated-optimize-dep':
      return `Vite answered 504 ${OUTDATED_OPTIMIZE_DEP_STATUS} for ${failure.url}: its optimized dependency cache was invalidated while the page loaded (another Vite instance re-optimized the same cacheDir).`;
    case 'optimize-deps-processing-error':
      return `Vite answered 504 ${OPTIMIZE_DEPS_PROCESSING_ERROR_STATUS} for ${failure.url}: dependency pre-bundling failed; see the dev-server log.`;
    case 'dependency-scan-failed':
      return `Vite's esbuild dependency scan failed:\n${failure.message}`;
    case 'dependency-optimize-failed':
      return `Vite's dependency optimizer failed:\n${failure.message}`;
    case 'esbuild-crashed':
      return `esbuild crashed while optimizing dependencies:\n${failure.message}`;
    case 'page-error':
      return 'the preview page threw an uncaught error.';
    default:
      return `Unknown readiness failure ${JSON.stringify(failure)}.`;
  }
}

function withPageErrors(message, pageErrors) {
  if (pageErrors.length === 0) return message;
  return `${message}\nPage reported console errors:\n${pageErrors.join('\n')}`;
}

export function createReadinessWatch({ pageErrors = [] } = {}) {
  const failures = [];
  let reject;
  const failed = new Promise((_, rejectWith) => {
    reject = rejectWith;
  });
  failed.catch(() => {});
  const error = () => {
    const [failure] = failures;
    return failure
      ? new Error(
          withPageErrors(
            `Sandbox readiness failed: ${describeReadinessFailure(failure)}`,
            pageErrors,
          ),
        )
      : undefined;
  };
  return {
    failures,
    record(failure) {
      if (!failure) return;
      failures.push(failure);
      debug(`readiness failure: ${failure.kind}`);
      reject(error());
    },
    async race(promise) {
      // A recorded failure wins even against already-settled waits: Promise.race
      // would otherwise favour whichever settled input comes first in the list.
      // The abandoned wait is still observed so its own rejection stays handled.
      if (failures.length > 0) {
        Promise.resolve(promise).catch(() => {});
        throw error();
      }
      const value = await Promise.race([promise, failed]);
      if (failures.length > 0) throw error();
      return value;
    },
    error,
  };
}

// Overrides applied to process.env while in-process sandbox servers run. The
// baseline is captured once, when the first server acquires it, and restored
// when the last server releases it, so overlapping servers closing in any
// order never leak an override or restore a sibling's temporary value.
const environmentBaseline = new Map();
let environmentHolders = 0;

export function acquireSandboxEnvironment(environment, env = process.env) {
  for (const [name, value] of Object.entries(environment)) {
    if (!environmentBaseline.has(name)) environmentBaseline.set(name, env[name]);
    env[name] = value;
  }
  environmentHolders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    environmentHolders -= 1;
    if (environmentHolders > 0) return;
    for (const [name, value] of environmentBaseline) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
    environmentBaseline.clear();
  };
}

function optionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function integerOption(flag, value, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

export function normalizeBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('--base-url must be a valid HTTP or HTTPS URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('--base-url must be a valid HTTP or HTTPS URL.');
  }
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

export function parseSandboxArgs(args) {
  const argv = scriptArgs(args);
  const scene = argv[0];
  if (!scene || scene.startsWith('--')) {
    throw new Error('A sandbox scene is required as the first argument.');
  }

  const options = {
    scene,
    theme: 'light',
    motion: 'reduced',
    width: DEFAULT_SANDBOX_WIDTH,
    scale: 1,
    timeout: DEFAULT_SANDBOX_TIMEOUT_MS,
    allowConsoleErrors: false,
  };
  const seen = new Set();

  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--allow-console-errors') {
      if (seen.has(flag)) throw new Error(`${flag} may only be specified once.`);
      seen.add(flag);
      options.allowConsoleErrors = true;
      continue;
    }
    if (
      ![
        '--state',
        '--theme',
        '--width',
        '--motion',
        '--scale',
        '--base-url',
        '--out',
        '--timeout',
      ].includes(flag)
    ) {
      throw new Error(`Unknown option: ${flag}`);
    }
    if (seen.has(flag)) throw new Error(`${flag} may only be specified once.`);
    seen.add(flag);
    const value = optionValue(argv, index, flag);
    index += 1;

    if (flag === '--state') options.state = value;
    if (flag === '--theme') {
      if (!THEMES.has(value)) throw new Error('--theme must be light, dark, or system.');
      options.theme = value;
    }
    if (flag === '--width') options.width = integerOption(flag, value, { min: 240, max: 1600 });
    if (flag === '--motion') {
      if (!MOTIONS.has(value)) throw new Error('--motion must be reduced or full.');
      options.motion = value;
    }
    if (flag === '--scale') {
      const scale = integerOption(flag, value, { min: 1, max: 2 });
      if (!SCALES.has(scale)) throw new Error('--scale must be 1 or 2.');
      options.scale = scale;
    }
    if (flag === '--base-url') options.baseUrl = normalizeBaseUrl(value);
    if (flag === '--out') options.out = value;
    if (flag === '--timeout') options.timeout = integerOption(flag, value);
  }

  if (!options.state) throw new Error('--state is required.');
  return options;
}

export function buildSandboxUrl(baseUrl, options) {
  const url = new URL(`sandbox/${encodeURIComponent(options.scene)}`, normalizeBaseUrl(baseUrl));
  url.searchParams.set('state', options.state);
  url.searchParams.set('theme', options.theme);
  url.searchParams.set('width', String(options.width));
  url.searchParams.set('motion', options.motion);
  url.searchParams.set('fit', 'component');
  if (options.cases) url.searchParams.set('cases', options.cases);
  return url.href;
}

// Vite marks imports of non-JS files with this query and strips it before it
// transforms the request.
const IMPORT_QUERY = /([?&])import=?(?:&|$)/;

// Transforms every module the URLs reach through static and dynamic imports,
// the way page requests would, so Vite finds their dependencies while no page
// waits. A module that fails to transform is left for its page to report.
//
// It follows `staticImportedUrls`, the imports Vite read from the module's
// code (dynamic ones too, despite the name). `importedModules` also holds every
// file a plugin watches for the module (Tailwind adds each scanned source
// file), which reaches test files and Node-only packages.
export async function crawlModuleGraph(environment, urls, { skip } = {}) {
  const seen = new Set();
  let analyzed = 0;
  const visit = async (importUrl) => {
    const url = importUrl.replace(IMPORT_QUERY, '$1').replace(/[?&]$/, '');
    if (seen.has(url) || skip?.(url) || environment.depsOptimizer?.isOptimizedDepUrl(url)) return;
    seen.add(url);
    try {
      await environment.transformRequest(url);
    } catch {
      return;
    }
    const imports = (await environment.moduleGraph.getModuleByUrl(url))?.staticImportedUrls;
    if (!imports) return;
    analyzed += 1;
    await Promise.all([...imports].map(visit));
  };
  await Promise.all(urls.map(visit));
  return { modules: seen.size, analyzed };
}

// Compiles the module graph before any page opens. A page that loads while
// Vite still discovers dependencies is reloaded when they are bundled, and
// its readiness timers run while the server compiles. A re-optimize drops
// every transformed module, so this crawls again until one whole crawl finds
// no new dependency.
export async function warmModuleGraph(server, urls, { skip, timeoutMs = WARM_TIMEOUT_MS } = {}) {
  const environment = server.environments.client;
  const started = Date.now();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The dev server did not finish compiling in ${timeoutMs}ms.`)),
      timeoutMs,
    );
  });
  expired.catch(() => {});
  try {
    for (let passes = 1; passes <= MAX_WARM_PASSES; passes += 1) {
      const dependencies = environment.depsOptimizer?.metadata;
      const crawl = crawlModuleGraph(environment, urls, { skip });
      // Vite's own startup warm-up (server.warmup) runs alongside the first crawl.
      const [{ modules, analyzed }] = await Promise.race([
        Promise.all([crawl, server.waitForRequestsIdle()]),
        expired,
      ]);
      if (modules > 0 && analyzed === 0) {
        throw new Error(
          'Vite reported no imports for any module (staticImportedUrls is internal): update crawlModuleGraph.',
        );
      }
      await settleDepsOptimizer(server, {
        timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)),
      });
      debug(`warm pass ${passes}: ${modules} modules`);
      if (environment.depsOptimizer?.metadata === dependencies) {
        return { passes, modules };
      }
    }
    throw new Error(
      `Vite re-optimized dependencies during each of ${MAX_WARM_PASSES} crawls of the module graph.`,
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function startSandboxServer({ onReadinessFailure, plugins = [] } = {}) {
  const environment = {
    INTENT_UI_PREVIEW: '1',
    INTENT_BUILD_TARGET: 'web',
    ...sandboxProcessEnvironment(),
  };
  const restoreEnvironment = acquireSandboxEnvironment(environment);
  let server;

  try {
    debug('loading Vite');
    const { createLogger, createServer } = await import('vite');
    const logger = createLogger('error');
    const logError = logger.error.bind(logger);
    logger.error = (message, options) => {
      onReadinessFailure?.(classifyServerLog(message));
      logError(message, options);
    };
    const cacheDir = viteHarnessCacheDir(SANDBOX_HARNESS_NAME);
    debug(`creating Vite server (cacheDir ${cacheDir})`);
    server = await createServer({
      customLogger: logger,
      cacheDir,
      plugins,
      server: { host: '127.0.0.1', strictPort: false, watch: { ignored: ['**/*'] } },
    });
    debug('starting Vite server');
    await server.listen();
    const baseUrl = server.resolvedUrls?.local[0];
    if (!baseUrl) throw new Error('Vite did not expose a local server URL.');
    let closed = false;
    let listening = Date.now();
    return {
      baseUrl,
      cacheDir,
      root: server.config.root,
      // Compiles the given module URLs and the route files Vite warms at startup.
      warm: async (urls, options) => {
        // Vite began to compile those files at listen: time the first warm-up from there.
        const started = listening ?? Date.now();
        listening = undefined;
        const patterns = server.environments.client.config.dev.warmup ?? [];
        const entries = await Array.fromAsync(glob(patterns, { cwd: server.config.root }));
        const entryUrls = entries.map((file) => `/${file.replaceAll('\\', '/')}`);
        const warmed = await warmModuleGraph(server, [...entryUrls, ...urls], options);
        return { ...warmed, seconds: Number(((Date.now() - started) / 1000).toFixed(1)) };
      },
      // Changes identity each time Vite commits a new set of optimized dependencies.
      dependencies: () => server.environments.client.depsOptimizer?.metadata,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await server.close();
        } finally {
          restoreEnvironment();
        }
      },
    };
  } catch (error) {
    if (server) await server.close().catch(() => {});
    restoreEnvironment();
    throw error;
  }
}

// CatalogScene sets this on every failure path. data-preview-status alone is not
// unique: GitHubLinkCard uses it for its own link-preview state.
const SCENE_ERROR_SELECTOR = '[data-preview-stability="error"]';

// Returns the scene's role="alert" text, or null while the scene is healthy.
function readSceneError(page) {
  return page.evaluate((selector) => {
    const scene = document.querySelector(selector);
    if (!scene) return null;
    const alert = scene.querySelector('[role="alert"]');
    const text = alert?.textContent?.replace(/\s+/g, ' ').trim();
    return text || 'The scene reported an error without a message.';
  }, SCENE_ERROR_SELECTOR);
}

async function waitForSceneMarker(page, marker, options, pageErrors, readiness) {
  try {
    await readiness.race(
      page
        .locator(`[data-preview-${marker}="true"], ${SCENE_ERROR_SELECTOR}`)
        .waitFor({ timeout: options.timeout }),
    );
  } catch {
    throw (
      readiness.error() ??
      new Error(
        withPageErrors(
          `Timed out after ${options.timeout}ms waiting for scene “${options.scene}” state “${options.state}” to become ${marker}.`,
          pageErrors,
        ),
      )
    );
  }
  const sceneError = await readiness.race(readSceneError(page));
  if (sceneError) {
    throw new Error(
      withPageErrors(
        `Scene “${options.scene}” state “${options.state}” reported an error: ${sceneError}`,
        pageErrors,
      ),
    );
  }
}

// Collects console errors, uncaught page errors and Vite readiness failures for
// one page. Create it before the dev server starts so server log failures
// reach it too; attach it once the page exists.
export function createPageWatch({ allowConsoleErrors = false, ignoreConsoleError } = {}) {
  const consoleErrors = [];
  const readiness = createReadinessWatch({ pageErrors: consoleErrors });
  let pageReady = false;
  return {
    consoleErrors,
    readiness,
    markReady() {
      pageReady = true;
    },
    attach(page) {
      page.on('console', (message) => {
        if (message.type() !== 'error' || ignoreConsoleError?.(message)) return;
        consoleErrors.push(`console: ${message.text()}`);
      });
      page.on('pageerror', (error) => {
        consoleErrors.push(`page: ${error.message}`);
        // A render throw can freeze the scene before it shows an error, and the run
        // fails on this error anyway, so stop waiting now. After readiness the final
        // console-error check reports it.
        if (!pageReady && !allowConsoleErrors) readiness.record({ kind: 'page-error' });
      });
      page.on('response', (response) => {
        readiness.record(
          classifyModuleResponse({
            url: response.url(),
            status: response.status(),
            statusText: response.statusText(),
          }),
        );
      });
    },
  };
}

export async function waitForSandboxPage(page, options, url, pageErrors, readiness) {
  await readiness.race(page.goto(url, { waitUntil: 'domcontentloaded', timeout: options.timeout }));
  await readiness.race(
    page.waitForFunction(() => Boolean(window.__INTENT_PREVIEW__), undefined, {
      timeout: options.timeout,
    }),
  );
  const availableStates = await readiness.race(
    page.evaluate(
      async (scene) => (await window.__INTENT_PREVIEW__?.states(scene)) ?? [],
      options.scene,
    ),
  );
  if (!availableStates.includes(options.state)) {
    const available = availableStates.length > 0 ? availableStates.join(', ') : '(none)';
    throw new Error(
      `Unknown state “${options.state}” for scene “${options.scene}”. Available states: ${available}.`,
    );
  }

  await waitForSceneMarker(page, 'ready', options, pageErrors, readiness);
  await waitForSceneMarker(page, 'stable', options, pageErrors, readiness);

  if (!options.allowConsoleErrors && pageErrors.length > 0) {
    throw new Error(`Page reported console errors:\n${pageErrors.join('\n')}`);
  }
}

async function waitForResponsiveLayout(page, options, pageErrors, readiness) {
  await waitForSceneMarker(page, 'stable', options, pageErrors, readiness);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

// Use Playwright's default chromium-headless-shell (matching test:ct and test:playwright).
// Opting into `channel: 'chromium'` runs full Chrome for Testing, whose GPU/renderer child
// processes crash (SEGV_ACCERR / SIGABRT) on Linux arm64 64k-page dev hosts.
export function sandboxBrowserLaunchOptions({ args } = {}) {
  return {
    headless: true,
    ...(args?.length ? { args: [...args] } : {}),
  };
}

export async function launchSandboxBrowser(options) {
  const { chromium } = await import('playwright');
  return chromium.launch(sandboxBrowserLaunchOptions(options));
}

export async function runSandbox(options, action) {
  let server;
  let browser;
  let cleanupPromise;
  const cleanup = () => {
    cleanupPromise ??= Promise.allSettled([browser?.close(), server?.close()]);
    return cleanupPromise;
  };
  const handleInterrupt = async () => {
    await cleanup();
    process.exit(130);
  };
  process.once('SIGINT', handleInterrupt);

  const watch = createPageWatch({ allowConsoleErrors: options.allowConsoleErrors });
  const { consoleErrors, readiness } = watch;
  try {
    server = options.baseUrl
      ? undefined
      : await startSandboxServer({ onReadinessFailure: readiness.record });
    const baseUrl = options.baseUrl ?? server.baseUrl;
    const url = buildSandboxUrl(baseUrl, options);
    debug(`opening ${url}`);
    browser = await launchSandboxBrowser();
    debug('Chromium started');
    const context = await browser.newContext({
      viewport: { width: options.width, height: 900 },
      deviceScaleFactor: options.scale,
    });
    const page = await context.newPage();
    watch.attach(page);
    await waitForSandboxPage(page, options, url, consoleErrors, readiness);
    watch.markReady();
    debug('preview ready');
    const result = await action({
      page,
      url,
      consoleErrors,
      waitForStability: () => waitForResponsiveLayout(page, options, consoleErrors, readiness),
    });
    await page.waitForTimeout(0);
    if (!options.allowConsoleErrors && consoleErrors.length > 0) {
      throw new Error(`Page reported console errors:\n${consoleErrors.join('\n')}`);
    }
    return result;
  } finally {
    process.removeListener('SIGINT', handleInterrupt);
    await cleanup();
  }
}
