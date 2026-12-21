import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DesktopExecutor,
  type DesktopConnection,
  type DesktopNative,
  type DesktopOverlay,
  type DesktopStopReports,
} from './desktop-executor';
import { DesktopNativeAdapter } from './desktop-native';
import { desktopFailure, parseDesktopRequest } from './desktop-validation';
import type { DesktopAction } from '../../../shared/types/desktop';
import type { NativeWindowState } from './desktop-windows';
import type { DesktopForegroundTracker } from './desktop-foreground';

const binding = {
  workspaceId: 'ws',
  agentId: 'agent',
  principalId: 'human',
  connectionEpoch: 'epoch',
};
const session = { ...binding, computerId: 'computer', sessionId: 'session' };
const display = {
  displayId: 'screen',
  width: 3840,
  height: 2160,
  originX: -3840,
  originY: 0,
  scaleFactor: 2,
};
const start = {
  operation: 'startControl',
  ...session,
  agentName: 'Worker',
  leaseMs: 15000,
  stopReportToken: 'a'.repeat(43),
};
const error = (code: string, execution?: string) => ({
  data: { code, ...(execution ? { execution } : {}) },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function setup() {
  let now = 100;
  const native: DesktopNative = {
    identity: vi.fn<DesktopNative['identity']>(async () => ({
      computerId: 'computer',
      computerName: 'Mac',
      platform: 'macos',
    })),
    acquire: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    check: vi.fn(async () => {}),
    validateExclusion: vi.fn(async () => {}),
    layout: vi.fn(async () => [{ ...display }]),
    capture: vi.fn(async () => [{ ...display, data: 'png' }]),
    windows: vi.fn(async (): Promise<NativeWindowState> => ({ windows: [] })),
    focusWindow: vi.fn(async () => {}),
    frontmostPid: vi.fn(async () => undefined),
    input: vi.fn(async (_a, _d, check) => {
      check(true);
    }),
  };
  const overlay: DesktopOverlay = {
    activate: vi.fn(async () => {}),
    deactivate: vi.fn(async () => {}),
    pulse: vi.fn(),
    agentInput: vi.fn(),
    restoreFocus: vi.fn(async () => {}),
    unhideWindows: vi.fn(),
    excludedWindows: () => ['123'],
  };
  const reports: DesktopStopReports = {
    retain: vi.fn(async () => {}),
    queue: vi.fn(async () => {}),
  };
  const connection: DesktopConnection = {
    backendId: 'backend',
    saveAsset: vi.fn(async () => ({ assetId: 'asset', url: 'workspace-asset://ws/asset' })),
    revoke: vi.fn(async () => ({})),
  };
  const executor = new DesktopExecutor(native, overlay, reports, () => now);
  const handle = (p: unknown) => executor.handle(connection, p);
  const activate = async () => {
    await handle({ operation: 'prepare', ...binding });
    return handle(start);
  };
  let sequence = 0;
  const prepare = async (action: DesktopAction) => {
    const seq = ++sequence;
    const result = (await handle({
      operation: 'prepareCommand',
      ...session,
      commandId: `c${seq}`,
      sequence: seq,
      action,
    })) as { deadlineId: string };
    return {
      operation: 'execute',
      ...session,
      commandId: `c${seq}`,
      sequence: seq,
      deadlineId: result.deadlineId,
    };
  };
  return {
    executor,
    handle,
    activate,
    prepare,
    native,
    overlay,
    reports,
    connection,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
afterEach(() => vi.restoreAllMocks());

describe('desktop display selection', () => {
  it('lists metadata without capture and permits an empty display list', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.layout).mockResolvedValue([]);
    await expect(t.handle(await t.prepare({ kind: 'listDisplay' }))).resolves.toMatchObject({
      result: { layoutId: expect.any(String), displays: [] },
    });
    expect(t.native.capture).not.toHaveBeenCalled();
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
    await expect(t.prepare({ kind: 'screenshot' })).rejects.toMatchObject(
      error('desktop-display-unavailable', 'not_started'),
    );
    await t.executor.invalidate('agent_end');
  });
  it('lists current metadata when topology changes after preparation', async () => {
    const t = setup();
    await t.activate();
    const ticket = await t.prepare({ kind: 'listDisplay' });
    const latest = [{ ...display, width: 2160, height: 3840 }];
    vi.mocked(t.native.layout).mockResolvedValue(latest);
    await expect(t.handle(ticket)).resolves.toMatchObject({ result: { displays: latest } });
    expect(t.native.capture).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
  it('requires selection on multiple displays and captures only the selected display', async () => {
    const t = setup();
    const second = { ...display, displayId: 'second', originX: 0 };
    vi.mocked(t.native.layout).mockResolvedValue([display, second]);
    await t.activate();
    await expect(t.prepare({ kind: 'screenshot' })).rejects.toMatchObject(
      error('desktop-display-selection-required', 'not_started'),
    );
    await expect(t.prepare({ kind: 'screenshot', displayId: 'missing' })).rejects.toMatchObject(
      error('desktop-display-unavailable', 'not_started'),
    );
    expect(t.native.capture).not.toHaveBeenCalled();
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
    vi.mocked(t.native.capture).mockResolvedValue([{ ...second, data: 'png' }]);
    const result = (await t.handle(
      await t.prepare({ kind: 'screenshot', displayId: 'second' }),
    )) as { result: { displays: unknown[] } };
    expect(result.result.displays).toHaveLength(1);
    expect(t.native.capture).toHaveBeenCalledWith(['123'], expect.any(AbortSignal), second, [
      display,
      second,
    ]);
    expect(t.connection.saveAsset).toHaveBeenCalledTimes(1);
    await t.executor.invalidate('agent_end');
  });
  it('uses list metadata for single-display pointers and rejects ambiguous pointers', async () => {
    const t = setup();
    await t.activate();
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    for (const action of [
      { kind: 'click', x: 1, y: 2 },
      { kind: 'scroll', x: 1, y: 2, deltaX: 0, deltaY: 10 },
      { kind: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    ] as const)
      await t.handle(await t.prepare({ ...action, layoutId: listed.result.layoutId }));
    expect(t.native.input).toHaveBeenCalledTimes(3);
    const second = { ...display, displayId: 'second' };
    vi.mocked(t.native.layout).mockResolvedValue([display, second]);
    const next = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    await expect(
      t.prepare({ kind: 'click', x: 1, y: 2, layoutId: next.result.layoutId }),
    ).rejects.toMatchObject(error('desktop-display-selection-required'));
    await t.executor.invalidate('agent_end');
  });
  it('rejects topology changes between preparation and execution without capture or input', async () => {
    const t = setup();
    await t.activate();
    const ticket = await t.prepare({ kind: 'screenshot' });
    vi.mocked(t.native.layout).mockResolvedValue([{ ...display, scaleFactor: 1 }]);
    await expect(t.handle(ticket)).rejects.toMatchObject(
      error('desktop-stale-layout', 'not_started'),
    );
    expect(t.native.capture).not.toHaveBeenCalled();
    expect(t.native.input).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
  it.each(['move', 'click', 'scroll', 'drag'] as const)(
    'rejects missing selection for multi-display %s without input',
    async (kind) => {
      const t = setup();
      await t.activate();
      vi.mocked(t.native.layout).mockResolvedValue([display, { ...display, displayId: 'second' }]);
      const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
        result: { layoutId: string };
      };
      const action: Extract<DesktopAction, { kind: typeof kind }> =
        kind === 'drag'
          ? { kind, layoutId: listed.result.layoutId, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }
          : kind === 'scroll'
            ? { kind, layoutId: listed.result.layoutId, x: 0, y: 0, deltaX: 0, deltaY: 1 }
            : { kind, layoutId: listed.result.layoutId, x: 0, y: 0 };
      await expect(t.prepare(action)).rejects.toMatchObject(
        error('desktop-display-selection-required', 'not_started'),
      );
      await expect(t.prepare({ ...action, displayId: 'missing' })).rejects.toMatchObject(
        error('desktop-display-unavailable', 'not_started'),
      );
      expect(t.native.input).not.toHaveBeenCalled();
      expect(t.native.capture).not.toHaveBeenCalled();
      expect(t.connection.saveAsset).not.toHaveBeenCalled();
      expect(t.overlay.pulse).not.toHaveBeenCalled();
      await t.executor.invalidate('agent_end');
    },
  );
  it('rejects unexpected extra native images without publishing any asset', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.capture).mockResolvedValue([
      { ...display, data: 'png' },
      { ...display, displayId: 'foreign', data: 'private' },
    ]);
    await expect(t.handle(await t.prepare({ kind: 'screenshot' }))).rejects.toMatchObject(
      error('desktop-execution-failed'),
    );
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
  });
  it('requires active authority for listing and rejects stale screenshot layout tokens', async () => {
    const t = setup();
    await expect(t.prepare({ kind: 'listDisplay' })).rejects.toMatchObject(
      error('desktop-not-active'),
    );
    await t.activate();
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    vi.mocked(t.native.layout).mockResolvedValue([{ ...display, width: 2160, height: 3840 }]);
    await expect(
      t.prepare({
        kind: 'screenshot',
        displayId: display.displayId,
        layoutId: listed.result.layoutId,
      }),
    ).rejects.toMatchObject(error('desktop-stale-layout', 'not_started'));
    expect(t.native.capture).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
  it('reserves preparation while topology is read and rejects late preparation after Stop', async () => {
    const t = setup();
    await t.activate();
    const wait = deferred<(typeof display)[]>();
    vi.mocked(t.native.layout).mockReturnValue(wait.promise);
    const pending = t.prepare({ kind: 'screenshot' });
    await expect(t.prepare({ kind: 'listDisplay' })).rejects.toMatchObject(error('desktop-busy'));
    await t.executor.stop('session');
    wait.resolve([display]);
    await expect(pending).rejects.toMatchObject(error('desktop-not-active'));
    expect(t.native.capture).not.toHaveBeenCalled();
  });
  it('rejects pointer hotplug between preparation and execution', async () => {
    const t = setup();
    await t.activate();
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    const ticket = await t.prepare({ kind: 'click', layoutId: listed.result.layoutId, x: 0, y: 0 });
    vi.mocked(t.native.layout).mockResolvedValue([
      display,
      { ...display, displayId: 'new-screen' },
    ]);
    await expect(t.handle(ticket)).rejects.toMatchObject(
      error('desktop-stale-layout', 'not_started'),
    );
    expect(t.native.input).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
  it('sends selected-only capture and topology guards through the shared native adapter', async () => {
    const request = vi.fn(async (op: string, _params?: Record<string, unknown>) =>
      op === 'capture' ? [{ ...display, data: 'png' }] : op === 'layout' ? [] : { ok: true },
    );
    const adapter = new DesktopNativeAdapter(request);
    const signal = new AbortController().signal;
    expect(await adapter.layout()).toEqual([]);
    await adapter.capture(['overlay'], signal, display, [display]);
    expect(request).toHaveBeenCalledWith('capture', {
      excludedWindows: ['overlay'],
      display,
      layout: [display],
    });
    await adapter.input(
      { kind: 'click', x: 0, y: 0, layoutId: 'layout' },
      display,
      () => {},
      signal,
      [display],
    );
    for (const [op, params] of request.mock.calls) {
      if (op === 'move' || op === 'button') expect(params).toMatchObject({ layout: [display] });
    }
    expect(request).toHaveBeenLastCalledWith('releaseInput');
  });
  it('withholds a capture if topology changes during native capture', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.capture).mockImplementation(async () => {
      vi.mocked(t.native.layout).mockResolvedValue([]);
      return [{ ...display, data: 'png' }];
    });
    await expect(t.handle(await t.prepare({ kind: 'screenshot' }))).rejects.toMatchObject(
      error('desktop-stale-layout'),
    );
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
  });
});

describe('desktop executor authority and command tickets', () => {
  it('binds a consent claimant to its own preparation and connection epoch', async () => {
    const t = setup();
    const claimant = { ...t.connection };
    await t.handle({ operation: 'prepare', ...binding });
    expect(t.native.acquire).not.toHaveBeenCalled();
    expect(t.overlay.activate).not.toHaveBeenCalled();
    // A fallback client's preparation cannot authorize the client that won Allow.
    await expect(t.executor.handle(claimant, start)).rejects.toMatchObject(error('forbidden'));
    await t.executor.handle(claimant, {
      operation: 'prepare',
      ...binding,
      connectionEpoch: 'claimant-epoch',
    });
    await expect(t.executor.handle(claimant, start)).rejects.toMatchObject(error('forbidden'));
    await expect(
      t.executor.handle(claimant, { ...start, connectionEpoch: 'claimant-epoch' }),
    ).resolves.toMatchObject({ ready: true });
    await expect(
      t.handle({ operation: 'renew', ...session, leaseMs: 15000 }),
    ).rejects.toMatchObject(error('forbidden'));
    await t.executor.invalidate('agent_end');
  });
  it('keeps a successor blocked until cancelled native work has settled', async () => {
    const t = setup();
    await t.activate();
    const wait = deferred<void>();
    vi.mocked(t.native.input).mockReturnValue(wait.promise);
    const pending = t.handle(await t.prepare({ kind: 'type', text: 'x' }));
    await vi.waitFor(() => expect(t.native.input).toHaveBeenCalled());
    await t.executor.stop('session');
    await expect(t.handle({ ...start, sessionId: 'successor' })).rejects.toMatchObject(
      error('desktop-busy'),
    );
    wait.resolve();
    await expect(pending).rejects.toMatchObject(error('desktop-not-active'));
    await expect(t.handle({ ...start, sessionId: 'successor' })).resolves.toMatchObject({
      ready: true,
      sessionId: 'successor',
    });
    await t.executor.stop('session');
    await expect(
      t.handle({ operation: 'renew', ...session, sessionId: 'successor', leaseMs: 15000 }),
    ).resolves.toMatchObject({ renewed: true });
    await t.executor.invalidate('agent_end');
  });
  it('requires preparation and locally completed readiness, including overlay exclusion', async () => {
    const t = setup();
    await expect(t.handle(start)).rejects.toMatchObject(error('forbidden'));
    expect(t.native.acquire).not.toHaveBeenCalled();
    expect(await t.activate()).toEqual({
      ready: true,
      computerId: 'computer',
      sessionId: 'session',
    });
    expect(t.native.validateExclusion).toHaveBeenCalledWith(['123']);
    expect(t.reports.retain).toHaveBeenCalledWith(
      expect.objectContaining({ backendId: 'backend', stopReportToken: 'a'.repeat(43) }),
    );
    await t.executor.invalidate('agent_end');
  });
  it('admits only one activation across backend connections, including during readiness', async () => {
    const t = setup();
    const wait = deferred<void>();
    vi.mocked(t.native.acquire).mockReturnValue(wait.promise);
    await t.handle({ operation: 'prepare', ...binding });
    const active = t.handle(start);
    const other = { ...t.connection };
    await t.executor.handle(other, { operation: 'prepare', ...binding });
    await expect(t.executor.handle(other, { ...start, sessionId: 'second' })).rejects.toMatchObject(
      error('desktop-busy'),
    );
    wait.resolve();
    await active;
    await t.executor.invalidate('agent_end');
  });
  it('does not execute on preparation, consumes once, and rejects foreign authority', async () => {
    const t = setup();
    await t.activate();
    const command = await t.prepare({ kind: 'type', text: '秘密🙂' });
    expect(t.native.input).not.toHaveBeenCalled();
    await expect(t.handle({ ...command, principalId: 'other' })).rejects.toMatchObject(
      error('forbidden', 'not_started'),
    );
    await expect(t.handle(command)).resolves.toEqual({
      commandId: 'c1',
      sequence: 1,
      result: { ok: true },
    });
    await expect(t.handle(command)).rejects.toMatchObject(
      error('desktop-stale-command', 'not_started'),
    );
    expect(t.native.input).toHaveBeenCalledTimes(1);
    await t.executor.invalidate('agent_end');
  });
  it('expires at exact original deadline despite renewal; never retries consumed tickets', async () => {
    const t = setup();
    await t.activate();
    const command = await t.prepare({ kind: 'type', text: 'x' });
    t.advance(9000);
    await t.handle({ operation: 'renew', ...session, leaseMs: 15000 });
    t.advance(1000);
    await expect(t.handle(command)).rejects.toMatchObject(
      error('desktop-command-expired', 'not_started'),
    );
    await expect(t.handle(command)).rejects.toMatchObject(
      error('desktop-command-expired', 'not_started'),
    );
    const newer = await t.prepare({ kind: 'type', text: 'new' });
    await expect(t.handle(command)).rejects.toMatchObject(
      error('desktop-command-expired', 'not_started'),
    );
    await t.handle(newer);
    expect(t.native.input).toHaveBeenCalledTimes(1);
    await t.executor.invalidate('agent_end');
  });
  it('rejects duplicate preparation without extending its lifetime', async () => {
    const t = setup();
    await t.activate();
    await t.prepare({ kind: 'screenshot' });
    await expect(
      t.handle({
        operation: 'prepareCommand',
        ...session,
        sequence: 1,
        commandId: 'c1',
        action: { kind: 'screenshot' },
      }),
    ).rejects.toMatchObject(error('desktop-stale-command'));
    await expect(t.prepare({ kind: 'screenshot' })).rejects.toMatchObject(error('desktop-busy'));
    await t.executor.invalidate('agent_end');
  });
  it('invalidates immediately on disconnect and requires fresh preparation after reconnect', async () => {
    const t = setup();
    await t.activate();
    const command = await t.prepare({ kind: 'type', text: 'x' });
    t.executor.disconnect(t.connection);
    await expect(t.handle(command)).rejects.toMatchObject(error('desktop-not-active'));
    await expect(t.handle(start)).rejects.toMatchObject(error('forbidden'));
    expect(t.native.input).not.toHaveBeenCalled();
    expect(t.native.release).toHaveBeenCalled();
  });
  it('rejects a preparation response that races connection replacement', async () => {
    const t = setup();
    const wait = deferred<{ computerId: string; computerName: string; platform: 'macos' }>();
    vi.mocked(t.native.identity).mockReturnValue(wait.promise);
    const pending = t.handle({ operation: 'prepare', ...binding });
    t.executor.disconnect(t.connection);
    wait.resolve({ computerId: 'computer', computerName: 'Mac', platform: 'macos' });
    await expect(pending).rejects.toMatchObject(error('desktop-offline'));
    await expect(t.handle(start)).rejects.toMatchObject(error('forbidden'));
  });
  it('ends authority immediately when OS permissions disappear during renewal', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.check).mockRejectedValue(new Error('permission lost'));
    await expect(t.handle({ operation: 'renew', ...session, leaseMs: 15000 })).rejects.toThrow();
    await expect(t.prepare({ kind: 'type', text: 'x' })).rejects.toMatchObject(
      error('desktop-not-active'),
    );
  });
  it('fails closed on clock regression and an expired lease', async () => {
    for (const delta of [-1, 15000]) {
      const t = setup();
      await t.activate();
      const command = await t.prepare({ kind: 'screenshot' });
      t.advance(delta);
      await expect(t.handle(command)).rejects.toMatchObject(
        error(delta < 0 ? 'desktop-deadline-unavailable' : 'desktop-not-active'),
      );
      expect(t.native.capture).not.toHaveBeenCalled();
    }
  });
  it('withholds capture results and pulse when Stop races asset persistence', async () => {
    const t = setup();
    await t.activate();
    const wait = deferred<{ assetId: string; url: string }>();
    vi.mocked(t.connection.saveAsset).mockReturnValue(wait.promise);
    const command = await t.prepare({ kind: 'screenshot' });
    const result = t.handle(command);
    await vi.waitFor(() => expect(t.connection.saveAsset).toHaveBeenCalled());
    await t.executor.stop('session');
    wait.resolve({ assetId: 'asset', url: 'workspace-asset://ws/asset' });
    await expect(result).rejects.toMatchObject(error('desktop-not-active', 'partial'));
    expect(t.overlay.pulse).not.toHaveBeenCalled();
    expect(t.reports.queue).toHaveBeenCalledTimes(1);
  });
  it('rejects failed or noncanonical assets and never pulses on failure', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.connection.saveAsset).mockResolvedValue({
      assetId: 'asset',
      url: '/tmp/private.png',
    });
    await expect(t.handle(await t.prepare({ kind: 'screenshot' }))).rejects.toMatchObject(
      error('desktop-execution-failed'),
    );
    expect(t.overlay.pulse).not.toHaveBeenCalled();
  });
  it('maps right double clicks only against a current captured display and rejects changed layout', async () => {
    const t = setup();
    await t.activate();
    const capture = (await t.handle(await t.prepare({ kind: 'screenshot' }))) as {
      result: { layoutId: string };
    };
    const action: DesktopAction = {
      kind: 'click',
      displayId: 'screen',
      layoutId: capture.result.layoutId,
      x: 3839,
      y: 2159,
      button: 'right',
      clickCount: 2,
    };
    await t.handle(await t.prepare(action));
    expect(t.native.input).toHaveBeenCalledWith(
      action,
      display,
      expect.any(Function),
      expect.any(AbortSignal),
      [display],
      undefined,
    );
    vi.mocked(t.native.layout).mockResolvedValue([{ ...display, scaleFactor: 1 }]);
    await expect(t.prepare(action)).rejects.toMatchObject(
      error('desktop-stale-layout', 'not_started'),
    );
    await t.executor.invalidate('agent_end');
  });
  it('local Stop succeeds at invalidation even if its notification cannot be persisted', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.reports.queue).mockRejectedValue(new Error('disk full'));
    const command = await t.prepare({ kind: 'type', text: 'x' });
    await expect(t.executor.stop('session')).rejects.toThrow('disk full');
    await expect(t.handle(command)).rejects.toMatchObject(error('desktop-not-active'));
    expect(t.native.release).toHaveBeenCalled();
    expect(t.overlay.deactivate).toHaveBeenCalledWith('session');
  });
  it('returns partial if a command expires between native steps', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.input).mockImplementation(async (_a, _d, check) => {
      check(true);
      t.advance(10000);
      check();
    });
    await expect(
      t.handle(await t.prepare({ kind: 'keypress', key: 'Enter' })),
    ).rejects.toMatchObject(error('desktop-command-expired', 'partial'));
    expect(t.native.release).toHaveBeenCalled();
  });
});

