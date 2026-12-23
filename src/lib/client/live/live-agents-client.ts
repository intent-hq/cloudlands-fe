import { isSteerUnsupportedError } from '$features/agent-steer/steer-unsupported';
import { parseContextUsage } from '$features/resume-cost/utils/context-usage';
import type {
  HandOffOutcome,
  HandOffRequest,
  HandOffResult,
} from '$features/resume-cost/utils/hand-off';
import type { AgentCompactOutcome } from '$features/resume-cost/resume-cost-types';
import { isAgentBusyError } from '$features/resume-cost/utils/agent-busy';
import { CHAT_PAGE_SIZE } from '$shared/constants';
import { m } from '$shared/paraglide/messages.js';
/**
 * Live agents domain backed by the intentd daemon.
 *
 * Reads resolve via `agent.list({ workspaceId })` / `agent.get({ agentId })`.
 * `subscribe` aggregates agents across workspaces, converging via one typed
 * per-workspace `agent.subscribe` channel per workspace (PROTOCOL §6.9) —
 * the sole data path (intent-hq/monorepo#1697); there is no legacy
 * events-driven `agent.list` refetch.
 */
import { isAgentNotFoundError } from '$features/agent/utils/agent-not-found-error';
import { AgentStatus, isContentBlock } from '$shared/types';
import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
import { deriveAgentHasUnread } from '$shared/utils/agent-unread';
import type {
  AgentDelegatedCounts,
  AgentDelegatedParentCounts,
  AgentMessage,
  AgentScopeCounts,
  AgentSession,
  ContentBlock,
} from '$shared/types';
import type { AgentPermissionPolicy, QueuedMessage } from '$shared/types/agent-session';
import type { MessageBlockImageReference } from '$shared/types/wire-image-block';
import type {
  CondensedGroupHeadersOptions,
  CondensedGroupHeadersPage,
  CondensedGroupMessagesOptions,
  CondensedGroupMessagesPage,
  CondensedTimelinePage,
  CondensedTimelineRequestOptions,
} from '$shared/types/condensed-timeline';
import {
  normalizeCondensedGroupHeadersPage,
  normalizeCondensedGroupMessagesPage,
  normalizeCondensedTimelinePage,
} from './condensed-timeline-reconciler';
import type {
  AgentCancelDeleteResult,
  AgentCreateRequest,
  AgentDeleteResult,
  AgentListOptions,
  AgentListResult,
  AgentRetireResult,
  AgentsClient,
  FileBlock,
  ImageBlock,
  MessageBlockPage,
  MutationResult,
  PermissionOutcome,
  RespondPermissionResult,
  SubscriptionHandler,
  Unsubscribe,
  UserMessageIndexItem,
  UserMessageIndexPageOptions,
  UserMessageIndexResult,
} from '../app-client';
import { collectListPages } from '$shared/paged-list';
import { backendRequest, readBackendHello } from './backend-transport';
import {
  classifyGoalRequestError,
  parseGoalCommandResult,
  parseGoalSetBy,
  parseSetGoalResult,
  type GoalCommandOutcome,
  type SetGoalOutcome,
} from '$features/conversation-goal/utils/goal-command';
import type { RpcProposalItem, RpcProposalResolution } from '$shared/types/rpc-proposal';
import {
  parseSecretListing,
  type SecretAnswerResult,
  type SecretListing,
} from '$shared/types/secret-request-resource';
import { isForbiddenErrorResponse } from './backend-transport-types';
import { createDeltaSubscription } from './delta-subscription';
import {
  mutationErrorMessage,
  newIdempotencyKey,
  runMutation,
  subscribeWorkspaceIds,
} from './live-support';

/**
 * agentId → workspaceId cache populated by every `normalizeAgent` call (so any
 * `list`/`get`/subscribe ingest also primes it). `agent.sendMessage` (§5.5)
 * requires `workspaceId`, but the seam's `send(agentId, message)` does not
 * carry it — this index lets us recover it without changing the public method
 * signature. Miss → fall back to a fresh `agent.get`.
 */
const agentWorkspaceIndex = new Map<string, string>();

const MAX_OUTBOUND_FRAME_BYTES = 41_943_040;
const OVERSIZED_CONVERSATION_RESPONSE =
  /^response for agent\.getConversation exceeds maximum outbound frame size: ([1-9][0-9]*) bytes > 41943040 bytes$/;

function isOversizedConversationResponse(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; message?: unknown };
  if (candidate.name !== 'BackendError' || typeof candidate.message !== 'string') return false;
  const match = OVERSIZED_CONVERSATION_RESPONSE.exec(candidate.message);
  return match !== null && Number(match[1]) > MAX_OUTBOUND_FRAME_BYTES;
}

function rememberAgentWorkspace(agentId: string, workspaceId: string): void {
  if (agentId && workspaceId) agentWorkspaceIndex.set(agentId, workspaceId);
}

/** Coerce a raw daemon agent object into the renderer `AgentSession` shape. */
export function normalizeAgent(raw: Record<string, unknown>): AgentSession {
  const now = new Date().toISOString();
  const id = String(raw.id ?? '');
  const acpSessionId = raw.acpSessionId ? String(raw.acpSessionId) : null;
  const workspaceId = String(raw.workspaceId ?? '');
  rememberAgentWorkspace(id, workspaceId);
  const session = {
    ...(raw as Partial<AgentSession>),
    id: AgentId(id),
    backendSessionId: acpSessionId ? AgentId(acpSessionId) : null,
    workspaceId: WorkspaceId(workspaceId),
    name: String(raw.name ?? id),
    status: (typeof raw.status === 'string' ? raw.status : AgentStatus.Pending) as AgentStatus,
    // The list/get payloads carry message COUNTS, not transcripts; chat history
    // is served by the (still-mock) chat domain, so messages start empty here.
    messages: Array.isArray(raw.messages) ? (raw.messages as AgentSession['messages']) : [],
    createdAt: String(raw.createdAt ?? now),
    updatedAt: String(raw.updatedAt ?? now),
  } as AgentSession;
  // `retiredAt` (§5.5 soft retire) is presence-detected on the wire:
  // set on retired rows, omitted (never null) on active ones. Pure presence
  // pass-through — assign only when a non-empty string is present; a
  // divergent shape (null, empty string) is not healed away client-side.
  if (typeof raw.retiredAt === 'string' && raw.retiredAt.length > 0) {
    session.retiredAt = raw.retiredAt;
  }
  // `parentAgentId` (§5.5 row scope — the daemon's bin partition key) is
  // presence-detected the same way: set on delegated rows, omitted on
  // top-level ones. Both the list and detail projections serve it.
  if (typeof raw.parentAgentId === 'string' && raw.parentAgentId.length > 0) {
    session.parentAgentId = AgentId(raw.parentAgentId);
  }
  // §5.54 profile state is presence-detected and must clear when omitted, so
  // write both fields explicitly: a merge of this row then drops stale flags.
  session.usingEarlierProfileSettings = raw.usingEarlierProfileSettings === true ? true : undefined;
  // Conversation goal: omitted when unset, so write it explicitly — a row
  // without `goal` replaces the previous one as unset (full-row deltas).
  session.goal = typeof raw.goal === 'string' && raw.goal.length > 0 ? raw.goal : undefined;
  session.goalSetBy = session.goal ? parseGoalSetBy(raw.goalSetBy) : undefined;
  // Agent steer (`steerable`) is presence-detected: write it explicitly so a
  // row from a daemon that dropped the field clears a stale value.
  session.steerable = typeof raw.steerable === 'boolean' ? raw.steerable : undefined;
  // Resume cost (`contextUsage`, `compactable`) is presence-detected: write
  // both explicitly so a row that omits them clears stale values.
  session.contextUsage = parseContextUsage(raw.contextUsage);
  session.compactable = raw.compactable === true ? true : undefined;
  session.providerReplacementRequired = readProviderReplacementRequired(
    raw.providerReplacementRequired,
  );
  // Permission policy (§5.5) is presence-detected and must clear when omitted
  // (older daemon / remote agent), so a merge of this row drops stale values.
  session.permissionPolicy =
    typeof raw.permissionPolicy === 'string' || raw.permissionPolicy === null
      ? (raw.permissionPolicy as AgentSession['permissionPolicy'])
      : undefined;
  session.effectivePermissionPolicy =
    typeof raw.effectivePermissionPolicy === 'string' ? raw.effectivePermissionPolicy : undefined;
  // Auto-approve proposed workspaces (§5.5) is presence-detected: write it
  // explicitly so a row from an older daemon clears a stale value.
  session.autoApproveProposedWorkspaces =
    typeof raw.autoApproveProposedWorkspaces === 'boolean'
      ? raw.autoApproveProposedWorkspaces
      : undefined;
  // Canonical booleans override stale metadata, including a persisted false.
  if (typeof raw.isBackground === 'boolean') {
    session.metadata = { ...session.metadata, isBackground: raw.isBackground };
    if (session.agentMetadata) {
      session.agentMetadata = { ...session.agentMetadata, isBackground: raw.isBackground };
    }
  }
  // Per-agent unread (monorepo#1597): derived here so every AgentLite ingest
  // path — list/get reads, new-message pushes, and the agent:updated marker
  // convergence after agent.markSeen — recomputes it through one seam.
  session.hasUnread = deriveAgentHasUnread(session);
  return session;
}

