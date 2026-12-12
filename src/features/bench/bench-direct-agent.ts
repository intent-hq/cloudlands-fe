import type { AgentSession } from '$shared/types';
import { classifyAgentScope } from '$shared/utils/agent-scope';
import { isWorkingAgent } from '$store/renderer/slices/workspace-agents/latest-active-agent';

export function isBenchDirectAgent(agent: AgentSession): boolean {
  return isWorkingAgent(agent) && classifyAgentScope(agent) === 'topLevel';
}
