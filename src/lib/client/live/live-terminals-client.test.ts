import { afterEach, describe, expect, it, vi } from 'vitest';

// FAKE transport only: no terminal RPC ever reaches the user's real daemon.
// `runMutation` and the base64 encode/decode helpers stay real so the asserted
// wire method + params and the response-folding paths are exercised end-to-end.
vi.mock('./backend-transport', async () => {
  const onBackendNotification = vi.fn();
  return (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    backendSubscribe: vi.fn(() => Promise.resolve({ subscriptionId: 'sub-term-1' })),
    backendUnsubscribe: vi.fn(() => Promise.resolve()),
    onBackendNotification,
    // RESUB-1: subscribeEvents() installs a reconnect listener; these tests
    // do not exercise reconnect so the mock is a no-op disposer.
    onBackendReconnected: vi.fn(() => () => {}),
  });
});

import {
  backendRequest,
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
} from './backend-transport';
import { LiveTerminalsClient } from './live-terminals-client';

const mockedRequest = vi.mocked(backendRequest);
const mockedSubscribe = vi.mocked(backendSubscribe);
const mockedUnsubscribe = vi.mocked(backendUnsubscribe);
const mockedOnNotification = vi.mocked(onBackendNotification);

afterEach(() => {
  vi.clearAllMocks();
});

