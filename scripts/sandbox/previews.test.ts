// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import {
  SandboxStartupError,
  baselineFromResults,
  checkPreviews,
  executePreviewCheck,
  externalHostRules,
  formatPreviewReport,
  formatStartupFailure,
  isExternalResourceFailure,
  isExternalUrl,
  loadSandboxCatalog,
  parsePreviewCheckArgs,
  previewModuleUrls,
  retryOnReoptimize,
  runOnSettledServer,
  selectPreviewIds,
  skipOtherPreviews,
  summarizeError,
  waitForSandboxStartup,
} from './previews.mjs';

type Attempt = { consoleErrors: string[]; error?: Error };

function loaderFrom(script: Record<string, Attempt[]>) {
  const calls: string[] = [];
  const load = vi.fn(async ({ id }: { id: string }) => {
    calls.push(id);
    const next = script[id]?.shift();
    return next ?? { consoleErrors: [] };
  });
  return { load, calls };
}

describe('preview check arguments', () => {
  it('applies defaults', () => {
    expect(parsePreviewCheckArgs([])).toEqual({
      only: undefined,
      concurrency: 4,
      timeout: 60_000,
      startupTimeout: 180_000,
      baseUrl: undefined,
      out: '.demo-artifacts/sandbox/previews.json',
      updateBaseline: false,
    });
  });

  it('parses overrides and drops the pnpm separator', () => {
    expect(
      parsePreviewCheckArgs([
        '--',
        '--only',
        'sidebar-tabs, changes-summary',
        '--concurrency',
        '2',
        '--timeout',
        '5000',
        '--startup-timeout',
        '90000',
        '--base-url',
        'http://127.0.0.1:5173',
        '--out',
        'report.json',
      ]),
    ).toEqual({
      only: ['sidebar-tabs', 'changes-summary'],
      concurrency: 2,
      timeout: 5000,
      startupTimeout: 90_000,
      baseUrl: 'http://127.0.0.1:5173/',
      out: 'report.json',
      updateBaseline: false,
    });
  });

  it('accepts --update-baseline only for a full run', () => {
    expect(parsePreviewCheckArgs(['--update-baseline']).updateBaseline).toBe(true);
    expect(() => parsePreviewCheckArgs(['--update-baseline', '--only', 'button'])).toThrow(
      '--update-baseline needs a full run; drop --only.',
    );
  });

  it.each([
    [['--concurrency', '0'], '--concurrency must be an integer from 1 to 16.'],
    [['--timeout', 'soon'], '--timeout must be an integer'],
    [['--startup-timeout', '0'], '--startup-timeout must be an integer'],
    [['--startup-timeout', 'soon'], '--startup-timeout must be an integer'],
    [['--only', ' , '], '--only needs at least one preview id.'],
    [['--only'], '--only requires a value.'],
    [['--state', 'x'], 'Unknown option: --state'],
    [['--out', 'a', '--out', 'b'], '--out may only be specified once.'],
  ])('rejects %j', (argv, message) => {
    expect(() => parsePreviewCheckArgs(argv)).toThrow(message);
  });
});

describe('preview selection', () => {
  const listed = ['button', 'sidebar-tabs'];

  it('keeps every listed preview without --only', () => {
    expect(selectPreviewIds(listed, undefined)).toEqual(listed);
  });

  it('narrows to --only ids', () => {
    expect(selectPreviewIds(listed, ['sidebar-tabs'])).toEqual(['sidebar-tabs']);
  });

  it('refuses an unknown --only id instead of passing vacuously', () => {
    expect(() => selectPreviewIds(listed, ['sidebar-tab'])).toThrow(
      'Unknown preview id: sidebar-tab.',
    );
  });

  it('refuses an empty catalog', () => {
    expect(() => selectPreviewIds([], undefined)).toThrow('The catalog listed no previews.');
  });
});

