// @vitest-environment node
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const playwright = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('playwright', () => ({ chromium: { launch: playwright.launch } }));
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import {
  acquireSandboxEnvironment,
  buildSandboxUrl,
  classifyModuleResponse,
  classifyServerLog,
  crawlModuleGraph,
  createReadinessWatch,
  describeReadinessFailure,
  launchSandboxBrowser,
  parseSandboxArgs,
  runSandbox,
  sandboxBrowserLaunchOptions,
  sandboxProcessEnvironment,
  startSandboxServer,
  warmModuleGraph,
} from './runner.mjs';
import { VITE_HARNESS_CACHE_ROOT, viteHarnessCacheDir } from '../../test/vite-harness-cache.mjs';

beforeEach(() => vi.clearAllMocks());

function mockPage(overrides: Record<string, unknown> = {}) {
  const listeners = new Map<string, (payload: unknown) => void>();
  return {
    listeners,
    page: {
      goto: vi.fn(),
      waitForFunction: vi.fn(),
      evaluate: vi.fn().mockResolvedValueOnce(['default']).mockResolvedValue(null),
      locator: vi.fn(() => ({ waitFor: vi.fn() })),
      on: vi.fn((event: string, listener: (payload: unknown) => void) => {
        listeners.set(event, listener);
      }),
      viewportSize: vi.fn(() => ({ width: 720, height: 900 })),
      waitForTimeout: vi.fn(),
      ...overrides,
    },
  };
}

function mockBrowser(page: unknown) {
  const context = { newPage: vi.fn().mockResolvedValue(page) };
  return { newContext: vi.fn().mockResolvedValue(context), close: vi.fn() };
}

describe('sandbox runner arguments', () => {
  it('applies deterministic capture defaults', () => {
    expect(parseSandboxArgs(['button', '--state', 'loading'])).toEqual({
      scene: 'button',
      state: 'loading',
      theme: 'light',
      motion: 'reduced',
      width: 720,
      scale: 1,
      timeout: 30_000,
      allowConsoleErrors: false,
    });
  });

  it('parses all supported overrides', () => {
    expect(
      parseSandboxArgs([
        'button',
        '--state',
        'loading',
        '--theme',
        'system',
        '--width',
        '420',
        '--motion',
        'full',
        '--scale',
        '2',
        '--base-url',
        'http://127.0.0.1:5173',
        '--out',
        'capture.png',
        '--timeout',
        '5000',
        '--allow-console-errors',
      ]),
    ).toMatchObject({
      scene: 'button',
      state: 'loading',
      theme: 'system',
      width: 420,
      motion: 'full',
      scale: 2,
      baseUrl: 'http://127.0.0.1:5173/',
      out: 'capture.png',
      timeout: 5000,
      allowConsoleErrors: true,
    });
  });

  it.each([
    { args: [], message: /scene is required/ },
    { args: ['button'], message: /--state is required/ },
    { args: ['button', '--state', 'loading', '--width', '200'], message: /240 to 1600/ },
    { args: ['button', '--state', 'loading', '--scale', '3'], message: /1 to 2/ },
    { args: ['button', '--state', 'loading', '--theme', 'sepia'], message: /light, dark/ },
    { args: ['button', '--state', 'loading', '--wat'], message: /Unknown option/ },
  ])('rejects invalid input: $args', ({ args, message }) => {
    expect(() => parseSandboxArgs(args)).toThrow(message);
  });
});

describe('buildSandboxUrl', () => {
  it('builds the component-fit preview URL under a base path', () => {
    const options = parseSandboxArgs(['workspace card', '--state', 'wide', '--width', '720']);
    expect(buildSandboxUrl('http://localhost:5173/root', options)).toBe(
      'http://localhost:5173/root/sandbox/workspace%20card?state=wide&theme=light&width=720&motion=reduced&fit=component',
    );
  });

  it('asks for the target case only when the caller scopes the preview', () => {
    const options = { ...parseSandboxArgs(['diagram-workbench', '--state', 'mermaid-flow']) };
    const scoped = new URL(
      buildSandboxUrl('http://localhost:5173', { ...options, cases: 'target' }),
    );
    expect(scoped.searchParams.get('cases')).toBe('target');
    expect(
      new URL(buildSandboxUrl('http://localhost:5173', options)).searchParams.has('cases'),
    ).toBe(false);
  });
});

