// @verify-changed-exempt: reads only the scratch directories it creates
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTO_UPDATE_CHANNELS } from '$features/auto-update/types';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  type BridgeSourceFile,
  type KnownBridgeWrapper,
  readBridgeCallerSources,
  scanDirectBridgeCallers,
  scanMainInvokeHandlers,
  scanRendererInvokes,
} from './ipc-channel-source-scan';

function scan(
  files: Record<string, string>,
  wrappers: ReadonlyMap<string, KnownBridgeWrapper> = new Map(),
) {
  const sources: BridgeSourceFile[] = Object.entries(files).map(([file, source]) => ({
    file,
    source,
  }));
  return scanDirectBridgeCallers(sources, wrappers);
}

describe('scanDirectBridgeCallers', () => {
  it('resolves literal, registry, and alias channels in every bridge spelling', () => {
    const { called, dynamicSites } = scan({
      'src/a.ts': [
        "import { IPC_CHANNELS, WINDOW_CHANNELS } from '$shared/ipc-registry';",
        'const BACKEND = IPC_CHANNELS.BACKEND;',
        "await window.electronAPI.invoke('alpha:one', {});",
        'await window.electronAPI?.invoke(IPC_CHANNELS.WINDOW.SET_TITLE, { title });',
        'await (window as any).electronAPI.invoke(WINDOW_CHANNELS.GET_ZOOM_FACTOR);',
        'await window.electronAPI!.invoke<{ data?: Record<string, unknown> }>(',
        '  BACKEND.GET_STATUS,',
        ');',
        'await electronAPI().invoke(BACKEND.REPOSITORY.RELEASE, { id });',
      ].join('\n'),
    });
    expect([...called.keys()].sort()).toEqual([
      'alpha:one',
      'backend:get-status',
      'backend:repository:release',
      'window:get-zoom-factor',
      'window:set-title',
    ]);
    expect(called.get('backend:get-status')).toEqual(['src/a.ts:6']);
    expect(dynamicSites.size).toBe(0);
  });

  it('follows bridge locals, ternaries, rebound group locals, and saga context calls', () => {
    const { called, dynamicSites } = scan({
      'src/b.ts': [
        'const BACKEND = IPC_CHANNELS.BACKEND;',
        'const CONNECTIONS = IPC_CHANNELS.CONNECTIONS;',
        "const RESOLVE_CHANNEL = 'browser:resolve-url';",
        'function one() {',
        '  const api = typeof window !== "undefined" ? window.electronAPI : undefined;',
        '  const channels = BACKEND.REPOSITORY_SELECTION;',
        '  return api.invoke(channels.CONFIRM, {});',
        '}',
        'function two(bridge: Window["electronAPI"]) {',
        '  const channels = BACKEND.REPOSITORY_CHECKOUT;',
        '  return bridge.invoke(isGet ? CONNECTIONS.GET_TUNNEL : CONNECTIONS.SET_TUNNEL, channels.REQUEST);',
        '}',
        'function* three(api) {',
        '  yield* call([api, api.invoke], CONNECTIONS.REFRESH_SELF);',
        '  return api.invoke(RESOLVE_CHANNEL, url);',
        '}',
      ].join('\n'),
    });
    expect([...called.keys()].sort()).toEqual([
      'backend:repository-selection:confirm',
      'browser:resolve-url',
      'connections:get-tunnel',
      'connections:refresh-self',
      'connections:set-tunnel',
    ]);
    expect(dynamicSites.size).toBe(0);
  });

  it('ignores comments, mock-router clients, feature tests, and files that never name the bridge', () => {
    const { called, dynamicSites } = scan({
      'src/c.ts': [
        '// window.electronAPI.invoke("commented:out")',
        ' * window.electronAPI.invoke("doc:comment")',
        "this.invoke('git:push', {});",
        "TypedIpcClient.invoke('agent:create', data);",
        'if (!window.electronAPI?.invoke) return;',
        "if (typeof bridge.invoke === 'function') return;",
        'const ok = isElectron() && window.electronAPI?.invoke;',
      ].join('\n'),
      'src/no-bridge.ts': "client.invoke('never:bridge');",
    });
    expect([...called.keys()]).toEqual([]);
    expect(dynamicSites.size).toBe(0);
  });

  it('counts only receivers bound to the bridge, not other invoke clients in the same file', () => {
    const { called } = scan({
      'src/mixed.ts': [
        'const api = window.electronAPI;',
        "await api.invoke('demo:live-local');",
        "await client.invoke('demo:mock-router');",
        "await mockClient?.invoke('demo:mock-optional');",
      ].join('\n'),
      'src/getter.ts': [
        "function getApi(): Window['electronAPI'] | undefined {",
        "  return typeof window !== 'undefined' ? window.electronAPI : undefined;",
        '}',
        'const bridge =',
        "  typeof window !== 'undefined' && isElectron()",
        '    ? getApi()',
        '    : undefined;',
        "await bridge.invoke('demo:live-getter');",
        "await getApi()?.invoke('demo:live-getter-call');",
        "const other = createClient('x');",
        "await other.invoke('demo:mock-other');",
      ].join('\n'),
      'src/typed.ts': [
        'export interface IpcLike { invoke(channel: string): Promise<unknown> }',
        'export function getOwnerBridge(): IpcLike | null {',
        '  return (globalThis as { electronAPI?: IpcLike }).electronAPI ?? null;',
        '}',
        'export async function query(ipc: IpcLike) {',
        "  return ipc.invoke('demo:live-typed');",
        '}',
        "export function forward(target: Window['electronAPI'], rpc: RpcClient) {",
        "  target.invoke('demo:live-param');",
        "  rpc.invoke('demo:mock-param');",
        '}',
      ].join('\n'),
    });
    expect([...called.keys()].sort()).toEqual([
      'demo:live-getter',
      'demo:live-getter-call',
      'demo:live-local',
      'demo:live-param',
      'demo:live-typed',
    ]);
  });

  it('reports dynamic calls and handoffs, and resolves them through known wrappers', () => {
    const files = {
      'src/wrapper.ts': [
        'export async function devInvoke(channel: string, request: unknown) {',
        '  return window.electronAPI.invoke(channel, request);',
        '}',
        "export const open = () => devInvoke('dev:open', {});",
      ].join('\n'),
      'src/caller.ts': [
        "import { devInvoke } from './wrapper';",
        "await devInvoke<{ ok: boolean }>('dev:read', { id });",
        'yield* call(devInvoke, IPC_CHANNELS.WINDOW.CLOSE, {});',
      ].join('\n'),
      'src/handoff.ts': 'resolveLink(url, window.electronAPI?.invoke);',
      'src/resolver.ts': "export const CHANNEL = 'browser:resolve-url';",
    };
    const unresolved = scan(files);
    expect([...unresolved.called.keys()]).toEqual([]);
    expect(Object.fromEntries(unresolved.dynamicSites)).toEqual({
      'src/wrapper.ts': ['src/wrapper.ts:2 :: channel'],
      'src/handoff.ts': ['src/handoff.ts:1 :: handoff'],
    });

    const resolved = scan(
      files,
      new Map<string, KnownBridgeWrapper>([
        [
          'src/wrapper.ts',
          { reason: 'test', channelFiles: ['src/wrapper.ts'], callers: ['devInvoke'] },
        ],
        ['src/handoff.ts', { reason: 'test', channelFiles: ['src/resolver.ts'] }],
      ]),
    );
    expect([...resolved.called.keys()].sort()).toEqual([
      'browser:resolve-url',
      'dev:open',
      'dev:read',
      'window:close',
    ]);
    expect(resolved.called.get('dev:read')).toEqual(['src/caller.ts (via devInvoke)']);
  });
});