describe('LiveTerminalsClient wire requests (fake transport)', () => {
  it('create forwards terminal.create with workspaceId/cols/rows and surfaces the daemon-assigned terminalId', async () => {
    mockedRequest.mockResolvedValueOnce({ terminalId: 'term-1' });
    const client = new LiveTerminalsClient();

    const result = await client.create({ workspaceId: 'ws-1', cols: 80, rows: 24 });

    expect(mockedRequest).toHaveBeenCalledWith('terminal.create', {
      workspaceId: 'ws-1',
      cols: 80,
      rows: 24,
    });
    expect(result).toEqual({ success: true, id: 'term-1' });
  });

  it('create includes optional cwd / command when provided', async () => {
    mockedRequest.mockResolvedValueOnce({ terminalId: 'term-2' });
    const client = new LiveTerminalsClient();

    await client.create({
      workspaceId: 'ws-1',
      cols: 80,
      rows: 24,
      cwd: '/tmp/proj',
      command: '/bin/zsh',
    });

    expect(mockedRequest).toHaveBeenCalledWith('terminal.create', {
      workspaceId: 'ws-1',
      cols: 80,
      rows: 24,
      cwd: '/tmp/proj',
      command: '/bin/zsh',
    });
  });

  it('create forwards env (PROTOCOL §5.13) when provided', async () => {
    mockedRequest.mockResolvedValueOnce({ terminalId: 'term-3' });
    const client = new LiveTerminalsClient();

    await client.create({ workspaceId: 'ws-1', cols: 80, rows: 24, env: { CODEX_HOME: '/h/c' } });

    expect(mockedRequest).toHaveBeenCalledWith('terminal.create', {
      workspaceId: 'ws-1',
      cols: 80,
      rows: 24,
      env: { CODEX_HOME: '/h/c' },
    });
  });

  it('create maps a transport error to a failed MutationResult', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('boom'));
    const client = new LiveTerminalsClient();

    expect(await client.create({ workspaceId: 'ws-1', cols: 80, rows: 24 })).toEqual({
      success: false,
      error: 'boom',
    });
  });

  it('write forwards terminal.write with the input bytes base64-encoded', async () => {
    mockedRequest.mockResolvedValueOnce({ ok: true });
    const client = new LiveTerminalsClient();

    const result = await client.write('term-1', 'ls\n');

    expect(result).toEqual({ success: true });
    // base64("ls\n") === "bHMK"
    expect(mockedRequest).toHaveBeenCalledWith('terminal.write', {
      terminalId: 'term-1',
      data: 'bHMK',
    });
  });

  it('preserves xterm DEL as one byte in terminal.write params', async () => {
    mockedRequest.mockResolvedValueOnce({ ok: true });
    const client = new LiveTerminalsClient();

    expect(await client.write('term-1', '\x7f')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('terminal.write', {
      terminalId: 'term-1',
      data: 'fw==',
    });
  });

  it('resize forwards terminal.resize with cols/rows ints', async () => {
    mockedRequest.mockResolvedValueOnce({ ok: true });
    const client = new LiveTerminalsClient();

    expect(await client.resize('term-1', 100, 30)).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('terminal.resize', {
      terminalId: 'term-1',
      cols: 100,
      rows: 30,
    });
  });

  it('kill forwards terminal.kill with terminalId', async () => {
    mockedRequest.mockResolvedValueOnce({ ok: true });
    const client = new LiveTerminalsClient();

    expect(await client.kill('term-1')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('terminal.kill', { terminalId: 'term-1' });
  });

  it('getBuffer forwards terminal.getBuffer and decodes the base64 scrollback', async () => {
    // base64("ls\nfile.txt\n") === "bHMKZmlsZS50eHQK"
    mockedRequest.mockResolvedValueOnce({ data: 'bHMKZmlsZS50eHQK' });
    const client = new LiveTerminalsClient();

    expect(await client.getBuffer('term-1')).toEqual('ls\nfile.txt\n');
    expect(mockedRequest).toHaveBeenCalledWith('terminal.getBuffer', { terminalId: 'term-1' });
  });

  it('getBuffer threads maxBytes through when provided', async () => {
    mockedRequest.mockResolvedValueOnce({ data: '' });
    const client = new LiveTerminalsClient();

    await client.getBuffer('term-1', 4096);
    expect(mockedRequest).toHaveBeenCalledWith('terminal.getBuffer', {
      terminalId: 'term-1',
      maxBytes: 4096,
    });
  });

  it('getBuffer folds transport failures to an empty string', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('boom'));
    const client = new LiveTerminalsClient();

    expect(await client.getBuffer('term-1')).toEqual('');
  });

  it('output forwards terminal.readOutput with { workspaceId, terminalId } and accepts a bare string or { output }', async () => {
    // PROTOCOL §5.13 / router.rs `terminal.readOutput` requires `workspaceId`
    // alongside `terminalId` (mirrors the `script.*` fix in #25). Sending only
    // `{ terminalId }` is rejected by the daemon router.
    mockedRequest.mockResolvedValueOnce('plaintext-1');
    mockedRequest.mockResolvedValueOnce({ output: 'plaintext-2' });
    const client = new LiveTerminalsClient();

    expect(await client.output('ws-1', 'term-1')).toEqual('plaintext-1');
    expect(await client.output('ws-1', 'term-1')).toEqual('plaintext-2');
    expect(mockedRequest).toHaveBeenNthCalledWith(1, 'terminal.readOutput', {
      workspaceId: 'ws-1',
      terminalId: 'term-1',
    });
    expect(mockedRequest).toHaveBeenNthCalledWith(2, 'terminal.readOutput', {
      workspaceId: 'ws-1',
      terminalId: 'term-1',
    });
  });

  it("list forwards terminal.list and maps the envelope's { id, name, cwd, isExecutingCommand } entries into TerminalTab, surfacing daemonBootId", async () => {
    // Daemon envelope per PROTOCOL §5.13: { terminals, daemonBootId } —
    // `name` is the spawn-time display name (e.g. "Setup Script"),
    // `isExecutingCommand` is the child's liveness, `daemonBootId` identifies
    // the daemon boot that produced the snapshot (monorepo#1334).
    mockedRequest.mockResolvedValueOnce({
      terminals: [
        { id: 'pty-0', name: 'Setup Script', cwd: '/tmp/proj', isExecutingCommand: false },
        { id: 'pty-1', name: 'Terminal', cwd: '/tmp/proj', isExecutingCommand: true },
      ],
      daemonBootId: 'boot-1',
    });
    const client = new LiveTerminalsClient();

    const result = await client.list('ws-1');
    expect(mockedRequest).toHaveBeenCalledWith('terminal.list', { workspaceId: 'ws-1' });
    expect(result).toEqual({
      terminals: [
        {
          id: 'pty-0',
          name: 'Setup Script',
          workspaceId: 'ws-1',
          createdAt: undefined,
          isConnected: true,
          isExecuting: false,
        },
        {
          id: 'pty-1',
          name: 'Terminal',
          workspaceId: 'ws-1',
          createdAt: undefined,
          isConnected: true,
          isExecuting: true,
        },
      ],
      daemonBootId: 'boot-1',
    });
  });

  it('list never fabricates an id-derived label when the daemon omits name (no pty-X flicker)', async () => {
    mockedRequest.mockResolvedValueOnce({ terminals: [{ id: 'pty-7' }], daemonBootId: 'boot-1' });
    const client = new LiveTerminalsClient();

    const { terminals } = await client.list('ws-1');
    // Empty name → display falls back to 'Terminal' in the selectors, never "Terminal pty-7".
    expect(terminals).toEqual([
      { id: 'pty-7', name: '', workspaceId: 'ws-1', createdAt: undefined, isConnected: true },
    ]);
  });

  it('list surfaces an authoritative same-boot empty envelope (converge-to-zero input, monorepo#1334)', async () => {
    mockedRequest.mockResolvedValueOnce({ terminals: [], daemonBootId: 'boot-1' });
    const client = new LiveTerminalsClient();

    expect(await client.list('ws-1')).toEqual({ terminals: [], daemonBootId: 'boot-1' });
  });

  it('list tolerates a legacy bare-array response by shape detection (no daemonBootId)', async () => {
    mockedRequest.mockResolvedValueOnce([{ id: 'pty-0', name: 'Terminal' }]);
    const client = new LiveTerminalsClient();

    const result = await client.list('ws-1');
    expect(result).toEqual({
      terminals: [
        {
          id: 'pty-0',
          name: 'Terminal',
          workspaceId: 'ws-1',
          createdAt: undefined,
          isConnected: true,
        },
      ],
    });
    expect('daemonBootId' in result).toBe(false);
  });

  it('list omits daemonBootId when the envelope carries a non-string value', async () => {
    mockedRequest.mockResolvedValueOnce({ terminals: [], daemonBootId: 42 });
    const client = new LiveTerminalsClient();

    const result = await client.list('ws-1');
    expect(result).toEqual({ terminals: [] });
  });

  it('list throws on transport error (STAB-24 fix: failed fetch must not clobber tabs)', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('network timeout'));
    const client = new LiveTerminalsClient();

    await expect(client.list('ws-1')).rejects.toThrow('network timeout');
  });
});

