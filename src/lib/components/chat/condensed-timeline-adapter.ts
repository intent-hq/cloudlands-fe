import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import type { AgentMessage } from '$shared/types';
import type { FailureRecord } from '$features/agent/utils/failure-summary';
import type { CondensedFailureRun } from '$shared/types/condensed-timeline';
import {
  condensedRangeKey,
  type CondensedGroupHeadersEntry,
  type CondensedGroupMessagesEntry,
  type CondensedTimelineAgentState,
} from '$store/renderer/slices/condensed-timeline/condensed-timeline-types';
import type {
  CondensedGroupHeadersView,
  CondensedGroupMessagesView,
  LiveRequestTimelineEntry,
} from './live-request-timeline';

function toHeadersView(entry: CondensedGroupHeadersEntry): CondensedGroupHeadersView {
  return {
    status: entry.status,
    sections: getItems(entry.sections),
    totalSections: entry.totalSections,
    nextToken: entry.nextToken,
    includeBookkeeping: entry.includeBookkeeping,
    ...(entry.error ? { error: entry.error } : {}),
  };
}

function toMessagesView(entry: CondensedGroupMessagesEntry): CondensedGroupMessagesView {
  return {
    status: entry.status,
    messages: getItems(entry.messages),
    nextToken: entry.nextToken,
    truncated: entry.truncated,
    ...(entry.error ? { error: entry.error } : {}),
  };
}

export function collectDaemonCondensedMessages(state: CondensedTimelineAgentState): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (const item of getItems(state.items)) {
    if (item.kind === 'request' || item.kind === 'notice') {
      messages.push(item.message);
    } else if (item.kind === 'reply') {
      messages.push(...item.messages);
    }
  }
  return messages;
}

export interface DaemonCondensedProjection {
  entries: LiveRequestTimelineEntry[];
  oldestItem: { id: string; startSeq: number } | null;
  failureRunsByAnchor: Map<
    string,
    {
      records: FailureRecord[];
      recordedFailureCount: number;
      recordsTruncated: boolean;
    }
  >;
}

/**
 * True only when the oldest resident condensed item moved strictly earlier
 * (older-page prepend or scope-expanding `timeline_delta`), so prepend scroll
 * anchoring never fires on streaming tokens, tail appends, forward paging, or
 * return-to-tail replacements.
 */
export function isCondensedTimelinePrepend(
  previousHead: { id: string; startSeq: number } | null | undefined,
  nextHead: { id: string; startSeq: number } | null | undefined,
): boolean {
  if (!previousHead || !nextHead) return false;
  return nextHead.startSeq < previousHead.startSeq;
}

function mergeHydratedMessages(
  base: readonly AgentMessage[],
  omittedMessages: readonly AgentMessage[] | undefined,
  omittedActivity: readonly AgentMessage[] | undefined,
): AgentMessage[] {
  if (!omittedMessages?.length && !omittedActivity?.length) return [...base];
  const byId = new Map<string, AgentMessage>();
  for (const message of omittedMessages ?? []) byId.set(message.id, message);
  for (const message of omittedActivity ?? []) byId.set(message.id, message);
  for (const message of base) byId.set(message.id, message);
  return [...byId.values()].sort(
    (a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER),
  );
}

function toFailureRecords(run: CondensedFailureRun): FailureRecord[] {
  return run.records.map((record) => ({
    messageId: record.messageId,
    reason: record.reason,
    timestamp: record.timestamp,
  }));
}

/**
 * Adapt daemon-projected `CondensedTimelineItem[]` + lazy Redux expansion
 * state into `LiveRequestTimelineEntry[]` for `LiveRequestConversation`.
 *
 * Pure function — never mutates Redux state or triggers network fetches.
 */
