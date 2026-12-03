import type { AgentMessage } from '$shared/types';
import { getAttentionNotice } from './attention-notice';
import { renderedBlockText } from './prepare-message-blocks';
import { isAutomaticMessage } from './event-wake-summary';
import { foldRepeatedAdvisoryTurns } from './advisory-folding';

export interface ConversationTurn {
  /** Panel-local identity retained while pagination extends a partial response. */
  responseKey?: string;
  /** First original source row, retained for stable orphan human-response identity. */
  firstMessageId?: string;
  userMessage: AgentMessage | null;
  /** Assistant output, recognized notices, and human-response automatic inputs in order. */
  bodyMessages: AgentMessage[];
  /** Assistant-only projection for streaming, model selection, and completion UI. */
  assistantMessages: AgentMessage[];
  /** Model, effort, and provider re-home notices retain their placement before the turn body. */
  noticeMessages: AgentMessage[];
  /** Earlier advisory rows represented by this turn's latest wake. */
  foldedMessages?: AgentMessage[];
}

interface ConversationTurnGroup<TGroup> {
  group: TGroup;
  turns: ConversationTurn[];
}

export interface ConversationTurnIndex<TGroup> {
  groups: Array<ConversationTurnGroup<TGroup>>;
  globalIndexByTurnKey: Map<string, number>;
  turnKeyByMessageId: Map<string, string>;
}

function isVisibleTranscriptBlock(
  block: NonNullable<AgentMessage['contentBlocks']>[number],
): boolean {
  if (block.type === 'tool_result') return false;
  if (block.type !== 'text') return true;
  return Boolean((block.text ?? block.content ?? '').trim());
}

export function isToolOnlyAssistantMessage(message?: AgentMessage | null): boolean {
  if (message?.role !== 'assistant') return false;
  const visibleBlocks = (message.contentBlocks ?? []).filter(isVisibleTranscriptBlock);
  return visibleBlocks.length > 0 && visibleBlocks.every((block) => block.type === 'tool_use');
}

/** `reasoningAsText`: the agent's non-empty thinking renders as prose, not an operational row. */
export function isOperationalOnlyAssistantMessage(
  message?: AgentMessage | null,
  reasoningAsText = false,
): boolean {
  if (message?.role !== 'assistant') return false;
  const visibleBlocks = (message.contentBlocks ?? []).filter(isVisibleTranscriptBlock);
  return (
    visibleBlocks.length > 0 &&
    visibleBlocks.every(
      (block) =>
        block.type === 'tool_use' ||
        (block.type === 'thinking' && !(reasoningAsText && renderedBlockText(block).trim())),
    )
  );
}

export function hasToolOnlyAssistantMessageBoundary(
  previous?: AgentMessage | null,
  current?: AgentMessage | null,
): boolean {
  return isToolOnlyAssistantMessage(previous) && isToolOnlyAssistantMessage(current);
}

export function hasOperationalAssistantMessageBoundary(
  previous?: AgentMessage | null,
  current?: AgentMessage | null,
  reasoningAsText = false,
): boolean {
  return (
    isOperationalOnlyAssistantMessage(previous, reasoningAsText) &&
    isOperationalOnlyAssistantMessage(current, reasoningAsText)
  );
}

export function hasToolOnlyAssistantTurnBoundary(
  current: ConversationTurn,
  next?: ConversationTurn | null,
): boolean {
  if (!next || next.userMessage || next.noticeMessages.length > 0) return false;
  return hasToolOnlyAssistantMessageBoundary(
    current.bodyMessages[current.bodyMessages.length - 1],
    next.bodyMessages[0],
  );
}

export function hasOperationalAssistantTurnBoundary(
  current: ConversationTurn,
  next?: ConversationTurn | null,
  reasoningAsText = false,
): boolean {
  if (!next || next.userMessage || next.noticeMessages.length > 0) return false;
  return hasOperationalAssistantMessageBoundary(
    current.bodyMessages[current.bodyMessages.length - 1],
    next.bodyMessages[0],
    reasoningAsText,
  );
}

