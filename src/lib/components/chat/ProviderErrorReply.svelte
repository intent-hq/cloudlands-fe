<script lang="ts">
  /**
   * A provider error saved as the reply itself: the readable part reads as
   * prose, and codes, request IDs and message IDs wait behind Details.
   */
  import Fa from 'svelte-fa';
  import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import CopyButton from '$lib/components/ui/CopyButton.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import {
    CHAT_OPERATIONAL_ICON_CLASS,
    OPERATIONAL_EXPANDED_CONTENT_CLASS,
  } from './operational-disclosure-row';
  import type { ProviderErrorText } from './failure-text';

  let {
    error,
    workspaceId,
    class: className = '',
  }: { error: ProviderErrorText; workspaceId?: string; class?: string } = $props();
  let expanded = $state(false);
  const id = $props.id();
  const label = m.chat_failureRecovery_details_label();
</script>

{#snippet leading()}
  <Fa icon={faCircleExclamation} class="{CHAT_OPERATIONAL_ICON_CLASS} text-subtle opacity-50" />
{/snippet}
{#snippet summary()}
  <span class="type-body font-normal text-muted-foreground">{label}</span>
{/snippet}
{#snippet trailing()}
  {#if expanded}
    <CopyButton text={error.details} size="xs" label={m.chat_failureRecovery_copyDetails_label()} />
  {/if}
{/snippet}
{#snippet detailsBody()}
  <p class="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{error.details}</p>
{/snippet}

<div class="min-w-0" data-provider-error-reply>
  <div class="min-w-0 {className}">
    <MarkdownViewer content={error.summary} {workspaceId} />
  </div>
  <ChatOperationalRow
    {leading}
    {summary}
    {trailing}
    details={detailsBody}
    animateDetailsHeight
    interactive
    {expanded}
    controls={id}
    detailsId={id}
    ariaLabel={label}
    onclick={() => (expanded = !expanded)}
    detailsClass="{OPERATIONAL_EXPANDED_CONTENT_CLASS} pb-2 type-caption text-muted-foreground"
    testId="provider-error-details"
    class="mt-1"
  />
</div>
