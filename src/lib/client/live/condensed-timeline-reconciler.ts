import {
  MESSAGE_ROLES,
  migrateFromLegacy,
  type AgentMessage,
  type ContentBlock,
} from '$shared/types';
import type {
  CondensedFailureRecord,
  CondensedFailureRun,
  CondensedGroupHeadersPage,
  CondensedGroupMessagesPage,
  CondensedLiveSection,
  CondensedNoticeKind,
  CondensedOmittedRange,
  CondensedSeekTarget,
  CondensedSenderSummary,
  CondensedTimelineDelta,
  CondensedTimelineItem,
  CondensedTimelinePage,
  CondensedTimelineSnapshot,
  CondensedUpdateHeader,
  CondensedUpdateKind,
  CondensedUpdateSender,
  CondensedWorkSummary,
} from '$shared/types/condensed-timeline';

const MESSAGE_ROLE_SET = new Set<string>(MESSAGE_ROLES);
const UPDATE_KIND_SET = new Set<CondensedUpdateKind>([
  'workspace',
  'agent',
  'chief',
  'hook',
  'pr',
  'script',
  'archive',
  'system',
]);
const NOTICE_KIND_SET = new Set<CondensedNoticeKind>([
  'turn-failure',
  'blocker-report',
  'discussion-request',
  'interruption',
  'model-changed',
  'goal-command',
  'context-compaction',
  'other',
]);
const STRICT_BLOCK_TYPES = new Set([
  'text',
  'code',
  'tool_use',
  'tool_result',
  'thinking',
  'image',
  'audio',
  'file',
  'nav-link',
  'proposal',
  'plan',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function posInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function normalizeBlock(raw: unknown): ContentBlock | null {
  if (!isRecord(raw)) return null;
  try {
    return migrateFromLegacy(raw);
  } catch {
    if (typeof raw.type !== 'string' || raw.type.length === 0 || STRICT_BLOCK_TYPES.has(raw.type)) {
      return null;
    }
    return { ...raw } as unknown as ContentBlock;
  }
}

function normalizeCondensedMessage(raw: unknown, fallbackAgentId?: string): AgentMessage | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    typeof raw.role !== 'string' ||
    !MESSAGE_ROLE_SET.has(raw.role) ||
    typeof raw.timestamp !== 'string' ||
    raw.timestamp.length === 0
  ) {
    return null;
  }
  const messageAgentId = raw.agentId === undefined ? fallbackAgentId : raw.agentId;
  if (
    messageAgentId !== undefined &&
    (typeof messageAgentId !== 'string' || messageAgentId.length === 0)
  ) {
    return null;
  }
  if (raw.seq !== undefined && nonNegInt(raw.seq) === null) return null;
  const contentBlocks = Array.isArray(raw.contentBlocks)
    ? raw.contentBlocks.map(normalizeBlock).filter((block): block is ContentBlock => block !== null)
    : [];
  const inProgress = raw.inProgress === true || raw.isStreaming === true;
  return {
    ...raw,
    ...(messageAgentId === undefined ? {} : { agentId: messageAgentId }),
    ...(inProgress ? { isStreaming: true } : {}),
    contentBlocks,
  } as unknown as AgentMessage;
}

function normalizeUpdateKind(value: unknown): CondensedUpdateKind {
  return typeof value === 'string' && UPDATE_KIND_SET.has(value as CondensedUpdateKind)
    ? (value as CondensedUpdateKind)
    : 'system';
}

function normalizeNoticeKind(value: unknown): CondensedNoticeKind {
  return typeof value === 'string' && NOTICE_KIND_SET.has(value as CondensedNoticeKind)
    ? (value as CondensedNoticeKind)
    : 'other';
}

function normalizeUpdateSender(raw: unknown): CondensedUpdateSender | null {
  if (!isRecord(raw) || typeof raw.label !== 'string') return null;
  return {
    kind: normalizeUpdateKind(raw.kind),
    label: raw.label,
    ...(typeof raw.agentId === 'string' && raw.agentId.length > 0 ? { agentId: raw.agentId } : {}),
  };
}

