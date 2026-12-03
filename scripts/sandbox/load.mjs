#!/usr/bin/env node
// Cold-load budget for a running app/stack sandbox. The client tunnel adds a
// long round trip to each of the ~3,000+ unbundled dev modules, so a page that
// mounts in seconds on the daemon host can sit on the splash for minutes in the
// embedded browser. This loads the sandbox in headless Chromium with an
// emulated link (cache off) and fails when the app has not mounted in budget.
//
//   pnpm sandbox:load --url http://127.0.0.1:<DEV_PORT>/ [--latency 200]
//     [--mbps 20] [--budget 180] [--out .demo-artifacts/sandbox/load.json]
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptArgs } from '../script-args.mjs';

const DEFAULTS = {
  latencyMs: 200,
  mbps: 20,
  budgetSeconds: 180,
  out: '.demo-artifacts/sandbox/load.json',
};
const NUMERIC_FLAGS = {
  '--latency': ['latencyMs', 'non-negative'],
  '--mbps': ['mbps', 'positive'],
  '--budget': ['budgetSeconds', 'positive'],
};

export function parseLoadArgs(argv) {
  const args = scriptArgs(argv);
  const options = { url: undefined, ...DEFAULTS };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === '--url' || flag === '--out') {
      if (!value) throw new Error(`${flag} needs a value.`);
      options[flag.slice(2)] = value;
      index += 1;
    } else if (flag in NUMERIC_FLAGS) {
      const [key, kind] = NUMERIC_FLAGS[flag];
      const number = Number(value);
      const valid = Number.isFinite(number) && (kind === 'positive' ? number > 0 : number >= 0);
      if (!valid) throw new Error(`${flag} must be a ${kind} number.`);
      options[key] = number;
      index += 1;
    } else {
      throw new Error(`Unknown argument ${flag}.`);
    }
  }
  if (!options.url) throw new Error('--url is required (the sandbox URL on the daemon host).');
  return options;
}

export function loadVerdict(result, { latencyMs, mbps, budgetSeconds }) {
  const link = `${latencyMs} ms, ${mbps} Mbit/s`;
  const volume = `${result.requests} requests, ${(result.wireBytes / 1e6).toFixed(1)} MB`;
  const seconds = Number(result.seconds.toFixed(1));
  if (result.failures.length > 0) {
    return {
      ok: false,
      message: `App load failed over a ${link} link (${volume}):\n${result.failures.join('\n')}`,
    };
  }
  if (!result.mounted) {
    return {
      ok: false,
      message: `App was still on the splash after ${seconds} s over a ${link} link (${volume} loaded).`,
    };
  }
  if (seconds > budgetSeconds) {
    return {
      ok: false,
      message: `App mounted in ${seconds} s, over the ${budgetSeconds} s budget, on a ${link} link (${volume}).`,
    };
  }
  return { ok: true, message: `App mounted in ${seconds} s on a ${link} link (${volume}).` };
}

async function measureColdLoad({ url, latencyMs, mbps, budgetSeconds }) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'chromium' });
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    const bytesPerSecond = (mbps * 1e6) / 8;
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: latencyMs,
      downloadThroughput: bytesPerSecond,
      uploadThroughput: bytesPerSecond,
    });
    let requests = 0;
    let wireBytes = 0;
    const failures = [];
    cdp.on('Network.loadingFinished', (event) => {
      requests += 1;
      wireBytes += event.encodedDataLength;
    });
    page.on('response', (response) => {
      if (response.status() >= 500) {
        failures.push(`${response.status()} ${response.statusText()} ${response.url()}`);
      }
    });
    page.on('pageerror', (error) => failures.push(`page error: ${error.message}`));

    const started = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: budgetSeconds * 1000 });
    const remaining = Math.max(1, budgetSeconds * 1000 - (Date.now() - started));
    const mounted = await page
      .waitForFunction(() => !document.getElementById('splash'), null, {
        timeout: remaining,
        polling: 500,
      })
      .then(() => true)
      .catch(() => false);
    return { mounted, seconds: (Date.now() - started) / 1000, requests, wireBytes, failures };
  } finally {
    await browser.close();
  }
}

async function main(argv) {
  const options = parseLoadArgs(argv);
  const result = await measureColdLoad(options);
  const verdict = loadVerdict(result, options);
  const outPath = path.resolve(options.out);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify({ ...options, ...result, ...verdict }, null, 2)}\n`);
  console.log(`${verdict.message}\n${options.out}`);
  if (!verdict.ok) process.exitCode = 1;
}

const directRun =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (directRun) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`sandbox:load: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
