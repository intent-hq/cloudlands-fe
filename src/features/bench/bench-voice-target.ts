import { isWorkingAgent } from '$store/renderer/slices/workspace-agents/latest-active-agent';
import { WorkspaceStatus, type AgentSession } from '$shared/types';
import type { AssistantVoiceContext } from '$features/voice/assistant-voice-context';

export function validVoiceTarget(
  context: AssistantVoiceContext,
  status: WorkspaceStatus | undefined,
  agent: Pick<AgentSession, 'workspaceId' | 'retiredAt' | 'pendingDeleteAt' | 'status'> | undefined,
  tabs: readonly { id: string; agentId?: string }[] | undefined,
): boolean {
  if (!context.workspaceId || status !== WorkspaceStatus.Active) return false;
  if (
    context.agentId &&
    (!agent || !isWorkingAgent(agent) || agent.workspaceId !== context.workspaceId)
  )
    return false;
  if (!context.tabId) return !context.agentId;
  return Boolean(
    context.panelId &&
    tabs?.some((tab) => tab.id === context.tabId && tab.agentId === context.agentId),
  );
}