describe('desktop startup failure authority', () => {
  it('waits for cleanup, preserves the structured start error and fences late callbacks from a successor', async () => {
    const t = setup();
    const release = deferred<void>();
    const entered = deferred<void>();
    const failure = desktopFailure(
      'desktop-execution-failed',
      'Overlay readiness refused',
      'not_started',
    );
    let invalidate!: Parameters<DesktopOverlay['activate']>[2];
    vi.mocked(t.native.release).mockImplementationOnce(() => release.promise);
    vi.mocked(t.overlay.activate).mockImplementationOnce(async (_session, _stop, ended) => {
      invalidate = ended;
      ended('executor_failed');
      entered.resolve();
      throw failure;
    });
    let settled = false;
    const pending = t.activate().catch((error) => {
      settled = true;
      return error;
    });
    await entered.promise;
    expect(vi.mocked(t.native.acquire).mock.calls[0][0].aborted).toBe(true);
    await expect(t.handle({ ...start, sessionId: 'successor' })).rejects.toMatchObject(
      error('desktop-busy'),
    );
    expect(settled).toBe(false);
    expect(t.connection.revoke).not.toHaveBeenCalled();
    release.resolve();
    expect(await pending).toBe(failure);
    expect(t.connection.revoke).not.toHaveBeenCalled();
    // If the error reply is lost, neither a renewal nor the daemon's later
    // endControl cleanup can revive this locally released session.
    await expect(
      t.handle({ operation: 'renew', ...session, leaseMs: 15000 }),
    ).rejects.toMatchObject(error('desktop-not-active'));
    await expect(t.handle({ operation: 'endControl', ...session })).resolves.toMatchObject({
      ended: false,
    });
    await expect(t.handle({ ...start, sessionId: 'successor' })).resolves.toMatchObject({
      ready: true,
    });
    invalidate('executor_failed');
    await expect(
      t.handle({ operation: 'renew', ...session, sessionId: 'successor', leaseMs: 15000 }),
    ).resolves.toMatchObject({ renewed: true });
    expect(t.native.release).toHaveBeenCalledOnce();
    await t.executor.invalidate('agent_end', false);
  });

  it('continues reporting executor failures after activation', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.overlay.activate).mock.calls[0][2]('executor_failed');
    await t.executor.invalidate('executor_failed');
    expect(t.connection.revoke).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'ws',
      sessionId: 'session',
      reason: 'executor_failed',
    });
    expect(t.reports.queue).not.toHaveBeenCalled();
    await expect(
      t.handle({ operation: 'renew', ...session, leaseMs: 15000 }),
    ).rejects.toMatchObject(error('desktop-not-active'));
  });

  it.each(['user_stop', 'screen_locked', 'lease_expired', 'disconnected'] as const)(
    'preserves %s during readiness and refuses late readiness completion',
    async (reason) => {
      const t = setup();
      const entered = deferred<void>();
      const ready = deferred<void>();
      let stop!: () => void;
      let invalidate!: Parameters<DesktopOverlay['activate']>[2];
      vi.mocked(t.overlay.activate).mockImplementationOnce(async (_session, stopped, ended) => {
        stop = stopped;
        invalidate = ended;
        entered.resolve();
        await ready.promise;
      });
      const pending = t.activate().catch((error) => error);
      await entered.promise;
      if (reason === 'user_stop') stop();
      else if (reason === 'disconnected') t.executor.disconnect(t.connection);
      else if (reason === 'lease_expired') {
        t.advance(15000);
        await expect(
          t.handle({ operation: 'renew', ...session, leaseMs: 15000 }),
        ).rejects.toMatchObject(error('desktop-not-active'));
      } else invalidate(reason);
      await t.executor.invalidate(reason, false);
      expect(vi.mocked(t.native.acquire).mock.calls[0][0].aborted).toBe(true);
      ready.resolve();
      expect(await pending).toMatchObject(error('desktop-not-active'));
      expect(t.native.validateExclusion).not.toHaveBeenCalled();
      expect(t.native.input).not.toHaveBeenCalled();
      if (reason === 'user_stop') {
        expect(t.reports.queue).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ sessionId: 'session' }),
        );
        expect(t.connection.revoke).not.toHaveBeenCalled();
      } else if (reason === 'disconnected') {
        expect(t.reports.queue).not.toHaveBeenCalled();
        expect(t.connection.revoke).not.toHaveBeenCalled();
      } else {
        expect(t.connection.revoke).toHaveBeenCalledExactlyOnceWith({
          workspaceId: 'ws',
          sessionId: 'session',
          reason,
        });
        expect(t.reports.queue).not.toHaveBeenCalled();
      }
    },
  );
});

