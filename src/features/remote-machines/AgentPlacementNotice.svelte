<!--
  Conversation notice for a remote agent that couldn't start, or whose machine
  can't be reached or revoked access. An agent on a cloud machine that couldn't
  start gets the chat's failure card instead (the caller then hides the
  generic one). Starting and setup show in the chat's status bar
  (AgentStatusBar). Nothing for a local agent or a remote agent that runs
  normally. With `phaseLine`, it renders only a waking cloud machine's line,
  shaped as the chat's working row that it stands in for.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { derived, writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { faCircleExclamation, faTriangleExclamation } from '$lib/icons/phosphor-icons';
  import {
    CHAT_OPERATIONAL_LEADING_CLASS,
    CHAT_OPERATIONAL_ROW_CLASS,
    CHAT_OPERATIONAL_SUMMARY_CLASS,
  } from '$lib/components/chat/operational-disclosure-row';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { m } from '$shared/paraglide/messages.js';
  import { providerRefBaseId } from '$shared/provider-profiles';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectResolvedProviderCatalogEntry } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { store as appStore } from '$store/renderer/store';
  import {
    agentCloudStartFailure,
    agentCloudWaking,
    agentMachineLocation,
    agentPlacementNoticeKind,
    placementFailure,
  } from './agent-location';
  import CloudStartFailureCard from './CloudStartFailureCard.svelte';
  import { cloudStartFailureView } from './cloud-start-failure';
  import {
    selectCurrentBackendLabel,
    selectRemoteMachine,
    selectRemoteMachinesVisible,
  } from './remote-machines-selectors';
  import { remoteMachinesRefreshRequested } from './remote-machines-slice';

  let {
    agentId,
    failedAt = null,
    queued = false,
    onRetry,
    retrying = false,
    turnError = null,
    phaseLine = false,
  }: {
    agentId: string;
    /** When the agent's start failed, for the failure card. */
    failedAt?: string | null;
    /** A message waits in the queue strip below. */
    queued?: boolean;
    /** Retries the failed start; absent when it can't be retried now. */
    onRetry?: () => void;
    /** A retry is in flight. */
    retrying?: boolean;
    /**
     * A later turn error (a failed retry, a refused send). The caller shows it
     * in the generic failure card, so the start failure card steps aside.
     */
    turnError?: string | null;
    /** Render only a waking cloud machine's line, in the chat's working row. */
    phaseLine?: boolean;
  } = $props();

  // Seeded with the first id so the first render already has the agent.
  // svelte-ignore state_referenced_locally
  const agentIdStore = writable<string | undefined>(agentId);
  const machineIdStore = writable<string | undefined>(undefined);
  $effect(() => {
    agentIdStore.set(agentId);
  });
  const agent$ = selectAgentSession(agentIdStore);
  $effect(() => {
    machineIdStore.set($agent$?.nodeId);
  });
  const providerIdStore = derived(agent$, (agent) =>
    agent?.provider ? providerRefBaseId(agent.provider) : '',
  );
  const machine$ = selectRemoteMachine(machineIdStore);
  const providerEntry$ = selectResolvedProviderCatalogEntry(providerIdStore);
  const providerName = $derived($providerEntry$?.shortName || null);
  const machinesVisible$ = selectRemoteMachinesVisible();
  const backendLabel$ = selectCurrentBackendLabel();

  const location = $derived(agentMachineLocation($agent$, $machine$, $backendLabel$));
  const noticeKind = $derived(agentPlacementNoticeKind($agent$, location));
  // Starting and setup belong to the status bar at the top of the chat.
  const kind = $derived(
    noticeKind === 'failed' || noticeKind === 'unreachable' || noticeKind === 'revoked'
      ? noticeKind
      : null,
  );
  const failure = $derived(
    location && $agent$?.placementError
      ? placementFailure($agent$.placementError, location.name, providerName)
      : null,
  );
  const cloudStart = $derived(turnError ? null : agentCloudStartFailure($agent$));
  const cloudFailure = $derived(
    cloudStart
      ? cloudStartFailureView(cloudStart, {
          canRetry: !!onRetry,
          turnError: $agent$?.stopReason,
        })
      : null,
  );
  const cloudWaking = $derived(agentCloudWaking($agent$, $machine$));

  function openMachinesSettings() {
    void navigateToSettings({ tab: 'devices', hash: 'devices' });
  }
  function openRelaySettings() {
    void navigateToSettings({ tab: 'advanced', hash: 'tunnel-relay' });
  }
