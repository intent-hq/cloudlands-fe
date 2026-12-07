/**
 * Handler-level tests for the workspace-transfer IPC registration
 * (monorepo#3519): every lifecycle handler must resolve the invoking
 * window from `event.sender` — the source client per start (fe#1716) and
 * the owning-window id on start/finalize/cancel — instead of acting on the
 * singleton relay session blindly. The relay engine itself is mocked; its
 * ownership semantics are covered in workspace-transfer-relay.test.ts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserWindow, ipcMain, webContents } from 'electron';
import { IPC_CHANNELS } from '$shared/ipc-registry';

const start = vi.fn();
const finalize = vi.fn();
const cancel = vi.fn();
const createWorkspaceTransferRelay = vi.fn(
  (
    _deps: Parameters<typeof import('./workspace-transfer-relay').createWorkspaceTransferRelay>[0],
  ) => ({ start, finalize, cancel }),
);
vi.mock('./workspace-transfer-relay', () => ({
  createWorkspaceTransferRelay: (deps: Parameters<typeof createWorkspaceTransferRelay>[0]) =>
    createWorkspaceTransferRelay(deps),
}));

const getBackendClientForIpcEvent = vi.fn();
const openBackendWindow = vi.fn();
vi.mock('./backend.ipc', () => ({
  buildConfigForConnection: vi.fn(),
  getBackendClientForIpcEvent: (event: unknown) => getBackendClientForIpcEvent(event),
  openBackendWindow: (id: string) => openBackendWindow(id),
}));

const showWorkspaceInBackendWindow = vi.fn();
vi.mock('../../../main/window', () => ({
  showWorkspaceInBackendWindow: (backendId: string, workspaceId: string) =>
    showWorkspaceInBackendWindow(backendId, workspaceId),
}));

vi.mock('./json-rpc-client', () => ({ JsonRpcClient: vi.fn() }));
vi.mock('./client-identity', () => ({ getOrCreateClientId: vi.fn(async () => 'client-1') }));
const { requestRouted } = vi.hoisted(() => ({ requestRouted: vi.fn(async () => ({ data: '' })) }));
vi.mock('./transfer-connections', () => ({ requestRouted }));

/** The relay sees the source through a wrapper that routes transfer methods. */
const routedSource = () =>
  expect.objectContaining({
    request: expect.any(Function),
    on: expect.any(Function),
    off: expect.any(Function),
  });

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  dialog: { showSaveDialog: vi.fn() },
  webContents: { fromId: vi.fn() },
}));

const TRANSFER = IPC_CHANNELS.TRANSFER;

async function getHandler(channel: string): Promise<Function> {
  const mod = await import('./workspace-transfer.ipc');
  mod.registerWorkspaceTransferHandlers();
  const calls = (ipcMain.handle as any).mock.calls as Array<[string, Function]>;
  const entry = calls.find(([c]) => c === channel);
  expect(entry, `handler for ${channel} must be registered`).toBeDefined();
  return entry![1];
}

function event(senderId: number) {
  return { sender: { id: senderId } } as any;
}

beforeEach(() => {
  start.mockReset().mockResolvedValue({ success: true });
  finalize.mockReset().mockResolvedValue({ success: true });
  cancel.mockReset().mockResolvedValue({ success: true });
  getBackendClientForIpcEvent.mockReset();
});

