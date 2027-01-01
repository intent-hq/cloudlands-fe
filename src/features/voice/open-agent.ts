import { m } from '$shared/paraglide/messages.js';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { selectChiefActiveAgentId } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import { store } from '$store/renderer/store';
import type { AssistantVoiceContext } from './assistant-voice-context';

/** The Assistant chat on screen, which the view does not report as a workspace agent. */
export function openAssistantChat(): AssistantVoiceContext | null {
  const view = document.querySelector('[data-assistant-panels]');
  if (!view?.getClientRects().length || view.closest('[inert], [aria-hidden="true"]')) return null;
  const agentId = selectChiefActiveAgentId.select(store.state);
  if (!agentId) return null;
  const name = selectAgentSession.select(store.state, agentId)?.name;
  return {
    connectionId: '',
    workspaceId: CHIEF_WORKSPACE_ID,
    agentId,
    label: [m.layout_chiefCard_title(), name].filter(Boolean).join(' · '),
  };
}

export function agentName(agentId: string): string | undefined {
  return selectAgentSession.select(store.state, agentId)?.name;
}