function normalizeSenderSummary(raw: unknown): CondensedSenderSummary | null {
  const base = normalizeUpdateSender(raw);
  if (!base || !isRecord(raw)) return null;
  const count = nonNegInt(raw.count);
  if (count === null) return null;
  return { ...base, count };
}

function normalizeCondensedUpdateHeader(raw: unknown): CondensedUpdateHeader | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null;
  const inputMessageId =
    typeof raw.inputMessageId === 'string' && raw.inputMessageId.length > 0
      ? raw.inputMessageId
      : null;
  const startSeq = nonNegInt(raw.startSeq);
  const endSeq = nonNegInt(raw.endSeq);
  const sender = normalizeUpdateSender(raw.sender);
  const timestamp = typeof raw.timestamp === 'string' ? raw.timestamp : null;
  const messageCount = nonNegInt(raw.messageCount);
  if (
    !id ||
    !inputMessageId ||
    startSeq === null ||
    endSeq === null ||
    endSeq < startSeq ||
    !sender ||
    timestamp === null ||
    messageCount === null
  ) {
    return null;
  }
  return {
    id,
    inputMessageId,
    startSeq,
    endSeq,
    kind: normalizeUpdateKind(raw.kind),
    sender,
    preview: typeof raw.preview === 'string' ? raw.preview : null,
    timestamp,
    hasFailure: raw.hasFailure === true,
    hasReply: raw.hasReply === true,
    replySurfaced: raw.replySurfaced === true,
    isBookkeeping: raw.isBookkeeping === true,
    messageCount,
  };
}

function normalizeOmittedRange(raw: unknown): CondensedOmittedRange | undefined {
  if (!isRecord(raw)) return undefined;
  const startSeq = nonNegInt(raw.startSeq);
  const endSeq = nonNegInt(raw.endSeq);
  const messageCount = nonNegInt(raw.messageCount);
  if (startSeq === null || endSeq === null || endSeq < startSeq || messageCount === null) {
    return undefined;
  }
  return { startSeq, endSeq, messageCount };
}

function normalizeWorkSummary(raw: unknown): CondensedWorkSummary | undefined {
  if (!isRecord(raw)) return undefined;
  const toolCount = nonNegInt(raw.toolCount);
  const thinkingCount = nonNegInt(raw.thinkingCount);
  const messageCount = nonNegInt(raw.messageCount);
  if (toolCount === null || thinkingCount === null || messageCount === null) return undefined;
  const durationMs = nonNegInt(raw.durationMs);
  return {
    ...(durationMs !== null ? { durationMs } : {}),
    toolCount,
    thinkingCount,
    messageCount,
  };
}

function normalizeFailureRecord(raw: unknown): CondensedFailureRecord | null {
  if (!isRecord(raw)) return null;
  const messageId = typeof raw.messageId === 'string' ? raw.messageId : null;
  const seq = nonNegInt(raw.seq);
  const reason = typeof raw.reason === 'string' ? raw.reason : null;
  const timestamp = typeof raw.timestamp === 'string' ? raw.timestamp : null;
  if (!messageId || seq === null || reason === null || timestamp === null) return null;
  return {
    messageId,
    seq,
    reason,
    timestamp,
    ...(typeof raw.echoMessageId === 'string' && raw.echoMessageId.length > 0
      ? { echoMessageId: raw.echoMessageId }
      : {}),
  };
}

function normalizeFailureRun(raw: unknown): CondensedFailureRun | undefined {
  if (!isRecord(raw)) return undefined;
  const recordedFailureCount = nonNegInt(raw.recordedFailureCount);
  const foldedEchoCount = nonNegInt(raw.foldedEchoCount);
  const latestReason = typeof raw.latestReason === 'string' ? raw.latestReason : null;
  const latestTimestamp = typeof raw.latestTimestamp === 'string' ? raw.latestTimestamp : null;
  if (
    recordedFailureCount === null ||
    foldedEchoCount === null ||
    latestReason === null ||
    latestTimestamp === null
  ) {
    return undefined;
  }
  const records = Array.isArray(raw.records)
    ? raw.records
        .map(normalizeFailureRecord)
        .filter((record): record is CondensedFailureRecord => record !== null)
    : [];
  return {
    recordedFailureCount,
    foldedEchoCount,
    latestReason,
    latestTimestamp,
    records,
    recordsTruncated: raw.recordsTruncated === true,
  };
}