type FakeMetadata = { discovered: Record<string, never> };

// A module graph as URL → URLs imported in its code. `onTransform` runs for each
// transform so a test can re-optimize dependencies or fail a module mid-crawl.
// `watched` lists the files a plugin watches for a module: Vite keeps them in
// `importedModules` only. Vite does not analyze the imports of a CSS module.
function fakeViteServer(
  graph: Record<string, string[]>,
  onTransform: (
    url: string,
    server: ReturnType<typeof fakeViteServer>,
  ) => void | Promise<void> = () => {},
  watched: Record<string, string[]> = {},
) {
  const transformed: string[] = [];
  const cached = new Set<string>();
  const depsOptimizer = {
    metadata: { discovered: {} } as FakeMetadata,
    isOptimizedDepUrl: (url: string) => url.startsWith('/deps/'),
  };
  const server = {
    transformed,
    depsOptimizer,
    // What Vite does when it bundles a dependency found late: new metadata,
    // and every transformed module is dropped.
    reoptimize() {
      depsOptimizer.metadata = { discovered: {} };
      cached.clear();
    },
    waitForRequestsIdle: vi.fn(async () => {}),
    environments: {
      client: {
        depsOptimizer,
        transformRequest: async (url: string) => {
          if (cached.has(url)) return;
          const dependencies = depsOptimizer.metadata;
          await onTransform(url, server);
          if (depsOptimizer.metadata === dependencies) cached.add(url);
          transformed.push(url);
        },
        moduleGraph: {
          getModuleByUrl: async (url: string) => ({
            staticImportedUrls: url.endsWith('.css') ? undefined : new Set(graph[url] ?? []),
            importedModules: new Set(
              [...(graph[url] ?? []), ...(watched[url] ?? [])].map((imported) => ({
                url: imported,
              })),
            ),
          }),
        },
      },
    },
  };
  return server;
}

describe('module graph crawl', () => {
  it('transforms static and dynamic imports once each, through an import cycle', async () => {
    const server = fakeViteServer({
      '/src/a.preview.svelte': ['/src/shared.ts', '/src/lazy.svelte'],
      '/src/b.preview.svelte': ['/src/shared.ts'],
      '/src/shared.ts': ['/src/a.preview.svelte'],
    });
    const crawled = await crawlModuleGraph(server.environments.client, [
      '/src/a.preview.svelte',
      '/src/b.preview.svelte',
    ]);
    expect(crawled).toEqual({ modules: 4, analyzed: 4 });
    expect([...server.transformed].sort()).toEqual([
      '/src/a.preview.svelte',
      '/src/b.preview.svelte',
      '/src/lazy.svelte',
      '/src/shared.ts',
    ]);
  });

  it('never requests an optimized dependency, which would wait on the optimizer', async () => {
    const server = fakeViteServer({ '/src/a.ts': ['/deps/mermaid.js', '/src/b.ts'] });
    await crawlModuleGraph(server.environments.client, ['/src/a.ts']);
    expect(server.transformed).toEqual(['/src/a.ts', '/src/b.ts']);
  });

  it('leaves a module that fails to transform to its page and keeps crawling the rest', async () => {
    const server = fakeViteServer(
      { '/src/a.ts': ['/src/broken.svelte', '/src/b.ts'], '/src/broken.svelte': ['/src/c.ts'] },
      (url) => {
        if (url === '/src/broken.svelte') throw new Error('Unexpected token');
      },
    );
    await crawlModuleGraph(server.environments.client, ['/src/a.ts']);
    expect(server.transformed).toEqual(['/src/a.ts', '/src/b.ts']);
  });

  it('does not follow the files a plugin only watches for a module', async () => {
    const server = fakeViteServer({ '/src/a.svelte': ['/src/b.ts'] }, undefined, {
      '/src/a.svelte': ['/src/app.css', '/src/a.test.ts'],
    });
    await crawlModuleGraph(server.environments.client, ['/src/a.svelte']);
    expect(server.transformed).toEqual(['/src/a.svelte', '/src/b.ts']);
  });

  it('requests an imported asset or stylesheet the way the page does', async () => {
    const server = fakeViteServer({
      '/src/a.ts': [
        '/src/logo.svg?import',
        '/src/a.css',
        '/src/b.svelte?svelte&type=style&lang.css',
      ],
    });
    const crawled = await crawlModuleGraph(server.environments.client, ['/src/a.ts']);
    expect(server.transformed).toEqual([
      '/src/a.ts',
      '/src/logo.svg',
      '/src/a.css',
      '/src/b.svelte?svelte&type=style&lang.css',
    ]);
    expect(crawled).toEqual({ modules: 4, analyzed: 2 });
  });

  it('skips the subtrees the caller leaves out', async () => {
    const server = fakeViteServer({
      '/src/catalog.ts': ['/src/a.preview.svelte', '/src/b.preview.svelte'],
      '/src/b.preview.svelte': ['/src/only-b.ts'],
    });
    await crawlModuleGraph(server.environments.client, ['/src/catalog.ts'], {
      skip: (url: string) => url === '/src/b.preview.svelte',
    });
    expect(server.transformed).toEqual(['/src/catalog.ts', '/src/a.preview.svelte']);
  });
});