describe('preview check run', () => {
  const previews = [
    { id: 'button', state: 'default' },
    { id: 'sidebar-tabs', state: 'populated' },
    { id: 'changes-summary', state: 'default' },
  ];

  it('reports the first console error of a failing preview and keeps checking the rest', async () => {
    const redux = () => ({
      consoleErrors: ['console: Multiple Redux stores initialized', 'console: second'],
      error: new Error('Page reported console errors:\n...'),
    });
    const { load } = loaderFrom({ 'sidebar-tabs': [redux(), redux()] });
    const results = await checkPreviews(previews, load, { concurrency: 2 });
    expect(results.map((result: { id: string; ok: boolean }) => [result.id, result.ok])).toEqual([
      ['button', true],
      ['sidebar-tabs', false],
      ['changes-summary', true],
    ]);
    expect(results[1]).toMatchObject({
      attempts: 2,
      firstError: 'console: Multiple Redux stores initialized',
    });
  });

  it('fails a preview that logged console errors on both attempts even when it reached ready', async () => {
    const { load } = loaderFrom({
      button: [{ consoleErrors: ['page: boom'] }, { consoleErrors: ['page: boom'] }],
    });
    const [result] = await checkPreviews([previews[0]], load, { concurrency: 1 });
    expect(result).toMatchObject({ ok: false, attempts: 2, firstError: 'page: boom' });
  });

  it('passes a preview whose one failure does not repeat, and counts the retry', async () => {
    const { load, calls } = loaderFrom({
      button: [{ consoleErrors: ['console: Failed to load worker script'] }],
    });
    const [result] = await checkPreviews([previews[0]], load, { concurrency: 1 });
    expect(calls).toEqual(['button', 'button']);
    expect(result).toMatchObject({ ok: true, attempts: 2 });
  });

  it('reports the first error line when the retry fails too', async () => {
    const timeout = () => ({
      consoleErrors: [],
      error: new Error('Timed out after 30000ms\nmore'),
    });
    const { load } = loaderFrom({ button: [timeout(), timeout()] });
    const [result] = await checkPreviews([previews[0]], load, { concurrency: 1 });
    expect(result).toMatchObject({ ok: false, attempts: 2, firstError: 'Timed out after 30000ms' });
  });

  it('retries a dev-server failure even when the page logged errors, up to three attempts', async () => {
    const reoptimize = () => ({
      consoleErrors: [
        'console: Failed to load resource: the server responded with a status of 504',
      ],
      error: new Error('Sandbox readiness failed'),
      harness: true,
    });
    const { load, calls } = loaderFrom({ button: [reoptimize(), reoptimize()] });
    const [result] = await checkPreviews([previews[0]], load, { concurrency: 1 });
    expect(calls).toEqual(['button', 'button', 'button']);
    expect(result).toMatchObject({ ok: true, attempts: 3 });
  });

  it('fails a preview whose module could not be listed without loading a page', async () => {
    const { load, calls } = loaderFrom({});
    const [result] = await checkPreviews(
      [
        {
          id: 'broken',
          state: null,
          loadError: 'Preview “broken” default state “x” is not defined.',
        },
      ],
      load,
      { concurrency: 1 },
    );
    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      id: 'broken',
      ok: false,
      attempts: 0,
      firstError: 'import: Preview “broken” default state “x” is not defined.',
    });
  });

  it('never runs more loads at once than the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const load = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { consoleErrors: [] };
    };
    const many = Array.from({ length: 9 }, (_, index) => ({ id: `p${index}`, state: 'default' }));
    const results = await checkPreviews(many, load, { concurrency: 3 });
    expect(results).toHaveLength(9);
    expect(peak).toBe(3);
  });
});

describe('preview error summary', () => {
  it('keeps the first line, drops the logger timestamp and caps the length', () => {
    expect(
      summarizeError(
        `console: [2026-12-03T04:49:40.253Z] [ERROR] [MermaidRenderer] Failed: ${'x'.repeat(300)}\nstack`,
      ),
    ).toBe(`console: [ERROR] [MermaidRenderer] Failed: ${'x'.repeat(156)}…`);
    expect(summarizeError('page: boom')).toBe('page: boom');
    expect(summarizeError('console: at fetch (http://127.0.0.1:5190/src/a.ts:3:1)')).toBe(
      'console: at fetch (/src/a.ts:3:1)',
    );
    expect(summarizeError('console: \u001b[31m[ERROR] [Terminal] failed:\u001b[0m bridge')).toBe(
      'console: [ERROR] [Terminal] failed: bridge',
    );
  });
});