function normalizeLiveSection(
  raw: unknown,
  fallbackAgentId?: string,
): CondensedLiveSection | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null;
  const inputMessageId =
    typeof raw.inputMessageId === 'string' && raw.inputMessageId.length > 0
      ? raw.inputMessageId
      : null;
  const startSeq = nonNegInt(raw.startSeq);
  const endSeq = nonNegInt(raw.endSeq);
  const sender = normalizeUpdateSender(raw.sender);
  const message = normalizeCondensedMessage(raw.message, fallbackAgentId);
  if (
    !id ||
    !inputMessageId ||
    startSeq === null ||
    endSeq === null ||
    endSeq < startSeq ||
    !sender ||
    !message
  ) {
    return undefined;
  }
  return { id, inputMessageId, startSeq, endSeq, sender, message };
}

/** @internal */
export function normalizeCondensedTimelineItem(
  raw: unknown,
  fallbackAgentId?: string,
): CondensedTimelineItem | null {
  if (!isRecord(raw)) return null;
  const kind = raw.kind;
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null;
  const startSeq = nonNegInt(raw.startSeq);
  const endSeq = nonNegInt(raw.endSeq);
  if (!id || startSeq === null || endSeq === null || endSeq < startSeq) return null;

  if (kind === 'request') {
    const message = normalizeCondensedMessage(raw.message, fallbackAgentId);
    if (!message) return null;
    return {
      kind: 'request',
      id,
      startSeq,
      endSeq,
      message,
      ...(raw.fromAgent === true ? { fromAgent: true } : {}),
    };
  }

  if (kind === 'reply') {
    const messages = Array.isArray(raw.messages)
      ? raw.messages
          .map((m) => normalizeCondensedMessage(m, fallbackAgentId))
          .filter((m): m is AgentMessage => m !== null)
      : [];
    const inputSeq = nonNegInt(raw.inputSeq);
    const surfacedTrigger = normalizeCondensedUpdateHeader(raw.surfacedTrigger) ?? undefined;
    const workSummary = normalizeWorkSummary(raw.workSummary);
    const omittedActivity = normalizeOmittedRange(raw.omittedActivity);
    const omittedMessages = normalizeOmittedRange(raw.omittedMessages);
    return {
      kind: 'reply',
      id,
      startSeq,
      endSeq,
      ...(typeof raw.inputMessageId === 'string' && raw.inputMessageId.length > 0
        ? { inputMessageId: raw.inputMessageId }
        : {}),
      ...(inputSeq !== null ? { inputSeq } : {}),
      messages,
      ...(raw.isStreaming === true ? { isStreaming: true } : {}),
      ...(typeof raw.surfacedFrom === 'string' && raw.surfacedFrom.length > 0
        ? { surfacedFrom: raw.surfacedFrom }
        : {}),
      ...(raw.surfacedReason === 'closing' || raw.surfacedReason === 'standout'
        ? { surfacedReason: raw.surfacedReason }
        : {}),
      ...(surfacedTrigger ? { surfacedTrigger } : {}),
      ...(workSummary ? { workSummary } : {}),
      ...(omittedActivity ? { omittedActivity } : {}),
      ...(omittedMessages ? { omittedMessages } : {}),
    };
  }

  if (kind === 'updates') {
    const totalSectionCount = nonNegInt(raw.totalSectionCount);
    const visibleUpdateCount = nonNegInt(raw.visibleUpdateCount);
    const failureCount = nonNegInt(raw.failureCount);
    const otherSenderCount = nonNegInt(raw.otherSenderCount) ?? 0;
    const firstTimestamp = typeof raw.firstTimestamp === 'string' ? raw.firstTimestamp : '';
    const lastTimestamp = typeof raw.lastTimestamp === 'string' ? raw.lastTimestamp : '';
    if (totalSectionCount === null || visibleUpdateCount === null || failureCount === null) {
      return null;
    }
    const recentSenders = Array.isArray(raw.recentSenders)
      ? raw.recentSenders
          .map(normalizeSenderSummary)
          .filter((entry): entry is CondensedSenderSummary => entry !== null)
      : [];
    const surfacedSectionIds = Array.isArray(raw.surfacedSectionIds)
      ? raw.surfacedSectionIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
      : undefined;
    const singleSection = normalizeCondensedUpdateHeader(raw.singleSection) ?? undefined;
    const liveSection = normalizeLiveSection(raw.liveSection, fallbackAgentId);
    return {
      kind: 'updates',
      id,
      startSeq,
      endSeq,
      totalSectionCount,
      visibleUpdateCount,
      failureCount,
      recentSenders,
      otherSenderCount,
      firstTimestamp,
      lastTimestamp,
      ...(typeof raw.pendingInputMessageId === 'string' && raw.pendingInputMessageId.length > 0
        ? { pendingInputMessageId: raw.pendingInputMessageId }
        : {}),
      ...(surfacedSectionIds && surfacedSectionIds.length > 0 ? { surfacedSectionIds } : {}),
      ...(raw.surfacedTruncated === true ? { surfacedTruncated: true } : {}),
      ...(singleSection ? { singleSection } : {}),
      ...(liveSection ? { liveSection } : {}),
      ...(raw.chunked === true ? { chunked: true } : {}),
    };
  }

  if (kind === 'notice') {
    const message = normalizeCondensedMessage(raw.message, fallbackAgentId);
    if (!message) return null;
    const failureRun = normalizeFailureRun(raw.failureRun);
    return {
      kind: 'notice',
      id,
      startSeq,
      endSeq,
      noticeKind: normalizeNoticeKind(raw.noticeKind),
      message,
      ...(failureRun ? { failureRun } : {}),
    };
  }

  return null;
}