describe('module graph warm-up', () => {
  const graph = { '/src/a.ts': ['/src/b.ts'] };

  it('returns after one crawl when the dependency set does not change', async () => {
    const server = fakeViteServer(graph);
    await expect(warmModuleGraph(server, ['/src/a.ts'])).resolves.toMatchObject({
      passes: 1,
      modules: 2,
    });
    expect(server.waitForRequestsIdle).toHaveBeenCalled();
  });

  it('crawls again after a re-optimize dropped the transformed modules', async () => {
    let reoptimized = false;
    const server = fakeViteServer(graph, (url, self) => {
      if (url !== '/src/b.ts' || reoptimized) return;
      reoptimized = true;
      self.reoptimize();
    });
    await expect(warmModuleGraph(server, ['/src/a.ts'])).resolves.toMatchObject({ passes: 2 });
    // The second crawl transformed both modules again against the new dependencies.
    expect(server.transformed).toEqual(['/src/a.ts', '/src/b.ts', '/src/a.ts', '/src/b.ts']);
  });

  it('fails loudly when Vite stops reporting the imports it read', async () => {
    const server = fakeViteServer({});
    await expect(warmModuleGraph(server, ['/src/app.css'])).rejects.toThrow(
      /reported no imports for any module/,
    );
  });

  it('fails with the cause when every crawl re-optimizes instead of hanging', async () => {
    const server = fakeViteServer(graph, (url, self) => {
      if (url === '/src/b.ts') self.reoptimize();
    });
    await expect(warmModuleGraph(server, ['/src/a.ts'])).rejects.toThrow(
      /re-optimized dependencies during each of \d+ crawls/,
    );
  });

  it('fails when the server never finishes compiling', async () => {
    const server = fakeViteServer(graph, () => new Promise(() => {}));
    await expect(warmModuleGraph(server, ['/src/a.ts'], { timeoutMs: 20 })).rejects.toThrow(
      'did not finish compiling in 20ms',
    );
  });
});