function isTurnNotice(message: AgentMessage): boolean {
  const type = message.metadata?.type;
  return type === 'model_changed' || type === 'effort_changed' || type === 'provider_rehomed';
}

// Automatic provider switch rows (quota failover, return home) stay in the
// ordered body stream: each marks the point between an attempt (possibly with
// partial output) and the output that follows it. The auto-unarchive row lands
// just before the user message that unarchived the workspace.
function isInlineSystemNotice(message: AgentMessage): boolean {
  const type = message.metadata?.type;
  return (
    type === 'provider_failover' ||
    type === 'provider_returned' ||
    type === 'provider_auto_selected' ||
    type === 'auto_unarchived' ||
    type === 'goal_command' ||
    (message.role === 'system' &&
      (message.contentBlocks?.[0]?.meta?.kind === 'interruption' ||
        getAttentionNotice(message) !== null))
  );
}

export interface ConversationTurnOptions {
  /** Raw transcript rendering retains every original system row in order. */
  preserveSystemRows?: boolean;
  /** Automatic wakes continue the response to the most recent real human input. */
  humanResponse?: boolean;
  /** Unloaded history is a hard boundary even in human-response mode. */
  historyGapBeforeGroupIndex?: number | null;
  /** Reuse resident response identities when loading older source rows. */
  previousResponseKeys?: ReadonlyMap<string, string>;
  /** A repeated advisory wake that anchors the new-messages divider stays unfolded. */
  keepMessageId?: string | null;
}

/** Share turn identity between rendering, navigation and the transcript index. */
export function getConversationTurnKey(
  turn: ConversationTurn,
  groupKey: string | undefined,
  groupIndex: number,
  turnIndex: number,
  { humanResponse = false }: ConversationTurnOptions = {},
): string {
  if (humanResponse && turn.responseKey) return turn.responseKey;
  if (turn.userMessage) return turn.userMessage.id;
  if (humanResponse) {
    const firstId = turn.firstMessageId ?? turn.bodyMessages[0]?.id ?? turn.noticeMessages[0]?.id;
    if (firstId) return `response-${firstId}`;
  }
  return `group-${groupKey ?? groupIndex}-turn-${turnIndex}`;
}

export function groupIntoTurns(
  messages: AgentMessage[],
  { humanResponse = false, preserveSystemRows = false }: ConversationTurnOptions = {},
): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let currentTurn: ConversationTurn | null = null;

  for (const message of messages) {
    const automatic = humanResponse && isAutomaticMessage(message);
    if (
      humanResponse &&
      !currentTurn &&
      (automatic ||
        message.role === 'assistant' ||
        isTurnNotice(message) ||
        isInlineSystemNotice(message))
    ) {
      currentTurn = {
        firstMessageId: message.id,
        userMessage: null,
        bodyMessages: [],
        assistantMessages: [],
        noticeMessages: [],
      };
    }
    if (automatic) {
      currentTurn!.bodyMessages.push(message);
    } else if (message.role === 'user') {
      if (currentTurn) turns.push(currentTurn);
      currentTurn = {
        userMessage: message,
        bodyMessages: [],
        assistantMessages: [],
        noticeMessages: [],
      };
    } else if (message.role === 'assistant') {
      if (currentTurn) {
        currentTurn.assistantMessages.push(message);
        currentTurn.bodyMessages.push(message);
      } else
        turns.push({
          userMessage: null,
          bodyMessages: [message],
          assistantMessages: [message],
          noticeMessages: [],
        });
    } else if (preserveSystemRows && message.role === 'system') {
      if (currentTurn) currentTurn.bodyMessages.push(message);
      else
        turns.push({
          userMessage: null,
          bodyMessages: [message],
          assistantMessages: [],
          noticeMessages: [],
        });
    } else if (isTurnNotice(message)) {
      if (currentTurn) currentTurn.noticeMessages.push(message);
      else
        turns.push({
          userMessage: null,
          bodyMessages: [],
          assistantMessages: [],
          noticeMessages: [message],
        });
    } else if (isInlineSystemNotice(message)) {
      if (currentTurn) currentTurn.bodyMessages.push(message);
      else
        turns.push({
          userMessage: null,
          bodyMessages: [message],
          assistantMessages: [],
          noticeMessages: [],
        });
    }
  }

  if (currentTurn) turns.push(currentTurn);
  return turns;
}

