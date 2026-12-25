import { createChannelFromSelector } from '@themislib/themis/saga';
import { fork, take, type SagaGenerator } from 'typed-redux-saga';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { resolveRpcProposal } from '$lib/components/chat/proposals/proposal-action-handlers';
import {
  sharedPreferenceSaga,
  type SharedPreferenceSagaOptions,
} from '../../../utils/shared-preference-saga';
import {
  selectApprovableAgentMessages,
  selectAutoApproveAgentMessages,
} from '../agent-message-approval-selectors';
import {
  AUTO_APPROVE_AGENT_MESSAGES_KEY,
  setAutoApproveAgentMessages,
} from '../agent-message-approval-slice';

const preference: SharedPreferenceSagaOptions<boolean> = {
  key: AUTO_APPROVE_AGENT_MESSAGES_KEY,
  scope: 'app',
  parse: (stored) => (typeof stored === 'boolean' ? stored : undefined),
  hydrate: (enabled) => setAutoApproveAgentMessages(enabled ?? false),
  persistOn: setAutoApproveAgentMessages,
  select: selectAutoApproveAgentMessages.effect,
};

/** Approves each card once. After a failure the card stays, for the user to approve. */
function* approveAgentMessages(): SagaGenerator<void> {
  const channel = yield* createChannelFromSelector(selectApprovableAgentMessages);
  const handled = new Set<string>();
  try {
    while (true) {
      const { payload } = yield* take(channel);
      for (const { agentId, proposalId } of payload) {
        if (handled.has(proposalId)) continue;
        handled.add(proposalId);
        yield* fork(() => resolveRpcProposal(agentId, CHIEF_WORKSPACE_ID, proposalId, 'approve'));
      }
    }
  } finally {
    channel.close();
  }
}

export function* agentMessageApprovalSaga(): SagaGenerator<void> {
  yield* sharedPreferenceSaga(preference);
  yield* fork(approveAgentMessages);
}
