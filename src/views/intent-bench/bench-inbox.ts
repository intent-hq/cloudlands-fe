import {
  benchActivity,
  benchMembershipKey,
  type BenchSectionsState,
} from '$features/desktop-views/sdk/preferences';
import { isBenchDirectAgent } from './bench-direct-agent';
import type { RemoteRow } from './bench-remote';
import {
  benchRepository,
  cleanPreviewText,
  type BenchSummary,
  WorkspaceStatus,
  type AgentMessage,
  type AgentSession,
  type Workspace,
} from '$features/desktop-views/sdk/contracts';
import {
  store,
  selectWorkspaceItems,
  selectAllWorkspaceAgents,
  selectForegroundWorkspaceAgents,
  selectPermissionRequests,
  selectPrincipalSnapshot,
  isPinnedWorkspaceLabel,
} from '$features/desktop-views/sdk/state';
import {
  selectHomePersistenceScope,
  getHomeAttentionRequests,
} from '$features/desktop-views/sdk/home';

export type BenchInboxKind =
  'approval' | 'question' | 'discussion' | 'blocker' | 'failed' | 'unread' | 'update';

export interface BenchInboxEvent {
  id: string;
  kind: BenchInboxKind;
  unread?: boolean;
  agentId?: string;
  messageId?: string;
  agentName?: string;
  reason?: string;
  subject?: string;
  snippet?: string;
  timestamp?: number;
  repository?: string;
  label?: string | null;
}

export interface BenchRemoteInboxItem {
  row: RemoteRow;
  kind: BenchInboxKind;
  update: boolean;
  timestamp: number;
}

function hasUpdate(status: BenchSummary) {
  return (
    status.attention === 'review_required' ||
    status.displayStatus === 'complete' ||
    status.displayStatus === 'pr_ready'
  );
}

function parseTimestamp(value?: string | Date | null): number {
  if (!value) return 0;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractMessageText(message: AgentMessage | undefined): string {
  if (!message) return '';
  const parts: string[] = [];
  for (const block of message.contentBlocks ?? []) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text);
    }
  }
  return cleanPreviewText(parts.join(' '));
}

function latestAssistantMessage(agent: AgentSession | undefined): AgentMessage | undefined {
  if (!agent?.messages?.length) return undefined;
  return agent.messages.findLast(
    (message) => message.role === 'assistant' && extractMessageText(message).length > 0,
  );
}

function messageById(
  agent: AgentSession | undefined,
  messageId: string | null | undefined,
): AgentMessage | undefined {
  if (!agent?.messages?.length || !messageId) return undefined;
  return agent.messages.find((message) => message.id === messageId);
}

function customLabel(workspace: Workspace): string | null {
  const label = workspace.label?.trim();
  return label && !isPinnedWorkspaceLabel(label) ? label : null;
}

export function isNeedsMeKind(kind: BenchInboxKind): boolean {
  return (
    kind === 'approval' ||
    kind === 'question' ||
    kind === 'discussion' ||
    kind === 'blocker' ||
    kind === 'failed'
  );
}

export function remoteInbox(
  rows: RemoteRow[],
  preferences: BenchSectionsState | null,
): BenchRemoteInboxItem[] {
  return rows
    .flatMap<BenchRemoteInboxItem>((row) => {
      const status = row.status;
      const activity = benchActivity(
        preferences ?? {},
        benchMembershipKey(row.connection, row.id),
        preferences !== null && row.waiting,
      );
      if (!preferences || activity.muted) return [];
      const timestamp = row.sent || row.created || 0;
      if (status.displayStatus === 'failed') {
        return [{ row, kind: 'failed', update: false, timestamp }];
      }
      if (status.displayStatus === 'blocked') {
        return [{ row, kind: 'blocker', update: false, timestamp }];
      }
      if (status.displayStatus === 'needs_attention') {
        return [{ row, kind: 'question', update: false, timestamp }];
      }
      if (activity.waiting) {
        return [{ row, kind: 'unread', update: false, timestamp }];
      }
      if (hasUpdate(status) && activity.updates) {
        return [{ row, kind: 'update', update: true, timestamp }];
      }
      return [];
    })
    .sort((a, b) => b.timestamp - a.timestamp);
}