describe('workspace-transfer IPC — per-window affinity wiring', () => {
  const PARAMS = { workspaceId: 'ws-1', destination: { kind: 'download' as const } };

  it('START resolves the source from the invoking event and passes its sender id', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = { request: vi.fn() };
    getBackendClientForIpcEvent.mockReturnValue({ client });

    const invoking = event(7);
    await handler(invoking, PARAMS);

    expect(getBackendClientForIpcEvent).toHaveBeenCalledWith(invoking);
    expect(start).toHaveBeenCalledWith(PARAMS, routedSource(), 7);
  });

  it('START hands the relay a source that sends export chunks through requestRouted', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = { request: vi.fn(), on: vi.fn(), off: vi.fn() };
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'remote-1' });

    await handler(event(7), PARAMS);
    const source = start.mock.calls[0][1] as {
      request: (m: string, p?: unknown, o?: { timeoutMs?: number }) => Promise<unknown>;
      on: (e: 'notification', l: () => void) => unknown;
    };
    const params = { exportId: 'exp-1', seq: 3, workspaceId: 'ws-1' };
    await source.request('workspace.export.read', params, { timeoutMs: 1000 });
    expect(requestRouted).toHaveBeenCalledWith(
      client,
      'workspace.export.read',
      params,
      { timeoutMs: 1000 },
      'remote-1',
    );
    const listener = () => {};
    source.on('notification', listener);
    expect(client.on).toHaveBeenCalledWith('notification', listener);
  });

  it('START from a second window carries that window sender id', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = { request: vi.fn() };
    getBackendClientForIpcEvent.mockReturnValue({ client });

    await handler(event(42), PARAMS);
    expect(start).toHaveBeenCalledWith(PARAMS, routedSource(), 42);
  });

  it('START surfaces a client-resolution failure without touching the relay', async () => {
    const handler = await getHandler(TRANSFER.START);
    getBackendClientForIpcEvent.mockImplementation(() => {
      throw new Error('no backend for window');
    });

    const result = await handler(event(7), PARAMS);
    expect(result).toEqual({ success: false, error: 'no backend for window' });
    expect(start).not.toHaveBeenCalled();
  });

  it('FINALIZE passes the invoking sender id to the relay', async () => {
    const handler = await getHandler(TRANSFER.FINALIZE);
    const params = { archiveSource: true };
    await handler(event(9), params);
    expect(finalize).toHaveBeenCalledWith(params, 9);
  });

  it('CANCEL passes the invoking sender id to the relay', async () => {
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(11));
    expect(cancel).toHaveBeenCalledWith(11);
  });

  it('wires openTargetWorkspace to open the backend window, then show the workspace', async () => {
    const order: string[] = [];
    openBackendWindow.mockReset().mockImplementation(async (id: string) => {
      order.push(`open:${id}`);
      return { id };
    });
    showWorkspaceInBackendWindow.mockReset().mockImplementation((backendId, workspaceId) => {
      order.push(`show:${backendId}:${workspaceId}`);
      return true;
    });
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(1)); // force lazy relay creation
    const deps = createWorkspaceTransferRelay.mock.calls[0][0];
    if (!deps.openTargetWorkspace) throw new Error('IPC wiring must supply openTargetWorkspace');

    await deps.openTargetWorkspace('conn-1', 'ws-1');

    expect(order).toEqual(['open:conn-1', 'show:conn-1:ws-1']);
  });

  it('openTargetWorkspace rejects without showing when the backend window cannot open', async () => {
    openBackendWindow.mockReset().mockRejectedValue(new Error('secret unavailable'));
    showWorkspaceInBackendWindow.mockReset();
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(1));
    const deps = createWorkspaceTransferRelay.mock.calls[0][0];
    if (!deps.openTargetWorkspace) throw new Error('IPC wiring must supply openTargetWorkspace');

    await expect(deps.openTargetWorkspace('conn-1', 'ws-1')).rejects.toThrow('secret unavailable');
    expect(showWorkspaceInBackendWindow).not.toHaveBeenCalled();
  });

  it('wires isOwnerGone to webContents liveness (missing or destroyed ⇒ gone)', async () => {
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(1)); // force lazy relay creation
    const deps = createWorkspaceTransferRelay.mock.calls[0][0];

    (webContents.fromId as any).mockReturnValue(undefined);
    expect(deps.isOwnerGone(5)).toBe(true);

    (webContents.fromId as any).mockReturnValue({ isDestroyed: () => true });
    expect(deps.isOwnerGone(5)).toBe(true);

    (webContents.fromId as any).mockReturnValue({ isDestroyed: () => false });
    expect(deps.isOwnerGone(5)).toBe(false);
  });

  it('sends transfer progress to every machine shown in a window', async () => {
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(1)); // force lazy relay creation
    const deps = (createWorkspaceTransferRelay.mock.calls as unknown[][]).at(-1)![0] as {
      broadcastProgress(progress: unknown): void;
    };
    const { bindMachineViewToBackend } = await import('../../../main/window-backend');
    const win = { id: 1, isDestroyed: () => false, once: vi.fn(), webContents: { send: vi.fn() } };
    const view = { send: vi.fn(), on: vi.fn(), once: vi.fn(), isDestroyed: () => false };
    bindMachineViewToBackend(win as never, view as never, 'machine-b');
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([win as never]);

    const progress = { phase: 'uploading' };
    deps.broadcastProgress(progress);

    expect(win.webContents.send).toHaveBeenCalledWith(TRANSFER.PROGRESS, progress);
    expect(view.send).toHaveBeenCalledWith(TRANSFER.PROGRESS, progress);
  });

  it('builds the transfer target client with a clientId-only hello (never browserExec)', async () => {
    const handler = await getHandler(TRANSFER.CANCEL);
    await handler(event(1)); // force lazy relay creation
    const deps = createWorkspaceTransferRelay.mock.calls[0][0];
    const { buildConfigForConnection } = await import('./backend.ipc');
    (buildConfigForConnection as any).mockResolvedValue({ config: { kind: 'remote' } });
    const { JsonRpcClient } = await import('./json-rpc-client');
    (JsonRpcClient as any).mockImplementation(function () {
      return { on: vi.fn(), start: vi.fn(), dispose: vi.fn() };
    });

    await deps.createTargetClient('conn-1');

    const opts = (JsonRpcClient as any).mock.calls.at(-1)[0] as {
      helloParams: () => Promise<Record<string, unknown>>;
    };
    // REV-2: only the main pooled client advertises `capabilities.browserExec`
    // — the transfer relay's target connection identifies itself by clientId
    // alone so the daemon never routes `browser.exec` to it.
    await expect(opts.helloParams()).resolves.toEqual({ clientId: 'client-1' });
    const { getOrCreateClientId } = await import('./client-identity');
    expect(getOrCreateClientId).toHaveBeenLastCalledWith({ kind: 'remote' });
  });
});

