// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import {
  baselineFromResults,
  checkPreviews,
  formatPreviewReport,
  parsePreviewCheckArgs,
  selectPreviews,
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
      timeout: 30_000,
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
  const listed = [
    { id: 'button', state: 'default' },
    { id: 'sidebar-tabs', state: 'populated' },
  ];

  it('keeps every listed preview without --only', () => {
    expect(selectPreviews(listed, undefined)).toEqual(listed);
  });

  it('narrows to --only ids', () => {
    expect(selectPreviews(listed, ['sidebar-tabs'])).toEqual([listed[1]]);
  });

  it('refuses an unknown --only id instead of passing vacuously', () => {
    expect(() => selectPreviews(listed, ['sidebar-tab'])).toThrow(
      'Unknown preview id: sidebar-tab.',
    );
  });

  it('refuses an empty catalog', () => {
    expect(() => selectPreviews([], undefined)).toThrow('The catalog listed no previews.');
  });
});

describe('preview check run', () => {
  const previews = [
    { id: 'button', state: 'default' },
    { id: 'sidebar-tabs', state: 'populated' },
    { id: 'changes-summary', state: 'default' },
  ];

  it('reports the first console error of a failing preview and keeps checking the rest', async () => {
    const { load } = loaderFrom({
      'sidebar-tabs': [
        {
          consoleErrors: ['console: Multiple Redux stores initialized', 'console: second'],
          error: new Error('Page reported console errors:\n...'),
        },
      ],
    });
    const results = await checkPreviews(previews, load, { concurrency: 2 });
    expect(results.map((result: { id: string; ok: boolean }) => [result.id, result.ok])).toEqual([
      ['button', true],
      ['sidebar-tabs', false],
      ['changes-summary', true],
    ]);
    expect(results[1]).toMatchObject({
      attempts: 1,
      firstError: 'console: Multiple Redux stores initialized',
    });
  });

  it('fails a preview that logged console errors even when it reached ready', async () => {
    const { load } = loaderFrom({ button: [{ consoleErrors: ['page: boom'] }] });
    const [result] = await checkPreviews([previews[0]], load, { concurrency: 1 });
    expect(result).toMatchObject({ ok: false, attempts: 1, firstError: 'page: boom' });
  });

  it('retries once when a failure carried no console error', async () => {
    const { load, calls } = loaderFrom({
      button: [{ consoleErrors: [], error: new Error('Timed out after 30000ms\nmore') }],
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

  it('fails when a baselined preview now loads cleanly, so the baseline only shrinks', () => {
    expect(formatPreviewReport([pass('button')], { button: 'console: old' })).toEqual({
      ok: false,
      message: [
        'These previews now load cleanly; remove them from scripts/sandbox/preview-load-baseline.json: button',
        'Or rewrite it with: pnpm sandbox:previews --update-baseline',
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
