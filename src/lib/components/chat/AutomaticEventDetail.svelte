<script lang="ts">
  import { m } from '$shared/paraglide/messages.js';
  import type { ComponentProps } from 'svelte';
  import type { AgentMessage, Workspace } from '$shared/types';
  import { extractAllContent } from '$shared/types';
  import ChatMessage from './ChatMessage.svelte';
  import EventWakeupBanner from './EventWakeupBanner.svelte';
  import { hasAutomaticMessageFailure, isEventWakeMessage } from './event-wake-summary';
  let {
    message,
    workspace,
    ownsMessageIdentity = true,
    expandAutomatic = true,
    subtle = false,
  }: {
    message: AgentMessage;
    workspace?: Workspace | null;
    ownsMessageIdentity?: boolean;
    expandAutomatic?: boolean;
    subtle?: boolean;
  } = $props();
  const noticeText = $derived(extractAllContent(message));
  const systemNotice = $derived(/^\[SYSTEM (?:NOTICE|NOTE)\]/.test(noticeText));
  const archivedWatches = $derived(
    systemNotice && /workspace was archived/.test(noticeText) && /watch|monitor/.test(noticeText),
  );
  const watchReferences = $derived(
    archivedWatches
      ? [
          ...noticeText.matchAll(
            /PR monitor ([^,]+?)(?=, (?:PR monitor |hook ")|\. If |$)|hook "([^"]+)"/g,
          ),
        ].map((match) => match[1] ?? match[2])
      : [],
  );
  const plainNotice = $derived(
    noticeText
      .replace(/^\[SYSTEM (?:NOTICE|NOTE)\]\s*/, '')
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => !/ws\.[a-z]|re-arm|re-register/.test(sentence))
      .join(' '),
  );
  const workspaceEvent = $derived(isEventWakeMessage(message));
  const metadata = $derived(
    message.metadata as ComponentProps<typeof EventWakeupBanner>['metadata'],
  );
</script>

<div
  class="min-w-0 max-w-full py-1"
  class:text-danger={hasAutomaticMessageFailure(message)}
  data-message-id={ownsMessageIdentity ? message.id : undefined}
  data-message-role={ownsMessageIdentity ? 'event' : undefined}
  data-conversation-role={workspaceEvent ? 'event' : undefined}
>
  {#if systemNotice}
    <div class="type-body space-y-2 break-words text-muted-foreground">
      <p class="text-foreground">
        {archivedWatches
          ? m.chat_watchDetails_archived_description()
          : plainNotice || m.chat_watchDetails_notice_label()}
      </p>
      {#each watchReferences as reference}<p>{reference}</p>{/each}
    </div>
  {:else if workspaceEvent}
    <EventWakeupBanner
      {metadata}
      messageText={extractAllContent(message)}
      {workspace}
      asDivider
      embedded
      showAgentCards={false}
      suppressTopGap
      {subtle}
      integrated
    />
  {:else}
    <ChatMessage
      {message}
      {workspace}
      ownsMessageIdentity={false}
      {expandAutomatic}
      subtleAutomatic={subtle}
      suppressAutomatedWakeTopSpacing
    />
  {/if}
</div>