function normalizeSeekTarget(raw: unknown): CondensedSeekTarget | undefined {
  if (!isRecord(raw)) return undefined;
  const messageId = typeof raw.messageId === 'string' ? raw.messageId : null;
  const seq = nonNegInt(raw.seq);
  const itemId = typeof raw.itemId === 'string' ? raw.itemId : null;
  const itemKind = raw.itemKind;
  if (
    !messageId ||
    seq === null ||
    !itemId ||
    (itemKind !== 'request' &&
      itemKind !== 'reply' &&
      itemKind !== 'updates' &&
      itemKind !== 'notice')
  ) {
    return undefined;
  }
  const sectionStartSeq = nonNegInt(raw.sectionStartSeq);
  const sectionEndSeq = nonNegInt(raw.sectionEndSeq);
  return {
    messageId,
    seq,
    itemId,
    itemKind,
    ...(typeof raw.sectionId === 'string' && raw.sectionId.length > 0
      ? { sectionId: raw.sectionId }
      : {}),
    ...(sectionStartSeq !== null ? { sectionStartSeq } : {}),
    ...(sectionEndSeq !== null ? { sectionEndSeq } : {}),
    ...(typeof raw.foldedEchoOfMessageId === 'string' && raw.foldedEchoOfMessageId.length > 0
      ? { foldedEchoOfMessageId: raw.foldedEchoOfMessageId }
      : {}),
  };
}

