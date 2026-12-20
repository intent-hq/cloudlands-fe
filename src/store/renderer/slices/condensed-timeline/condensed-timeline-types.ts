import type { Collection } from '@themislib/themis/utils/collections/collection-utils';
import type { AgentMessage } from '$shared/types';
import type {
  CondensedSeekTarget,
  CondensedTimelineItem,
  CondensedUpdateHeader,
} from '$shared/types/condensed-timeline';

export const MAX_EXPANDED_CONDENSED_GROUPS = 64;
export const MAX_HYDRATED_CONDENSED_RANGES = 128;

export function condensedRangeKey(startSeq: number, endSeq: number): string {
  return `${startSeq}:${endSeq}`;
}

export interface CondensedGroupHeadersEntry {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  sections: Collection<CondensedUpdateHeader, 'id'>;
  totalSections: number;
  nextToken: string | null;
  includeBookkeeping: boolean;
  error?: string;
  seq: number;
}

export interface CondensedGroupMessagesEntry {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  messages: Collection<AgentMessage, 'id'>;
  nextToken: string | null;
  truncated: boolean;
  error?: string;
  seq: number;
}

export interface CondensedTimelineAgentState {
  active: boolean;
  classifierVersion: number;
  items: Collection<CondensedTimelineItem, 'id'>;
  totalMessages: number;
  hasOlder: boolean;
  nextToken: string | null;
  prevToken: string | null;
  turnInFlight: boolean;
  fetchingOlder: boolean;
  fetchingNewer: boolean;
  fetchingSeek: boolean;
  activeSeekId: string | null;
  olderBlocked: boolean;
  newerBlocked: boolean;
  discardEpoch: number;
  seekTarget: CondensedSeekTarget | null;
  groupsByKey: Record<string, CondensedGroupHeadersEntry>;
  messagesByRangeKey: Record<string, CondensedGroupMessagesEntry>;
}

export interface CondensedTimelineState {
  byAgentId: Record<string, CondensedTimelineAgentState>;
}
