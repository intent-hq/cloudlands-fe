#!/usr/bin/env node
// Loads every catalog preview's default state in the real /sandbox route and
// fails when one logs a console error or throws, the same rule `pnpm
// sandbox:shot` applies. Without it a broken preview only shows up when someone
// screenshots it (cloudlands-fe#5333: sidebar-tabs and changes-summary).
//
// Previews that already failed when the check landed are listed in
// preview-load-baseline.json with their first error. A new failure, or a
// listed preview failing differently, fails the run; a listed preview that
// loads cleanly is reported for removal.
//
// The run's own dev server compiles every selected preview's module graph, and
// lets Vite bundle the dependencies that finds, before the first page opens.
// Otherwise a dependency found mid-run reloads every open page, and each page's
// readiness timers run while a slow runner still compiles (cloudlands-fe#5659
// was ejected from the merge queue four times in a row).
//
//   pnpm sandbox:previews [--only <id>[,<id>...]] [--concurrency 4]
//     [--timeout 60000] [--startup-timeout 180000]
//     [--base-url http://127.0.0.1:<port>/]
//     [--out .demo-artifacts/sandbox/previews.json] [--update-baseline]
import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptArgs } from '../script-args.mjs';
import {
  buildSandboxUrl,
  classifyModuleResponse,
  createPageWatch,
  createReadinessWatch,
  describeReadinessFailure,
  launchSandboxBrowser,
  normalizeBaseUrl,
  startSandboxServer,
  waitForSandboxPage,
} from './runner.mjs';

const DEFAULTS = {
  only: undefined,
  concurrency: 4,
  // Per page wait on a compiled server: the slowest preview loads in about
  // 15 s on four CPU-limited cores.
  timeout: 60_000,
  // Separate budget for the initial /sandbox mount (cold browser compile or
  // external --base-url servers without pre-warmed modules).
  startupTimeout: 180_000,
  baseUrl: undefined,
  out: '.demo-artifacts/sandbox/previews.json',
  updateBaseline: false,
};
const MAX_CONCURRENCY = 16;
const MAX_ERROR_LENGTH = 200;
const MAX_STARTUP_ATTEMPTS = 3;
const MAX_DIAGNOSTIC_ITEMS = 20;
const BASELINE_PATH = 'scripts/sandbox/preview-load-baseline.json';
// eslint-disable-next-line no-control-regex -- strips ANSI color escapes from logger output
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
const DEV_ORIGIN = /https?:\/\/[^/\s]+/g;
const LOGGER_TIMESTAMP = /\[\d{4}-\d\d-\d\dT[\d:.]+Z\]\s*/g;
// `cases: 'target'` asks a preview that otherwise mounts every state on one page
// for the requested state alone, like every other preview. Without it
// diagram-workbench renders 58 diagrams one after another: 40 s on a passing CI
// run against its own 45 s readiness budget, and a timeout on a slower runner.
const CAPTURE = {
  theme: 'light',
  width: 720,
  motion: 'reduced',
  cases: 'target',
  allowConsoleErrors: false,
};
// The catalog's own rule (preview-discovery.ts): the file name is the preview id.
const PREVIEW_GLOBS = ['src/**/*.preview.ts', 'src/**/*.preview.svelte'];
const PREVIEW_MODULE = /\/([^/]+)\.preview\.(?:ts|svelte)$/;
const MAX_SETTLE_ATTEMPTS = 3;