/** Only the documented §5.54 shape is accepted; anything else reads as absent. */
function readProviderReplacementRequired(
  value: unknown,
): AgentSession['providerReplacementRequired'] {
  if (!value || typeof value !== 'object') return undefined;
  const { providerRef, reason } = value as Record<string, unknown>;
  if (typeof providerRef !== 'string' || providerRef.length === 0) return undefined;
  if (reason !== 'profile-missing' && reason !== 'provider-disabled') return undefined;
  return { providerRef, reason };
}

/**
 * `scopeCounts` (§5.5 row scope) is presence-detected: a daemon that supports
 * `scope` serves the full `{ topLevel, delegated, background }` triple on every
 * response; an older daemon omits it (and ignored the `scope` param). Only the
 * documented shape is accepted — a partial or non-numeric object reads as
 * absent rather than being healed into zeros.
 */
function readScopeCounts(value: unknown): AgentScopeCounts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { topLevel, delegated, background } = value as Record<string, unknown>;
  if (
    typeof topLevel !== 'number' ||
    typeof delegated !== 'number' ||
    typeof background !== 'number'
  ) {
    return undefined;
  }
  return { topLevel, delegated, background };
}

/**
 * `delegatedCounts` (§5.5) is presence-detected the same way: a daemon that
 * serves it carries `{ running, byParent }` on every response, with `byParent`
 * always an object (possibly empty). Only the documented shape is accepted —
 * a missing `byParent`, a non-numeric `running`, or a malformed entry reads
 * as absent rather than being healed. `orphaned` is presence-detected inside
 * it: carried verbatim when the daemon serves the `{ total, running }` pair,
 * left absent (never defaulted) on a daemon predating it; a malformed
 * `orphaned` reads the whole field as absent like any other malformed entry.
 */
function readDelegatedCounts(value: unknown): AgentDelegatedCounts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { running, byParent, orphaned } = value as Record<string, unknown>;
  if (typeof running !== 'number') return undefined;
  if (!byParent || typeof byParent !== 'object' || Array.isArray(byParent)) return undefined;
  const parents: Record<string, AgentDelegatedParentCounts> = {};
  for (const [parentAgentId, entry] of Object.entries(byParent as Record<string, unknown>)) {
    const parentCounts = readParentCounts(entry);
    if (!parentCounts) return undefined;
    parents[parentAgentId] = parentCounts;
  }
  if (orphaned === undefined) return { running, byParent: parents };
  const orphanedCounts = readParentCounts(orphaned);
  if (!orphanedCounts) return undefined;
  return { running, byParent: parents, orphaned: orphanedCounts };
}

function readParentCounts(entry: unknown): AgentDelegatedParentCounts | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const { total, running } = entry as Record<string, unknown>;
  if (typeof total !== 'number' || typeof running !== 'number') return undefined;
  return { total, running };
}

/**
 * Send a `secret.provide` / `secret.dismiss` request and fold the outcome.
 * `secret-request-unknown` means the request was already answered or lost on
 * restart. The error text never echoes request params.
 */
async function answerSecretRequest(
  method: 'secret.provide' | 'secret.dismiss',
  params: Record<string, string>,
): Promise<SecretAnswerResult> {
  try {
    await backendRequest(method, params);
    return { ok: true };
  } catch (error) {
    const data = (error as { data?: unknown } | null)?.data;
    const expired =
      !!data &&
      typeof data === 'object' &&
      (data as { code?: unknown }).code === 'secret-request-unknown';
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, expired, error: message };
  }
}

export class LiveAgentsClient implements AgentsClient {
  private retirementCapabilityRequest: { generation: number; promise: Promise<boolean> } | null =
    null;

  supportsRetirement(connectionGeneration = 0): Promise<boolean> {
    if (this.retirementCapabilityRequest?.generation !== connectionGeneration) {
      const promise = readBackendHello<{
        server?: { capabilities?: { agentRetire?: number } };
      }>()
        .then((result) => result?.server?.capabilities?.agentRetire === 1)
        .catch(() => false)
        .finally(() => {
          if (this.retirementCapabilityRequest?.promise === promise)
            this.retirementCapabilityRequest = null;
        });
      this.retirementCapabilityRequest = { generation: connectionGeneration, promise };
    }
    return this.retirementCapabilityRequest.promise;
  }

  async list(workspaceId: string, options?: AgentListOptions): Promise<AgentSession[]> {
    const { agents } = await this.listWithMeta(workspaceId, options);
    return agents;
  }

  async listWithMeta(workspaceId: string, options?: AgentListOptions): Promise<AgentListResult> {
    // `retiredOnly` (§5.5 soft retire) rides the wire only when true —
    // the daemon treats absent and `false` identically, so the default read
    // carries no flags (retired rows excluded daemon-side) even for an
    // explicit `retiredOnly: false` caller. `scope` (§5.5 row scope) rides
    // only when it names a bin — `all` is the default read and stays off the
    // wire. `retiredCount` is served on every read variant; the FE assumes a
    // daemon that serves it and defaults to 0 only if the field is somehow
    // absent. `scopeCounts` is deliberately NOT defaulted: its absence is the
    // old-daemon signal the hydration saga branches on.
    const params: Record<string, unknown> = { workspaceId };
    if (options?.retiredOnly) params.retiredOnly = true;
    if (options?.scope && options.scope !== 'all') params.scope = options.scope;
    // `parentAgentId` narrows a delegated read to one parent's direct children
    // and rides only when supplied (the daemon rejects it on any other scope).
    if (options?.parentAgentId) params.parentAgentId = options.parentAgentId;
    // `orphanedOnly` narrows a delegated read to the orphaned rows and rides
    // only when true (the daemon rejects it on any other scope or with
    // `parentAgentId`; older daemons ignore it).
    if (options?.orphanedOnly) params.orphanedOnly = true;
    // Follows `nextToken` on a paging daemon (§5.5 Paged agent lists); the
    // counts come from the first page and cover the whole workspace.
    const result = await collectListPages<{
      agents?: unknown[];
      retiredCount?: number;
      scopeCounts?: unknown;
      delegatedCounts?: unknown;
    }>((pageParams) => backendRequest('agent.list', pageParams), params, 'agents');
    const agents = Array.isArray(result?.agents) ? result.agents : [];
    const scopeCounts = readScopeCounts(result?.scopeCounts);
    const delegatedCounts = readDelegatedCounts(result?.delegatedCounts);
    return {
      agents: agents.map((a) => normalizeAgent(a as Record<string, unknown>)),
      retiredCount: typeof result?.retiredCount === 'number' ? result.retiredCount : 0,
      ...(scopeCounts ? { scopeCounts } : {}),
      ...(delegatedCounts ? { delegatedCounts } : {}),
    };
  }