export const selectBenchInbox = store.createSelector((state) => {
  const ready = !!selectPrincipalSnapshot.select(state);
  const triage = state.benchInbox;
  const records = triage.scope === selectHomePersistenceScope.select(state) ? triage.records : {};
  const permissions = selectPermissionRequests.select(state);
  return selectWorkspaceItems
    .select(state)
    .filter(
      (workspace) =>
        ready &&
        workspace.status === WorkspaceStatus.Active &&
        !state.benchSections.muted?.[
          benchMembershipKey(state.connections.windowBackendId, workspace.id)
        ],
    )
    .map((workspace) => {
      const agents = selectAllWorkspaceAgents.select(state, workspace.id);
      const directAgents = selectForegroundWorkspaceAgents
        .select(state, workspace.id)
        .filter(isBenchDirectAgent);
      const agentById = new Map<string, (typeof agents)[number]>(
        agents.map((agent) => [agent.id, agent]),
      );
      const requests = getHomeAttentionRequests(workspace.id, agents);
      const approvals = permissions.filter((request) =>
        agents.some((agent) => agent.id === request.sessionId),
      );
      const repository = benchRepository(workspace);
      const label = customLabel(workspace);
      const workspaceUpdatedAt = parseTimestamp(workspace.updatedAt ?? workspace.createdAt);
      const membershipKey = benchMembershipKey(state.connections.windowBackendId, workspace.id);
      const activity = benchActivity(ready ? state.benchSections : {}, membershipKey, ready);

      const coveredAgentIds = new Set<string>();
      const rawEvents: BenchInboxEvent[] = [];

      for (const approval of approvals) {
        coveredAgentIds.add(approval.sessionId);
        const agent = agentById.get(approval.sessionId);
        const lastMsg = latestAssistantMessage(agent);
        const description = approval.description ? cleanPreviewText(approval.description) : '';
        rawEvents.push({
          id: JSON.stringify([workspace.id, 'approval', approval.requestId]),
          kind: 'approval',
          unread: agent?.hasUnread,
          agentId: approval.sessionId,
          agentName: agent?.name,
          reason: approval.title,
          subject: approval.title,
          snippet: description || extractMessageText(lastMsg) || undefined,
          timestamp:
            parseTimestamp(lastMsg?.timestamp) ||
            parseTimestamp(agent?.lastActivity) ||
            workspaceUpdatedAt,
          repository,
          label,
        });
      }

      for (const request of requests) {
        if (coveredAgentIds.has(request.agentId)) continue;
        coveredAgentIds.add(request.agentId);
        const agent = agentById.get(request.agentId);
        const targetMsg =
          messageById(agent, request.questionMessageId) ?? latestAssistantMessage(agent);
        const snippet = extractMessageText(targetMsg);
        rawEvents.push({
          id: JSON.stringify([
            workspace.id,
            request.agentId,
            request.kind,
            request.questionMessageId,
            request.timestamp,
            request.reason,
          ]),
          kind: request.kind,
          unread: agent?.hasUnread,
          agentId: request.agentId,
          agentName: request.agentName,
          reason: request.reason ?? request.agentName,
          subject: request.reason?.trim() || workspace.statusMessage?.trim() || undefined,
          snippet: snippet || undefined,
          timestamp:
            parseTimestamp(request.timestamp) ||
            parseTimestamp(targetMsg?.timestamp) ||
            parseTimestamp(agent?.lastActivity) ||
            workspaceUpdatedAt,
          repository,
          label,
        });
      }

      if (activity.waiting) {
        const unreadAgents = directAgents.filter(
          (agent) => agent.hasUnread && !coveredAgentIds.has(agent.id),
        );
        for (const agent of unreadAgents) {
          coveredAgentIds.add(agent.id);
          const lastMsg = latestAssistantMessage(agent);
          const snippet =
            extractMessageText(lastMsg) || cleanPreviewText(agent.lastAgentResponse ?? '');
          const ts =
            parseTimestamp(lastMsg?.timestamp) ||
            parseTimestamp(agent.lastActivity) ||
            workspaceUpdatedAt;
          rawEvents.push({
            id: JSON.stringify([workspace.id, 'unread', agent.id, lastMsg?.id ?? ts]),
            kind: 'unread',
            unread: true,
            agentId: agent.id,
            messageId: agent.lastMessageId ?? lastMsg?.id,
            agentName: agent.name,
            reason: workspace.statusMessage || snippet || agent.name,
            subject: workspace.statusMessage?.trim() || undefined,
            snippet: snippet || undefined,
            timestamp: ts,
            repository,
            label,
          });
        }
        if (
          unreadAgents.length === 0 &&
          rawEvents.length === 0 &&
          workspace.attention === 'unread'
        ) {
          const primaryAgent = directAgents[0];
          const lastMsg = latestAssistantMessage(primaryAgent);
          const snippet =
            extractMessageText(lastMsg) || cleanPreviewText(primaryAgent?.lastAgentResponse ?? '');
          rawEvents.push({
            id: JSON.stringify([
              workspace.id,
              'unread-workspace',
              workspace.statusMessage,
              workspaceUpdatedAt,
            ]),
            kind: 'unread',
            unread: true,
            agentId: primaryAgent?.id,
            agentName: primaryAgent?.name,
            reason: workspace.statusMessage || snippet || undefined,
            subject: workspace.statusMessage?.trim() || undefined,
            snippet: snippet || undefined,
            timestamp: parseTimestamp(lastMsg?.timestamp) || workspaceUpdatedAt,
            repository,
            label,
          });
        }
      }

      if (rawEvents.length === 0 && hasUpdate(workspace) && activity.updates) {
        const primaryAgent = directAgents[0];
        const lastMsg = latestAssistantMessage(primaryAgent);
        rawEvents.push({
          id: JSON.stringify([
            workspace.id,
            workspace.attention,
            workspace.displayStatus,
            workspace.statusMessage,
          ]),
          kind: 'update',
          agentId: primaryAgent?.id,
          agentName: primaryAgent?.name,
          reason: workspace.statusMessage,
          subject: workspace.statusMessage?.trim() || undefined,
          snippet: extractMessageText(lastMsg) || undefined,
          timestamp: parseTimestamp(lastMsg?.timestamp) || workspaceUpdatedAt,
          repository,
          label,
        });
      }

      return {
        workspace,
        events: rawEvents.filter((event) => event.kind === 'approval' || records[event.id] !== 0),
      };
    });
});