export function adaptDaemonCondensedTimeline(
  state: Pick<
    CondensedTimelineAgentState,
    'items' | 'groupsByKey' | 'messagesByRangeKey' | 'seekTarget'
  >,
): DaemonCondensedProjection {
  const entries: LiveRequestTimelineEntry[] = [];
  const failureRunsByAnchor = new Map<
    string,
    {
      records: FailureRecord[];
      recordedFailureCount: number;
      recordsTruncated: boolean;
    }
  >();
  const items = getItems(state.items);
  const requestById = new Map<string, AgentMessage>();
  for (const item of items) {
    if (item.kind === 'request') {
      requestById.set(item.message.id, item.message);
    }
  }

  for (const item of items) {
    if (item.kind === 'request') {
      entries.push({
        kind: 'request',
        id: item.id,
        message: item.message,
        ...(item.fromAgent ? { fromAgent: true as const } : {}),
      });
      continue;
    }

    if (item.kind === 'reply') {
      const omittedActivityEntry = item.omittedActivity
        ? state.messagesByRangeKey[
            condensedRangeKey(item.omittedActivity.startSeq, item.omittedActivity.endSeq)
          ]
        : undefined;
      const omittedMessagesEntry = item.omittedMessages
        ? state.messagesByRangeKey[
            condensedRangeKey(item.omittedMessages.startSeq, item.omittedMessages.endSeq)
          ]
        : undefined;
      const omittedActivityState = omittedActivityEntry
        ? toMessagesView(omittedActivityEntry)
        : undefined;
      const omittedMessagesState = omittedMessagesEntry
        ? toMessagesView(omittedMessagesEntry)
        : undefined;
      const mergedMessages = mergeHydratedMessages(
        item.messages,
        omittedMessagesState?.messages.length ? omittedMessagesState.messages : undefined,
        omittedActivityState?.messages.length ? omittedActivityState.messages : undefined,
      );
      const input = item.inputMessageId ? (requestById.get(item.inputMessageId) ?? null) : null;
      entries.push({
        kind: 'reply',
        id: item.id,
        input,
        messages: mergedMessages,
        ...(item.isStreaming ? { isStreaming: true } : {}),
        ...(item.surfacedFrom ? { surfacedFrom: item.surfacedFrom } : {}),
        ...(item.workSummary ? { workSummary: item.workSummary } : {}),
        ...(item.omittedActivity ? { omittedActivity: item.omittedActivity } : {}),
        ...(omittedActivityState ? { omittedActivityState } : {}),
        ...(item.omittedMessages ? { omittedMessages: item.omittedMessages } : {}),
        ...(omittedMessagesState ? { omittedMessagesState } : {}),
        ...(item.surfacedTrigger ? { surfacedTrigger: item.surfacedTrigger } : {}),
      });
      continue;
    }

    if (item.kind === 'updates') {
      const groupKey = condensedRangeKey(item.startSeq, item.endSeq);
      const headersEntry = state.groupsByKey[groupKey];
      const headers = headersEntry ? toHeadersView(headersEntry) : undefined;
      const sectionMessagesByKey: Record<string, CondensedGroupMessagesView> = {};
      if (headers) {
        for (const section of headers.sections) {
          const key = condensedRangeKey(section.startSeq, section.endSeq);
          const entry = state.messagesByRangeKey[key];
          if (entry) sectionMessagesByKey[key] = toMessagesView(entry);
        }
      }
      if (item.singleSection) {
        const key = condensedRangeKey(item.singleSection.startSeq, item.singleSection.endSeq);
        const entry = state.messagesByRangeKey[key];
        if (entry) sectionMessagesByKey[key] = toMessagesView(entry);
      }
      const pendingInput = item.pendingInputMessageId
        ? requestById.get(item.pendingInputMessageId)
        : undefined;
      const autoExpandSectionId =
        state.seekTarget?.itemId === item.id ? state.seekTarget.sectionId : undefined;
      entries.push({
        kind: 'updates',
        id: item.id,
        sections: [],
        ...(pendingInput ? { pendingInput } : {}),
        daemonGroup: {
          item,
          ...(headers ? { headers } : {}),
          sectionMessagesByKey,
          ...(autoExpandSectionId ? { autoExpandSectionId } : {}),
        },
      });
      continue;
    }

    if (item.kind === 'notice') {
      if (item.noticeKind === 'turn-failure' && item.failureRun) {
        failureRunsByAnchor.set(item.message.id, {
          records: toFailureRecords(item.failureRun),
          recordedFailureCount: item.failureRun.recordedFailureCount,
          recordsTruncated: item.failureRun.recordsTruncated,
        });
      }
      entries.push({
        kind: 'notice',
        id: item.id,
        message: item.message,
        ...(item.failureRun ? { failureRun: item.failureRun } : {}),
      });
    }
  }

  const oldestItem = items.length > 0 ? { id: items[0].id, startSeq: items[0].startSeq } : null;
  return { entries, oldestItem, failureRunsByAnchor };
}
