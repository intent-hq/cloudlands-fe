import { openAssistantAgentFromEvent } from '$lib/utils/assistant-agent-link';
import type { AgentMessageAttribution } from '$lib/utils/agent-message-attribution';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { store as appStore } from '$store/renderer/store';
import { handleLink } from '$features/navigation/link-handler';
import type { WorkspaceId } from '$shared/types';

/**
 * Open the agent that sent a message: a Chief sender through its exact source link,
 * any other agent in a tab (beside the current panel with Cmd/Ctrl).
 */
export async function openMessageSender(
  event: MouseEvent,
  attribution: AgentMessageAttribution,
  workspaceId: WorkspaceId | undefined,
): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  if (attribution.kind === 'chief') {
    if (attribution.sourceUrl) await handleLink(attribution.sourceUrl, { workspaceId, event });
    return;
  }
  if (!workspaceId) return;
  if (openAssistantAgentFromEvent(event, workspaceId, attribution.fromAgentId)) return;
  const panel = (event.currentTarget as HTMLElement | null)?.closest('[data-panel-id]');
  appStore.dispatch(
    openAgentTabRequested(workspaceId, {
      agentId: attribution.fromAgentId,
      sourcePanelId: panel?.getAttribute('data-panel-id') ?? undefined,
      openInAdjacentPanel: event.metaKey || event.ctrlKey,
    }),
  );
}