  async get(agentId: string, workspaceId?: string): Promise<AgentSession | null> {
    const result = await backendRequest<{ agent?: unknown } | unknown>('agent.get', {
      agentId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
    const raw =
      result && typeof result === 'object' && 'agent' in result
        ? (result as { agent?: unknown }).agent
        : result;
    if (!raw || typeof raw !== 'object') return null;
    return normalizeAgent(raw as Record<string, unknown>);
  }

  // The list/get payloads carry message COUNTS only; the real transcript comes
  // from `agent.getConversation` (§5.5), which returns one page of messages
  // (oldest→newest within the page). The daemon clamps `limit` to `[1,200]` —
  // `pageToken` walks backward to older pages, and `nextToken` is `null` once
  // the oldest message has been returned. The chat-read-service loops on
  // `nextToken` to assemble the full transcript. `aroundMessageId` (§5.5 seek,
  // additive) takes precedence over any token daemon-side and resolves to the
  // page containing that message; seek pages carry `prevToken` (forward cursor
  // toward the live tail — normalized to null on legacy backward pages, which
  // never include the key). `aroundIndex` (§5.5 ordinal seek, additive) is the
  // 0-based ordinal from the OLDEST message — out-of-range clamps daemon-side,
  // and daemons predating the param reject it with -32602 (the scrollback saga
  // handles the fallback). Every read opts into the §5.5 slim projection
  // (`projection: "slim"`, additive `agent.getConversation` param): oversized tool/image block
  // bodies arrive as bounded previews with `*Truncated`/`*Bytes` flags so a
  // large transcript never produces multi-MB frames (an older daemon ignores
  // the unknown param and serves full blocks — same additive convention as
  // `chat.subscribe`'s `deltaEncoding`). `messages` is returned raw; the
  // agent-session reducer normalizes/sorts/dedups/prunes on ingest.
  async getConversation(
    agentId: string,
    limit = CHAT_PAGE_SIZE,
    pageToken?: string,
    aroundMessageId?: string,
    aroundIndex?: number,
    workspaceId?: string,
  ): Promise<{
    messages: AgentMessage[];
    truncated: boolean;
    totalMessages: number;
    nextToken: string | null;
    prevToken: string | null;
  }> {
    type ConversationResult = {
      messages?: unknown[];
      truncated?: boolean;
      totalMessages?: number;
      nextToken?: unknown;
      prevToken?: unknown;
    };
    let requestLimit = limit;
    let result: ConversationResult;
    for (;;) {
      const params: Record<string, unknown> = {
        agentId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        limit: requestLimit,
        projection: 'slim',
      };
      if (pageToken !== undefined) params.nextToken = pageToken;
      if (aroundMessageId !== undefined) params.aroundMessageId = aroundMessageId;
      if (aroundIndex !== undefined) params.aroundIndex = aroundIndex;
      try {
        result = await backendRequest<ConversationResult>('agent.getConversation', params);
        break;
      } catch (error) {
        if (
          !isOversizedConversationResponse(error) ||
          !Number.isFinite(requestLimit) ||
          requestLimit <= 1
        ) {
          throw error;
        }
        requestLimit = Math.max(1, Math.floor(requestLimit / 2));
      }
    }
    if (!result || typeof result !== 'object') {
      return { messages: [], truncated: false, totalMessages: 0, nextToken: null, prevToken: null };
    }
    const messages = Array.isArray(result.messages) ? (result.messages as AgentMessage[]) : [];
    return {
      messages,
      truncated: Boolean(result.truncated),
      totalMessages: typeof result.totalMessages === 'number' ? result.totalMessages : 0,
      nextToken: typeof result.nextToken === 'string' ? result.nextToken : null,
      prevToken: typeof result.prevToken === 'string' ? result.prevToken : null,
    };
  }

  async getCondensedTimeline(
    agentId: string,
    options?: CondensedTimelineRequestOptions,
  ): Promise<CondensedTimelinePage> {
    const params: Record<string, unknown> = {
      agentId,
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.nextToken !== undefined ? { nextToken: options.nextToken } : {}),
      ...(options?.aroundMessageId !== undefined
        ? { aroundMessageId: options.aroundMessageId }
        : {}),
      ...(options?.aroundSeq !== undefined ? { aroundSeq: options.aroundSeq } : {}),
      ...(options?.includeInProgress !== undefined
        ? { includeInProgress: options.includeInProgress }
        : {}),
    };
    const result = await backendRequest<unknown>('agent.getCondensedTimeline', params);
    return normalizeCondensedTimelinePage(result, agentId);
  }

  async getCondensedGroupHeaders(
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: CondensedGroupHeadersOptions,
  ): Promise<CondensedGroupHeadersPage> {
    const params: Record<string, unknown> = {
      agentId,
      startSeq,
      endSeq,
      detail: 'headers',
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.nextToken !== undefined ? { nextToken: options.nextToken } : {}),
      ...(options?.aroundMessageId !== undefined
        ? { aroundMessageId: options.aroundMessageId }
        : {}),
      ...(options?.includeBookkeeping !== undefined
        ? { includeBookkeeping: options.includeBookkeeping }
        : {}),
    };
    const result = await backendRequest<unknown>('agent.getCondensedGroup', params);
    return normalizeCondensedGroupHeadersPage(result, agentId, startSeq, endSeq);
  }

