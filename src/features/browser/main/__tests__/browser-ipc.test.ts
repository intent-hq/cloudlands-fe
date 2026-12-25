import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';

import { IPC_CHANNELS } from '../../../../shared/ipc-registry';
import { mainEvents } from '../../../../main/main-events';

const mocks = vi.hoisted(() => ({
  sendToWorkspaceWindows: vi.fn(),
  adoptWorkspaceForBackgroundHosting: vi.fn(
    (
      _workspaceId: string,
      _backendId: string,
    ): { windowId: number | undefined; adopted: boolean } => ({ windowId: 1, adopted: false }),
  ),
  hasWorkspaceShellFor: vi.fn((_backendId: string) => true),
  startRailMachineRenderer: vi.fn(async (_backendId: string, _deadline: number) => false),
  startBackgroundBrowserHost: vi.fn(async (_backendId: string) => false),
  getBackgroundBrowserHostBackendIds: vi.fn(() => [] as string[]),
  destroyBackgroundBrowserHost: vi.fn(),
  connection: {},
  backendClient: {
    getConfig: vi.fn(() => ({ transport: 'uds' as const, socketPath: '/tmp/intentd.sock' })),
    getRepositoryConnection: vi.fn(),
    requestOnCapturedConnection: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../../../system/main/system.ipc', () => ({
  sendToWorkspaceWindows: mocks.sendToWorkspaceWindows,
  adoptWorkspaceForBackgroundHosting: mocks.adoptWorkspaceForBackgroundHosting,
  hasWorkspaceShellFor: mocks.hasWorkspaceShellFor,
}));

vi.mock('../../../../main/machine-rail-state', () => ({
  startRailMachineRenderer: mocks.startRailMachineRenderer,
}));

vi.mock('../../../../main/background-browser-host', () => ({
  startBackgroundBrowserHost: mocks.startBackgroundBrowserHost,
  getBackgroundBrowserHostBackendIds: mocks.getBackgroundBrowserHostBackendIds,
  destroyBackgroundBrowserHost: mocks.destroyBackgroundBrowserHost,
}));

vi.mock('../../../backend/main/backend.ipc', () => ({
  getBackendClient: vi.fn(() => mocks.backendClient),
  getBackendClientForConnection: vi.fn(() => mocks.backendClient),
  getBackendClientForId: vi.fn(() => mocks.backendClient),
  getLocalBackendClient: vi.fn(() => mocks.backendClient),
  getBackendIdForIpcSender: vi.fn(() => 'local'),
  getPrimaryBackendId: vi.fn(() => 'local'),
  getConnectedDaemonProtocolVersion: vi.fn(() => null),
  onBackendNotification: vi.fn(() => () => {}),
  onBackendReconnected: vi.fn(() => () => {}),
}));

vi.mock('../../../../main/window', () => ({
  getFocusedWindowBackendId: vi.fn(() => 'local'),
}));

// Main-owned browser views (Labs) are covered by browser-view-ipc.test.ts.
vi.mock('../browser-view.ipc', () => ({ registerBrowserViewHandlers: vi.fn() }));

vi.mock('../embedded-browser-cdp-service', () => ({
  DEFAULT_AGENT_VIEWPORT: { width: 1280, height: 800 },
  AGENT_VIEWPORT_MIN_PX: 320,
  AGENT_VIEWPORT_MAX_PX: 3840,
  embeddedBrowserCdp: {
    registerTab: vi.fn(),
    unregisterTab: vi.fn(),
    waitForTabRegistration: vi.fn().mockResolvedValue(true),
    listAllTabs: vi.fn(async () => {
      const tab = mocks.sendToWorkspaceWindows.mock.calls.at(-1)?.[2];
      return { tabs: tab ? [{ ...tab, mounted: true }] : [], stale: false };
    }),
    reportTabViewBounds: vi.fn(),
    clearTabViewBounds: vi.fn(),
    setTabViewport: vi.fn(),
    noteWorkspaceAdopted: vi.fn(),
  },
}));

import { registerBrowserHandlers } from '../browser.ipc';
import { embeddedBrowserCdp } from '../embedded-browser-cdp-service';

type IpcHandler = (event: unknown, data: unknown) => Promise<unknown>;

function registerAndGetHandler(channel: string): IpcHandler {
  registerBrowserHandlers();
  const entry = vi.mocked(ipcMain.handle).mock.calls.find(([ch]) => ch === channel);
  expect(entry, `${channel} handler must be registered`).toBeDefined();
  return entry![1] as IpcHandler;
}

function registerAndGetExecHandler(): IpcHandler {
  return registerAndGetHandler(IPC_CHANNELS.BROWSER.EXEC);
}

describe('browser:exec IPC workspace routing', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockReset();
    mocks.sendToWorkspaceWindows.mockReset();
    mocks.backendClient.getRepositoryConnection.mockReturnValue(mocks.connection);
    mocks.backendClient.requestOnCapturedConnection.mockImplementation(
      async (connection, method, params) => {
        expect(connection).toBe(mocks.connection);
        expect(method).toBe('browser.listTabs');
        const tab = mocks.sendToWorkspaceWindows.mock.calls.at(-1)?.[2];
        expect(params).toEqual({ workspaceId: tab.workspaceId });
        return {
          tabs: [
            {
              ...tab,
              hostClientId: 'fixture-client',
              hostConnected: true,
              visibility: 'visible',
              createdAt: '2026-10-05T06:00:00Z',
              updatedAt: '2026-10-05T06:00:00Z',
            },
          ],
        };
      },
    );
    mocks.sendToWorkspaceWindows.mockReturnValue({
      windowCount: 1,
      browserClientsNotified: false,
      delivered: true,
    });
    mocks.adoptWorkspaceForBackgroundHosting
      .mockReset()
      .mockReturnValue({ windowId: 1, adopted: false });
    mocks.hasWorkspaceShellFor.mockReset().mockReturnValue(true);
    mocks.startRailMachineRenderer.mockReset().mockResolvedValue(false);
    mocks.startBackgroundBrowserHost.mockReset().mockResolvedValue(false);
    mocks.getBackgroundBrowserHostBackendIds.mockReset().mockReturnValue([]);
    mocks.destroyBackgroundBrowserHost.mockReset();
    vi.mocked(embeddedBrowserCdp.noteWorkspaceAdopted).mockReset();
    vi.spyOn(Date, 'now').mockReturnValue(123);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    mainEvents.removeAllListeners();
    vi.restoreAllMocks();
  });

  it('opens a tab with the exact workspace-scoped channel and payload', async () => {
    const handler = registerAndGetExecHandler();

    const workspaceId = ' ws-1 ';
    const result = await handler(
      {},
      {
        actions: [{ action: 'openTab', url: 'https://example.test', position: 'replace' }],
        workspaceId,
      },
    );

    expect(mocks.sendToWorkspaceWindows).toHaveBeenCalledExactlyOnceWith(
      workspaceId,
      IPC_CHANNELS.BROWSER.OPEN_TAB,
      {
        url: 'https://example.test',
        position: 'replace',
        workspaceId,
        tabId: 'tab-123-i',
      },
      'local',
    );
    expect(result).toEqual({
      success: true,
      results: [
        {
          action: 'openTab',
          success: true,
          result: {
            success: true,
            message: 'Opening browser tab with URL: https://example.test',
            tabId: 'tab-123-i',
            url: 'https://example.test',
          },
        },
      ],
    });
  });

  // Regression (intent-hq/monorepo#2602): openTab used to return
  // { success: true } plus a pre-generated tabId even when zero windows
  // received the message — a phantom tab that never existed.
  it('fails openTab with a clear error when the workspace is not open in any window', async () => {
    mocks.sendToWorkspaceWindows.mockReturnValue({
      windowCount: 0,
      browserClientsNotified: false,
      delivered: false,
    });
    const handler = registerAndGetExecHandler();

    const result = await handler(
      {},
      {
        actions: [{ action: 'openTab', url: 'https://example.test' }],
        workspaceId: 'ws-closed',
      },
    );

    expect(result).toMatchObject({
      success: false,
      results: [
        {
          action: 'openTab',
          success: false,
          result: {
            success: false,
            message: expect.stringContaining('workspace ws-closed is not open in any window'),
          },
        },
      ],
    });
    expect(
      (result as { results: Array<{ result: { tabId?: string } }> }).results[0].result.tabId,
    ).toBeUndefined();
  });

  // A workspace no window has open (tab closed, or not reopened since a
  // restart) used to fail every browser op with "not open in any window".
  // The batch now first asks a window on the owning backend to host it in
  // the background, then routes as usual.
  it('background-hosts a workspace no window has open before routing the batch', async () => {
    mocks.adoptWorkspaceForBackgroundHosting.mockReturnValue({ windowId: 7, adopted: true });
    const handler = registerAndGetExecHandler();

    const result = await handler(
      {},
      {
        actions: [{ action: 'openTab', url: 'https://example.test' }],
        workspaceId: 'ws-closed',
      },
    );

    expect(mocks.adoptWorkspaceForBackgroundHosting).toHaveBeenCalledExactlyOnceWith(
      'ws-closed',
      'local',
    );
    expect(embeddedBrowserCdp.noteWorkspaceAdopted).toHaveBeenCalledExactlyOnceWith('ws-closed');
    expect(mocks.adoptWorkspaceForBackgroundHosting.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sendToWorkspaceWindows.mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({
      success: true,
      results: [{ action: 'openTab', success: true }],
    });
  });

  it('does not widen the reply window when a window already hosts the workspace', async () => {
    const handler = registerAndGetExecHandler();

    await handler(
      {},
      { actions: [{ action: 'openTab', url: 'https://example.test' }], workspaceId: 'ws-1' },
    );

    expect(mocks.adoptWorkspaceForBackgroundHosting).toHaveBeenCalledExactlyOnceWith(
      'ws-1',
      'local',
    );
    expect(embeddedBrowserCdp.noteWorkspaceAdopted).not.toHaveBeenCalled();
  });

  it.each([
    [[{ action: 'listTunnels' }]],
    [[{ action: 'readCapture', captureId: 'c', artifact: 'a11y.yaml' }]],
    [
      [
        { action: 'endSession', sessionId: 's' },
        { action: 'getSummary', captureDir: 'c' },
      ],
    ],
    [[{ action: 42 }]],
  ])('does not adopt for a batch that never touches a tab: %j', async (actions) => {
    const handler = registerAndGetExecHandler();

    await handler({}, { actions, workspaceId: 'ws-closed' });

    expect(mocks.adoptWorkspaceForBackgroundHosting).not.toHaveBeenCalled();
  });

  // Machine rail: a machine the user never opened has no renderer to host
  // the workspace until one is started for it.
  describe('with a rail machine that has no renderer yet', () => {
    const openTab = { actions: [{ action: 'openTab', url: 'https://example.test' }] };

    it('starts its renderer and waits for its workspace shell before hosting', async () => {
      let shell = false;
      mocks.hasWorkspaceShellFor.mockImplementation(() => shell);
      mocks.startRailMachineRenderer.mockResolvedValue(true);
      const handler = registerAndGetExecHandler();

      const done = handler({}, { ...openTab, workspaceId: 'ws-b' });
      await vi.waitFor(() => expect(mocks.startRailMachineRenderer).toHaveBeenCalled());
      expect(mocks.startRailMachineRenderer.mock.calls[0][0]).toBe('local');
      // Ready, but its tab strip report has not arrived: nothing is hosted yet.
      await Promise.resolve();
      expect(mocks.adoptWorkspaceForBackgroundHosting).not.toHaveBeenCalled();

      shell = true;
      mainEvents.emit('window-workspace-state-changed');
      await done;
      expect(mocks.adoptWorkspaceForBackgroundHosting).toHaveBeenCalledExactlyOnceWith(
        'ws-b',
        'local',
      );
      expect(mainEvents.listenerCount('window-workspace-state-changed')).toBe(0);
    });

    it('hosts at once when no rail lists the machine', async () => {
      mocks.hasWorkspaceShellFor.mockReturnValue(false);
      const handler = registerAndGetExecHandler();

      await handler({}, { ...openTab, workspaceId: 'ws-b' });

      expect(mocks.startRailMachineRenderer).toHaveBeenCalledOnce();
      expect(mocks.adoptWorkspaceForBackgroundHosting).toHaveBeenCalledOnce();
    });

    it('starts nothing when a renderer on the machine already runs the workspace shell', async () => {
      const handler = registerAndGetExecHandler();

      await handler({}, { ...openTab, workspaceId: 'ws-b' });
      await handler({}, { actions: [{ action: 'listTunnels' }], workspaceId: 'ws-b' });

      expect(mocks.startRailMachineRenderer).not.toHaveBeenCalled();
      expect(mocks.startBackgroundBrowserHost).not.toHaveBeenCalled();
    });

    // Regression (intent-hq/intent#11974): when no window or machine rail
    // holds the backend (e.g. macOS with all windows closed), spin up a
    // hidden background browser host and wait for its workspace shell.
    it('starts a hidden background browser host when no rail holds the backend', async () => {
      let shell = false;
      mocks.hasWorkspaceShellFor.mockImplementation(() => shell);
      mocks.startRailMachineRenderer.mockResolvedValue(false);
      mocks.startBackgroundBrowserHost.mockResolvedValue(true);
      const handler = registerAndGetExecHandler();

      const done = handler({}, { ...openTab, workspaceId: 'ws-headless' });
      await vi.waitFor(() =>
        expect(mocks.startBackgroundBrowserHost).toHaveBeenCalledWith('local'),
      );
      await Promise.resolve();
      expect(mocks.adoptWorkspaceForBackgroundHosting).not.toHaveBeenCalled();

      shell = true;
      mainEvents.emit('window-workspace-state-changed');
      await done;
      expect(mocks.adoptWorkspaceForBackgroundHosting).toHaveBeenCalledExactlyOnceWith(
        'ws-headless',
        'local',
      );
      expect(mainEvents.listenerCount('window-workspace-state-changed')).toBe(0);
    });

    it('does not spawn a standalone hidden host when a frame rail already claimed the backend', async () => {
      vi.useFakeTimers();
      try {
        mocks.hasWorkspaceShellFor.mockReturnValue(false);
        mocks.startRailMachineRenderer.mockResolvedValue(true);
        const handler = registerAndGetExecHandler();

        const done = handler({}, { ...openTab, workspaceId: 'ws-slow-rail' });

        await vi.advanceTimersByTimeAsync(25_000);
        await done;

        expect(mocks.startRailMachineRenderer).toHaveBeenCalledTimes(1);
        expect(mocks.startBackgroundBrowserHost).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('destroys hidden hosts for removed and retiring pooled clients on disconnect', async () => {
    const { getBackendClientForConnection } = await import('../../../backend/main/backend.ipc');
    const retiringClient = { request: vi.fn(), getConfig: vi.fn() };
    vi.mocked(getBackendClientForConnection).mockImplementation((id: string) => {
      if (id === 'remote-gone') return undefined;
      if (id === 'remote-retiring') return retiringClient as never;
      return mocks.backendClient as never;
    });
    mocks.getBackgroundBrowserHostBackendIds.mockReturnValue([
      'local',
      'remote-gone',
      'remote-retiring',
    ]);
    registerBrowserHandlers();

    mainEvents.emit('backend-client-disconnected', retiringClient as never);

    expect(mocks.destroyBackgroundBrowserHost).toHaveBeenCalledTimes(2);
    expect(mocks.destroyBackgroundBrowserHost).toHaveBeenCalledWith('remote-gone');
    expect(mocks.destroyBackgroundBrowserHost).toHaveBeenCalledWith('remote-retiring');
    expect(mocks.destroyBackgroundBrowserHost).not.toHaveBeenCalledWith('local');
    vi.mocked(getBackendClientForConnection).mockImplementation(() => mocks.backendClient as never);
  });

  it('keeps the not-open error when no window on the backend can host the workspace', async () => {
    mocks.adoptWorkspaceForBackgroundHosting.mockReturnValue({
      windowId: undefined,
      adopted: false,
    });
    mocks.sendToWorkspaceWindows.mockReturnValue({
      windowCount: 0,
      browserClientsNotified: false,
      delivered: false,
    });
    const handler = registerAndGetExecHandler();

    const result = await handler(
      {},
      {
        actions: [{ action: 'openTab', url: 'https://example.test' }],
        workspaceId: 'ws-closed',
      },
    );

    expect(embeddedBrowserCdp.noteWorkspaceAdopted).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      results: [
        {
          action: 'openTab',
          success: false,
          result: { message: expect.stringContaining('not open in any window') },
        },
      ],
    });
  });

  it.each([undefined, '', '   ', '\t\n', null, 42, { workspaceId: 'ws-1' }])(
    'rejects openTab without a valid workspaceId and emits nothing: %j',
    async (workspaceId) => {
      const handler = registerAndGetExecHandler();

      await expect(
        handler(
          {},
          {
            actions: [{ action: 'openTab', url: 'https://example.test' }],
            ...(workspaceId === undefined ? {} : { workspaceId }),
          },
        ),
      ).rejects.toMatchObject({ name: 'IpcValidationError' });

      expect(mocks.sendToWorkspaceWindows).not.toHaveBeenCalled();
    },
  );
});

// Visible webview bounds reports for scale-to-fit (docs/protocol §5.9):
// a full payload records bounds, a tabId-only payload is an explicit clear
// (the element stopped displaying the tab — unmount/handoff).
describe('browser:report-tab-bounds IPC', () => {
  beforeEach(async () => {
    vi.mocked(ipcMain.handle).mockReset();
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    vi.mocked(embeddedBrowserCdp.reportTabViewBounds).mockClear();
    vi.mocked(embeddedBrowserCdp.clearTabViewBounds).mockClear();
  });

  afterEach(() => {
    mainEvents.removeAllListeners();
    vi.restoreAllMocks();
  });

  it.each([
    { zoomFactor: 1, width: 640, height: 400 },
    { zoomFactor: 0.8, width: 512, height: 320 },
    { zoomFactor: 1.25, width: 800, height: 500 },
  ])(
    'converts CSS bounds to native bounds at zoom $zoomFactor',
    async ({ zoomFactor, width, height }) => {
      const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
      const handler = registerAndGetHandler(IPC_CHANNELS.BROWSER.REPORT_TAB_BOUNDS);

      const result = await handler(
        { sender: { getZoomFactor: () => zoomFactor } },
        { tabId: 'tab-1', width: 640, height: 400 },
      );

      expect(result).toEqual({ success: true });
      expect(embeddedBrowserCdp.reportTabViewBounds).toHaveBeenCalledWith('tab-1', width, height);
      expect(embeddedBrowserCdp.clearTabViewBounds).not.toHaveBeenCalled();
    },
  );

  it('treats a tabId-only payload as an explicit bounds clear', async () => {
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    const handler = registerAndGetHandler(IPC_CHANNELS.BROWSER.REPORT_TAB_BOUNDS);

    await handler({}, { tabId: 'tab-1' });

    expect(embeddedBrowserCdp.clearTabViewBounds).toHaveBeenCalledWith('tab-1');
    expect(embeddedBrowserCdp.reportTabViewBounds).not.toHaveBeenCalled();
  });

  it('rejects non-positive dimensions via schema validation', async () => {
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    const handler = registerAndGetHandler(IPC_CHANNELS.BROWSER.REPORT_TAB_BOUNDS);

    await expect(handler({}, { tabId: 'tab-1', width: 0, height: 400 })).rejects.toThrow('width:');
    expect(embeddedBrowserCdp.reportTabViewBounds).not.toHaveBeenCalled();
    expect(embeddedBrowserCdp.clearTabViewBounds).not.toHaveBeenCalled();
  });
});

describe('browser:set-tab-viewport IPC', () => {
  beforeEach(async () => {
    vi.mocked(ipcMain.handle).mockReset();
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    vi.mocked(embeddedBrowserCdp.setTabViewport).mockClear();
  });

  it('validates and forwards a preset viewport', async () => {
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    const handler = registerAndGetHandler(IPC_CHANNELS.BROWSER.SET_TAB_VIEWPORT);
    const viewport = { mode: 'preset', presetId: 'iphone-se', width: 375, height: 667 };

    await expect(handler({}, { tabId: 'tab-1', viewport })).resolves.toEqual({ success: true });
    expect(embeddedBrowserCdp.setTabViewport).toHaveBeenCalledWith('tab-1', viewport);
  });

  it('rejects invalid fixed dimensions before calling the service', async () => {
    const { embeddedBrowserCdp } = await import('../embedded-browser-cdp-service');
    const handler = registerAndGetHandler(IPC_CHANNELS.BROWSER.SET_TAB_VIEWPORT);

    await expect(
      handler({}, { tabId: 'tab-1', viewport: { mode: 'custom', width: 0, height: 800 } }),
    ).rejects.toMatchObject({ name: 'IpcValidationError' });
    expect(embeddedBrowserCdp.setTabViewport).not.toHaveBeenCalled();
  });
});
