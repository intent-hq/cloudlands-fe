import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import type { AgentMessage } from '$shared/types';
import { store } from '../../store';
import { emptyCondensedTimelineAgentState } from './condensed-timeline-slice';
import type { CondensedTimelineAgentState } from './condensed-timeline-types';

export const selectCondensedTimelineAgentState = store.createSelector(
  (state, agentId: string): CondensedTimelineAgentState =>
    state.condensedTimeline?.byAgentId[agentId] ?? emptyCondensedTimelineAgentState,
);

export const selectCondensedTimelineMessageById = store.createSelector(
  (state, agentId: string, messageId: string): AgentMessage | undefined => {
    if (!agentId || !messageId) return undefined;
    const condensed = state.condensedTimeline?.byAgentId[agentId];
    if (!condensed || !condensed.active) return undefined;
    for (const itemId of condensed.items.ids) {
      const item = getItem(condensed.items, itemId);
      if (!item) continue;
      if ((item.kind === 'request' || item.kind === 'notice') && item.message.id === messageId) {
        return item.message;
      }
      if (item.kind === 'reply') {
        const match = item.messages.find((message) => message.id === messageId);
        if (match) return match;
      }
      if (item.kind === 'updates' && item.liveSection?.message.id === messageId) {
        return item.liveSection.message;
      }
    }
    for (const rangeKey in condensed.messagesByRangeKey) {
      const match = getItem(condensed.messagesByRangeKey[rangeKey].messages, messageId);
      if (match) return match;
    }
    return undefined;
  },
);