describe('vite harness cache directories', () => {
  it('isolates each harness under node_modules/.vite-harness in the root', () => {
    const root = path.resolve('/repo/fe');
    expect(viteHarnessCacheDir('agent-avatar', { root })).toBe(
      path.join(root, VITE_HARNESS_CACHE_ROOT, 'agent-avatar'),
    );
    expect(viteHarnessCacheDir('agent-avatar', { root })).not.toBe(
      viteHarnessCacheDir('panel-open-mode', { root }),
    );
  });

  it('prefers an explicit override such as the legacy env knobs', () => {
    const root = path.resolve('/repo/fe');
    expect(viteHarnessCacheDir('agent-avatar', { root, override: '/tmp/avatar-cache' })).toBe(
      path.resolve('/tmp/avatar-cache'),
    );
    expect(viteHarnessCacheDir('agent-avatar', { root, override: '.cache/avatar' })).toBe(
      path.join(root, '.cache/avatar'),
    );
    expect(viteHarnessCacheDir('agent-avatar', { root, override: undefined })).toBe(
      path.join(root, VITE_HARNESS_CACHE_ROOT, 'agent-avatar'),
    );
  });

  it.each(['', '../escape', 'with space', 'bad/slash'])('rejects harness name %j', (name) => {
    expect(() => viteHarnessCacheDir(name)).toThrow(/harness name/);
  });
});

describe('sandboxProcessEnvironment', () => {
  it('exports nothing extra by default', () => {
    expect(sandboxProcessEnvironment({})).toEqual({});
    expect(sandboxProcessEnvironment({ SANDBOX_GOMAXPROCS: '' })).toEqual({});
  });

  it('passes SANDBOX_GOMAXPROCS through as GOMAXPROCS', () => {
    expect(sandboxProcessEnvironment({ SANDBOX_GOMAXPROCS: '2' })).toEqual({ GOMAXPROCS: '2' });
  });

  it.each(['0', '-1', 'two', '1.5'])('rejects SANDBOX_GOMAXPROCS=%s', (value) => {
    expect(() => sandboxProcessEnvironment({ SANDBOX_GOMAXPROCS: value })).toThrow(
      /positive integer/,
    );
  });
});