export function normalizeCondensedTimelinePage(
  raw: unknown,
  fallbackAgentId?: string,
): CondensedTimelinePage {
  if (!isRecord(raw)) {
    return {
      agentId: fallbackAgentId ?? '',
      classifierVersion: 1,
      items: [],
      totalMessages: 0,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    };
  }
  const agentId = typeof raw.agentId === 'string' ? raw.agentId : (fallbackAgentId ?? '');
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((item) => normalizeCondensedTimelineItem(item, agentId))
        .filter((item): item is CondensedTimelineItem => item !== null)
    : [];
  const seekTarget = normalizeSeekTarget(raw.seekTarget);
  return {
    agentId,
    classifierVersion: posInt(raw.classifierVersion) ?? 1,
    items,
    totalMessages: nonNegInt(raw.totalMessages) ?? 0,
    hasOlder: raw.hasOlder === true,
    nextToken: typeof raw.nextToken === 'string' && raw.nextToken.length > 0 ? raw.nextToken : null,
    prevToken: typeof raw.prevToken === 'string' && raw.prevToken.length > 0 ? raw.prevToken : null,
    turnInFlight: raw.turnInFlight === true,
    lastStreamActivityAt:
      typeof raw.lastStreamActivityAt === 'string' ? raw.lastStreamActivityAt : null,
    ...(seekTarget ? { seekTarget } : {}),
  };
}

export function normalizeCondensedGroupHeadersPage(
  raw: unknown,
  fallbackAgentId: string,
  fallbackStartSeq: number,
  fallbackEndSeq: number,
): CondensedGroupHeadersPage {
  if (!isRecord(raw)) {
    return {
      agentId: fallbackAgentId,
      startSeq: fallbackStartSeq,
      endSeq: fallbackEndSeq,
      sections: [],
      totalSections: 0,
      nextToken: null,
      prevToken: null,
    };
  }
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(normalizeCondensedUpdateHeader)
        .filter((section): section is CondensedUpdateHeader => section !== null)
    : [];
  return {
    agentId: typeof raw.agentId === 'string' ? raw.agentId : fallbackAgentId,
    startSeq: nonNegInt(raw.startSeq) ?? fallbackStartSeq,
    endSeq: nonNegInt(raw.endSeq) ?? fallbackEndSeq,
    sections,
    totalSections: nonNegInt(raw.totalSections) ?? sections.length,
    nextToken: typeof raw.nextToken === 'string' && raw.nextToken.length > 0 ? raw.nextToken : null,
    prevToken: typeof raw.prevToken === 'string' && raw.prevToken.length > 0 ? raw.prevToken : null,
  };
}

export function normalizeCondensedGroupMessagesPage(
  raw: unknown,
  fallbackAgentId: string,
  fallbackStartSeq: number,
  fallbackEndSeq: number,
): CondensedGroupMessagesPage {
  if (!isRecord(raw)) {
    return {
      agentId: fallbackAgentId,
      startSeq: fallbackStartSeq,
      endSeq: fallbackEndSeq,
      messages: [],
      nextToken: null,
      truncated: false,
    };
  }
  const agentId = typeof raw.agentId === 'string' ? raw.agentId : fallbackAgentId;
  const messages = Array.isArray(raw.messages)
    ? raw.messages
        .map((message) => normalizeCondensedMessage(message, agentId))
        .filter((message): message is AgentMessage => message !== null)
    : [];
  return {
    agentId,
    startSeq: nonNegInt(raw.startSeq) ?? fallbackStartSeq,
    endSeq: nonNegInt(raw.endSeq) ?? fallbackEndSeq,
    messages,
    nextToken: typeof raw.nextToken === 'string' && raw.nextToken.length > 0 ? raw.nextToken : null,
    truncated: raw.truncated === true,
  };
}

