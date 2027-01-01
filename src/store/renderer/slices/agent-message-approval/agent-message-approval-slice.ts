/**
 * Whether an Assistant can send messages to agents without an approval card.
 * One choice for every machine, made in the Assistant chat menu.
 */
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';

export const AUTO_APPROVE_AGENT_MESSAGES_KEY = 'intent:auto-approve-agent-messages';

export interface AgentMessageApprovalState {
  enabled: boolean;
}

const initialState: AgentMessageApprovalState = { enabled: false };

export const setAutoApproveAgentMessages = createAction<[enabled: boolean]>(
  'agentMessageApproval/set',
);

export const agentMessageApprovalReducer = createReducer<AgentMessageApprovalState>(initialState);
agentMessageApprovalReducer.with(setAutoApproveAgentMessages, (_state, { payload: [enabled] }) => ({
  enabled,
}));
