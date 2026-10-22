<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { ContentBlock } from '$shared/types';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { store } from '$store/renderer/store';
  import { setCollapseToolRuns } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { provideOperationalPanel } from '../operational-panel.svelte';
  import StreamingMessageContent from '../StreamingMessageContent.svelte';
  import MessageContent from '../MessageContent.svelte';

  let {
    renderer = 'streaming',
    live = false,
    phase = 'complete',
    raw = false,
    generation = 0,
    width = 620,
    theme = 'light',
    contentOverride,
    latest = true,
    initializeStore = true,
  }: {
    renderer?: 'streaming' | 'settled';
    live?: boolean;
    phase?: 'opening' | 'next' | 'complete';
    raw?: boolean;
    generation?: number;
    width?: number;
    theme?: 'light' | 'dark';
    contentOverride?: ContentBlock[];
    latest?: boolean;
    initializeStore?: boolean;
  } = $props();
  const dispose = untrack(() => initializeStore)
    ? startRootStoreLifecycle(store, { startSagas: () => [] })
    : () => {};
  onDestroy(dispose);
  store.dispatch(setCollapseToolRuns(!untrack(() => raw)));
  $effect(() => {
    const expanded = raw;
    untrack(() => store.dispatch(setCollapseToolRuns(!expanded)));
  });
  provideOperationalPanel(() => undefined);
  const startedAt = Date.now() - 2000;
  const first: ContentBlock[] = [
    { type: 'text', id: 'intro', text: 'I found the existing implementation.' },
    { type: 'tool_use', id: 'read', name: 'view', input: { path: 'src/conversation.ts' } },
    { type: 'tool_result', id: 'read-result', tool_use_id: 'read', output: 'Source loaded.' },
  ];
  const second: ContentBlock[] = [
    { type: 'text', id: 'middle', text: 'The activity and answer now have separate places.' },
    {
      type: 'tool_use',
      id: 'check',
      name: 'workspace_api',
      input: { summary: 'Check transcript behavior' },
    },
    { type: 'tool_result', id: 'check-result', tool_use_id: 'check', output: 'Behavior checked.' },
  ];
  const content: ContentBlock[] = $derived(
    contentOverride ?? [
      ...first,
      ...(!live || phase === 'next' ? second : []),
      ...(!live
        ? [{ type: 'text' as const, id: 'answer', text: 'Both changes are ready to review.' }]
        : []),
    ],
  );
</script>

<section
  class:dark={theme === 'dark'}
  class="max-w-full bg-background text-foreground"
  style:width={`${width}px`}
>
  <div class="min-w-0 p-5">
    {#key generation}
      {#if renderer === 'streaming'}
        <StreamingMessageContent
          {content}
          isStreaming={live}
          activityStartedAt={startedAt}
          activityDurationMs={live ? undefined : 4200}
          isLastConversationMessage={latest}
        />
      {:else}
        <MessageContent
          {content}
          isStreaming={live}
          activityStartedAt={startedAt}
          activityDurationMs={live ? undefined : 4200}
          isLastConversationMessage={latest}
        />
      {/if}
    {/key}
  </div>
</section>