</script>

{#if phaseLine}
  {#if cloudWaking}
    <div data-cloud-wake-line data-placement-phase-line>
      <div class="{CHAT_OPERATIONAL_ROW_CLASS} font-family-child font-normal text-muted-foreground">
        <div class={CHAT_OPERATIONAL_LEADING_CLASS} aria-hidden="true">
          <IntentMarkLoader size={16} />
        </div>
        <span class={CHAT_OPERATIONAL_SUMMARY_CLASS} role="status" aria-live="polite">
          {m.cloudMachines_wake_title()}
        </span>
      </div>
    </div>
  {/if}
{:else if kind === 'failed' && failure?.cloud}
  {#if cloudFailure}
    <CloudStartFailureCard
      view={cloudFailure}
      {failedAt}
      {queued}
      {onRetry}
      {retrying}
      onOpenSettings={openMachinesSettings}
      onOpenRelaySettings={openRelaySettings}
    />
  {/if}
{:else if location && kind}
  {@const danger = kind === 'failed' || kind === 'revoked'}
  <div
    class="mt-6 w-full space-y-2 rounded-md border p-3 {danger
      ? 'border-danger/30 bg-danger-background/10'
      : 'border-warning/40 bg-warning/5'}"
    role={danger ? 'alert' : 'status'}
    data-agent-placement-notice={kind}
  >
    <div class="flex items-start gap-2">
      <Fa
        icon={danger ? faCircleExclamation : faTriangleExclamation}
        class="mt-0.5 size-3.5! shrink-0 {danger ? 'text-danger' : 'text-warning-ink'}"
      />
      <div class="min-w-0 space-y-1">
        <p class="type-body font-medium {danger ? 'text-danger' : 'text-warning-ink'}">
          {#if kind === 'failed'}
            {m.remoteAgent_notice_failed_title({ machine: location.name })}
          {:else if kind === 'unreachable'}
            {location.host
              ? m.remoteAgent_notice_hostUnreachable_title({ host: location.name })
              : m.remoteAgent_notice_unreachable_title({ machine: location.name })}
          {:else}
            {location.host
              ? m.remoteAgent_notice_hostRevoked_title({ host: location.name })
              : m.remoteAgent_notice_revoked_title({ machine: location.name })}
          {/if}
        </p>
        {#if kind === 'failed'}
          {#if failure?.message}
            <p class="type-body break-words text-muted-foreground" data-agent-placement-detail>
              {failure.message}
            </p>
          {/if}
          <p class="type-body text-muted-foreground">
            {failure?.update === 'backend'
              ? m.remoteAgent_notice_updateBackendRequired_hint({ backend: $backendLabel$ })
              : failure?.updateRequired
                ? m.remoteAgent_notice_updateRequired_hint({ machine: location.name })
                : m.remoteAgent_notice_failed_hint()}
          </p>
        {:else if kind === 'unreachable'}
          <p class="type-body text-muted-foreground">
            {location.host
              ? m.remoteAgent_notice_hostUnreachable_description({ host: location.name })
              : m.remoteAgent_notice_unreachable_description({
                  machine: location.name,
                  backend: $backendLabel$,
                })}
          </p>
        {:else}
          <p class="type-body text-muted-foreground">
            {location.host
              ? m.remoteAgent_notice_hostRevoked_description({ host: location.name })
              : m.remoteAgent_notice_revoked_description({
                  machine: location.name,
                  backend: $backendLabel$,
                })}
          </p>
        {/if}
      </div>
    </div>
    <!-- The host's own process has no row in the machine settings. -->
    {#if kind === 'unreachable' ? $machinesVisible$ : !location.host}
      <div class="flex flex-wrap justify-end gap-2">
        {#if kind === 'unreachable'}
          <Button
            variant="secondary"
            size="sm"
            onclick={() => appStore.dispatch(remoteMachinesRefreshRequested())}
          >
            {m.remoteAgent_notice_checkAgain_label()}
          </Button>
        {:else}
          <Button variant="secondary" size="sm" onclick={openMachinesSettings}>
            {m.remoteAgent_notice_openMachines_label()}
          </Button>
        {/if}
      </div>
    {/if}
  </div>
{/if}