describe('readiness failure classification', () => {
  const moduleUrl = 'http://127.0.0.1:5173/node_modules/.vite-harness/sandbox/deps/svelte.js';

  it('flags 504 Outdated Optimize Dep responses with the offending module', () => {
    expect(
      classifyModuleResponse({ url: moduleUrl, status: 504, statusText: 'Outdated Optimize Dep' }),
    ).toEqual({ kind: 'outdated-optimize-dep', url: moduleUrl });
    expect(
      classifyModuleResponse({
        url: moduleUrl,
        status: 504,
        statusText: 'Optimize Deps Processing Error',
      }),
    ).toEqual({ kind: 'optimize-deps-processing-error', url: moduleUrl });
  });

  it.each([
    { status: 200, statusText: 'OK' },
    { status: 404, statusText: 'Not Found' },
    { status: 504, statusText: 'Outdated Request' },
    { status: 504, statusText: 'Gateway Timeout' },
  ])('ignores $status $statusText', (response) => {
    expect(classifyModuleResponse({ url: moduleUrl, ...response })).toBeNull();
  });

  it('flags esbuild dependency-scan failures in the server log without ANSI colour', () => {
    const message =
      '\u001b[31m  Failed to scan for dependencies from entries:\n  /repo/src/app.html\n\n  \u001b[39m✘ [ERROR] Expected ";" but found "x"';
    expect(classifyServerLog(message)).toEqual({
      kind: 'dependency-scan-failed',
      message:
        'Failed to scan for dependencies from entries:\n  /repo/src/app.html\n\n  ✘ [ERROR] Expected ";" but found "x"',
    });
  });

  it.each([
    {
      message: 'error while updating dependencies:\nError: Build failed with 1 error',
      kind: 'dependency-optimize-failed',
    },
    {
      message: 'panic: runtime error: invalid memory address\n\ngoroutine 1 [running]:',
      kind: 'esbuild-crashed',
    },
    { message: 'Error: The service was stopped', kind: 'esbuild-crashed' },
    { message: 'Error: spawn esbuild ENOSPC', kind: 'esbuild-crashed' },
  ])('flags $kind from the server log', ({ message, kind }) => {
    expect(classifyServerLog(message)).toEqual({ kind, message });
  });

  it.each(['Pre-transform error (src/x.ts): boom', 'ws error: ECONNRESET', ''])(
    'ignores unrelated log %j',
    (message) => {
      expect(classifyServerLog(message)).toBeNull();
    },
  );

  it('describes every failure kind with its module or message', () => {
    expect(describeReadinessFailure({ kind: 'outdated-optimize-dep', url: moduleUrl })).toMatch(
      new RegExp(`504 Outdated Optimize Dep for ${moduleUrl}`),
    );
    expect(
      describeReadinessFailure({ kind: 'dependency-scan-failed', message: 'scan boom' }),
    ).toMatch(/dependency scan failed:\nscan boom/);
    expect(
      describeReadinessFailure({ kind: 'dependency-optimize-failed', message: 'opt boom' }),
    ).toMatch(/optimizer failed:\nopt boom/);
    expect(describeReadinessFailure({ kind: 'esbuild-crashed', message: 'panic: x' })).toMatch(
      /esbuild crashed[^\n]*\npanic: x/,
    );
    expect(describeReadinessFailure({ kind: 'page-error' })).toBe(
      'the preview page threw an uncaught error.',
    );
  });

  it('rejects racing waits once a failure is recorded and keeps the first cause', async () => {
    const watch = createReadinessWatch();
    watch.record(null);
    await expect(watch.race(Promise.resolve('ok'))).resolves.toBe('ok');
    expect(watch.error()).toBeUndefined();

    watch.record({ kind: 'outdated-optimize-dep', url: moduleUrl });
    watch.record({ kind: 'dependency-scan-failed', message: 'later' });
    await expect(watch.race(new Promise(() => {}))).rejects.toThrow(
      /Sandbox readiness failed: Vite answered 504 Outdated Optimize Dep/,
    );
    expect(watch.error()?.message).toMatch(/Outdated Optimize Dep/);
    expect(watch.failures).toHaveLength(2);
  });

  it('keeps a recorded failure sticky against waits that already settled', async () => {
    const watch = createReadinessWatch();
    watch.record({ kind: 'dependency-scan-failed', message: 'scan failed' });

    await expect(watch.race(Promise.resolve('unexpected success'))).rejects.toThrow(
      /Sandbox readiness failed: Vite's esbuild dependency scan failed:\nscan failed/,
    );
    await expect(watch.race(Promise.reject(new Error('other')))).rejects.toThrow(
      /Sandbox readiness failed/,
    );
  });

  it('fails a pending wait that settles after a failure was recorded', async () => {
    const watch = createReadinessWatch();
    let resolveWait!: (value: string) => void;
    const racing = watch.race(new Promise<string>((resolve) => (resolveWait = resolve)));
    watch.record({ kind: 'esbuild-crashed', message: 'panic: boom' });
    resolveWait('late success');

    await expect(racing).rejects.toThrow(/esbuild crashed while optimizing dependencies/);
  });
});

describe('acquireSandboxEnvironment', () => {
  it('restores an initially unset variable only after the last holder releases', () => {
    const env: Record<string, string | undefined> = {};
    const releaseA = acquireSandboxEnvironment({ GOMAXPROCS: '2', INTENT_UI_PREVIEW: '1' }, env);
    const releaseB = acquireSandboxEnvironment({ GOMAXPROCS: '2', INTENT_UI_PREVIEW: '1' }, env);
    expect(env).toEqual({ GOMAXPROCS: '2', INTENT_UI_PREVIEW: '1' });

    releaseA();
    expect(env).toEqual({ GOMAXPROCS: '2', INTENT_UI_PREVIEW: '1' });
    releaseA();
    expect(env).toEqual({ GOMAXPROCS: '2', INTENT_UI_PREVIEW: '1' });

    releaseB();
    expect(env).toEqual({});
    expect('GOMAXPROCS' in env).toBe(false);
  });

  it('restores the original value, not a sibling override, when holders close non-LIFO', () => {
    const env: Record<string, string | undefined> = { GOMAXPROCS: '3', KEEP: 'yes' };
    const releaseA = acquireSandboxEnvironment({ GOMAXPROCS: '2' }, env);
    const releaseB = acquireSandboxEnvironment(
      { GOMAXPROCS: '4', INTENT_BUILD_TARGET: 'web' },
      env,
    );
    expect(env).toEqual({ GOMAXPROCS: '4', INTENT_BUILD_TARGET: 'web', KEEP: 'yes' });

    releaseA();
    expect(env).toEqual({ GOMAXPROCS: '4', INTENT_BUILD_TARGET: 'web', KEEP: 'yes' });

    releaseB();
    expect(env).toEqual({ GOMAXPROCS: '3', KEEP: 'yes' });

    const releaseC = acquireSandboxEnvironment({ GOMAXPROCS: '1' }, env);
    expect(env.GOMAXPROCS).toBe('1');
    releaseC();
    expect(env).toEqual({ GOMAXPROCS: '3', KEEP: 'yes' });
  });
});