export function indexConversationTurns<
  TGroup extends { messages: AgentMessage[]; groupKey?: string },
>(groups: TGroup[], options: ConversationTurnOptions = {}): ConversationTurnIndex<TGroup> {
  const indexedGroups: Array<ConversationTurnGroup<TGroup>> = [];
  const globalIndexByTurnKey = new Map<string, number>();
  const turnKeyByMessageId = new Map<string, string>();
  let globalIndex = 0;

  let previousTurn: ConversationTurn | null = null;
  groups.forEach((group, groupIndex) => {
    if (groupIndex === options.historyGapBeforeGroupIndex) previousTurn = null;
    const turns = foldRepeatedAdvisoryTurns(
      groupIntoTurns(group.messages, options),
      options.keepMessageId,
    );
    if (options.humanResponse && previousTurn && turns[0]?.userMessage === null) {
      const continuation = turns.shift()!;
      previousTurn.bodyMessages.push(...continuation.bodyMessages);
      previousTurn.assistantMessages.push(...continuation.assistantMessages);
      previousTurn.noticeMessages.push(...continuation.noticeMessages);
    }
    indexedGroups.push({ group, turns });
    previousTurn = turns.at(-1) ?? previousTurn;
  });

  if (options.humanResponse && options.previousResponseKeys) {
    const claimed = new Set<string>();
    // A joined history gap must retain the latest answer's mounted response.
    // Work backwards so an older partial response cannot claim its identity.
    for (const { turns } of [...indexedGroups].reverse()) {
      for (const turn of [...turns].reverse()) {
        const sources = [
          ...(turn.userMessage ? [turn.userMessage] : []),
          ...turn.noticeMessages,
          ...turn.bodyMessages,
        ];
        for (const source of sources.reverse()) {
          const key = options.previousResponseKeys.get(source.id);
          if (key && !claimed.has(key)) {
            turn.responseKey = key;
            claimed.add(key);
            break;
          }
        }
      }
    }
    // A newly discovered human boundary can split one former response. Its
    // latest output keeps the mounted identity; allocate distinct keys for
    // the other pieces even when their natural key was just reused above.
    indexedGroups.forEach(({ group, turns }, groupIndex) => {
      turns.forEach((turn, turnIndex) => {
        if (turn.responseKey) return;
        const natural = getConversationTurnKey(
          turn,
          group.groupKey,
          groupIndex,
          turnIndex,
          options,
        );
        let key = natural;
        let suffix = 1;
        while (claimed.has(key)) key = `${natural}:split-${suffix++}`;
        turn.responseKey = key;
        claimed.add(key);
      });
    });
  }

  // Index after continuations are attached so later date groups retain their
  // original message identities under the owning human response exactly once.
  indexedGroups.forEach(({ group, turns }, groupIndex) => {
    turns.forEach((turn, turnIndex) => {
      const turnKey = getConversationTurnKey(turn, group.groupKey, groupIndex, turnIndex, options);
      globalIndexByTurnKey.set(turnKey, globalIndex++);
      if (turn.userMessage) turnKeyByMessageId.set(turn.userMessage.id, turnKey);
      for (const message of turn.foldedMessages ?? []) {
        turnKeyByMessageId.set(message.id, turnKey);
      }
      for (const message of turn.bodyMessages) {
        turnKeyByMessageId.set(message.id, turnKey);
      }
      for (const message of turn.noticeMessages) {
        turnKeyByMessageId.set(message.id, turnKey);
      }
    });
  });

  return { groups: indexedGroups, globalIndexByTurnKey, turnKeyByMessageId };
}
