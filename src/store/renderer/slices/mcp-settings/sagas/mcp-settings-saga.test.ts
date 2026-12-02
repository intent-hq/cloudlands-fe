import { runSaga, stdChannel } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServerConfig } from '../mcp-settings-types';
import { m } from '$shared/paraglide/messages.js';

const mocks = vi.hoisted(() => ({
  getMcpServers: vi.fn(),
  setMcpServers: vi.fn(),
  getMcpServerStatuses: vi.fn(),
  restartMcpServer: vi.fn(),
  getWorkspaceDisabledMcpServerKeys: vi.fn(),
  toggleWorkspaceMcpServer: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    settings: {
      getMcpServers: mocks.getMcpServers,
      setMcpServers: mocks.setMcpServers,
      getMcpServerStatuses: mocks.getMcpServerStatuses,
      restartMcpServer: mocks.restartMcpServer,
      getWorkspaceDisabledMcpServerKeys: mocks.getWorkspaceDisabledMcpServerKeys,
      toggleWorkspaceMcpServer: mocks.toggleWorkspaceMcpServer,
    },
  },
}));
vi.mock('$lib/electron-bridge', () => ({ invoke: mocks.invoke }));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));

import {
  addServer,
  authenticateServer,
  hydrateWorkspaceMcpDisabled,
  importFromJson,
  initialState,
  loadServers,
  mcpSettingsReducer,
  removeServer,
  restartServer,
  saveAdvancedJson,
  setServerErrorMessage,
  setServers,
  setWorkspaceMcpServerDisabled,
  toggleServer,
  toggleWorkspaceMcpServer,
  updateServer,
} from '../mcp-settings-slice';
import { ADVANCED_SAVED_RESET_MS, mcpSettingsSaga } from './mcp-settings-saga';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function harness(seed = initialState, scopedServers: Record<string, McpServerConfig[]> = {}) {
  const channel = stdChannel();
  let state = seed;
  const dispatched: unknown[] = [];
  const dispatch = (action: never) => {
    dispatched.push(action);
    state = mcpSettingsReducer(state, action);
    return action;
  };
  const task = runSaga(
    {
      channel,
      dispatch,
      getState: () => ({
        mcpSettings: state,
        providerCatalog: {
          byWorkspaceId: Object.fromEntries(
            Object.entries(scopedServers).map(([id, mcpServers]) => [id, { mcpServers }]),
          ),
        },
      }),
    },
    mcpSettingsSaga,
  );
  return { channel, dispatched, state: () => state, task };
}

