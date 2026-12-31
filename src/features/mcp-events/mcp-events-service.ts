/**
 * MCP Events extension & MRTR elicitation read/cancel/respond surface
 * (PROTOCOL §5.22.3, §5.22.4, §6.5).
 */
import { backendRequest } from '$lib/client/live/backend-transport';

type McpEventDeliveryMode = 'push' | 'poll';

type McpEventSubscriptionState =
  'active' | 'cancelled' | 'expired' | 'revoked' | 'terminated' | 'error';

export interface McpEventSubscription {
  subscriptionId: string;
  workspaceId: string;
  agentId: string;
  serverId: string;
  eventName: string;
  arguments?: Record<string, unknown>;
  deliveryMode: McpEventDeliveryMode;
  state: McpEventSubscriptionState;
  expiresAt: string;
  eventCount: number;
  wakeCount: number;
  createdAt: string;
  updatedAt: string;
  cursor?: string;
  lastEventAt?: string;
  lastError?: string;
}

export interface McpElicitationSchemaProperty {
  type?: string;
  title?: string;
  description?: string;
  enum?: Array<string | number | boolean>;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

interface McpElicitationSchema {
  type?: string;
  properties?: Record<string, McpElicitationSchemaProperty>;
  required?: string[];
}

export interface McpElicitationRequest {
  requestId: string;
  workspaceId: string;
  agentId: string;
  serverId: string;
  serverName: string;
  mode: 'form' | 'url';
  message: string;
  requestedSchema?: McpElicitationSchema;
  url?: string;
  createdAt: string;
  expiresAt: string;
}

export type McpElicitationAction = 'accept' | 'decline' | 'cancel';

export interface McpEventChangedData {
  workspaceId?: string;
  subscription?: McpEventSubscription;
}

export interface McpElicitationRequestedData {
  workspaceId?: string;
  elicitation?: McpElicitationRequest;
}

export interface McpElicitationResolvedData {
  workspaceId?: string;
  requestId?: string;
  action?: McpElicitationAction | 'timeout';
}

export function foldMcpEventSubscriptionChanged(
  subscriptions: McpEventSubscription[],
  data: McpEventChangedData,
): McpEventSubscription[] {
  const sub = data.subscription;
  if (!sub?.subscriptionId) return subscriptions;
  if (sub.state !== 'active') {
    return subscriptions.filter((row) => row.subscriptionId !== sub.subscriptionId);
  }
  const idx = subscriptions.findIndex((row) => row.subscriptionId === sub.subscriptionId);
  if (idx === -1) return [...subscriptions, sub];
  return subscriptions.map((row, i) => (i === idx ? sub : row));
}

export function foldMcpElicitationRequested(
  elicitations: McpElicitationRequest[],
  data: McpElicitationRequestedData,
): McpElicitationRequest[] {
  const req = data.elicitation;
  if (!req?.requestId) return elicitations;
  const idx = elicitations.findIndex((row) => row.requestId === req.requestId);
  if (idx === -1) return [...elicitations, req];
  return elicitations.map((row, i) => (i === idx ? req : row));
}

export function foldMcpElicitationResolved(
  elicitations: McpElicitationRequest[],
  data: McpElicitationResolvedData,
): McpElicitationRequest[] {
  const requestId = data.requestId;
  if (!requestId) return elicitations;
  return elicitations.filter((row) => row.requestId !== requestId);
}

function isMethodNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown };
  if (err.code === -32601) return true;
  if (typeof err.message === 'string' && /method not found|-32601/i.test(err.message)) return true;
  return false;
}

const MCP_EVENTS_PAGE_LIMIT = 200;

export async function listMcpEventSubscriptions(
  workspaceId: string,
): Promise<McpEventSubscription[]> {
  const subscriptions: McpEventSubscription[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  try {
    do {
      const result = await backendRequest<{
        subscriptions?: McpEventSubscription[];
        nextCursor?: string;
      }>('mcp.events.list', {
        workspaceId,
        limit: MCP_EVENTS_PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      });
      if (Array.isArray(result?.subscriptions)) {
        subscriptions.push(...result.subscriptions);
      }
      const next = result?.nextCursor;
      if (typeof next === 'string' && next && !seen.has(next)) {
        seen.add(next);
        cursor = next;
      } else if (next !== undefined && next !== null) {
        // i18n-ignore (diagnostic for a misbehaving host, logged by the saga)
        throw new Error('mcp.events.list returned a repeated or malformed cursor');
      } else {
        cursor = undefined;
      }
    } while (cursor);
    return subscriptions;
  } catch (error) {
    if (isMethodNotFound(error)) return [];
    throw error;
  }
}

export async function cancelMcpEventSubscription(
  workspaceId: string,
  subscriptionId: string,
): Promise<void> {
  await backendRequest('mcp.events.cancel', { workspaceId, subscriptionId });
}

export async function listMcpElicitations(workspaceId: string): Promise<McpElicitationRequest[]> {
  try {
    const result = await backendRequest<{ elicitations?: McpElicitationRequest[] }>(
      'mcp.elicitation.list',
      { workspaceId },
    );
    return Array.isArray(result?.elicitations) ? result.elicitations : [];
  } catch (error) {
    if (isMethodNotFound(error)) return [];
    throw error;
  }
}

export async function respondToMcpElicitation(
  workspaceId: string,
  requestId: string,
  action: McpElicitationAction,
  content?: Record<string, unknown>,
): Promise<void> {
  await backendRequest('mcp.elicitation.respond', {
    workspaceId,
    requestId,
    action,
    ...(content !== undefined ? { content } : {}),
  });
}