export function normalizeCondensedTimelineSnapshot(
  raw: unknown,
  expectedAgentId?: string,
): CondensedTimelineSnapshot | null {
  if (!isRecord(raw) || raw.timeline !== 'condensed') return null;
  const snapshotAgentId = raw.agentId === undefined ? expectedAgentId : raw.agentId;
  if (
    expectedAgentId !== undefined &&
    snapshotAgentId !== undefined &&
    snapshotAgentId !== expectedAgentId
  ) {
    return null;
  }
  const agentId = typeof snapshotAgentId === 'string' ? snapshotAgentId : expectedAgentId;
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((item) => normalizeCondensedTimelineItem(item, agentId))
        .filter((item): item is CondensedTimelineItem => item !== null)
    : [];
  const replaceFromSeq = nonNegInt(raw.replaceFromSeq);
  return {
    timeline: 'condensed',
    classifierVersion: posInt(raw.classifierVersion) ?? 1,
    items,
    hasOlder: raw.hasOlder === true,
    nextToken: typeof raw.nextToken === 'string' && raw.nextToken.length > 0 ? raw.nextToken : null,
    totalMessages: nonNegInt(raw.totalMessages) ?? 0,
    turnInFlight: raw.turnInFlight === true,
    ...(typeof raw.isResponding === 'boolean' ? { isResponding: raw.isResponding } : {}),
    ...(typeof raw.lastStreamActivityAt === 'string'
      ? { lastStreamActivityAt: raw.lastStreamActivityAt }
      : {}),
    ...(typeof raw.resumed === 'boolean' ? { resumed: raw.resumed } : {}),
    ...(replaceFromSeq !== null ? { replaceFromSeq } : {}),
  };
}

export function normalizeCondensedTimelineDelta(
  raw: unknown,
  expectedAgentId?: string,
): CondensedTimelineDelta | null {
  if (!isRecord(raw)) return null;
  const replaceFromSeq = nonNegInt(raw.replaceFromSeq);
  if (replaceFromSeq === null || !Array.isArray(raw.items)) return null;
  const items = raw.items
    .map((item) => normalizeCondensedTimelineItem(item, expectedAgentId))
    .filter((item): item is CondensedTimelineItem => item !== null);
  return {
    replaceFromSeq,
    items,
    hasOlder: raw.hasOlder === true,
    nextToken: typeof raw.nextToken === 'string' && raw.nextToken.length > 0 ? raw.nextToken : null,
    totalMessages: nonNegInt(raw.totalMessages) ?? 0,
    turnInFlight: raw.turnInFlight === true,
  };
}

/**
 * Flatten resident `AgentMessage` objects from condensed timeline items in
 * chronological order for store-level projections that read `AgentMessage[]`
 * (unread tracking, submission correlation, hydration settlement, file changes).
 */
export function flattenCondensedTimelineMessages(
  items: readonly CondensedTimelineItem[],
): AgentMessage[] {
  const result: AgentMessage[] = [];
  const seen = new Set<string>();
  const push = (message: AgentMessage) => {
    if (seen.has(message.id)) return;
    seen.add(message.id);
    result.push(message);
  };
  let pendingLiveMessage: AgentMessage | null = null;
  let pendingSurfacedIds: ReadonlySet<string> | null = null;
  const flushPendingLive = () => {
    if (!pendingLiveMessage) return;
    push(pendingLiveMessage);
    pendingLiveMessage = null;
    pendingSurfacedIds = null;
  };
  for (const item of items) {
    if (
      pendingLiveMessage &&
      !(
        item.kind === 'reply' &&
        item.surfacedFrom &&
        (pendingSurfacedIds === null || pendingSurfacedIds.has(item.surfacedFrom))
      )
    ) {
      flushPendingLive();
    }
    if (item.kind === 'request' || item.kind === 'notice') {
      push(item.message);
    } else if (item.kind === 'reply') {
      for (const message of item.messages) push(message);
    } else if (item.kind === 'updates' && item.liveSection) {
      pendingLiveMessage = item.liveSection.message;
      pendingSurfacedIds = item.surfacedSectionIds?.length
        ? new Set(item.surfacedSectionIds)
        : null;
    }
  }
  flushPendingLive();
  return result;
}

export interface CondensedPaginationWindow {
  items: CondensedTimelineItem[];
  hasOlder: boolean;
  nextToken: string | null;
  prevToken: string | null;
  totalMessages: number;
  turnInFlight: boolean;
  discardEpoch: number;
}

