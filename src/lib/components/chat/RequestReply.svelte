<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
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
  import { selectHydratedBlocks } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { mergeHydratedContent, withoutOmittedStubs } from './block-hydration';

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
    expandedMessageIds,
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
    expandedMessageIds?: ReadonlySet<string>;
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

  // Init-time subscription per src/store/renderer/AGENTS.md §5 so condensed
  // response activity sees blocks hydrated on demand via "Show full message".
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; keyed component identity is fixed.
  const hydratedBlocks$ = selectHydratedBlocks(agentId ?? '');
  const hydratedMessages = $derived.by(() => {
    const hydrated = $hydratedBlocks$;
    if (!hydrated || Object.keys(hydrated).length === 0) return [...messages];
    let changed = false;
    const next = messages.map((message) => {
      if (!message.contentBlocks?.length) return message;
      const merged = mergeHydratedContent(message.contentBlocks, message.id, hydrated);
      if (merged === message.contentBlocks) return message;
      changed = true;
      return { ...message, contentBlocks: merged };
    });
    return changed ? next : [...messages];
  });

  const hasMoreOmittedMessages = $derived(
    !!omittedMessages &&
      (omittedMessagesState?.status !== 'loaded' || omittedMessagesState.nextToken !== null),
  );
  const hasMoreOmittedActivity = $derived(
    !!omittedActivity &&
      (omittedActivityState?.status !== 'loaded' || omittedActivityState.nextToken !== null),
  );
  let omittedExpandRequest = $state(0);
  let previousOmittedCount = untrack(() => omittedMessagesState?.messages.length ?? 0);
  $effect(() => {
    const count = omittedMessagesState?.messages.length ?? 0;
    if (count > previousOmittedCount) {
      omittedExpandRequest += 1;
    }
    previousOmittedCount = count;
  });
</script>

<div data-request-reply={replyId} class="min-w-0">
  {#if hasMoreOmittedMessages && onLoadOmittedMessages}
    <div class="mb-2 flex items-center gap-2">
      {#if omittedMessagesState?.status === 'error'}
        <span class="text-xs text-muted-foreground">{m.chat_shared_actionFailed_label()}</span>
        <Button
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-xs text-muted-foreground"
          onclick={() =>
            onLoadOmittedMessages(
              Boolean(omittedMessagesState.nextToken && omittedMessagesState.messages.length > 0),
            )}
          data-testid="reply-omitted-messages-retry"
        >
          {m.chat_shared_retry_label()}
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-xs text-muted-foreground"
          disabled={omittedMessagesState?.status === 'loading'}
          onclick={() =>
            onLoadOmittedMessages(
              Boolean(omittedMessagesState?.nextToken && omittedMessagesState.messages.length > 0),
            )}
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
      {/if}
    </div>
  {/if}
  <ConversationResponse
    {reasoningAsText}
    responseKey={replyId}
    messages={hydratedMessages}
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
    expandRequest={omittedExpandRequest}
    overrideDurationMs={workSummary?.durationMs}
    onExpandChange={(value) => {
      if (
        value &&
        hasMoreOmittedActivity &&
        (!omittedActivityState || omittedActivityState.status === 'idle')
      ) {
        onLoadOmittedActivity?.(false);
      }
    }}
    traceContent={triggerContent}
    {workspaceId}
    {expandedMessageIds}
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
      {:else if view.expanded && omittedActivityState?.status === 'error' && omittedActivityState.messages.length === 0 && onLoadOmittedActivity}
        <div
          class="flex items-center gap-2 py-1 text-xs text-muted-foreground"
          data-testid="reply-omitted-activity-error"
        >
          <span>{m.chat_shared_actionFailed_label()}</span>
          <Button
            variant="ghost"
            size="sm"
            class="h-6 px-2 text-xs"
            onclick={() => onLoadOmittedActivity(false)}
            data-testid="reply-omitted-activity-retry"
          >
            {m.chat_shared_retry_label()}
          </Button>
        </div>
      {/if}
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
              content={withoutOmittedStubs(message.contentBlocks ?? [])}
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
      {#if view.expanded && hasMoreOmittedActivity && onLoadOmittedActivity && omittedActivityState && omittedActivityState.messages.length > 0}
        <div class="flex items-center gap-2 py-1" data-response-work-row>
          {#if omittedActivityState.status === 'error'}
            <span class="text-xs text-muted-foreground">{m.chat_shared_actionFailed_label()}</span>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-xs"
              onclick={() => onLoadOmittedActivity(Boolean(omittedActivityState.nextToken))}
              data-testid="reply-omitted-activity-retry"
            >
              {m.chat_shared_retry_label()}
            </Button>
          {:else if omittedActivityState.nextToken !== null}
            <Button
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-xs text-muted-foreground"
              disabled={omittedActivityState.status === 'loading'}
              onclick={() => onLoadOmittedActivity(true)}
              data-testid="reply-load-more-omitted-activity"
            >
              {#if omittedActivityState.status === 'loading'}
                <IntentMarkLoader size={12} />
                <span class="ms-1.5">{m.chat_chatMessage_loading_label()}</span>
              {:else}
                {m.chat_chatMessage_showMore_label()}
              {/if}
            </Button>
          {/if}
        </div>
      {/if}
    {/snippet}
  </ConversationResponse>
</div>
