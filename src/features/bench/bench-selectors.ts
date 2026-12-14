import { isBenchDirectAgent } from './bench-direct-agent';
import { WorkspaceStatus } from '$shared/types';
import { store } from '$store/renderer/store';
import { selectPinnedWorkspaceIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import {
  selectAgentsLoaded,
  selectForegroundWorkspaceAgents,
} from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import { selectWorkspaceItems } from '$store/renderer/slices/workspace/workspace-selectors';
import { compareBenchRows } from './bench-order';
import { benchRepository } from '$shared/types/bench';
import { isAutomatedChatMessage } from '$lib/utils/previous-user-message';

export const selectBenchRows = store.createSelector((state) => {
  const pinned = new Set(selectPinnedWorkspaceIds.select(state));
  const principalId = state.principal.snapshot?.principal.id;
  const workspaces = selectWorkspaceItems
    .select(state)
    .filter((workspace) => workspace.status === WorkspaceStatus.Active);
  return workspaces
    .map((workspace) => {
      const { id, title, attention, label } = workspace;
      const agents = selectForegroundWorkspaceAgents.select(state, id).filter(isBenchDirectAgent);
      const unread = agents
        .filter((agent) => agent.hasUnread)
        .map((agent) => ({ id: agent.id, name: agent.name }));
      let sent = state.hud.dockConversationAtByWorkspaceId[id] ?? 0;
      for (const agent of agents) {
        const last = agent.messages.findLast((message) => {
          const author = message.metadata?.fromPrincipalId;
          return (
            message.role === 'user' &&
            (!principalId || !author || author === principalId) &&
            !isAutomatedChatMessage(message)
          );
        });
        if (last) sent = Math.max(sent, new Date(last.timestamp).getTime() || 0);
      }
      return {
        id,
        title,
        label: label ?? null,
        repository: benchRepository(workspace),
        directAgents: agents.map(({ id, name }) => ({ id, name })),
        agents: agents.map((agent) => agent.name),
        status: workspace,
        pinned: pinned.has(id),
        unread,
        sent,
        created: Date.parse(workspace.createdAt) || 0,
        waiting:
          unread.length > 0 ||
          (attention === 'unread' &&
            (!selectAgentsLoaded.select(state, id) || !agents.some((agent) => agent.lastMessageId))),
      };
    })
    .sort(compareBenchRows);
});