describe('cursor-only movement', () => {
  const point = { kind: 'move' as const, x: 12, y: 24, layoutId: 'layout' };
  async function prepareMove(t: ReturnType<typeof setup>) {
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    return t.prepare({ ...point, layoutId: listed.result.layoutId });
  }
  it('executes an authorized move through the real adapter without any button operation', async () => {
    const t = setup();
    const request = vi.fn(async () => ({ ok: true }));
    const adapter = new DesktopNativeAdapter(request);
    vi.mocked(t.native.input).mockImplementation(adapter.input.bind(adapter));
    await t.activate();
    const ticket = await prepareMove(t);
    await expect(t.handle(ticket)).resolves.toMatchObject({ result: { ok: true } });
    expect(request.mock.calls).toEqual([
      ['move', { display, x: 12, y: 24, layout: [display] }],
      ['releaseInput'],
    ]);
    expect(t.native.capture).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end', false);
  });
  it('requires explicit active authority and rejects a changed connection epoch', async () => {
    const t = setup();
    await expect(t.prepare(point)).rejects.toMatchObject(error('desktop-not-active'));
    expect(t.native.acquire).not.toHaveBeenCalled();
    await t.activate();
    const ticket = await prepareMove(t);
    await expect(t.handle({ ...ticket, connectionEpoch: 'old' })).rejects.toMatchObject(
      error('forbidden'),
    );
    expect(t.native.input).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end', false);
  });
  it.each(['stop', 'expired', 'layout'] as const)(
    'rejects %s before native movement',
    async (cause) => {
      const t = setup();
      await t.activate();
      const ticket = await prepareMove(t);
      if (cause === 'stop') await t.executor.stop('session');
      if (cause === 'expired') t.advance(10001);
      if (cause === 'layout')
        vi.mocked(t.native.layout).mockResolvedValue([{ ...display, scaleFactor: 1 }]);
      await expect(t.handle(ticket)).rejects.toMatchObject(
        error(
          cause === 'stop'
            ? 'desktop-not-active'
            : cause === 'expired'
              ? 'desktop-command-expired'
              : 'desktop-stale-layout',
        ),
      );
      expect(t.native.input).not.toHaveBeenCalled();
      await t.executor.invalidate('agent_end', false);
    },
  );
  it('rejects stale layout tokens and coordinates beyond screenshot bounds', async () => {
    const t = setup();
    await t.activate();
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    await expect(t.prepare(point)).rejects.toMatchObject(error('desktop-stale-layout'));
    for (const coords of [
      { x: display.width, y: 0 },
      { x: 0, y: display.height },
    ]) {
      await expect(
        t.prepare({ ...point, ...coords, layoutId: listed.result.layoutId }),
      ).rejects.toMatchObject(error('invalid-params'));
    }
    expect(t.native.input).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end', false);
  });
  it.each(['before', 'during'] as const)(
    'honors cancellation %s movement without a button continuation',
    async (when) => {
      const abort = new AbortController();
      const request = vi.fn(async (op: string) => {
        if (when === 'during' && op === 'move') abort.abort();
        return {};
      });
      if (when === 'before') abort.abort();
      await expect(
        new DesktopNativeAdapter(request).input(point, display, () => {}, abort.signal, [display]),
      ).rejects.toThrow();
      expect(request.mock.calls.map(([op]) => op)).toEqual(
        when === 'before' ? ['releaseInput'] : ['move', 'releaseInput'],
      );
    },
  );
  it.each([
    { x: -1 },
    { y: Infinity },
    { layoutId: undefined },
    { button: 'right' },
    { clickCount: 2 },
    { from: { x: 0, y: 0 } },
    { to: { x: 1, y: 1 } },
  ])('rejects malformed move parameters (case %#)', (extra) => {
    expect(() =>
      parseDesktopRequest({
        operation: 'prepareCommand',
        ...session,
        commandId: 'c',
        sequence: 1,
        action: { ...point, ...extra },
      }),
    ).toThrow();
  });
});

describe('strict desktop validation', () => {
  it.each([
    { kind: 'type', text: 'é'.repeat(8193) },
    { kind: 'type', text: '\uD800' },
    { kind: 'keypress', key: 'Enter', modifiers: ['Meta', 'Meta'] },
    { kind: 'keypress', key: 'F25' },
    { kind: 'click', displayId: 'screen', layoutId: 'layout', x: Infinity, y: 0 },
    { kind: 'click', displayId: 'screen', layoutId: 'layout', x: 0, y: 0, button: 'middle' },
    { kind: 'type', text: 'x', command: 'rm -rf /' },
    { kind: 'screenshot', clientId: 'foreign' },
  ])('refuses malformed actions without accepting extra authority (case %#)', (action) => {
    expect(() =>
      parseDesktopRequest({
        operation: 'prepareCommand',
        ...session,
        commandId: 'c',
        sequence: 1,
        action,
      }),
    ).toThrow();
  });
});

