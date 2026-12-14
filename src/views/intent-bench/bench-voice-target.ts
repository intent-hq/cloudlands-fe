import { isWorkingAgent } from '$features/desktop-views/sdk/state';
import { WorkspaceStatus, type AgentSession } from '$features/desktop-views/sdk/contracts';
import { type AssistantVoiceContext } from '$features/desktop-views/sdk/ui';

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