  async getCondensedGroupMessages(
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: CondensedGroupMessagesOptions,
  ): Promise<CondensedGroupMessagesPage> {
    const params: Record<string, unknown> = {
      agentId,
      startSeq,
      endSeq,
      detail: 'messages',
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.nextToken !== undefined ? { nextToken: options.nextToken } : {}),
    };
    const result = await backendRequest<unknown>('agent.getCondensedGroup', params);
    return normalizeCondensedGroupMessagesPage(result, agentId, startSeq, endSeq);
  }

  // One FULL content block by id (`agent.getMessageBlock`, §5.5) — the
  // on-demand counterpart of the slim projection: fetches the complete body
  // of a `*Truncated` slim block. The daemon returns `{ block }`; a missing
  // or malformed envelope rejects (callers rely on a real block or an error,
  // never a silent empty object).
  async getMessageBlock(
    agentId: string,
    messageId: string,
    blockId: string,
    workspaceId?: string,
  ): Promise<ContentBlock> {
    const result = await backendRequest<{ block?: unknown }>('agent.getMessageBlock', {
      agentId,
      messageId,
      blockId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
    const block = result?.block;
    if (!isContentBlock(block)) {
      throw new Error(
        `agent.getMessageBlock returned no block for message ${messageId} block ${blockId}`,
      );
    }
    return block;
  }

  // Capped block read (`agent.getMessageBlock` with `messageBlockPages: 1`,
  // §5.5 "Capped and paged block reads"): the same request, plus the page
  // fields describing whether the served block was cut. Fields a daemon
  // omits or sends malformed read as "not cut" / null, never a guess.
  async getMessageBlockPage(
    agentId: string,
    messageId: string,
    blockId: string,
    workspaceId?: string,
    offset?: number,
  ): Promise<MessageBlockPage> {
    const result = await backendRequest<{
      block?: unknown;
      truncated?: unknown;
      field?: unknown;
      encoding?: unknown;
      totalBytes?: unknown;
      nextOffset?: unknown;
    }>('agent.getMessageBlock', {
      agentId,
      messageId,
      blockId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
    const block = result?.block;
    if (!isContentBlock(block)) {
      throw new Error(
        `agent.getMessageBlock returned no block for message ${messageId} block ${blockId}`,
      );
    }
    const byteCount = (value: unknown): number | null =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
      block,
      truncated: result.truncated === true,
      field: typeof result.field === 'string' ? result.field : null,
      encoding: result.encoding === 'text' || result.encoding === 'json' ? result.encoding : null,
      totalBytes: byteCount(result.totalBytes),
      nextOffset: byteCount(result.nextOffset),
    };
  }

  // User-message index (`agent.listUserMessages`, §5.5): user-role rows as
  // lightweight `{ id, preview, createdAt, metadata? }` items,
  // oldest→newest — one newest-first page (daemon default 100 rows, max
  // 500, byte-bounded); follow `nextToken` for older rows. Daemons that
  // predate paging return the whole index without `nextToken`.
  // `previewChars` and the page params only ride along when supplied so the
  // daemon defaults apply otherwise.
  // Failures fold into a typed result instead of throwing so the navigator
  // can silently degrade to its tail-derived items: -32601 (older daemon
  // lacking the method) is marked `unsupported: true`; any other failure
  // keeps `unsupported: false`.
  async listUserMessages(
    agentId: string,
    previewChars?: number,
    workspaceId?: string,
    page?: UserMessageIndexPageOptions,
  ): Promise<UserMessageIndexResult> {
    const params: Record<string, unknown> = {
      agentId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    };
    if (previewChars !== undefined) params.previewChars = previewChars;
    if (page?.limit !== undefined) params.limit = page.limit;
    if (page?.nextToken !== undefined) params.nextToken = page.nextToken;
    try {
      const result = await backendRequest<
        { items?: unknown[]; total?: unknown; nextToken?: unknown } | undefined
      >('agent.listUserMessages', params);
      const rawItems = Array.isArray(result?.items) ? result.items : [];
      const items = rawItems
        .filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === 'object')
        .map((raw) => {
          const item: UserMessageIndexItem = {
            id: String(raw.id ?? ''),
            preview: String(raw.preview ?? ''),
            createdAt: String(raw.createdAt ?? ''),
          };
          // `metadata` is the persisted messageMetadata passed through
          // verbatim when present (§5.5) — never defaulted when absent.
          if (raw.metadata && typeof raw.metadata === 'object') {
            item.metadata = raw.metadata as Record<string, unknown>;
          }
          return item;
        });
      const total = typeof result?.total === 'number' ? result.total : items.length;
      const nextToken = result?.nextToken;
      if (typeof nextToken === 'string' || nextToken === null)
        return { ok: true, items, total, nextToken };
      return { ok: true, items, total };
    } catch (error) {
      const unsupported =
        !!error &&
        typeof error === 'object' &&
        'rpcCode' in error &&
        (error as { rpcCode?: unknown }).rpcCode === -32601;
      return {
        ok: false,
        unsupported,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // Mutations forward to the daemon (§7.2); daemon agent-lifecycle events
  // drive the reactive refresh. `create` returns the full session projection
  // (widened in P2-12a) so the caller can upsert without a follow-up `agent.get`.
  async create(request: AgentCreateRequest): Promise<AgentSession> {
    // create requires an idempotencyKey (§5.6). The widened P2-12a wire also
    // accepts optional `name` / `provider` / `agentType` / `metadata` /
    // `workspacePath` / `workspaceContext`; each is only sent when the caller
    // supplied it so the daemon sees `undefined` params (equivalent to
    // omitted) rather than explicit nulls it would reject.
    //
    // `agentId` is intentionally NEVER forwarded: the daemon assigns the
    // session id and returns it on the created agent. Callers must adopt the
    // response id (a follow-up intentd change rejects client-supplied ids).
    const params: Record<string, unknown> = {
      workspaceId: request.workspaceId,
      idempotencyKey: newIdempotencyKey(),
    };
    if (request.placement !== undefined) params.placement = request.placement;
    if (request.model !== undefined) params.model = request.model;
    if (request.reasoningEffort !== undefined) params.reasoningEffort = request.reasoningEffort;
    if (request.rememberSpecialist !== undefined)
      params.rememberSpecialist = request.rememberSpecialist;
    if (
      request.specialist !== undefined &&
      (request.specialist !== null || request.rememberSpecialist)
    ) {
      params.specialistId = request.specialist;
    }
    if (request.prompt !== undefined) params.behaviorPrompt = request.prompt;
    if (request.name !== undefined) params.name = request.name;
    // Strict boolean on the wire (§5.5): only sent when the caller supplied it,
    // so older daemons and name-less creates keep the daemon-side default
    // (name-present ⇒ explicitly set).
    if (request.nameExplicitlySet !== undefined) {
      params.nameExplicitlySet = request.nameExplicitlySet;
    }
    if (request.provider !== undefined) params.provider = request.provider;
    if (request.agentType !== undefined) params.agentType = request.agentType;
    if (request.metadata !== undefined) params.metadata = request.metadata;
    if (request.workspacePath !== undefined) params.workspacePath = request.workspacePath;
    if (request.workspaceContext !== undefined) {
      params.workspaceContext = request.workspaceContext;
    }
    const result = await backendRequest<{ agent?: unknown } | unknown>('agent.create', params);
    // Widened §5.5 wire returns `{ agent: AgentLite }`; the pre-widening
    // `{ id, name }` shape is a strict subset, so we tolerate a bare object
    // for older daemons without healing anything the current contract owns.
    const raw =
      result && typeof result === 'object' && 'agent' in result
        ? (result as { agent?: unknown }).agent
        : result;
    if (!raw || typeof raw !== 'object') {
      throw new Error('agent.create returned no agent object');
    }
    // The daemon-assigned `agent.id` is the only way to address follow-up
    // sends/streams (no client id is forwarded). Fail loudly rather than let
    // normalizeAgent coerce a missing id into an empty-string session key.
    const rawId = (raw as Record<string, unknown>).id;
    if (typeof rawId !== 'string' || rawId.length === 0) {
      throw new Error('agent.create response missing daemon-assigned agent.id');
    }
    return normalizeAgent(raw as Record<string, unknown>);
  }
  async send(agentId: string, message: string, workspaceId?: string): Promise<MutationResult> {
    workspaceId ??= (await this.resolveAgentWorkspaceId(agentId)) ?? undefined;
    if (!workspaceId) {
      return { success: false, error: `Unknown workspace for agent ${agentId}` };
    }
    // The seam's `send(agentId, message)` does not carry a messageId, so we mint
    // a stable uuid here. The daemon echoes it back on `agent:user-message:sent`,
    // which the renderer can use to reconcile the optimistic message it inserted
    // (§10.3). `agent.sendMessage` auto-queues internally if the agent is
    // mid-stream — the seam's `queue` is the explicit-enqueue path.
    const messageId = newIdempotencyKey();
    return runMutation('agent.sendMessage', { agentId, content: message, workspaceId, messageId });
  }
  async editAndRegenerate(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
    content: string;
    model?: string;
    imageBlocks?: Array<ImageBlock | MessageBlockImageReference>;
    fileBlocks?: FileBlock[];
  }): Promise<MutationResult> {
    // `agent.editAndRegenerate` (§5.5 catalog-parity extension) edits a past
    // user message and regenerates from that point. The daemon truncates the
    // transcript to just before the edited message and emits `agent:updated`
    // with `{ truncatedCount, remainingCount }`; the fresh turn then follows
    // the normal `agent:message` / `agent:stream:*` lifecycle. `model`,
    // `imageBlocks`, and `fileBlocks` are only forwarded when the caller
    // supplied them so the daemon sees an omitted param rather than an
    // explicit null it would reject — attachment blocks ride the regenerated
    // message exactly like `agent.sendMessage` (§5.5).
    const rpcParams: Record<string, unknown> = {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      messageId: params.messageId,
      content: params.content,
    };
    if (params.model !== undefined) rpcParams.model = params.model;
    if (params.imageBlocks !== undefined) rpcParams.imageBlocks = params.imageBlocks;
    if (params.fileBlocks !== undefined) rpcParams.fileBlocks = params.fileBlocks;
    return runMutation('agent.editAndRegenerate', rpcParams);
  }
  async queue(
    agentId: string,
    message: string,
    options?: {
      workspaceId?: string;
      messageId?: string;
      imageBlocks?: ImageBlock[];
      fileBlocks?: FileBlock[];
      messageMetadata?: Record<string, unknown>;
    },
  ): Promise<MutationResult> {
    // `agent.queueMessage` returns `{ success, queuedMessage, turnId }`
    // (§5.5); we surface `queuedMessage` on the MutationResult so callers can
    // render the queue position / id without an extra `agent.getQueue`
    // round-trip, plus the entry's turn-correlation id (monorepo#1057 —
    // top-level `turnId` preferred, `queuedMessage.turnId` as the fallback).
    // Optional `imageBlocks` / `fileBlocks` / `messageMetadata` only ride
    // along when supplied so the daemon sees an omitted param otherwise.
    try {
      const params: Record<string, unknown> = {
        agentId,
        content: message,
        ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      };
      if (options?.messageId !== undefined) params.messageId = options.messageId;
      if (options?.imageBlocks !== undefined) params.imageBlocks = options.imageBlocks;
      if (options?.fileBlocks !== undefined) params.fileBlocks = options.fileBlocks;
      if (options?.messageMetadata !== undefined) params.messageMetadata = options.messageMetadata;
      const result = await backendRequest<
        | { success?: boolean; error?: string; queuedMessage?: QueuedMessage; turnId?: unknown }
        | undefined
      >('agent.queueMessage', params);
      if (result?.success === false) return { success: false, error: result.error };
      const queuedMessage = result?.queuedMessage;
      const turnId =
        typeof result?.turnId === 'string'
          ? result.turnId
          : typeof queuedMessage?.turnId === 'string'
            ? queuedMessage.turnId
            : undefined;
      const mutation: MutationResult = { success: true };
      if (queuedMessage) mutation.queuedMessage = queuedMessage;
      if (turnId !== undefined) mutation.turnId = turnId;
      return mutation;
    } catch (error) {
      // Correlated callers retain recoverable content in their catch path and
      // reconcile before retrying. Only request/method/parameter validation or
      // access refusal proves rejection; a generic server error can follow enqueue.
      const rpcCode =
        error && typeof error === 'object' ? (error as { rpcCode?: unknown }).rpcCode : undefined;
      const rejected =
        rpcCode === -32600 ||
        rpcCode === -32601 ||
        rpcCode === -32602 ||
        isForbiddenErrorResponse(error);
      if (options?.messageId !== undefined && !rejected) throw error;
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  async editQueued(
    agentId: string,
    messageId: string,
    content: string,
    editing?: boolean,
    workspaceId?: string,
  ): Promise<MutationResult> {
    // `agent.editQueuedMessage` (§5.5) returns `{ success, queuedMessage }`
    // like `agent.queueMessage`; surface `queuedMessage` so callers can render
    // the updated entry. The `editing` flag (STAB-27) holds the message during
    // edit — daemon drain skips held entries — and is only forwarded when the
    // caller supplied it so older daemons see an omitted param.
    try {
      const params: Record<string, unknown> = {
        agentId,
        messageId,
        content,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      };
      if (editing !== undefined) params.editing = editing;
      const result = await backendRequest<{ queuedMessage?: QueuedMessage } | undefined>(
        'agent.editQueuedMessage',
        params,
      );
      const queuedMessage = result?.queuedMessage;
      return queuedMessage ? { success: true, queuedMessage } : { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  async sendQueuedNow(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
    /** `"steer"` delivers under the steer rules (`agentSteer: 1`); omitted interrupts. */
    mode?: 'steer';
  }): Promise<MutationResult> {
    // `agent.sendQueuedMessageNow` (§5.5) atomically dequeues the persisted
    // entry and delivers its content as an interrupt send. NOT idempotent:
    // a missing entry (already drained/removed) rejects with -32602, folded
    // into `{ success: false, error }` — callers surface it non-destructively
    // (the entry is gone; nothing to roll back). The delivered arm carries
    // `turnId` (the entry's preserved turn-correlation id). The processing event
    // carries the authoritative consumed entries; this response remains a legacy
    // promotion fallback (§5.5),
    // surfaced on the MutationResult (monorepo#1057).
    try {
      const result = await backendRequest<{
        success: boolean;
        queued: boolean;
        quarantined?: boolean;
        queuedMessage?: QueuedMessage;
        turnId?: string;
      }>('agent.sendQueuedMessageNow', {
        agentId: params.agentId,
        workspaceId: params.workspaceId,
        messageId: params.messageId,
        ...(params.mode ? { mode: params.mode } : {}),
      });
      return {
        success: result.success,
        queued: result.queued,
        ...(result.quarantined !== undefined ? { quarantined: result.quarantined } : {}),
        ...(result.queuedMessage ? { queuedMessage: result.queuedMessage } : {}),
        ...(!result.queued && result.turnId ? { turnId: result.turnId } : {}),
      };
    } catch (error) {
      // Same error shaping as `runMutation` (which this method bypassed to
      // extract `turnId`): fold JSON-RPC "Internal error" + `data.detail`
      // into an actionable message.
      return {
        success: false,
        error: mutationErrorMessage(error),
        ...(params.mode === 'steer' && isSteerUnsupportedError(error)
          ? { steerUnsupported: true as const }
          : {}),
      };
    }
  }
  async sendQueuedMessagesNow(params: {
    agentId: string;
    workspaceId: string;
    messageIds: string[];
  }): Promise<MutationResult> {
    try {
      const hello = await readBackendHello<{ server?: { protocolVersion?: unknown } }>();
      const version = hello?.server?.protocolVersion;
      const match = typeof version === 'string' ? /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version) : null;
      // protocol-version-ok: 13.1 adds atomic selected-queue batch delivery.
      // Individual sends are not equivalent: they can interrupt one another.
      if (!match || Number(match[1]) < 13 || (Number(match[1]) === 13 && Number(match[2]) < 1))
        return { success: false, error: m.chat_queuedMessages_sendAllUnsupported_error() };
      const result = await backendRequest<{
        success: boolean;
        queued: boolean;
        quarantined?: boolean;
        messageIds: string[];
        turnId?: string;
      }>('agent.sendQueuedMessagesNow', {
        agentId: params.agentId,
        workspaceId: params.workspaceId,
        messageIds: params.messageIds,
      });
      return {
        success: result.success,
        queued: result.queued,
        messageIds: result.messageIds,
        ...(result.quarantined !== undefined ? { quarantined: result.quarantined } : {}),
        ...(!result.queued && !result.quarantined && result.turnId
          ? { turnId: result.turnId }
          : {}),
      };
    } catch (error) {
      return { success: false, error: mutationErrorMessage(error) };
    }
  }
  async getQueue(agentId: string, workspaceId?: string): Promise<QueuedMessage[]> {
    // `agent.getQueue` (§5.5/§6.6) returns `{ success, queue }`; hand the
    // daemon's queue array through verbatim (incl. optional `messageMetadata`).
    // Errors propagate as rejections, like the other reads.
    // Follows `nextToken` on a paging daemon (§5.5 Paged agent lists and
    // queues), so the whole queue is still returned.
    const result = await collectListPages<{ queue?: QueuedMessage[] }>(
      (pageParams) => backendRequest('agent.getQueue', pageParams),
      { agentId, ...(workspaceId !== undefined ? { workspaceId } : {}) },
      'queue',
    );
    return Array.isArray(result?.queue) ? result.queue : [];
  }
  async removeQueued(
    agentId: string,
    messageId: string,
    workspaceId?: string,
  ): Promise<MutationResult> {
    // `agent.removeQueuedMessage` is **idempotent** on the daemon (§5.5): the
    // BE returns `{ success: true }` whether or not the messageId existed in
    // the persisted queue. `runMutation` folds the daemon body into a uniform
    // success result; any thrown error is a transport/RPC failure, NOT a
    // "not found" — callers (e.g. the queue-mutation handler in
    // chat-send-service) must treat both branches as "already removed" and
    // never roll the optimistic delete back, since the BE may have already
    // self-drained or the FE's seeded queue may diverge after a daemon restart.
    return runMutation('agent.removeQueuedMessage', {
      agentId,
      messageId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }
  async stop(agentId: string, workspaceId?: string): Promise<MutationResult> {
    // `agent.stop` (§5.5) takes `{ agentId }` and acks `{ success: true }`.
    // The daemon cancels the in-flight stream and emits the terminal
    // `agent:stream:end` (§7), which converges the FE streaming state.
    return runMutation('agent.stop', {
      agentId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }
  async cancelSubscriptions(params: {
    agentId: string;
    workspaceId: string;
    subscriptionId?: string;
    groupId?: string;
  }): Promise<MutationResult> {
    // `agent.cancelSubscriptions` (§5.5) takes `{ agentId, workspaceId }` plus
    // optional `subscriptionId` / `groupId` scoping. The optional keys are
    // omitted entirely when unset — the daemon rejects a present-but-non-string
    // id with `-32602` rather than coercing it into an unscoped cancel, so an
    // explicit `undefined` must never hit the wire. Scoped removals publish
    // `agent:subscriptions-changed` (§6.5), which reconciles the footer UI.
    const rpcParams: Record<string, unknown> = {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
    };
    if (params.subscriptionId !== undefined) rpcParams.subscriptionId = params.subscriptionId;
    if (params.groupId !== undefined) rpcParams.groupId = params.groupId;
    return runMutation('agent.cancelSubscriptions', rpcParams);
  }
  async dismissQuestions(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
  }): Promise<MutationResult> {
    // `agent.dismissQuestions` (§5.5) takes `{ agentId, workspaceId,
    // messageId }` (all required — workspace mismatch surfaces as NotFound)
    // and returns `{ success: true, dismissedQuestionsMessageId }`. The daemon
    // persists the marker in session metadata (survives reload) and emits
    // `agent:updated`, which clears the pending question set so the sticky
    // wizard hides. Idempotent on the same messageId.
    return runMutation('agent.dismissQuestions', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      messageId: params.messageId,
    });
  }
  async secretList(params: {
    workspaceId: string;
    agentId: string;
  }): Promise<SecretListing | null> {
    try {
      return parseSecretListing(
        await backendRequest('secret.list', {
          workspaceId: params.workspaceId,
          agentId: params.agentId,
        }),
      );
    } catch {
      return null;
    }
  }
  async secretProvide(params: {
    workspaceId: string;
    requestId: string;
    value: string;
  }): Promise<SecretAnswerResult> {
    // `secret.provide` (§5.56): the value is sent once and never kept here.
    return answerSecretRequest('secret.provide', {
      workspaceId: params.workspaceId,
      requestId: params.requestId,
      value: params.value,
    });
  }
  async secretDismiss(params: {
    workspaceId: string;
    requestId: string;
  }): Promise<SecretAnswerResult> {
    return answerSecretRequest('secret.dismiss', {
      workspaceId: params.workspaceId,
      requestId: params.requestId,
    });
  }
  async resolveProposal(params: {
    agentId: string;
    workspaceId: string;
    proposalId: string;
    outcome: 'applied' | 'dismissed';
    detail?: string;
  }): Promise<MutationResult> {
    // `agent.resolveProposal` (§5.5) takes `{ workspaceId, agentId,
    // proposalId, outcome }` plus optional `detail` (applied-notice context,
    // e.g. the created workspace id). `detail` is omitted entirely when unset
    // — never an explicit `undefined` on the wire. The daemon removes the id
    // from the `pendingProposals` metadata set, persists the resolution,
    // emits `agent:updated` (all clients converge), and delivers the
    // system-origin notice to the model for both outcomes. Idempotent on
    // re-resolution.
    const rpcParams: Record<string, unknown> = {
      workspaceId: params.workspaceId,
      agentId: params.agentId,
      proposalId: params.proposalId,
      outcome: params.outcome,
    };
    if (params.detail !== undefined) rpcParams.detail = params.detail;
    return runMutation('agent.resolveProposal', rpcParams);
  }
  async resolveRpcProposal(params: {
    agentId: string;
    workspaceId: string;
    proposalId: string;
    decision: 'approve' | 'reject';
  }): Promise<RpcProposalResolution> {
    try {
      const result = await backendRequest<{
        outcome?: string;
        items?: RpcProposalItem[];
        expired?: boolean;
      }>(
        'agent.resolveRpcProposal',
        {
          workspaceId: params.workspaceId,
          agentId: params.agentId,
          proposalId: params.proposalId,
          decision: params.decision,
        },
        // The daemon bounds an approval run at 10 minutes; wait a little longer.
        { timeoutMs: 11 * 60_000 },
      );
      return {
        success: true,
        outcome: result?.outcome === 'applied' ? 'applied' : 'dismissed',
        items: Array.isArray(result?.items) ? result.items : [],
        ...(result?.expired ? { expired: true } : {}),
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  async markSeen(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
  }): Promise<MutationResult> {
    // `agent.markSeen` (§5.5) takes `{ workspaceId, agentId, messageId }`
    // (all required — workspace mismatch surfaces as NotFound); the wire ack
    // is `{ success: true, lastSeenMessageId }`, folded by `runMutation` into
    // a plain `MutationResult`. The daemon persists the marker in session
    // metadata (survives reload) and emits `agent:updated` so all clients
    // converge on the advanced marker. Idempotent on the same messageId.
    // Transport / daemon errors fold into `{ success: false, error }` — the
    // fire-and-forget trigger never awaits this for UI flow.
    return runMutation('agent.markSeen', {
      workspaceId: params.workspaceId,
      agentId: params.agentId,
      messageId: params.messageId,
    });
  }
  async setReasoningEffort(params: {
    agentId: string;
    workspaceId: string;
    reasoningEffort: string | null;
  }): Promise<MutationResult> {
    // `agent.update` (§5.5) is the partial-mutation writer; `reasoningEffort`
    // rides the `changes` object (Option B session field). Optional-string
    // fields accept an explicit JSON `null` to clear, so `null` is forwarded
    // verbatim — it means "reset to provider default", not "omit". The daemon
    // persists the field and emits `agent:updated`, which reconciles other
    // windows; the effort applies on the next prompt send.
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { reasoningEffort: params.reasoningEffort },
    });
  }
  async setNotificationsMuted(params: {
    agentId: string;
    workspaceId: string;
    notificationsMuted: boolean;
  }): Promise<MutationResult> {
    // `agent.update` (§5.5) partial writer; `notificationsMuted` rides the
    // `changes` object as a boolean (the daemon rejects anything else with
    // -32602). The daemon persists the flag and emits `agent:updated`, whose
    // AgentLite push re-derives `hasUnread` through `normalizeAgent`.
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { notificationsMuted: params.notificationsMuted },
    });
  }
  async setPinned(params: {
    agentId: string;
    workspaceId: string;
    pinned: boolean;
  }): Promise<MutationResult> {
    // `agent.update` (§5.5) partial writer; `pinned` must be a boolean (the
    // daemon rejects anything else with -32602) and never counts as activity.
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { pinned: params.pinned },
    });
  }
  async sendGoalCommand(params: {
    agentId: string;
    workspaceId: string;
    content: string;
  }): Promise<GoalCommandOutcome> {
    // A command send carries only the text and the opt-in flag: metadata or
    // ids would make it an ordinary message, and attachments are refused.
    try {
      const response = await backendRequest<unknown>('agent.sendMessage', {
        agentId: params.agentId,
        workspaceId: params.workspaceId,
        content: params.content,
        interpretCommands: true,
      });
      if (
        response &&
        typeof response === 'object' &&
        (response as { success?: unknown }).success === false
      ) {
        const error = (response as { error?: unknown }).error;
        return {
          ok: false,
          error: { kind: 'failed', ...(typeof error === 'string' ? { message: error } : {}) },
        };
      }
      return { ok: true, command: parseGoalCommandResult(response) };
    } catch (error) {
      return { ok: false, error: classifyGoalRequestError(error) };
    }
  }
  async setGoal(params: {
    agentId: string;
    workspaceId: string;
    goal: string | null;
  }): Promise<SetGoalOutcome> {
    try {
      const result = parseSetGoalResult(
        await backendRequest<unknown>('agent.setGoal', {
          agentId: params.agentId,
          workspaceId: params.workspaceId,
          goal: params.goal,
        }),
      );
      return result ? { ok: true, result } : { ok: false, error: { kind: 'failed' } };
    } catch (error) {
      return { ok: false, error: classifyGoalRequestError(error) };
    }
  }
  async setPermissionPolicy(params: {
    agentId: string;
    workspaceId: string;
    permissionPolicy: AgentPermissionPolicy | null;
  }): Promise<MutationResult> {
    // `agent.update` (§5.5) partial writer; `null` is forwarded verbatim (it
    // means "use the daemon default", not "omit"). The daemon rejects unknown
    // values and remote agents with -32602 and emits `agent:updated`.
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { permissionPolicy: params.permissionPolicy },
    });
  }
  async setAutoApproveProposedWorkspaces(params: {
    agentId: string;
    workspaceId: string;
    autoApproveProposedWorkspaces: boolean;
  }): Promise<MutationResult> {
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { autoApproveProposedWorkspaces: params.autoApproveProposedWorkspaces },
    });
  }
  async setBackground(params: {
    agentId: string;
    workspaceId: string;
    isBackground: boolean;
  }): Promise<MutationResult> {
    return runMutation('agent.update', {
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      changes: { isBackground: params.isBackground },
    });
  }
  async updateSpecialist(params: {
    agentId: string;
    workspaceId: string;
    specialist: string | null;
    rememberSpecialist?: boolean;
    model?: string | null;
    systemPrompt?: string | null;
  }): Promise<MutationResult> {
    const changes: Record<string, unknown> = { specialist: params.specialist };
    if (params.rememberSpecialist !== undefined)
      changes.rememberSpecialist = params.rememberSpecialist;
    if (params.model !== undefined) changes.model = params.model;
    if (params.systemPrompt !== undefined) changes.systemPrompt = params.systemPrompt;
    const request = { agentId: params.agentId, workspaceId: params.workspaceId, changes };
    try {
      await backendRequest('agent.update', request);
      return { success: true };
    } catch (error) {
      // Older daemons reject unknown change keys before applying any fields.
      // Retry only that refusal; all validation/storage failures keep rollback.
      if (
        params.rememberSpecialist !== undefined &&
        (error as { rpcCode?: number })?.rpcCode === -32602 &&
        mutationErrorMessage(error).includes(
          'agent.update: unknown field `rememberSpecialist` in `changes`',
        )
      ) {
        const legacyChanges = { ...changes };
        delete legacyChanges.rememberSpecialist;
        return runMutation('agent.update', { ...request, changes: legacyChanges });
      }
      return { success: false, error: mutationErrorMessage(error) };
    }
  }
  async rename(
    agentId: string,
    name: string,
    workspaceId?: string,
    options?: { skipIfExplicitlySet?: boolean },
  ): Promise<MutationResult> {
    // `agent.rename` (§5.5) takes `{ agentId, name }` (name non-empty) and
    // returns `{ success: true, name }`; an applied rename emits
    // `agent:renamed` (in AGENT_LIFECYCLE_EVENTS), which reconciles the list.
    // The optional `skipIfExplicitlySet` guard only rides along when a caller
    // opts in (automated renames such as the chief first-message rename); a
    // user-initiated rename omits it — a user rename always wins. workspaceId
    // carries the captured origin when the caller supplied it.
    const params: Record<string, unknown> = {
      agentId,
      name,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    };
    if (options?.skipIfExplicitlySet === true) params.skipIfExplicitlySet = true;
    return runMutation('agent.rename', params);
  }
  async delete(
    agentId: string,
    workspaceId?: string,
    options?: { undoDelayMs?: number },
  ): Promise<AgentDeleteResult> {
    // `agent.delete` (§5.5) takes `agentId` (req) and an optional `workspaceId`;
    // the daemon preserves direct omission and is idempotent. We retain
    // supplied workspace routing context and rely on
    // the emitted `agent:deleted` event to reconcile the list. With
    // `undoDelayMs > 0` the daemon registers the delete grace window and
    // returns `{ success, scheduled, deleteAt }` — surfaced verbatim so the
    // caller can render the daemon-owned deadline. Without it, the immediate
    // delete request is byte-identical to the shape sent before the
    // `undoDelayMs` grace window existed.
    const undoDelayMs = options?.undoDelayMs;
    try {
      const result = await backendRequest<{ scheduled?: unknown; deleteAt?: unknown }>(
        'agent.delete',
        {
          agentId,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(undoDelayMs && undoDelayMs > 0 ? { undoDelayMs } : {}),
        },
      );
      const scheduled = result?.scheduled === true;
      const deleteAt = typeof result?.deleteAt === 'string' ? result.deleteAt : undefined;
      return scheduled && deleteAt
        ? { success: true, scheduled: true, deleteAt }
        : { success: true };
    } catch (error) {
      return isForbiddenErrorResponse(error)
        ? { success: false, forbidden: true, error: mutationErrorMessage(error) }
        : { success: false, error: mutationErrorMessage(error) };
    }
  }
  async cancelDelete(agentId: string, workspaceId?: string): Promise<AgentCancelDeleteResult> {
    // `agent.cancelDelete` (§5.5, delete grace window). `{ cancelled: false }`
    // is a race-safe non-error: the deletion already committed or was never
    // scheduled — surfaced so the caller can show "could not undo" instead of
    // resurrecting the agent. workspaceId is optional on the wire; the daemon
    // resolves it for direct callers; workspace callers retain their origin.
    try {
      const result = await backendRequest<{ cancelled?: unknown }>('agent.cancelDelete', {
        agentId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      return { success: true, cancelled: result?.cancelled === true };
    } catch (error) {
      return { success: false, error: mutationErrorMessage(error) };
    }
  }
  async retire(agentId: string, workspaceId?: string): Promise<AgentRetireResult> {
    const params: { agentId: string; workspaceId?: string } = { agentId };
    if (workspaceId !== undefined) params.workspaceId = workspaceId;
    try {
      return await backendRequest<Extract<AgentRetireResult, { success: true }>>(
        'agent.retire',
        params,
      );
    } catch (error) {
      return { success: false, error: mutationErrorMessage(error) };
    }
  }
  async handOff(request: HandOffRequest): Promise<HandOffOutcome> {
    const params: Record<string, unknown> = {
      fromAgentId: request.fromAgentId,
      workspaceId: request.workspaceId,
      message: request.message,
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      ...(request.placement ? { placement: request.placement } : {}),
      ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
      ...(request.imageBlocks?.length ? { imageBlocks: request.imageBlocks } : {}),
      ...(request.fileBlocks?.length ? { fileBlocks: request.fileBlocks } : {}),
      ...(request.noteIds?.length ? { noteIds: request.noteIds } : {}),
    };
    try {
      const result = await backendRequest<HandOffResult>('agent.handOff', params);
      if (!result || typeof result.agentId !== 'string' || !result.agentId)
        return { ok: false, error: m.resumeCost_handOff_failed_error() };
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: mutationErrorMessage(error) };
    }
  }
  async compact(agentId: string, workspaceId: string): Promise<AgentCompactOutcome> {
    try {
      const result = await backendRequest<{ success?: unknown; compactionId?: unknown }>(
        'agent.compact',
        { agentId, workspaceId },
      );
      if (result?.success !== true) {
        return { ok: false, error: m.resumeCost_compact_failed_error() };
      }
      return {
        ok: true,
        ...(typeof result.compactionId === 'string' ? { compactionId: result.compactionId } : {}),
      };
    } catch (error) {
      if (isAgentBusyError(error)) {
        return { ok: false, busy: true, error: m.resumeCost_compact_busy_warning() };
      }
      return { ok: false, error: mutationErrorMessage(error) };
    }
  }
  async restore(agentId: string, workspaceId?: string): Promise<MutationResult> {
    // `agent.restore` (§5.5 soft retire) clears `retiredAt` and emits
    // `agent:restored`, which reconciles the list. Idempotent — restoring an
    // active agent succeeds. `workspaceId` is optional on the wire; it only
    // rides along when the caller supplied it.
    const params: Record<string, unknown> = {
      agentId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    };
    return runMutation('agent.restore', params);
  }
  async retry(
    agentId: string,
    workspaceId: string,
  ): Promise<
    | { ok: true; redriven?: boolean; turnId?: string }
    | { ok: false; notFound?: boolean; error: string }
  > {
    // `agent.retry` redrives a failed agent spawn. Only valid when agent status
    // is `error`; returns `{ ok: false }` otherwise. On ok:true, `redriven`
    // reports whether a queued message existed and is being redriven (status
    // cleared to pending) or the queue was empty (status cleared to idle —
    // nothing to redrive). `turnId` (present only with redriven:true, §5.5)
    // is the redriven head entry's preserved turn-correlation id — the same
    // id the original send/enqueue RPC returned (monorepo#1057). Emits
    // agent:status-changed events.
    try {
      const result = await backendRequest<
        { ok?: unknown; redriven?: unknown; turnId?: unknown } | undefined
      >('agent.retry', { agentId, workspaceId });
      if (result?.ok !== true) {
        return { ok: false, error: 'Agent not in error status' };
      }
      const redriven = typeof result.redriven === 'boolean' ? result.redriven : undefined;
      const turnId = typeof result.turnId === 'string' ? result.turnId : undefined;
      return turnId !== undefined ? { ok: true, redriven, turnId } : { ok: true, redriven };
    } catch (error) {
      // Transport/RPC errors return { ok: false, error } rather than throwing so
      // callers can surface the error and keep the retry button visible. The
      // daemon's not-found rejection (-32602, data.code "not-found", §5.5) is
      // preserved as `notFound: true` — the agent was deleted, so callers can
      // drop their stale failure state instead of offering Retry forever
      // (monorepo#2806). Classification reuses isAgentNotFoundError (#1753),
      // whose rpcCode+message fallback deliberately diverges from §9's strict
      // data.code-only client rule to cover errors that lost the structured
      // code (older daemons, lossy re-wrapping); the lookalike surface here is
      // small since agent.retry only sends agentId/workspaceId.
      const errorMsg = error instanceof Error ? error.message : 'Failed to retry agent spawn';
      if (isAgentNotFoundError(error)) {
        return { ok: false, notFound: true, error: errorMsg };
      }
      return { ok: false, error: errorMsg };
    }
  }
  async respondPermission(
    requestId: string,
    outcome: PermissionOutcome,
    workspaceId?: string,
  ): Promise<RespondPermissionResult> {
    // `agent.respondPermission` (PROTOCOL §8) forwards the caller's outcome to
    // the blocked provider and emits `agent:permission:resolved` so any other
    // client can clear its inline prompt. The daemon returns `{ resolved }` —
    // `false` when the pending prompt is already gone (5-min timeout or an
    // earlier response) — which we surface on top of MutationResult so callers
    // decide whether to keep the local slice entry visible for a retry.
    try {
      const result = await backendRequest<{ resolved?: unknown } | undefined>(
        'agent.respondPermission',
        { requestId, outcome, ...(workspaceId !== undefined ? { workspaceId } : {}) },
      );
      const resolved = typeof result?.resolved === 'boolean' ? result.resolved : undefined;
      return resolved !== undefined ? { success: true, resolved } : { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async listInterrupted(): Promise<import('../app-client').InterruptedAgent[]> {
    // `agent.listInterrupted` (wire contract in spec) returns agents interrupted by
    // daemon restart. Older daemons lacking this method throw -32601 (method not
    // found) — we silently return an empty array so the modal doesn't appear.
    try {
      const result = await backendRequest<{ agents?: unknown[] } | undefined>(
        'agent.listInterrupted',
        {},
      );
      const agents = Array.isArray(result?.agents) ? result.agents : [];
      return agents.map((raw) => {
        const a = raw as Record<string, unknown>;
        return {
          agentId: String(a.agentId ?? ''),
          workspaceId: String(a.workspaceId ?? ''),
          workspaceName: String(a.workspaceName ?? ''),
          agentName: String(a.agentName ?? ''),
          prevStatus: String(a.prevStatus ?? ''),
          interruptedAt: String(a.interruptedAt ?? ''),
        };
      });
    } catch (error) {
      // -32601 = method not found (older daemon). Fail silently per spec.
      if (error && typeof error === 'object' && 'rpcCode' in error && error.rpcCode === -32601) {
        return [];
      }
      throw error;
    }
  }

  async resolveInterrupted(params: {
    resume?: string[];
    abandon?: string[];
  }): Promise<import('../app-client').ResolveInterruptedResult> {
    // `agent.resolveInterrupted` resumes selected agents, abandons the rest. The
    // daemon is idempotent — calling with already-resolved IDs is safe.
    try {
      const result = await backendRequest<
        { resumed?: string[]; abandoned?: string[]; failed?: unknown[] } | undefined
      >('agent.resolveInterrupted', params);
      return {
        resumed: Array.isArray(result?.resumed) ? result.resumed : [],
        abandoned: Array.isArray(result?.abandoned) ? result.abandoned : [],
        failed: Array.isArray(result?.failed)
          ? result.failed.map((f) => {
              const obj = f as Record<string, unknown>;
              return {
                agentId: String(obj.agentId ?? ''),
                error: String(obj.error ?? ''),
              };
            })
          : [],
      };
    } catch (error) {
      // Transport/RPC errors propagate so callers can surface them.
      throw error;
    }
  }

  /**
   * Resolve the workspace this agent belongs to. Cached on every `normalizeAgent`
   * call (list/get/subscribe paths); on miss we lazily refetch via `agent.get`,
   * which normalizes the response and primes the cache as a side effect. Returns
   * null if the agent cannot be located — caller surfaces the error rather than
   * sending a malformed `agent.sendMessage` request.
   */
  private async resolveAgentWorkspaceId(agentId: string): Promise<string | null> {
    const cached = agentWorkspaceIndex.get(agentId);
    if (cached) return cached;
    const agent = await this.get(agentId);
    if (!agent) return null;
    const resolved = String(agent.workspaceId ?? '');
    return resolved.length > 0 ? resolved : null;
  }

  /**
   * Subscribe to agents across every workspace.
   *
   * Typed §6.9 channel: one per-workspace `agent.subscribe` (bare
   * `{ workspaceId }` — the params shape that routes to the collection
   * channel rather than the deprecated `eventTypes` service alias) is
   * registered per id yielded by `subscribeWorkspaceIds` — the sole data
   * path (intent-hq/monorepo#1697). The channel carries `AgentLite`
   * entities; `agent:deleted` (the soft-hide-then-commit deletion flow's
   * convergence signal) arrives as a `removedIds` delta, which the reconciler
   * drops. Workspace add → a new channel registers and its snapshot merges
   * in; workspace delete → the channel unsubscribes and its agents are
   * evicted. Every push entity flows through `normalizeAgent`, so the
   * `agentWorkspaceIndex` cache is primed exactly like the list/get paths.
   */
  subscribe(handler: SubscriptionHandler<AgentSession[]>): Unsubscribe {
    return createDeltaSubscription<AgentSession>({
      channel: {
        subscribeMethod: 'agent.subscribe',
        unsubscribeMethod: 'events.unsubscribe',
        dynamic: {
          subscribeIds: subscribeWorkspaceIds,
          paramsForId: (id) => ({ workspaceId: id }),
        },
        // Paged snapshot (§6.9): the rest comes from `agent.list`.
        continuation: {
          method: 'agent.list',
          key: 'agents',
          params: (scope) => ({ workspaceId: scope.workspaceId }),
        },
      },
      getId: (raw) => String(raw.id ?? ''),
      normalize: (raw) => normalizeAgent(raw),
      handler,
    });
  }
}
