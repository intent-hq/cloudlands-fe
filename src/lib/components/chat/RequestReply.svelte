<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import { ListView } from '$lib/components/patterns/collection';
  import ConversationResponse from './ConversationResponse.svelte';
  import MessageContent from './MessageContent.svelte';
  import type { RequestWakePresentation } from './request-conversation';
  import { formatTime } from '$lib/i18n/format';

  let {
    replyId,
    messages,
    input,
    absorbedWakes = [],
    isStreaming = false,
    streamingStartedAt,
    workspaceId,
    reasoningAsText = false,
    agentId,
    messageContent,
    afterMessage,
    onCollapse,
    messageIndex,
    turnNumber,
    visibleMessageIds,
    updateMeta,
    activitySticky = true,
    hideTraceOnlyControl = false,
    peek = false,
    activityDetail,
    triggerContent,
  }: {
    replyId: string;
    messages: readonly AgentMessage[];
    input: AgentMessage | null;
    absorbedWakes?: readonly Extract<RequestWakePresentation, { state: 'absorbed' }>[];
    isStreaming?: boolean;
    streamingStartedAt?: number;
    workspaceId?: string;
    reasoningAsText?: boolean;
    agentId?: string;
    messageContent?: Snippet<[AgentMessage, boolean, AgentMessage | null]>;
    afterMessage?: Snippet<[string]>;
    onCollapse?: (header: HTMLElement) => void;
    messageIndex?: (messageId: string) => number;
    turnNumber?: (messageId: string) => number;
    visibleMessageIds?: ReadonlySet<string>;
    updateMeta?: Snippet<[string]>;
    activitySticky?: boolean;
    hideTraceOnlyControl?: boolean;
    /** Hold the live work to its peek, for an update row's collapsed preview. */
    peek?: boolean;
    /** Names what live work answers in its Working row (a running update's sender). */
    activityDetail?: string;
    triggerContent?: Snippet;
  } = $props();
</script>

{#snippet absorbedTrace()}
  <ListView
    interaction="passive"
    items={absorbedWakes}
    getKey={(wake) => wake.id}
    class="mb-3 space-y-2 text-muted-foreground"
  >
    {#snippet row({ item: wake })}
      <div data-request-absorbed-wake data-message-id={wake.message.id}>
        <div class="type-caption flex flex-wrap items-baseline gap-x-2">
          <span>{wake.source}</span>
          <time datetime={wake.timestamp}>{formatTime(wake.timestamp)}</time>
        </div>
        <p class="type-body">{wake.summary}</p>
      </div>
    {/snippet}
  </ListView>
{/snippet}

<div data-request-reply={replyId} class="min-w-0">
  <ConversationResponse
    {reasoningAsText}
    responseKey={replyId}
    messages={[...messages]}
    {input}
    enabled
    {activitySticky}
    {hideTraceOnlyControl}
    showLiveToolPreview={false}
    {peek}
    foldProgressText
    summaryContent={updateMeta}
    {activityDetail}
    traceContent={triggerContent ?? (absorbedWakes.length > 0 ? absorbedTrace : undefined)}
    {workspaceId}
    {isStreaming}
    streamingStartedAt={isStreaming ? streamingStartedAt : undefined}
    {onCollapse}
    liveMessageId={isStreaming ? messages.at(-1)?.id : undefined}
  >
    {#snippet children(view, sources)}
      {#each sources as message (message.id)}
        <div
          data-message-id={message.id}
          data-message-role={message.role}
          data-message-index={messageIndex?.(message.id)}
          data-turn-number={turnNumber?.(message.id)}
          data-response-answer-message={message.id === view.answerMessageId ? '' : undefined}
          hidden={!visibleMessageIds?.has(message.id) && !view.isMessageVisible(message.id)}
          class="min-w-0"
        >
          {#if messageContent && message.role !== 'tool'}
            {@render messageContent(
              message,
              !!message.isStreaming || (isStreaming && message.id === messages.at(-1)?.id),
              input,
            )}
          {:else}
            <MessageContent
              content={message.contentBlocks ?? []}
              proseInset="message"
              role={message.role}
              messageId={message.id}
              {agentId}
              {workspaceId}
              isStreaming={!!message.isStreaming ||
                (isStreaming && message.id === messages.at(-1)?.id)}
            />
          {/if}
        </div>
        {#if afterMessage}{@render afterMessage(message.id)}{/if}
      {/each}
    {/snippet}
  </ConversationResponse>
</div>
