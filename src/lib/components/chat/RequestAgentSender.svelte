<script lang="ts">
  import { faSitemap } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { Button } from '$lib/components/ui/button';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { handleLink } from '$features/navigation/link-handler';
  import { m } from '$shared/paraglide/messages.js';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import {
    confirmLineageAttribution,
    getLineageMessageLinks,
    resolveLineageWorkspaceTitle,
    type AgentMessageAttribution,
  } from '$lib/utils/agent-message-attribution';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectIsGuestWindow } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
  import { selectLineageSenderVerified } from '$store/renderer/slices/principal/principal-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import UpdateSourceAvatar from './UpdateSourceAvatar.svelte';
  import { openMessageSender } from './open-message-sender';

  interface Props {
    attribution: AgentMessageAttribution;
    conversationWorkspaceId?: string | null;
    readOnly?: boolean;
  }

  let { attribution, conversationWorkspaceId = null, readOnly = false }: Props = $props();

  // Keyed by sender id + workspace id in ChatMessage so init-time subscriptions stay bound.
  // svelte-ignore state_referenced_locally -- keyed by sender identity at call site.
  const senderSession$ = selectAgentSession(attribution.fromAgentId);
  // svelte-ignore state_referenced_locally -- keyed by sender workspace at call site.
  const senderWorkspace$ = selectWorkspaceById(
    attribution.kind === 'lineage' ? attribution.fromWorkspaceId : '',
  );
  const lineageSenderVerified$ = selectLineageSenderVerified();
  const isGuestWindow$ = selectIsGuestWindow();

  const shown = $derived(
    confirmLineageAttribution(attribution, {
      lineageSenderVerified: $lineageSenderVerified$,
      conversationWorkspaceId,
      senderAgentWorkspaceId: $senderSession$?.workspaceId,
    }),
  );
  const displayName = $derived(
    shown.kind === 'chief' ? m.layout_chiefCard_title() : shown.displayName,
  );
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
  const canNavigatePlain = $derived(
    !readOnly && !$isGuestWindow$ && (shown.kind !== 'chief' || !!shown.sourceUrl),
  );

  async function handleLineageClick(event: MouseEvent, url: string | undefined) {
    event.preventDefault();
    event.stopPropagation();
    if (!url) return;
    await handleLink(url, {
      workspaceId: conversationWorkspaceId ? WorkspaceId(conversationWorkspaceId) : undefined,
      event,
    });
  }
</script>

{#snippet lineageWorkspace()}
  <Fa icon={faSitemap} size="12" class="shrink-0 opacity-60" />
  <span class="sr-only"
    >{m.chat_msgAttribution_fromWorkspace_ariaLabel({ workspace: lineageWorkspaceTitle })}</span
  >
  <span class="min-w-0 truncate" aria-hidden="true" data-testid="request-agent-workspace-title"
    >{lineageWorkspaceTitle}</span
  >
{/snippet}

<div
  class="type-caption mb-1 flex min-w-0 flex-wrap items-center gap-1.5 text-subtle"
  data-testid="request-agent-sender"
>
  <span class="shrink-0" aria-hidden="true"><UpdateSourceAvatar agentId={shown.fromAgentId} /></span
  >
  {#if shown.kind === 'lineage'}
    {#if lineageLinks}
      <Button
        type="button"
        variant="plain"
        class="type-caption h-auto! min-w-0 cursor-pointer rounded p-0 text-subtle hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        title={m.chat_msgAttribution_openWorkspaceAgent_title({
          name: shown.displayName,
          workspace: lineageWorkspaceTitle,
        })}
        onclick={(event: MouseEvent) => void handleLineageClick(event, lineageLinks.agentUrl)}
        ondblclick={(event: MouseEvent) => event.stopPropagation()}
        data-testid="request-agent-sender-link"
      >
        <span class="truncate">{shown.displayName}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="compact"
        class="type-caption h-auto! min-h-5 max-w-full min-w-0 shrink gap-1 rounded px-1.5 py-0 text-muted-foreground!"
        title={m.chat_msgAttribution_openWorkspace_title({ workspace: lineageWorkspaceTitle })}
        onclick={(event: MouseEvent) => void handleLineageClick(event, lineageLinks.workspaceUrl)}
        ondblclick={(event: MouseEvent) => event.stopPropagation()}
        data-testid="request-agent-sender-workspace"
        data-workspace-id={shown.fromWorkspaceId}
      >
        {@render lineageWorkspace()}
      </Button>
    {:else}
      <span class="truncate" use:truncatedTitle={shown.displayName}>{shown.displayName}</span>
      <span
        class="type-caption flex min-h-5 max-w-full min-w-0 items-center gap-1 rounded border border-border px-1.5 py-0 text-muted-foreground"
        data-testid="request-agent-sender-workspace"
        data-workspace-id={shown.fromWorkspaceId}
      >
        {@render lineageWorkspace()}
      </span>
    {/if}
  {:else if !canNavigatePlain}
    <span class="truncate" use:truncatedTitle={displayName}>{displayName}</span>
  {:else}
    <Button
      type="button"
      variant="plain"
      class="type-caption h-auto! min-w-0 cursor-pointer rounded p-0 text-subtle hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      title={m.chat_msgAttribution_openAgent_title({ name: displayName ?? '' })}
      onclick={(event: MouseEvent) =>
        void openMessageSender(
          event,
          shown,
          conversationWorkspaceId ? WorkspaceId(conversationWorkspaceId) : undefined,
        )}
      ondblclick={(event: MouseEvent) => event.stopPropagation()}
      data-testid="request-agent-sender-link"
    >
      <span class="truncate">{displayName}</span>
    </Button>
  {/if}
</div>