/**
 * Splice an atomic `timeline_delta` (or `resumed: true` snapshot with
 * `replaceFromSeq`) into a live-tail-anchored condensed window per PROTOCOL §7.1:
 *
 * 1. Delete resident items with `startSeq >= replaceFromSeq` and append `incoming`.
 * 2. Keep existing `hasOlder` / `nextToken` when older resident items remain
 *    strictly before `replaceFromSeq` (`oldestResidentSeq < replaceFromSeq`).
 * 3. Otherwise adopt the frame's `hasOlder` / `nextToken` so scrolling up never
 *    re-fetches items now covered by the expanded resident window.
 */
export function spliceCondensedTimelineWindow(
  state: CondensedPaginationWindow,
  delta: {
    replaceFromSeq: number;
    items: CondensedTimelineItem[];
    hasOlder: boolean;
    nextToken: string | null;
    totalMessages: number;
    turnInFlight: boolean;
  },
): CondensedPaginationWindow {
  // Never splice live-tail deltas into a seeked historical slice (`prevToken != null`).
  if (state.prevToken !== null) {
    return {
      ...state,
      totalMessages: delta.totalMessages,
      turnInFlight: delta.turnInFlight,
    };
  }
  const kept = state.items.filter((item) => item.startSeq < delta.replaceFromSeq);
  const keptOlder = kept.length > 0;
  return {
    ...state,
    items: [...kept, ...delta.items],
    hasOlder: keptOlder ? state.hasOlder : delta.hasOlder,
    nextToken: keptOlder ? state.nextToken : delta.nextToken,
    totalMessages: delta.totalMessages,
    turnInFlight: delta.turnInFlight,
  };
}

/**
 * Apply an older-page `agent.getCondensedTimeline` response with the §7.1
 * in-flight race guard: discard the response if the window was reset or if
 * `nextToken` changed while the fetch was in flight (for example, a fitting
 * `timeline_delta` expanded the resident window back past the old cursor).
 */
export function applyCondensedOlderPageToWindow(
  state: CondensedPaginationWindow,
  page: Pick<CondensedTimelinePage, 'items' | 'hasOlder' | 'nextToken' | 'totalMessages'>,
  requestToken: string | null,
  requestEpoch: number,
): { applied: boolean; window: CondensedPaginationWindow } {
  if (state.discardEpoch !== requestEpoch || state.nextToken !== requestToken) {
    return { applied: false, window: state };
  }
  const oldestResidentStartSeq = state.items[0]?.startSeq;
  const freshOlder =
    oldestResidentStartSeq === undefined
      ? page.items
      : page.items.filter((item) => item.startSeq < oldestResidentStartSeq);
  return {
    applied: true,
    window: {
      ...state,
      items: [...freshOlder, ...state.items],
      hasOlder: page.hasOlder,
      nextToken: page.nextToken,
      totalMessages: Math.max(state.totalMessages, page.totalMessages),
    },
  };
}

/**
 * Apply a forward-continuation `agent.getCondensedTimeline` response while
 * walking forward from a seeked historical slice (`prevToken !== null`).
 */
export function applyCondensedNewerPageToWindow(
  state: CondensedPaginationWindow,
  page: Pick<CondensedTimelinePage, 'items' | 'prevToken' | 'totalMessages' | 'turnInFlight'>,
  requestToken: string | null,
  requestEpoch: number,
): { applied: boolean; window: CondensedPaginationWindow } {
  if (state.discardEpoch !== requestEpoch || state.prevToken !== requestToken) {
    return { applied: false, window: state };
  }
  const newestResidentEndSeq =
    state.items.length > 0
      ? state.items.reduce((max, item) => Math.max(max, item.endSeq), -1)
      : undefined;
  const incomingById = new Map(page.items.map((item) => [item.id, item]));
  const updatedExisting = state.items.map((item) => {
    const incoming = incomingById.get(item.id);
    return incoming && incoming.endSeq >= item.endSeq ? incoming : item;
  });
  const existingIds = new Set(updatedExisting.map((item) => item.id));
  const freshNewer = page.items.filter(
    (item) =>
      !existingIds.has(item.id) &&
      (newestResidentEndSeq === undefined ||
        item.startSeq > newestResidentEndSeq ||
        (item.kind === 'reply' && Boolean(item.surfacedFrom))),
  );
  return {
    applied: true,
    window: {
      ...state,
      items: [...updatedExisting, ...freshNewer],
      prevToken: page.prevToken,
      totalMessages: Math.max(state.totalMessages, page.totalMessages),
      turnInFlight: page.turnInFlight,
    },
  };
}

