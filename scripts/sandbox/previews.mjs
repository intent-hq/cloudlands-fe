#!/usr/bin/env node
// Loads every catalog preview's default state in the real /sandbox route and
// fails when one logs a console error or throws, the same rule `pnpm
// sandbox:shot` applies. Without it a broken preview only shows up when someone
// screenshots it (cloudlands-fe#5333: sidebar-tabs and changes-summary).
//
// Previews that already failed when the check landed are listed in
// preview-load-baseline.json. A new failure fails the run, and so does a listed
// preview that now loads cleanly, so the list only shrinks.
//
//   pnpm sandbox:previews [--only <id>[,<id>...]] [--concurrency 4]
//     [--timeout 30000] [--base-url http://127.0.0.1:<port>/]
//     [--out .demo-artifacts/sandbox/previews.json] [--update-baseline]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptArgs } from '../script-args.mjs';
import {
  buildSandboxUrl,
  createPageWatch,
  normalizeBaseUrl,
  startSandboxServer,
  waitForSandboxPage,
} from './runner.mjs';

const DEFAULTS = {
  only: undefined,
  concurrency: 4,
  timeout: 30_000,
  baseUrl: undefined,
  out: '.demo-artifacts/sandbox/previews.json',
  updateBaseline: false,
};
const MAX_CONCURRENCY = 16;
const MAX_ERROR_LENGTH = 200;
const BASELINE_PATH = 'scripts/sandbox/preview-load-baseline.json';
// eslint-disable-next-line no-control-regex -- strips ANSI color escapes from logger output
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
const LOGGER_TIMESTAMP = /\[\d{4}-\d\d-\d\dT[\d:.]+Z\]\s*/g;
const CAPTURE = { theme: 'light', width: 720, motion: 'reduced', allowConsoleErrors: false };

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
    if (!['--only', '--concurrency', '--timeout', '--base-url', '--out'].includes(flag)) {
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
    if (flag === '--base-url') options.baseUrl = normalizeBaseUrl(value);
    if (flag === '--out') options.out = value;
  }
  if (options.updateBaseline && options.only) {
    throw new Error('--update-baseline needs a full run; drop --only.');
  }
  return options;
}

export function selectPreviews(listed, only) {
  if (listed.length === 0) throw new Error('The catalog listed no previews.');
  if (!only) return listed;
  const byId = new Map(listed.map((preview) => [preview.id, preview]));
  const unknown = only.filter((id) => !byId.has(id));
  if (unknown.length > 0) throw new Error(`Unknown preview id: ${unknown.join(', ')}.`);
  return only.map((id) => byId.get(id));
}

// One line per preview, stable across runs: logger timestamps change every run.
export function summarizeError(message) {
  const line = String(message ?? '')
    .split('\n')[0]
    .replace(ANSI_PATTERN, '')
    .replace(LOGGER_TIMESTAMP, '')
    .trim();
  return line.length > MAX_ERROR_LENGTH ? `${line.slice(0, MAX_ERROR_LENGTH - 1)}…` : line;
}

