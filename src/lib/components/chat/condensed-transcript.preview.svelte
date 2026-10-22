<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  interface Props {
    live?: boolean;
    phase?: 'opening' | 'next' | 'complete';
    raw?: boolean;
    width?: number;
    theme?: 'light' | 'dark';
    events?: boolean;
  }
  export const preview = definePreview<Props>({
    id: 'condensed-transcript',
    title: 'Condensed transcript',
    defaultState: 'completed',
    states: {
      completed: { props: {} },
      live: { props: { live: true } },
      'next-step': { props: { live: true, phase: 'next' } },
      'full-transcript': { props: { raw: true } },
      'narrow-dark': { props: { width: 300, theme: 'dark' } },
      events: { props: { events: true } },
      'events-expanded': { props: { events: true, raw: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import CondensedTranscriptHost from './__tests__/CondensedTranscriptHost.svelte';
  import ChatPanelOperationalGeometryHost from './__tests__/ChatPanelOperationalGeometryHost.svelte';
  import {
    condensedEventHistory,
    condensedEventQueue,
  } from './condensed-transcript.preview-fixtures';
  let { events = false, ...props }: Props = $props();
  const previousGetQueue = appClient.agents.getQueue;
  appClient.agents.getQueue = async (agentId, workspaceId) =>
    agentId === 'chat-panel-operational-agent'
      ? selectAgentQueueMessages.select(store.state, agentId, workspaceId)
      : previousGetQueue.call(appClient.agents, agentId, workspaceId);
  onDestroy(() => {
    appClient.agents.getQueue = previousGetQueue;
  });
</script>

{#if events}
  <ChatPanelOperationalGeometryHost
    width={props.width ?? 560}
    height={740}
    transcriptReady
    initializeStore={false}
    fullTranscript={props.raw ?? false}
    cardSeamMessages={condensedEventHistory}
    queueMessages={condensedEventQueue}
  />
{:else}
  <CondensedTranscriptHost {...props} initializeStore={false} />
{/if}
