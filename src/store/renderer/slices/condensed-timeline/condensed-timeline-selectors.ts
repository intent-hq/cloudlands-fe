import { store } from '../../store';
import { emptyCondensedTimelineAgentState } from './condensed-timeline-slice';
import type { CondensedTimelineAgentState } from './condensed-timeline-types';

export const selectCondensedTimelineAgentState = store.createSelector(
  (state, agentId: string): CondensedTimelineAgentState =>
    state.condensedTimeline?.byAgentId[agentId] ?? emptyCondensedTimelineAgentState,
);
