<script lang="ts">
  import { observeOverflow, truncatedTitle } from '$lib/actions/observe-overflow';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  /**
   * AutomatedWakeCardHeader
   *
   * The whole header bar is a toggle hit-target for the disclosure; the
   * chevron button carries the disclosure semantics (aria-expanded /
   * aria-controls) and keyboard activation. The PR chip stays a sibling
   * interactive control — the row handler ignores clicks originating from
   * any button so neither action can activate the other and the card never
   * nests interactive controls.
   */
  import Fa from 'svelte-fa';
  import { faGitlab } from '@fortawesome/free-brands-svg-icons';
  import { isMergeRequest, monitorAccessibleLabel } from '$lib/utils/review-monitor-presentation';
  import {
    faBolt,
    faChevronDown,
    faCodePullRequest,
    faTerminal,
  } from '@fortawesome/free-solid-svg-icons';
  import type { Workspace } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { handleLink } from '$features/navigation/link-handler';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { formatTime } from '$lib/i18n/format';
  import {
    getPrMonitorWakeChipLabel,
    getPrMonitorWakeUrl,
  } from '$lib/utils/pr-monitor-wake-attribution';
  import type { AutomatedWakePresentation } from './automated-wake-presentation';
  import { openMonitoredScript } from '$features/script-monitor/open-monitored-script';
  import * as Menu from '$lib/components/ui/menu';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import {
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
    SUBSCRIPTION_ICON_BUTTON_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    WAKE_INLINE_DISCLOSURE_ROW_CLASS,
  } from './subscription-disclosure';

  interface Props {
    presentation: AutomatedWakePresentation;
    expanded: boolean;
    controlsId: string;
    workspace?: Workspace | null;
    ontoggle: () => void;
    subtle?: boolean;
    plain?: boolean;
    /** Condensed hosts name a finished script's result instead of its delivery. */
    resultStatus?: boolean;
    timestamp?: string;
    /** Pinned controls return to the source instead of navigating or expanding. */
    onPinnedActivate?: () => void;
  }

  let {
    presentation,
    expanded,
    controlsId,
    workspace = null,
    ontoggle,
    subtle = false,
    plain = false,
    resultStatus = false,
    timestamp,
    onPinnedActivate,
  }: Props = $props();
  let hookNameOverflow = $state(false);
  const workspaceRepo = $derived(
    workspace?.repositoryOwner && workspace?.repositoryName
      ? `${workspace.repositoryOwner}/${workspace.repositoryName}`
      : undefined,
  );
  const scriptResultLabel = $derived.by(() => {
    if (presentation.kind !== 'script') return undefined;
    switch (presentation.attribution.result?.outcome) {
      case 'succeeded':
        return m.chat_toolCall_success_label();
      case 'failed':
        return m.agentOverview_hierarchyGraph_statusFailed_label();
      case 'cancelled':
        return m.workspace_taskStatus_cancelled_label();
      case 'interrupted':
        return m.chat_interruptionNotice_label();
    }
    return undefined;
  });
  const statusLabel = $derived.by(() => {
    if (presentation.kind === 'script') {
      // The full transcript card keeps its delivery status; condensed rows name the result.
      if (scriptResultLabel && (subtle || plain || resultStatus)) return scriptResultLabel;
      switch (presentation.attribution.reason) {
        case 'finished':
          return m.chat_scriptMonitor_finished_description();
        case 'ttl-expired':
          return m.chat_scriptMonitor_expired_description();
        case 'output-match':
          return m.chat_scriptMonitor_matched_description();
        case 'line-count':
          return m.chat_scriptMonitor_counted_description();
      }
    }
    if (presentation.kind === 'pr') return m.chat_prMonitorWakeAttribution_wokeAgent_after();
    if (presentation.state === 'active') {
      return m.chat_hookWakeAttribution_wokeAgentStillActive_after();
    }
    if (presentation.state === 'retired') {
      return m.chat_hookWakeAttribution_wokeAgentRetired_after();
    }
    return m.chat_hookWakeAttribution_wokeAgent_after();
  });
  const inlineStatus = $derived(
    presentation.kind === 'script'
      ? (scriptResultLabel ??
          (presentation.attribution.reason === 'finished'
            ? m.events_activity_partFinished_label().trim()
            : statusLabel))
      : '',
  );

  function openPr(event: MouseEvent) {
    if (presentation.kind !== 'pr') return;
    event.stopPropagation();
    if (onPinnedActivate) {
      onPinnedActivate();
      return;
    }
    if (getPrMonitorWakeUrl(presentation.attribution))
      void handleLink(getPrMonitorWakeUrl(presentation.attribution), {
        workspaceId: workspace?.id ? WorkspaceId(String(workspace.id)) : undefined,
        forceExternal: true,
      });
  }

  function openScript(event: MouseEvent) {
    if (presentation.kind !== 'script') return;
    event.stopPropagation();
    if (onPinnedActivate) {
      onPinnedActivate();
      return;
    }
    showScript('pane');
  }

  function showScript(placement: 'pane' | 'bottom') {
    if (presentation.kind !== 'script') return;
    const { workspaceId, scriptId, scriptName, remoteAgentId } = presentation.attribution;
    void openMonitoredScript(workspaceId, scriptId, scriptName, placement, remoteAgentId);
  }

  function handleRowClick(event: MouseEvent) {
    // Sibling buttons (PR chip, chevron toggle) own their own clicks.
    if ((event.target as HTMLElement | null)?.closest('button')) return;
    (onPinnedActivate ?? ontoggle)();
  }
