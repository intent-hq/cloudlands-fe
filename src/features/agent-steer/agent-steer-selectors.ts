import { selectAgentIsResponding } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { selectAgentSteerSupported } from '$store/renderer/slices/principal/principal-selectors';
import {
  selectSteerByDefault,
  selectForceSendSteers,
} from '$store/renderer/slices/user-preferences/user-preferences-selectors';
import { store } from '$store/renderer/store';

/**
 * The agent can take a steer now (PROTOCOL `methods/agents.md` "Steering a
 * running turn"): the daemon advertises `agentSteer: 1`, the agent is busy,
 * and its live session is `steerable`. Steer actions show only while true.
 */
export const selectAgentCanSteer = store.createSelector(
  (state, agentId: string): boolean =>
    selectAgentSteerSupported.select(state) &&
    state.agentSessions?.byAgentId[agentId]?.steerable === true &&
    selectAgentIsResponding.select(state, agentId),
);

export const selectSteerByDefaultAgent = store.createSelector(
  (state, agentId: string): boolean =>
    selectSteerByDefault.select(state) && selectAgentCanSteer.select(state, agentId),
);

/**
 * ⌘Enter (`chat.force-send`) steers this agent: the "⌘Enter steers a running
 * agent" setting is on and the agent can take a steer. Otherwise it interrupts.
 */
export const selectForceSendSteersAgent = store.createSelector(
  (state, agentId: string): boolean =>
    selectForceSendSteers.select(state) && selectAgentCanSteer.select(state, agentId),
);
