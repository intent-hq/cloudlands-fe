import type { AgentMessage, AgentSession, QueuedMessage } from '$shared/types';
import { AgentStatus } from '$shared/types/agent.types';
import { isAgentRunningState } from '$shared/utils/agent-runtime-state';
import { getAttentionNotice, timestampIdentity } from '$lib/components/chat/attention-notice';

export interface FailureRecord {
  messageId: string;
  reason: string;
  timestamp: AgentMessage['timestamp'];
  /** The provider's copy of this failure saved as a reply just before the notice. */
  echoMessageId?: string;
}

/** The provider's copy of a failure as the last reply text of a turn that also did work. */
interface FailureEchoBlock {
  messageId: string;
  text: string;
}

/**
 * The daemon's live `agent:failed` error is the bare adapter error. The saved
 * stop reason and notice wrap the same error in this prefix.
 */
const PROMPT_FAILED_WRAPPER = 'internal error: session/prompt failed: ';

interface FailureHistoryRun {
  key: string;
  anchorMessageId: string;
  /** Adjacency is a layout convenience, never proof of the same request. */
  correlation: 'unavailable';
  records: FailureRecord[];
  /** Notices are best-effort and streak-deduplicated by the daemon: not total attempts. */
  recordedFailureCount: number;
}

interface QueueRecoveryGroup {
  key: string;
  correlation: 'turn' | 'queue-entry';
  turnId?: string;
  queueIds: string[];
  state: 'queued';
}

export interface FailureSummaryInput {
  agentId: string;
  breakBeforeMessageIds?: ReadonlySet<string>;
  /** Canonically ordered transcript; may be a partially hydrated window. */
  messages: readonly AgentMessage[];
  session?: { id: string } & Partial<
    Pick<
      AgentSession,
      | 'status'
      | 'stopReason'
      | 'stopReasonTimestamp'
      | 'turnInFlight'
      | 'isResponding'
      | 'isStreaming'
      | 'isProcessing'
    >
  >;
  /** Caller must select transient errors and confirmed queue from the same agent/workspace. */
  transientError?: string | null;
  queue: readonly QueuedMessage[];
  /** Condensed view: a provider reply that only repeats the next failure folds into it. */
  foldEchoes?: boolean;
  /** First message pruned after a detached window, used to keep a trailing error echo folded. */
  trailingBoundaryMessage?: AgentMessage;
}

function textOnly(message: AgentMessage): string | null {
  const blocks = message.contentBlocks ?? [];
  if (blocks.length === 0 || blocks.some((block) => block.type !== 'text')) return null;
  const text = blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim();
  return text || null;
}

/** The reason of the failure notice saved directly after this reply, if any. */
function failureReasonAfter(message: AgentMessage, next: AgentMessage | undefined): string | null {
  if (message.role !== 'assistant' || !next || next.seq !== (message.seq ?? NaN) + 1) return null;
  if (next.agentId && message.agentId && next.agentId !== message.agentId) return null;
  const notice = getAttentionNotice(next);
  return notice?.kind === 'turn-failure' ? notice.reason : null;
}

/**
 * A provider that fails a turn often saves the error as a plain reply, and the
 * daemon's failure notice follows with the same text inside its transport
 * wrapper. Only an all-text reply immediately followed by that notice counts.
 */
function isFailureEcho(message: AgentMessage, next: AgentMessage | undefined): boolean {
  const reason = failureReasonAfter(message, next);
  const text = textOnly(message);
  return reason !== null && text !== null && reason.includes(text);
}

/**
 * The last reply text of a turn that also did work, when the failure reason
 * already says it. Work after that text means the turn went on: no echo.
 */
function trailingFailureEcho(message: AgentMessage, reason: string | null): string | null {
  if (reason === null) return null;
  const last = message.contentBlocks?.findLast(
    (block) => block.type !== 'text' || (block.text ?? '').trim(),
  );
  const text = last?.type === 'text' ? (last.text ?? '').trim() : '';
  return text && reason.includes(text) ? text : null;
}

/**
 * Pure display projection. Does not schedule retries, grant permissions, or change messages.
 * Persisted notices have no turn/submission ID. Keep history in place and separate from
 * current recovery: never infer request identity from text, proximity, or a nearby user row.
 */
