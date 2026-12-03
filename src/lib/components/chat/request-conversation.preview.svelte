<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { RequestConversationPreviewState } from './request-conversation.preview-fixtures';
  interface Props {
    scenario?: RequestConversationPreviewState;
    expanded?: boolean;
    width?: number;
    height?: number;
    theme?: 'light' | 'dark';
  }
  export const preview = definePreview<Props>({
    id: 'request-conversation',
    title: 'Request conversation',
    defaultState: 'default',
    states: {
      default: { props: { height: 620 } },
      'background-open': { props: { expanded: true, height: 700 } },
      'waiting-on-you': { props: { scenario: 'waiting-on-you', expanded: true, height: 740 } },
      done: { props: { scenario: 'done', height: 680 } },
      'late-update': { props: { scenario: 'late-update', height: 640 } },
      absorbed: { props: { scenario: 'absorbed', height: 600 } },
      'narrow-dark': {
        props: { scenario: 'waiting-on-you', width: 320, height: 720, theme: 'dark' },
      },
    },
  });
</script>

<script lang="ts">
  import RequestConversationHost from './__tests__/RequestConversationHost.svelte';
  import { createRequestConversationPreview } from './request-conversation.preview-fixtures';
  let { scenario = 'default', expanded = false, ...props }: Props = $props();
  const presentation = $derived(createRequestConversationPreview(scenario));
</script>

<RequestConversationHost
  {presentation}
  initializeStore={false}
  expandedGroups={expanded ? ['quiet-review'] : []}
  {...props}
/>
