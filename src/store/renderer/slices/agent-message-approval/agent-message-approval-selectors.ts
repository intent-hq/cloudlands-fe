import type { PendingProposalRef } from '$shared/types';
import {
  refCardProposal,
  selectEffectivelyPendingProposalRefs,
} from '$lib/components/chat/proposals/pending-proposal-recovery';
import { store } from '../../store';
import { selectAgentMessageById } from '../agent-session/agent-session-selectors';
import { selectChiefThreads } from '../sidebar-nav/sidebar-nav-selectors';
import { isAgentMessageProposal } from './utils/agent-message-proposal';

/** An older card was left waiting on purpose, or belongs to a request the user forgot. */
const RECENT_MS = 10 * 60_000;

export interface ApprovableAgentMessage extends PendingProposalRef {
  agentId: string;
}

const NONE: ApprovableAgentMessage[] = [];

export const selectAutoApproveAgentMessages = store.createSelector(
  (state): boolean => state.agentMessageApproval?.enabled === true,
);

/** Waiting Assistant cards that only send messages to agents. */
export const selectApprovableAgentMessages = store.createSelector(
  (state): ApprovableAgentMessage[] => {
    if (!selectAutoApproveAgentMessages.select(state)) return NONE;
    const oldest = Date.now() - RECENT_MS;
    const approvable = selectChiefThreads.select(state).flatMap(({ agentId }) =>
      selectEffectivelyPendingProposalRefs(state, agentId)
        .filter((ref) => {
          const message = selectAgentMessageById.select(state, agentId, ref.messageId);
          return (
            !!message &&
            new Date(message.timestamp).getTime() >= oldest &&
            isAgentMessageProposal(refCardProposal(state, agentId, ref))
          );
        })
        .map((ref) => ({ ...ref, agentId })),
    );
    return approvable.length > 0 ? approvable : NONE;
  },
);
