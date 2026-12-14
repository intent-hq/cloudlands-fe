import type { AgentMessage } from './agent-message';

export type CondensedUpdateKind =
  'workspace' | 'agent' | 'chief' | 'hook' | 'pr' | 'script' | 'archive' | 'system';

export type CondensedNoticeKind =
  | 'turn-failure'
  | 'blocker-report'
  | 'discussion-request'
  | 'interruption'
  | 'model-changed'
  | 'goal-command'
  | 'context-compaction'
  | 'other';

export interface CondensedUpdateSender {
  kind: CondensedUpdateKind;
  label: string;
  agentId?: string;
}

export interface CondensedSenderSummary extends CondensedUpdateSender {
  count: number;
}

export interface CondensedUpdateHeader {
  id: string;
  inputMessageId: string;
  startSeq: number;
  endSeq: number;
  kind: CondensedUpdateKind;
  sender: CondensedUpdateSender;
  preview: string | null;
  timestamp: string;
  hasFailure: boolean;
  hasReply: boolean;
  replySurfaced: boolean;
  isBookkeeping: boolean;
  messageCount: number;
}

export interface CondensedLiveSection {
  id: string;
  inputMessageId: string;
  startSeq: number;
  endSeq: number;
  sender: CondensedUpdateSender;
  message: AgentMessage;
}

export interface CondensedOmittedRange {
  startSeq: number;
  endSeq: number;
  messageCount: number;
}

export interface CondensedWorkSummary {
  durationMs?: number;
  toolCount: number;
  thinkingCount: number;
  messageCount: number;
}

export interface CondensedFailureRecord {
  messageId: string;
  seq: number;
  reason: string;
  timestamp: string;
  echoMessageId?: string;
}

export interface CondensedFailureRun {
  recordedFailureCount: number;
  foldedEchoCount: number;
  latestReason: string;
  latestTimestamp: string;
  records: CondensedFailureRecord[];
  recordsTruncated: boolean;
}

interface CondensedRequestItem {
  kind: 'request';
  id: string;
  startSeq: number;
  endSeq: number;
  message: AgentMessage;
  fromAgent?: boolean;
}

interface CondensedReplyItem {
  kind: 'reply';
  id: string;
  startSeq: number;
  endSeq: number;
  inputMessageId?: string;
  inputSeq?: number;
  messages: AgentMessage[];
  isStreaming?: boolean;
  surfacedFrom?: string;
  surfacedReason?: 'closing' | 'standout';
  surfacedTrigger?: CondensedUpdateHeader;
  workSummary?: CondensedWorkSummary;
  omittedActivity?: CondensedOmittedRange;
  omittedMessages?: CondensedOmittedRange;
}

export interface CondensedUpdatesItem {
  kind: 'updates';
  id: string;
  startSeq: number;
  endSeq: number;
  totalSectionCount: number;
  visibleUpdateCount: number;
  failureCount: number;
  recentSenders: CondensedSenderSummary[];
  otherSenderCount: number;
  firstTimestamp: string;
  lastTimestamp: string;
  pendingInputMessageId?: string;
  surfacedSectionIds?: string[];
  surfacedTruncated?: boolean;
  singleSection?: CondensedUpdateHeader;
  liveSection?: CondensedLiveSection;
  chunked?: boolean;
}

interface CondensedNoticeItem {
  kind: 'notice';
  id: string;
  startSeq: number;
  endSeq: number;
  noticeKind: CondensedNoticeKind;
  message: AgentMessage;
  failureRun?: CondensedFailureRun;
}

export type CondensedTimelineItem =
  CondensedRequestItem | CondensedReplyItem | CondensedUpdatesItem | CondensedNoticeItem;

export interface CondensedSeekTarget {
  messageId: string;
  seq: number;
  itemId: string;
  itemKind: CondensedTimelineItem['kind'];
  sectionId?: string;
  sectionStartSeq?: number;
  sectionEndSeq?: number;
  foldedEchoOfMessageId?: string;
}

export interface CondensedTimelinePage {
  agentId: string;
  classifierVersion: number;
  items: CondensedTimelineItem[];
  totalMessages: number;
  hasOlder: boolean;
  nextToken: string | null;
  prevToken: string | null;
  turnInFlight: boolean;
  lastStreamActivityAt: string | null;
  seekTarget?: CondensedSeekTarget;
}

export interface CondensedGroupHeadersPage {
  agentId: string;
  startSeq: number;
  endSeq: number;
  sections: CondensedUpdateHeader[];
  totalSections: number;
  nextToken: string | null;
  prevToken: string | null;
}

export interface CondensedGroupMessagesPage {
  agentId: string;
  startSeq: number;
  endSeq: number;
  messages: AgentMessage[];
  nextToken: string | null;
  truncated: boolean;
}

export interface CondensedTimelineDelta {
  replaceFromSeq: number;
  items: CondensedTimelineItem[];
  hasOlder: boolean;
  nextToken: string | null;
  totalMessages: number;
  turnInFlight: boolean;
}

export interface CondensedTimelineSnapshot {
  timeline: 'condensed';
  classifierVersion: number;
  items: CondensedTimelineItem[];
  hasOlder: boolean;
  nextToken: string | null;
  totalMessages: number;
  turnInFlight: boolean;
  isResponding?: boolean;
  lastStreamActivityAt?: string | null;
  resumed?: boolean;
  replaceFromSeq?: number;
}

export interface CondensedTimelineRequestOptions {
  limit?: number;
  nextToken?: string;
  aroundMessageId?: string;
  aroundSeq?: number;
  includeInProgress?: boolean;
  workspaceId?: string;
}

export interface CondensedGroupHeadersOptions {
  limit?: number;
  nextToken?: string;
  aroundMessageId?: string;
  includeBookkeeping?: boolean;
  workspaceId?: string;
}

export interface CondensedGroupMessagesOptions {
  limit?: number;
  nextToken?: string;
  workspaceId?: string;
}

export type CondensedTimelineStreamEvent =
  | {
      kind: 'snapshot';
      classifierVersion: number;
      items: CondensedTimelineItem[];
      hasOlder: boolean;
      nextToken: string | null;
      totalMessages: number;
      turnInFlight: boolean;
      resumed?: boolean;
      replaceFromSeq?: number;
      resetsCachedHistory?: boolean;
    }
  | {
      kind: 'timeline_delta';
      classifierVersion: number;
      replaceFromSeq: number;
      items: CondensedTimelineItem[];
      hasOlder: boolean;
      nextToken: string | null;
      totalMessages: number;
      turnInFlight: boolean;
    }
  | {
      kind: 'live_delta';
      classifierVersion: number;
      items: CondensedTimelineItem[];
      updatedMessages: AgentMessage[];
      totalMessages: number;
      turnInFlight: boolean;
    };
