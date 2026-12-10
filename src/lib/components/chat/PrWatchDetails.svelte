<script lang="ts">
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import Fa from 'svelte-fa';
  import { faArrowUpRightFromSquare, faEyeSlash } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { formatInteger } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';

  let {
    title,
    reference,
    mergeRequest,
    readiness,
    checks,
    approvals,
    threads,
    updated,
    updatedTitle,
    pendingCount,
    canManage,
    actionsDisabled,
    canNavigate,
    onOpenInApp,
    onOpenExternal,
    onCheck,
    onStop,
  }: {
    title: string;
    reference: string;
    mergeRequest: boolean;
    readiness: string;
    checks?: string;
    approvals?: string;
    threads?: string;
    updated?: string;
    updatedTitle?: string;
    pendingCount: number;
    canManage: boolean;
    actionsDisabled: boolean;
    canNavigate: boolean;
    onOpenInApp: () => void;
    onOpenExternal: () => void;
    onCheck: () => void;
    onStop: () => void;
  } = $props();
</script>

<div class="flex min-h-0 flex-col" data-testid="monitored-pr-details">
  <WatchDetailsCard showFooter={canManage}>
    {#snippet header()}
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <h3
            class="type-body break-words font-medium text-foreground"
            data-testid="monitored-pr-title"
          >
            <Button
              variant="plain"
              truncateLabel={false}
              class="type-body h-auto w-full min-w-0 max-w-full shrink justify-start whitespace-normal break-words rounded-sm text-left decoration-muted-foreground/60 underline-offset-2 hover:underline focus-visible:outline-1 focus-visible:outline-ring disabled:cursor-default disabled:no-underline"
              disabled={!canNavigate}
              aria-label={mergeRequest
                ? `${m.chat_prWatchDetails_openMr_label()}: ${title}`
                : `${m.chat_prWatchDetails_openPr_label()}: ${title}`}
              data-testid="monitored-pr-open-in-app-action"
              onclick={onOpenInApp}>{title}</Button
            >
          </h3>
          <p
            class="type-body break-words text-muted-foreground"
            title={reference}
            data-testid="monitored-pr-reference"
          >
            {reference}
          </p>
        </div>
        <Button
          variant="ghost-light"
          size="icon-sm"
          class="shrink-0 rounded-full"
          disabled={!canNavigate}
          aria-label={m.chat_monitoredPrs_openInExternalBrowser_label()}
          tooltip={m.chat_monitoredPrs_openInExternalBrowser_label()}
          data-testid="monitored-pr-open-external-action"
          onclick={onOpenExternal}
        >
          <Fa icon={faArrowUpRightFromSquare} />
        </Button>
      </div>
    {/snippet}
    {#snippet children()}
      <div class="type-body space-y-0.5">
        <p class="text-foreground" data-testid="monitored-pr-readiness">{readiness}</p>
        {#if checks}<p class="text-muted-foreground">{checks}</p>{/if}
        {#if approvals}<p class="text-muted-foreground">{approvals}</p>{/if}
        {#if threads}<p class="text-muted-foreground">{threads}</p>{/if}
      </div>

      {#if pendingCount > 0 || updated}
        <div class="type-caption mt-3 flex flex-wrap gap-x-3 text-muted-foreground">
          {#if pendingCount > 0}
            <span data-testid="monitored-pr-pending">
              {pendingCount === 1
                ? m.chat_prWatchDetails_pending_one()
                : m.chat_prWatchDetails_pending_many({ count: formatInteger(pendingCount) })}
            </span>
          {/if}
          {#if updated}<span title={updatedTitle}>{updated}</span>{/if}
        </div>
      {/if}
    {/snippet}

    {#snippet footer()}
      {#if canManage}
        <Button
          variant="ghost-light"
          size="icon"
          class="shrink-0 rounded-full"
          disabled={actionsDisabled}
          aria-label={m.chat_prWatchDetails_stop_label()}
          tooltip={m.chat_prWatchDetails_stop_label()}
          data-testid="monitored-pr-cancel-action"
          onclick={onStop}
        >
          <Fa icon={faEyeSlash} />
        </Button>
        <Button
          variant="plain"
          class="h-(--control-height-medium) ml-auto w-auto rounded-full surface-inverse px-4 font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
          disabled={actionsDisabled}
          data-testid="monitored-pr-check-flush-action"
          onclick={onCheck}
        >
          {m.chat_prWatchDetails_check_label()}
        </Button>
      {/if}
    {/snippet}
  </WatchDetailsCard>
</div>
