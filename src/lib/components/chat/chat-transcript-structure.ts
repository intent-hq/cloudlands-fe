import type { AgentMessage } from '$shared/types';

export interface ChatTranscriptStructure {
  latestAuggieSessionId?: string;
  userTurnCount: number;
  hasUserMessage: boolean;
  assistantMessageIds: readonly string[];
  lastAssistantMessageIndex: number;
  lastAssistantMessageId?: string;
  /** Stable tail messages reference reused across tail-content-only streaming deltas. */
  structuralMessages: AgentMessage[];
  /** Stable user-only message slice reused across assistant streaming deltas. */
  userMessages: readonly AgentMessage[];
  messageIndexById: ReadonlyMap<string, number>;
  assistantTurnNumberById: ReadonlyMap<string, number>;
  hasUniqueMessageIds: boolean;
  recomputeCount: number;
}

export interface ChatTranscriptStructureInput {
  messages: readonly AgentMessage[];
  isStreaming: boolean;
  isActive: boolean;
  agentId?: string;
  snapshotSequence?: number;
}

const EMPTY_MESSAGES: AgentMessage[] = [];
const EMPTY_STRING_LIST: readonly string[] = Object.freeze([]);
const EMPTY_NUMBER_MAP: ReadonlyMap<string, number> = new Map();

const EMPTY_STRUCTURE: ChatTranscriptStructure = {
  userTurnCount: 0,
  hasUserMessage: false,
  assistantMessageIds: EMPTY_STRING_LIST,
  lastAssistantMessageIndex: -1,
  lastAssistantMessageId: undefined,
  structuralMessages: EMPTY_MESSAGES,
  userMessages: EMPTY_MESSAGES,
  messageIndexById: EMPTY_NUMBER_MAP,
  assistantTurnNumberById: EMPTY_NUMBER_MAP,
  hasUniqueMessageIds: true,
  recomputeCount: 0,
};

function sameTailStructure(previous: AgentMessage, current: AgentMessage): boolean {
  return (
    previous.role === 'assistant' &&
    current.role === 'assistant' &&
    previous.id === current.id &&
    previous.timestamp === current.timestamp &&
    previous.appMessageId === current.appMessageId &&
    previous.metadata?.auggieSessionId === current.metadata?.auggieSessionId &&
    previous.metadata?.queuedMessageId === current.metadata?.queuedMessageId &&
    previous.metadata?.type === current.metadata?.type &&
    previous.metadata?.error === current.metadata?.error &&
    previous.metadata?.interrupted === current.metadata?.interrupted &&
    previous.metadata?.stopReason === current.metadata?.stopReason &&
    previous.metadata?.finishReason === current.metadata?.finishReason
  );
}

function isTailContentOnlyUpdate(
  previous: readonly AgentMessage[],
  current: readonly AgentMessage[],
  isStreaming: boolean,
): boolean {
  if (!isStreaming || previous.length === 0 || previous.length !== current.length) return false;
  const lastIndex = current.length - 1;
  if (previous[lastIndex] === current[lastIndex]) return false;
  if (!sameTailStructure(previous[lastIndex], current[lastIndex])) return false;
  for (let index = 0; index < lastIndex; index++) {
    if (previous[index] !== current[index]) return false;
  }
  return true;
}

function sameArrayRefs<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function rebuildStructure(
  messages: readonly AgentMessage[],
  recomputeCount: number,
  previousStructure: ChatTranscriptStructure,
): ChatTranscriptStructure {
  const messageIndexById = new Map<string, number>();
  const assistantTurnNumberById = new Map<string, number>();
  const assistantMessageIds: string[] = [];
  const nextUserMessages: AgentMessage[] = [];
  let latestAuggieSessionId: string | undefined;
  let userTurnCount = 0;
  let lastAssistantMessageIndex = -1;
  let lastAssistantMessageId: string | undefined;

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    messageIndexById.set(message.id, index);
    if (message.role === 'user') {
      userTurnCount++;
      nextUserMessages.push(message);
    }
    if (message.role !== 'assistant') continue;
    assistantMessageIds.push(message.id);
    lastAssistantMessageIndex = index;
    lastAssistantMessageId = message.id;
    assistantTurnNumberById.set(message.id, assistantMessageIds.length);
    if (message.metadata?.auggieSessionId) {
      latestAuggieSessionId = message.metadata.auggieSessionId;
    }
  }

  const userMessages =
    nextUserMessages.length === 0
      ? EMPTY_MESSAGES
      : sameArrayRefs(previousStructure.userMessages, nextUserMessages)
        ? previousStructure.userMessages
        : nextUserMessages;

  return {
    latestAuggieSessionId,
    userTurnCount,
    hasUserMessage: userTurnCount > 0,
    assistantMessageIds,
    lastAssistantMessageIndex,
    lastAssistantMessageId,
    structuralMessages: messages.length === 0 ? EMPTY_MESSAGES : (messages as AgentMessage[]),
    userMessages,
    messageIndexById,
    assistantTurnNumberById,
    hasUniqueMessageIds: messageIndexById.size === messages.length,
    recomputeCount,
  };
}

