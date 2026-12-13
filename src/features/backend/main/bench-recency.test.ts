import { expect, it, vi } from 'vitest';
import { rankBenchWorkspaces } from './bench-recency';
import type { JsonRpcClient } from './json-rpc-client';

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