describe('preview check report', () => {
  const pass = (id: string, attempts = 1) => ({ id, state: 'default', ok: true, attempts });
  const fail = (id: string, firstError: string) => ({
    id,
    state: 'default',
    ok: false,
    attempts: 1,
    firstError,
  });

  it('names each new failing preview with its first error', () => {
    const report = formatPreviewReport(
      [pass('button'), fail('sidebar-tabs', 'console: Multiple Redux stores initialized')],
      {},
    );
    expect(report).toEqual({
      ok: false,
      message: [
        '1 of 2 previews failed to load cleanly:',
        '  sidebar-tabs (state default): console: Multiple Redux stores initialized',
        'Reproduce one with: pnpm sandbox:previews --only sidebar-tabs',
      ].join('\n'),
    });
  });

  it('tolerates failures recorded in the baseline', () => {
    expect(
      formatPreviewReport([pass('button', 2), fail('diagram-workbench', 'console: parse')], {
        'diagram-workbench': 'console: parse',
      }),
    ).toEqual({
      ok: true,
      message:
        'All 2 previews loaded without new console errors (1 known failure in scripts/sandbox/preview-load-baseline.json; retried: button).',
    });
  });

  it('asks to remove a baselined preview that now loads cleanly, without failing a flaky one', () => {
    expect(formatPreviewReport([pass('button')], { button: 'console: old' })).toEqual({
      ok: true,
      message: [
        'All 1 preview loaded without new console errors.',
        'These previews now load cleanly; remove them from scripts/sandbox/preview-load-baseline.json: button',
        'Or rewrite it with: pnpm sandbox:previews --update-baseline',
      ].join('\n'),
    });
  });

  it('fails a baselined preview whose first error changed', () => {
    expect(
      formatPreviewReport(
        [
          fail('diagram-workbench', 'console: parse'),
          fail('chat-scroll-fade', 'page: something new'),
        ],
        {
          'diagram-workbench': 'console: parse',
          'chat-scroll-fade': 'console: Multiple Redux stores initialized',
        },
      ),
    ).toEqual({
      ok: false,
      message: [
        '1 of 2 previews failed to load cleanly:',
        '  chat-scroll-fade (state default): page: something new',
        '    baseline: console: Multiple Redux stores initialized',
        'Reproduce one with: pnpm sandbox:previews --only chat-scroll-fade',
      ].join('\n'),
    });
  });

  it('ignores baseline entries a narrowed run did not load', () => {
    expect(formatPreviewReport([pass('button')], { 'sidebar-tabs': 'console: old' }).ok).toBe(true);
  });

  it('builds a sorted baseline from the failing previews', () => {
    expect(
      Object.entries(
        baselineFromResults([fail('zeta', 'console: z'), pass('button'), fail('alpha', 'page: a')]),
      ),
    ).toEqual([
      ['alpha', 'page: a'],
      ['zeta', 'console: z'],
    ]);
  });
});

describe('preview module warm-up selection', () => {
  const files = [
    'src/lib/components/ui/button/button.preview.svelte',
    'src/lib/components/ui/button-group/button-group.preview.svelte',
    'src/features/home/home.preview.ts',
  ];

  it('turns every preview file into its dev-server URL', () => {
    expect(previewModuleUrls(files)).toEqual([
      '/src/features/home/home.preview.ts',
      '/src/lib/components/ui/button-group/button-group.preview.svelte',
      '/src/lib/components/ui/button/button.preview.svelte',
    ]);
  });

  it('keeps only the --only previews, matching the whole id', () => {
    expect(previewModuleUrls(files, ['button'])).toEqual([
      '/src/lib/components/ui/button/button.preview.svelte',
    ]);
  });

  it('leaves the other previews out of a narrowed warm-up but nothing else', () => {
    const skip = skipOtherPreviews(previewModuleUrls(files, ['button']));
    expect(skip('/src/features/home/home.preview.ts')).toBe(true);
    expect(skip('/src/lib/components/ui/button/button.preview.svelte')).toBe(false);
    expect(skip('/src/lib/components/ui/button/button.svelte')).toBe(false);
  });
});

