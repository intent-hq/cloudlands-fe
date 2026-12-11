<script lang="ts">
  /**
   * AgentMessageAttributionHeader
   *
   * Subscription-style sender disclosure for agent-to-agent messages. Agent
   * navigation and disclosure are sibling actions so neither can activate the
   * other and the card never nests interactive controls. A sender in another
   * workspace also shows that workspace as a sibling chip; both open in the
   * sender's workspace when the viewer can see it.
   */
  import { faChevronDown, faSitemap } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import Fa from 'svelte-fa';
  import AgentAvatarWithState from '$features/agent/components/agent-avatar/AgentAvatarWithState.svelte';
  import { getAvatarStateForSession } from '$features/agent/components/agent-avatar/avatar-state';
  import {
    confirmLineageAttribution,
    getLineageMessageLinks,
    resolveLineageWorkspaceTitle,
    type AgentMessageAttribution,
  } from '$lib/utils/agent-message-attribution';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { selectIsGuestWindow } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
  import { selectLineageSenderVerified } from '$store/renderer/slices/principal/principal-selectors';
  import { getAgentAttentionRequest } from '$shared/utils/agent-attention';
  import {
    selectAgentProvider,
    selectAgentSession,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectPendingCount } from '$store/renderer/slices/permission/permission-selectors';
  import { m } from '$shared/paraglide/messages.js';
  import { getWorkspaceRouteContext } from '$lib/utils/workspace-route-context';
  import { handleLink } from '$features/navigation/link-handler';
  import { openMessageSender } from './open-message-sender';
  import {
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS,
    WAKE_INLINE_DISCLOSURE_ROW_CLASS,
  } from './subscription-disclosure';

  interface Props {
    attribution: AgentMessageAttribution;
    expanded: boolean;
    controlsId: string;
    ontoggle: () => void;
    subtle?: boolean;
    /** Pinned controls return to the source instead of navigating or expanding. */
    onPinnedActivate?: () => void;
    /** While pinned, the sender still opens its agent; the rest returns to the source. */
    senderNavigates?: boolean;
    /** Explicit identity fallback for isolated surfaces before the sender session is available. */
    specialist?: string | null;
    /** Read-only transcripts show the sender without navigation. */
    readOnly?: boolean;
    /** Workspace owning the viewed conversation (route workspace when omitted). */
    conversationWorkspaceId?: string | null;
    /** Hide the expand/collapse toggle when rendered inside an already-opened update body. */
    showToggle?: boolean;
    /** Render only when the confirmed attribution is cross-workspace (`lineage` or `chief`). */
    crossWorkspaceOnly?: boolean;
    /** Optional class name */
    class?: string;
  }

  let {
    attribution,
    expanded,
    controlsId,
    ontoggle,
    subtle = false,
    onPinnedActivate,
    senderNavigates = false,
    specialist = null,
    readOnly = false,
    conversationWorkspaceId = null,
    showToggle = true,
    crossWorkspaceOnly = false,
    class: className = '',
  }: Props = $props();

  const workspaceId = getWorkspaceRouteContext()?.workspaceId ?? undefined;
  // The component is keyed by message sender in the transcript. Initialize all
  // selector readables once so identity and semantic state stay live while the
  // message row remains mounted.
  // svelte-ignore state_referenced_locally -- selector readables are init-time only; instances are keyed by sender id.
  const senderSession$ = selectAgentSession(attribution.fromAgentId);
  // svelte-ignore state_referenced_locally -- selector readables are init-time only; instances are keyed by sender id.
  const senderPermissionCount$ = selectPendingCount(attribution.fromAgentId);
  // svelte-ignore state_referenced_locally -- selector readables are init-time only; instances are keyed by sender id.
  const senderProvider$ = selectAgentProvider(attribution.fromAgentId);
  const senderSpecialist = $derived(
    specialist ??
      $senderSession$?.metadata?.specialist ??
      $senderSession$?.agentMetadata?.specialist ??
      null,
  );
  // svelte-ignore state_referenced_locally -- selector readables are init-time only; instances are keyed by sender id.
  const senderWorkspace$ = selectWorkspaceById(
    attribution.kind === 'lineage' ? attribution.fromWorkspaceId : '',
  );
  // Show the workspace chip and its cross-workspace links only when the daemon
  // verifies lineage senders and the conversation and sender agent agree.
  const lineageSenderVerified$ = selectLineageSenderVerified();
  const shown = $derived(
    confirmLineageAttribution(attribution, {
      lineageSenderVerified: $lineageSenderVerified$,
      conversationWorkspaceId: conversationWorkspaceId ?? workspaceId,
      senderAgentWorkspaceId: $senderSession$?.workspaceId,
    }),
  );
  const displayName = $derived(
    shown.kind === 'chief' ? m.layout_chiefCard_title() : shown.displayName,
  );
  const isGuestWindow$ = selectIsGuestWindow();
  const lineageWorkspaceTitle = $derived(
    shown.kind === 'lineage'
      ? resolveLineageWorkspaceTitle(
          shown,
          $senderWorkspace$?.title,
          m.layout_workspaceTabStrip_untitled_label(),
        )
      : '',
  );
  const lineageLinks = $derived(
    shown.kind === 'lineage'
      ? getLineageMessageLinks(shown, {
          workspaceKnown: !!$senderWorkspace$,
          readOnly: readOnly || $isGuestWindow$,
        })
      : null,
  );
  const senderAttentionRequest = $derived(getAgentAttentionRequest($senderSession$));
  const senderAvatarState = $derived(
    getAvatarStateForSession($senderSession$, {
      hasPermissionRequest: $senderPermissionCount$ > 0,
      attentionKind: senderAttentionRequest?.kind ?? null,
    }),
  );

  function handleClick(e: MouseEvent) {
    if (onPinnedActivate && !senderNavigates) {
      e.preventDefault();
      e.stopPropagation();
      onPinnedActivate();
      return;
    }
    void openMessageSender(e, shown, workspaceId);
  }

  function handleToggle(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    (onPinnedActivate ?? ontoggle)();
  }

  async function handleLineageLink(event: MouseEvent, url: string | undefined) {
    event.preventDefault();
    event.stopPropagation();
    if (onPinnedActivate && !senderNavigates) {
      onPinnedActivate();
      return;
    }
    if (!url) return;
    await handleLink(url, { workspaceId, event });
  }

  async function handleSourceClick(event: MouseEvent) {
    await openMessageSender(event, shown, workspaceId);
  }
