<script lang="ts">
  import type { Action } from 'svelte/action';
  import type { Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import Fa from 'svelte-fa';
  import {
    faBell,
    faHourglass,
    faTerminal,
    faCircleXmark,
    faCodePullRequest,
  } from '@fortawesome/free-solid-svg-icons';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
  import { getUserMessagePreviewText } from '$lib/utils/user-message-presentation';
  import { selectLineageSenderVerified } from '$store/renderer/slices/principal/principal-selectors';
  import { selectWorkspaceTitlesById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { selectAgentSessionsById } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import UpdateSourceAvatar from './UpdateSourceAvatar.svelte';
  import type { RenderContentBlock } from '$lib/utils/messageParser';
  import { getPrMonitorWakeChipLabel } from '$lib/utils/pr-monitor-wake-attribution';
  import { getPrMonitorWakeSummary } from '$lib/utils/pr-monitor-wake-summary';
  import { prepareMessageBlocks } from './prepare-message-blocks';
  import { selectTurnAnswer } from './answer-selection';
  import { groupMessageBlocks } from './operational-run-collapse';
  import {
    hasAutomaticMessageFailure,
    getAgentEventWakeSummary,
    getEventWakeSummary,
    getTaskEventWakeSummary,
    isEventWakeMessage,
    getUpdateRowPresentation,
    type UpdateRowPresentationContext,
  } from './event-wake-summary';
  import {
    formatScriptMonitorWakeSummary,
    getAutomatedWakePresentation,
    getScriptMonitorWakeSummary,
  } from './automated-wake-presentation';
  import RequestBackgroundGroup from './RequestBackgroundGroup.svelte';
  import DaemonUpdatesGroup from './DaemonUpdatesGroup.svelte';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { liveUpdateReplyId } from './chat-search-disclosure';
  import { useOperationalPanel } from './operational-panel.svelte';
  import RequestReply from './RequestReply.svelte';
  import {
    groupLiveRequestSections,
    resolveLivePeekTail,
    resolveLiveRequestEntryMountKeys,
    type LiveRequestTimelineEntry,
    type LiveRequestUpdateSection,
  } from './live-request-timeline';

  let {
    entries,
    agentId,
    workspaceId,
    reasoningAsText = false,
    isStreaming = false,
    trailingReplyTruncated = false,
    hasNewerRows = false,
    streamingStartedAt,
    liveMessageId,
    messageContent,
    afterMessage,
    requestAnchor,
    onCollapse,
    messageIndex,
    turnNumber,
    visibleMessageIds,
    quotedMessageIds,
    hiddenAppMessageIds,
    onRequestGroupHeaders,
    onLoadMoreGroupHeaders,
    onRequestGroupMessages,
  }: {
    entries: readonly LiveRequestTimelineEntry[];
    agentId: string;
    workspaceId: string;
    reasoningAsText?: boolean;
    isStreaming?: boolean;
    /** Newer assistant/tool rows continue the last reply below a detached scrollback window. */
    trailingReplyTruncated?: boolean;
    /** Newer unloaded rows exist below the current detached window. */
    hasNewerRows?: boolean;
    streamingStartedAt?: number;
    liveMessageId?: string;
    messageContent: Snippet<[AgentMessage, boolean, AgentMessage | null]>;
    afterMessage?: Snippet<[string]>;
    requestAnchor?: Action<HTMLDivElement, AgentMessage>;
    onCollapse?: (header: HTMLElement) => void;
    messageIndex?: (messageId: string) => number;
    turnNumber?: (messageId: string) => number;
    visibleMessageIds?: ReadonlySet<string>;
    quotedMessageIds?: ReadonlySet<string>;
    hiddenAppMessageIds?: ReadonlySet<string>;
    onRequestGroupHeaders?: (startSeq: number, endSeq: number) => void;
    onLoadMoreGroupHeaders?: (startSeq: number, endSeq: number) => void;
    onRequestGroupMessages?: (startSeq: number, endSeq: number, loadMore?: boolean) => void;
  } = $props();

  const lineageSenderVerified$ = selectLineageSenderVerified();
  const workspaceTitlesById$ = selectWorkspaceTitlesById();
  const agentSessionsById$ = selectAgentSessionsById();
  const updatePresentationContext = $derived.by((): UpdateRowPresentationContext => ({
    lineageSenderVerified: $lineageSenderVerified$,
    conversationWorkspaceId: workspaceId,
    workspaceTitle: (id) => $workspaceTitlesById$[id],
    senderAgentWorkspaceId: (id) => $agentSessionsById$[id]?.workspaceId,
  }));

  // A lifted update reply sits below its row; the live tail is the row itself.
  const liveTail = $derived(
    entries.findLast((entry) => entry.kind !== 'reply' || !entry.surfacedFrom),
  );
  // Own the response while the provider has not emitted its first source yet.
  const displayEntries = $derived.by((): readonly LiveRequestTimelineEntry[] => {
    const last = liveTail;
    const pendingInput =
      last?.kind === 'request'
        ? last.message
        : last?.kind === 'updates'
          ? last.pendingInput
          : undefined;
    if (!isStreaming || !pendingInput) return entries;
    return [
      ...entries,
      {
        kind: 'reply',
        id: `pending-reply-${pendingInput.id}`,
        input: pendingInput,
        messages: [],
        isStreaming: true,
      },
    ];
  });
  // Only the newest request's reply can be live. Until a new turn's first chunk, the
  // last assistant message and its stream flag still belong to the previous answer.
  const liveReplyId = $derived.by(() => {
    const last = displayEntries.findLast(
      (entry) => entry.kind !== 'notice' && (entry.kind !== 'reply' || !entry.surfacedFrom),
    );
    return last?.kind === 'reply' ? last.id : undefined;
  });
  const mountedReplyHistory = {
    byEntryId: new Map<string, string>(),
    pendingByInputId: new Map<string, string>(),
  };
  const mountedSectionKeys = new Map<string, string>();
  const sections = $derived(groupLiveRequestSections(displayEntries, mountedSectionKeys));
  const entryMountKeys = $derived(resolveLiveRequestEntryMountKeys(sections, mountedReplyHistory));
  function entryMountKey(entry: LiveRequestTimelineEntry): string {
    return entryMountKeys.get(entry) ?? entry.id;
  }

  // While an update streams and earlier answers from its row have surfaced below
  // the row, its live peek follows them: the request stays in time order and the
  // settled answer later surfaces where the peek was.
  const openUpdateRows: Record<string, boolean> = $state({});
  const livePeekTail = $derived.by(() => {
    const resolved = resolveLivePeekTail(displayEntries, {
      isStreaming,
      liveTail,
      streamingUpdateId,
    });
    if (!resolved) return null;
    return { ...resolved, afterKey: entryMountKey(resolved.afterEntry) };
  });
  $effect(() => {
    const byEntryId = new Map<string, string>();
    const pendingByInputId = new Map<string, string>();
    mountedSectionKeys.clear();
    for (const section of sections) {
      for (const entry of section.entries) {
        mountedSectionKeys.set(entry.id, section.id);
        if (entry.kind !== 'reply') continue;
        const key = entryMountKeys.get(entry) ?? entry.id;
        byEntryId.set(entry.id, key);
        if (entry.input && entry.id === `pending-reply-${entry.input.id}`) {
          pendingByInputId.set(entry.input.id, key);
        }
      }
    }
    mountedReplyHistory.byEntryId.clear();
    for (const [id, key] of byEntryId) mountedReplyHistory.byEntryId.set(id, key);
    mountedReplyHistory.pendingByInputId.clear();
    for (const [id, key] of pendingByInputId) mountedReplyHistory.pendingByInputId.set(id, key);
  });

  function anchor(node: HTMLDivElement, message: AgentMessage) {
    return requestAnchor?.(node, message);
  }

  function publicText(blocks: readonly RenderContentBlock[]): string {
    return blocks
      .flatMap((block) => {
        if (block.type === 'text') return [block.text ?? block.content ?? ''];
        if (block.type === 'content_group' && !block.isReasoningPhase)
          return [publicText(block.children)];
        return [];
      })
      .join('\n\n')
      .trim();
  }

  function summary(section: LiveRequestUpdateSection): {
    text: string;
    script?: ReturnType<typeof formatScriptMonitorWakeSummary>;
  } {
    for (const message of [...section.messages].reverse()) {
      if (message.role !== 'assistant') continue;
      const blocks = groupMessageBlocks(
        prepareMessageBlocks(message.contentBlocks ?? [], {
          role: message.role,
          isStreaming: !!message.isStreaming,
          workspaceId,
          reasoningAsText,
        }),
        !!message.isStreaming,
        false,
      );
      const preview = publicText(selectTurnAnswer(blocks).answer);
      if (preview) return { text: preview };
    }
    const script = scriptSummary(section.input);
    if (script) return { text: script.text, script };
    const agent = getAgentEventWakeSummary(section.input);
    if (agent) return { text: agent.agentName ?? m.chat_shared_agentName_fallback() };
    return {
      text:
        getAutomatedWakePresentation(section.input)?.bodyText ??
        getUserMessagePreviewText(section.input),
    };
  }

  function scriptSummary(message: AgentMessage) {
    const script = getScriptMonitorWakeSummary(message);
    if (script) {
      const labels = {
        succeeded: m.chat_request_scriptUpdate_succeeded_description(),
        failed: m.chat_request_scriptUpdate_failed_description(),
        cancelled: m.chat_request_scriptUpdate_cancelled_description(),
        interrupted: m.chat_request_scriptUpdate_interrupted_description(),
        finished: m.chat_request_scriptUpdate_finished_description(),
        'ttl-expired': m.chat_request_scriptUpdate_expired_description(),
        'output-match': m.chat_request_scriptUpdate_matched_description(),
        'line-count': m.chat_request_scriptUpdate_counted_description(),
      };
      return formatScriptMonitorWakeSummary(
        script,
        labels[script.status],
        script.status === 'ttl-expired'
          ? m.chat_request_scriptUpdate_wait_summary
          : m.chat_request_scriptUpdate_summary,
      );
    }
    return null;
  }

  function source(message: AgentMessage) {
    const wake = getAutomatedWakePresentation(message);
    if (wake?.kind === 'hook') return wake.attribution.displayName;
    if (wake?.kind === 'script') return scriptSummary(message)!.text;
    if (wake?.kind === 'pr') return getPrMonitorWakeSummary(wake.attribution, wake.bodyText);
    const task = getTaskEventWakeSummary(message);
    if (task) return task;
    const event = getEventWakeSummary(message, updatePresentationContext);
    if (event) return event;
    const metadata = message.metadata;
    for (const label of [
      metadata?.hookName,
      metadata?.scriptName,
      metadata?.fromAgentName,
      metadata?.name,
    ])
      if (typeof label === 'string' && label.trim()) return label;
    return isEventWakeMessage(message) ? m.chat_eventWakeup_subscriptionUpdate_label() : '';
  }

  function isSummaryVisible(section: LiveRequestUpdateSection) {
    return (
      !!section.replySurfaced ||
      section.messages.length > 0 ||
      !getAgentEventWakeSummary(section.input)?.bookkeeping
    );
  }

  const streamingUpdateId = $derived.by(() => {
    const daemonLive = displayEntries.findLast(
      (entry) => entry.kind === 'updates' && !!entry.daemonGroup?.item.liveSection,
    );
    if (daemonLive?.kind === 'updates' && daemonLive.daemonGroup?.item.liveSection) {
      return daemonLive.daemonGroup.item.liveSection.id;
    }
    if (!isStreaming) return undefined;
    // A delivered input starts a new owner even before its first assistant chunk.
    // The historical last assistant ID and source streaming flags can still be stale.
    const tail = liveTail;
    return tail?.kind === 'updates' && !tail.pendingInput ? tail.sections.at(-1)?.id : undefined;
  });

  // A reply that just left the live peek eases in below the row; history mounts still.
  let lastStreamingUpdateId: string | undefined;
  let settledUpdateId: string | undefined;
  let settledAt = -Infinity;
  $effect.pre(() => {
    const current = streamingUpdateId;
    if (lastStreamingUpdateId && lastStreamingUpdateId !== current) {
      settledUpdateId = lastStreamingUpdateId;
      settledAt = performance.now();
    }
    lastStreamingUpdateId = current;
  });
  const justSettled = () => performance.now() - settledAt < 1000;
  const panel = useOperationalPanel();
  // Rows measured mid-motion stay unmounted until the panel re-reads its geometry.
  // A tail that settles is already on screen: its answer takes its place without growing in.
  let tailSectionId: string | undefined;
  $effect(() => {
    if (livePeekTail) {
      tailSectionId =
        livePeekTail.kind === 'client' ? livePeekTail.section.id : livePeekTail.sectionId;
    }
  });

  function surfaceIn(node: Element, sectionId: string) {
    if (sectionId === tailSectionId) return { duration: 0 };
    return sectionId === settledUpdateId && justSettled()
      ? safeDisclosureTransition(node, { tier: 'moderate' })
      : { duration: 0 };
  }
  // A closing answer replaced by a newer one folds back as the newer one arrives.
  function surfaceOut(node: Element) {
    return justSettled()
      ? safeDisclosureTransition(node, { tier: 'moderate' }, { direction: 'out' })
      : { duration: 0 };
  }
</script>

{#snippet updateReply(section: LiveRequestUpdateSection, peek = false)}
  {#if section.messages.length === 0 && section.id !== streamingUpdateId}
    {@render messageContent(section.input, false, null)}
  {:else}
    <RequestReply
      {reasoningAsText}
      replyId={section.id}
      activitySticky={false}
      hideTraceOnlyControl
      messages={section.messages}
      input={section.input}
      isStreaming={section.id === streamingUpdateId}
      {peek}
      {streamingStartedAt}
      {agentId}
      {workspaceId}
      {messageContent}
      {afterMessage}
      {onCollapse}
      {messageIndex}
      {turnNumber}
      {visibleMessageIds}
      {quotedMessageIds}
    >
      {#snippet updateMeta()}
        <span class="type-body text-muted-foreground"
          >{m.chat_toolCall_technicalDetails_label()}</span
        >
      {/snippet}
      {#snippet triggerContent()}
        {@render messageContent(section.input, false, null)}
      {/snippet}
    </RequestReply>
  {/if}
{/snippet}

{#snippet renderEntry(entry: LiveRequestTimelineEntry, hasContentAfterEntry: boolean)}
  {#if entry.kind === 'request'}
    <div
      class="message-nav-target min-w-0 py-2"
      class:invisible={hiddenAppMessageIds?.has(String(entry.message.appMessageId ?? ''))}
      aria-hidden={hiddenAppMessageIds?.has(String(entry.message.appMessageId ?? '')) || undefined}
      data-request-prompt
      data-message-id={entry.message.id}
      data-message-role="user"
      data-message-index={messageIndex?.(entry.message.id)}
      data-pinned-prompt-id={entry.message.id}
      data-send-app-message-id={entry.message.appMessageId}
      use:anchor={entry.message}
    >
      {@render messageContent(entry.message, false, null)}
    </div>
    {#if afterMessage}{@render afterMessage(entry.message.id)}{/if}
  {:else if entry.kind === 'reply' && entry.surfacedFrom}
    {@const sectionId = entry.surfacedFrom}
    {@const lastMessageId = entry.messages.at(-1)?.id}
    {#snippet surfacedAfterMessage(messageId: string)}
      {#if afterMessage && (hasContentAfterEntry || messageId !== lastMessageId)}
        {@render afterMessage(messageId)}
      {/if}
    {/snippet}
    <div
      class="min-w-0"
      in:surfaceIn|global={sectionId}
      out:surfaceOut
      onintroend={() => panel.refreshGeometry()}
      data-surfaced-update-reply
    >
      <RequestReply
        {reasoningAsText}
        replyId={entry.id}
        messages={entry.messages}
        input={entry.input}
        workSummary={entry.workSummary}
        omittedActivity={entry.omittedActivity}
        omittedActivityState={entry.omittedActivityState}
        omittedMessages={entry.omittedMessages}
        omittedMessagesState={entry.omittedMessagesState}
        onLoadOmittedActivity={entry.omittedActivity && onRequestGroupMessages
          ? (loadMore) =>
              onRequestGroupMessages(
                entry.omittedActivity!.startSeq,
                entry.omittedActivity!.endSeq,
                loadMore,
              )
          : undefined}
        onLoadOmittedMessages={entry.omittedMessages && onRequestGroupMessages
          ? (loadMore) =>
              onRequestGroupMessages(
                entry.omittedMessages!.startSeq,
                entry.omittedMessages!.endSeq,
                loadMore,
              )
          : undefined}
        {agentId}
        {workspaceId}
        {messageContent}
        afterMessage={afterMessage ? surfacedAfterMessage : undefined}
        {onCollapse}
        {messageIndex}
        {turnNumber}
        {visibleMessageIds}
        {quotedMessageIds}
      />
    </div>
  {:else if entry.kind === 'reply'}
    <RequestReply
      {reasoningAsText}
      replyId={entry.id}
      messages={entry.messages}
      input={entry.input}
      workSummary={entry.workSummary}
      omittedActivity={entry.omittedActivity}
      omittedActivityState={entry.omittedActivityState}
      omittedMessages={entry.omittedMessages}
      omittedMessagesState={entry.omittedMessagesState}
      onLoadOmittedActivity={entry.omittedActivity && onRequestGroupMessages
        ? (loadMore) =>
            onRequestGroupMessages(
              entry.omittedActivity!.startSeq,
              entry.omittedActivity!.endSeq,
              loadMore,
            )
        : undefined}
      onLoadOmittedMessages={entry.omittedMessages && onRequestGroupMessages
        ? (loadMore) =>
            onRequestGroupMessages(
              entry.omittedMessages!.startSeq,
              entry.omittedMessages!.endSeq,
              loadMore,
            )
        : undefined}
      truncatedAtEnd={trailingReplyTruncated && entry === displayEntries.at(-1)}
      isStreaming={entry.id === liveReplyId &&
        (entry.isStreaming ||
          (isStreaming &&
            (entry.messages.some((message) => message.id === liveMessageId) ||
              entry.messages.every((message) => message.role !== 'assistant'))))}
      {streamingStartedAt}
      {agentId}
      {workspaceId}
      {messageContent}
      {afterMessage}
      {onCollapse}
      {messageIndex}
      {turnNumber}
      {visibleMessageIds}
      {quotedMessageIds}
    />
  {:else if entry.kind === 'updates' && entry.daemonGroup}
    {@const daemonGroup = entry.daemonGroup}
    <DaemonUpdatesGroup
      item={daemonGroup.item}
      headers={daemonGroup.headers}
      sectionMessagesByKey={daemonGroup.sectionMessagesByKey}
      autoExpandSectionId={daemonGroup.autoExpandSectionId}
      previewElsewhere={livePeekTail?.rowId === entry.id}
      onOpenChange={(value) => (openUpdateRows[entry.id] = value)}
      {onCollapse}
      onRequestHeaders={() =>
        onRequestGroupHeaders?.(daemonGroup.item.startSeq, daemonGroup.item.endSeq)}
      onLoadMoreHeaders={() =>
        onLoadMoreGroupHeaders?.(daemonGroup.item.startSeq, daemonGroup.item.endSeq)}
      onRequestSectionMessages={(startSeq, endSeq, loadMore) =>
        onRequestGroupMessages?.(startSeq, endSeq, loadMore)}
    >
      {#snippet renderSectionMessages(section, sectionMessages, isLive)}
        {@const inputMsg =
          (section.inputMessageId
            ? sectionMessages.find((msg) => msg.id === section.inputMessageId)
            : undefined) ??
          sectionMessages.find((msg) => msg.role === 'user') ??
          null}
        {@const replyMsgs = sectionMessages.filter((msg) => msg !== inputMsg)}
        {#if replyMsgs.length === 0 && inputMsg && !isLive}
          <div data-message-id={inputMsg.id} data-message-role={inputMsg.role} class="min-w-0">
            {@render messageContent(inputMsg, false, null)}
          </div>
        {:else}
          <RequestReply
            {reasoningAsText}
            replyId={section.id}
            activitySticky={false}
            hideTraceOnlyControl
            messages={replyMsgs}
            input={inputMsg}
            isStreaming={isLive}
            {streamingStartedAt}
            {agentId}
            {workspaceId}
            {messageContent}
            {afterMessage}
            {onCollapse}
            {messageIndex}
            {turnNumber}
            {visibleMessageIds}
            {quotedMessageIds}
          >
            {#snippet updateMeta()}
              <span class="type-body text-muted-foreground"
                >{m.chat_toolCall_technicalDetails_label()}</span
              >
            {/snippet}
            {#snippet triggerContent()}
              {#if inputMsg}
                <div
                  data-message-id={inputMsg.id}
                  data-message-role={inputMsg.role}
                  class="min-w-0"
                >
                  {@render messageContent(inputMsg, false, null)}
                </div>
              {/if}
            {/snippet}
          </RequestReply>
        {/if}
      {/snippet}
      {#snippet renderLivePreview(liveMessage, senderLabel)}
        <RequestReply
          {reasoningAsText}
          replyId={liveUpdateReplyId(daemonGroup.item.id)}
          activitySticky={false}
          hideTraceOnlyControl
          messages={[liveMessage]}
          input={null}
          isStreaming
          peek
          {streamingStartedAt}
          activityDetail={senderLabel}
          {agentId}
          {workspaceId}
          {messageContent}
          {afterMessage}
          {onCollapse}
          {messageIndex}
          {turnNumber}
          {visibleMessageIds}
          {quotedMessageIds}
        />
      {/snippet}
    </DaemonUpdatesGroup>
  {:else if entry.kind === 'updates'}
    {@const sections = entry.sections}
    {@const summaries = sections.map(summary)}
    {@const latestSummary = summaries.findLast((_summary, index) =>
      isSummaryVisible(sections[index]),
    )}
    {@const group = {
      id: entry.id,
      wakes: sections.map((section, index) => ({
        id: section.id,
        message: section.input,
        source: source(section.input),
        title: getScriptMonitorWakeSummary(section.input)?.scriptName.trim(),
        context: (() => {
          const wake = getAutomatedWakePresentation(section.input);
          return wake?.kind === 'pr' ? getPrMonitorWakeChipLabel(wake.attribution) : undefined;
        })(),
        timestamp: String(section.input.timestamp),
        summary: summaries[index].text,
        summaryVisible: section.id === streamingUpdateId || isSummaryVisible(section),
        messageIndex: messageIndex?.(section.input.id),
        hasResult: section.messages.length > 0,
      })),
      latestStatus: latestSummary?.text ?? '',
    }}
    <RequestBackgroundGroup
      {group}
      streamingId={streamingUpdateId}
      previewElsewhere={livePeekTail?.rowId === entry.id}
      presentationContext={updatePresentationContext}
      onOpenChange={(value) => (openUpdateRows[entry.id] = value)}
      {onCollapse}
    >
      {#snippet streamingPreview(wake)}
        {@const section = sections.find((candidate) => candidate.id === wake.id)!}
        <!-- The reply's own work surface, held to its peek. -->
        {#if section.messages.length > 0}{@render updateReply(section, true)}{/if}
      {/snippet}
      {#snippet collapsedIcon(wake)}
        {@const script = getScriptMonitorWakeSummary(wake.message)}
        {@const presentation = getAutomatedWakePresentation(wake.message)}
        {@const sourceAgentId =
          getAgentMessageAttribution(wake.message.metadata)?.fromAgentId ??
          getAgentEventWakeSummary(wake.message)?.agentId}
        {#if sourceAgentId && !hasAutomaticMessageFailure(wake.message)}
          <UpdateSourceAvatar agentId={sourceAgentId} />
        {:else}
          <span
            class="inline-flex items-center justify-center {script?.status === 'failed' ||
            hasAutomaticMessageFailure(wake.message)
              ? 'text-danger'
              : 'text-muted-foreground'}"
            data-script-monitor-status={script?.status}
          >
            <Fa
              icon={hasAutomaticMessageFailure(wake.message)
                ? faCircleXmark
                : script
                  ? script.status === 'failed'
                    ? faCircleXmark
                    : faTerminal
                  : presentation?.kind === 'pr'
                    ? faCodePullRequest
                    : presentation?.kind === 'hook'
                      ? faHourglass
                      : faBell}
              size={14}
              class="size-3.5!"
            />
          </span>
        {/if}
      {/snippet}
      {#snippet collapsedSource(wake)}
        {@const name = wake.source}
        <span class="block truncate" use:truncatedTitle={name}>{name}</span>
      {/snippet}
      {#snippet triggerContent(wake)}
        {@const section = sections.find((candidate) => candidate.id === wake.id)!}
        {@render updateReply(section)}
      {/snippet}
      {#snippet afterTrigger(wake)}
        {#if afterMessage}{@render afterMessage(wake.message.id)}{/if}
      {/snippet}
      {#snippet resultContent(wake, peek)}
        {@const section = sections.find((candidate) => candidate.id === wake.id)!}
        {@render updateReply(section, peek)}
      {/snippet}
    </RequestBackgroundGroup>
  {:else}
    <div
      class="min-w-0"
      data-message-id={entry.message.id}
      data-message-role={entry.message.role}
      data-message-index={messageIndex?.(entry.message.id)}
    >
      {@render messageContent(entry.message, false, null)}
    </div>
    {#if afterMessage}{@render afterMessage(entry.message.id)}{/if}
  {/if}
{/snippet}

<div class="min-w-0 space-y-6" data-live-request-conversation>
  <!-- Keep resident sources mounted when a new request arrives or history joins. -->
  {#each sections as section, sectionIndex (section.id)}
    <!-- A turn for the pinned prompt copy: it shows while this section's prompt is scrolled away. -->
    <div class="min-w-0 space-y-3" data-live-request-section={section.id} data-conversation-turn>
      {#each section.entries as entry, entryIndex (entryMountKey(entry))}
        {@const rendersLiveTailAfter = Boolean(
          livePeekTail &&
          livePeekTail.afterKey === entryMountKey(entry) &&
          !openUpdateRows[livePeekTail.rowId],
        )}
        {@const isLastRenderedEntry =
          sectionIndex === sections.length - 1 && entryIndex === section.entries.length - 1}
        {@const hasContentAfterEntry =
          !isLastRenderedEntry || rendersLiveTailAfter || trailingReplyTruncated || hasNewerRows}
        {@render renderEntry(entry, hasContentAfterEntry)}
        {#if rendersLiveTailAfter && livePeekTail}
          <!-- Its own Working row names the update it answers; settled, it is the surfaced answer. -->
          <div class="min-w-0" data-request-live-tail>
            {#if livePeekTail.kind === 'client'}
              <RequestReply
                {reasoningAsText}
                replyId={'surfaced-' + livePeekTail.section.id}
                messages={livePeekTail.section.messages}
                input={livePeekTail.section.input}
                isStreaming
                {streamingStartedAt}
                {agentId}
                {workspaceId}
                {messageContent}
                {afterMessage}
                {onCollapse}
                {messageIndex}
                {turnNumber}
                {visibleMessageIds}
                {quotedMessageIds}
                activityDetail={getUpdateRowPresentation(
                  livePeekTail.section.input,
                  updatePresentationContext,
                ).sender ?? source(livePeekTail.section.input)}
              >
                {#snippet triggerContent()}
                  {@render messageContent(livePeekTail.section.input, false, null)}
                {/snippet}
              </RequestReply>
            {:else}
              <RequestReply
                {reasoningAsText}
                replyId={livePeekTail.replyId}
                messages={livePeekTail.messages}
                input={null}
                isStreaming
                {streamingStartedAt}
                {agentId}
                {workspaceId}
                {messageContent}
                {afterMessage}
                {onCollapse}
                {messageIndex}
                {turnNumber}
                {visibleMessageIds}
                {quotedMessageIds}
                activityDetail={livePeekTail.senderLabel}
              />
            {/if}
          </div>
        {/if}
      {/each}
    </div>
  {/each}
</div>