function integerOption(flag, value, min, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

export function parsePreviewCheckArgs(argv) {
  const args = scriptArgs(argv);
  const options = { ...DEFAULTS };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--update-baseline') {
      if (seen.has(flag)) throw new Error(`${flag} may only be specified once.`);
      seen.add(flag);
      options.updateBaseline = true;
      continue;
    }
    if (
      ![
        '--only',
        '--concurrency',
        '--timeout',
        '--startup-timeout',
        '--base-url',
        '--out',
      ].includes(flag)
    ) {
      throw new Error(`Unknown option: ${flag}`);
    }
    if (seen.has(flag)) throw new Error(`${flag} may only be specified once.`);
    seen.add(flag);
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value.`);
    index += 1;
    if (flag === '--only') {
      const ids = value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length === 0) throw new Error('--only needs at least one preview id.');
      options.only = ids;
    }
    if (flag === '--concurrency')
      options.concurrency = integerOption(flag, value, 1, MAX_CONCURRENCY);
    if (flag === '--timeout') options.timeout = integerOption(flag, value, 1);
    if (flag === '--startup-timeout') options.startupTimeout = integerOption(flag, value, 1);
    if (flag === '--base-url') options.baseUrl = normalizeBaseUrl(value);
    if (flag === '--out') options.out = value;
  }
  if (options.updateBaseline && options.only) {
    throw new Error('--update-baseline needs a full run; drop --only.');
  }
  return options;
}

export function selectPreviewIds(ids, only) {
  if (ids.length === 0) throw new Error('The catalog listed no previews.');
  if (!only) return ids;
  const unknown = only.filter((id) => !ids.includes(id));
  if (unknown.length > 0) throw new Error(`Unknown preview id: ${unknown.join(', ')}.`);
  return only;
}

// One line per preview, stable across runs so the baseline can match it:
// logger timestamps and the dev server's port change every run.
export function summarizeError(message) {
  const line = String(message ?? '')
    .split('\n')[0]
    .replace(ANSI_PATTERN, '')
    .replace(LOGGER_TIMESTAMP, '')
    .replace(DEV_ORIGIN, '')
    .trim();
  return line.length > MAX_ERROR_LENGTH ? `${line.slice(0, MAX_ERROR_LENGTH - 1)}…` : line;
}

function outcomeFailed(outcome) {
  return Boolean(outcome.error) || outcome.consoleErrors.length > 0;
}

// A preview fails only when its failure repeats, so a one-off (a worker script
// racing the dev server, a slow first compile) cannot eject a queue entry.
// A dev-server failure (a dependency re-optimize answering 504) is not the
// preview's fault, so it gets one more attempt on a fresh context.
// Previews must not depend on the internet: the check blocks every request
// that leaves the dev server, and a blocked or failed external load (a brand
// logo from a CDN, cloudlands-fe#5350's first queue run) is not a preview error.
// Blocking happens in DNS, not with a Playwright route: a route turns off the
// context's HTTP cache, which cacheModulesPlugin depends on.
export function externalHostRules(baseUrl) {
  return `MAP * ~NOTFOUND, EXCLUDE ${new URL(baseUrl).hostname}`;
}

export function isExternalUrl(url, origin) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
  return parsed.host !== new URL(origin).host;
}

export function isExternalResourceFailure({ text, url }, origin) {
  return text.startsWith('Failed to load resource') && isExternalUrl(url, origin);
}

// Dev-server URLs of the preview modules to compile before the first page.
export function previewModuleUrls(files, only) {
  return files
    .map((file) => `/${file.replaceAll('\\', '/')}`)
    .filter((url) => {
      const id = url.match(PREVIEW_MODULE)?.[1];
      return id !== undefined && (!only || only.includes(id));
    })
    .sort();
}

// The catalog imports every preview lazily; a narrowed run compiles only its own.
export function skipOtherPreviews(selectedUrls) {
  const selected = new Set(selectedUrls);
  return (url) => PREVIEW_MODULE.test(url) && !selected.has(url);
}

// Runs `task` until it finishes on one unchanged set of optimized dependencies.
// Vite reloads every open page when it bundles a dependency it found late, so
// neither a result nor an error from such an attempt describes the previews.
export async function runOnSettledServer(server, task) {
  for (let attempt = 1; ; attempt += 1) {
    await server.warm();
    const dependencies = server.dependencies();
    let outcome;
    try {
      outcome = { value: await task() };
    } catch (error) {
      outcome = { error };
    }
    if (server.dependencies() === dependencies) {
      if (outcome.error) throw outcome.error;
      return outcome.value;
    }
    if (attempt === MAX_SETTLE_ATTEMPTS) {
      throw new Error(
        `Vite re-optimized dependencies during each of ${MAX_SETTLE_ATTEMPTS} attempts to list the previews.`,
      );
    }
  }
}

// A load that failed while Vite re-optimized is a dev-server failure, retried
// on a fresh context like a 504.
export function retryOnReoptimize(load, dependencies) {
  return async (preview) => {
    const before = dependencies();
    const outcome = await load(preview);
    if (!outcomeFailed(outcome) || dependencies() === before) return outcome;
    return { ...outcome, harness: true };
  };
}

function shouldRetry(outcome, attempts) {
  if (outcome.harness) return attempts < 3;
  return attempts < 2 && outcomeFailed(outcome);
}

// `load` resolves { consoleErrors, error?, harness? } and never throws.
export async function checkPreviews(previews, load, { concurrency, onResult } = {}) {
  const results = new Array(previews.length);
  let next = 0;
  const worker = async () => {
    while (next < previews.length) {
      const index = next;
      next += 1;
      const preview = previews[index];
      if (preview.loadError) {
        const { loadError, ...listed } = preview;
        results[index] = {
          ...listed,
          ok: false,
          attempts: 0,
          seconds: 0,
          firstError: summarizeError(`import: ${loadError}`),
          error: loadError,
        };
        onResult?.(results[index]);
        continue;
      }
      const started = Date.now();
      let attempts = 0;
      let outcome;
      do {
        attempts += 1;
        outcome = await load(preview);
      } while (shouldRetry(outcome, attempts));
      const ok = !outcomeFailed(outcome);
      const result = {
        ...preview,
        ok,
        attempts,
        seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
        ...(ok
          ? {}
          : {
              firstError: summarizeError(outcome.consoleErrors[0] ?? outcome.error?.message),
              consoleErrors: outcome.consoleErrors,
              error: outcome.error?.message,
            }),
      };
      results[index] = result;
      onResult?.(result);
    }
  };
  const workers = Math.max(1, Math.min(concurrency ?? DEFAULTS.concurrency, previews.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

export function baselineFromResults(results) {
  return Object.fromEntries(
    results
      .filter((result) => !result.ok)
      .map((result) => [result.id, result.firstError])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

// A baselined preview is tolerated only while it fails with the recorded error.
function isKnownFailure(result, baseline) {
  return !result.ok && baseline[result.id] === result.firstError;
}

function isBaselined(id, baseline) {
  return Object.prototype.hasOwnProperty.call(baseline, id);
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function formatPreviewReport(results, baseline) {
  const failed = results.filter((result) => !result.ok && !isKnownFailure(result, baseline));
  const stale = results
    .filter((result) => result.ok && isBaselined(result.id, baseline))
    .map((result) => result.id);
  const lines = [];
  if (failed.length > 0) {
    lines.push(
      `${failed.length} of ${plural(results.length, 'preview')} failed to load cleanly:`,
      ...failed.flatMap((result) => [
        `  ${result.id} (state ${result.state}): ${result.firstError}`,
        ...(isBaselined(result.id, baseline) ? [`    baseline: ${baseline[result.id]}`] : []),
      ]),
      `Reproduce one with: pnpm sandbox:previews --only ${failed[0].id}`,
    );
  }
  // A clean load of a baselined preview only warns: a flaky preview passes
  // some runs, and failing on that would eject unrelated queue entries.
  const staleLines =
    stale.length > 0
      ? [
          `These previews now load cleanly; remove them from ${BASELINE_PATH}: ${stale.join(', ')}`,
          'Or rewrite it with: pnpm sandbox:previews --update-baseline',
        ]
      : [];
  if (lines.length > 0) return { ok: false, message: [...lines, ...staleLines].join('\n') };

  const notes = [];
  const knownCount = results.filter((result) => !result.ok).length;
  if (knownCount > 0) notes.push(`${plural(knownCount, 'known failure')} in ${BASELINE_PATH}`);
  const retried = results.filter((result) => result.attempts > 1).map((result) => result.id);
  if (retried.length > 0) notes.push(`retried: ${retried.join(', ')}`);
  const suffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
  return {
    ok: true,
    message: [
      `All ${plural(results.length, 'preview')} loaded without new console errors${suffix}.`,
      ...staleLines,
    ].join('\n'),
  };
}

// Every preview is a full page load of the same ~3,000 dev modules, and Vite
// marks each one no-cache, so each load revalidated all of them. The run's
// dev server does not watch files, so let the browser cache everything but the
// HTML documents. A dependency re-optimize still changes the transformed
// modules (new ?v= hashes): runPreviewCheck then moves to a fresh browser
// context, which drops this cache.
export function cacheModulesPlugin() {
  return {
    name: 'sandbox-previews-cache-modules',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.headers.accept?.includes('text/html')) {
          const setHeader = response.setHeader.bind(response);
          response.setHeader = (name, value) =>
            setHeader(
              name,
              String(name).toLowerCase() === 'cache-control' ? 'max-age=86400, immutable' : value,
            );
        }
        next();
      });
    },
  };
}

function formatDiagnosticList(title, items) {
  if (items.length === 0) return [];
  const shown = items.slice(0, MAX_DIAGNOSTIC_ITEMS).map((item) => `  - ${item}`);
  if (items.length > MAX_DIAGNOSTIC_ITEMS) {
    shown.push(`  ... and ${items.length - MAX_DIAGNOSTIC_ITEMS} more`);
  }
  return [`${title} (${items.length}):`, ...shown];
}

function stripAnsi(text) {
  return String(text ?? '')
    .replace(ANSI_PATTERN, '')
    .trim();
}

export function formatStartupFailure(startup) {
  const elapsedSeconds = Number((startup.elapsedMs / 1000).toFixed(1));
  const lines = [
    `Sandbox startup failed during ${startup.stage} after ${elapsedSeconds}s (timeout ${startup.timeoutMs}ms, ${startup.url}): ${startup.error}`,
    ...formatDiagnosticList(
      'Readiness failures',
      startup.readinessFailures.map((failure) => describeReadinessFailure(failure)),
    ),
    ...formatDiagnosticList('Page errors', startup.pageErrors),
    ...formatDiagnosticList('Console errors', startup.consoleErrors),
    ...formatDiagnosticList(
      'Failed requests',
      startup.failedRequests.map((req) =>
        req.status !== undefined
          ? `${req.method} ${req.url} -> ${req.status}${req.statusText ? ` ${req.statusText}` : ''}`
          : `${req.method} ${req.url} -> ${req.errorText}`,
      ),
    ),
    ...formatDiagnosticList(
      'Pending requests',
      startup.pendingRequests.map((req) => {
        const details = [
          ...(req.resourceType ? [req.resourceType] : []),
          `${(req.elapsedMs / 1000).toFixed(1)}s`,
        ].join(', ');
        return `${req.method} ${req.url} (${details})`;
      }),
    ),
  ];
  const hasDiagnostics =
    startup.readinessFailures.length > 0 ||
    startup.pageErrors.length > 0 ||
    startup.consoleErrors.length > 0 ||
    startup.failedRequests.length > 0 ||
    startup.pendingRequests.length > 0;
  if (!hasDiagnostics) {
    lines.push(
      'No console errors, page errors, failed requests, or pending requests were observed.',
    );
  }
  return lines.join('\n');
}

export class SandboxStartupError extends Error {
  constructor(startup) {
    super(formatStartupFailure(startup));
    this.name = 'SandboxStartupError';
    this.startup = startup;
  }
}

export function createStartupWatch({ origin, ignoreConsoleError, now = Date.now } = {}) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const pending = new Map();
  const readiness = createReadinessWatch();
  let ready = false;
  const isIgnoredExternal = (url) => Boolean(origin && isExternalUrl(url, origin));

  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    readiness,
    markReady() {
      ready = true;
    },
    attach(page) {
      page.on('console', (message) => {
        if (message.type() !== 'error' || ignoreConsoleError?.(message)) return;
        consoleErrors.push(message.text());
      });
      page.on('pageerror', (error) => {
        pageErrors.push(error instanceof Error ? error.message : String(error));
        if (!ready) readiness.record({ kind: 'page-error' });
      });
      page.on('request', (request) => {
        const url = request.url();
        if (isIgnoredExternal(url)) return;
        pending.set(request, {
          method: request.method?.() ?? 'GET',
          url,
          resourceType: request.resourceType?.(),
          startedAt: now(),
        });
      });
      page.on('requestfinished', (request) => {
        pending.delete(request);
      });
      page.on('requestfailed', (request) => {
        pending.delete(request);
        const url = request.url();
        if (isIgnoredExternal(url)) return;
        failedRequests.push({
          method: request.method?.() ?? 'GET',
          url,
          errorText: request.failure?.()?.errorText ?? 'request failed',
        });
      });
      page.on('response', (response) => {
        const status = response.status();
        const statusText = response.statusText?.() ?? '';
        const url = response.url();
        readiness.record(classifyModuleResponse({ url, status, statusText }));
        if (status >= 400 && !isIgnoredExternal(url)) {
          failedRequests.push({
            method: response.request?.()?.method?.() ?? 'GET',
            url,
            status,
            statusText,
          });
        }
      });
    },
    snapshot() {
      const capturedAt = now();
      const pendingRequests = [...pending.values()]
        .map(({ method, url, resourceType, startedAt }) => ({
          method,
          url,
          ...(resourceType ? { resourceType } : {}),
          elapsedMs: Math.max(0, capturedAt - startedAt),
        }))
        .sort((a, b) => b.elapsedMs - a.elapsedMs);
      return {
        readinessFailures: [...readiness.failures],
        pageErrors: [...pageErrors],
        consoleErrors: [...consoleErrors],
        failedRequests: [...failedRequests],
        pendingRequests,
      };
    },
  };
}

export async function waitForSandboxStartup(
  page,
  baseUrl,
  { timeout, activeWatches, now = Date.now } = {},
) {
  const url = new URL('sandbox', baseUrl).href;
  const origin = new URL(baseUrl).origin;
  const watch = createStartupWatch({
    origin,
    ignoreConsoleError: (message) =>
      isExternalResourceFailure({ text: message.text(), url: message.location().url }, origin),
    now,
  });
  activeWatches?.add(watch);
  watch.attach(page);
  const startedAt = now();
  let stage = 'goto';
  try {
    await watch.readiness.race(page.goto(url, { waitUntil: 'domcontentloaded', timeout }));
    stage = 'wait-for-preview-api';
    const remaining = Math.max(1, timeout - (now() - startedAt));
    await watch.readiness.race(
      page.waitForFunction(() => Boolean(window.__INTENT_PREVIEW__), undefined, {
        timeout: remaining,
      }),
    );
    watch.markReady();
    return { watch, elapsedMs: Math.max(0, now() - startedAt) };
  } catch (error) {
    const snapshot = watch.snapshot();
    const cause = watch.readiness.error() ?? error;
    throw new SandboxStartupError({
      stage,
      url,
      timeoutMs: timeout,
      elapsedMs: Math.max(0, now() - startedAt),
      error: stripAnsi(cause instanceof Error ? cause.message : cause),
      ...snapshot,
    });
  } finally {
    activeWatches?.delete(watch);
  }
}

function isRetryableStartupFailure(error) {
  return (
    error instanceof SandboxStartupError &&
    error.startup.readinessFailures.some((failure) => failure.kind === 'outdated-optimize-dep')
  );
}

function closeQuietly(resource) {
  return Promise.resolve(resource?.close?.()).catch(() => {});
}

async function openSandboxStartupPage(newContext, baseUrl, { startupTimeout, activeWatches, now }) {
  let attempts = 0;
  while (attempts < MAX_STARTUP_ATTEMPTS) {
    attempts += 1;
    const context = await newContext();
    const page = await context.newPage();
    try {
      const { watch, elapsedMs } = await waitForSandboxStartup(page, baseUrl, {
        timeout: startupTimeout,
        activeWatches,
        now,
      });
      return { context, page, watch, elapsedMs, attempts };
    } catch (error) {
      await closeQuietly(page);
      await closeQuietly(context);
      if (isRetryableStartupFailure(error) && attempts < MAX_STARTUP_ATTEMPTS) continue;
      if (error instanceof SandboxStartupError) error.startup.attempts = attempts;
      throw error;
    }
  }
}

// Reads each selected preview's default state. A module that fails to import
// or validate becomes that preview's failure.
function resolveDefaultStatesOnPage(page, ids) {
  return page.evaluate(async (selected) => {
    const api = window.__INTENT_PREVIEW__;
    const settled = await Promise.allSettled(selected.map((id) => api.defaultState(id)));
    return selected.map((id, index) => {
      const outcome = settled[index];
      if (outcome.status === 'fulfilled' && outcome.value) return { id, state: outcome.value };
      const reason = outcome.status === 'rejected' ? outcome.reason : 'no default state';
      return { id, state: null, loadError: String(reason?.message ?? reason) };
    });
  }, ids);
}

// Opens /sandbox once with startup diagnostics, lists preview ids before
// importing preview modules (so --only validates first), and resolves default
// states. Retries failed default-state imports in a fresh context in case a
// preview module raced a Vite dependency re-optimize.
export async function loadSandboxCatalog(
  newContext,
  baseUrl,
  { startupTimeout = DEFAULTS.startupTimeout, activeWatches, only, now = Date.now } = {},
) {
  const startedAt = now();
  const url = new URL('sandbox', baseUrl).href;
  const runPageStep = async (stage, watch, attempts, fn) => {
    try {
      return await fn();
    } catch (error) {
      throw new SandboxStartupError({
        stage,
        url,
        timeoutMs: startupTimeout,
        elapsedMs: Math.max(0, now() - startedAt),
        attempts,
        error: stripAnsi(error instanceof Error ? error.message : error),
        ...watch.snapshot(),
      });
    }
  };

  let resolved;
  const initial = await openSandboxStartupPage(newContext, baseUrl, {
    startupTimeout,
    activeWatches,
    now,
  });
  try {
    const listed = await runPageStep('list-catalog', initial.watch, initial.attempts, () =>
      initial.page.evaluate(() => window.__INTENT_PREVIEW__.list()),
    );
    const ids = selectPreviewIds(listed, only);
    resolved = await runPageStep('resolve-default-states', initial.watch, initial.attempts, () =>
      resolveDefaultStatesOnPage(initial.page, ids),
    );
  } finally {
    await closeQuietly(initial.page);
    await closeQuietly(initial.context);
  }

  const failed = resolved.filter((preview) => preview.loadError).map((preview) => preview.id);
  if (failed.length > 0) {
    const retry = await openSandboxStartupPage(newContext, baseUrl, {
      startupTimeout,
      activeWatches,
      now,
    });
    try {
      const retried = await runPageStep('resolve-default-states', retry.watch, retry.attempts, () =>
        resolveDefaultStatesOnPage(retry.page, failed),
      );
      const again = new Map(retried.map((preview) => [preview.id, preview]));
      resolved = resolved.map((preview) => again.get(preview.id) ?? preview);
    } finally {
      await closeQuietly(retry.page);
      await closeQuietly(retry.context);
    }
  }

  return resolved;
}

async function loadPreviewPage(context, baseUrl, preview, timeout, activeWatches) {
  const origin = new URL(baseUrl).origin;
  const watch = createPageWatch({
    ignoreConsoleError: (message) =>
      isExternalResourceFailure({ text: message.text(), url: message.location().url }, origin),
  });
  activeWatches.add(watch);
  const page = await context.newPage();
  try {
    watch.attach(page);
    const options = { ...CAPTURE, scene: preview.id, state: preview.state, timeout };
    const url = buildSandboxUrl(baseUrl, options);
    await waitForSandboxPage(page, options, url, watch.consoleErrors, watch.readiness);
    watch.markReady();
    // Effects scheduled by the first stable frame can still log; let them run.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    return { consoleErrors: [...watch.consoleErrors] };
  } catch (error) {
    return {
      consoleErrors: [...watch.consoleErrors],
      error: error instanceof Error ? error : new Error(String(error)),
      harness: watch.readiness.failures.some((failure) => failure.kind !== 'page-error'),
    };
  } finally {
    activeWatches.delete(watch);
    await page.close().catch(() => {});
  }
}

export async function runPreviewCheck(options, baseline = {}) {
  let server;
  let browser;
  const activeWatches = new Set();
  const cleanup = () => Promise.allSettled([browser?.close(), server?.close()]);
  const handleInterrupt = async () => {
    await cleanup();
    process.exit(130);
  };
  process.once('SIGINT', handleInterrupt);
  const started = Date.now();
  try {
    server = options.baseUrl
      ? undefined
      : await startSandboxServer({
          plugins: [cacheModulesPlugin()],
          // A dev-server failure hits every page in flight; each retries.
          onReadinessFailure: (failure) => {
            for (const watch of activeWatches) watch.readiness.record(failure);
          },
        });
    const baseUrl = options.baseUrl ?? server.baseUrl;
    // A --base-url server is not ours to compile or to watch.
    const previewUrls = server
      ? previewModuleUrls(
          await Array.fromAsync(glob(PREVIEW_GLOBS, { cwd: server.root })),
          options.only,
        )
      : [];
    const warmUps = [];
    const devServer = {
      dependencies: () => server?.dependencies(),
      warm: async () => {
        if (!server) return;
        const warmUp = await server.warm(previewUrls, { skip: skipOtherPreviews(previewUrls) });
        warmUps.push(warmUp);
        const crawls = warmUp.passes > 1 ? `, ${warmUp.passes} crawls after a re-optimize` : '';
        console.log(`Compiled ${warmUp.modules} modules in ${warmUp.seconds} s${crawls}.`);
      },
    };
    try {
      browser = await launchSandboxBrowser({
        args: [`--host-resolver-rules=${externalHostRules(baseUrl)}`],
      });
      const newContext = () =>
        browser.newContext({
          viewport: { width: CAPTURE.width, height: 900 },
          deviceScaleFactor: 1,
        });
      const previews = await runOnSettledServer(devServer, () =>
        loadSandboxCatalog(newContext, baseUrl, {
          startupTimeout: options.startupTimeout ?? DEFAULTS.startupTimeout,
          activeWatches,
          only: options.only,
        }),
      );
      // After a dev-server failure, later loads use a fresh context so no page
      // reuses modules cached before the re-optimize.
      let generation = 0;
      let context = newContext();
      const loadPage = retryOnReoptimize(
        async (preview) =>
          loadPreviewPage(await context, baseUrl, preview, options.timeout, activeWatches),
        devServer.dependencies,
      );
      const load = async (preview) => {
        const used = generation;
        const outcome = await loadPage(preview);
        if (outcome.harness && used === generation) {
          generation += 1;
          context = newContext();
        }
        return outcome;
      };
      console.log(
        `Checking ${plural(previews.length, 'preview')} with ${plural(options.concurrency, 'page')}…`,
      );
      const results = await checkPreviews(previews, load, {
        concurrency: options.concurrency,
        onResult: (result) => {
          if (result.ok) return;
          const known = isKnownFailure(result, baseline);
          console.log(`${known ? '· known' : '✗'} ${result.id}: ${result.firstError}`);
        },
      });
      return { results, warmUps, seconds: Number(((Date.now() - started) / 1000).toFixed(1)) };
    } catch (error) {
      if (error instanceof Error) {
        if (error.seconds === undefined) {
          error.seconds = Number(((Date.now() - started) / 1000).toFixed(1));
        }
        if (error.warmUps === undefined) error.warmUps = warmUps;
      }
      throw error;
    }
  } finally {
    process.removeListener('SIGINT', handleInterrupt);
    await cleanup();
  }
}

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function readBaseline() {
  return JSON.parse(await readFile(path.join(scriptRoot, BASELINE_PATH), 'utf8'));
}

async function writePreviewReport(out, payload) {
  const outPath = path.resolve(out);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  return outPath;
}

export async function executePreviewCheck(
  argv,
  {
    runCheck = runPreviewCheck,
    loadBaseline = readBaseline,
    log = console.log,
    logError = console.error,
  } = {},
) {
  const options = parsePreviewCheckArgs(argv);
  const baseline = await loadBaseline();
  const started = Date.now();
  let run;
  try {
    run = await runCheck(options, options.updateBaseline ? {} : baseline);
  } catch (error) {
    const seconds =
      typeof error?.seconds === 'number'
        ? error.seconds
        : Number(((Date.now() - started) / 1000).toFixed(1));
    const message = error instanceof Error ? error.message : String(error);
    await writePreviewReport(options.out, {
      ok: false,
      phase: 'startup',
      message,
      seconds,
      concurrency: options.concurrency,
      timeout: options.timeout,
      startupTimeout: options.startupTimeout,
      ...(Array.isArray(error?.warmUps) ? { warmUps: error.warmUps } : {}),
      ...(error instanceof SandboxStartupError ? { startup: error.startup } : {}),
      results: [],
    });
    logError(`sandbox:previews: ${message}\nreport: ${options.out}`);
    return false;
  }
  const { results, warmUps, seconds } = run;
  const writeReport = (verdict) =>
    writePreviewReport(options.out, {
      ...verdict,
      seconds,
      concurrency: options.concurrency,
      timeout: options.timeout,
      startupTimeout: options.startupTimeout,
      warmUps,
      results,
    });
  if (options.updateBaseline) {
    const next = baselineFromResults(results);
    await writeReport({ ok: true, message: 'Baseline updated.' });
    await writeFile(path.join(scriptRoot, BASELINE_PATH), `${JSON.stringify(next, null, 2)}\n`);
    log(`Wrote ${plural(Object.keys(next).length, 'known failure')} to ${BASELINE_PATH}.`);
    return true;
  }
  const verdict = formatPreviewReport(results, baseline);
  await writeReport(verdict);
  log(`${verdict.message}\n${seconds} s; report: ${options.out}`);
  return verdict.ok;
}

const directRun =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (directRun) {
  try {
    const ok = await executePreviewCheck(process.argv.slice(2));
    if (!ok) process.exitCode = 1;
  } catch (error) {
    console.error(`sandbox:previews: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
