<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  interface Props {
    /** Main's full transcript: the setting-off view. */
    raw?: boolean;
    /** The first request carries only images. */
    imageOnly?: boolean;
    /** Scroll this far down so the first request pins. */
    scrolledDown?: number;
    /** Scroll to this content. */
    focus?: 'visual' | 'diagram' | 'videos';
    height?: number;
  }
  export const preview = definePreview<Props>({
    id: 'rich-content-width',
    title: 'Rich content at chat width',
    defaultState: 'visual',
    states: {
      visual: { props: { focus: 'visual' } },
      'visual-full': { props: { raw: true, focus: 'visual' } },
      diagram: { props: { focus: 'diagram' } },
      'diagram-full': { props: { raw: true, focus: 'diagram' } },
      videos: { props: { focus: 'videos' } },
      'videos-full': { props: { raw: true, focus: 'videos' } },
      'pinned-images': { props: { imageOnly: true, scrolledDown: 360 } },
      'pinned-images-full': { props: { imageOnly: true, scrolledDown: 360, raw: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import { inlineVisualLoadSettled } from '$store/renderer/slices/inline-visuals/inline-visuals-slice';
  import { emptyInlineVisualRecord } from '$features/inline-html/inline-visual-types';
  import ChatPanelOperationalGeometryHost from './__tests__/ChatPanelOperationalGeometryHost.svelte';
  import { createRichContentHistory } from './rich-content-width.preview-fixtures';

  let { raw = false, imageOnly = false, scrolledDown, focus, height = 760 }: Props = $props();
  let previewWidth = $state(560);
  const previousGetQueue = appClient.agents.getQueue;
  appClient.agents.getQueue = async (agentId, workspaceId) =>
    agentId === 'chat-panel-operational-agent'
      ? selectAgentQueueMessages.select(store.state, agentId, workspaceId)
      : previousGetQueue.call(appClient.agents, agentId, workspaceId);
  // No daemon holds saved visual state here: each visual opens on its initial state.
  const settleVisuals = setInterval(() => {
    for (const entry of Object.values(store.state.inlineVisuals.entries.map)) {
      if (entry.status === 'loading' && !entry.loaded)
        store.dispatch(inlineVisualLoadSettled(entry.id, emptyInlineVisualRecord()));
    }
  }, 100);
  onDestroy(() => {
    appClient.agents.getQueue = previousGetQueue;
    clearInterval(settleVisuals);
  });

  function settleScroll(node: HTMLElement) {
    if (scrolledDown === undefined && !focus) return;
    let frames = 0;
    let handle = requestAnimationFrame(function settle() {
      const viewport = node.querySelector<HTMLElement>(
        '[data-testid="chat-transcript-scroll-viewport"]',
      );
      const target = focus
        ? node.querySelector<HTMLElement>(
            focus === 'visual'
              ? '[data-inline-html]'
              : focus === 'diagram'
                ? '[data-diagram-presentation]'
                : '[data-chat-video]',
          )
        : null;
      if (viewport && viewport.scrollHeight > viewport.clientHeight && (!focus || target)) {
        const top = target
          ? viewport.scrollTop +
            target.getBoundingClientRect().top -
            viewport.getBoundingClientRect().top -
            96
          : (scrolledDown ?? 0);
        if (Math.abs(viewport.scrollTop - top) > 1) {
          viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
          viewport.scrollTop = top;
        }
        frames++;
      }
      if (frames < 90) handle = requestAnimationFrame(settle);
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
    cardSeamMessages={createRichContentHistory(imageOnly)}
    queueMessages={[]}
  />
</div>