describe('work on a settled dev server', () => {
  // `reoptimizeDuring` lists the attempts (1-based) in which Vite bundles a
  // dependency found late, which reloads every open page.
  function fakeServer(reoptimizeDuring: number[] = []) {
    let dependencies = {};
    let attempt = 0;
    return {
      warm: vi.fn(async () => ({ passes: 1, modules: 10, seconds: 1 })),
      dependencies: () => dependencies,
      task: vi.fn(async () => {
        attempt += 1;
        if (!reoptimizeDuring.includes(attempt)) return `listed on attempt ${attempt}`;
        dependencies = {};
        throw new Error('page.evaluate: Execution context was destroyed');
      }),
    };
  }

  it('warms the server before the work and returns its result', async () => {
    const server = fakeServer();
    await expect(runOnSettledServer(server, server.task)).resolves.toBe('listed on attempt 1');
    expect(server.warm.mock.invocationCallOrder[0]).toBeLessThan(
      server.task.mock.invocationCallOrder[0],
    );
  });

  it('repeats work that a re-optimize interrupted instead of failing the run', async () => {
    const server = fakeServer([1]);
    await expect(runOnSettledServer(server, server.task)).resolves.toBe('listed on attempt 2');
    expect(server.warm).toHaveBeenCalledTimes(2);
  });

  it('repeats work that finished while the dependencies changed under it', async () => {
    let dependencies = {};
    const task = vi
      .fn()
      .mockImplementationOnce(async () => {
        dependencies = {};
        return 'mixed';
      })
      .mockResolvedValue('clean');
    const server = { warm: vi.fn(async () => undefined), dependencies: () => dependencies };
    await expect(runOnSettledServer(server, task)).resolves.toBe('clean');
  });

  it('reports an error that no re-optimize explains', async () => {
    const server = fakeServer();
    const task = vi.fn().mockRejectedValue(new Error('The catalog listed no previews.'));
    await expect(runOnSettledServer(server, task)).rejects.toThrow(
      'The catalog listed no previews.',
    );
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('stops with the cause when every attempt re-optimizes', async () => {
    const server = fakeServer([1, 2, 3, 4, 5, 6]);
    await expect(runOnSettledServer(server, server.task)).rejects.toThrow(
      /re-optimized dependencies during each of \d+ attempts/,
    );
  });
});

describe('preview load during a dependency re-optimize', () => {
  const preview = { id: 'button', state: 'default' };

  it('marks a load that failed while the dependencies changed as a dev-server failure', async () => {
    let dependencies = {};
    const load = retryOnReoptimize(
      async () => {
        dependencies = {};
        return { consoleErrors: [], error: new Error('Execution context was destroyed') };
      },
      () => dependencies,
    );
    await expect(load(preview)).resolves.toMatchObject({ harness: true });
  });

  it('leaves a failure on unchanged dependencies to the preview', async () => {
    const dependencies = {};
    const failure = { consoleErrors: ['page: boom'] };
    const load = retryOnReoptimize(
      async () => failure,
      () => dependencies,
    );
    await expect(load(preview)).resolves.toBe(failure);
  });

  it('keeps a clean load clean when the dependencies changed', async () => {
    let dependencies = {};
    const load = retryOnReoptimize(
      async () => {
        dependencies = {};
        return { consoleErrors: [] };
      },
      () => dependencies,
    );
    await expect(load(preview)).resolves.toEqual({ consoleErrors: [] });
  });
});

describe('external resources', () => {
  const origin = 'http://127.0.0.1:5190';

  it('treats other origins as external and the dev server, data and blob URLs as local', () => {
    expect(isExternalUrl('https://upload.wikimedia.org/logo.png', origin)).toBe(true);
    expect(isExternalUrl('http://127.0.0.1:5191/src/a.ts', origin)).toBe(true);
    expect(isExternalUrl(`${origin}/src/lib/a.ts`, origin)).toBe(false);
    expect(isExternalUrl(`ws://127.0.0.1:5190/`, origin)).toBe(false);
    expect(isExternalUrl('data:image/png;base64,AAAA', origin)).toBe(false);
    expect(isExternalUrl(`blob:${origin}/123`, origin)).toBe(false);
  });

  it('makes every host but the dev server unresolvable', () => {
    expect(externalHostRules('http://127.0.0.1:5190/')).toBe('MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
    expect(externalHostRules('https://daemon.localhost:8443/')).toBe(
      'MAP * ~NOTFOUND, EXCLUDE daemon.localhost',
    );
  });

  it('ignores only failed loads of external resources', () => {
    const failed = 'Failed to load resource: net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin';
    expect(
      isExternalResourceFailure({ text: failed, url: 'https://ray.run/logo.svg' }, origin),
    ).toBe(true);
    expect(isExternalResourceFailure({ text: failed, url: `${origin}/src/a.ts` }, origin)).toBe(
      false,
    );
    expect(
      isExternalResourceFailure(
        { text: 'Multiple Redux stores initialized', url: 'https://ray.run/logo.svg' },
        origin,
      ),
    ).toBe(false);
  });
});

function createMockStartupPage(overrides: Record<string, unknown> = {}) {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const emit = (event: string, payload: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
  };
  const page = {
    goto: vi.fn().mockResolvedValue(undefined),
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    }),
    ...overrides,
  };
  return { page, emit };
}

function mockRequest(
  url: string,
  { method = 'GET', resourceType = 'script', errorText = '' } = {},
) {
  return {
    url: () => url,
    method: () => method,
    resourceType: () => resourceType,
    failure: () => (errorText ? { errorText } : null),
  };
}

describe('sandbox startup diagnostics', () => {
  const baseUrl = 'http://127.0.0.1:5190/';

  it('captures console errors, failed requests, and pending requests sorted by duration on timeout', async () => {
    let clock = 10_000;
    const { page, emit } = createMockStartupPage({
      goto: vi.fn(async () => {
        clock += 500;
      }),
      waitForFunction: vi.fn(async () => {
        const finishedReq = mockRequest(`${baseUrl}src/main.ts`);
        emit('request', finishedReq);
        emit('requestfinished', finishedReq);

        const externalFailedReq = mockRequest('https://cdn.example.com/logo.png', {
          errorText: 'net::ERR_NAME_NOT_RESOLVED',
        });
        emit('request', externalFailedReq);
        emit('requestfailed', externalFailedReq);

        const localFailedReq = mockRequest(`${baseUrl}src/broken.ts`, {
          errorText: 'net::ERR_CONNECTION_RESET',
        });
        emit('request', localFailedReq);
        emit('requestfailed', localFailedReq);

        const httpErrorReq = mockRequest(`${baseUrl}src/server-500.svelte`);
        emit('request', httpErrorReq);
        emit('response', {
          url: () => `${baseUrl}src/server-500.svelte`,
          status: () => 500,
          statusText: () => 'Internal Server Error',
          request: () => httpErrorReq,
        });
        emit('requestfinished', httpErrorReq);

        const slowReq = mockRequest(`${baseUrl}src/SlowModule.svelte`, { resourceType: 'script' });
        emit('request', slowReq);
        clock += 4_000;
        const newerReq = mockRequest(`${baseUrl}src/NewerModule.svelte`, {
          resourceType: 'script',
        });
        emit('request', newerReq);
        clock += 1_500;

        emit('console', {
          type: () => 'error',
          text: () => 'Failed to load resource: net::ERR_NAME_NOT_RESOLVED',
          location: () => ({ url: 'https://cdn.example.com/logo.png' }),
        });
        emit('console', {
          type: () => 'error',
          text: () => 'SyntaxError: Unexpected token',
          location: () => ({ url: `${baseUrl}src/broken.ts` }),
        });

        throw new Error('page.waitForFunction: Timeout 180000ms exceeded.');
      }),
    });

    let caught: unknown;
    try {
      await waitForSandboxStartup(page, baseUrl, { timeout: 180_000, now: () => clock });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SandboxStartupError);
    const startupError = caught as Error & { startup: Record<string, unknown> };
    expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), undefined, {
      timeout: 179_500,
    });
    expect(startupError.startup).toMatchObject({
      stage: 'wait-for-preview-api',
      url: `${baseUrl}sandbox`,
      timeoutMs: 180_000,
      elapsedMs: 6_000,
      consoleErrors: ['SyntaxError: Unexpected token'],
      pageErrors: [],
      failedRequests: [
        {
          method: 'GET',
          url: `${baseUrl}src/broken.ts`,
          errorText: 'net::ERR_CONNECTION_RESET',
        },
        {
          method: 'GET',
          url: `${baseUrl}src/server-500.svelte`,
          status: 500,
          statusText: 'Internal Server Error',
        },
      ],
      pendingRequests: [
        {
          method: 'GET',
          url: `${baseUrl}src/SlowModule.svelte`,
          resourceType: 'script',
          elapsedMs: 5_500,
        },
        {
          method: 'GET',
          url: `${baseUrl}src/NewerModule.svelte`,
          resourceType: 'script',
          elapsedMs: 1_500,
        },
      ],
    });
    expect(startupError.message).toContain('Console errors (1):');
    expect(startupError.message).toContain('SyntaxError: Unexpected token');
    expect(startupError.message).toContain('Failed requests (2):');
    expect(startupError.message).toContain('500 Internal Server Error');
    expect(startupError.message).toContain('Pending requests (2):');
    expect(startupError.message).toContain('src/SlowModule.svelte (script, 5.5s)');
  });

  it('fails fast on an uncaught page error during startup and preserves diagnostics', async () => {
    let clock = 5_000;
    const { page, emit } = createMockStartupPage({
      waitForFunction: vi.fn(() => {
        emit('request', mockRequest(`${baseUrl}src/app.ts`));
        clock += 250;
        emit('pageerror', new Error("ReferenceError: 'missing' is not defined"));
        return new Promise(() => {});
      }),
    });

    let caught: unknown;
    try {
      await waitForSandboxStartup(page, baseUrl, { timeout: 180_000, now: () => clock });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SandboxStartupError);
    const startupError = caught as Error & { startup: Record<string, unknown> };
    expect(startupError.startup).toMatchObject({
      stage: 'wait-for-preview-api',
      pageErrors: ["ReferenceError: 'missing' is not defined"],
      readinessFailures: [{ kind: 'page-error' }],
      pendingRequests: [
        { method: 'GET', url: `${baseUrl}src/app.ts`, resourceType: 'script', elapsedMs: 250 },
      ],
    });
    expect(startupError.message).toContain('Page errors (1):');
    expect(startupError.message).toContain("ReferenceError: 'missing' is not defined");
  });

  it('retries initial catalog startup on a fresh context after 504 Outdated Optimize Dep', async () => {
    const first = createMockStartupPage({
      waitForFunction: vi.fn(() => {
        first.emit('response', {
          url: () => `${baseUrl}node_modules/.vite-harness/sandbox/deps/svelte.js`,
          status: () => 504,
          statusText: () => 'Outdated Optimize Dep',
          request: () => mockRequest(`${baseUrl}node_modules/.vite-harness/sandbox/deps/svelte.js`),
        });
        return new Promise(() => {});
      }),
    });
    const second = createMockStartupPage({
      evaluate: vi
        .fn()
        .mockResolvedValueOnce(['button'])
        .mockResolvedValueOnce([{ id: 'button', state: 'default' }]),
    });
    const firstContext = { newPage: vi.fn().mockResolvedValue(first.page), close: vi.fn() };
    const secondContext = { newPage: vi.fn().mockResolvedValue(second.page), close: vi.fn() };
    const newContext = vi
      .fn()
      .mockResolvedValueOnce(firstContext)
      .mockResolvedValueOnce(secondContext);

    const previews = await loadSandboxCatalog(newContext, baseUrl, {
      startupTimeout: 180_000,
      activeWatches: new Set(),
    });

    expect(newContext).toHaveBeenCalledTimes(2);
    expect(firstContext.close).toHaveBeenCalledTimes(1);
    expect(secondContext.close).toHaveBeenCalledTimes(1);
    expect(second.page.goto).toHaveBeenCalledWith(`${baseUrl}sandbox`, {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    });
    expect(previews).toEqual([{ id: 'button', state: 'default' }]);
  });

  it('formats empty diagnostics clearly and caps long diagnostic lists', () => {
    const empty = formatStartupFailure({
      stage: 'wait-for-preview-api',
      url: `${baseUrl}sandbox`,
      timeoutMs: 180_000,
      elapsedMs: 180_000,
      error: 'page.waitForFunction: Timeout 180000ms exceeded.',
      readinessFailures: [],
      pageErrors: [],
      consoleErrors: [],
      failedRequests: [],
      pendingRequests: [],
    });
    expect(empty).toContain(
      'No console errors, page errors, failed requests, or pending requests were observed.',
    );

    const manyPending = Array.from({ length: 23 }, (_, index) => ({
      method: 'GET',
      url: `${baseUrl}src/mod-${index}.svelte`,
      resourceType: 'script',
      elapsedMs: 1_000,
    }));
    const capped = formatStartupFailure({
      stage: 'wait-for-preview-api',
      url: `${baseUrl}sandbox`,
      timeoutMs: 180_000,
      elapsedMs: 180_000,
      error: 'Timeout',
      readinessFailures: [],
      pageErrors: [],
      consoleErrors: [],
      failedRequests: [],
      pendingRequests: manyPending,
    });
    expect(capped).toContain('Pending requests (23):');
    expect(capped).toContain('... and 3 more');
  });
});

