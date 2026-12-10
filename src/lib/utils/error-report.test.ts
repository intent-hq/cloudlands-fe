// @verify-changed-triggers: src/**/*.{ts,svelte}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorReportFields } from './error-report';

const invoke = vi.fn();
const writeText = vi.fn();
vi.mock('$lib/electron-bridge', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/clipboard', () => ({
  writeTextToClipboard: (text: string) => writeText(text),
}));

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HELPER = 'lib/utils/error-report.ts';

/** Error copy paths that must build their text with the helper. */
const ERROR_COPY_PATHS = [
  'lib/components/ErrorBoundary.svelte',
  'lib/components/patterns/notify/NotifyErrorToast.svelte',
  'lib/components/error/EnhancedErrorBoundary.svelte',
  'lib/utils/error-toast.ts',
  'routes/(app)/+error.svelte',
];

/** Copy a report with main answering `build`, and return the copied text. */
async function copiedReport(fields: ErrorReportFields, build: unknown): Promise<string> {
  vi.resetModules();
  invoke.mockReset().mockResolvedValue(build);
  writeText.mockReset();
  const { copyErrorReport } = await import('./error-report');
  await copyErrorReport(fields);
  expect(writeText).toHaveBeenCalledTimes(1);
  return writeText.mock.calls[0][0] as string;
}

function rendererSources(): string[] {
  return (fs.readdirSync(SRC_ROOT, { recursive: true }) as string[])
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.(ts|svelte)$/.test(file))
    .filter((file) => !/\.(test|spec)\.ts$|\.d\.ts$/.test(file))
    .filter((file) => !/(^|\/)(main|preload|__tests__)\//.test(file));
}

describe('copyErrorReport', () => {
  it('starts with the app version and build commit', async () => {
    const text = await copiedReport(
      { message: 'boom', stack: 'TypeError: boom\n    at x (app.js:1:2)' },
      { version: '2.406.0', commit: '23c8f3aa1' },
    );
    expect(text.split('\n')[0]).toBe('Intent v2.406.0 (23c8f3aa1)');
    expect(text).toContain('Error: boom');
    expect(text).toContain('at x (app.js:1:2)');
  });

  it('keeps the bundled version when main cannot report the build', async () => {
    const text = await copiedReport({ message: 'boom' }, undefined);
    expect(text.split('\n')[0]).toBe(`Intent v${__APP_VERSION__} (commit unknown)`);
    expect(text).not.toContain('Stack Trace');
  });

  it('labels free-form details separately from a stack', async () => {
    const text = await copiedReport(
      { message: 'boom', details: 'custom context' },
      { version: '1.0.0', commit: 'abc' },
    );
    expect(text.split('\n')[0]).toBe('Intent v1.0.0 (abc)');
    expect(text).toContain('Details:\ncustom context');
  });

  it('includes the optional title, id and time', async () => {
    const text = await copiedReport(
      { title: 'Save failed', message: 'disk full', id: 'err-1', time: 'now' },
      { version: '1.0.0', commit: 'abc' },
    );
    expect(text).toContain('Error: Save failed: disk full');
    expect(text).toContain('ID: err-1');
    expect(text).toContain('Time: now');
  });
});

describe('loadBuildInfo', () => {
  beforeEach(() => invoke.mockReset());

  async function loadBuildInfoModule() {
    vi.resetModules();
    return import('./build-info');
  }

  it('reads the version and commit from the main process once', async () => {
    invoke.mockResolvedValue({ version: '2.406.0', commit: '23c8f3aa1' });
    const { loadBuildInfo, currentBuildInfo } = await loadBuildInfoModule();
    expect(currentBuildInfo()).toEqual({ version: __APP_VERSION__, commit: null });
    await expect(loadBuildInfo()).resolves.toEqual({ version: '2.406.0', commit: '23c8f3aa1' });
    await loadBuildInfo();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(currentBuildInfo()).toEqual({ version: '2.406.0', commit: '23c8f3aa1' });
  });

  it('falls back to the bundled version and retries when main cannot answer', async () => {
    invoke.mockRejectedValueOnce(new Error('no bridge')).mockResolvedValueOnce(undefined);
    const { loadBuildInfo } = await loadBuildInfoModule();
    await expect(loadBuildInfo()).resolves.toEqual({ version: __APP_VERSION__, commit: null });
    await expect(loadBuildInfo()).resolves.toEqual({ version: __APP_VERSION__, commit: null });
    invoke.mockResolvedValueOnce({ version: '2.406.0', commit: '' });
    await expect(loadBuildInfo()).resolves.toEqual({ version: '2.406.0', commit: null });
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});

describe('errorReporter', () => {
  it('names the build in the debug-agent prompt', async () => {
    const { errorReporter } = await import('./error-reporter');
    const report = errorReporter.generateReport(
      {
        id: 'err-1',
        type: 'error',
        title: 'Save failed',
        message: 'disk full',
        timestamp: new Date(0),
        recoverable: false,
      } as Parameters<typeof errorReporter.generateReport>[0],
      { build: { version: '2.406.0', commit: '23c8f3aa1' } },
    );
    expect(report.agentPrompt).toContain('Intent v2.406.0 (23c8f3aa1)');
    expect(report.markdown).toContain('Intent v2.406.0 (23c8f3aa1)');
  });
});

describe('error copy paths', () => {
  it('only the helper writes a stack trace to the clipboard', () => {
    const offenders = rendererSources().filter((file) => {
      if (file === HELPER) return false;
      const source = fs.readFileSync(path.join(SRC_ROOT, file), 'utf8');
      const writesClipboard = /\bwriteText(ToClipboard)?\s*\(/.test(source);
      const mentionsStack = /\.stack\b|Stack Trace|\berrStack\b/.test(source);
      const copiesErrorValue =
        /\bwriteText(?:ToClipboard)?\s*\(\s*[\w.?]*(?:stack|details|error|report)/i.test(source);
      return (writesClipboard && mentionsStack) || copiesErrorValue;
    });
    expect(offenders).toEqual([]);
  });

  it.each(ERROR_COPY_PATHS)('%s builds its report with the helper', (file) => {
    const source = fs.readFileSync(path.join(SRC_ROOT, file), 'utf8');
    expect(source).toMatch(/from '\$lib\/utils\/error-report'/);
    expect(source).toMatch(/\b(?:copyErrorReport|formatBuildLine)\(/);
  });
});