describe('main handler reachability from a package tree', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function write(relative: string, source: string) {
    const absolute = path.join(root!, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, source);
  }

  async function unreachable(): Promise<string[]> {
    const { handled } = await scanMainInvokeHandlers(path.join(root!, 'src'));
    const { called } = scanDirectBridgeCallers(readBridgeCallerSources(root!));
    return [...handled.keys()].filter((channel) => !called.has(channel)).sort();
  }

  it('flags a new ipcMain.handle with no caller, and only test files calling it do not count', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-reachability-'));
    write(
      'src/features/demo/main/demo.ipc.ts',
      [
        "ipcMain.handle('demo:live', async () => true);",
        "ipcMain.handle('demo:e2e-only', async () => true);",
        "ipcMain.handle('demo:script-only', async () => true);",
        "ipcMain.handle('demo:dead', async () => true);",
      ].join('\n'),
    );
    write('src/features/demo/demo.client.ts', "window.electronAPI.invoke('demo:live');");
    write('e2e/demo-helpers.ts', "await (window as any).electronAPI.invoke('demo:e2e-only');");
    write(
      'scripts/demo.mjs',
      "await page.evaluate(() => window.electronAPI.invoke('demo:script-only'));",
    );
    write('src/features/demo/demo.test.ts', "window.electronAPI.invoke('demo:dead');");
    write('src/features/demo/__tests__/fixture.ts', "window.electronAPI.invoke('demo:dead');");
    write('src/features/demo/Demo.preview.svelte', "window.electronAPI.invoke('demo:dead');");
    expect(await unreachable()).toEqual(['demo:dead']);

    write('cdp-mcp-server/tools.ts', "await evaluate(`window.electronAPI.invoke('demo:dead')`);");
    expect(await unreachable()).toEqual([]);
  });
});

