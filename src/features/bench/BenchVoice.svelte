<script lang="ts">
  import { WorkspaceStatus } from '$shared/types';
  import AssistantVoice from '$features/voice/components/AssistantVoice.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { formatConnectionLabel } from '$lib/utils/connection-label';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import type { AssistantVoiceContext } from '$features/voice/assistant-voice-context';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { store } from '$store/renderer/store';
  import {
    selectActiveTab,
    selectFocusedPanelId,
    selectPanels,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectCurrentConnection,
    selectCurrentConnectionId,
  } from '$store/renderer/slices/connections/connections-selectors';
  import {
    selectChiefActiveAgentId,
    selectChiefThreads,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { sendMessage } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { selectHasResolvableProvider } from '$store/renderer/slices/model/model-selectors';

  let {
    workspaceId,
    onAssistant,
    shortcutOnly = false,
  }: { workspaceId: string; onAssistant: () => void; shortcutOnly?: boolean } = $props();
  const provider = selectHasResolvableProvider();
  let identity: string | null = null;
  let target: string | undefined;
  let connection: string | null = null;
  function currentThread() {
    const threads = selectChiefThreads.select(store.state);
    const selected = selectChiefActiveAgentId.select(store.state);
    return (
      threads.find((t) => t.agentId === selected) ??
      threads.find((t) => t.isActive) ??
      threads.find((t) => t.messageCount > 0) ??
      threads[0]
    )?.agentId;
  }
  function captureContext(): AssistantVoiceContext | null {
    identity = selectPrincipalActionContext.select(store.state);
    target = currentThread();
    connection = selectCurrentConnectionId.select(store.state);
    return currentContext();
  }
  function currentContext(): AssistantVoiceContext | null {
    if (!workspaceId || !valid(null)) return null;
    const workspace = selectWorkspaceById.select(store.state, workspaceId);
    if (!workspace) return null;
    const tab = selectActiveTab.select(store.state, workspaceId);
    const host = selectCurrentConnection.select(store.state);
    const machine = host?.isLocal
      ? m.layout_daemonStatus_localConnection_label()
      : host && formatConnectionLabel(host);
    const agent = tab?.agentId ? selectAgentSession.select(store.state, tab.agentId) : undefined;
    return {
      connectionId: selectCurrentConnectionId.select(store.state),
      workspaceId,
      panelId: selectFocusedPanelId.select(store.state, workspaceId) ?? undefined,
      tabId: tab?.id,
      agentId: tab?.agentId,
      label: [machine, workspace.title, agent?.name || tab?.type].filter(Boolean).join(' · '),
    };
  }
  function valid(context: AssistantVoiceContext | null) {
    if (
      !identity ||
      identity !== selectPrincipalActionContext.select(store.state) ||
      connection !== selectCurrentConnectionId.select(store.state)
    )
      return false;
    if (!context) return true;
    const { workspaceId: id, panelId, tabId } = context;
    if (
      !id ||
      context.connectionId !== selectCurrentConnectionId.select(store.state) ||
      selectWorkspaceById.select(store.state, id)?.status !== WorkspaceStatus.Active ||
      (context.agentId && selectAgentSession.select(store.state, context.agentId)?.retiredAt)
    )
      return false;
    return (
      !tabId ||
      Boolean(
        panelId &&
        selectPanels
          .select(store.state, id)
          [panelId]?.tabs.some((tab) => tab.id === tabId && tab.agentId === context.agentId),
      )
    );
  }
  async function send(text: string, context: AssistantVoiceContext | null) {
    if (!valid(context)) throw new Error('Assistant context changed');
    onAssistant();
    for (let i = 0; i < 50 && !currentThread() && valid(context); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const thread = currentThread();
    if (!thread || (target && target !== thread) || !valid(context))
      throw new Error('Assistant unavailable');
    const request = context
      ? text + '\n\nIntent context: ' + JSON.stringify({ ...context, label: undefined })
      : text;
    store.dispatch(
      sendMessage(thread, { wsId: CHIEF_WORKSPACE_ID, text: request, agentName: 'Assistant' }),
    );
  }
</script>

<AssistantVoice
  {shortcutOnly}
  {captureContext}
  currentContext={workspaceId ? currentContext : undefined}
  validateContext={async (context) => valid(context)}
  {send}
  available={$provider}
/>