describe('LiveTerminalsClient.subscribeEvents (PROTOCOL-shaped events)', () => {
  // Lets backendSubscribe's promise resolve so `subscribeEvents` can capture
  // the daemon-assigned subscriptionId before the test delivers notifications.
  async function flushSubscribe(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  it('routes terminal:data with a base64 chunk to onData decoded as UTF-8', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });

    const onData = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData });
    await flushSubscribe();

    expect(mockedSubscribe).toHaveBeenCalledWith({
      eventTypes: ['terminal:data', 'terminal:exit', 'terminal:cwd', 'terminal:title'],
    });

    // PROTOCOL §5.13 emits `events.event` with the event nested under params.event
    // and the resolving subscriptionId tagged on params.
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: {
          type: 'terminal:data',
          workspaceId: 'ws-1',
          id: 'evt-1',
          timestamp: '2026-06-17T05:00:00.000Z',
          actor: { type: 'system' },
          data: { terminalId: 'term-1', chunk: 'bHMKZmlsZS50eHQK' },
        },
      },
    });

    expect(onData).toHaveBeenCalledWith({ terminalId: 'term-1', chunk: 'ls\nfile.txt\n' });
  });

  it('preserves PTY erase-echo bytes when decoding terminal:data', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });
    const onData = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData });
    await flushSubscribe();

    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: {
          type: 'terminal:data',
          workspaceId: 'ws-1',
          id: 'evt-1',
          timestamp: '2026-06-17T05:00:00.000Z',
          actor: { type: 'system' },
          data: { terminalId: 'term-1', chunk: 'CCAI' },
        },
      },
    });

    expect(onData).toHaveBeenCalledWith({ terminalId: 'term-1', chunk: '\x08 \x08' });
  });

  it('ignores events for other terminals and unknown event types', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });
    const onData = vi.fn();
    const onExit = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData, onExit });
    await flushSubscribe();

    // Other terminal — must be ignored even when tagged with our subscriptionId.
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: { type: 'terminal:data', data: { terminalId: 'term-other', chunk: 'AA==' } },
      },
    });
    // Non-terminal family — must be ignored.
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: { type: 'file:changed', data: { terminalId: 'term-1' } },
      },
    });
    expect(onData).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  it('routes terminal:exit with exitCode and terminal:cwd with cwd', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });
    const onExit = vi.fn();
    const onCwd = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onExit, onCwd });
    await flushSubscribe();

    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: { type: 'terminal:exit', data: { terminalId: 'term-1', exitCode: 137 } },
      },
    });
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-1',
        event: { type: 'terminal:cwd', data: { terminalId: 'term-1', cwd: '/tmp' } },
      },
    });

    expect(onExit).toHaveBeenCalledWith({ terminalId: 'term-1', exitCode: 137 });
    expect(onCwd).toHaveBeenCalledWith({ terminalId: 'term-1', cwd: '/tmp' });
  });

  it('dedupes daemon fan-out: same terminal:data delivered under two subscriptionIds only fires onData for the matching one', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });

    const onData = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData });
    await flushSubscribe();

    // The daemon fans out one events.event per matching subscription on the
    // socket, each tagged with its own params.subscriptionId. With a second
    // terminal subscription sharing the connection, the renderer sees the
    // same terminal:data twice — but only the delivery tagged with our
    // subscriptionId must reach this subscriber.
    const sameEvent = {
      type: 'terminal:data',
      workspaceId: 'ws-1',
      id: 'evt-dup',
      data: { terminalId: 'term-1', chunk: 'YQ==' }, // base64("a")
    };
    handler!({
      method: 'events.event',
      params: { subscriptionId: 'sub-term-1', event: sameEvent },
    });
    handler!({
      method: 'events.event',
      params: { subscriptionId: 'sub-term-2', event: sameEvent },
    });

    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledWith({ terminalId: 'term-1', chunk: 'a' });
  });

  it('ignores a terminal:data tagged with a foreign subscriptionId even when data.terminalId matches', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });

    const onData = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData });
    await flushSubscribe();

    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-someone-else',
        event: {
          type: 'terminal:data',
          data: { terminalId: 'term-1', chunk: 'YQ==' },
        },
      },
    });

    expect(onData).not.toHaveBeenCalled();
  });

  it('drops notifications that arrive before backendSubscribe resolves (no subscriptionId yet)', async () => {
    let handler: ((n: { method: string; params?: unknown }) => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      handler = cb as typeof handler;
      return () => {};
    });

    // Defer subscribe resolution until after we deliver a notification.
    let resolveSubscribe: ((value: { subscriptionId: string }) => void) | undefined;
    mockedSubscribe.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSubscribe = resolve;
      }),
    );

    const onData = vi.fn();
    const client = new LiveTerminalsClient();
    client.subscribeEvents('term-1', { onData });

    // No subscriptionId captured yet — deliveries must be dropped.
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-late',
        event: { type: 'terminal:data', data: { terminalId: 'term-1', chunk: 'YQ==' } },
      },
    });
    expect(onData).not.toHaveBeenCalled();

    // After resolution, matching deliveries flow through.
    resolveSubscribe!({ subscriptionId: 'sub-term-late' });
    await flushSubscribe();
    handler!({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-term-late',
        event: { type: 'terminal:data', data: { terminalId: 'term-1', chunk: 'Yg==' } },
      },
    });
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledWith({ terminalId: 'term-1', chunk: 'b' });
  });

  it('unsubscribes the daemon subscription on disposer', async () => {
    const offFn = vi.fn();
    mockedOnNotification.mockImplementationOnce(() => offFn);
    const client = new LiveTerminalsClient();

    const dispose = client.subscribeEvents('term-1', { onData: vi.fn() });
    // Let the subscribe promise resolve to capture the subscriptionId.
    await Promise.resolve();
    await Promise.resolve();

    dispose();
    expect(offFn).toHaveBeenCalledTimes(1);
    expect(mockedUnsubscribe).toHaveBeenCalledWith('sub-term-1', undefined);
  });
});