// `load` resolves { consoleErrors, error? } and never throws. A preview that
// logged an error fails at once; one that failed silently (a cold Vite
// optimizer reload, a slow first compile) gets one more attempt.
export async function checkPreviews(previews, load, { concurrency, onResult } = {}) {
  const results = new Array(previews.length);
  let next = 0;
  const worker = async () => {
    while (next < previews.length) {
      const index = next;
      next += 1;
      const preview = previews[index];
      const started = Date.now();
      let attempts = 0;
      let outcome;
      do {
        attempts += 1;
        outcome = await load(preview);
      } while (attempts < 2 && outcome.error && outcome.consoleErrors.length === 0);
      const ok = !outcome.error && outcome.consoleErrors.length === 0;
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

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function formatPreviewReport(results, baseline) {
  const known = (result) => Object.prototype.hasOwnProperty.call(baseline, result.id);
  const failed = results.filter((result) => !result.ok && !known(result));
  const stale = results.filter((result) => result.ok && known(result)).map((result) => result.id);
  const lines = [];
  if (failed.length > 0) {
    lines.push(
      `${failed.length} of ${plural(results.length, 'preview')} failed to load cleanly:`,
      ...failed.map((result) => `  ${result.id} (state ${result.state}): ${result.firstError}`),
      `Reproduce one with: pnpm sandbox:previews --only ${failed[0].id}`,
    );
  }
  if (stale.length > 0) {
    lines.push(
      `These previews now load cleanly; remove them from ${BASELINE_PATH}: ${stale.join(', ')}`,
      'Or rewrite it with: pnpm sandbox:previews --update-baseline',
    );
  }
  if (lines.length > 0) return { ok: false, message: lines.join('\n') };

  const notes = [];
  const knownCount = results.filter((result) => !result.ok).length;
  if (knownCount > 0) notes.push(`${plural(knownCount, 'known failure')} in ${BASELINE_PATH}`);
  const retried = results.filter((result) => result.attempts > 1).map((result) => result.id);
  if (retried.length > 0) notes.push(`retried: ${retried.join(', ')}`);
  const suffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
  return {
    ok: true,
    message: `All ${plural(results.length, 'preview')} loaded without new console errors${suffix}.`,
  };
}

// Every preview is a full page load of the same ~3,000 dev modules, and Vite
// marks each one no-cache, so each load revalidated all of them. The run's
// dev server does not watch files, so a module cannot change: let the browser
// cache everything but the HTML documents.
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

async function listCatalogPreviews(context, baseUrl, timeout) {
  const page = await context.newPage();
  try {
    await page.goto(new URL('sandbox', baseUrl).href, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForFunction(() => Boolean(window.__INTENT_PREVIEW__), undefined, { timeout });
    return await page.evaluate(async () => {
      const api = window.__INTENT_PREVIEW__;
      return Promise.all(api.list().map(async (id) => ({ id, state: await api.defaultState(id) })));
    });
  } finally {
    await page.close();
  }
}

async function loadPreviewPage(context, baseUrl, preview, timeout, activeWatches) {
  const watch = createPageWatch();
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
          // A dev-server failure hits every page in flight; each retries once.
          onReadinessFailure: (failure) => {
            for (const watch of activeWatches) watch.readiness.record(failure);
          },
        });
    const baseUrl = options.baseUrl ?? server.baseUrl;
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, channel: 'chromium' });
    const context = await browser.newContext({
      viewport: { width: CAPTURE.width, height: 900 },
      deviceScaleFactor: 1,
    });
    const previews = selectPreviews(
      await listCatalogPreviews(context, baseUrl, options.timeout),
      options.only,
    );
    console.log(`Checking ${previews.length} previews with ${options.concurrency} pages…`);
    const results = await checkPreviews(
      previews,
      (preview) => loadPreviewPage(context, baseUrl, preview, options.timeout, activeWatches),
      {
        concurrency: options.concurrency,
        onResult: (result) => {
          if (result.ok) return;
          const known = Object.prototype.hasOwnProperty.call(baseline, result.id);
          console.log(`${known ? '· known' : '✗'} ${result.id}: ${result.firstError}`);
        },
      },
    );
    return { results, seconds: Number(((Date.now() - started) / 1000).toFixed(1)) };
  } finally {
    process.removeListener('SIGINT', handleInterrupt);
    await cleanup();
  }
}

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function readBaseline() {
  return JSON.parse(await readFile(path.join(scriptRoot, BASELINE_PATH), 'utf8'));
}

async function main(argv) {
  const options = parsePreviewCheckArgs(argv);
  const baseline = await readBaseline();
  const { results, seconds } = await runPreviewCheck(
    options,
    options.updateBaseline ? {} : baseline,
  );
  const outPath = path.resolve(options.out);
  await mkdir(path.dirname(outPath), { recursive: true });
  const writeReport = (verdict) =>
    writeFile(
      outPath,
      `${JSON.stringify({ ...verdict, seconds, concurrency: options.concurrency, results }, null, 2)}\n`,
    );
  if (options.updateBaseline) {
    const next = baselineFromResults(results);
    await writeReport({ ok: true, message: 'Baseline updated.' });
    await writeFile(path.join(scriptRoot, BASELINE_PATH), `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Wrote ${plural(Object.keys(next).length, 'known failure')} to ${BASELINE_PATH}.`);
    return;
  }
  const verdict = formatPreviewReport(results, baseline);
  await writeReport(verdict);
  console.log(`${verdict.message}\n${seconds} s; report: ${options.out}`);
  if (!verdict.ok) process.exitCode = 1;
}

const directRun =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (directRun) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`sandbox:previews: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