describe('inline transfer source validation', () => {
  const params = {
    proposalId: 'transfer-1',
    workspaceId: 'ws-1',
    sourceWorkspacePath: '/repo/worktree',
    sourceConnectionId: 'source',
    destination: { kind: 'server', connectionId: 'target' },
  };
  it('checks the exact source path and permits an archived project', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = {
      request: vi.fn().mockResolvedValue({
        workspace: {
          id: 'ws-1',
          worktreePath: '/repo/worktree',
          status: 'Archived',
          archived: true,
        },
      }),
    };
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'source' });
    await handler(event(7), params);
    expect(client.request).toHaveBeenCalledWith('workspace.get', { workspaceId: 'ws-1' });
    expect(start).toHaveBeenCalledWith(params, routedSource(), 7);
  });
  it('accepts a repositoryPath source when worktreePath is empty', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = {
      request: vi.fn().mockResolvedValue({
        workspace: {
          id: 'ws-1',
          worktreePath: '',
          repositoryPath: '/repo/worktree',
          status: 'Active',
        },
      }),
    };
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'source' });
    await handler(event(7), params);
    expect(start).toHaveBeenCalledWith(params, routedSource(), 7);
  });
  it.each([
    { id: 'ws-1', worktreePath: '/other' },
    { id: 'other', worktreePath: '/repo/worktree' },
    { id: 'ws-1', worktreePath: '/repo/worktree', pendingDeleteAt: '2026-09-27T00:00:00Z' },
  ])('rejects stale, replaced or deleted sources before export: %j', async (workspace) => {
    const handler = await getHandler(TRANSFER.START);
    const client = { request: vi.fn().mockResolvedValue({ workspace }) };
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'source' });
    expect(await handler(event(7), params)).toMatchObject({
      success: false,
      failurePhase: 'preflight',
    });
    expect(start).not.toHaveBeenCalled();
  });
  it('rejects a different window backend and source-as-target before any request', async () => {
    const handler = await getHandler(TRANSFER.START);
    const client = { request: vi.fn() };
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'different' });
    expect(await handler(event(7), params)).toMatchObject({ success: false });
    getBackendClientForIpcEvent.mockReturnValue({ client, backendId: 'source' });
    expect(
      await handler(event(7), {
        ...params,
        destination: { kind: 'server', connectionId: 'source' },
      }),
    ).toMatchObject({ success: false });
    expect(client.request).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});