describe('LiveTerminalsClient.subscribeEvents output cursors (PROTOCOL §5.13)', () => {
  type Notify = (n: { method: string; params?: unknown }) => void;
  const BOOT = 'boot-1';

  function cursorEvent(subscriptionId: string, text: string, start: number) {
    return {
      method: 'events.event',
      params: {
        subscriptionId,
        event: {
          type: 'terminal:data',
          data: {
            terminalId: 'term-1',
            chunk: btoa(text),
            daemonBootId: BOOT,
            startOffset: String(start),
            endOffset: String(start + text.length),
          },
        },
      },
    };
  }

  function snapshot(text: string, start: number) {
    return {
      terminalId: 'term-1',
      data: btoa(text),
      daemonBootId: BOOT,
      startOffset: String(start),
      endOffset: String(start + text.length),
    };
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  function setup() {
    let notify: Notify | undefined;
    let reconnect: (() => void) | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      notify = cb as Notify;
      return () => {};
    });
    vi.mocked(onBackendReconnected).mockImplementationOnce((cb) => {
      reconnect = cb;
      return () => {};
    });
    const chunks: string[] = [];
    const client = new LiveTerminalsClient();
    const dispose = client.subscribeEvents(
      'term-1',
      { onData: ({ chunk }) => chunks.push(chunk) },
      'ws-1',
    );
    return {
      chunks,
      dispose,
      notify: (n: ReturnType<typeof cursorEvent>) => notify!(n),
      reconnect: () => reconnect!(),
    };
  }

  it('replays output emitted while disconnected once the subscription is restored', async () => {
    const t = setup();
    await settle();
    t.notify(cursorEvent('sub-term-1', 'hello\n', 0));

    mockedSubscribe.mockResolvedValueOnce({ subscriptionId: 'sub-term-2' });
    mockedRequest.mockResolvedValueOnce(snapshot('hello\nmissed while away\n', 0));
    t.reconnect();
    await settle();
    t.notify(cursorEvent('sub-term-2', 'after\n', 24));

    expect(t.chunks.join('')).toBe('hello\nmissed while away\nafter\n');
  });

  it('holds live output that arrives during reconnect recovery until the missed range is written', async () => {
    const t = setup();
    await settle();
    t.notify(cursorEvent('sub-term-1', 'a', 0));

    let resolveBuffer: (value: unknown) => void = () => {};
    mockedSubscribe.mockResolvedValueOnce({ subscriptionId: 'sub-term-2' });
    mockedRequest.mockImplementationOnce(() => new Promise((resolve) => (resolveBuffer = resolve)));
    t.reconnect();
    await settle();
    t.notify(cursorEvent('sub-term-2', 'cd', 2));
    resolveBuffer(snapshot('abc', 0));
    await settle();

    expect(t.chunks.join('')).toBe('abcd');
  });

  it('fills a gap in live events from an uncapped terminal.getBuffer', async () => {
    const t = setup();
    await settle();
    mockedRequest.mockResolvedValueOnce(snapshot('abcdefghi', 0));
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.notify(cursorEvent('sub-term-1', 'ghi', 6));
    await settle();

    expect(t.chunks.join('')).toBe('abcdefghi');
    expect(mockedRequest).toHaveBeenCalledWith('terminal.getBuffer', {
      terminalId: 'term-1',
      workspaceId: 'ws-1',
    });
  });

  it('writes overlapping and repeated ranges only once', async () => {
    const t = setup();
    await settle();
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.notify(cursorEvent('sub-term-1', 'bcde', 1));

    expect(t.chunks.join('')).toBe('abcde');
    expect(mockedRequest).not.toHaveBeenCalled();
  });

  it('marks output that is no longer retained instead of silently joining across the gap', async () => {
    const t = setup();
    await settle();
    mockedRequest.mockResolvedValueOnce(snapshot('KLMNO', 10));
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.notify(cursorEvent('sub-term-1', 'NO', 13));
    await settle();

    const output = t.chunks.join('');
    expect(output.startsWith('abc')).toBe(true);
    expect(output).toContain('output truncated');
    expect(output.endsWith('KLMNO')).toBe(true);
  });

  it('replays retained output after subscribing when given a fresh cursor', async () => {
    let notify: Notify | undefined;
    mockedOnNotification.mockImplementationOnce((cb) => {
      notify = cb as Notify;
      return () => {};
    });
    let resolveBuffer: (value: unknown) => void = () => {};
    mockedRequest.mockImplementationOnce(() => new Promise((resolve) => (resolveBuffer = resolve)));
    const chunks: string[] = [];
    new LiveTerminalsClient().subscribeEvents(
      'term-1',
      { onData: ({ chunk }) => chunks.push(chunk) },
      'ws-1',
      { cursor: {} },
    );
    await settle();
    notify!(cursorEvent('sub-term-1', 'live', 7));
    resolveBuffer(snapshot('history', 0));
    await settle();

    expect(chunks.join('')).toBe('historylive');
    expect(mockedSubscribe.mock.invocationCallOrder[0]).toBeLessThan(
      mockedRequest.mock.invocationCallOrder[0],
    );
  });

  it('resumes a later subscription from the shared cursor without repeating output', async () => {
    mockedOnNotification.mockReturnValue(() => {});
    const cursor = {};
    const chunks: string[] = [];
    const client = new LiveTerminalsClient();
    mockedRequest.mockResolvedValueOnce(snapshot('abc', 0));
    const first = client.subscribeEvents(
      'term-1',
      { onData: ({ chunk }) => chunks.push(chunk) },
      'ws-1',
      { cursor },
    );
    await settle();
    first();

    mockedRequest.mockResolvedValueOnce(snapshot('abcdef', 0));
    client.subscribeEvents('term-1', { onData: ({ chunk }) => chunks.push(chunk) }, 'ws-1', {
      cursor,
    });
    await settle();

    expect(chunks.join('')).toBe('abcdef');
  });

  it('keeps a multibyte character whole when it is split across two subscriptions', async () => {
    mockedOnNotification.mockReturnValue(() => {});
    const bytes = new TextEncoder().encode('é!');
    const chunks: string[] = [];
    const cursor = {};
    const client = new LiveTerminalsClient();
    const head = String.fromCharCode(bytes[0]);
    mockedRequest.mockResolvedValueOnce({
      terminalId: 'term-1',
      data: btoa(head),
      daemonBootId: BOOT,
      startOffset: '0',
      endOffset: '1',
    });
    const first = client.subscribeEvents(
      'term-1',
      { onData: ({ chunk }) => chunks.push(chunk) },
      'ws-1',
      { cursor },
    );
    await settle();
    first();

    mockedRequest.mockResolvedValueOnce({
      terminalId: 'term-1',
      data: btoa(String.fromCharCode(...bytes)),
      daemonBootId: BOOT,
      startOffset: '0',
      endOffset: String(bytes.length),
    });
    client.subscribeEvents('term-1', { onData: ({ chunk }) => chunks.push(chunk) }, 'ws-1', {
      cursor,
    });
    await settle();

    expect(chunks.join('')).toBe('é!');
  });

  it('restores retained output once from a daemon that sends no cursor fields', async () => {
    mockedOnNotification.mockReturnValue(() => {});
    const chunks: string[] = [];
    const cursor = {};
    const client = new LiveTerminalsClient();
    mockedRequest.mockResolvedValue({ data: btoa('legacy history\n') });
    const first = client.subscribeEvents(
      'term-1',
      { onData: ({ chunk }) => chunks.push(chunk) },
      'ws-1',
      { cursor },
    );
    await settle();
    first();
    client.subscribeEvents('term-1', { onData: ({ chunk }) => chunks.push(chunk) }, 'ws-1', {
      cursor,
    });
    await settle();
    mockedRequest.mockReset();

    expect(chunks.join('')).toBe('legacy history\n');
  });

  it('does not read the buffer for a subscriber without an output handler', async () => {
    const t = setup();
    await settle();
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.dispose();
    new LiveTerminalsClient().subscribeEvents('term-1', { onExit: vi.fn() }, 'ws-1', {
      cursor: {},
    });
    await settle();

    expect(mockedRequest).not.toHaveBeenCalled();
  });

  it('marks a daemon restart and restarts from the new session snapshot', async () => {
    const t = setup();
    await settle();
    t.notify(cursorEvent('sub-term-1', 'old boot', 0));
    mockedRequest.mockResolvedValueOnce({ ...snapshot('new!', 0), daemonBootId: 'boot-2' });
    const fresh = cursorEvent('sub-term-1', '!', 3);
    fresh.params.event.data.daemonBootId = 'boot-2';
    t.notify(fresh);
    await settle();

    const output = t.chunks.join('');
    expect(output.startsWith('old boot')).toBe(true);
    expect(output).toContain('output truncated');
    expect(output.endsWith('new!')).toBe(true);
  });

  it('keeps a gap open when the buffer read fails, then fills it after reconnect', async () => {
    const t = setup();
    await settle();
    mockedRequest.mockRejectedValueOnce(new Error('socket closed'));
    t.notify(cursorEvent('sub-term-1', 'abc', 0));
    t.notify(cursorEvent('sub-term-1', 'ghi', 6));
    await settle();
    expect(t.chunks.join('')).toBe('abc');

    mockedSubscribe.mockResolvedValueOnce({ subscriptionId: 'sub-term-2' });
    mockedRequest
      .mockResolvedValueOnce(snapshot('', 9))
      .mockResolvedValueOnce(snapshot('abcdefghi', 0));
    t.reconnect();
    await settle();

    expect(t.chunks.join('')).toBe('abcdefghi');
  });

  it('skips the full buffer read when a resumed cursor missed nothing', async () => {
    mockedOnNotification.mockReturnValue(() => {});
    const cursor = {};
    const client = new LiveTerminalsClient();
    mockedRequest.mockResolvedValueOnce(snapshot('abc', 0));
    const first = client.subscribeEvents('term-1', { onData: vi.fn() }, 'ws-1', { cursor });
    await settle();
    first();

    mockedRequest.mockResolvedValueOnce(snapshot('', 3));
    client.subscribeEvents('term-1', { onData: vi.fn() }, 'ws-1', { cursor });
    await settle();

    expect(mockedRequest.mock.calls.at(-1)).toEqual([
      'terminal.getBuffer',
      { terminalId: 'term-1', workspaceId: 'ws-1', maxBytes: 0 },
    ]);
    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });
});

