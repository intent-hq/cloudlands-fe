<script lang="ts">
  import { AssistantVoice } from '$features/desktop-views/sdk/assistant';
  import { validVoiceTarget } from './bench-voice-target';
  import { m } from '$shared/paraglide/messages.js';
  import { CHIEF_WORKSPACE_ID } from '$features/desktop-views/sdk/contracts';
  import { formatConnectionLabel } from '$features/desktop-views/sdk/platform';
  import {
    selectAgentSession,
    store,
    selectActiveTab,
    selectFocusedPanelId,
    selectPanels,
    selectPrincipalActionContext,
    selectWorkspaceById,
    selectCurrentConnection,
    selectCurrentConnectionId,
    selectChiefActiveAgentId,
    selectChiefThreads,
    sendMessage,
    selectHasResolvableProvider,
  } from '$features/desktop-views/sdk/state';
  import { type AssistantVoiceContext } from '$features/desktop-views/sdk/ui';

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
    const machine = host?.isLocal ? m.bench_local() : host && formatConnectionLabel(host);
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
    const { workspaceId: id, panelId, agentId } = context;
    if (!id || context.connectionId !== connection) return false;
    return validVoiceTarget(
      context,
      selectWorkspaceById.select(store.state, id)?.status,
      selectAgentSession.select(store.state, agentId),
      panelId ? selectPanels.select(store.state, id)[panelId]?.tabs : undefined,
    );
  }
  async function send(text: string, context: AssistantVoiceContext | null) {
    if (!valid(context)) throw new Error('Assistant context changed');
    // Reject a stale destination before navigating away from the source chat.
    if (target && currentThread() !== target) throw new Error('Assistant thread changed');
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
