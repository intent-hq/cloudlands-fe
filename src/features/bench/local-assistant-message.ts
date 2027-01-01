/**
 * The local machine's side of `localAssistantMessageRequested`: show the
 * Assistant, wait for its thread and hand the text to that chat once.
 */
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import type { LocalAssistantMessage } from '$shared/types/bench';
import { m } from '$shared/paraglide/messages.js';
import { deliverChatMessage } from '$features/agent/deliver-chat-message';
import { store } from '$store/renderer/store';
import {
  selectChiefActiveAgentId,
  selectChiefThreads,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import { setChiefActiveAgentId } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { selectAgentsLoaded } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import { setActiveAgentId } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import { deliverBenchCommand } from './bench-bridge';

const POLL_MS = 100;
/** The Assistant view selects or creates its thread first; an old one is used only after this. */
const VIEW_SELECTION_MS = 3_000;

export interface LocalAssistantMessageDeps {
  /** False when a later navigation replaced the Assistant. */
  showAssistant: () => Promise<boolean>;
  /** The live thread that the Assistant view selected. */
  currentThread: () => string | null;
  /** The thread the Assistant view displays when it selected none. */
  fallbackThread: () => string | null;
  /** False when the message is known not to be sent. */
  submit: (agentId: string, text: string) => Promise<boolean>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

function liveThreads() {
  return selectAgentsLoaded.select(store.state, CHIEF_WORKSPACE_ID)
    ? selectChiefThreads.select(store.state)
    : [];
}

const liveDeps: LocalAssistantMessageDeps = {
  showAssistant: () => deliverBenchCommand({ type: 'setView', view: 'assistant' }),
  currentThread: () => {
    const selected = selectChiefActiveAgentId.select(store.state);
    return liveThreads().find((thread) => thread.agentId === selected)?.agentId ?? null;
  },
  fallbackThread: () => {
    const threads = liveThreads();
    const thread =
      threads.find((item) => item.isActive) ??
      threads.find((item) => item.messageCount > 0) ??
      threads[0];
    return thread?.agentId ?? null;
  },
  async submit(agentId, text) {
    store.dispatch(setChiefActiveAgentId(agentId));
    store.dispatch(setActiveAgentId(CHIEF_WORKSPACE_ID, agentId));
    return deliverChatMessage(agentId, {
      wsId: CHIEF_WORKSPACE_ID,
      text,
      agentName: m.layout_chiefCard_title(),
    });
  },
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export async function deliverLocalAssistantMessage(
  { text, deadline }: Pick<LocalAssistantMessage, 'text' | 'deadline'>,
  deps: LocalAssistantMessageDeps = liveDeps,
): Promise<boolean> {
  if (!(await deps.showAssistant())) return false;
  const shownAt = deps.now();
  while (deps.now() < deadline) {
    const thread =
      deps.currentThread() ??
      (deps.now() - shownAt >= VIEW_SELECTION_MS ? deps.fallbackThread() : null);
    if (thread) return deps.submit(thread, text);
    await deps.sleep(POLL_MS);
  }
  return false;
}