it('keeps an explicit terminal origin for write, resize, buffer replay and kill', async () => {
  mockedRequest.mockResolvedValue({ data: btoa('saved output') });
  const client = new LiveTerminalsClient();
  await client.write('term-a', 'x', 'workspace-a');
  await client.resize('term-a', 90, 30, 'workspace-a');
  expect(await client.getBuffer('term-a', 512, 'workspace-a')).toBe('saved output');
  await client.kill('term-a', 'workspace-a');
  expect(mockedRequest.mock.calls).toEqual([
    ['terminal.write', { terminalId: 'term-a', data: btoa('x'), workspaceId: 'workspace-a' }],
    ['terminal.resize', { terminalId: 'term-a', cols: 90, rows: 30, workspaceId: 'workspace-a' }],
    ['terminal.getBuffer', { terminalId: 'term-a', maxBytes: 512, workspaceId: 'workspace-a' }],
    ['terminal.kill', { terminalId: 'term-a', workspaceId: 'workspace-a' }],
  ]);
});

it('retains terminal subscription origin across reconnect and late disposal', async () => {
  const replies: Array<(value: { subscriptionId: string }) => void> = [];
  mockedSubscribe.mockImplementation(() => new Promise((resolve) => replies.push(resolve)));
  mockedOnNotification.mockReturnValue(() => {});
  const client = new LiveTerminalsClient();
  const dispose = client.subscribeEvents('term-a', {}, 'workspace-a');
  const reconnect = vi.mocked(onBackendReconnected).mock.calls.at(-1)![0];
  reconnect();
  replies[1]({ subscriptionId: 'new' });
  await Promise.resolve();
  replies[0]({ subscriptionId: 'old' });
  await Promise.resolve();
  dispose();
  expect(mockedUnsubscribe.mock.calls).toEqual([
    ['old', 'workspace-a'],
    ['new', 'workspace-a'],
  ]);
  expect(
    mockedSubscribe.mock.calls.every(
      ([params]) => (params as { workspaceId: string }).workspaceId === 'workspace-a',
    ),
  ).toBe(true);
});
