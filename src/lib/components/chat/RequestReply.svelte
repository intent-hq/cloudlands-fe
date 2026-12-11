<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import ConversationResponse from './ConversationResponse.svelte';
  import MessageContent from './MessageContent.svelte';
  import { uniqueByKey } from '$lib/utils/unique-by-key';

  let {
    replyId,
    messages,
    input,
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
    truncatedAtEnd = false,
    activityDetail,
    triggerContent,
  }: {
    replyId: string;
    messages: readonly AgentMessage[];
    input: AgentMessage | null;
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
    /** Newer rows of this reply were pruned below a detached scrollback window. */
    truncatedAtEnd?: boolean;
    /** Names what live work answers in its Working row (a running update's sender). */
    activityDetail?: string;
    triggerContent?: Snippet;
  } = $props();
</script>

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
    {truncatedAtEnd}
    summaryContent={updateMeta}
    {activityDetail}
    traceContent={triggerContent}
    {workspaceId}
    {isStreaming}
    streamingStartedAt={isStreaming ? streamingStartedAt : undefined}
    {onCollapse}
    liveMessageId={isStreaming ? messages.at(-1)?.id : undefined}
  >
    {#snippet children(view, sources)}
      {#each uniqueByKey('RequestReply.sources', sources, (message) => message.id) as message (message.id)}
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
