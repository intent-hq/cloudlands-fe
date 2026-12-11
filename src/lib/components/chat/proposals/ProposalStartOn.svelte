<script lang="ts">
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faDesktop } from '@fortawesome/free-solid-svg-icons';
  import { faCloud } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import type { AgentSession } from '$shared/types';
  import StartOnPicker from '$lib/components/workspace/initializer/StartOnPicker.svelte';
  import {
    initialAgentPlacement,
    START_ON_BACKEND,
    START_ON_HOST,
    startOnBackendLabel,
    startOnCloudMachineId,
    startOnDefault,
    startOnRowsWithCloud,
    startOnSubmitted,
    startOnWithoutLocalRunner,
    type StartOnPlacement,
  } from '$features/remote-machines/start-on';
  import { selectIsOrchestratorBackend } from '$store/renderer/slices/principal/principal-selectors';
  import {
    selectCurrentBackendLabel,
    selectInitialAgentPlacementSupported,
    selectRemoteMachines,
    selectRemoteMachinesVisible,
    selectStartOnCloud,
    selectStartOnRows,
  } from '$features/remote-machines/remote-machines-selectors';
  import {
    selectCloudEntries,
    selectCloudEntriesSupported,
  } from '$features/cloud-machines/cloud-machines-selectors';
  import { cloudProviderName, cloudProviderOfEntryId } from '$shared/types/cloud-machines';
  import { proposalStartOnChoices, resolveImplicitE2b } from './proposal-start-on';

  interface Props {
    /** Selected Start on id (`''` = the backend). */
    value: string;
    /** The card's default, shown even when it can't start an agent now. */
    defaultValue: string;
    proposer?: Pick<AgentSession, 'nodeId' | 'nodeName'> | null;
    /** Provider the new agent would use, for the E2B checks. */
    providerRef?: string;
    /** New repositories start on the backend. */
    backendOnly?: boolean;
    /** Out: `undefined` while the row is hidden, `null` for the backend. */
    placement?: StartOnPlacement | null;
    /** Out: the chosen machine can't start an agent now. */
    unavailable?: boolean;
  }

  let {
    value = $bindable(),
    defaultValue,
    proposer = null,
    providerRef,
    backendOnly = false,
    placement = $bindable(),
    unavailable = $bindable(false),
  }: Props = $props();

  const remoteVisible$ = selectRemoteMachinesVisible();
  const supported$ = selectInitialAgentPlacementSupported();
  const rows$ = selectStartOnRows();
  const machines$ = selectRemoteMachines();
  // A proposer on the backend's own local runner runs on this computer.
  const chosen = $derived(startOnWithoutLocalRunner(value, $machines$));
  const chosenDefault = $derived(startOnWithoutLocalRunner(defaultValue, $machines$));
  const providerRefStore = writable<string | undefined>(undefined);
  $effect(() => {
    providerRefStore.set(providerRef);
  });
  const cloud$ = selectStartOnCloud(providerRefStore);
  const cloudEntries$ = selectCloudEntriesSupported();
  const savedEntries$ = selectCloudEntries();

  // Shown only while there is another place to choose: a remote machine or a saved E2B entry.
  const enabled = $derived($remoteVisible$ && $supported$);
  // Another place than the host itself (or Auto) to choose (an orchestrator has no row of its own).
  const active = $derived(
    enabled &&
      $rows$.some((option) => option.id !== START_ON_HOST && option.id !== START_ON_BACKEND),
  );
  const hostLabel$ = selectCurrentBackendLabel();
  const orchestrator$ = selectIsOrchestratorBackend();
  // Where an omitted placement starts: the host, or on an orchestrator its first runner.
  const placeLabel = $derived(
    $orchestrator$
      ? m.remoteMachines_startOn_anyRunner_label()
      : startOnBackendLabel($rows$, $hostLabel$),
  );
  // No stamp, or the host on a host without its own row: the first usable row in its order.
  const effective = $derived(
    backendOnly
      ? START_ON_BACKEND
      : chosen === START_ON_BACKEND ||
          (chosen === START_ON_HOST && !$rows$.some((option) => option.id === START_ON_HOST))
        ? startOnDefault(startOnRowsWithCloud($rows$, $cloud$))
        : resolveImplicitE2b(chosen, $rows$),
  );
  function missingLabelFor(id: string): string {
    const entryId = startOnCloudMachineId(id);
    return entryId
      ? cloudProviderOfEntryId(entryId) === 'e2b'
        ? m.cloudMachines_startOn_label()
        : cloudProviderName(cloudProviderOfEntryId(entryId))
      : (id === proposer?.nodeId && proposer?.nodeName?.trim()) ||
          m.remoteAgent_location_unknownMachine();
  }
  const missingLabel = $derived(missingLabelFor(effective));
  // Nothing to choose, yet the proposal named a place that is gone: it starts on the backend.
  const goneNote = $derived(
    enabled &&
      !active &&
      !backendOnly &&
      chosenDefault !== START_ON_BACKEND &&
      chosenDefault !== START_ON_HOST
      ? m.chat_proposalCard_startOnGone_label({
          machine: missingLabelFor(chosenDefault),
          backend: placeLabel,
        })
      : null,
  );
  const choices = $derived(
    proposalStartOnChoices(startOnRowsWithCloud($rows$, $cloud$), effective, missingLabel),
  );

  $effect(() => {
    unavailable = active && choices.unavailable !== null;
    // With nothing to choose the card starts on the backend: say so, so no payload placement wins.
    placement = active
      ? (initialAgentPlacement(startOnSubmitted(chosen, effective), {
          cloudEntries: $cloudEntries$,
          providerOf: (id) => $savedEntries$.find((entry) => entry.id === id)?.provider,
        }) ?? null)
      : enabled
        ? null
        : undefined;
  });
</script>

{#if active}
  <div
    class="flex min-w-0 items-center gap-3 px-3 py-2.5"
    data-row="metadata"
    data-testid="proposal-start-on"
    role="group"
    aria-label={m.chat_proposalCard_startOn_label()}
  >
    <span
      class="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground shadow-xs"
      aria-hidden="true"
    >
      <Fa icon={startOnCloudMachineId(effective) ? faCloud : faDesktop} class="size-3.5" />
    </span>
    <div class="flex min-w-0 flex-1 flex-col">
      <StartOnPicker
        presentation="metadata"
        label={m.chat_proposalCard_startOn_label()}
        value={effective}
        options={choices.options}
        onChange={(id) => (value = id)}
        lockedReason={backendOnly
          ? m.workspace_initialAgentPicker_startOnNewRepo_description({
              backend: placeLabel,
            })
          : undefined}
      />
      {#if choices.unavailable}
        <p class="type-caption px-2 text-warning-ink" data-testid="proposal-start-on-warning">
          {m.chat_proposalCard_startOnUnavailable_warning({ machine: choices.unavailable.label })}
        </p>
      {/if}
    </div>
  </div>
{/if}
{#if goneNote}
  <p class="type-caption px-3 py-2.5 text-muted-foreground" data-testid="proposal-start-on-gone">
    {goneNote}
  </p>
{/if}
