<script lang="ts">
  /**
   * Replace Agent modal (peer-agent hand-off).
   *
   * Shows a plain-language explanation of the hand-off protocol plus an
   * EDITABLE textarea pre-filled with the built hand-off instruction
   * (`buildReplaceAgentHandoffMessage` — agent-facing, English-only by
   * design). Send hands the CURRENT textarea text to `onSend` — the caller
   * dispatches it through the normal chat send path so it lands in the
   * transcript as a regular user message. Cancel / Escape / backdrop close
   * without side effects.
   *
   * Uses the canonical dialog primitive for focus trapping, focus
   * restoration, Escape handling, and outside dismissal.
   */
  import { agentMachineLocation } from '$features/remote-machines/agent-location';
  import {
    selectRemoteMachinesVisible,
    selectRemoteModelSwitchSupport,
  } from '$features/remote-machines/remote-machines-selectors';
  import ModelPicker from '$lib/components/chat/input/ModelPicker.svelte';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import * as Accordion from '$lib/components/ui/accordion';
  import { Textarea } from '$lib/components/ui/textarea';
  import { m } from '$shared/paraglide/messages.js';
  import type { AgentSession } from '$shared/types/agent-session';
  import { selectResolvedProviderCatalogEntry } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
  import {
    applyReplaceAgentModel,
    buildReplaceAgentHandoffMessage,
    replaceAgentPlacement,
    type ReplaceAgentModel,
  } from '$shared/utils/replace-agent-handoff';

  interface Props {
    open?: boolean;
    static?: boolean;
    /** Exact current name of the agent being replaced. */
    agentName: string;
    /** Specialist id from the session metadata, when known. */
    specialist?: string | null;
    /** Workspace whose model catalog the picker lists; no picker without it. */
    workspaceId?: string;
    /** Agent being replaced: the picker starts on its model and provider. */
    agent?: AgentSession | null;
    /** Receives the current (possibly edited) instruction text on Send. */
    onSend?: (text: string) => void;
    onCancel?: () => void;
  }

  let {
    open = $bindable(false),
    static: staticPosition = false,
    agentName,
    specialist: specialistProp = null,
    workspaceId: workspaceIdProp,
    agent = null,
    onSend,
    onCancel,
  }: Props = $props();

  // Snapshot at mount: callers mount the modal per open, so each open
  // starts from a freshly built instruction.
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const specialist =
    specialistProp || agent?.metadata?.specialist || agent?.agentMetadata?.specialist || null;
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const workspaceId = workspaceIdProp || (agent?.workspaceId ? String(agent.workspaceId) : '');
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const current = agent?.model ? splitLegacyCompoundId(agent.model) : null;
  const currentModel = current?.modelId || null;
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const rawProvider = agent?.provider || agent?.metadata?.provider || current?.providerId || '';
  // The picker reports catalog ids; a session may still carry a legacy alias.
  const currentProvider = rawProvider
    ? selectResolvedProviderCatalogEntry.select(
        appStore.state,
        rawProvider,
        workspaceId || undefined,
      )?.id || rawProvider
    : null;
  // A machine agent's replacement stays on its machine, so the picker lists
  // that machine's models. Cloud agents and unknown places get no picker.
  // Same gate as Start On: remote agents on (Labs) and a backend that takes a
  // model pick for a machine. Otherwise the hand-off stays as before.
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const machinePlacement = replaceAgentPlacement(agent);
  const placement =
    machinePlacement &&
    selectRemoteMachinesVisible.select(appStore.state) &&
    selectRemoteModelSwitchSupport.select(appStore.state) === 'supported'
      ? machinePlacement
      : null;
  const machineId = placement?.nodeId;
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const showPicker = !!workspaceId && (agentMachineLocation(agent) === null || !!placement);
  // A top-level agent created without a model gets the workspace default, not
  // the sponsor's, so the hand-off names the current model from the start.
  const initialModel: ReplaceAgentModel | null =
    showPicker && currentModel && currentProvider
      ? { providerId: currentProvider, modelId: currentModel }
      : null;
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  let text = $state(
    buildReplaceAgentHandoffMessage({ agentName, specialist, placement, model: initialModel }),
  );
  let pick = $state<ReplaceAgentModel | null>(initialModel);

  function handleModelChange(model: string, next?: { providerId: string; modelId: string }) {
    const modelId = next?.modelId || model;
    const providerId = next?.providerId || currentProvider;
    const nextPick = modelId && providerId ? { providerId, modelId } : initialModel;
    text = applyReplaceAgentModel(text, { agentName, specialist, placement }, pick, nextPick);
    pick = nextPick;
  }

  const canSend = $derived(text.trim().length > 0);

  function close() {
    open = false;
    onCancel?.();
  }

  function handleSend() {
    if (!canSend) return;
    const message = text;
    open = false;
    onSend?.(message);
  }
</script>

<FormDialog
  bind:open
  static={staticPosition}
  title={m.modals_replaceAgent_title()}
  description={m.modals_replaceAgent_description({ name: agentName })}
  closeLabel={m.modals_replaceAgent_close_ariaLabel()}
  submitLabel={m.modals_replaceAgent_send_label()}
  cancelLabel={m.modals_replaceAgent_cancel_label()}
  canSubmit={canSend}
  enterKey="ignore"
  focusContent
  onSubmit={handleSend}
  onCancel={close}
>
  <div class="flex flex-col gap-3">
    {#if showPicker}
      <!-- A machine's list uses the backend catalog, as Start On does. -->
      <ModelPicker
        workspaceId={machineId ? undefined : workspaceId}
        {machineId}
        selectedModel={pick?.modelId ?? undefined}
        providerId={pick?.providerId ?? currentProvider ?? undefined}
        onModelChange={handleModelChange}
        variant="outline"
        size="sm"
        fullWidth
        rowLabel={m.modals_replaceAgent_model_label()}
        showTriggerIcons={false}
        modalAware
      />
    {/if}
    <Accordion.Root type="single">
      <Accordion.Item value="instructions">
        <Accordion.Trigger inset={false}
          >{m.modals_replaceAgent_instruction_ariaLabel()}</Accordion.Trigger
        >
        <Accordion.Content inset={false}>
          <p class="type-caption mb-3 text-muted-foreground">
            {m.modals_replaceAgent_editHint_description()}
          </p>
          <Textarea
            bind:value={text}
            aria-label={m.modals_replaceAgent_instruction_ariaLabel()}
            class="max-h-72 min-h-48 w-full type-body"
          />
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  </div>
</FormDialog>
