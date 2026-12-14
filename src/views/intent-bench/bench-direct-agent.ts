import { type AgentSession, classifyAgentScope } from '$features/desktop-views/sdk/contracts';
import { isWorkingAgent } from '$features/desktop-views/sdk/state';

export function isBenchDirectAgent(agent: AgentSession): boolean {
  return isWorkingAgent(agent) && classifyAgentScope(agent) === 'topLevel';
}
