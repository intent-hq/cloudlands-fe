<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { ClosingAnswerCase } from './closing-answers.preview-fixtures';
  interface Props {
    kind?: ClosingAnswerCase;
    width?: number;
    height?: number;
    /** Open the updates row to show the triggers that stay folded. */
    updatesOpen?: boolean;
  }
  export const preview = definePreview<Props>({
    id: 'closing-answers',
    title: 'Closing answers below updates',
    defaultState: 'closing',
    states: {
      closing: { props: { kind: 'closing' } },
      'closing-open': { props: { kind: 'closing', updatesOpen: true } },
      'no-change': { props: { kind: 'no-change' } },
      'no-change-open': { props: { kind: 'no-change', updatesOpen: true } },
      image: { props: { kind: 'image', height: 1100 } },
      question: { props: { kind: 'question' } },
      bookkeeping: { props: { kind: 'bookkeeping' } },
      streaming: { props: { kind: 'streaming' } },
      narrow: { props: { kind: 'no-change', width: 320 } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import ChatPanelOperationalGeometryHost from './__tests__/ChatPanelOperationalGeometryHost.svelte';
  import { createClosingAnswerHistory } from './closing-answers.preview-fixtures';

  let { kind = 'closing', width, height = 820, updatesOpen = false }: Props = $props();
  let previewWidth = $state(560);
  const history = $derived(createClosingAnswerHistory(kind));
  const previousGetQueue = appClient.agents.getQueue;
  appClient.agents.getQueue = async (agentId, workspaceId) =>
    agentId === 'chat-panel-operational-agent'
      ? selectAgentQueueMessages.select(store.state, agentId, workspaceId)
      : previousGetQueue.call(appClient.agents, agentId, workspaceId);
  onDestroy(() => {
    appClient.agents.getQueue = previousGetQueue;
  });

  function openUpdates(node: HTMLElement) {
    if (!updatesOpen) return;
    const open = () => {
      const toggle = node.querySelector<HTMLButtonElement>(
        '[data-testid="request-background-more-toggle"]',
      );
      if (!toggle) return false;
      if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
      return true;
    };
    if (open()) return;
    const observer = new MutationObserver(() => {
      if (open()) observer.disconnect();
    });
    observer.observe(node, { childList: true, subtree: true });
    return { destroy: () => observer.disconnect() };
  }
</script>

<div use:openUpdates bind:clientWidth={previewWidth} class="w-full min-w-0 max-w-full">
  <ChatPanelOperationalGeometryHost
    width={width ?? previewWidth}
    {height}
    transcriptReady
    initializeStore={false}
    fullTranscript={false}
    liveMessages={history}
    liveStreaming={kind === 'streaming'}
    cardSeamMessages={history}
    queueMessages={[]}
  />
</div>
