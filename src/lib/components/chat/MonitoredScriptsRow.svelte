<script lang="ts">
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import WatchPill from './WatchPill.svelte';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import type { ScriptMonitorSummary } from '$features/script-monitor/types';
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faTerminal, faChevronDown } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import CopyButton from '$lib/components/ui/CopyButton.svelte';
  import { notify } from '$lib/components/patterns/notify';
  import * as Menu from '$lib/components/ui/menu';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { formatDateTime, formatInteger } from '$lib/i18n/format';
  import { store } from '$store/renderer/store';
  import {
    selectScriptMonitors,
    selectAgentScriptMonitors,
  } from '$store/renderer/slices/script-monitor/script-monitor-selectors';
  import {
    scriptMonitorActionRequested,
    scriptMonitorDetailsRequested,
    scriptMonitorsLoadMoreRequested,
    scriptMonitorsRetryRequested,
  } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { selectWorkspaceManagementDenied } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    safeSubscriptionSlide,
    SUBSCRIPTION_ROW_GEOMETRY_CLASS,
    SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_ICON_BUTTON_CLASS,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS,
    SUBSCRIPTION_WAKE_BODY_PADDING_CLASS,
  } from './subscription-disclosure';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';

  let {
    workspaceId,
    agentId,
    showLoadFailure = false,
    pills = false,
  }: {
    workspaceId: string;
    agentId: string;
    showLoadFailure?: boolean;
    pills?: boolean;
  } = $props();
  const workspaceIdStore = writable('');
  const agentIdStore = writable('');
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    agentIdStore.set(agentId);
  });
  const snapshot$ = selectScriptMonitors(workspaceIdStore);
  const monitors$ = selectAgentScriptMonitors(workspaceIdStore, agentIdStore);
  const activeMonitors = $derived(
    uniqueByKey(
      'MonitoredScriptsRow.activeMonitors',
      $monitors$.filter((row) => row.state === 'active'),
      (row) => row.monitorId,
    ),
  );
  // Stopping a monitor or its run is manager-only (`script.stop`), so a guest never
  // sees those items once denial is confirmed (owners keep them while authority loads).
  // A guest reads only saved scripts, so its navigation items wait
  // for the definition (read on expand) instead of opening an unreadable terminal.
  const managementDenied$ = selectWorkspaceManagementDenied(workspaceIdStore);
  let expanded = $state<string | null>(null);
  function toggleDetails(monitorId: string) {
    expanded = expanded === monitorId ? null : monitorId;
    if (expanded) store.dispatch(scriptMonitorDetailsRequested(workspaceId, monitorId));
  }
  async function copyCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command);
    } catch (error) {
      notify.error(m.chat_cliBlock_copyFailed_error());
      throw error;
    }
  }
  function act(monitorId: string, action: 'pane' | 'bottom' | 'cancel' | 'cancelRun') {
    store.dispatch(scriptMonitorActionRequested(workspaceId, monitorId, action));
  }
</script>