describe('runSandbox readiness failures', () => {
  it('fails fast on a 504 Outdated Optimize Dep instead of waiting for the ready marker', async () => {
    const { page, listeners } = mockPage({
      goto: vi.fn(async () => {
        listeners.get('response')?.({
          url: () => 'http://localhost:5173/node_modules/.vite-harness/sandbox/deps/bits-ui.js',
          status: () => 504,
          statusText: () => 'Outdated Optimize Dep',
        });
      }),
      waitForFunction: vi.fn(() => new Promise(() => {})),
    });
    const browser = mockBrowser(page);
    playwright.launch.mockResolvedValue(browser);

    await expect(
      runSandbox(
        parseSandboxArgs(['button', '--state', 'default', '--base-url', 'http://localhost:5173']),
        () => 'unreachable',
      ),
    ).rejects.toThrow(
      /Sandbox readiness failed: Vite answered 504 Outdated Optimize Dep for http:\/\/localhost:5173\/node_modules\/\.vite-harness\/sandbox\/deps\/bits-ui\.js/,
    );
    expect(browser.close).toHaveBeenCalled();
  });

  it('names the readiness failure when the ready marker wait times out afterwards', async () => {
    const { page, listeners } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn(async () => {
          listeners.get('response')?.({
            url: () => 'http://localhost:5173/@fs/dep.js',
            status: () => 504,
            statusText: () => 'Optimize Deps Processing Error',
          });
          throw new Error('Timeout 30000ms exceeded');
        }),
      })),
    });
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(
      runSandbox(
        parseSandboxArgs(['button', '--state', 'default', '--base-url', 'http://localhost:5173']),
        () => 'unreachable',
      ),
    ).rejects.toThrow(
      /504 Optimize Deps Processing Error for http:\/\/localhost:5173\/@fs\/dep\.js/,
    );
  });

  it('still reports a plain timeout when no readiness failure was observed', async () => {
    const { page } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn().mockRejectedValue(new Error('Timeout 30000ms exceeded')),
      })),
    });
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(
      runSandbox(
        parseSandboxArgs(['button', '--state', 'default', '--base-url', 'http://localhost:5173']),
        () => 'unreachable',
      ),
    ).rejects.toThrow(/Timed out after 30000ms waiting for scene “button” state “default”/);
  });
});