export function createChatTranscriptStructureProjector() {
  let initialized = false;
  let previousAgentId: string | undefined;
  let previousMessages: readonly AgentMessage[] | null = null;
  let previousSnapshotSequence: number | undefined;
  let structure = EMPTY_STRUCTURE;
  let inactiveUpdatePending = false;
  let tailContentDeferred = false;

  return (input: ChatTranscriptStructureInput): ChatTranscriptStructure => {
    const { messages, isStreaming, isActive, agentId, snapshotSequence } = input;
    const agentChanged = !initialized || agentId !== previousAgentId;
    const snapshotReplaced = snapshotSequence !== previousSnapshotSequence;
    if (!isActive && !agentChanged) {
      inactiveUpdatePending ||= messages !== previousMessages || snapshotReplaced;
      previousMessages = messages;
      previousSnapshotSequence = snapshotSequence;
      return structure;
    }
    if (
      !agentChanged &&
      messages === previousMessages &&
      !inactiveUpdatePending &&
      !snapshotReplaced &&
      (!tailContentDeferred || isStreaming)
    ) {
      return structure;
    }
    if (
      !agentChanged &&
      !inactiveUpdatePending &&
      !snapshotReplaced &&
      previousMessages &&
      isTailContentOnlyUpdate(previousMessages, messages, isStreaming)
    ) {
      previousMessages = messages;
      tailContentDeferred = true;
      return structure;
    }
    structure = rebuildStructure(messages, structure.recomputeCount + 1, structure);
    initialized = true;
    previousAgentId = agentId;
    previousMessages = messages;
    previousSnapshotSequence = snapshotSequence;
    inactiveUpdatePending = false;
    tailContentDeferred = false;
    return structure;
  };
}

export interface ActiveTranscriptLatchInput {
  messages: readonly AgentMessage[];
  historyMessages: readonly AgentMessage[];
  isActive: boolean;
  agentId: string;
}

export interface ActiveTranscriptLatchResult {
  messages: AgentMessage[];
  historyMessages: AgentMessage[];
  inactiveUpdatePending: boolean;
}

/**
 * Freeze live transcript inputs while a ChatPanel is inactive (retained
 * workspace surface or cached background tab) and flush in one pass on
 * reactivation or agent switch. Returning the exact previous object while
 * inactive prevents Svelte 5 `$derived` cascades from running at 64 Hz while
 * hidden.
 */
export function createActiveTranscriptLatch() {
  let initialized = false;
  let latchedAgentId = '';
  let inactiveUpdatePending = false;
  let latched: ActiveTranscriptLatchResult = {
    messages: [],
    historyMessages: [],
    inactiveUpdatePending: false,
  };

  return (input: ActiveTranscriptLatchInput): ActiveTranscriptLatchResult => {
    const { messages, historyMessages, isActive, agentId } = input;
    const agentChanged = !initialized || agentId !== latchedAgentId;

    if (!isActive && !agentChanged) {
      if (messages !== latched.messages || historyMessages !== latched.historyMessages) {
        inactiveUpdatePending = true;
      }
      return latched;
    }

    if (
      initialized &&
      !agentChanged &&
      !inactiveUpdatePending &&
      messages === latched.messages &&
      historyMessages === latched.historyMessages
    ) {
      return latched;
    }

    initialized = true;
    latchedAgentId = agentId;
    inactiveUpdatePending = false;
    latched = {
      messages: messages as AgentMessage[],
      historyMessages: historyMessages as AgentMessage[],
      inactiveUpdatePending: false,
    };
    return latched;
  };
}

export function getLiveStreamingAssistantMessage(
  messages: readonly AgentMessage[],
  structure: ChatTranscriptStructure,
  isStreaming: boolean,
): AgentMessage | undefined {
  if (!isStreaming || structure.lastAssistantMessageIndex < 0) return undefined;
  const message = messages[structure.lastAssistantMessageIndex];
  return message?.role === 'assistant' ? message : undefined;
}