<div class="contents">
  {#if pills && showLoadFailure && $snapshot$.status === 'failed'}
    <WatchPill
      label={m.chat_scriptMonitor_retry_label()}
      ariaLabel={`${m.chat_scriptMonitor_loadFailed_error()} ${m.chat_scriptMonitor_retry_label()}`}
      watchId="script-monitors-error"
      description={m.chat_scriptMonitor_loadFailed_error()}
      attention
      onclick={() => store.dispatch(scriptMonitorsRetryRequested(workspaceId))}
    />
  {:else if showLoadFailure && $snapshot$.status === 'failed'}
    <!-- A failed read must not look like "no monitors" (intent-hq/intent#7206). -->
    <div
      class="flex min-w-0 items-center gap-2 {SUBSCRIPTION_ROW_GEOMETRY_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      role="alert"
      data-testid="script-monitor-load-failed"
    >
      <span class={SUBSCRIPTION_LEADING_COLUMN_CLASS} aria-hidden="true"
        ><Fa
          icon={faTerminal}
          size={16}
          class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
        /></span
      >
      <span class="min-w-0 flex-1 truncate text-muted-foreground"
        >{m.chat_scriptMonitor_loadFailed_error()}</span
      >
      <Button
        variant="ghost"
        size="sm"
        class="shrink-0"
        onclick={() => store.dispatch(scriptMonitorsRetryRequested(workspaceId))}
        >{m.chat_scriptMonitor_retry_label()}</Button
      >
    </div>
  {/if}

  {#snippet monitorRow(monitor: ScriptMonitorSummary)}
    {@const script = $snapshot$.scripts.find((item) => item.id === monitor.scriptId)}
    {@const details = $snapshot$.details?.[monitor.monitorId]}
    {@const operation = $snapshot$.operations[monitor.monitorId]}
    {@const disabled = operation?.pending || $snapshot$.status !== 'ready'}
    {@const detailsId = `script-monitor-details-${monitor.monitorId}`}
    {@const canStop = !$managementDenied$}
    {@const canOpen = canStop || !!script}
    <div
      class="min-w-0 overflow-hidden {SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS}"
      data-testid="script-monitor-row"
    >
      <div
        class="flex min-w-0 items-center {SUBSCRIPTION_ROW_GEOMETRY_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      >
        <span class={SUBSCRIPTION_LEADING_COLUMN_CLASS} aria-hidden="true"
          ><Fa
            icon={faTerminal}
            size={16}
            class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
          /></span
        >
        <Button
          variant="plain"
          class="min-w-0 flex-1 justify-start truncate p-0 text-left {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
          aria-expanded={expanded === monitor.monitorId}
          aria-controls={detailsId}
          onclick={() => toggleDetails(monitor.monitorId)}
        >
          <span class="truncate">{monitor.scriptName}</span>
        </Button>
        <span class="shrink-0 text-muted-foreground"
          >{operation?.pending
            ? m.chat_scriptMonitor_stopping_label()
            : m.chat_scriptMonitor_active_label()}</span
        >
        {#if canOpen}
          <Menu.Root>
            <Menu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="plain"
                  size="icon-compact"
                  class="h-6 w-6 shrink-0 {SUBSCRIPTION_ICON_BUTTON_CLASS}"
                  aria-label={m.chat_scriptMonitor_actions_ariaLabel({ name: monitor.scriptName })}
                  {disabled}><KebabIcon class="h-3 w-3" /></Button
                >
              {/snippet}
            </Menu.Trigger>
            <Menu.Content align="end" side="top" aria-label={monitor.scriptName}>
              <Menu.Item onSelect={() => act(monitor.monitorId, 'pane')}
                >{m.workspace_shell_showInPanel_tooltip()}</Menu.Item
              >
              <Menu.Item onSelect={() => act(monitor.monitorId, 'bottom')}
                >{m.workspace_shell_showInBottomBar_tooltip()}</Menu.Item
              >
              {#if canStop}
                <Menu.Separator />
                <Menu.Item onSelect={() => act(monitor.monitorId, 'cancel')}
                  >{m.chat_scriptMonitor_unmonitor_label()}</Menu.Item
                >
                <Menu.Item onSelect={() => act(monitor.monitorId, 'cancelRun')}
                  >{m.chat_scriptMonitor_cancelRun_label()}</Menu.Item
                >
              {/if}
            </Menu.Content>
          </Menu.Root>
        {/if}
        <Button
          variant="plain"
          size="icon-compact"
          class="h-6 w-6 shrink-0 {SUBSCRIPTION_ICON_BUTTON_CLASS}"
          aria-label={monitor.scriptName}
          aria-expanded={expanded === monitor.monitorId}
          aria-controls={detailsId}
          onclick={() => toggleDetails(monitor.monitorId)}
        >
          <Fa
            icon={faChevronDown}
            size={16}
            class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expanded ===
            monitor.monitorId
              ? ''
              : 'rotate-90'}"
          />
        </Button>
      </div>
      {#if operation?.error}<p
          role="alert"
          class="type-caption text-danger {SUBSCRIPTION_WAKE_BODY_PADDING_CLASS}"
        >
          {operation.message}
        </p>{/if}
      {#if expanded === monitor.monitorId}
        <div
          id={detailsId}
          class="grid min-w-0 gap-1 text-xs text-muted-foreground {SUBSCRIPTION_WAKE_BODY_PADDING_CLASS}"
          transition:safeSubscriptionSlide
        >
          {#if script?.command?.trim()}
            <div class="grid min-w-0 gap-1">
              <div class="flex items-center justify-between gap-2">
                <span>{m.chat_scriptMonitor_command_label()}</span>
                <CopyButton
                  size="md"
                  copy={() => copyCommand(script.command)}
                  label={m.chat_cliBlock_copy_tooltip()}
                  copiedLabel={m.chat_cliBlock_copied_tooltip()}
                  class="shrink-0"
                />
              </div>
              <pre
                class="type-code m-0 min-w-0 select-text whitespace-pre-wrap break-all text-foreground"
                aria-label={m.chat_scriptMonitor_command_label()}
                data-testid="script-monitor-command"><code>{script.command}</code></pre>
            </div>
          {/if}
          <span
            >{m.chat_scriptMonitor_expires_description({
              time: formatDateTime(monitor.expiresAt),
            })}</span
          >
          {#if details?.outputPattern !== undefined}<span class="whitespace-pre-wrap break-all"
              >{m.chat_scriptMonitor_pattern_description({ pattern: details?.outputPattern })}</span
            >{/if}
          {#if monitor.lineCount !== undefined}<span
              >{m.chat_scriptMonitor_lines_description({
                count: formatInteger(monitor.lineCount),
              })}</span
            >{/if}
          {#if details === undefined}
            <span>{m.workspace_hoverCard_loading_label()}</span>
          {:else if !script}
            <span>{m.chat_scriptMonitor_missing_description()}</span>
          {:else if script.runtime.runId && script.runtime.runId !== monitor.runId}
            <span>{m.chat_scriptMonitor_output_description()}</span>
          {/if}
        </div>
      {/if}
    </div>
  {/snippet}

  {#each activeMonitors as monitor (monitor.monitorId)}
    {#if pills}
      <WatchPill
        label={monitor.scriptName}
        watchId={monitor.monitorId}
        status={$snapshot$.operations[monitor.monitorId]?.pending
          ? m.chat_scriptMonitor_stopping_label()
          : m.chat_scriptMonitor_active_label()}
        attention={!!$snapshot$.operations[monitor.monitorId]?.error}
        open={expanded === monitor.monitorId}
        onOpenChange={(open) => {
          if (open && expanded !== monitor.monitorId) toggleDetails(monitor.monitorId);
          else if (!open && expanded === monitor.monitorId) expanded = null;
        }}
      >
        {#snippet leading()}<Fa
            icon={faTerminal}
            size={16}
            class={CHAT_OPERATIONAL_ICON_CLASS}
          />{/snippet}
        {#snippet children()}
          {@const script = $snapshot$.scripts.find((item) => item.id === monitor.scriptId)}
          {@const details = $snapshot$.details?.[monitor.monitorId]}
          {@const operation = $snapshot$.operations[monitor.monitorId]}
          <WatchDetailsCard title={monitor.scriptName} showFooter={!$managementDenied$ || !!script}>
            <p class="text-foreground">
              {operation?.pending
                ? m.chat_scriptMonitor_stopping_label()
                : m.chat_scriptMonitor_active_label()}
            </p>
            {#if script?.command?.trim()}<pre
                class="type-code whitespace-pre-wrap break-all text-foreground">{script.command}</pre>{/if}
            <p>
              {m.chat_scriptMonitor_expires_description({
                time: formatDateTime(monitor.expiresAt),
              })}
            </p>
            {#if details?.outputPattern !== undefined}<p class="break-all">
                {m.chat_scriptMonitor_pattern_description({ pattern: details.outputPattern })}
              </p>{/if}
            {#if monitor.lineCount !== undefined}<p>
                {m.chat_scriptMonitor_lines_description({
                  count: formatInteger(monitor.lineCount),
                })}
              </p>{/if}
            {#if details === undefined}<p>
                {m.workspace_hoverCard_loading_label()}
              </p>{:else if !script}<p>
                {m.chat_scriptMonitor_missing_description()}
              </p>{:else if script.runtime.runId && script.runtime.runId !== monitor.runId}<p>
                {m.chat_scriptMonitor_output_description()}
              </p>{/if}
            {#if operation?.error}<p role="alert" class="text-danger">{operation.message}</p>{/if}
            {#snippet footer()}
              {#if !$managementDenied$ || script}
                <Menu.Root
                  ><Menu.Trigger
                    >{#snippet child({ props })}<Button
                        {...props}
                        variant="ghost-light"
                        size="icon"
                        class="shrink-0 rounded-full"
                        aria-label={m.chat_scriptMonitor_actions_ariaLabel({
                          name: monitor.scriptName,
                        })}
                        disabled={operation?.pending || $snapshot$.status !== 'ready'}
                        ><KebabIcon /></Button
                      >{/snippet}</Menu.Trigger
                  >
                  <Menu.Content align="start" side="top" aria-label={monitor.scriptName}>
                    <Menu.Item onSelect={() => act(monitor.monitorId, 'bottom')}
                      >{m.workspace_shell_showInBottomBar_tooltip()}</Menu.Item
                    >
                    {#if !$managementDenied$}<Menu.Item
                        onSelect={() => act(monitor.monitorId, 'cancel')}
                        >{m.chat_scriptMonitor_unmonitor_label()}</Menu.Item
                      ><Menu.Item onSelect={() => act(monitor.monitorId, 'cancelRun')}
                        >{m.chat_scriptMonitor_cancelRun_label()}</Menu.Item
                      >{/if}
                  </Menu.Content></Menu.Root
                >
                {#if script?.command?.trim()}
                  <CopyButton
                    size="md"
                    copy={() => copyCommand(script.command)}
                    label={m.chat_cliBlock_copy_tooltip()}
                    copiedLabel={m.chat_cliBlock_copied_tooltip()}
                    class="shrink-0 rounded-full"
                  />
                {/if}
                <Button
                  variant="plain"
                  class="ml-auto w-auto min-w-0 whitespace-normal rounded-full surface-inverse px-4 hover:opacity-90"
                  disabled={operation?.pending || $snapshot$.status !== 'ready'}
                  onclick={() => act(monitor.monitorId, 'pane')}
                  >{m.workspace_shell_showInPanel_tooltip()}</Button
                >
              {/if}
            {/snippet}
          </WatchDetailsCard>
        {/snippet}
      </WatchPill>
    {:else}
      {@render monitorRow(monitor)}
    {/if}
  {/each}

  {#if $snapshot$.nextCursor}
    {#if pills}
      <WatchPill
        label={m.gitlabCheckout_loadMore_label()}
        watchId="script-monitors-more"
        disabled={$snapshot$.loadingMore}
        onclick={() => store.dispatch(scriptMonitorsLoadMoreRequested(workspaceId))}
      />
    {:else}
      <Button
        variant="ghost"
        size="sm"
        disabled={$snapshot$.loadingMore}
        onclick={() => store.dispatch(scriptMonitorsLoadMoreRequested(workspaceId))}
        >{m.gitlabCheckout_loadMore_label()}</Button
      >
    {/if}
  {/if}
</div>