describe('native adapter observable step behavior', () => {
  it('reports partial execution when a later native step is refused', async () => {
    const request = vi.fn(async (op: string) => {
      if (op === 'button')
        throw desktopFailure('desktop-os-permission-required', 'Elevated target', 'not_started');
      return {};
    });
    await expect(
      new DesktopNativeAdapter(request).input(
        { kind: 'click', displayId: 'screen', layoutId: 'layout', x: 12, y: 24 },
        display,
        () => {},
        new AbortController().signal,
      ),
    ).rejects.toMatchObject(error('desktop-os-permission-required', 'partial'));
    expect(request.mock.calls.map((c) => c[0])).toEqual(['move', 'button', 'releaseInput']);
  });
  it('emits a right double click at display-local image coordinates', async () => {
    const request = vi.fn(async () => ({}));
    const adapter = new DesktopNativeAdapter(request);
    await adapter.input(
      {
        kind: 'click',
        displayId: 'screen',
        layoutId: 'layout',
        x: 12,
        y: 24,
        button: 'right',
        clickCount: 2,
      },
      display,
      () => {},
      new AbortController().signal,
    );
    expect(request.mock.calls).toEqual([
      ['move', { display, x: 12, y: 24 }],
      ['button', { button: 'right', down: true, clickCount: 1 }],
      ['button', { button: 'right', down: false, clickCount: 1 }],
      ['button', { button: 'right', down: true, clickCount: 2 }],
      ['button', { button: 'right', down: false, clickCount: 2 }],
      ['releaseInput'],
    ]);
  });
  it('releases held keys and executes no continuation after cancellation', async () => {
    const abort = new AbortController();
    const request = vi.fn(async (op: string) => {
      if (op === 'key') abort.abort();
      return {};
    });
    await expect(
      new DesktopNativeAdapter(request).input(
        { kind: 'keypress', key: 'Enter', modifiers: ['Meta'] },
        undefined,
        () => {},
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(request.mock.calls.map((c) => c[0])).toEqual(['validateKey', 'key', 'releaseInput']);
  });
  it('types exact Unicode scalars without clipboard mutation or implicit enter', async () => {
    const request = vi.fn(async () => ({}));
    await new DesktopNativeAdapter(request).input(
      { kind: 'type', text: 'A🙂\n' },
      undefined,
      () => {},
      new AbortController().signal,
    );
    expect(request.mock.calls).toEqual([
      ['text', { text: 'A' }],
      ['text', { text: '🙂' }],
      ['text', { text: '\n' }],
      ['releaseInput'],
    ]);
  });
  it('does not emit drag continuation after revocation and still releases input', async () => {
    const abort = new AbortController();
    let moves = 0;
    const request = vi.fn(async (op: string) => {
      if (op === 'move' && ++moves === 2) abort.abort();
      return {};
    });
    await expect(
      new DesktopNativeAdapter(request).input(
        {
          kind: 'drag',
          displayId: 'screen',
          layoutId: 'layout',
          from: { x: 0, y: 0 },
          to: { x: 200, y: 100 },
        },
        display,
        () => {},
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(request.mock.calls.map((c) => c[0])).toEqual(['move', 'button', 'move', 'releaseInput']);
  });
});

describe('window-targeted actions', () => {
  // Frames in the selected display's image pixels, front-to-back.
  const w = (handle: string, pid: number, x: number, y: number, width: number, height: number) => ({
    handle,
    pid,
    appName: `app-${pid}`,
    x,
    y,
    width,
    height,
  });
  const safari = w('1', 411, 200, 100, 1600, 1000);
  const slack = w('2', 522, -120, 50, 1400, 900);
  const safari2 = w('3', 411, -120, 50, 1400, 900);
  const safariFront: NativeWindowState = {
    frontmost: { appName: 'Safari', pid: 411, focusedHandle: '1' },
    windows: [safari, slack, safari2],
  };
  const slackFront: NativeWindowState = {
    frontmost: { appName: 'Slack', pid: 522, focusedHandle: '2' },
    windows: [slack, safari, safari2],
  };
  async function targeted() {
    const t = setup();
    const ops: string[] = [];
    const request = vi.fn(async (op: string) => {
      ops.push(op);
      return {};
    });
    const adapter = new DesktopNativeAdapter(request);
    t.native.input = adapter.input.bind(adapter);
    vi.mocked(t.native.windows).mockResolvedValue(safariFront);
    await t.activate();
    const shot = (await t.handle(await t.prepare({ kind: 'screenshot' }))) as {
      result: { windows: { windowId: string; pid: number }[]; frontmost: { windowId: string } };
    };
    const [safariId, slackId, safari2Id] = shot.result.windows.map((x) => x.windowId);
    ops.length = 0;
    vi.mocked(t.native.windows).mockClear();
    const injected = () => ops.filter((op) => !['validateKey', 'releaseInput'].includes(op));
    return { ...t, ops, injected, safariId, slackId, safari2Id, shot: shot.result };
  }
  const mismatch = (reason: string, execution: string) => ({
    data: {
      code: 'desktop-target-mismatch',
      reason,
      execution,
      detail:
        'The target window is not ready for input. Call ws.desktop.focusWindow({ windowId }) if needed, take a new screenshot to confirm the target, then retry.',
    },
    code: -32602,
  });

  it('samples overlay-excluded window metadata on the captured display after capture', async () => {
    const t = await targeted();
    expect(t.shot.frontmost).toEqual({ appName: 'Safari', pid: 411, windowId: t.safariId });
    expect(t.shot.windows.map((x) => x.pid)).toEqual([411, 522, 411]);
    expect(new Set([t.safariId, t.slackId, t.safari2Id]).size).toBe(3);
    await t.executor.invalidate('agent_end');
  });
  it('samples windows after the capture and before publishing the asset', async () => {
    const t = setup();
    await t.activate();
    await t.handle(await t.prepare({ kind: 'screenshot' }));
    const order = (f: unknown) => vi.mocked(f as () => void).mock.invocationCallOrder[0];
    expect(order(t.native.windows)).toBeGreaterThan(order(t.native.capture));
    expect(order(t.native.windows)).toBeLessThan(order(t.connection.saveAsset));
    expect(t.native.windows).toHaveBeenCalledWith(['123'], display, [display]);
    await t.executor.invalidate('agent_end');
  });
  it('fails a screenshot when window enumeration fails instead of returning a partial list', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.windows).mockRejectedValue(
      desktopFailure('desktop-execution-failed', 'Window enumeration failed', 'partial'),
    );
    await expect(t.handle(await t.prepare({ kind: 'screenshot' }))).rejects.toMatchObject(
      error('desktop-execution-failed', 'partial'),
    );
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(t.overlay.pulse).not.toHaveBeenCalled();
  });
  it('types into the frontmost target and refuses with nothing typed when another app is in front', async () => {
    const t = await targeted();
    await expect(
      t.handle(await t.prepare({ kind: 'type', text: 'ok', windowId: t.safariId })),
    ).resolves.toMatchObject({ result: { ok: true } });
    expect(t.injected()).toEqual(['text', 'text']);
    t.ops.length = 0;
    vi.mocked(t.native.windows).mockResolvedValue(slackFront);
    await expect(
      t.handle(await t.prepare({ kind: 'type', text: 'Safari', windowId: t.safariId })),
    ).rejects.toMatchObject(mismatch('not_frontmost', 'not_started'));
    await expect(
      t.handle(await t.prepare({ kind: 'keypress', key: 'Enter', windowId: t.safariId })),
    ).rejects.toMatchObject(mismatch('not_frontmost', 'not_started'));
    expect(t.injected()).toEqual([]);
    expect(t.native.focusWindow).not.toHaveBeenCalled();
    // A mismatch is recoverable: the session stays active.
    expect(t.overlay.deactivate).not.toHaveBeenCalled();
    await expect(
      t.handle(await t.prepare({ kind: 'type', text: 'x', windowId: t.slackId })),
    ).resolves.toMatchObject({ result: { ok: true } });
    await t.executor.invalidate('agent_end');
  });
  it('refuses unknown and other-session window ids as unavailable', async () => {
    const t = await targeted();
    const other = await targeted();
    for (const windowId of ['win-closed', other.safariId])
      await expect(
        t.handle(
          await t.prepare({ kind: 'click', x: 300, y: 200, layoutId: await layoutOf(t), windowId }),
        ),
      ).rejects.toMatchObject(mismatch('window_unavailable', 'not_started'));
    expect(t.injected()).toEqual([]);
    await t.executor.invalidate('agent_end');
  });
  it.each([
    ['outside_window', { x: 100, y: 50 }, 'safari'],
    ['outside_window', { x: 1800, y: 200 }, 'safari'],
    ['obscured', { x: 300, y: 200 }, 'safari2'],
    ['not_frontmost', { x: 50, y: 100 }, 'slack'],
  ] as const)(
    'refuses a %s pointer target with no pointer movement',
    async (reason, point, which) => {
      const t = await targeted();
      const windowId = { safari: t.safariId, slack: t.slackId, safari2: t.safari2Id }[which];
      const layoutId = await layoutOf(t);
      for (const action of [
        { kind: 'click', ...point, layoutId, windowId },
        { kind: 'move', ...point, layoutId, windowId },
        { kind: 'scroll', ...point, deltaX: 0, deltaY: 10, layoutId, windowId },
        { kind: 'drag', from: point, to: { x: 400, y: 400 }, layoutId, windowId },
      ] as DesktopAction[])
        await expect(t.handle(await t.prepare(action))).rejects.toMatchObject(
          mismatch(reason, 'not_started'),
        );
      expect(t.injected()).toEqual([]);
      expect(t.native.windows).toHaveBeenCalledWith(['123'], display, [display]);
      await t.executor.invalidate('agent_end');
    },
  );
  it('lets a drag start in the target and end over another app', async () => {
    const t = await targeted();
    await t.handle(
      await t.prepare({
        kind: 'drag',
        from: { x: 300, y: 300 },
        to: { x: 10, y: 200 },
        layoutId: await layoutOf(t),
        windowId: t.safariId,
      }),
    );
    // Checked before the first move and before the press, not per continuation.
    expect(t.native.windows).toHaveBeenCalledTimes(2);
    expect(t.injected().filter((op) => op === 'button')).toHaveLength(2);
    await t.executor.invalidate('agent_end');
  });
  it('stops typing and releases input when focus is stolen mid-type', async () => {
    const t = await targeted();
    vi.mocked(t.native.windows)
      .mockResolvedValueOnce(safariFront)
      .mockResolvedValueOnce(slackFront);
    await expect(
      t.handle(await t.prepare({ kind: 'type', text: 'hello world', windowId: t.safariId })),
    ).rejects.toMatchObject(mismatch('not_frontmost', 'partial'));
    expect(t.injected()).toEqual(['text']);
    expect(t.ops.at(-1)).toBe('releaseInput');
    expect(t.overlay.deactivate).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
  it('rechecks before the keypress key-down after holding modifiers', async () => {
    const t = await targeted();
    vi.mocked(t.native.windows)
      .mockResolvedValueOnce(safariFront)
      .mockResolvedValueOnce(slackFront);
    await expect(
      t.handle(
        await t.prepare({ kind: 'keypress', key: 'a', modifiers: ['Meta'], windowId: t.safariId }),
      ),
    ).rejects.toMatchObject(mismatch('not_frontmost', 'partial'));
    expect(t.injected()).toEqual(['key']);
    expect(t.ops.at(-1)).toBe('releaseInput');
    await t.executor.invalidate('agent_end');
  });
  it('never enumerates windows for untargeted input', async () => {
    const t = await targeted();
    await t.handle(await t.prepare({ kind: 'type', text: 'hi' }));
    await t.handle(await t.prepare({ kind: 'click', x: 10, y: 10, layoutId: await layoutOf(t) }));
    expect(t.native.windows).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });

  describe('focusWindow', () => {
    it('activates and verifies the window without synthetic input', async () => {
      const t = await targeted();
      vi.mocked(t.native.windows)
        .mockResolvedValueOnce(safariFront)
        .mockResolvedValueOnce(slackFront);
      await expect(
        t.handle(await t.prepare({ kind: 'focusWindow', windowId: t.slackId })),
      ).resolves.toMatchObject({ result: { ok: true } });
      expect(t.native.focusWindow).toHaveBeenCalledWith({ handle: '2', pid: 522 }, ['123']);
      expect(t.ops).toEqual([]);
      await t.executor.invalidate('agent_end');
    });
    it('marks the activation as agent-driven so the switch is not taken for the user', async () => {
      const t = await targeted();
      vi.mocked(t.native.windows)
        .mockResolvedValueOnce(safariFront)
        .mockResolvedValueOnce(slackFront);
      vi.mocked(t.native.focusWindow).mockImplementationOnce(async () => {
        expect(t.overlay.agentInput).toHaveBeenLastCalledWith('session', true);
      });
      await t.handle(await t.prepare({ kind: 'focusWindow', windowId: t.slackId }));
      expect(vi.mocked(t.overlay.agentInput).mock.calls).toEqual([
        ['session', true],
        ['session', false],
      ]);
      await t.executor.invalidate('agent_end');
    });
    it('refuses an unknown window before acting', async () => {
      const t = await targeted();
      await expect(
        t.handle(await t.prepare({ kind: 'focusWindow', windowId: 'win-closed' })),
      ).rejects.toMatchObject(mismatch('window_unavailable', 'not_started'));
      vi.mocked(t.native.windows).mockResolvedValue({ ...safariFront, windows: [safari] });
      await expect(
        t.handle(await t.prepare({ kind: 'focusWindow', windowId: t.slackId })),
      ).rejects.toMatchObject(mismatch('window_unavailable', 'not_started'));
      expect(t.native.focusWindow).not.toHaveBeenCalled();
      await t.executor.invalidate('agent_end');
    });
    it('reports an OS-refused activation as partial not_frontmost and keeps the session', async () => {
      const t = await targeted();
      await expect(
        t.handle(await t.prepare({ kind: 'focusWindow', windowId: t.slackId })),
      ).rejects.toMatchObject(mismatch('not_frontmost', 'partial'));
      expect(t.overlay.deactivate).not.toHaveBeenCalled();
      expect(t.ops).toEqual([]);
      await t.executor.invalidate('agent_end');
    });
    it('reports not_focused when another window of the app keeps focus', async () => {
      const t = await targeted();
      await expect(
        t.handle(await t.prepare({ kind: 'focusWindow', windowId: t.safari2Id })),
      ).rejects.toMatchObject(mismatch('not_focused', 'partial'));
      await t.executor.invalidate('agent_end');
    });
  });

  async function layoutOf(t: {
    handle: (p: unknown) => Promise<unknown>;
    prepare: (a: DesktopAction) => Promise<unknown>;
  }) {
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    return listed.result.layoutId;
  }
});

describe('window target validation', () => {
  it.each([
    { kind: 'type', text: 'x', windowId: '' },
    { kind: 'click', x: 1, y: 1, layoutId: 'layout', windowId: null },
    { kind: 'keypress', key: 'a', windowId: 7 },
    { kind: 'screenshot', windowId: 'w' },
    { kind: 'focusWindow' },
    { kind: 'focusWindow', windowId: '' },
    ...['x', 'y', 'layoutId', 'displayId', 'text', 'key', 'button', 'agentId'].map((extra) => ({
      kind: 'focusWindow',
      windowId: 'w',
      [extra]: extra === 'x' || extra === 'y' ? 1 : 'v',
    })),
  ])('refuses malformed window targets (case %#)', (action) => {
    expect(() =>
      parseDesktopRequest({
        operation: 'prepareCommand',
        ...session,
        commandId: 'c',
        sequence: 1,
        action,
      }),
    ).toThrow();
  });
  it('accepts windowId on every input action and focusWindow', () => {
    for (const action of [
      { kind: 'move', x: 1, y: 1, layoutId: 'l', windowId: 'w' },
      { kind: 'click', x: 1, y: 1, layoutId: 'l', windowId: 'w' },
      { kind: 'scroll', x: 1, y: 1, deltaX: 0, deltaY: 1, layoutId: 'l', windowId: 'w' },
      { kind: 'drag', from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, layoutId: 'l', windowId: 'w' },
      { kind: 'type', text: 'x', windowId: 'w' },
      { kind: 'keypress', key: 'Enter', windowId: 'w' },
      { kind: 'focusWindow', windowId: 'w' },
    ])
      expect(
        parseDesktopRequest({
          operation: 'prepareCommand',
          ...session,
          commandId: 'c',
          sequence: 1,
          action,
        }),
      ).toMatchObject({ action });
  });
});

describe('desktop agent input bracketing', () => {
  it('marks native input as agent-driven for its whole duration', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.input).mockImplementationOnce(async (_a, _d, check) => {
      expect(t.overlay.agentInput).toHaveBeenLastCalledWith('session', true);
      check(true);
    });
    const listed = (await t.handle(await t.prepare({ kind: 'listDisplay' }))) as {
      result: { layoutId: string };
    };
    await t.handle(
      await t.prepare({ kind: 'click', x: 1, y: 2, layoutId: listed.result.layoutId }),
    );
    expect(vi.mocked(t.overlay.agentInput).mock.calls).toEqual([
      ['session', true],
      ['session', false],
    ]);
    await t.executor.invalidate('agent_end');
  });
  it('closes the bracket when native input fails', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.input).mockRejectedValueOnce(new Error('boom'));
    await expect(t.handle(await t.prepare({ kind: 'keypress', key: 'a' }))).rejects.toThrow();
    expect(vi.mocked(t.overlay.agentInput).mock.calls).toEqual([
      ['session', true],
      ['session', false],
    ]);
  });
  it('does not bracket screenshots or display listing', async () => {
    const t = setup();
    await t.activate();
    await t.handle(await t.prepare({ kind: 'listDisplay' }));
    await t.handle(await t.prepare({ kind: 'screenshot' }));
    expect(t.overlay.agentInput).not.toHaveBeenCalled();
    await t.executor.invalidate('agent_end');
  });
});