</script>

{#snippet lineageSender(name: string)}
  <span
    class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
    aria-hidden="true"
    data-testid="agent-message-avatar-column"
    data-agent-message-leading-identity
  >
    <AgentAvatarWithState
      agentId={shown.fromAgentId}
      specialist={senderSpecialist}
      provider={$senderProvider$}
      state={senderAvatarState}
      variant="standard"
    />
  </span>
  <span
    class="min-w-0 font-normal wrap-anywhere whitespace-normal text-muted-foreground"
    data-testid="agent-message-actor-name"
  >
    {name}
  </span>
{/snippet}

{#snippet lineageWorkspace()}
  <Fa icon={faSitemap} size="12" class="shrink-0 opacity-60" />
  <span class="sr-only"
    >{m.chat_msgAttribution_fromWorkspace_ariaLabel({ workspace: lineageWorkspaceTitle })}</span
  >
  <span class="min-w-0 truncate" aria-hidden="true" data-testid="agent-message-workspace-title"
    >{lineageWorkspaceTitle}</span
  >
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events (pinned activation also lives on the sibling buttons) -->
<!-- svelte-ignore a11y_no_static_element_interactions (only enlarges the pinned buttons' hit area) -->
{#if !crossWorkspaceOnly || shown.kind === 'lineage' || shown.kind === 'chief'}
  <div
    class={cn(
      subtle ? WAKE_INLINE_DISCLOSURE_ROW_CLASS : SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
      subtle ? '[&_[data-slot=button]]:h-auto!' : 'h-auto! py-1.5! [&_[data-slot=button]]:h-auto!',
      className,
    )}
    data-testid="agent-message-disclosure-header"
    onclick={onPinnedActivate ? () => onPinnedActivate?.() : undefined}
  >
    {#if shown.kind === 'lineage'}
      <span
        class="flex min-w-0 shrink items-center gap-x-2 gap-y-1 flex-wrap"
        style={showToggle ? 'max-width: calc(100% - 2.5rem);' : undefined}
      >
        {#if lineageLinks || onPinnedActivate}
          <Button
            type="button"
            variant="plain"
            class="{SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} flex min-h-6 max-w-full min-w-0 shrink cursor-pointer items-center gap-2 rounded border-none bg-transparent p-0 text-left font-[inherit] whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            truncateLabel={false}
            onclick={(event: MouseEvent) => handleLineageLink(event, lineageLinks?.agentUrl)}
            ondblclick={(event: MouseEvent) => event.stopPropagation()}
            title={onPinnedActivate && !senderNavigates
              ? m.chat_stickyMessageHeader_scrollToPrevious_title()
              : m.chat_msgAttribution_openWorkspaceAgent_title({
                  name: shown.displayName,
                  workspace: lineageWorkspaceTitle,
                })}
            data-testid="agent-message-attribution"
          >
            {@render lineageSender(shown.displayName)}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="compact"
            class="h-auto! min-h-6 max-w-full min-w-0 shrink gap-1.5 rounded px-2 py-0.5 type-caption text-muted-foreground!"
            onclick={(event: MouseEvent) => handleLineageLink(event, lineageLinks?.workspaceUrl)}
            ondblclick={(event: MouseEvent) => event.stopPropagation()}
            title={onPinnedActivate && !senderNavigates
              ? m.chat_stickyMessageHeader_scrollToPrevious_title()
              : m.chat_msgAttribution_openWorkspace_title({ workspace: lineageWorkspaceTitle })}
            data-testid="agent-message-workspace"
            data-workspace-id={shown.fromWorkspaceId}
          >
            {@render lineageWorkspace()}
          </Button>
        {:else}
          <span
            class="{SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} flex min-h-6 max-w-full min-w-0 items-center gap-2 text-left"
            data-testid="agent-message-attribution"
          >
            {@render lineageSender(shown.displayName)}
          </span>
          <span
            class="flex min-h-6 max-w-full min-w-0 items-center gap-1.5 rounded border border-border px-2 py-0.5 type-caption text-muted-foreground"
            data-testid="agent-message-workspace"
            data-workspace-id={shown.fromWorkspaceId}
          >
            {@render lineageWorkspace()}
          </span>
        {/if}
      </span>
    {:else if shown.kind === 'chief' && shown.sourceUrl && (!onPinnedActivate || senderNavigates)}
      <a
        class="flex min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded text-left font-[inherit] text-muted-foreground no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={showToggle ? 'max-width: calc(100% - 2.5rem);' : undefined}
        href={shown.sourceUrl}
        onclick={handleSourceClick}
        ondblclick={(event) => event.stopPropagation()}
        title={m.chat_msgAttribution_openSource_title()}
        data-testid="agent-message-attribution"
      >
        <span
          class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
          aria-hidden="true"
          data-testid="agent-message-avatar-column"
          data-agent-message-leading-identity
        >
          <AgentAvatarWithState
            agentId={shown.fromAgentId}
            specialist={senderSpecialist}
            provider={$senderProvider$}
            state={senderAvatarState}
            variant="standard"
          />
        </span>
        <span
          class="{subtle
            ? 'truncate font-medium'
            : 'font-normal wrap-anywhere whitespace-normal'} min-w-0 text-muted-foreground"
        >
          {displayName}
        </span>
      </a>
    {:else if shown.kind === 'chief'}
      <span
        class="flex min-w-0 shrink-0 items-center gap-2 text-left font-[inherit] text-muted-foreground"
        style={showToggle ? 'max-width: calc(100% - 2.5rem);' : undefined}
        data-testid="agent-message-attribution"
      >
        <span
          class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
          aria-hidden="true"
          data-testid="agent-message-avatar-column"
          data-agent-message-leading-identity
        >
          <AgentAvatarWithState
            agentId={shown.fromAgentId}
            specialist={senderSpecialist}
            provider={$senderProvider$}
            state={senderAvatarState}
            variant="standard"
          />
        </span>
        <span
          class="{subtle
            ? 'truncate font-medium'
            : 'font-normal wrap-anywhere whitespace-normal'} min-w-0 text-muted-foreground"
        >
          {displayName}
        </span>
      </span>
    {:else}
      <Button
        type="button"
        variant="plain"
        class="{subtle
          ? 'type-caption'
          : SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} flex min-h-6 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded border-none bg-transparent p-0 text-left font-[inherit] whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        truncateLabel={false}
        style="max-width: calc(100% - 2.5rem);"
        onclick={handleClick}
        ondblclick={(event) => event.stopPropagation()}
        title={onPinnedActivate && !senderNavigates
          ? m.chat_stickyMessageHeader_scrollToPrevious_title()
          : m.chat_msgAttribution_openAgent_title({ name: displayName })}
        data-testid="agent-message-attribution"
      >
        <span
          class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
          aria-hidden="true"
          data-testid="agent-message-avatar-column"
          data-agent-message-leading-identity
        >
          <AgentAvatarWithState
            agentId={shown.fromAgentId}
            specialist={senderSpecialist}
            provider={$senderProvider$}
            state={senderAvatarState}
            variant="standard"
          />
        </span>
        <span
          class="{subtle
            ? 'truncate font-medium'
            : 'font-normal wrap-anywhere whitespace-normal'} min-w-0 text-muted-foreground"
          data-testid="agent-message-actor-name"
        >
          {displayName}
        </span>
      </Button>
    {/if}
    {#if showToggle}
      <Button
        type="button"
        variant="plain"
        class="{subtle
          ? 'type-caption'
          : SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} flex min-h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded border-none bg-transparent p-0 text-left font-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onclick={handleToggle}
        ondblclick={(event) => event.stopPropagation()}
        aria-expanded={onPinnedActivate ? undefined : expanded}
        aria-controls={onPinnedActivate ? undefined : controlsId}
        aria-label={onPinnedActivate
          ? m.chat_stickyMessageHeader_scrollToPrevious_title()
          : m.chat_msgAttribution_sentMessage_after()}
        data-testid="agent-message-disclosure-toggle"
      >
        <span class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap">
          <span class="min-w-0 shrink truncate" data-testid="agent-message-status">
            {m.chat_msgAttribution_sentMessage_after()}
          </span>
        </span>
        {#if !subtle}<span
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center"
            data-testid="agent-message-chevron-column"
          >
            <Fa
              icon={faChevronDown}
              size={16}
              class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expanded
                ? ''
                : 'rotate-90'}"
            />
          </span>{/if}
      </Button>
    {/if}
  </div>
{/if}