describe('mcpSettingsSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMcpServers.mockResolvedValue([]);
    mocks.getMcpServerStatuses.mockResolvedValue([]);
    mocks.restartMcpServer.mockResolvedValue({ serverId: 'srv-default', state: 'running' });
    mocks.invoke.mockResolvedValue({ success: true, data: { success: true } });
  });
  afterEach(() => vi.useRealTimers());

  it('takes the latest load and strips non-contract wire fields', async () => {
    let resolveStale!: (value: unknown[]) => void;
    mocks.getMcpServers
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
      )
      .mockResolvedValueOnce([
        {
          id: 'server-2',
          name: 'beta',
          type: 'http',
          url: 'https://mcp.test',
          headers: { Authorization: 'test' },
          disabled: true,
          runtimeStatus: 'wire-only',
        },
      ]);
    const run = harness();
    run.channel.put(loadServers());
    await settle();
    run.channel.put(loadServers());
    await settle();
    resolveStale([{ id: 'server-1', name: 'stale', type: 'stdio', command: 'stale' }]);
    await settle();

    expect(mocks.getMcpServers.mock.calls).toEqual([[], []]);
    expect(run.state().servers).toEqual([
      {
        id: 'server-2',
        name: 'beta',
        type: 'http',
        url: 'https://mcp.test',
        disabled: true,
      },
    ]);
    expect(run.state().statusMap).toEqual({ 'server-2': 'disabled' });
    expect(run.state().disabledServers).toEqual({ 'server-2': true });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('excludes wire credentials from every dispatched load result action', async () => {
    mocks.getMcpServers.mockResolvedValue([
      {
        name: 'secure',
        type: 'http',
        url: 'https://secure.test',
        env: { API_KEY: 'secret' },
        headers: { Authorization: 'Bearer secret', Cookie: 'secret' },
      },
    ]);
    const run = harness();
    run.channel.put(loadServers());
    await settle();

    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setLoading', payload: [true] },
      { type: 'mcpSettings/setError', payload: [null] },
      {
        type: 'mcpSettings/setServers',
        payload: [
          [
            {
              name: 'secure',
              type: 'http',
              url: 'https://secure.test',
            },
          ],
        ],
      },
      { type: 'mcpSettings/clearAllErrorMessages', payload: [] },
      { type: 'mcpSettings/setDisabledServers', payload: [{}] },
      { type: 'mcpSettings/bulkSetServerStatus', payload: [{ secure: 'configured' }] },
      { type: 'mcpSettings/setLoading', payload: [false] },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('overlays daemon-reported statuses on load for enabled servers with daemon ids', async () => {
    mocks.getMcpServers.mockResolvedValue([
      { id: 'srv-up', name: 'up', type: 'http', url: 'https://up.test' },
      { id: 'srv-down', name: 'down', type: 'http', url: 'https://down.test' },
      { id: 'srv-auth', name: 'auth', type: 'http', url: 'https://auth.test' },
      { id: 'srv-off', name: 'off', type: 'http', url: 'https://off.test', disabled: true },
      { name: 'no-id', type: 'stdio', command: 'node' },
    ]);
    // PROTOCOL §5.22 McpServerStatus shapes.
    mocks.getMcpServerStatuses.mockResolvedValue([
      { serverId: 'srv-up', state: 'running', toolCount: 7, startedAt: 1750000000000 },
      { serverId: 'srv-down', state: 'error', lastError: 'unreachable from daemon host' },
      { serverId: 'srv-auth', state: 'auth_required', lastError: 'authentication required' },
    ]);
    const run = harness();
    run.channel.put(loadServers());
    await settle();

    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([[['srv-up', 'srv-down', 'srv-auth']]]);
    expect(run.state().statusMap).toEqual({
      'srv-up': 'connected',
      'srv-down': 'error',
      'srv-auth': 'auth_required',
      'srv-off': 'disabled',
      'no-id': 'configured',
    });
    expect(run.state().errorMessages).toEqual({
      'srv-down': 'unreachable from daemon host',
      'srv-auth': 'authentication required',
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps config-derived statuses when the daemon status fetch fails', async () => {
    mocks.getMcpServers.mockResolvedValue([
      { id: 'srv-up', name: 'up', type: 'http', url: 'https://up.test' },
    ]);
    mocks.getMcpServerStatuses.mockRejectedValue(new Error('wire down'));
    const run = harness();
    run.channel.put(loadServers());
    await settle();

    expect(run.state().statusMap).toEqual({ 'srv-up': 'configured' });
    expect(run.state().error).toBeNull();
    expect(run.state().loading).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('refreshes daemon ids and overlays runtime status after a successful add persist', async () => {
    mocks.getMcpServers.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: 'srv-local',
        name: 'local',
        type: 'stdio',
        command: 'node',
        env: { MODE: 'test' },
      },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    // PROTOCOL §5.22 McpServerStatus shape.
    mocks.getMcpServerStatuses.mockResolvedValue([
      { serverId: 'srv-local', state: 'running', toolCount: 3, startedAt: 1750000000000 },
    ]);
    const run = harness();
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'node' }));
    await settle();

    expect(mocks.getMcpServers.mock.calls).toEqual([[], []]);
    // Daemon id merged into state by name (credentials still stripped) so the
    // status overlay and live mcp.servers:status-changed events can correlate.
    expect(run.state().servers).toEqual([
      { id: 'srv-local', name: 'local', type: 'stdio', command: 'node' },
    ]);
    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([[['srv-local']]]);
    expect(run.state().statusMap).toEqual({ 'srv-local': 'connected' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('refreshes daemon ids and overlays runtime status after a successful advanced save', async () => {
    mocks.setMcpServers.mockResolvedValue({ success: true });
    mocks.getMcpServers.mockResolvedValue([
      { id: 'srv-remote', name: 'remote', type: 'http', url: 'https://remote.test' },
    ]);
    mocks.getMcpServerStatuses.mockResolvedValue([
      { serverId: 'srv-remote', state: 'error', lastError: 'unreachable from daemon host' },
    ]);
    const run = harness();
    run.channel.put(
      saveAdvancedJson(
        JSON.stringify({
          mcpServers: [{ name: 'remote', type: 'http', url: 'https://remote.test' }],
        }),
      ),
    );
    await settle();

    expect(mocks.getMcpServers.mock.calls).toEqual([[]]);
    expect(run.state().servers).toEqual([
      { id: 'srv-remote', name: 'remote', type: 'http', url: 'https://remote.test' },
    ]);
    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([[['srv-remote']]]);
    expect(run.state().statusMap).toEqual({ 'srv-remote': 'error' });
    expect(run.state().errorMessages).toEqual({ 'srv-remote': 'unreachable from daemon host' });
    expect(run.state().advancedSaveStatus).toEqual('saved');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not refresh daemon ids or fetch statuses when persist fails', async () => {
    mocks.setMcpServers.mockResolvedValue({ success: false, error: 'write rejected' });
    const run = harness();
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'node' }));
    await settle();

    expect(mocks.getMcpServers.mock.calls).toEqual([[]]);
    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([]);
    // The optimistic row is rolled back because the save failed.
    expect(run.state().servers).toEqual([]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps the optimistic list and no error when the post-save id refresh fails', async () => {
    mocks.getMcpServers.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('refresh down'));
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness();
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'node' }));
    await settle();

    expect(run.state().servers).toEqual([{ name: 'local', type: 'stdio', command: 'node' }]);
    expect(run.state().error).toBeNull();
    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('clears a stale error message when the post-save overlay reports a non-error status', async () => {
    const seeded = mcpSettingsReducer(
      mcpSettingsReducer(
        initialState,
        setServers([{ id: 'srv-a', name: 'alpha', type: 'http', url: 'https://alpha.test' }]),
      ),
      setServerErrorMessage('srv-a', 'old boom'),
    );
    mocks.getMcpServers.mockResolvedValue([
      { id: 'srv-a', name: 'alpha', type: 'http', url: 'https://alpha.test' },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    mocks.getMcpServerStatuses.mockResolvedValue([
      { serverId: 'srv-a', state: 'running', toolCount: 2 },
    ]);
    const run = harness(seeded);
    run.channel.put(
      updateServer('srv-a', {
        name: 'alpha',
        type: 'http',
        url: 'https://alpha.test',
      }),
    );
    await settle();

    expect(run.state().statusMap).toEqual({ 'srv-a': 'connected' });
    expect(run.state().errorMessages).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops a stale forked status result when the daemon id changed mid-flight', async () => {
    let resolveStale!: (value: unknown[]) => void;
    mocks.getMcpServers
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'srv-old', name: 'local', type: 'stdio', command: 'node' }])
      .mockResolvedValueOnce([{ id: 'srv-old', name: 'local', type: 'stdio', command: 'node' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: 'srv-new', name: 'local', type: 'stdio', command: 'node' }]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    mocks.getMcpServerStatuses
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
      )
      .mockResolvedValueOnce([{ serverId: 'srv-new', state: 'running', toolCount: 1 }]);
    const run = harness();
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'node' }));
    await settle();
    run.channel.put(removeServer('srv-old'));
    await settle();
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'node' }));
    await settle();
    // The re-added card now carries srv-new; the first fan-out (for srv-old)
    // resolves late with an error that must not be applied to the new card.
    resolveStale([{ serverId: 'srv-old', state: 'error', lastError: 'stale boom' }]);
    await settle();

    expect(mocks.getMcpServerStatuses.mock.calls).toEqual([[['srv-old']], [['srv-new']]]);
    expect(run.state().servers).toEqual([
      { id: 'srv-new', name: 'local', type: 'stdio', command: 'node' },
    ]);
    expect(run.state().statusMap['srv-new']).toEqual('connected');
    expect(run.state().errorMessages).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('persists exact add/import requests', async () => {
    mocks.getMcpServers.mockResolvedValueOnce([]).mockResolvedValue([
      {
        name: 'local',
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { MODE: 'test' },
      },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness();
    run.channel.put(
      addServer({
        name: 'local',
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { MODE: 'test' },
        wireOnly: 'drop',
      } as never),
    );
    await settle();
    run.channel.put(
      importFromJson(
        JSON.stringify({
          mcpServers: [
            {
              name: 'remote',
              type: 'http',
              url: 'https://remote.test',
              headers: { Authorization: 'test' },
              runtimeStatus: 'drop',
            },
          ],
        }),
      ),
    );
    await settle();
    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'local',
            type: 'stdio',
            command: 'node',
            args: ['server.js'],
            env: { MODE: 'test' },
          },
        ],
      ],
      [
        [
          {
            name: 'local',
            type: 'stdio',
            command: 'node',
            args: ['server.js'],
            env: { MODE: 'test' },
          },
          {
            name: 'remote',
            type: 'http',
            url: 'https://remote.test',
            headers: { Authorization: 'test' },
          },
        ],
      ],
    ]);
    // Two reads per persist: the pre-save credential read plus the post-save
    // daemon-id refresh.
    expect(mocks.getMcpServers.mock.calls).toEqual([[], [], [], []]);
    expect(run.state().servers).toEqual([
      { name: 'local', type: 'stdio', command: 'node', args: ['server.js'] },
      { name: 'remote', type: 'http', url: 'https://remote.test' },
    ]);
    expect(run.state().statusMap).toEqual({ local: 'configured', remote: 'configured' });
    expect(run.state().lastImportedCount).toEqual(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('surfaces the exact persistence failure as an add error and rolls back the optimistic add', async () => {
    mocks.setMcpServers.mockResolvedValue({ success: false, error: 'write rejected' });
    const run = harness();
    run.channel.put(
      addServer({
        name: 'local',
        type: 'stdio',
        command: 'node',
        env: { TOKEN: 'secret' },
      }),
    );
    await settle();

    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'local',
            type: 'stdio',
            command: 'node',
            env: { TOKEN: 'secret' },
          },
        ],
      ],
    ]);
    expect(run.state().servers).toEqual([]);
    expect(run.state().error).toBeNull();
    expect(run.dispatched.slice(-2)).toEqual([
      {
        type: 'mcpSettings/setMutationError',
        payload: [{ action: 'add', message: 'write rejected' }],
      },
      { type: 'mcpSettings/removeServerFromState', payload: ['local'] },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps advanced-save secrets off Redux and resets saved status after the delay', async () => {
    vi.useFakeTimers();
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness();
    run.channel.put(
      saveAdvancedJson(
        JSON.stringify({
          mcpServers: [
            {
              name: 'remote',
              type: 'http',
              url: 'https://remote.test',
              headers: { Authorization: 'Bearer secret' },
              env: { API_KEY: 'secret' },
            },
          ],
        }),
      ),
    );
    await settle();

    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'remote',
            type: 'http',
            url: 'https://remote.test',
            headers: { Authorization: 'Bearer secret' },
            env: { API_KEY: 'secret' },
          },
        ],
      ],
    ]);
    expect(run.state().servers).toEqual([
      {
        name: 'remote',
        type: 'http',
        url: 'https://remote.test',
      },
    ]);
    expect(run.state().advancedSaveStatus).toEqual('saved');
    await vi.advanceTimersByTimeAsync(ADVANCED_SAVED_RESET_MS - 1);
    expect(run.state().advancedSaveStatus).toEqual('saved');
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state().advancedSaveStatus).toEqual('idle');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not let an older cleanup reset a newer in-flight save', async () => {
    vi.useFakeTimers();
    let resolveSecond!: (value: { success: true }) => void;
    mocks.setMcpServers.mockResolvedValueOnce({ success: true }).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSecond = resolve;
      }),
    );
    const run = harness();
    run.channel.put(saveAdvancedJson(JSON.stringify({ mcpServers: [] })));
    await settle();
    await vi.advanceTimersByTimeAsync(ADVANCED_SAVED_RESET_MS / 2);
    run.channel.put(saveAdvancedJson(JSON.stringify({ mcpServers: [] })));
    await settle();
    await vi.advanceTimersByTimeAsync(ADVANCED_SAVED_RESET_MS / 2);
    expect(run.state().advancedSaveStatus).toEqual('saving');
    resolveSecond({ success: true });
    await settle();
    await vi.advanceTimersByTimeAsync(ADVANCED_SAVED_RESET_MS);
    expect(run.state().advancedSaveStatus).toEqual('idle');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('removes a server with the exact canonical request and result action', async () => {
    const servers = [
      { name: 'keep', type: 'stdio' as const, command: 'keep' },
      { name: 'drop', type: 'http' as const, url: 'https://drop.test' },
    ];
    mocks.getMcpServers.mockResolvedValue([
      { ...servers[0], env: { TOKEN: '[REDACTED]' } },
      { ...servers[1], headers: { Authorization: '[REDACTED]' } },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness(mcpSettingsReducer(initialState, setServers(servers)));
    run.channel.put(removeServer('drop'));
    await settle();

    // Pre-save credential read plus the post-save daemon-id refresh.
    expect(mocks.getMcpServers.mock.calls).toEqual([[], []]);
    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'keep',
            type: 'stdio',
            command: 'keep',
            env: { TOKEN: '[REDACTED]' },
          },
        ],
      ],
    ]);
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      { type: 'mcpSettings/removeServerFromState', payload: ['drop'] },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('updates a server with the exact request and preserves only main-owned redacted credentials', async () => {
    const original = { name: 'remote', type: 'http' as const, url: 'https://old.test' };
    mocks.getMcpServers.mockResolvedValue([
      {
        ...original,
        headers: { Authorization: '[REDACTED]' },
      },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness(mcpSettingsReducer(initialState, setServers([original])));
    run.channel.put(
      updateServer('remote', {
        name: 'remote',
        type: 'http',
        url: 'https://new.test',
      }),
    );
    await settle();

    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'remote',
            type: 'http',
            url: 'https://new.test',
            headers: { Authorization: '[REDACTED]' },
          },
        ],
      ],
    ]);
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      {
        type: 'mcpSettings/setServers',
        payload: [
          [
            {
              name: 'remote',
              type: 'http',
              url: 'https://new.test',
            },
          ],
        ],
      },
      { type: 'mcpSettings/setServerStatus', payload: ['remote', 'configured'] },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('toggles a server with the exact disabled request and result actions', async () => {
    const remote = { name: 'remote', type: 'http' as const, url: 'https://remote.test' };
    mocks.getMcpServers.mockResolvedValue([
      {
        ...remote,
        headers: { Authorization: '[REDACTED]' },
      },
    ]);
    mocks.setMcpServers.mockResolvedValue({ success: true });
    const run = harness(mcpSettingsReducer(initialState, setServers([remote])));
    run.channel.put(toggleServer('remote'));
    await settle();

    expect(mocks.setMcpServers.mock.calls).toEqual([
      [
        [
          {
            name: 'remote',
            type: 'http',
            url: 'https://remote.test',
            headers: { Authorization: '[REDACTED]' },
            disabled: true,
          },
        ],
      ],
    ]);
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      { type: 'mcpSettings/toggleServerDisabled', payload: ['remote'] },
      { type: 'mcpSettings/setServerStatus', payload: ['remote', 'disabled'] },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('restarts by daemon id and renders the daemon-confirmed status', async () => {
    const remote = {
      id: 'srv-remote',
      name: 'remote',
      type: 'http' as const,
      url: 'https://remote.test',
    };
    mocks.restartMcpServer.mockResolvedValue({
      serverId: 'srv-remote',
      state: 'auth_required',
      lastError: 'authentication required (HTTP 401)',
    });
    const run = harness({
      ...initialState,
      servers: [remote],
      errorMessages: { 'srv-remote': 'connection failed' },
    });
    run.channel.put(restartServer('srv-remote'));
    await settle();

    expect(mocks.restartMcpServer).toHaveBeenCalledWith('srv-remote');
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/clearServerErrorMessage', payload: ['srv-remote'] },
      { type: 'mcpSettings/setServerStatus', payload: ['srv-remote', 'auth_required'] },
      {
        type: 'mcpSettings/setServerErrorMessage',
        payload: ['srv-remote', 'authentication required (HTTP 401)'],
      },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('ignores an unknown restart target without wire calls or result actions', async () => {
    const run = harness();
    run.channel.put(restartServer('missing'));
    await settle();

    expect(mocks.getMcpServers.mock.calls).toEqual([]);
    expect(mocks.restartMcpServer.mock.calls).toEqual([]);
    expect(run.dispatched).toEqual([]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('authenticates a hosted server through IPC, then restarts it by daemon id', async () => {
    const figma = {
      id: 'srv-figma',
      name: 'figma',
      type: 'http' as const,
      url: 'https://mcp.figma.com/mcp',
      authType: 'oauth' as const,
    };
    mocks.restartMcpServer.mockResolvedValue({ serverId: 'srv-figma', state: 'running' });
    const run = harness({ ...initialState, servers: [figma] });
    run.channel.put(authenticateServer('srv-figma'));
    await settle();

    expect(mocks.invoke).toHaveBeenCalledWith('user-mcp:authenticate', {
      serverId: 'srv-figma',
      url: 'https://mcp.figma.com/mcp',
    });
    expect(mocks.restartMcpServer).toHaveBeenCalledWith('srv-figma');
    expect(run.state().statusMap['srv-figma']).toBe('connected');
    expect(run.state().errorMessages).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps auth-required state when interactive OAuth fails', async () => {
    const figma = {
      id: 'srv-figma',
      name: 'figma',
      type: 'http' as const,
      url: 'https://mcp.figma.com/mcp',
    };
    mocks.invoke.mockResolvedValue({
      success: true,
      data: { success: false, error: 'Sign-in was denied' },
    });
    const run = harness({ ...initialState, servers: [figma] });
    run.channel.put(authenticateServer('srv-figma'));
    await settle();

    expect(mocks.restartMcpServer).not.toHaveBeenCalled();
    expect(run.state().statusMap['srv-figma']).toBe('auth_required');
    expect(run.state().errorMessages['srv-figma']).toBe('Sign-in was denied');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('surfaces the structured error when the daemon record rejects the OAuth request', async () => {
    const figma = {
      id: 'srv-figma',
      name: 'figma',
      type: 'http' as const,
      url: 'https://mcp.figma.com/mcp',
    };
    mocks.invoke.mockResolvedValue({
      success: false,
      error: { code: 'MCP_SERVER_URL_MISMATCH', message: 'URL did not match the saved server' },
    });
    const run = harness({ ...initialState, servers: [figma] });
    run.channel.put(authenticateServer('srv-figma'));
    await settle();

    expect(mocks.restartMcpServer).not.toHaveBeenCalled();
    expect(run.state().statusMap['srv-figma']).toBe('auth_required');
    expect(run.state().errorMessages['srv-figma']).toBe('URL did not match the saved server');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('shows the localized failure, not the developer message, when main rejects the request', async () => {
    const figma = {
      id: 'srv-figma',
      name: 'figma',
      type: 'http' as const,
      url: 'https://mcp.figma.com/mcp',
    };
    mocks.invoke.mockRejectedValue(
      new Error(
        "Error invoking remote method 'user-mcp:authenticate': IpcValidationError: Invalid request for IPC channel 'user-mcp:authenticate': url: A valid MCP server URL is required",
      ),
    );
    const run = harness({ ...initialState, servers: [figma] });
    run.channel.put(authenticateServer('srv-figma'));
    await settle();

    expect(run.state().statusMap['srv-figma']).toBe('auth_required');
    expect(run.state().errorMessages['srv-figma']).toBe(m.mcp_management_authFailed_error());
    run.task.cancel();
    await run.task.toPromise();
  });

  it('dispatches exact failures for load, remove, update, import, toggle, and advanced save', async () => {
    mocks.getMcpServers.mockRejectedValueOnce(new Error('load rejected'));
    const loadRun = harness();
    loadRun.channel.put(loadServers());
    await settle();
    expect(loadRun.dispatched).toEqual([
      { type: 'mcpSettings/setLoading', payload: [true] },
      { type: 'mcpSettings/setError', payload: [null] },
      { type: 'mcpSettings/setError', payload: ['load rejected'] },
      { type: 'mcpSettings/setLoading', payload: [false] },
    ]);
    loadRun.task.cancel();
    await loadRun.task.toPromise();

    const remote = { name: 'remote', type: 'http' as const, url: 'https://remote.test' };
    mocks.getMcpServers.mockResolvedValueOnce([remote]);
    mocks.setMcpServers.mockResolvedValueOnce({ success: false, error: 'remove rejected' });
    const removeRun = harness(mcpSettingsReducer(initialState, setServers([remote])));
    removeRun.channel.put(removeServer('remote'));
    await settle();
    expect(removeRun.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      { type: 'mcpSettings/removeServerFromState', payload: ['remote'] },
      {
        type: 'mcpSettings/setMutationError',
        payload: [{ action: 'remove', message: 'remove rejected' }],
      },
      {
        type: 'mcpSettings/restoreServerToState',
        payload: [{ server: remote, index: 0, disabled: false }],
      },
    ]);
    expect(removeRun.state().servers).toEqual([remote]);
    expect(removeRun.state().error).toBeNull();
    removeRun.task.cancel();
    await removeRun.task.toPromise();

    const duplicate = { name: 'duplicate', type: 'stdio' as const, command: 'node' };
    const updateRun = harness(mcpSettingsReducer(initialState, setServers([remote, duplicate])));
    updateRun.channel.put(updateServer('remote', { ...remote, name: 'duplicate' }));
    await settle();
    expect(updateRun.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      {
        type: 'mcpSettings/setMutationError',
        payload: [
          {
            action: 'update',
            message: m.mcp_management_serverNameExists_error({ name: 'duplicate' }),
          },
        ],
      },
    ]);
    updateRun.task.cancel();
    await updateRun.task.toPromise();

    const importRun = harness();
    importRun.channel.put(importFromJson('not-json'));
    await settle();
    expect(importRun.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      {
        type: 'mcpSettings/setMutationError',
        payload: [
          {
            action: 'import',
            message: 'Unexpected token \'o\', "not-json" is not valid JSON',
          },
        ],
      },
    ]);
    importRun.task.cancel();
    await importRun.task.toPromise();

    mocks.getMcpServers.mockResolvedValueOnce([remote]);
    mocks.setMcpServers.mockResolvedValueOnce({ success: false, error: 'toggle rejected' });
    const toggleRun = harness(mcpSettingsReducer(initialState, setServers([remote])));
    toggleRun.channel.put(toggleServer('remote'));
    await settle();
    expect(toggleRun.dispatched).toEqual([
      { type: 'mcpSettings/setMutationError', payload: [null] },
      { type: 'mcpSettings/toggleServerDisabled', payload: ['remote'] },
      { type: 'mcpSettings/setServerStatus', payload: ['remote', 'disabled'] },
      {
        type: 'mcpSettings/setMutationError',
        payload: [{ action: 'toggle', message: 'toggle rejected' }],
      },
    ]);
    toggleRun.task.cancel();
    await toggleRun.task.toPromise();

    mocks.setMcpServers.mockResolvedValueOnce({ success: false, error: 'advanced rejected' });
    const advancedRun = harness();
    advancedRun.channel.put(saveAdvancedJson(JSON.stringify({ mcpServers: [remote] })));
    await settle();
    expect(advancedRun.dispatched).toEqual([
      { type: 'mcpSettings/setAdvancedSaveStatus', payload: ['saving'] },
      { type: 'mcpSettings/setServers', payload: [[remote]] },
      { type: 'mcpSettings/setDisabledServers', payload: [{}] },
      { type: 'mcpSettings/bulkSetServerStatus', payload: [{ remote: 'configured' }] },
      { type: 'mcpSettings/setAdvancedSaveStatus', payload: ['error', 'advanced rejected'] },
    ]);
    advancedRun.task.cancel();
    await advancedRun.task.toPromise();
  });

  it('workspace-toggles a server via the daemon and stores the confirmed disabled state', async () => {
    const remote = {
      id: 'srv-remote',
      name: 'remote',
      type: 'http' as const,
      url: 'https://remote.test',
    };
    mocks.toggleWorkspaceMcpServer.mockResolvedValue({ success: true, workspaceDisabled: true });
    const run = harness(
      mcpSettingsReducer(initialState, setServers([{ ...remote, id: 'global-server' }])),
      { 'ws-1': [remote] },
    );
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'srv-remote', false));
    await settle();

    expect(mocks.toggleWorkspaceMcpServer.mock.calls).toEqual([['ws-1', 'srv-remote', false]]);
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setWorkspaceMcpServerDisabled', payload: ['ws-1', 'srv-remote', true] },
    ]);
    expect(run.state().byWorkspaceId['ws-1'].disabledServers).toEqual({ 'srv-remote': true });
    expect(run.state().disabledServers).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('workspace-toggle re-enable clears the disabled marker from the confirmed result', async () => {
    const remote = {
      id: 'srv-remote',
      name: 'remote',
      type: 'http' as const,
      url: 'https://remote.test',
    };
    mocks.toggleWorkspaceMcpServer.mockResolvedValue({ success: true, workspaceDisabled: false });
    const seed = mcpSettingsReducer(
      mcpSettingsReducer(initialState, setServers([remote])),
      setWorkspaceMcpServerDisabled('ws-1', 'srv-remote', true),
    );
    const run = harness(seed, { 'ws-1': [remote] });
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'srv-remote', true));
    await settle();

    expect(mocks.toggleWorkspaceMcpServer.mock.calls).toEqual([['ws-1', 'srv-remote', true]]);
    expect(run.state().byWorkspaceId['ws-1'].disabledServers).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('workspace-toggle failure re-hydrates the scoped list instead of writing optimistically', async () => {
    const remote = {
      id: 'srv-remote',
      name: 'remote',
      type: 'http' as const,
      url: 'https://remote.test',
    };
    mocks.toggleWorkspaceMcpServer.mockResolvedValue({ success: false, error: 'not-found' });
    mocks.getWorkspaceDisabledMcpServerKeys.mockResolvedValue([]);
    const run = harness(
      mcpSettingsReducer(initialState, setServers([{ ...remote, id: 'global-server' }])),
      { 'ws-1': [remote] },
    );
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'srv-remote', false));
    await settle();

    expect(mocks.getWorkspaceDisabledMcpServerKeys.mock.calls).toEqual([['ws-1']]);
    expect(run.dispatched).toEqual([
      { type: 'mcpSettings/setWorkspaceDisabledMcpServers', payload: ['ws-1', {}] },
    ]);
    expect(run.state().byWorkspaceId['ws-1']?.disabledServers ?? {}).toEqual({});
    run.task.cancel();
    await run.task.toPromise();
  });

  it('workspace-toggle success without workspaceDisabled re-hydrates instead of inferring from the request', async () => {
    const remote = {
      id: 'srv-remote',
      name: 'remote',
      type: 'http' as const,
      url: 'https://remote.test',
    };
    mocks.toggleWorkspaceMcpServer.mockResolvedValue({ success: true });
    mocks.getWorkspaceDisabledMcpServerKeys.mockResolvedValue(['srv-remote']);
    const run = harness(
      mcpSettingsReducer(initialState, setServers([{ ...remote, id: 'global-server' }])),
      { 'ws-1': [remote] },
    );
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'srv-remote', false));
    await settle();

    expect(mocks.getWorkspaceDisabledMcpServerKeys.mock.calls).toEqual([['ws-1']]);
    expect(run.dispatched).toEqual([
      {
        type: 'mcpSettings/setWorkspaceDisabledMcpServers',
        payload: ['ws-1', { 'srv-remote': true }],
      },
    ]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('workspace-toggle without a daemon id makes no wire call and writes no state', async () => {
    const noId = { name: 'no-id', type: 'stdio' as const, command: 'node' };
    const run = harness(initialState, { 'ws-1': [noId] });
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'no-id', false));
    await settle();

    expect(mocks.toggleWorkspaceMcpServer.mock.calls).toEqual([]);
    expect(run.dispatched).toEqual([]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('hydrates a workspace disabled map from the scoped list and keeps state on a failed read', async () => {
    mocks.getWorkspaceDisabledMcpServerKeys
      .mockResolvedValueOnce(['linear', 'filesystem'])
      .mockResolvedValueOnce(null);
    const run = harness();
    run.channel.put(hydrateWorkspaceMcpDisabled('ws-1'));
    await settle();

    expect(mocks.getWorkspaceDisabledMcpServerKeys.mock.calls).toEqual([['ws-1']]);
    expect(run.state().byWorkspaceId['ws-1'].disabledServers).toEqual({
      linear: true,
      filesystem: true,
    });

    run.channel.put(hydrateWorkspaceMcpDisabled('ws-1'));
    await settle();

    expect(run.state().byWorkspaceId['ws-1'].disabledServers).toEqual({
      linear: true,
      filesystem: true,
    });
    run.task.cancel();
    await run.task.toPromise();
  });
});

describe('MCP identity regression contracts', () => {
  const siblings = [
    { id: 'srv-a', name: 'Desktop tools', type: 'http' as const, url: 'https://a.test' },
    { id: 'srv-b', name: 'Desktop tools', type: 'http' as const, url: 'https://b.test' },
  ];
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setMcpServers.mockResolvedValue({ success: true });
    mocks.getMcpServers.mockResolvedValue(siblings);
    mocks.getMcpServerStatuses.mockResolvedValue([]);
  });

  it('preserves edited IDs, credentials and disabled siblings independently', async () => {
    mocks.getMcpServers.mockResolvedValue([
      { ...siblings[0], headers: { Authorization: 'a-secret' } },
      { ...siblings[1], headers: { Authorization: 'b-secret' }, disabled: true },
    ]);
    const run = harness({ ...initialState, servers: siblings, disabledServers: { 'srv-b': true } });
    run.channel.put(
      updateServer('srv-a', { name: 'Desktop tools', type: 'http', url: 'https://edited.test' }),
    );
    await settle();
    expect(mocks.setMcpServers).toHaveBeenCalledWith([
      { ...siblings[0], url: 'https://edited.test', headers: { Authorization: 'a-secret' } },
      { ...siblings[1], headers: { Authorization: 'b-secret' }, disabled: true },
    ]);
    expect(run.state().servers.map((s) => s.id)).toEqual(['srv-a', 'srv-b']);
    expect(JSON.stringify(run.state())).not.toContain('secret');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('round trips array JSON with same-name IDs and existing names containing spaces', async () => {
    const run = harness({ ...initialState, servers: siblings });
    run.channel.put(saveAdvancedJson(JSON.stringify({ mcpServers: siblings })));
    await settle();
    expect(mocks.setMcpServers).toHaveBeenCalledWith(siblings);
    expect(run.state().advancedSaveStatus).toBe('saved');
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    [
      { ...siblings[0], name: 'first' },
      { ...siblings[1], id: 'srv-a', name: 'second' },
    ],
    [
      { name: 'same', type: 'http' },
      { name: 'same', type: 'http' },
    ],
    [
      { ...siblings[0], name: 'same' },
      { name: 'same', type: 'http' },
    ],
  ])('rejects ambiguous identities before saving %j', async (...configs) => {
    const run = harness();
    run.channel.put(saveAdvancedJson(JSON.stringify({ mcpServers: configs })));
    await settle();
    expect(mocks.setMcpServers).not.toHaveBeenCalled();
    expect(run.state().advancedSaveStatus).toBe('error');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps same-name status results separate and drops results for removed IDs', async () => {
    const statusResolvers: Array<(value: unknown) => void> = [];
    mocks.getMcpServerStatuses.mockReturnValue(
      new Promise((resolve) => {
        statusResolvers.push(resolve);
      }),
    );
    const run = harness();
    run.channel.put(loadServers());
    await settle();
    run.channel.put(removeServer('srv-a'));
    await settle();
    statusResolvers.forEach((resolve) =>
      resolve([
        { serverId: 'srv-a', state: 'error', lastError: 'old' },
        { serverId: 'srv-b', state: 'running' },
      ]),
    );
    await settle();
    expect(run.state().servers).toEqual([siblings[1]]);
    expect(run.state().statusMap['srv-a']).toBeUndefined();
    expect(run.state().statusMap['srv-b']).toBe('connected');
    expect(run.state().errorMessages['srv-a']).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('restores a removed same-name server with its original ID and disabled state', async () => {
    const run = harness({ ...initialState, servers: [siblings[1]] });
    run.channel.put(addServer({ ...siblings[0], disabled: true }));
    await settle();
    expect(mocks.setMcpServers).toHaveBeenCalledWith([
      siblings[1],
      { ...siblings[0], disabled: true },
    ]);
    expect(run.state().disabledServers).toEqual({ 'srv-a': true });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('targets a workspace toggle by ID when names match', async () => {
    mocks.toggleWorkspaceMcpServer.mockResolvedValue({ success: true, workspaceDisabled: true });
    const run = harness({ ...initialState, servers: siblings }, { 'ws-1': siblings });
    run.channel.put(toggleWorkspaceMcpServer('ws-1', 'srv-b', false));
    await settle();
    expect(mocks.toggleWorkspaceMcpServer).toHaveBeenCalledWith('ws-1', 'srv-b', false);
    expect(run.state().byWorkspaceId['ws-1'].disabledServers).toEqual({ 'srv-b': true });
    run.task.cancel();
    await run.task.toPromise();
  });
});

describe('MCP mutation failures stay out of the load-error channel (intent#5757)', () => {
  const keep = { id: 'srv-keep', name: 'keep', type: 'stdio' as const, command: 'keep' };
  const drop = { id: 'srv-drop', name: 'drop', type: 'http' as const, url: 'https://drop.test' };
  const local = { name: 'local', type: 'stdio' as const, command: 'node' };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMcpServers.mockResolvedValue([]);
    mocks.getMcpServerStatuses.mockResolvedValue([]);
  });

  const seeded = () => ({
    ...initialState,
    servers: [drop, keep],
    statusMap: { 'srv-drop': 'disabled' as const, 'srv-keep': 'connected' as const },
    errorMessages: { 'srv-drop': 'stale' },
    disabledServers: { 'srv-drop': true as const },
  });

  it.each([
    [
      'returns success: false',
      () => mocks.setMcpServers.mockResolvedValue({ success: false, error: 'write rejected' }),
    ],
    ['throws', () => mocks.setMcpServers.mockRejectedValue(new Error('write rejected'))],
  ])('rolls back an optimistic add when persist %s', async (_label, arrange) => {
    arrange();
    const run = harness({
      ...initialState,
      servers: [keep],
      statusMap: { 'srv-keep': 'connected' },
    });
    run.channel.put(addServer(local));
    await settle();

    expect(run.state().servers).toEqual([keep]);
    expect(run.state().statusMap).toEqual({ 'srv-keep': 'connected' });
    expect(run.state().error).toBeNull();
    expect(run.state().mutationError).toEqual({ action: 'add', message: 'write rejected' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    [
      'returns success: false',
      () => mocks.setMcpServers.mockResolvedValue({ success: false, error: 'write rejected' }),
    ],
    ['throws', () => mocks.setMcpServers.mockRejectedValue(new Error('write rejected'))],
  ])('restores the removed row in place when persist %s', async (_label, arrange) => {
    arrange();
    const run = harness(seeded());
    run.channel.put(removeServer('srv-drop'));
    await settle();

    expect(run.state().servers).toEqual([drop, keep]);
    expect(run.state().statusMap).toEqual({ 'srv-drop': 'disabled', 'srv-keep': 'connected' });
    expect(run.state().errorMessages).toEqual({ 'srv-drop': 'stale' });
    expect(run.state().disabledServers).toEqual({ 'srv-drop': true });
    expect(run.state().error).toBeNull();
    expect(run.state().mutationError).toEqual({ action: 'remove', message: 'write rejected' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('reports a duplicate-name add as an add error without touching the list or the wire', async () => {
    const run = harness({ ...initialState, servers: [local] });
    run.channel.put(addServer({ name: 'local', type: 'stdio', command: 'other' }));
    await settle();

    expect(mocks.setMcpServers).not.toHaveBeenCalled();
    expect(run.state().servers).toEqual([local]);
    expect(run.state().error).toBeNull();
    expect(run.state().mutationError).toEqual({
      action: 'add',
      // The identity check runs before the name check and rejects the duplicate first.
      message: 'Duplicate MCP server identity: local',
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('clears a previous mutation error when the next mutation succeeds', async () => {
    mocks.setMcpServers.mockResolvedValueOnce({ success: false, error: 'write rejected' });
    mocks.setMcpServers.mockResolvedValueOnce({ success: true });
    const run = harness(seeded());
    run.channel.put(removeServer('srv-drop'));
    await settle();
    expect(run.state().mutationError).not.toBeNull();
    run.channel.put(removeServer('srv-drop'));
    await settle();
    expect(run.state().servers).toEqual([keep]);
    expect(run.state().mutationError).toBeNull();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('rolls back both of two overlapping adds whose saves are rejected', async () => {
    const rejects: Array<(value: unknown) => void> = [];
    mocks.setMcpServers.mockImplementation(() => new Promise((resolve) => rejects.push(resolve)));
    const run = harness({ ...initialState, servers: [keep] });
    run.channel.put(addServer(local));
    await settle();
    run.channel.put(addServer({ name: 'other', type: 'stdio', command: 'other' }));
    await settle();
    expect(run.state().servers.map((server) => server.name)).toEqual(['keep', 'local', 'other']);

    for (const reject of rejects) reject({ success: false, error: 'write rejected' });
    await settle();
    await settle();

    expect(run.state().servers).toEqual([keep]);
    expect(run.state().error).toBeNull();
    expect(run.state().mutationError).toEqual({ action: 'add', message: 'write rejected' });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('reports a failed import as an import error and never as a completed import', async () => {
    mocks.setMcpServers.mockResolvedValue({ success: false, error: 'write rejected' });
    const run = harness();
    run.channel.put(importFromJson(JSON.stringify({ mcpServers: { local } })));
    await settle();

    expect(run.state().mutationError).toEqual({ action: 'import', message: 'write rejected' });
    expect(run.state().error).toBeNull();
    expect(run.state().lastImportedCount).toBeNull();
    expect(run.dispatched).not.toContainEqual(
      expect.objectContaining({ type: 'mcpSettings/importFromJsonCompleted' }),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('still reports a real load failure through the load-error channel', async () => {
    mocks.getMcpServers.mockRejectedValueOnce(new Error('load rejected'));
    const run = harness();
    run.channel.put(loadServers());
    await settle();
    expect(run.state().error).toEqual('load rejected');
    expect(run.state().mutationError).toBeNull();
    run.task.cancel();
    await run.task.toPromise();
  });
});
