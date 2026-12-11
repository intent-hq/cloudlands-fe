// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import {
  baselineFromResults,
  checkPreviews,
  externalHostRules,
  formatPreviewReport,
  isExternalResourceFailure,
  isExternalUrl,
  parsePreviewCheckArgs,
  previewModuleUrls,
  retryOnReoptimize,
  runOnSettledServer,
  selectPreviewIds,
  skipOtherPreviews,
  summarizeError,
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
        '--base-url',
        'http://127.0.0.1:5173',
        '--out',
        'report.json',
      ]),
    ).toEqual({
      only: ['sidebar-tabs', 'changes-summary'],
      concurrency: 2,
      timeout: 5000,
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