describe('startup failure report artifact', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('writes startup timeout diagnostics to the JSON report and stderr', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sandbox-previews-test-'));
    tempDirs.push(dir);
    const out = path.join(dir, 'nested', 'previews.json');
    const startup = {
      stage: 'wait-for-preview-api',
      url: 'http://127.0.0.1:5190/sandbox',
      timeoutMs: 5_000,
      elapsedMs: 5_012,
      attempts: 1,
      error: 'page.waitForFunction: Timeout 5000ms exceeded.',
      readinessFailures: [],
      pageErrors: ['TypeError: boom'],
      consoleErrors: ['Failed to compile'],
      failedRequests: [
        { method: 'GET', url: 'http://127.0.0.1:5190/src/bad.ts', status: 500, statusText: 'Err' },
      ],
      pendingRequests: [
        {
          method: 'GET',
          url: 'http://127.0.0.1:5190/src/Slow.svelte',
          resourceType: 'script',
          elapsedMs: 4_800,
        },
      ],
    };
    const startupError = new SandboxStartupError(startup);
    startupError.seconds = 5.1;
    startupError.warmUps = [{ passes: 1, modules: 100, seconds: 2.3 }];

    const logError = vi.fn();
    const ok = await executePreviewCheck(
      ['--out', out, '--timeout', '1000', '--startup-timeout', '5000'],
      {
        loadBaseline: async () => ({}),
        runCheck: async () => {
          throw startupError;
        },
        log: vi.fn(),
        logError,
      },
    );

    expect(ok).toBe(false);
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('Page errors (1):'));
    expect(logError).toHaveBeenCalledWith(expect.stringContaining(`report: ${out}`));

    const report = JSON.parse(await readFile(out, 'utf8'));
    expect(report).toMatchObject({
      ok: false,
      phase: 'startup',
      seconds: 5.1,
      concurrency: 4,
      timeout: 1000,
      startupTimeout: 5000,
      warmUps: [{ passes: 1, modules: 100, seconds: 2.3 }],
      results: [],
      startup,
    });
    expect(report.message).toContain('Pending requests (1):');
  });

  it('writes a startup failure report even when the run fails before opening a page', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sandbox-previews-test-'));
    tempDirs.push(dir);
    const out = path.join(dir, 'previews.json');
    const logError = vi.fn();

    const ok = await executePreviewCheck(['--out', out], {
      loadBaseline: async () => ({}),
      runCheck: async () => {
        throw new Error('Failed to launch Chromium');
      },
      log: vi.fn(),
      logError,
    });

    expect(ok).toBe(false);
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('Failed to launch Chromium'));
    const report = JSON.parse(await readFile(out, 'utf8'));
    expect(report).toMatchObject({
      ok: false,
      phase: 'startup',
      message: 'Failed to launch Chromium',
      results: [],
    });
  });
});
