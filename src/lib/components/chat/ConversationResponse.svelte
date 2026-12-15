<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import ConversationResponseSegment from './ConversationResponseSegment.svelte';
  import ConversationEventGroup from './ConversationEventGroup.svelte';
  import { getResponseActivity, getResponseActivityKey } from './response-activity';
  import type { ResponseActivityContext } from './response-activity-context';
  import { hasAutomaticMessageFailure } from './event-wake-summary';
  import { uniqueByKey } from '$lib/utils/unique-by-key';

  let {
    responseKey,
    messages,
    input,
    enabled = false,
    reasoningAsText = false,
    isStreaming = false,
    liveMessageId,
    streamingStartedAt,
    workspaceId,
    expandedMessageIds,
    activitySticky = true,
    hideTraceOnlyControl = false,
    showLiveToolPreview = true,
    peek = false,
    foldProgressText = false,
    truncatedAtEnd = false,
    traceContent,
    summaryContent,
    activityDetail,
    hasOmittedActivity = false,
    expandRequest = 0,
    overrideDurationMs,
    onExpandChange,
    onCollapse,
    children,
  }: {
    responseKey: string;
    messages: AgentMessage[];
    input: AgentMessage | null;
    enabled?: boolean;
    reasoningAsText?: boolean;
    isStreaming?: boolean;
    liveMessageId?: string;
    streamingStartedAt?: number;
    workspaceId?: string;
    expandedMessageIds?: ReadonlySet<string>;
    activitySticky?: boolean;
    hideTraceOnlyControl?: boolean;
    showLiveToolPreview?: boolean;
    peek?: boolean;
    foldProgressText?: boolean;
    truncatedAtEnd?: boolean;
    traceContent?: Snippet;
    summaryContent?: Snippet<[string]>;
    activityDetail?: string;
    hasOmittedActivity?: boolean;
    expandRequest?: number;
    overrideDurationMs?: number;
    onExpandChange?: (expanded: boolean) => void;
    onCollapse?: (header: HTMLElement) => void;
    children: Snippet<[ResponseActivityContext, AgentMessage[]]>;
  } = $props();

  // Answer selection and result pairing still see the complete human response.
  // Only disclosure ownership and work clocks split at an automatic wake.
  const activity = $derived(
    getResponseActivity(enabled ? messages : [], {
      workspaceId,
      isStreaming,
      reasoningAsText,
      previewLatestTool: showLiveToolPreview,
      foldProgressText,
      truncatedAtEnd,
    }),
  );
  const segments = $derived(
    enabled ? activity.segments : [{ wakeMessage: null, messages, activityBlocks: [] }],
  );
</script>

{#snippet renderSegment(segment: (typeof segments)[number], eventsCollapsed = false)}
  <ConversationResponseSegment
    {reasoningAsText}
    responseKey={getResponseActivityKey(responseKey, segment.wakeMessage?.id)}
    messages={segment.messages}
    wakeMessage={segment.wakeMessage}
    input={segment.wakeMessage ?? input}
    {activity}
    activityBlocks={segment.activityBlocks}
    {expandedMessageIds}
    {enabled}
    {eventsCollapsed}
    isStreaming={isStreaming && segment === segments.at(-1)}
    {liveMessageId}
    {streamingStartedAt}
    {activitySticky}
    {hideTraceOnlyControl}
    {showLiveToolPreview}
    {peek}
    traceContent={segment === segments[0] ? traceContent : undefined}
    hasOmittedActivity={segment === segments[0] ? hasOmittedActivity : false}
    expandRequest={segment === segments[0] ? expandRequest : 0}
    overrideDurationMs={segment === segments[0] ? overrideDurationMs : undefined}
    onExpandChange={segment === segments[0] ? onExpandChange : undefined}
    {onCollapse}
    {summaryContent}
    {activityDetail}
    {children}
  />
{/snippet}

{@render renderSegment(segments[0])}
<ConversationEventGroup
  {responseKey}
  count={segments.length - 1}
  failureCount={segments.filter((segment) => hasAutomaticMessageFailure(segment.wakeMessage))
    .length}
  {isStreaming}
  {onCollapse}
>
  {#snippet children(collapsed)}
    {#each uniqueByKey( 'ConversationResponse.segments', segments.slice(1), (segment) => getResponseActivityKey(responseKey, segment.wakeMessage?.id) ) as segment (getResponseActivityKey(responseKey, segment.wakeMessage?.id))}
      {@render renderSegment(segment, collapsed)}
    {/each}
  {/snippet}
</ConversationEventGroup>
