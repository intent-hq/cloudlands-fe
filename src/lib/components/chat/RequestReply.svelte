<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import type {
    CondensedOmittedRange,
    CondensedWorkSummary,
  } from '$shared/types/condensed-timeline';
  import type { CondensedGroupMessagesView } from './live-request-timeline';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { m } from '$shared/paraglide/messages.js';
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
    workSummary,
    omittedActivity,
    omittedActivityState,
    omittedMessages,
    omittedMessagesState,
    onLoadOmittedActivity,
    onLoadOmittedMessages,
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
    workSummary?: CondensedWorkSummary;
    omittedActivity?: CondensedOmittedRange;
    omittedActivityState?: CondensedGroupMessagesView;
    omittedMessages?: CondensedOmittedRange;
    omittedMessagesState?: CondensedGroupMessagesView;
    onLoadOmittedActivity?: (loadMore?: boolean) => void;
    onLoadOmittedMessages?: (loadMore?: boolean) => void;
  } = $props();

  const hasMoreOmittedMessages = $derived(
    !!omittedMessages &&
      (omittedMessagesState?.status !== 'loaded' || omittedMessagesState.nextToken !== null),
  );
  const hasMoreOmittedActivity = $derived(
    !!omittedActivity &&
      (omittedActivityState?.status !== 'loaded' || omittedActivityState.nextToken !== null),
  );
  function isLoadedOmittedMessage(messageId: string): boolean {
    return omittedMessagesState?.messages.some((msg) => msg.id === messageId) ?? false;
  }
</script>

<div data-request-reply={replyId} class="min-w-0">
  {#if hasMoreOmittedMessages && onLoadOmittedMessages}
    <div class="mb-2 flex items-center gap-2">
      <Button
        variant="ghost"
        size="sm"
        class="h-7 px-2 text-xs text-muted-foreground"
        disabled={omittedMessagesState?.status === 'loading'}
        onclick={() => onLoadOmittedMessages(omittedMessagesState?.status === 'loaded')}
        data-testid="reply-load-omitted-messages"
      >
        {#if omittedMessagesState?.status === 'loading'}
          <IntentMarkLoader size={12} />
          <span class="ms-1.5">{m.chat_chatMessage_loading_label()}</span>
        {:else if omittedMessagesState?.status === 'loaded'}
          {m.chat_chatMessage_showMore_label()}
        {:else}
          {m.chat_chatPanel_loadOlderMessages_label()}
        {/if}
      </Button>
    </div>
  {/if}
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
    hasOmittedActivity={!!omittedActivity}
    overrideDurationMs={workSummary?.durationMs}
    onExpandChange={(value) => {
      if (value && hasMoreOmittedActivity && omittedActivityState?.status !== 'loading') {
        onLoadOmittedActivity?.(omittedActivityState?.status === 'loaded');
      }
    }}
    traceContent={triggerContent}
    {workspaceId}
    {isStreaming}
    streamingStartedAt={isStreaming ? streamingStartedAt : undefined}
    {onCollapse}
    liveMessageId={isStreaming ? messages.at(-1)?.id : undefined}
  >
    {#snippet children(view, sources)}
      {#if view.expanded && omittedActivityState?.status === 'loading' && omittedActivityState.messages.length === 0}
        <div
          class="flex items-center gap-2 py-1 text-xs text-muted-foreground"
          data-testid="reply-omitted-activity-loading"
        >
          <IntentMarkLoader size={12} />
          <span>{m.chat_chatMessage_loading_label()}</span>
        </div>
      {/if}
      {#each uniqueByKey('RequestReply.sources', sources, (message) => message.id) as message (message.id)}
        <div
          data-message-id={message.id}
          data-message-role={message.role}
          data-message-index={messageIndex?.(message.id)}
          data-turn-number={turnNumber?.(message.id)}
          data-response-answer-message={message.id === view.answerMessageId ? '' : undefined}
          hidden={!visibleMessageIds?.has(message.id) &&
            !isLoadedOmittedMessage(message.id) &&
            !view.isMessageVisible(message.id)}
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
