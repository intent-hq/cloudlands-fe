import { expect, it } from 'vitest';
import type { AgentId, AgentSession } from '$shared/types';
import { isBenchDirectAgent } from './bench-direct-agent';

it('keeps direct forks and excludes delegated, background and unavailable chats', () => {
  const session = (id: string, fields: Partial<AgentSession> = {}): AgentSession => ({
    id,
    name: id,
    workspaceId: 'workspace',
    backendSessionId: null,
    status: 'active' as AgentSession['status'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    messages: [],
    ...fields,
  });
  const rows = [
    session('direct'),
    session('fork', { parentSessionId: 'direct' as AgentId }),
    session('child', { parentAgentId: 'direct' as AgentId }),
    session('legacy', { metadata: { createdByAgentId: 'direct' } as AgentSession['metadata'] }),
    session('background', { isBackground: true }),
    session('retired', { retiredAt: '2026-01-02T00:00:00Z' }),
    session('pending', { pendingDeleteAt: '2026-01-02T00:00:00Z' }),
    session('deleted', { status: 'deleted' as AgentSession['status'] }),
  ];
  expect(rows.filter(isBenchDirectAgent).map((row) => row.id)).toEqual(['direct', 'fork']);
});
