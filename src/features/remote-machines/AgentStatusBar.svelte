<!--
  Status bar of a remote agent's chat, shaped as the workspace home banner:
  the agent is starting on its machine (cloud or not, with the step),
  its setup script runs again, or it failed after the agent started (Retry
  setup, Dismiss). The checkout and setup output opens here as a read-only log.
  Errors that stop the agent stay in the conversation (AgentPlacementNotice).

  In a panel the bar shows above the panel header, like the home banner, while
  its chat is the active tab; outside a panel it shows where it is mounted. The
  component stays mounted with its chat, so an open log survives a tab switch.
-->
<script lang="ts">
  import { derived, writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { faCircleExclamation, faXmark } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { providerRefBaseId } from '$shared/provider-profiles';
  import {
    selectAgentIsRunning,
    selectAgentSession,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectResolvedProviderCatalogEntry } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { selectCanRetryRemoteSetup } from '$store/renderer/slices/principal/principal-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { getPanelBannerContext } from '$lib/components/layout/panel-system/panel-banner-context.svelte';
  import { selectCloudEntries } from '$features/cloud-machines/cloud-machines-selectors';
  import { cloudProviderCopy } from '$features/cloud-machines/cloud-machines-format';
  import {
    agentMachineLocation,
    agentPlacementNoticeKind,
    isRemoteSetupEnded,
  } from './agent-location';
  import RemoteSetupLog from './RemoteSetupLog.svelte';
  import {
    selectDismissedSetupFailures,
    selectLocalRunnerHostLabel,
    selectRemoteMachine,
    selectRemoteMachineOperations,
  } from './remote-machines-selectors';
  import {
    agentSetupFailureDismissed,
    agentSetupFailureKey,
    remoteSetupRetryRequested,
    setupRetryKey,
  } from './remote-machines-slice';
  import { canRetrySetup } from './setup-retry';

  let {
    agentId,
    homeOpeningNodeId = '',
    isActive = true,
  }: {
    agentId: string;
    /** The machine the workspace's "Setting up home on …" banner names, or ''. */
    homeOpeningNodeId?: string;
    /** The chat is the active tab of its panel. */
    isActive?: boolean;
  } = $props();

  const panelBanner = getPanelBannerContext();

  // Seeded with the first id so the first render already has the agent.
  // svelte-ignore state_referenced_locally
  const agentIdStore = writable<string>(agentId);
  const machineIdStore = writable<string | undefined>(undefined);
  $effect(() => {
    agentIdStore.set(agentId);
  });
  const agent$ = selectAgentSession(agentIdStore);
  $effect(() => {
    machineIdStore.set($agent$?.nodeId);
  });
  const machine$ = selectRemoteMachine(machineIdStore);
  const providerEntry$ = selectResolvedProviderCatalogEntry(
    derived(agent$, (agent) => (agent?.provider ? providerRefBaseId(agent.provider) : '')),
  );
  const providerName = $derived($providerEntry$?.shortName || null);
  const cloudEntries$ = selectCloudEntries();
  const dismissed$ = selectDismissedSetupFailures();

  const hostLabel$ = selectLocalRunnerHostLabel(machineIdStore);
  const location = $derived(agentMachineLocation($agent$, $machine$, $hostLabel$));
  const noticeKind = $derived(agentPlacementNoticeKind($agent$, location));
  const setup = $derived($agent$?.setup);
  const failureKey = $derived(agentSetupFailureKey(agentId, setup));
  // The home banner already says the agent's machine is being set up.
  const homeBannerCoversStart = $derived(
    !!location?.nodeId && location.nodeId === homeOpeningNodeId,
  );
  const kind = $derived(
    noticeKind === 'starting'
      ? homeBannerCoversStart
        ? null
        : noticeKind
      : noticeKind === 'setup-running'
        ? noticeKind
        : noticeKind === 'setup-failed' && !$dismissed$[failureKey]
          ? noticeKind
          : null,
  );

  const setupEnded = $derived(isRemoteSetupEnded(setup));
  const cloudStep = $derived($agent$?.cloudStart?.step);
  // Northflank starts a service and Agent37 an instance, not a sandbox.
  const startProvider = $derived(
    $cloudEntries$.find((entry) => entry.id === $agent$?.placement?.cloudMachineId)?.provider ??
      'e2b',
  );
  const startingStep = $derived(
    cloudStep === 'creating-sandbox'
      ? cloudProviderCopy(startProvider).creating
      : cloudStep === 'starting-daemon'
        ? m.cloudMachines_start_daemon()
        : cloudStep === 'connecting'
          ? m.cloudMachines_start_connecting()
          : setup?.state === 'running'
            ? m.remoteAgent_status_runningSetup()
            : setup?.state === 'pending'
              ? m.remoteAgent_status_preparingCheckout()
              : setupEnded
                ? providerName
                  ? m.remoteAgent_status_startingProvider({ provider: providerName })
                  : m.remoteAgent_status_startingProviderGeneric()
                : null,
  );
  const startingDescription = $derived(
    cloudStep
      ? m.remoteAgent_notice_starting_description()
      : setup?.state === 'running'
        ? m.remoteAgent_notice_runningSetup_description()
        : setup?.state === 'pending'
          ? m.remoteAgent_notice_preparing_description()
          : setupEnded
            ? providerName
              ? m.remoteAgent_notice_startingProvider_description({ provider: providerName })
              : m.remoteAgent_notice_startingProviderGeneric_description()
            : m.remoteAgent_notice_starting_description(),
  );
  const title = $derived(
    kind === 'starting'
      ? location?.cloud
        ? m.cloudMachines_start_title()
        : m.remoteAgent_notice_starting_title({ machine: location?.name ?? '' })
      : kind === 'setup-running'
        ? m.remoteAgent_notice_retryingSetup_title({ machine: location?.name ?? '' })
        : m.remoteAgent_notice_setupFailed_title({ machine: location?.name ?? '' }),
  );
  const setupFailedDescription = $derived(
    setup?.exitCode !== undefined
      ? m.remoteAgent_notice_setupFailed_exitCode({ code: String(setup.exitCode) })
      : setup?.error?.startsWith('node-setup-timeout')
        ? m.remoteAgent_notice_setupFailed_timeout()
        : m.remoteAgent_notice_setupFailed_generic(),
  );

  // The log can be opened once the machine sends output, or while setup runs.
  const canShowOutput = $derived(
    !!setup && (!!setup.output || setup.state === 'running' || setup.state === 'failed'),
  );
  let outputOpen = $state(false);
  const logId = $props.id();

  // Host owners only: `agent.retrySetup` refuses members and guests.
  const canRetrySetup$ = selectCanRetryRemoteSetup();
  const operations$ = selectRemoteMachineOperations();
  // The daemon refuses a retry while the agent runs a turn (`agent-busy`).
  const agentRunning$ = selectAgentIsRunning(agentIdStore);
  const setupRetryInFlight = $derived(!!$operations$[setupRetryKey(agentId)]);
  // Shown while the setup failed and while its retry runs, so the bar keeps its actions.
  const showSetupRetry = $derived(
    kind !== 'starting' &&
      $canRetrySetup$ &&
      (canRetrySetup(true, setup) || kind === 'setup-running'),
  );
  const setupRetryDisabled = $derived(
    setupRetryInFlight || $agentRunning$ || !canRetrySetup($canRetrySetup$, setup),
  );

  // A retried run opens its live log, also when another client started it.
  let previousKind: typeof kind = null;
  $effect(() => {
    if (kind === 'setup-running' && previousKind !== 'setup-running') outputOpen = true;
    previousKind = kind;
  });

  const shown = $derived(!!location && !!kind);
  $effect(() => {
    if (!panelBanner || !isActive || !shown) return;
    panelBanner.register(bar);
    return () => panelBanner.unregister(bar);
  });

  function retrySetup() {
    const agent = $agent$;
    if (!agent || setupRetryDisabled) return;
    appStore.dispatch(
      remoteSetupRetryRequested({
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        machine: location?.name ?? '',
      }),
    );
  }
</script>

{#snippet bar()}
  {#if location && kind}
    {@const failed = kind === 'setup-failed'}
    <div
      class="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b border-border px-4 py-3 {failed
        ? 'bg-warning/10'
        : 'bg-muted/60'}"
      data-agent-status-bar
      data-agent-placement-notice={kind}
      data-agent-setup-state={setup?.state}
    >
      {#if failed}
        <Fa icon={faCircleExclamation} class="mt-0.5 size-4 shrink-0 text-warning" />
      {:else}
        <span class="mt-0.5 shrink-0" aria-hidden="true"><IntentMarkLoader size={16} /></span>
      {/if}
      <!-- The live region: a step change is announced politely, a failure at once. -->
      <div class="min-w-48 flex-1 space-y-0.5" role={failed ? 'alert' : 'status'}>
        <p class="type-body text-foreground">{title}</p>
        {#if kind === 'starting'}
          <p class="flex flex-wrap gap-x-1.5 type-caption">
            {#if startingStep}
              <span class="text-muted-foreground">{startingStep}</span>
            {/if}
            <span class="text-subtle">{startingDescription}</span>
          </p>
        {:else if failed}
          <p class="type-caption text-muted-foreground">{setupFailedDescription}</p>
        {/if}
      </div>
      <div class="flex shrink-0 items-center gap-2">
        {#if showSetupRetry}
          <Button
            variant="outline"
            size="sm"
            disabled={setupRetryDisabled}
            loading={setupRetryInFlight}
            data-setup-retry
            onclick={retrySetup}
          >
            {m.remoteAgent_setupRetry_label()}
          </Button>
        {/if}
        {#if canShowOutput}
          <Button
            variant="ghost-light"
            size="compact"
            class="shrink-0"
            aria-expanded={outputOpen}
            aria-controls={logId}
            onclick={() => (outputOpen = !outputOpen)}
          >
            {outputOpen ? m.remoteAgent_setup_hideOutput() : m.remoteAgent_setup_showOutput()}
          </Button>
        {/if}
        {#if failed}
          <Button
            variant="ghost-light"
            size="icon-sm"
            aria-label={m.remoteMachines_failure_dismiss_label()}
            onclick={() => appStore.dispatch(agentSetupFailureDismissed(failureKey))}
          >
            <Fa icon={faXmark} class="size-3.5" />
          </Button>
        {/if}
      </div>
      {#if outputOpen && canShowOutput}
        <div class="min-w-0 basis-full" id={logId}>
          <RemoteSetupLog
            machine={location.name}
            output={setup?.output}
            truncated={setup?.outputTruncated}
          />
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#if !panelBanner}
  {@render bar()}
{/if}