</script>

{#snippet wakeIcon()}
  <Fa
    icon={presentation.kind === 'hook'
      ? faBolt
      : presentation.kind === 'script'
        ? faTerminal
        : presentation.kind === 'pr' && isMergeRequest(presentation.attribution)
          ? faGitlab
          : faCodePullRequest}
    size={subtle ? 14 : 16}
    class="{subtle ? 'size-3.5! shrink-0' : CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
  />
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events (keyboard toggle lives on the chevron button) -->
<!-- svelte-ignore a11y_no_static_element_interactions (row is an enlarged hit-target for the chevron toggle) -->
<div
  class="{plain
    ? 'type-caption flex min-h-7 min-w-0 items-center gap-2 px-3 text-muted-foreground'
    : subtle
      ? WAKE_INLINE_DISCLOSURE_ROW_CLASS
      : SUBSCRIPTION_DISCLOSURE_ROW_CLASS} cursor-pointer"
  data-testid="automated-wake-header"
  data-wake-kind={presentation.kind}
  data-wake-state={presentation.state}
  onclick={handleRowClick}
>
  {#if !plain}<span class={SUBSCRIPTION_LEADING_COLUMN_CLASS}>
      {#if subtle}
        <Button
          type="button"
          variant="plain"
          size="icon-xs"
          iconOnly
          class="h-6 w-6 shrink-0 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={onPinnedActivate ? undefined : expanded}
          aria-controls={onPinnedActivate ? undefined : controlsId}
          aria-label={onPinnedActivate
            ? m.chat_stickyMessageHeader_scrollToPrevious_title()
            : expanded
              ? m.chat_agentSubscriptions_collapseWatches_ariaLabel()
              : m.chat_agentSubscriptions_expandWatches_ariaLabel()}
          onclick={onPinnedActivate ?? ontoggle}
          data-testid="automated-wake-toggle"
        >
          {@render wakeIcon()}
        </Button>
      {:else}
        <span aria-hidden="true">{@render wakeIcon()}</span>
      {/if}
    </span>{/if}
  <span
    class="{subtle
      ? 'flex gap-2'
      : 'grid grid-cols-[minmax(4rem,max-content)_minmax(0,1fr)] gap-1'} min-w-0 flex-1 items-baseline overflow-hidden whitespace-nowrap text-left"
    data-testid="automated-wake-text-lane"
  >
    {#if presentation.kind === 'hook'}
      <span
        class="{subtle && !plain
          ? 'font-medium'
          : ''} min-w-0 max-w-full truncate text-muted-foreground"
        use:observeOverflow={(overflow) => (hookNameOverflow = overflow)}
        title={presentation.attribution.rawName !== presentation.attribution.displayName
          ? presentation.attribution.rawName
          : hookNameOverflow
            ? presentation.attribution.displayName
            : undefined}
        data-testid="automated-wake-primary-label"
      >
        {presentation.attribution.displayName}
      </span>
    {:else if presentation.kind === 'script'}
      <Button
        type="button"
        variant="plain"
        class="{subtle && !plain
          ? 'type-caption font-medium'
          : 'type-body font-normal'} h-auto! min-w-0 max-w-full justify-start overflow-hidden whitespace-nowrap p-0! text-left font-inherit text-muted-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="script-monitor-wake-open"
        title={onPinnedActivate
          ? m.chat_stickyMessageHeader_scrollToPrevious_title()
          : m.workspace_shell_showInPanel_tooltip()}
        onclick={openScript}
      >
        <span class="min-w-0 truncate">{presentation.attribution.scriptName}</span>
      </Button>
    {:else}
      {@const chipLabel = getPrMonitorWakeChipLabel(presentation.attribution, workspaceRepo)}
      <Button
        type="button"
        variant="plain"
        class="{subtle
          ? 'type-caption font-medium'
          : 'type-body font-normal'} h-auto! min-w-0 max-w-full justify-start overflow-hidden whitespace-nowrap p-0! text-left font-inherit text-muted-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="pr-monitor-wake-chip"
        aria-label={monitorAccessibleLabel(chipLabel, presentation.attribution)}
        disabled={!onPinnedActivate && !getPrMonitorWakeUrl(presentation.attribution)}
        title={onPinnedActivate
          ? m.chat_stickyMessageHeader_scrollToPrevious_title()
          : m.chat_prMonitorWakeAttribution_openPrWithLabel_tooltip({
              label: monitorAccessibleLabel(chipLabel, presentation.attribution),
            })}
        onclick={openPr}
      >
        <span class="min-w-0 truncate">
          {chipLabel}
        </span>
      </Button>
    {/if}
    {#if !subtle || inlineStatus}
      {#if subtle}<span class="shrink-0" aria-hidden="true">·</span>{/if}
      <span
        class="{subtle
          ? 'type-caption max-w-1/2 shrink-0'
          : 'type-body'} min-w-0 truncate whitespace-nowrap font-normal {(subtle ||
          plain ||
          resultStatus) &&
        presentation.kind === 'script' &&
        presentation.attribution.result?.outcome === 'failed'
          ? 'text-danger'
          : 'text-muted-foreground'}"
        data-testid="wake-status"
        use:truncatedTitle={statusLabel}
      >
        {subtle ? inlineStatus : statusLabel}
      </span>
    {:else}
      <span class="sr-only" data-testid="wake-status">{statusLabel}</span>
    {/if}
  </span>
  {#if plain && timestamp}
    <time class="shrink-0 tabular-nums text-subtle" datetime={timestamp}
      >{formatTime(timestamp)}</time
    >
  {/if}
  {#if presentation.kind === 'script' && !onPinnedActivate}
    <Menu.Root>
      <Menu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            type="button"
            variant="plain"
            size="icon-compact"
            class="h-6 w-6 shrink-0 {SUBSCRIPTION_ICON_BUTTON_CLASS}"
            aria-label={m.chat_scriptMonitor_actions_ariaLabel({
              name: presentation.attribution.scriptName,
            })}><KebabIcon class="h-3 w-3" /></Button
          >
        {/snippet}
      </Menu.Trigger>
      <Menu.Content align="end" aria-label={presentation.attribution.scriptName}>
        <Menu.Item onSelect={() => showScript('pane')}
          >{m.workspace_shell_showInPanel_tooltip()}</Menu.Item
        >
        <Menu.Item onSelect={() => showScript('bottom')}
          >{m.workspace_shell_showInBottomBar_tooltip()}</Menu.Item
        >
      </Menu.Content>
    </Menu.Root>
  {/if}
  {#if !subtle || plain}<Button
      type="button"
      variant="ghost-light"
      size="icon-xs"
      iconOnly
      class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={onPinnedActivate ? undefined : expanded}
      aria-controls={onPinnedActivate ? undefined : controlsId}
      aria-label={onPinnedActivate
        ? m.chat_stickyMessageHeader_scrollToPrevious_title()
        : expanded
          ? m.chat_agentSubscriptions_collapseWatches_ariaLabel()
          : m.chat_agentSubscriptions_expandWatches_ariaLabel()}
      onclick={onPinnedActivate ?? ontoggle}
      data-testid="automated-wake-toggle"
    >
      <Fa
        icon={faChevronDown}
        size={16}
        class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expanded
          ? ''
          : plain
            ? '-rotate-90'
            : 'rotate-90'}"
      />
    </Button>{/if}
</div>