describe('desktop focus hand-back ordering', () => {
  it.each([
    ['agent end', (t: ReturnType<typeof setup>) => t.executor.invalidate('agent_end', false)],
    ['user Stop', (t: ReturnType<typeof setup>) => t.executor.stop('session')],
    ['lease expiry', (t: ReturnType<typeof setup>) => t.executor.invalidate('lease_expired')],
  ])('restores focus only after native release drains input on %s', async (_name, end) => {
    const t = setup();
    await t.activate();
    const release = deferred<void>();
    vi.mocked(t.native.release).mockReturnValueOnce(release.promise);
    const ending = end(t);
    await Promise.resolve();
    expect(t.overlay.deactivate).toHaveBeenCalledWith('session');
    expect(t.overlay.restoreFocus).not.toHaveBeenCalled();
    release.resolve();
    await ending;
    expect(t.overlay.restoreFocus).toHaveBeenCalledExactlyOnceWith('session');
  });
  it('skips the refocus when native cleanup cannot be confirmed, but still unhides windows', async () => {
    const t = setup();
    await t.activate();
    vi.mocked(t.native.release).mockRejectedValueOnce(new Error('helper gone'));
    await expect(t.executor.invalidate('agent_end', false)).rejects.toThrow();
    expect(t.overlay.restoreFocus).not.toHaveBeenCalled();
    expect(t.overlay.unhideWindows).toHaveBeenCalledExactlyOnceWith('session');
  });
  it('tears down and restores hidden windows if startup fails after overlay.activate()', async () => {
    const t = setup();
    vi.mocked(t.native.validateExclusion).mockRejectedValueOnce(new Error('exclusion failed'));
    await expect(t.activate()).rejects.toMatchObject({
      data: { code: 'desktop-execution-failed' },
    });
    expect(t.overlay.deactivate).toHaveBeenCalledExactlyOnceWith('session');
    expect(t.overlay.restoreFocus).toHaveBeenCalledExactlyOnceWith('session');
  });
  it('activates the overlay (hiding Intent windows) before baselining foreground tracking', async () => {
    const base = setup();
    const order: string[] = [];
    vi.mocked(base.overlay.activate).mockImplementation(async () => {
      order.push('overlay.activate');
    });
    const foreground = {
      begin: vi.fn(async () => {
        order.push('foreground.begin');
      }),
      beforeAgentAction: vi.fn(async () => {}),
      afterAgentAction: vi.fn(async () => {}),
      userSwitched: vi.fn(async () => undefined),
    };
    const executor = new DesktopExecutor(
      base.native,
      base.overlay,
      base.reports,
      () => 100,
      foreground as unknown as DesktopForegroundTracker,
    );
    await executor.handle(base.connection, { operation: 'prepare', ...binding });
    await executor.handle(base.connection, start);
    expect(order).toEqual(['overlay.activate', 'foreground.begin']);
    await executor.invalidate('agent_end', false);
  });
});