const SCRATCH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.cache');

describe('scanMainInvokeHandlers channel resolution', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function write(relative: string, lines: string[]) {
    // Inside the package (gitignored): Vite does not load imported modules from outside its root.
    if (!root) {
      fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
      root = fs.mkdtempSync(path.join(SCRATCH_ROOT, 'ipc-main-scan-'));
    }
    const absolute = path.join(root, 'src', relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, lines.join('\n'));
  }

  const scanTree = () => scanMainInvokeHandlers(path.join(root!, 'src'));

  it('follows named imports to the real module instead of guessing a registry section', async () => {
    write('features/demo/channels.ts', [
      "export const WINDOW_CHANNELS = { CLOSE: 'demo:not-the-registry' } as const;",
      'export { WINDOW_CHANNELS as RENAMED_CHANNELS };',
    ]);
    write('features/demo/main/demo.ipc.ts', [
      "import { ipcMain } from 'electron';",
      "import { WINDOW_CHANNELS, RENAMED_CHANNELS as LOCAL } from '../channels';",
      "import * as demo from '../channels';",
      "import { AUTO_UPDATE_CHANNELS } from '$features/auto-update/types';",
      'ipcMain.handle(WINDOW_CHANNELS.CLOSE, () => 1);',
      'ipcMain.handle(LOCAL.CLOSE, () => 1);',
      'ipcMain.handle(demo.WINDOW_CHANNELS.CLOSE, () => 1);',
      'ipcMain.handle(AUTO_UPDATE_CHANNELS.GET_STATE, () => 1);',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.handled)).toEqual({
      'demo:not-the-registry': [
        'features/demo/main/demo.ipc.ts:5',
        'features/demo/main/demo.ipc.ts:6',
        'features/demo/main/demo.ipc.ts:7',
      ],
      [AUTO_UPDATE_CHANNELS.GET_STATE]: ['features/demo/main/demo.ipc.ts:8'],
    });
    expect(scan.byFile.get('features/demo/main/demo.ipc.ts')).toEqual([
      'demo:not-the-registry',
      AUTO_UPDATE_CHANNELS.GET_STATE,
    ]);
  });

  it('reads plain variables, local aliases and literal constants at their nearest declaration', async () => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS } from '$shared/ipc-registry';",
      "export const OWNER_CHANNEL = 'demo:owner';",
      'const BACKEND = IPC_CHANNELS.BACKEND;',
      'export function registerScreenshot() {',
      '  const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;',
      '  ipcMain.handle(',
      '    channel,',
      '    async () => true,',
      '  );',
      '}',
      'export function registerBackend() {',
      '  const channel: string = BACKEND.REQUEST;',
      '  ipcMain.handle(channel, async () => true);',
      '}',
      'ipcMain.handle(OWNER_CHANNEL, () => 1);',
      'ipcMain.handle(BACKEND.PR_MONITOR.CAPTURE, () => 1);',
      '// ipcMain.handle(commentedOut, () => 1);',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.handled)).toEqual({
      [IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]: ['features/demo/main/demo.ipc.ts:6'],
      [IPC_CHANNELS.BACKEND.REQUEST]: ['features/demo/main/demo.ipc.ts:13'],
      'demo:owner': ['features/demo/main/demo.ipc.ts:15'],
      [IPC_CHANNELS.BACKEND.PR_MONITOR.CAPTURE]: ['features/demo/main/demo.ipc.ts:16'],
    });
  });

  it('reads a local only where it is in scope, and ignores commented-out declarations', async () => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS } from '$shared/ipc-registry';",
      'export function registerScreenshot() {',
      '  const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;',
      '  ipcMain.handle(channel, () => 1);',
      '}',
      'export function registerAll(channels: string[]) {',
      '  for (const channel of channels) {',
      '    ipcMain.handle(channel, () => 1);',
      '  }',
      '}',
      'export function registerOne(other: string) {',
      '  ipcMain.handle(other, () => 1);',
      '}',
      "// const other = 'demo:commented';",
    ]);
    const scan = await scanTree();
    expect(Object.fromEntries(scan.handled)).toEqual({
      [IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]: ['features/demo/main/demo.ipc.ts:4'],
    });
    expect(scan.unresolved).toEqual([
      'features/demo/main/demo.ipc.ts:8 :: channel',
      'features/demo/main/demo.ipc.ts:12 :: other',
    ]);
  });

  it.each([
    [
      'a function parameter',
      'export function register(channel: string) {\n  ipcMain.handle(channel, () => 1);\n}',
      'channel',
    ],
    [
      'an arrow parameter',
      'list.forEach((channel) => ipcMain.handle(channel, () => 1));',
      'channel',
    ],
    [
      'a for-of variable',
      'for (const channel of list) {\n  ipcMain.handle(channel, () => 1);\n}',
      'channel',
    ],
    [
      'an unbraced for-of body',
      'for (const channel of list) ipcMain.handle(channel, () => 1);',
      'channel',
    ],
    [
      'an unbraced for-in body',
      'for (const channel in map)\n  ipcMain.handle(channel, () => 1);',
      'channel',
    ],
    [
      'a parameter over an import',
      'export function register(WINDOW_CHANNELS: { CLOSE: string }) {\n  ipcMain.handle(WINDOW_CHANNELS.CLOSE, () => 1);\n}',
      'WINDOW_CHANNELS.CLOSE',
    ],
    [
      'a parameter over the registry import',
      'export function register(IPC_CHANNELS: { WINDOW: { CLOSE: string } }) {\n  ipcMain.handle(IPC_CHANNELS.WINDOW.CLOSE, () => 1);\n}',
      'IPC_CHANNELS.WINDOW.CLOSE',
    ],
  ])('reports a module binding shadowed by %s', async (_form, body, expression) => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS, WINDOW_CHANNELS } from '$shared/ipc-registry';",
      'const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;',
      body,
    ]);
    const scan = await scanTree();
    expect(scan.handled.size).toBe(0);
    expect(scan.unresolved).toEqual([
      expect.stringMatching(
        new RegExp(
          `^features/demo/main/demo\\.ipc\\.ts:\\d+ :: ${expression.replaceAll('.', '\\.')} \\(.*shadowed`,
        ),
      ),
    ]);
  });

  it('keeps a module binding whose same-named parameter is out of scope at the call', async () => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS } from '$shared/ipc-registry';",
      'const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;',
      'export function log(channel: string) {',
      '  console.log(channel);',
      '}',
      'const describe = (channel: string) => channel.length;',
      'ipcMain.handle(channel, () => 1);',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect([...scan.handled.keys()]).toEqual([IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]);
  });

  it('reads bindings destructured from awaited dynamic imports', async () => {
    write('features/demo/channels.ts', [
      "export const DEMO_CHANNELS = { OPEN: 'demo:open' } as const;",
    ]);
    write('features/demo/main/demo.ipc.ts', [
      'export async function register() {',
      '  const [{ ipcMain }, { IPC_CHANNELS }, demo] = await Promise.all([',
      "    import('electron'),",
      "    import('$shared/ipc-registry'),",
      "    import('../channels'),",
      '  ]);',
      "  const { DEMO_CHANNELS: local } = await import('../channels');",
      '  const channels = IPC_CHANNELS.CHAT_SCREENSHOT;',
      '  ipcMain.handle(channels.CONTROL, () => 1);',
      '  ipcMain.handle(local.OPEN, () => 1);',
      '  ipcMain.handle(demo.DEMO_CHANNELS.OPEN, () => 1);',
      '}',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.handled)).toEqual({
      [IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]: ['features/demo/main/demo.ipc.ts:9'],
      'demo:open': ['features/demo/main/demo.ipc.ts:10', 'features/demo/main/demo.ipc.ts:11'],
    });
  });

  it('keeps elided slots when pairing array-destructured bindings with their imports', async () => {
    write('features/demo/decoy.ts', [
      "export const IPC_CHANNELS = { CHAT_SCREENSHOT: { CONTROL: 'demo:decoy' } } as const;",
    ]);
    write('features/demo/main/demo.ipc.ts', [
      'export async function register() {',
      '  const [, { IPC_CHANNELS }] = await Promise.all([',
      "    import('../decoy'),",
      "    import('$shared/ipc-registry'),",
      '  ]);',
      '  ipcMain.handle(IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL, () => 1);',
      '}',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect([...scan.handled.keys()]).toEqual([IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]);
  });

  it('keeps scope across braces inside strings and regex literals', async () => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS } from '$shared/ipc-registry';",
      "const channel = 'demo:module';",
      'export function register() {',
      '  const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;',
      "  console.log('} closing brace in a string');",
      '  if (/\\}/.test(String(channel))) console.log(channel);',
      '  ipcMain.handle(channel, () => 1);',
      '}',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect([...scan.handled.keys()]).toEqual([IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL]);
  });

  it('follows nested destructuring and default imports to the real module', async () => {
    write('features/demo/channels.ts', [
      "export const DEMO = { CHANNELS: { OPEN: 'demo:open' } } as const;",
      "export default { CLOSE: 'demo:close' };",
    ]);
    write('features/demo/main/demo.ipc.ts', [
      "import defaults from '../channels';",
      'export async function register() {',
      "  const { DEMO: { CHANNELS: channels } } = await import('../channels');",
      '  ipcMain.handle(channels.OPEN, () => 1);',
      '  ipcMain.handle(defaults.CLOSE, () => 1);',
      '}',
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect([...scan.handled.keys()].sort()).toEqual(['demo:close', 'demo:open']);
  });

  it('reads element keys and array slots by their runtime value, never by spelling or position', async () => {
    write('features/demo/channels.ts', [
      "export const DEMO = { OPEN: 'demo:open', key: 'demo:wrong-key', name: 'demo:wrong-name' } as const;",
    ]);
    write('features/demo/main/demo.ipc.ts', [
      "import { DEMO } from '../channels';",
      "const key = 'OPEN' as const;",
      'ipcMain.handle(DEMO[key], () => 1);',
      "for (const name of ['OPEN'] as const) ipcMain.handle(DEMO[name], () => 1);",
      "const xs = ['demo:x0', 'demo:x1'] as const;",
      "const [, second] = [...xs, 'demo:wrong-slot'];",
      'ipcMain.handle(second, () => 1);',
      'type TYPED = string;',
      "const TYPED = 'demo:typed';",
      'ipcMain.handle(TYPED, () => 1);',
      'export async function register() {',
      "  const [m] = await [import('../channels')];",
      '  ipcMain.handle(m.DEMO.OPEN, () => 1);',
      '}',
    ]);
    const scan = await scanTree();
    expect(Object.fromEntries(scan.handled)).toEqual({
      'demo:open': ['features/demo/main/demo.ipc.ts:3'],
      'demo:typed': ['features/demo/main/demo.ipc.ts:10'],
    });
    expect(scan.unresolved).toEqual([
      'features/demo/main/demo.ipc.ts:4 :: DEMO[name]',
      'features/demo/main/demo.ipc.ts:7 :: second',
      'features/demo/main/demo.ipc.ts:13 :: m.DEMO.OPEN',
    ]);
  });

  it('finds registrations spelled across lines, through a cast, or with optional chaining', async () => {
    write('features/demo/main/shapes.ts', [
      "import { ipcMain } from 'electron';",
      'ipcMain',
      "  .handle('demo:multiline', () => 1);",
      "(ipcMain as any).handle('demo:cast', () => 1);",
      "ipcMain?.handle('demo:optional', () => 1);",
    ]);
    const scan = await scanTree();
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.handled)).toEqual({
      'demo:multiline': ['features/demo/main/shapes.ts:2'],
      'demo:cast': ['features/demo/main/shapes.ts:4'],
      'demo:optional': ['features/demo/main/shapes.ts:5'],
    });
  });

  it('reports a channel whose module fails to import at its call site', async () => {
    write('features/demo/broken.ts', [
      "throw new Error('needs electron');",
      "export const BROKEN_CHANNELS = { OPEN: 'demo:open' };",
    ]);
    write('features/demo/main/demo.ipc.ts', [
      "import { BROKEN_CHANNELS } from '../broken';",
      "ipcMain.handle('demo:ok', () => 1);",
      'ipcMain.handle(BROKEN_CHANNELS.OPEN, () => 1);',
    ]);
    const scan = await scanTree();
    expect([...scan.handled.keys()]).toEqual(['demo:ok']);
    expect(scan.unresolved).toEqual([
      expect.stringMatching(
        /^features\/demo\/main\/demo\.ipc\.ts:3 :: BROKEN_CHANNELS\.OPEN \(import of \.\.\/broken failed: .*needs electron/,
      ),
    ]);
  });

  it.each([
    ['a template literal', 'ipcMain.handle(`demo:${name}`, () => 1);', '`demo:${name}`'],
    ['a call', "ipcMain.handle(channelFor('x'), () => 1);", "channelFor('x')"],
    ['an undeclared identifier', 'ipcMain.handle(mystery, () => 1);', 'mystery'],
    [
      'a function parameter',
      'export function register(ch: string) { ipcMain.handle(ch, () => 1); }',
      'ch',
    ],
    [
      'a missing registry key',
      'ipcMain.handle(IPC_CHANNELS.WINDOW.MISSING, () => 1);',
      'IPC_CHANNELS.WINDOW.MISSING',
    ],
    [
      'a non-string registry leaf',
      'ipcMain.handle(IPC_CHANNELS.WINDOW, () => 1);',
      'IPC_CHANNELS.WINDOW',
    ],
    ['a package import', 'ipcMain.handle(PKG_CHANNELS.OPEN, () => 1);', 'PKG_CHANNELS.OPEN'],
    [
      'a ternary',
      "ipcMain.handle(flag ? 'demo:a' : 'demo:b', () => 1);",
      "flag ? 'demo:a' : 'demo:b'",
    ],
    ['a missing argument', 'ipcMain.handle();', ''],
  ])('reports %s as an unread channel argument', async (_form, call, expression) => {
    write('features/demo/main/demo.ipc.ts', [
      "import { IPC_CHANNELS } from '$shared/ipc-registry';",
      "import { PKG_CHANNELS } from 'some-package';",
      call,
    ]);
    const scan = await scanTree();
    expect(scan.handled.size).toBe(0);
    expect(scan.unresolved).toEqual([`features/demo/main/demo.ipc.ts:3 :: ${expression}`]);
  });
});

