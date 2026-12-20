import { expect, it, vi } from 'vitest';
import { rankBenchWorkspaces } from './bench-recency';
import type { JsonRpcClient } from './json-rpc-client';

it('previews only the newest unread direct reply and keeps status on a failed read', async () => {
  const reply = {
    lastMessageRole: 'assistant',
    lastMessageId: 'new',
    lastAgentResponse: 'Try the **desktop** build.',
    lastActivity: '2026-12-13T10:00:00Z',
  };
  const request = vi.fn(async (_method: string, params: { workspaceId: string }) => {
    if (params.workspaceId !== 'ready') throw new Error('offline');
    return {
      agents: [
        { ...reply, lastAgentResponse: 'old', lastActivity: '2026-12-12T10:00:00Z' },
        reply,
        { ...reply, notificationsMuted: true, lastActivity: '2026-12-14T10:00:00Z' },
        { ...reply, metadata: { lastSeenMessageId: 'new' }, lastActivity: '2026-12-15T10:00:00Z' },
      ],
    };
  });
  const rows = await rankBenchWorkspaces(
    { isDestroyed: () => false } as Electron.WebContents,
    'host',
    { request } as unknown as JsonRpcClient,
    ['ready', 'offline', 'read'].map((id) => ({
      id,
      title: id,
      attention: id === 'read' ? 'none' : 'unread',
      statusMessage: 'Checking',
    })),
    true,
    true,
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(rows.map((row) => row.preview)).toEqual(['Try the desktop build.', 'Checking', undefined]);
});

it('ranks by the connected principal and skips message reads when identity is unavailable', async () => {
  const sender = { isDestroyed: () => false } as Electron.WebContents;
  let principal = 'alice';
  const items = ['alice', 'bob'].map((id, index) => ({
    id,
    createdAt: new Date(1000 + index * 1000).toISOString(),
    preview: 'hello',
    metadata: { fromPrincipalId: id },
  }));
  const request = vi.fn(async (method: string) => {
    if (method === 'principal.me') {
      if (!principal) throw new Error('identity unavailable');
      return { id: principal };
    }
    return { items, total: items.length };
  });
  const rank = () =>
    rankBenchWorkspaces(sender, 'host', { request } as unknown as JsonRpcClient, [
      {
        id: 'workspace',
        title: 'Work',
        activity: 'agent_running',
        agentSummary: { agents: [{ id: 'chat', lastActivity: 'unchanged' }] },
      },
    ]);
  expect(await rank()).toMatchObject([{ sent: 1000, status: { activity: 'agent_running' } }]);
  principal = 'bob';
  expect(await rank()).toMatchObject([{ sent: 2000 }]);
  principal = '';
  expect(await rank()).toMatchObject([{ title: 'Work', sent: 0 }]);
  expect(request.mock.calls.filter(([method]) => method === 'agent.listUserMessages')).toHaveLength(
    2,
  );
});

it('returns startup groups without waiting for principal or message reads', async () => {
  const request = vi.fn();
  const rows = await rankBenchWorkspaces(
    {} as Electron.WebContents,
    'host',
    { request } as unknown as JsonRpcClient,
    [
      {
        id: 'w',
        title: 'Work',
        repositoryName: 'repo',
        agentSummary: { agents: [{ id: 'chat' }] },
      },
    ],
    true,
  );
  expect(rows).toMatchObject([{ id: 'w', repository: 'repo', sent: 0 }]);
  expect(request).not.toHaveBeenCalled();
});