describe('runSandbox scene and page errors', () => {
  const args = ['hud-left-column', '--state', 'default', '--base-url', 'http://localhost:5173'];
  const thrown = "Cannot read properties of undefined (reading 'os')";

  type Listeners = Map<string, (payload: unknown) => void>;
  const emitPageError = (listeners: Listeners, message: string) =>
    listeners.get('pageerror')?.(new Error(message));
  const emitConsoleError = (listeners: Listeners, text: string) =>
    listeners.get('console')?.({ type: () => 'error', text: () => text });

  it('stops at an uncaught page error instead of waiting for a frozen scene', async () => {
    const { page, listeners } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn(() => {
          emitPageError(listeners, thrown);
          return new Promise(() => {});
        }),
      })),
    });
    const browser = mockBrowser(page);
    playwright.launch.mockResolvedValue(browser);

    await expect(runSandbox(parseSandboxArgs(args), () => 'unreachable')).rejects.toThrow(
      new RegExp(
        `^Sandbox readiness failed: the preview page threw an uncaught error\\.\\nPage reported console errors:\\npage: ${thrown.replace(/[()]/g, '\\$&')}$`,
      ),
    );
    expect(browser.close).toHaveBeenCalled();
  });

  it('leaves a page error after readiness to the final console-error check', async () => {
    const { page, listeners } = mockPage();
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(
      runSandbox(parseSandboxArgs(args), async ({ waitForStability }) => {
        emitPageError(listeners, 'late failure');
        await waitForStability();
        return 'captured';
      }),
    ).rejects.toThrow(/^Page reported console errors:\npage: late failure$/);
  });

  it('stops at the scene error marker and prints the scene text with collected errors', async () => {
    const { page, listeners } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn(async () => emitConsoleError(listeners, 'fixture warning')),
      })),
    });
    page.evaluate
      .mockReset()
      .mockResolvedValueOnce(['default'])
      .mockResolvedValue(
        'Preview capture preparation failed: Preview did not become stable within 5000ms',
      );
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(runSandbox(parseSandboxArgs(args), () => 'unreachable')).rejects.toThrow(
      /^Scene “hud-left-column” state “default” reported an error: Preview capture preparation failed: Preview did not become stable within 5000ms\nPage reported console errors:\nconsole: fixture warning$/,
    );
    expect(page.locator).toHaveBeenCalledWith(
      '[data-preview-ready="true"], [data-preview-stability="error"]',
    );
  });

  it('reports a scene error even when console errors are allowed', async () => {
    const { page, listeners } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn(async () => emitPageError(listeners, 'fixture exploded')),
      })),
    });
    page.evaluate
      .mockReset()
      .mockResolvedValueOnce(['default'])
      .mockResolvedValue('Preview setup failed: fixture exploded');
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(
      runSandbox(parseSandboxArgs([...args, '--allow-console-errors']), () => 'unreachable'),
    ).rejects.toThrow(
      /reported an error: Preview setup failed: fixture exploded\nPage reported console errors:\npage: fixture exploded$/,
    );
  });

  it.each(['ready', 'stable'])('adds collected errors to the %s timeout', async (marker) => {
    const { page, listeners } = mockPage({
      locator: vi.fn((selector: string) => ({
        waitFor: vi.fn(async () => {
          if (!selector.startsWith(`[data-preview-${marker}="true"]`)) return;
          emitPageError(listeners, thrown);
          emitConsoleError(listeners, 'fixture warning');
          throw new Error('Timeout 30000ms exceeded');
        }),
      })),
    });
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(
      runSandbox(parseSandboxArgs([...args, '--allow-console-errors']), () => 'unreachable'),
    ).rejects.toThrow(
      new RegExp(
        `^Timed out after 30000ms waiting for scene “hud-left-column” state “default” to become ${marker}\\.\\nPage reported console errors:\\npage: ${thrown.replace(/[()]/g, '\\$&')}\\nconsole: fixture warning$`,
      ),
    );
  });

  it('adds collected errors to a readiness failure', async () => {
    const { page, listeners } = mockPage({
      locator: vi.fn(() => ({
        waitFor: vi.fn(async () => {
          emitConsoleError(listeners, 'Failed to fetch dynamically imported module');
          listeners.get('response')?.({
            url: () => 'http://localhost:5173/@fs/dep.js',
            status: () => 504,
            statusText: () => 'Outdated Optimize Dep',
          });
          throw new Error('Timeout 30000ms exceeded');
        }),
      })),
    });
    playwright.launch.mockResolvedValue(mockBrowser(page));

    await expect(runSandbox(parseSandboxArgs(args), () => 'unreachable')).rejects.toThrow(
      /504 Outdated Optimize Dep[^\n]*\nPage reported console errors:\nconsole: Failed to fetch dynamically imported module$/,
    );
  });
});

