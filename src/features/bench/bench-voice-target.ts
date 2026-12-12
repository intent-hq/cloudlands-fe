import { WorkspaceStatus } from '$shared/types';
import type { AssistantVoiceContext } from '$features/voice/assistant-voice-context';

export function validVoiceTarget(
  context: AssistantVoiceContext,
  status: WorkspaceStatus | undefined,
  agent: { workspaceId: string; retiredAt?: string } | undefined,
  tabs: readonly { id: string; agentId?: string }[] | undefined,
): boolean {
  if (!context.workspaceId || status !== WorkspaceStatus.Active) return false;
  if (context.agentId && (!agent || agent.retiredAt || agent.workspaceId !== context.workspaceId))
    return false;
  if (!context.tabId) return !context.agentId;
  return Boolean(
    context.panelId &&
    tabs?.some((tab) => tab.id === context.tabId && tab.agentId === context.agentId),
  );
}