describe('user app switch tracking', () => {
  function tracked() {
    const calls: string[] = [];
    const foreground = {
      begin: vi.fn(async (id: string) => void calls.push(`begin:${id}`)),
      beforeAgentAction: vi.fn(async () => void calls.push('before')),
      afterAgentAction: vi.fn(async () => void calls.push('after')),
      userSwitched: vi.fn(async () => undefined),
    };
    return { foreground, calls };
  }
  async function withTracker() {
    const base = setup();
    const { foreground, calls } = tracked();
    const executor = new DesktopExecutor(
      base.native,
      base.overlay,
      base.reports,
      () => 100,
      foreground as unknown as DesktopForegroundTracker,
    );
    const handle = (p: unknown) => executor.handle(base.connection, p);
    await handle({ operation: 'prepare', ...binding });
    await handle(start);
    let sequence = 0;
    const run = async (action: DesktopAction) => {
      const seq = ++sequence;
      const r = (await handle({
        operation: 'prepareCommand',
        ...session,
        commandId: `c${seq}`,
        sequence: seq,
        action,
      })) as { deadlineId: string };
      return handle({
        operation: 'execute',
        ...session,
        commandId: `c${seq}`,
        sequence: seq,
        deadlineId: r.deadlineId,
      });
    };
    return { ...base, executor, run, foreground, calls };
  }
  it('takes a baseline at start and samples around every input action', async () => {
    const t = await withTracker();
    expect(t.calls).toEqual(['begin:session']);
    vi.mocked(t.native.input).mockImplementationOnce(async (_a, _d, check) => {
      t.calls.push('input');
      check(true);
    });
    await t.run({ kind: 'type', text: 'hi' });
    expect(t.calls).toEqual(['begin:session', 'before', 'input', 'after']);
    await t.run({ kind: 'screenshot' });
    expect(t.calls).toHaveLength(4);
    await t.executor.invalidate('agent_end');
  });
  it('samples after failed input too', async () => {
    const t = await withTracker();
    vi.mocked(t.native.input).mockRejectedValueOnce(new Error('boom'));
    await expect(t.run({ kind: 'keypress', key: 'a' })).rejects.toThrow();
    expect(t.calls.slice(1)).toEqual(['before', 'after']);
  });
  it('treats focusWindow as agent-caused for both blur and frontmost tracking', async () => {
    const t = await withTracker();
    const state: NativeWindowState = {
      frontmost: { appName: 'Safari', pid: 411, focusedHandle: '1' },
      windows: [{ handle: '1', pid: 411, appName: 'Safari', x: 0, y: 0, width: 10, height: 10 }],
    };
    vi.mocked(t.native.windows).mockResolvedValue(state);
    const shot = (await t.run({ kind: 'screenshot' })) as {
      result: { windows: { windowId: string }[] };
    };
    vi.mocked(t.native.focusWindow).mockImplementationOnce(async () => {
      expect(t.overlay.agentInput).toHaveBeenLastCalledWith('session', true);
      t.calls.push('focus');
    });
    await t.run({ kind: 'focusWindow', windowId: shot.result.windows[0].windowId });
    expect(t.calls.slice(1)).toEqual(['before', 'focus', 'after']);
    expect(vi.mocked(t.overlay.agentInput).mock.calls).toEqual([
      ['session', true],
      ['session', false],
    ]);
    await t.executor.invalidate('agent_end');
  });
});

describe('native frontmost pid', () => {
  it('parses a pid, no frontmost app, and rejects extra fields', async () => {
    const reply = vi.fn<(op: string) => Promise<unknown>>();
    const adapter = new DesktopNativeAdapter(reply);
    reply.mockResolvedValueOnce({ pid: 411 });
    await expect(adapter.frontmostPid()).resolves.toBe(411);
    reply.mockResolvedValueOnce({});
    await expect(adapter.frontmostPid()).resolves.toBeUndefined();
    reply.mockResolvedValueOnce({ pid: 411, title: 'Secret' });
    await expect(adapter.frontmostPid()).rejects.toThrow();
    expect(reply).toHaveBeenCalledWith('frontmost');
  });
});

