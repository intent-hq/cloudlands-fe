/**
 * Selectors for the unread-tracking Redux slice.
 */

import { store } from '../../store';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import type { DividerSession } from './unread-tracking-types';

export type DividerBoundaryStateSnapshot = {
  chiefCardVisible: boolean;
  chiefSessionAgentIds: string[];
  dividerSessionAgentIds: string[];
  openAgentTabIds: string[];
};

export type DividerBoundarySnapshot = DividerBoundaryStateSnapshot & {
  activeWorkspaceId: string | null;
};

/**
 * The latched "New messages" divider viewing session for an agent, or `null`
 * when no viewing session has started yet. A non-null `{ anchorId: null }`
 * means the session started with no divider (none may appear this session).
 */
export const selectDividerSession = store.createSelector<[agentId: string], DividerSession | null>(
  (state, agentId) => {
    return state.unreadTracking.dividerSessionByAgentId[agentId] ?? null;
  },
);

/** Seen-marker id recorded when leaving a live-streaming tail; suppresses the divider on return when matched. */
export const selectWatchedStreamingTail = store.createSelector<[agentId: string], string | null>(
  (state, agentId) => {
    return state?.unreadTracking?.watchedStreamingTailByAgentId?.[agentId] ?? null;
  },
);
/** Agent currently viewed by the chat area, or null when no chat is active. */
export const selectCurrentlyViewedAgentId = store.createSelector(
  (state): string | null => state.unreadTracking.currentlyViewedAgentId,
);

let cachedDividerBoundarySnapshot: {
  panelLayouts: unknown;
  dividerSessions: unknown;
  chiefAgentIds: unknown;
  panelItem: unknown;
  result: DividerBoundaryStateSnapshot;
} | null = null;

export const selectDividerBoundaryStateSnapshot = store.createSelector(
  (state): DividerBoundaryStateSnapshot => {
    const panelLayouts = state.panelLayout.byWorkspaceId;
    const dividerSessions = state.unreadTracking.dividerSessionByAgentId;
    const chiefAgentIdsList = state.agentSessions.agentIdsByWorkspace[CHIEF_WORKSPACE_ID];
    const panelItem = state.sidebarNav.panelItem;
    if (
      cachedDividerBoundarySnapshot &&
      cachedDividerBoundarySnapshot.panelLayouts === panelLayouts &&
      cachedDividerBoundarySnapshot.dividerSessions === dividerSessions &&
      cachedDividerBoundarySnapshot.chiefAgentIds === chiefAgentIdsList &&
      cachedDividerBoundarySnapshot.panelItem === panelItem
    ) {
      return cachedDividerBoundarySnapshot.result;
    }

    const openAgentTabIds: string[] = [];
    for (const workspace of Object.values(panelLayouts)) {
      for (const panel of Object.values(workspace.panels)) {
        for (const tab of panel.tabs) {
          if (tab.type === 'agent' && tab.agentId) openAgentTabIds.push(tab.agentId);
        }
      }
    }
    const dividerSessionAgentIds = Object.keys(dividerSessions);
    const chiefAgentIds = new Set(chiefAgentIdsList ?? []);
    const result: DividerBoundaryStateSnapshot = {
      chiefCardVisible: panelItem === 'chief',
      chiefSessionAgentIds: dividerSessionAgentIds.filter((id) => chiefAgentIds.has(id)),
      dividerSessionAgentIds,
      openAgentTabIds,
    };
    cachedDividerBoundarySnapshot = {
      panelLayouts,
      dividerSessions,
      chiefAgentIds: chiefAgentIdsList,
      panelItem,
      result,
    };
    return result;
  },
);
