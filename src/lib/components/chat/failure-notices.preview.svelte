<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  interface Props {
    /** Main's full transcript: the setting-off view. */
    raw?: boolean;
    quota?: boolean;
    /** Scroll this far down. */
    scrolledDown?: number;
    height?: number;
  }
  export const preview = definePreview<Props>({
    id: 'failure-notices',
    title: 'Failure and system notices',
    defaultState: 'condensed',
    states: {
      condensed: { props: {} },
      quota: { props: { quota: true, height: 320 } },
      'condensed-lower': { props: { scrolledDown: 100_000 } },
      full: { props: { raw: true } },
      'full-lower': { props: { raw: true, scrolledDown: 100_000 } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import { providerModelsLoaded } from '$store/renderer/slices/provider-models/provider-models-slice';
  import ChatPanelOperationalGeometryHost from './__tests__/ChatPanelOperationalGeometryHost.svelte';
  import { createFailureNoticeHistory } from './failure-notices.preview-fixtures';

  let { raw = false, quota = false, scrolledDown, height = 1400 }: Props = $props();
  const timestamp = new Date(catalogNow()).toISOString();
  let previewWidth = $state(560);
  const previousGetQueue = appClient.agents.getQueue;
  appClient.agents.getQueue = async (agentId, workspaceId) =>
    agentId === 'chat-panel-operational-agent'
      ? selectAgentQueueMessages.select(store.state, agentId, workspaceId)
      : previousGetQueue.call(appClient.agents, agentId, workspaceId);
  // The model-switch notice names models from the provider catalogs.
  for (const [providerId, models] of [
    ['claude-code', [{ value: 'opus', label: 'Opus 5.5' }]],
    ['codex', [{ value: 'gpt-6.1-sol', label: '6.1 Sol' }]],
  ] as const) {
    store.dispatch(
      providerModelsLoaded(
        providerId,
        { models: [...models] },
        store.state.providerModels.clearEpoch,
      ),
    );
  }
  onDestroy(() => {
    appClient.agents.getQueue = previousGetQueue;
  });

  function settleScroll(node: HTMLElement) {
    if (scrolledDown === undefined) return;
    let frames = 0;
    let handle = requestAnimationFrame(function settle() {
      const viewport = node.querySelector<HTMLElement>(
        '[data-testid="chat-transcript-scroll-viewport"]',
      );
      if (viewport && viewport.scrollHeight > viewport.clientHeight) {
        viewport.scrollTop = scrolledDown ?? 0;
        frames++;
      }
      if (frames < 60) handle = requestAnimationFrame(settle);
    });
    return { destroy: () => cancelAnimationFrame(handle) };
  }
</script>

<div use:settleScroll bind:clientWidth={previewWidth} class="w-full min-w-0 max-w-full">
  <ChatPanelOperationalGeometryHost
    initializeStore={false}
    width={previewWidth}
    {height}
    transcriptReady
    fullTranscript={raw}
    cardSeamMessages={quota
      ? [
          {
            id: 'quota-warning',
            role: 'assistant',
            seq: 1,
            timestamp,
            contentBlocks: [
              {
                type: 'text',
                text: '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h38m33s.',
              },
            ],
          },
        ]
      : createFailureNoticeHistory()}
    queueMessages={[]}
  />
</div>
