<script lang="ts">
  import { monitorAccessibleLabel } from '$lib/utils/review-monitor-presentation';
  import { extractAllContent, type AgentMessage, type Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
  import { getUserMessagePreviewText } from '$lib/utils/user-message-presentation';
  import { mentionTokensToText } from '$lib/services/mentions/registry';
  import { getPrMonitorWakeChipLabel } from '$lib/utils/pr-monitor-wake-attribution';
  import { getAutomatedWakePresentation } from './automated-wake-presentation';
  import { isEventWakeMessage } from './event-wake-summary';
  import EventWakeupBanner from './EventWakeupBanner.svelte';
  import AgentMessageAttributionHeader from './AgentMessageAttributionHeader.svelte';
  import AutomatedWakeCardHeader from './AutomatedWakeCardHeader.svelte';
  import {
    SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
    SUBSCRIPTION_CARD_SURFACE_CLASS,
  } from './subscription-disclosure';
  import PinnedUserPrompt from './PinnedUserPrompt.svelte';
  import type { ComponentProps } from 'svelte';
  import { selectCollapseIntermediateOutput } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { canonicalImageMimeType } from './input/image-attachment-format';
  import { resolveAttachmentImageUrl } from './attachment-image-url';

  interface Props {
    message: AgentMessage;
    surface?: 'user' | 'subscription';
    workspace?: Workspace | null;
    onActivate: () => void;
    /** The agent sender's name opens that agent instead of returning to the source. */
    senderNavigates?: boolean;
  }

  let {
    message,
    surface = 'user',
    workspace = null,
    onActivate,
    senderNavigates = false,
  }: Props = $props();
  const eventWake = $derived(isEventWakeMessage(message));
  const attribution = $derived(getAgentMessageAttribution(message.metadata));
  const wake = $derived(getAutomatedWakePresentation(message));
  const text = $derived.by(() => {
    const body = mentionTokensToText(
      getUserMessagePreviewText(message, workspace?.ownerPrincipalId),
    );
    if (attribution) {
      const name =
        attribution.kind === 'chief' ? m.layout_chiefCard_title() : attribution.displayName;
      return m.events_activity_nameSentMessage_label({ name });
    }
    if (wake) {
      const repo =
        workspace?.repositoryOwner && workspace?.repositoryName
          ? `${workspace.repositoryOwner}/${workspace.repositoryName}`
          : undefined;
      const label =
        wake.kind === 'hook'
          ? wake.attribution.displayName
          : wake.kind === 'script'
            ? wake.attribution.scriptName
            : monitorAccessibleLabel(
                getPrMonitorWakeChipLabel(wake.attribution, repo),
                wake.attribution,
              );
      return label;
    }
    if (body.trim()) return body.trim();
    const attachment = message.contentBlocks?.find(
      (block) => block.type === 'image' || block.type === 'file',
    );
    if (attachment?.type === 'file' && attachment.fileName) return attachment.fileName;
    if (attachment?.type === 'image') {
      return m.chat_chatMessage_attachedImage_fallback({ number: '1' });
    }
    return m.chat_shared_context_fallback();
  });

  const condensed$ = selectCollapseIntermediateOutput();
  // Condensed view: an image-only request pins as its thumbnails.
  const pinnedImages = $derived(
    $condensed$ &&
      !attribution &&
      !wake &&
      !eventWake &&
      !mentionTokensToText(getUserMessagePreviewText(message, workspace?.ownerPrincipalId)).trim()
      ? (message.contentBlocks ?? []).filter((block) => block.type === 'image').slice(0, 4)
      : [],
  );
  let resolvedImages = $state<Record<string, string>>({});
  $effect(() => {
    const workspaceId = workspace?.id ? String(workspace.id) : undefined;
    if (!workspaceId) return;
    for (const block of pinnedImages) {
      const attachmentId = block.attachmentId;
      if (!attachmentId || resolvedImages[attachmentId]) continue;
      void resolveAttachmentImageUrl(workspaceId, attachmentId).then((url) => {
        if (url) resolvedImages = { ...resolvedImages, [attachmentId]: url };
      });
    }
  });
  const imageSources = $derived(
    pinnedImages.flatMap((block) => {
      if (block.attachmentId) {
        const url = resolvedImages[block.attachmentId];
        return url ? [url] : [];
      }
      return block.data
        ? [`data:${canonicalImageMimeType(block.mimeType)};base64,${block.data}`]
        : [];
    }),
  );
</script>

{#if eventWake}
  <EventWakeupBanner
    metadata={message.metadata as ComponentProps<typeof EventWakeupBanner>['metadata']}
    messageText={extractAllContent(message)}
    {workspace}
    onPinnedActivate={onActivate}
  />
{:else if attribution || wake}
  <div
    class="pointer-events-auto {SUBSCRIPTION_CARD_CONTAINMENT_CLASS} {SUBSCRIPTION_CARD_SURFACE_CLASS}"
    data-testid="pinned-user-prompt"
    title={text}
  >
    {#if attribution}
      {#key attribution.fromAgentId}
        <AgentMessageAttributionHeader
          {attribution}
          expanded={false}
          controlsId=""
          conversationWorkspaceId={workspace?.id ? String(workspace.id) : null}
          ontoggle={onActivate}
          onPinnedActivate={onActivate}
          {senderNavigates}
        />
      {/key}
    {:else if wake}
      <AutomatedWakeCardHeader
        presentation={wake}
        expanded={false}
        controlsId=""
        {workspace}
        ontoggle={onActivate}
        onPinnedActivate={onActivate}
      />
    {/if}
  </div>
{:else}
  <PinnedUserPrompt {text} {surface} {onActivate} images={imageSources} />
{/if}
