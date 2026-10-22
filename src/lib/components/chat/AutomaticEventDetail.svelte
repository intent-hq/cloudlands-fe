<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import type { AgentMessage, Workspace } from '$shared/types';
  import { extractAllContent } from '$shared/types';
  import ChatMessage from './ChatMessage.svelte';
  import EventWakeupBanner from './EventWakeupBanner.svelte';
  import { hasAutomaticMessageFailure, isEventWakeMessage } from './event-wake-summary';
  let { message, workspace }: { message: AgentMessage; workspace?: Workspace | null } = $props();
  const workspaceEvent = $derived(isEventWakeMessage(message));
  const metadata = $derived(
    message.metadata as ComponentProps<typeof EventWakeupBanner>['metadata'],
  );
</script>

<div
  class="min-w-0 max-w-full py-1"
  class:text-danger={hasAutomaticMessageFailure(message)}
  data-message-id={message.id}
  data-message-role="event"
  data-conversation-role={workspaceEvent ? 'event' : undefined}
>
  {#if workspaceEvent}
    <EventWakeupBanner
      {metadata}
      messageText={extractAllContent(message)}
      {workspace}
      embedded
      showAgentCards={false}
      suppressTopGap
    />
  {:else}
    <ChatMessage
      {message}
      {workspace}
      ownsMessageIdentity={false}
      expandAutomatic
      suppressAutomatedWakeTopSpacing
    />
  {/if}
</div>