describe('fast desktop execution (1-RTT, inline JPEG, scaling, batch, AX, compound IPC)', () => {
  it('advertises additive capabilities on prepare and executes inline JPEG screenshot in 1 RTT without saveAsset', async () => {
    const t = setup();
    t.native.waitForChange = vi.fn(async () => ({ changed: true, settledMs: 120 }));
    t.native.uiTree = vi.fn(async () => ({
      handle: '1',
      pid: 411,
      appName: 'Safari',
      title: 'Docs',
      nodes: [{ elementId: 'el-1', role: 'AXButton', title: 'Save', enabled: true, depth: 1 }],
      truncated: false,
    }));
    t.native.clickElement = vi.fn(async () => ({ ok: true as const, method: 'ax' as const }));
    t.native.setValue = vi.fn(async () => ({ ok: true as const }));
    t.native.pressMenu = vi.fn(async () => ({ ok: true as const }));

    const prepared = await t.handle({ operation: 'prepare', ...binding });
    expect(prepared).toEqual({
      computerId: 'computer',
      computerName: 'Mac',
      platform: 'macos',
      capabilities: {
        executeCommand: true,
        batch: true,
        inlineScreenshot: true,
        uiTree: true,
        semanticActions: true,
        warmCapture: true,
        frameDiff: true,
        frameStream: false,
      },
    });
    await t.handle(start);

    vi.mocked(t.native.capture).mockResolvedValueOnce([
      {
        ...display,
        data: 'ZmFrZWpwZWc=',
        mimeType: 'image/jpeg',
        imageWidth: 1280,
        imageHeight: 720,
        captureMs: 5,
        encodeMs: 9,
      },
    ]);
    const res = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'fast-1',
      sequence: 1,
      ttlMs: 10000,
      action: {
        kind: 'screenshot',
        format: 'jpeg',
        quality: 78,
        maxEdge: 1280,
        inline: true,
        saveAsset: false,
      },
    })) as {
      result: {
        layoutId: string;
        displays: {
          mimeType: string;
          data?: string;
          assetId?: string;
          imageWidth?: number;
          imageHeight?: number;
        }[];
      };
      telemetry?: { totalMs: number; captureMs?: number; encodeMs?: number };
    };
    expect(t.connection.saveAsset).not.toHaveBeenCalled();
    expect(res.result.displays[0]).toMatchObject({
      mimeType: 'image/jpeg',
      data: 'ZmFrZWpwZWc=',
      imageWidth: 1280,
      imageHeight: 720,
    });
    expect(res.result.displays[0].assetId).toBeUndefined();
    expect(res.telemetry).toMatchObject({ captureMs: 5, encodeMs: 9 });
    expect(t.overlay.pulse).toHaveBeenCalledTimes(1);

    // Click using downscaled image coordinates maps accurately into native 3840x2160 space.
    await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'fast-2',
      sequence: 2,
      ttlMs: 10000,
      action: {
        kind: 'click',
        layoutId: res.result.layoutId,
        x: 640,
        y: 360,
        imageWidth: 1280,
        imageHeight: 720,
      },
    });
    expect(t.native.input).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'click', x: 1920, y: 1080 }),
      display,
      expect.any(Function),
      expect.any(AbortSignal),
      [display],
      undefined,
    );
    await t.executor.invalidate('agent_end');
  });

  it('executes atomic batch with waitForChange and trailing inline screenshot, and halts cleanly on mid-batch target mismatch', async () => {
    const t = setup();
    t.native.waitForChange = vi.fn(async () => ({ changed: true, settledMs: 80 }));
    await t.activate();
    const list = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'b-0',
      sequence: 1,
      ttlMs: 10000,
      action: { kind: 'listDisplay' },
    })) as { result: { layoutId: string } };

    vi.mocked(t.native.capture).mockResolvedValueOnce([
      { ...display, data: 'anBlZw==', mimeType: 'image/jpeg', imageWidth: 1280, imageHeight: 720 },
    ]);
    const batchRes = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'b-1',
      sequence: 2,
      ttlMs: 30000,
      action: {
        kind: 'batch',
        layoutId: list.result.layoutId,
        captureAfter: true,
        captureOptions: { format: 'jpeg', maxEdge: 1280, inline: true, saveAsset: false },
        steps: [
          { kind: 'click', x: 100, y: 200 },
          { kind: 'type', text: 'hello' },
          { kind: 'keypress', key: 'Enter' },
          { kind: 'waitForChange', timeoutMs: 1000, settleMs: 80 },
        ],
      },
    })) as {
      result: { ok: true; completedSteps: number; screenshot?: { displays: { data?: string }[] } };
    };
    expect(batchRes.result.ok).toBe(true);
    expect(batchRes.result.completedSteps).toBe(4);
    expect(batchRes.result.screenshot?.displays[0].data).toBe('anBlZw==');
    expect(t.native.waitForChange).toHaveBeenCalledTimes(1);

    // Mid-batch target mismatch stops with execution: partial and preserves session.
    const state: NativeWindowState = {
      frontmost: { appName: 'Safari', pid: 411, focusedHandle: '1' },
      windows: [{ handle: '1', pid: 411, appName: 'Safari', x: 0, y: 0, width: 1000, height: 800 }],
    };
    vi.mocked(t.native.windows).mockResolvedValueOnce(state);
    const shot = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'b-2',
      sequence: 3,
      ttlMs: 10000,
      action: { kind: 'screenshot', inline: true, saveAsset: false },
    })) as { result: { windows: { windowId: string }[] } };
    const winId = shot.result.windows[0].windowId;
    vi.mocked(t.native.input).mockImplementationOnce(async (_a, _d, check, _sig, _lay, target) => {
      await target?.({ x: 10, y: 10 });
      check(true);
    });
    vi.mocked(t.native.input).mockImplementationOnce(async (_a, _d, _check, _sig, _lay, target) => {
      await target?.();
    });
    vi.mocked(t.native.windows)
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({
        frontmost: { appName: 'Finder', pid: 999, focusedHandle: '9' },
        windows: state.windows,
      });
    await expect(
      t.handle({
        operation: 'executeCommand',
        ...session,
        commandId: 'b-3',
        sequence: 4,
        ttlMs: 30000,
        action: {
          kind: 'batch',
          layoutId: list.result.layoutId,
          windowId: winId,
          steps: [
            { kind: 'click', x: 10, y: 10 },
            { kind: 'type', text: 'must-not-land' },
          ],
        },
      }),
    ).rejects.toMatchObject({
      data: { code: 'desktop-target-mismatch', reason: 'not_frontmost', execution: 'partial' },
    });
    // Session stays active after recoverable target mismatch.
    await expect(
      t.handle({
        operation: 'executeCommand',
        ...session,
        commandId: 'b-4',
        sequence: 5,
        ttlMs: 10000,
        action: { kind: 'listDisplay' },
      }),
    ).resolves.toMatchObject({ result: { layoutId: list.result.layoutId } });
    await t.executor.invalidate('agent_end');
  });

  it('dispatches uiTree and semantic AX actions and enforces compound single-IPC native input with cancel', async () => {
    const t = setup();
    t.native.uiTree = vi.fn(async () => ({
      handle: '42',
      pid: 411,
      appName: 'Notes',
      title: 'Draft',
      nodes: [{ elementId: 'el-1', role: 'AXTextField', label: 'Title', enabled: true, depth: 2 }],
      truncated: false,
    }));
    t.native.clickElement = vi.fn(async () => ({ ok: true as const, method: 'ax' as const }));
    t.native.setValue = vi.fn(async () => ({ ok: true as const }));
    t.native.pressMenu = vi.fn(async () => ({ ok: true as const }));
    await t.activate();

    const tree = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'ax-1',
      sequence: 1,
      ttlMs: 10000,
      action: { kind: 'uiTree', maxDepth: 6, interactiveOnly: true },
    })) as { result: { windowId: string; appName: string; nodes: { elementId: string }[] } };
    expect(tree.result.appName).toBe('Notes');
    expect(tree.result.nodes[0].elementId).toBe('el-1');

    await expect(
      t.handle({
        operation: 'executeCommand',
        ...session,
        commandId: 'ax-2',
        sequence: 2,
        ttlMs: 10000,
        action: { kind: 'clickElement', elementId: 'el-1' },
      }),
    ).resolves.toMatchObject({ result: { ok: true, method: 'ax' } });
    await expect(
      t.handle({
        operation: 'executeCommand',
        ...session,
        commandId: 'ax-3',
        sequence: 3,
        ttlMs: 10000,
        action: { kind: 'setValue', elementId: 'el-1', value: 'Hello' },
      }),
    ).resolves.toMatchObject({ result: { ok: true } });
    await expect(
      t.handle({
        operation: 'executeCommand',
        ...session,
        commandId: 'ax-4',
        sequence: 4,
        ttlMs: 10000,
        action: { kind: 'pressMenu', path: ['File', 'Save'] },
      }),
    ).resolves.toMatchObject({ result: { ok: true } });
    await t.executor.invalidate('agent_end');

    // Compound native adapter collapses 100-char type, click, drag, and keypress into 1 IPC each.
    const ops: string[] = [];
    const cancel = vi.fn();
    const request = vi.fn(async (op: string) => {
      ops.push(op);
      return { ok: true };
    });
    const adapter = new DesktopNativeAdapter(request, { cancel, compoundInput: true });
    const abort = new AbortController();
    await adapter.input(
      { kind: 'type', text: 'a'.repeat(100) },
      undefined,
      () => {},
      abort.signal,
      undefined,
      undefined,
      411,
    );
    await adapter.input(
      { kind: 'click', layoutId: 'l', x: 50, y: 60, button: 'left', clickCount: 2 },
      display,
      () => {},
      abort.signal,
      [display],
    );
    await adapter.input(
      { kind: 'drag', layoutId: 'l', from: { x: 1, y: 2 }, to: { x: 100, y: 200 } },
      display,
      () => {},
      abort.signal,
      [display],
    );
    await adapter.input(
      { kind: 'keypress', key: 's', modifiers: ['Meta'] },
      undefined,
      () => {},
      abort.signal,
    );
    expect(ops).toEqual(['typeText', 'click', 'drag', 'keypress']);
    expect(request).toHaveBeenCalledWith('typeText', { text: 'a'.repeat(100), targetPid: 411 });
  });

  it('preserves DesktopNativeAdapter receiver for semantic actions, forwards resolved targetPid into compound input, and maps cropped+scaled coordinates via cropWidth/cropHeight', async () => {
    const calls: { op: string; params?: Record<string, unknown> }[] = [];
    const safariState: NativeWindowState = {
      frontmost: { appName: 'Safari', pid: 411, focusedHandle: '1' },
      windows: [
        { handle: '1', pid: 411, appName: 'Safari', x: 400, y: 200, width: 1600, height: 1000 },
      ],
    };
    const request = vi.fn(async (op: string, params?: Record<string, unknown>) => {
      calls.push({ op, params });
      if (op === 'identity')
        return { computerId: 'computer', computerName: 'Mac', platform: 'macos' };
      if (op === 'layout') return [display];
      if (op === 'windows') return safariState;
      if (op === 'capture')
        return [
          {
            ...display,
            data: 'Y3JvcA==',
            mimeType: 'image/jpeg',
            imageWidth: 800,
            imageHeight: 500,
            cropOffset: { x: 400, y: 200 },
          },
        ];
      if (op === 'clickElement') return { ok: true, method: 'ax' };
      return { ok: true };
    });
    const adapter = new DesktopNativeAdapter(request, { compoundInput: true });
    const overlay = {
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      pulse: vi.fn(),
      agentInput: vi.fn(),
      restoreFocus: vi.fn(async () => {}),
      excludedWindows: vi.fn(() => ['123']),
    };
    const reports = { retain: vi.fn(async () => {}), queue: vi.fn(async () => {}) };
    const connection = {
      backendId: 'b',
      saveAsset: vi.fn(async () => ({ assetId: 'a', url: 'workspace-asset://w/a' })),
      revoke: vi.fn(async () => {}),
    };
    const executor = new DesktopExecutor(adapter, overlay, reports, () => 1000);
    await executor.handle(connection, { operation: 'prepare', ...binding });
    await executor.handle(connection, start);

    // Cropped + downscaled capture carries cropOffset, cropWidth, cropHeight.
    const shot = (await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'r-1',
      sequence: 1,
      ttlMs: 10000,
      action: {
        kind: 'screenshot',
        inline: true,
        saveAsset: false,
        region: { x: 400, y: 200, width: 1600, height: 1000 },
        maxEdge: 800,
      },
    })) as {
      result: {
        layoutId: string;
        windows: { windowId: string }[];
        displays: {
          cropOffset?: { x: number; y: number };
          cropWidth?: number;
          cropHeight?: number;
        }[];
      };
    };
    expect(shot.result.displays[0]).toMatchObject({
      cropOffset: { x: 400, y: 200 },
      cropWidth: 1600,
      cropHeight: 1000,
    });
    const winId = shot.result.windows[0].windowId;

    // Cropped+scaled click without cropWidth/cropHeight is rejected.
    await expect(
      executor.handle(connection, {
        operation: 'executeCommand',
        ...session,
        commandId: 'r-bad',
        sequence: 2,
        ttlMs: 10000,
        action: {
          kind: 'click',
          layoutId: shot.result.layoutId,
          x: 200,
          y: 100,
          imageWidth: 800,
          imageHeight: 500,
          cropOffset: { x: 400, y: 200 },
        },
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid-params' } });

    // Window-targeted cropped+scaled click and compound type/keypress forward resolved targetPid (411).
    await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'r-2',
      sequence: 2,
      ttlMs: 10000,
      action: {
        kind: 'click',
        layoutId: shot.result.layoutId,
        windowId: winId,
        x: 200,
        y: 100,
        imageWidth: 800,
        imageHeight: 500,
        cropOffset: { x: 400, y: 200 },
        cropWidth: 1600,
        cropHeight: 1000,
      },
    });
    await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'r-3',
      sequence: 3,
      ttlMs: 10000,
      action: { kind: 'type', text: 'hello', windowId: winId },
    });
    await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'r-4',
      sequence: 4,
      ttlMs: 10000,
      action: { kind: 'keypress', key: 'Enter', windowId: winId },
    });

    // Prototype semantic methods on DesktopNativeAdapter preserve `this` receiver and forward targetPid.
    await expect(
      executor.handle(connection, {
        operation: 'executeCommand',
        ...session,
        commandId: 'r-5',
        sequence: 5,
        ttlMs: 10000,
        action: { kind: 'clickElement', elementId: 'el-1', windowId: winId },
      }),
    ).resolves.toMatchObject({ result: { ok: true, method: 'ax' } });
    await expect(
      executor.handle(connection, {
        operation: 'executeCommand',
        ...session,
        commandId: 'r-6',
        sequence: 6,
        ttlMs: 10000,
        action: { kind: 'setValue', elementId: 'el-1', value: 'hi', windowId: winId },
      }),
    ).resolves.toMatchObject({ result: { ok: true } });
    await expect(
      executor.handle(connection, {
        operation: 'executeCommand',
        ...session,
        commandId: 'r-7',
        sequence: 7,
        ttlMs: 10000,
        action: { kind: 'pressMenu', path: ['File', 'New'], windowId: winId },
      }),
    ).resolves.toMatchObject({ result: { ok: true } });

    expect(calls.find((c) => c.op === 'click')?.params).toMatchObject({
      x: 800,
      y: 400,
      targetPid: 411,
    });
    expect(calls.find((c) => c.op === 'typeText')?.params).toMatchObject({
      text: 'hello',
      targetPid: 411,
    });
    expect(calls.find((c) => c.op === 'keypress')?.params).toMatchObject({
      key: 'Enter',
      targetPid: 411,
    });
    expect(calls.find((c) => c.op === 'clickElement')?.params).toMatchObject({
      elementId: 'el-1',
      targetPid: 411,
    });
    expect(calls.find((c) => c.op === 'setValue')?.params).toMatchObject({
      elementId: 'el-1',
      value: 'hi',
      targetPid: 411,
    });
    expect(calls.find((c) => c.op === 'pressMenu')?.params).toMatchObject({
      path: ['File', 'New'],
      targetPid: 411,
    });
    await executor.invalidate('agent_end');
  });

  it('supports Phase 3 frameDiff (unchanged + dirty-rect crop + combined includeWindows) and automatic latest-wins frameStream pushes', async () => {
    let onFrameListener: ((raw: unknown) => void) | undefined;
    const calls: { op: string; params?: Record<string, unknown> }[] = [];
    const safariState: NativeWindowState = {
      frontmost: { appName: 'Safari', pid: 411, focusedHandle: '1' },
      windows: [{ handle: '1', pid: 411, appName: 'Safari', x: 0, y: 0, width: 1200, height: 800 }],
    };
    let captureStep = 0;
    const request = vi.fn(async (op: string, params?: Record<string, unknown>) => {
      calls.push({ op, params });
      if (op === 'identity')
        return { computerId: 'computer', computerName: 'Mac', platform: 'macos' };
      if (op === 'layout') return [display];
      if (op === 'windows') return safariState;
      if (op === 'capture') {
        captureStep += 1;
        if (captureStep === 1) {
          return [
            {
              ...display,
              unchanged: true,
              frameId: 'f-1',
              diffOf: 'f-1',
              changedRatio: 0,
              frontmost: safariState.frontmost,
              windows: safariState.windows,
              captureMs: 2,
              encodeMs: 0,
            },
          ];
        }
        return [
          {
            ...display,
            data: 'ZGlmZmNyb3A=',
            mimeType: 'image/jpeg',
            imageWidth: 320,
            imageHeight: 240,
            cropOffset: { x: 128, y: 64 },
            cropWidth: 320,
            cropHeight: 240,
            frameId: 'f-2',
            diffOf: 'f-1',
            changedRect: { x: 128, y: 64, width: 320, height: 240 },
            changedRatio: 0.01,
            frontmost: safariState.frontmost,
            windows: safariState.windows,
            captureMs: 3,
            encodeMs: 4,
          },
        ];
      }
      return { ok: true };
    });
    const adapter = new DesktopNativeAdapter(request, {
      compoundInput: true,
      onFrame: (listener) => {
        onFrameListener = listener;
      },
    });
    const overlay = {
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      pulse: vi.fn(),
      agentInput: vi.fn(),
      restoreFocus: vi.fn(async () => {}),
      excludedWindows: vi.fn(() => ['123']),
    };
    const reports = { retain: vi.fn(async () => {}), queue: vi.fn(async () => {}) };
    const pushedFrames: {
      workspaceId: string;
      sessionId: string;
      frame: { afterSequence: number; displays: { frameId?: string; data?: string }[] };
    }[] = [];
    let releasePush: (() => void) | undefined;
    let holdNextPush = true;
    const pushFrame = vi.fn(async (params: (typeof pushedFrames)[number]) => {
      pushedFrames.push(params);
      if (holdNextPush) {
        holdNextPush = false;
        await new Promise<void>((resolve) => {
          releasePush = resolve;
        });
      }
      return { accepted: true };
    });
    const connection = {
      backendId: 'b',
      saveAsset: vi.fn(async () => ({ assetId: 'a', url: 'workspace-asset://w/a' })),
      revoke: vi.fn(async () => {}),
      pushFrame,
    };
    const executor = new DesktopExecutor(adapter, overlay, reports, () => 1000);
    const prepared = (await executor.handle(connection, {
      operation: 'prepare',
      ...binding,
    })) as { capabilities: Record<string, boolean> };
    expect(prepared.capabilities).toMatchObject({ frameDiff: true, frameStream: true });

    // Without daemon startControl.frameStream opt-in, executor never starts streaming or calls pushFrame.
    await executor.handle(connection, { ...start, sessionId: 'no-stream-session' });
    await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      sessionId: 'no-stream-session',
      commandId: 'ns-1',
      sequence: 1,
      ttlMs: 10000,
      action: { kind: 'screenshot', inline: true, saveAsset: false, diffFrom: 'f-1' },
    });
    expect(calls.filter((c) => c.op === 'startStream')).toHaveLength(0);
    expect(onFrameListener).toBeUndefined();
    expect(pushFrame).not.toHaveBeenCalled();
    await executor.invalidate('agent_end');
    calls.length = 0;
    captureStep = 0;

    // With daemon startControl.frameStream: true, executor negotiates streaming.
    await executor.handle(connection, { ...start, frameStream: true });

    // 1. Unchanged diff skips asset persistence, skips separate native.windows call (includeWindows), and starts stream.
    const unchangedRes = (await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'p3-1',
      sequence: 1,
      ttlMs: 10000,
      action: {
        kind: 'screenshot',
        inline: true,
        saveAsset: true,
        diffFrom: 'f-1',
        diffMode: 'auto',
      },
    })) as {
      result: {
        displays: { unchanged?: boolean; frameId?: string; data?: string; mimeType?: string }[];
        windows: { appName: string }[];
      };
    };
    expect(unchangedRes.result.displays[0]).toMatchObject({
      unchanged: true,
      frameId: 'f-1',
      diffOf: 'f-1',
      changedRatio: 0,
    });
    expect(unchangedRes.result.displays[0].data).toBeUndefined();
    expect(unchangedRes.result.displays[0].mimeType).toBeUndefined();
    expect(unchangedRes.result.windows).toHaveLength(1);
    expect(connection.saveAsset).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.op === 'windows')).toHaveLength(0);
    expect(calls.find((c) => c.op === 'capture')?.params).toMatchObject({
      diffFrom: 'f-1',
      diffMode: 'auto',
      includeWindows: true,
    });
    expect(calls.find((c) => c.op === 'startStream')?.params).toMatchObject({
      maxEdge: 1280,
      quality: 78,
      fps: 3,
    });

    // 2. Dirty-rect diff returns cropOffset + cropWidth + cropHeight + changedRect + changedRatio.
    const cropRes = (await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'p3-2',
      sequence: 2,
      ttlMs: 10000,
      action: {
        kind: 'screenshot',
        inline: true,
        saveAsset: false,
        diffFrom: 'f-1',
        diffMode: 'crop',
      },
    })) as {
      result: {
        displays: {
          frameId?: string;
          diffOf?: string;
          cropOffset?: { x: number; y: number };
          cropWidth?: number;
          cropHeight?: number;
          changedRect?: { x: number; y: number; width: number; height: number };
          changedRatio?: number;
        }[];
      };
    };
    expect(cropRes.result.displays[0]).toMatchObject({
      frameId: 'f-2',
      diffOf: 'f-1',
      cropOffset: { x: 128, y: 64 },
      cropWidth: 320,
      cropHeight: 240,
      changedRect: { x: 128, y: 64, width: 320, height: 240 },
      changedRatio: 0.01,
    });

    // 3. Automatic frame stream enforces latest-wins backpressure and tags afterSequence=2.
    expect(onFrameListener).toBeDefined();
    const mkFrame = (frameId: string) => ({
      ...display,
      data: 'anBlZw==',
      mimeType: 'image/jpeg',
      imageWidth: 1280,
      imageHeight: 720,
      frameId,
      changedRatio: 0.12,
      frontmost: safariState.frontmost,
      windows: safariState.windows,
    });
    onFrameListener?.(mkFrame('s-1'));
    onFrameListener?.(mkFrame('s-2')); // superseded while s-1 is in-flight
    onFrameListener?.(mkFrame('s-3')); // becomes latest pending
    expect(pushedFrames).toHaveLength(1);
    expect(pushedFrames[0].frame.afterSequence).toBe(2);
    expect(pushedFrames[0].frame.displays[0].frameId).toBe('s-1');

    releasePush?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(pushedFrames.map((p) => p.frame.displays[0].frameId)).toEqual(['s-1', 's-3']);

    // 4. Queued pendingFrame is fenced/discarded across command execution so pre-input pixels
    // are never relabeled with the post-input lastCompletedSequence.
    holdNextPush = true;
    onFrameListener?.(mkFrame('s-4'));
    onFrameListener?.(mkFrame('s-5-stale')); // queued while s-4 push is in flight
    expect(pushedFrames.map((p) => p.frame.displays[0].frameId)).toEqual(['s-1', 's-3', 's-4']);
    await executor.handle(connection, {
      operation: 'executeCommand',
      ...session,
      commandId: 'p3-3',
      sequence: 3,
      ttlMs: 10000,
      action: { kind: 'type', text: 'abc' },
    });
    releasePush?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(pushedFrames.map((p) => p.frame.displays[0].frameId)).toEqual(['s-1', 's-3', 's-4']);
    // Post-input frame after sequence 3 pushes cleanly with afterSequence=3.
    onFrameListener?.(mkFrame('s-6-fresh'));
    await new Promise((r) => setTimeout(r, 10));
    expect(pushedFrames.map((p) => p.frame.displays[0].frameId)).toEqual([
      's-1',
      's-3',
      's-4',
      's-6-fresh',
    ]);
    expect(pushedFrames.at(-1)?.frame.afterSequence).toBe(3);

    // Invalidate clears the native frame handler so late frames cannot push.
    await executor.invalidate('agent_end');
    expect(onFrameListener).toBeUndefined();
  });

  it('omits Phase 3 frameId/diff fields on screenshots for older daemons without frameStream opt-in', async () => {
    const legacyAllowedDisplayKeys = new Set([
      'displayId',
      'width',
      'height',
      'originX',
      'originY',
      'scaleFactor',
      'mimeType',
      'assetId',
      'url',
      'data',
      'imageWidth',
      'imageHeight',
      'cropOffset',
      'cropWidth',
      'cropHeight',
    ]);
    const t = setup();
    vi.mocked(t.native.capture).mockResolvedValue([
      {
        ...display,
        data: 'anBlZw==',
        mimeType: 'image/jpeg',
        imageWidth: 1280,
        imageHeight: 720,
        frameId: 'f-1',
        changedRatio: 0.25,
        diffFallback: 'full',
      },
    ]);

    // Legacy daemon: startControl does NOT include frameStream: true.
    await t.activate();
    const legacyShot = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'leg-1',
      sequence: 1,
      ttlMs: 10000,
      action: { kind: 'screenshot', inline: true, saveAsset: false },
    })) as { result: { displays: Record<string, unknown>[] } };
    const legacyKeys = Object.keys(legacyShot.result.displays[0]);
    for (const key of legacyKeys) {
      expect(legacyAllowedDisplayKeys.has(key), `unexpected legacy display key: ${key}`).toBe(true);
    }
    expect(legacyShot.result.displays[0].frameId).toBeUndefined();
    expect(legacyShot.result.displays[0].changedRatio).toBeUndefined();
    expect(legacyShot.result.displays[0].diffFallback).toBeUndefined();

    // Same for batch captureAfter against a legacy daemon.
    const legacyBatch = (await t.handle({
      operation: 'executeCommand',
      ...session,
      commandId: 'leg-2',
      sequence: 2,
      ttlMs: 10000,
      action: { kind: 'batch', steps: [{ kind: 'wait', ms: 10 }], captureAfter: true },
    })) as { result: { screenshot: { displays: Record<string, unknown>[] } } };
    for (const key of Object.keys(legacyBatch.result.screenshot.displays[0])) {
      expect(legacyAllowedDisplayKeys.has(key), `unexpected legacy batch key: ${key}`).toBe(true);
    }
    await t.executor.invalidate('agent_end');

    // Phase 3 daemon: startControl includes frameStream: true, so plain screenshots emit frameId.
    await t.handle({ operation: 'prepare', ...binding });
    await t.handle({ ...start, sessionId: 'p3-session', frameStream: true });
    const modernShot = (await t.handle({
      operation: 'executeCommand',
      ...session,
      sessionId: 'p3-session',
      commandId: 'mod-1',
      sequence: 1,
      ttlMs: 10000,
      action: { kind: 'screenshot', inline: true, saveAsset: false },
    })) as { result: { displays: Record<string, unknown>[] } };
    expect(modernShot.result.displays[0].frameId).toBe('f-1');
    await t.executor.invalidate('agent_end');
  });
});
