<script lang="ts">
  import type { AgentMessage, Workspace } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { handleLink } from '$features/navigation/link-handler';
  import { getPrMonitorWakeUrl } from '$lib/utils/pr-monitor-wake-attribution';
  import { isMergeRequest } from '$lib/utils/review-monitor-presentation';
  import { Button } from '$lib/components/ui/button';
  import Fa from 'svelte-fa';
  import { faArrowUpRightFromSquare, faCircleExclamation } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { automaticInputRow } from './automatic-input-row';
  import { getAutomatedWakePresentation } from './automated-wake-presentation';
  import { hasAutomaticMessageFailure } from './event-wake-summary';
  import { provideOpenedUpdateBody } from './opened-update-context';
  import AutomaticEventDetail from './AutomaticEventDetail.svelte';
  import WatchDetailsCard from './WatchDetailsCard.svelte';

  let { message, workspace }: { message: AgentMessage; workspace?: Workspace | null } = $props();
  provideOpenedUpdateBody();
  const row = $derived(automaticInputRow(message));
  const wake = $derived(getAutomatedWakePresentation(message));
  const review = $derived(wake?.kind === 'pr' ? wake.attribution : null);
  const reviewUrl = $derived(review ? getPrMonitorWakeUrl(review) : undefined);
  const reviewLabel = $derived(
    review && isMergeRequest(review)
      ? m.chat_prWatchDetails_openMr_label()
      : m.chat_prWatchDetails_openPr_label(),
  );
  const failed = $derived(hasAutomaticMessageFailure(message));
  // A hook's own message is authored; only daemon transport (API calls, raw results) stays hidden.
  const TRANSPORT = /\bws\.[a-z]+\.[a-zA-Z]+\(|\bResult:\s*\{/;
  const authoredBody = $derived(
    wake?.kind === 'hook'
      ? wake.bodyText
          .split(/\n\s*\n/)
          .filter((paragraph) => paragraph.trim() && !TRANSPORT.test(paragraph))
          .join('\n\n')
          .trim()
      : '',
  );
  const status = $derived.by(() => {
    if (failed && wake) return m.agentOverview_hierarchyGraph_statusFailed_label();
    if (wake?.kind === 'hook') {
      if (wake.state === 'active') return m.chat_hookWakeAttribution_wokeAgentStillActive_after();
      if (wake.state === 'retired') return m.chat_hookWakeAttribution_wokeAgentRetired_after();
      return m.chat_hookWakeAttribution_wokeAgent_after();
    }
    if (wake?.kind !== 'script') return undefined;
    switch (wake.attribution.result?.outcome ?? wake.attribution.reason) {
      case 'succeeded':
        return m.chat_toolCall_success_label();
      case 'failed':
        return m.agentOverview_hierarchyGraph_statusFailed_label();
      case 'cancelled':
        return m.workspace_taskStatus_cancelled_label();
      case 'interrupted':
        return m.chat_interruptionNotice_label();
      case 'finished':
        return m.chat_scriptMonitor_finished_description();
      case 'ttl-expired':
        return m.chat_scriptMonitor_expired_description();
      case 'output-match':
        return m.chat_scriptMonitor_matched_description();
      case 'line-count':
        return m.chat_scriptMonitor_counted_description();
    }
  });

  function openReview() {
    if (!reviewUrl) return;
    void handleLink(reviewUrl, {
      workspaceId: workspace?.id ? WorkspaceId(String(workspace.id)) : undefined,
      forceExternal: true,
    });
  }
</script>

{#snippet reviewAction()}
  <Button
    variant="secondary"
    size="sm"
    disabled={!reviewUrl}
    aria-label={reviewLabel}
    tooltip={m.chat_monitoredPrs_openInExternalBrowser_label()}
    onclick={openReview}
  >
    {#snippet leadingIcon()}<Fa icon={faArrowUpRightFromSquare} />{/snippet}
    {reviewLabel}
  </Button>
{/snippet}

{#snippet failedHeader()}
  <h3 class="type-body break-words font-medium text-foreground">{row.title}</h3>
  <p class="type-body flex min-w-0 items-center gap-1.5 break-words text-muted-foreground">
    <span class="inline-flex shrink-0 text-danger" aria-hidden="true" data-recorded-update-failure>
      <Fa icon={faCircleExclamation} size={14} class="size-3.5!" />
    </span>
    {status}
  </p>
{/snippet}

<WatchDetailsCard
  title={row.title}
  subtitle={status}
  header={failed && wake ? failedHeader : undefined}
  footer={review ? reviewAction : undefined}
>
  {#if !wake}
    <AutomaticEventDetail {message} {workspace} ownsMessageIdentity={false} subtle />
  {:else if authoredBody}
    <p class="type-body whitespace-pre-wrap break-words text-foreground">{authoredBody}</p>
  {/if}
</WatchDetailsCard>