describe('sandbox browser launch options', () => {
  it('uses default headless Chromium without channel: chromium', () => {
    const options = sandboxBrowserLaunchOptions();
    expect(options).toEqual({ headless: true });
    expect('channel' in options).toBe(false);
  });

  it('forwards non-empty browser args without mutating caller input', () => {
    const args = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
    const options = sandboxBrowserLaunchOptions({ args });
    expect(options).toEqual({ headless: true, args });
    expect(options.args).not.toBe(args);
    expect('channel' in options).toBe(false);
    expect(sandboxBrowserLaunchOptions({ args: [] })).toEqual({ headless: true });
  });

  it('launches Playwright Chromium with the shared options', async () => {
    const browser = { close: vi.fn() };
    playwright.launch.mockResolvedValue(browser);
    const args = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];

    await expect(launchSandboxBrowser({ args })).resolves.toBe(browser);
    expect(playwright.launch).toHaveBeenCalledWith({ headless: true, args });
  });
});

describe('runSandbox viewport', () => {
  it('keeps a 420px request below the responsive 640px breakpoint', async () => {
    let viewport = { width: 0, height: 0 };
    const page = {
      goto: vi.fn(),
      waitForFunction: vi.fn(),
      evaluate: vi.fn().mockResolvedValueOnce(['landscape-narrow']),
      locator: vi.fn(() => ({ waitFor: vi.fn() })),
      on: vi.fn(),
      viewportSize: vi.fn(() => viewport),
      waitForTimeout: vi.fn(),
    };
    const context = { newPage: vi.fn().mockResolvedValue(page) };
    const browser = {
      newContext: vi.fn(async ({ viewport: nextViewport }) => {
        viewport = nextViewport;
        return context;
      }),
      close: vi.fn(),
    };
    playwright.launch.mockResolvedValue(browser);

    const isNarrow = await runSandbox(
      parseSandboxArgs([
        'workspace-hover-card',
        '--state',
        'landscape-narrow',
        '--width',
        '420',
        '--base-url',
        'http://localhost:5173',
      ]),
      ({ page: responsivePage }) => responsivePage.viewportSize().width < 640,
    );

    expect(isNarrow).toBe(true);
    expect(playwright.launch).toHaveBeenCalledWith({ headless: true });
    expect(browser.newContext).toHaveBeenCalledWith({
      viewport: { width: 420, height: 900 },
      deviceScaleFactor: 1,
    });
  });
});

describe('default sandbox server', () => {
  const previousEnvironment = {
    SANDBOX_GOMAXPROCS: process.env.SANDBOX_GOMAXPROCS,
    GOMAXPROCS: process.env.GOMAXPROCS,
    INTENT_UI_PREVIEW: process.env.INTENT_UI_PREVIEW,
  };
  afterEach(() => {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('rejects an invalid SANDBOX_GOMAXPROCS before touching Vite', async () => {
    process.env.SANDBOX_GOMAXPROCS = 'many';
    await expect(startSandboxServer()).rejects.toThrow(/SANDBOX_GOMAXPROCS/);
  });

  it('serves two concurrent runners on distinct resolved URLs from an isolated cacheDir', async () => {
    process.env.GOMAXPROCS = '3';
    process.env.SANDBOX_GOMAXPROCS = '2';
    const servers = await Promise.all([startSandboxServer(), startSandboxServer()]);

    try {
      expect(process.env.GOMAXPROCS).toBe('2');
      expect(servers[0].baseUrl).not.toBe(servers[1].baseUrl);
      expect(servers[0].cacheDir).toBe(viteHarnessCacheDir('sandbox'));
      expect(servers[0].cacheDir).not.toBe(path.join(process.cwd(), 'node_modules', '.vite'));
      const responses = await Promise.all(
        servers.map(({ baseUrl }) => fetch(new URL('sandbox/button?state=default', baseUrl))),
      );
      await Promise.all(responses.map((response) => response.text()));
      expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    } finally {
      await servers[0].close();
      expect(process.env.GOMAXPROCS).toBe('2');
      await servers[1].close();
      expect(process.env.GOMAXPROCS).toBe('3');
      expect(process.env.INTENT_UI_PREVIEW).toBe(previousEnvironment.INTENT_UI_PREVIEW);
    }
    // Boots two real Vite dev servers and drives each first page load through the
    // dependency optimizer (~7s alone), so a loaded host in a full-suite run blows the
    // 30s pool default while the test passes in isolation. Same budget as ct-discovery.
  }, 120_000);
});
