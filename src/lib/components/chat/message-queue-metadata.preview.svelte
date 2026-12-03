<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { AgentMessage } from '$shared/types';
  import ChatMessage from './ChatMessage.svelte';

  interface Props {
    isSticky?: boolean;
    role?: 'user' | 'assistant';
    showQueueInfo?: boolean;
    text?: string;
  }

  export const preview = definePreview<Props>({
    id: 'message-queue-metadata',
    title: 'Delivered message queue metadata',
    defaultState: 'default',
    states: {
      default: { props: {} },
      pinned: { props: { isSticky: true } },
      plain: { props: { showQueueInfo: false } },
      markdown: {
        props: {
          showQueueInfo: false,
          text: 'Merge [#5041](https://github.com/intent-hq/cloudlands-fe/pull/5041).\n\nKeep **review notes** and `git status` handy.',
        },
      },
      assistant: { props: { role: 'assistant', showQueueInfo: false } },
    },
  });
</script>

<script lang="ts">
  let {
    isSticky = false,
    showQueueInfo = true,
    role = 'user',
    text = 'Review the spacing and preserve the existing keyboard shortcuts.',
  }: Props = $props();
  const message = $derived<AgentMessage>({
    id: 'synthetic-delivered-message',
    role,
    timestamp: '2026-09-16T12:01:39.000Z',
    contentBlocks: [{ type: 'text', text }],
    ...(showQueueInfo
      ? { metadata: { queueInfo: { queuedAt: '2026-09-16T12:00:00.000Z', waitedMs: 99_000 } } }
      : {}),
  });
  let previousRequests = $state(0);
  let regenerateRequests = $state(0);
</script>

<div
  data-testid="delivered-queue-preview"
  data-previous-requests={previousRequests}
  data-regenerate-requests={regenerateRequests}
>
  <ChatMessage
    {message}
    {isSticky}
    onScrollToPrevious={() => previousRequests++}
    onRegenerate={() => regenerateRequests++}
  />
</div>
