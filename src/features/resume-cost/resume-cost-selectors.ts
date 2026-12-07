import { store } from '$store/renderer/store';
import {
  RESUME_PROMPT_DEFAULT_ENABLED,
  RESUME_PROMPT_DEFAULT_THRESHOLD_TOKENS,
} from './resume-cost-types';

/** `agents.resumePromptEnabled`, the default until the settings snapshot answers (or for non-owners). */
export const selectResumePromptEnabled = store.createSelector(
  (state): boolean => state.resumeCost.promptEnabled ?? RESUME_PROMPT_DEFAULT_ENABLED,
);

/** `agents.resumePromptThresholdTokens`, the default until the settings snapshot answers. */
export const selectResumePromptThresholdTokens = store.createSelector(
  (state): number =>
    state.resumeCost.promptThresholdTokens ?? RESUME_PROMPT_DEFAULT_THRESHOLD_TOKENS,
);

/** The HUD dock's held send and what its resume prompt shows; `null` when closed. */
export const selectDockResumePrompt = store.createSelector((state) => state.resumeCost.dockPrompt);

/** The stored row for one agent, as the hand-off kickoff reads it before `agent.get`. */
export const selectResumeCostStoredSession = store.createSelector(
  (state, agentId: string) => state.agentSessions?.byAgentId[agentId],
);

/** Every stored row, to name the agents the old agent watches. */
export const selectResumeCostStoredSessions = store.createSelector(
  (state) => state.agentSessions?.byAgentId ?? {},
);
