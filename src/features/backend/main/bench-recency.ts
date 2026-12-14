import { scanDockHumanMessages, type DockHumanScan } from '../../hud/utils/dock-recency';
import type { JsonRpcClient } from './json-rpc-client';
import { collectListPages } from '../../../shared/paged-list';
import { deriveAgentHasUnread } from '../../../shared/utils/agent-unread';
import { classifyAgentScope } from '../../../shared/utils/agent-scope';
import type { UserMessageIndexItem } from '$shared/types/user-message-index';

import {
  benchRepository,
  cleanPreviewText,
  type BenchSummary,
  type BenchWorkspace,
} from '../../../shared/types/bench';

type Summary = BenchSummary & {
  statusMessage?: string;
  createdAt?: string;
  id: string;
  title: string;
  label?: string | null;
  repositoryOwner?: string;
  repositoryName?: string;
  agentSummary?: {
    agents?: {
      id: string;
      name?: string;
      parentAgentId?: string;
      isBackground?: boolean;
      lastActivity?: string;
    }[];
  };
};
type Entry = DockHumanScan & { activity?: string };
const cache = new WeakMap<Electron.WebContents, Map<string, Entry>>();

type Reply = Parameters<typeof deriveAgentHasUnread>[0] & {
  lastAgentResponse?: string;
  digest?: string;
  lastActivity?: string;
};

async function unreadPreview(client: JsonRpcClient, workspaceId: string) {
  const page = await collectListPages(
    (params) =>
      client.request<{ agents: Reply[] }>(
        'agent.list',
        { ...params, scope: 'topLevel' },
        { timeoutMs: 3000 },
      ),
    { workspaceId },
    'agents',
  );
  const replies = (page?.agents ?? [])
    .filter((agent) => !agent.notificationsMuted && classifyAgentScope(agent) === 'topLevel')
    .sort(
      (a, b) =>
        Number(deriveAgentHasUnread(b)) - Number(deriveAgentHasUnread(a)) ||
        (Date.parse(b.lastActivity ?? '') || 0) - (Date.parse(a.lastActivity ?? '') || 0),
    );
  for (const reply of replies) {
    const text =
      cleanPreviewText(reply.lastAgentResponse ?? '') || cleanPreviewText(reply.digest ?? '');
    if (text) return text;
  }
}

export async function rankBenchWorkspaces(
  sender: Electron.WebContents,
  host: string,
  client: JsonRpcClient,
  workspaces: Summary[],
  summaryOnly = false,
  includePreviews = false,
) {
  const rows = workspaces.map((workspace): BenchWorkspace => ({
    id: workspace.id,
    title: workspace.title,
    label: workspace.label ?? null,
    waiting: workspace.attention === 'unread',
    preview:
      includePreviews && workspace.attention === 'unread'
        ? cleanPreviewText(workspace.statusMessage ?? '') || undefined
        : undefined,
    status: {
      displayStatus: workspace.displayStatus,
      activity: workspace.activity,
      attention: workspace.attention,
      waiting: workspace.waiting,
    },
    repository: benchRepository(workspace),
    agents: (workspace.agentSummary?.agents ?? [])
      .filter((agent) => !agent.parentAgentId && !agent.isBackground)
      .map((agent) => agent.name ?? ''),
    sent: 0,
    created: Date.parse(workspace.createdAt ?? '') || 0,
  }));
  if (includePreviews) {
    const unread = rows.filter((row) => row.waiting);
    let next = 0;
    async function previewWorker() {
      while (next < unread.length && !sender.isDestroyed()) {
        const row = unread[next++];
        const preview = await unreadPreview(client, row.id).catch(() => undefined);
        if (preview) row.preview = preview;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, unread.length) }, previewWorker));
  }
  if (summaryOnly) return rows;
  const scans = cache.get(sender) ?? new Map<string, Entry>();
  cache.set(sender, scans);
  const identity = await client
    .request<{ id: string }>('principal.me', {}, { timeoutMs: 5000 })
    .catch(() => null);
  const principalId = identity?.id;
  if (typeof principalId !== 'string' || !principalId.trim()) return rows;
  const jobs = workspaces.flatMap((workspace, index) =>
    (workspace.agentSummary?.agents ?? [])
      .filter((agent) => !agent.parentAgentId && !agent.isBackground)
      .map((agent) => ({ agent, row: rows[index] })),
  );
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length && !sender.isDestroyed()) {
      const { agent, row } = jobs[cursor++];
      const key = JSON.stringify([host, principalId, row.id, agent.id]);
      let entry = scans.get(key);
      if (!entry || !agent.lastActivity || entry.activity !== agent.lastActivity) {
        const scan = await scanDockHumanMessages(
          async (page) => {
            const result = await client.request<{
              items: UserMessageIndexItem[];
              total: number;
              nextToken?: string | null;
            }>(
              'agent.listUserMessages',
              {
                workspaceId: row.id,
                agentId: agent.id,
                previewChars: 80,
                ...page,
              },
              { timeoutMs: 10000 },
            );
            return { ok: true, ...result };
          },
          entry,
          principalId,
        ).catch(() => null);
        if (scan) {
          entry = { ...scan, activity: agent.lastActivity };
          scans.set(key, entry);
        }
      }
      row.sent = Math.max(row.sent, entry?.latest ?? 0);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  return rows;
}