export function deriveFailureSummary(input: FailureSummaryInput) {
  const history: FailureHistoryRun[] = [];
  const orphanEchoMessageIds: string[] = [];
  const seen = new Set<string>();
  let previous: AgentMessage | undefined;
  let run: FailureHistoryRun | undefined;
  let echo: AgentMessage | undefined;
  const echoBlocks: FailureEchoBlock[] = [];
  const isContiguous = (before: AgentMessage | undefined, after: AgentMessage) =>
    before?.seq !== undefined &&
    after.seq !== undefined &&
    Number.isSafeInteger(before.seq) &&
    Number.isSafeInteger(after.seq) &&
    after.seq === before.seq + 1;
  for (const [index, message] of input.messages.entries()) {
    if (message.agentId && message.agentId !== input.agentId) {
      previous = undefined;
      run = undefined;
      continue;
    }
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    if (input.breakBeforeMessageIds?.has(message.id)) {
      previous = undefined;
      run = undefined;
    }
    const notice = getAttentionNotice(message);
    const nextInSlice = input.messages[index + 1];
    const atSegmentEdge = !nextInSlice || input.breakBeforeMessageIds?.has(nextInSlice.id);
    if (input.foldEchoes && !atSegmentEdge && isFailureEcho(message, nextInSlice)) {
      // The reply only repeats the next notice's failure: it belongs to that notice.
      if (!isContiguous(previous, message)) run = undefined;
      echo = message;
      previous = message;
      continue;
    }
    if (
      input.foldEchoes &&
      atSegmentEdge &&
      input.trailingBoundaryMessage &&
      isFailureEcho(message, input.trailingBoundaryMessage)
    ) {
      orphanEchoMessageIds.push(message.id);
      run = undefined;
      echo = undefined;
      previous = message;
      continue;
    }
    const echoMessageId = echo?.id;
    echo = undefined;
    if (notice?.kind !== 'turn-failure') {
      run = undefined;
      // At a window edge the notice can be the first row pruned below it.
      const following = atSegmentEdge ? input.trailingBoundaryMessage : nextInSlice;
      const text = input.foldEchoes
        ? trailingFailureEcho(message, failureReasonAfter(message, following))
        : null;
      if (text) echoBlocks.push({ messageId: message.id, text });
    } else {
      // Missing rows may contain a request or partial work. Never bridge their gap.
      const contiguous = isContiguous(previous, message);
      if (!run || !contiguous) {
        run = {
          key: JSON.stringify([input.agentId, 'notice', message.id]),
          anchorMessageId: message.id,
          correlation: 'unavailable',
          records: [],
          recordedFailureCount: 0,
        };
        history.push(run);
      }
      run.records.push({
        messageId: message.id,
        reason: notice.reason,
        timestamp: message.timestamp,
        ...(echoMessageId ? { echoMessageId } : {}),
      });
      run.recordedFailureCount += 1;
    }
    previous = message;
  }

  const queueGroups = new Map<string, QueueRecoveryGroup>();
  for (const message of input.queue) {
    if (!message.requeuedAfterFailure) continue;
    const turnId = message.turnId || undefined;
    const key = JSON.stringify([input.agentId, turnId ? 'turn' : 'queue', turnId ?? message.id]);
    let group = queueGroups.get(key);
    if (!group) {
      group = {
        key,
        correlation: turnId ? 'turn' : 'queue-entry',
        turnId,
        queueIds: [],
        state: 'queued',
      };
      queueGroups.set(key, group);
    }
    if (!group.queueIds.includes(message.id)) group.queueIds.push(message.id);
  }
  const queueRecovery = [...queueGroups.values()];
  const session = input.session?.id === input.agentId ? input.session : undefined;
  const sessionFailed = session?.status === AgentStatus.Error;
  const stopReason = sessionFailed ? session.stopReason || null : null;
  const error = input.transientError || stopReason;
  const needsFallbackReason = sessionFailed && !error;
  // The daemon saves one notice per streak of identical failures. A later
  // failure of the streak has no notice, so its reply pairs with the stop reason.
  const lastMessage = input.messages.at(-1);
  if (
    input.foldEchoes &&
    stopReason &&
    lastMessage?.role === 'assistant' &&
    !(lastMessage.agentId && lastMessage.agentId !== input.agentId)
  ) {
    const reply = textOnly(lastMessage);
    const trailing = trailingFailureEcho(lastMessage, stopReason);
    if (reply !== null && stopReason.includes(reply)) orphanEchoMessageIds.push(lastMessage.id);
    else if (trailing) echoBlocks.push({ messageId: lastMessage.id, text: trailing });
  }
  const errorIsStopReason =
    !input.transientError ||
    input.transientError === stopReason ||
    PROMPT_FAILED_WRAPPER + input.transientError === stopReason;
  const timestamp = sessionFailed && errorIsStopReason ? session.stopReasonTimestamp : undefined;
  const identity = timestamp ? timestampIdentity(timestamp) : null;
  const matching =
    identity && stopReason
      ? history
          .flatMap((entry) => entry.records)
          .filter(
            (record) =>
              record.reason === stopReason && timestampIdentity(record.timestamp) === identity,
          )
      : [];
  // A single exact saved timestamp + reason is evidence of the same terminal event.
  // A transient error alone has no timestamp; text alone must never suppress history.
  const noticeId = matching.length === 1 ? matching[0].messageId : undefined;
  const attempting = session ? isAgentRunningState(session) : false;
  const state: 'attempting' | 'queued' | 'action-needed' | 'inactive' = attempting
    ? 'attempting'
    : queueRecovery.length
      ? 'queued'
      : error || needsFallbackReason
        ? 'action-needed'
        : 'inactive';

  return {
    history,
    orphanEchoMessageIds,
    echoBlocks,
    queueRecovery,
    current: { state, error, needsFallbackReason, timestamp, noticeId },
  };
}