/**
 * Overlay a live streaming `AgentMessage` onto the tail of a condensed timeline
 * item array between `kind: "timeline_delta"` settlements. Updates an existing
 * resident message in place, or appends a provisional streaming overlay onto the
 * tail direct reply / updates liveSection without mutating historical items.
 */
export function applyLiveMessageToCondensedItems(
  items: readonly CondensedTimelineItem[],
  liveMessage: AgentMessage,
  isStreaming: boolean,
): CondensedTimelineItem[] {
  // 1. Update an already-present message in place (tail-first scan).
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'reply') {
      const msgIndex = item.messages.findIndex((m) => m.id === liveMessage.id);
      if (msgIndex >= 0) {
        const nextMessages = [
          ...item.messages.slice(0, msgIndex),
          liveMessage,
          ...item.messages.slice(msgIndex + 1),
        ];
        const nextEndSeq =
          liveMessage.seq !== undefined ? Math.max(item.endSeq, liveMessage.seq) : item.endSeq;
        const nextItem: CondensedTimelineItem = {
          ...item,
          endSeq: nextEndSeq,
          messages: nextMessages,
          isStreaming: isStreaming || nextMessages.some((m) => m.isStreaming === true),
        };
        return [...items.slice(0, i), nextItem, ...items.slice(i + 1)];
      }
    } else if (item.kind === 'updates' && item.liveSection?.message.id === liveMessage.id) {
      const nextEndSeq =
        liveMessage.seq !== undefined ? Math.max(item.endSeq, liveMessage.seq) : item.endSeq;
      const nextItem: CondensedTimelineItem = {
        ...item,
        endSeq: nextEndSeq,
        liveSection: {
          ...item.liveSection,
          endSeq:
            liveMessage.seq !== undefined
              ? Math.max(item.liveSection.endSeq, liveMessage.seq)
              : item.liveSection.endSeq,
          message: liveMessage,
        },
      };
      return [...items.slice(0, i), nextItem, ...items.slice(i + 1)];
    }
  }

  // Only synthesize a provisional streaming reply for assistant/tool live rows.
  if (liveMessage.role !== 'assistant' && liveMessage.role !== 'tool') {
    return [...items];
  }

  const tail = items.at(-1);
  const maxEndSeq = items.reduce((max, item) => Math.max(max, item.endSeq), -1);
  const nextSeq = liveMessage.seq ?? (items.length > 0 ? maxEndSeq + 1 : 0);

  // 2. Append to a non-surfaced tail direct reply.
  if (tail?.kind === 'reply' && !tail.surfacedFrom) {
    const nextMessages = [...tail.messages, liveMessage];
    const nextTail: CondensedTimelineItem = {
      ...tail,
      endSeq: Math.max(tail.endSeq, nextSeq),
      messages: nextMessages,
      isStreaming: isStreaming || nextMessages.some((m) => m.isStreaming === true),
    };
    return [...items.slice(0, -1), nextTail];
  }

  // 3. Attach a provisional direct reply after a request (or empty / notice / updates-with-pendingInput).
  const inputMessageId =
    tail?.kind === 'request'
      ? tail.message.id
      : tail?.kind === 'updates'
        ? tail.pendingInputMessageId
        : undefined;
  const inputSeq = tail?.kind === 'request' ? tail.startSeq : undefined;
  return [
    ...items,
    {
      kind: 'reply',
      id: `reply-${liveMessage.id}`,
      startSeq: nextSeq,
      endSeq: nextSeq,
      ...(inputMessageId ? { inputMessageId } : {}),
      ...(inputSeq !== undefined ? { inputSeq } : {}),
      messages: [liveMessage],
      ...(isStreaming || liveMessage.isStreaming ? { isStreaming: true } : {}),
    },
  ];
}
