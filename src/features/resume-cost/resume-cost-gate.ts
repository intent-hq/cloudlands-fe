/**
 * One-time read of the resume prompt rule for a user send (composer or HUD
 * dock). Automated sends never call this. `session` overrides the stored row,
 * e.g. the dock's fresh `agent.get`.
 */
import type { AgentSession } from '$shared/types';
import type { StoreState } from '$store/renderer/types';
import { selectAgentIsResponding } from '$store/renderer/slices/agent-session/agent-session-selectors';
import {
  selectAgentCompactSupported,
  selectAgentHandOffSupported,
} from '$store/renderer/slices/principal/principal-selectors';
import { selectHidesAgentCreationActions } from '$store/renderer/slices/workspace/workspace-selectors';
import {
  selectResumePromptEnabled,
  selectResumePromptThresholdTokens,
} from './resume-cost-selectors';
import type { ResumePromptInfo } from './resume-cost-types';
import { resumePromptFor } from './utils/resume-prompt';

export function resumePromptForSend(
  state: StoreState,
  agentId: string,
  options: { session?: AgentSession | null; now?: number } = {},
): ResumePromptInfo | null {
  const session = options.session ?? state.agentSessions?.byAgentId[agentId] ?? null;
  return resumePromptFor({
    session: session ? { ...session, id: agentId } : null,
    compactSupported: selectAgentCompactSupported.select(state),
    // agent.handOff needs agent-creation rights (owner or guest Manager).
    handOffSupported:
      selectAgentHandOffSupported.select(state) &&
      !!session &&
      !selectHidesAgentCreationActions.select(state, session.workspaceId),
    enabled: selectResumePromptEnabled.select(state),
    thresholdTokens: selectResumePromptThresholdTokens.select(state),
    responding: selectAgentIsResponding.select(state, agentId),
    now: options.now ?? Date.now(),
  });
}