describe('scanRendererInvokes', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** Write `files` (relative path → lines) to a scratch tree and scan them all. */
  function scanFiles(files: Record<string, string[]>) {
    fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
    root = fs.mkdtempSync(path.join(SCRATCH_ROOT, 'ipc-renderer-scan-'));
    return scanRendererInvokes(
      Object.entries(files).map(([relative, lines]) => {
        const filePath = path.join(root!, relative);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, lines.join('\n'));
        return { relative, filePath };
      }),
    );
  }

  const IMPORTS = [
    "import { invoke } from '$lib/electron-bridge';",
    "import { IPC_CHANNELS } from '$shared/ipc-registry';",
  ];

  it('reads destructured groups, ternaries, multi-line arguments and saga effects', async () => {
    const scan = await scanFiles({
      'a.ts': [
        ...IMPORTS,
        "import { call } from 'typed-redux-saga';",
        'const { PRESENCE } = IPC_CHANNELS;',
        'const { WINDOW: W } = IPC_CHANNELS;',
        'invoke(PRESENCE.REPORT, {});',
        "invoke(flag ? W.GET_DOCK_PLACEMENT : 'demo:literal', {});",
        'function run(installed: boolean) {',
        '  const channel = installed ? IPC_CHANNELS.AUGGIE.AUTHENTICATE : IPC_CHANNELS.AUGGIE.INSTALL;',
        '  return invoke<{ ok: boolean }>(',
        '    channel,',
        '    {},',
        '  );',
        '}',
        'function* saga() {',
        "  yield* call(invoke<unknown>, 'demo:saga', {});",
        '}',
      ],
    });
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.invoked)).toEqual({
      [IPC_CHANNELS.PRESENCE.REPORT]: ['a.ts:6'],
      [IPC_CHANNELS.WINDOW.GET_DOCK_PLACEMENT]: ['a.ts:7'],
      'demo:literal': ['a.ts:7'],
      [IPC_CHANNELS.AUGGIE.AUTHENTICATE]: ['a.ts:10'],
      [IPC_CHANNELS.AUGGIE.INSTALL]: ['a.ts:10'],
      'demo:saga': ['a.ts:16'],
    });
  });

  it('follows wrappers to their callers, across files and through this and member calls', async () => {
    const scan = await scanFiles({
      'wrap.ts': [
        ...IMPORTS,
        'export async function send<T>(channel: string, data?: unknown): Promise<T> {',
        '  return invoke(channel, data);',
        '}',
        'class Client {',
        '  private async fresh(id: string, channel: string): Promise<unknown> {',
        '    return window.electronAPI.invoke(channel, { id });',
        '  }',
        "  load() { return this.fresh('id', 'demo:method'); }",
        '}',
        'const bridge = { forward: (channel: string) => invoke(channel) };',
        "bridge.forward('demo:property');",
      ],
      'use.ts': ["import { send as sendIt } from './wrap';", "sendIt('demo:imported');"],
    });
    expect(scan.unresolved).toEqual([]);
    expect(scan.dynamic.size).toBe(0);
    expect(Object.fromEntries(scan.invoked)).toEqual({
      'demo:method': ['wrap.ts:10'],
      'demo:property': ['wrap.ts:13'],
      'demo:imported': ['use.ts:2'],
    });
  });

  it('ignores declarations, interface members, comments and an unrelated local invoke', async () => {
    const scan = await scanFiles({
      'a.ts': [
        'interface Bridge { invoke(channel: string): Promise<unknown>; }',
        'export function invoke(request: { kind: string }) { return request; }',
        "// invoke(`demo:${'comment'}`)",
        "invoke({ kind: 'read' });",
      ],
      'b.svelte': [
        '<script lang="ts">',
        ...IMPORTS,
        '  const read = () => invoke(IPC_CHANNELS.PRESENCE.REPORT);',
        '</script>',
        '<!-- invoke(`demo:${markup}`) -->',
        '<button onclick={read}>Read</button>',
      ],
    });
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.invoked)).toEqual({
      [IPC_CHANNELS.PRESENCE.REPORT]: ['b.svelte:4'],
    });
  });

  it('scans invoke calls in svelte template expressions at their component line', async () => {
    const scan = await scanFiles({
      'c.svelte': [
        '<script lang="ts">',
        ...IMPORTS,
        '</script>',
        '{#if open}',
        "  <button onclick={() => invoke('demo:handler')}>Open</button>",
        '  {invoke(IPC_CHANNELS.PRESENCE.REPORT)}',
        '{/if}',
      ],
    });
    expect(scan.unresolved).toEqual([]);
    expect(Object.fromEntries(scan.invoked)).toEqual({
      'demo:handler': ['c.svelte:6'],
      [IPC_CHANNELS.PRESENCE.REPORT]: ['c.svelte:7'],
    });
  });

  it('follows renamed exports and namespace imports, and reports default-exported wrappers', async () => {
    const scan = await scanFiles({
      'wrap.ts': [
        ...IMPORTS,
        'function send(channel: string) { return invoke(channel); }',
        'export { send as sendRenamed };',
        'export default function open(channel: string) { return invoke(channel); }',
      ],
      'use.ts': [
        "import * as wrap from './wrap';",
        "import { sendRenamed } from './wrap';",
        "wrap.sendRenamed('demo:namespace');",
        "sendRenamed('demo:named');",
      ],
    });
    expect(Object.fromEntries(scan.invoked)).toEqual({
      'demo:namespace': ['use.ts:3'],
      'demo:named': ['use.ts:4'],
    });
    expect(scan.unresolved).toEqual([
      'wrap.ts:5 :: channel (default-exported wrapper open: export it by name)',
    ]);
  });

  it('reports unread channels and parameters of unnamed functions', async () => {
    const scan = await scanFiles({
      'a.ts': [
        ...IMPORTS,
        'invoke(`demo:${kind}`, {});',
        'invoke(channel, {});',
        "function pick(channel: string) { return invoke(ok ? channel : 'demo:a'); }",
        'invoke();',
        'for (const channel of CHANNELS) invoke(channel);',
        'register((channel: string) => window.electronAPI.invoke(channel));',
      ],
    });
    expect(scan.unresolved).toEqual([
      'a.ts:3 :: `demo:${kind}`',
      'a.ts:4 :: channel',
      "a.ts:5 :: ok ? channel : 'demo:a' (channel is a parameter)",
      'a.ts:6 :: <no channel>',
    ]);
    expect(Object.fromEntries(scan.dynamic)).toEqual({
      'a.ts :: <anonymous>(channel)': ['a.ts:7', 'a.ts:8'],
    });
  });
});
