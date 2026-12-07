<script lang="ts">
  /**
   * Hand off to a fresh agent (resume cost, `agent.handOff`). Modelled on
   * Replace Agent: the model picker starts on the old agent's provider,
   * model and reasoning level (and its machine), and an editable message
   * holds the kickoff built from stored data plus the user's draft. Send
   * creates the successor with that one first message, moves monitors,
   * watches and the task, and retires the old agent without messaging it.
   */
  import { onDestroy } from 'svelte';
  import { agentMachineLocation } from '$features/remote-machines/agent-location';
  import {
    selectRemoteMachinesVisible,
    selectRemoteModelSwitchSupport,
  } from '$features/remote-machines/remote-machines-selectors';
  import ModelPicker from '$lib/components/chat/input/ModelPicker.svelte';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import { InputMessage } from '$lib/components/ui/input-message';
  import { Textarea } from '$lib/components/ui/textarea';
  import { m } from '$shared/paraglide/messages.js';
  import type { AgentSession } from '$shared/types/agent-session';
  import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
  import { replaceAgentPlacement } from '$shared/utils/replace-agent-handoff';
  import { selectResolvedProviderCatalogEntry } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { selectDelegatedCounts } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { agentHandOffRequested, handOffKickoffRequested } from '../resume-cost-slice';
  import {
    appendHandOffContext,
    composeHandOffMessage,
    type HandOffCarry,
    type HandOffPrepareOutcome,
    type HandOffResult,
  } from '../utils/hand-off';

  interface Props {
    open?: boolean;
    static?: boolean;
    workspaceId: string;
    /** The agent handed off; the picker starts on its model and machine. */
    agent: AgentSession;
    /** The composer draft, sent after the kickoff in the same first message. */
    draft: string;
    /** Panel the successor's tab opens in. */
    sourcePanelId?: string;
    /**
     * The draft's attachments, notes and context, carried into the
     * successor's first message (the context as text after the draft).
     */
    carry?: HandOffCarry;
    /**
     * Prepares async carry (screen evidence: burned composites, exported clips,
     * evidence context) when the user submits. Runs on Send only, never on Cancel.
     */
    prepareCarry?: (signal: AbortSignal) => Promise<HandOffPrepareOutcome>;
    /** Prebuilt kickoff (previews and tests); otherwise built from stored data. */
    kickoff?: string;
    onDone?: (result: HandOffResult) => void;
    onCancel?: () => void;
  }

  let {
    open = $bindable(false),
    static: staticPosition = false,
    workspaceId,
    agent,
    draft,
    sourcePanelId,
    carry,
    prepareCarry,
    kickoff: kickoffProp,
    onDone,
    onCancel,
  }: Props = $props();

  // Snapshot at mount: callers mount the modal per open.
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const source = agent;
  const current = source.model ? splitLegacyCompoundId(source.model) : null;
  const rawProvider = source.provider || source.metadata?.provider || current?.providerId || '';
  // The picker reports catalog ids; a session may still carry a legacy alias.
  const currentProvider = rawProvider
    ? selectResolvedProviderCatalogEntry.select(appStore.state, rawProvider, workspaceId)?.id ||
      rawProvider
    : null;
  // Same placement rule as Replace Agent: a machine agent's successor stays
  // on its machine when the picker can list that machine's models.
  const machinePlacement = replaceAgentPlacement(source);
  const placement =
    machinePlacement &&
    selectRemoteMachinesVisible.select(appStore.state) &&
    selectRemoteModelSwitchSupport.select(appStore.state) === 'supported'
      ? machinePlacement
      : null;
  const showPicker = agentMachineLocation(source) === null || !!placement;
  // Retirement is skipped while a child runs a turn (the daemon's guard).
  const childrenRunning =
    (selectDelegatedCounts.select(appStore.state, workspaceId)?.byParent[source.id]?.running ?? 0) >
    0;

  let providerId = $state<string | null>(currentProvider);
  let modelId = $state<string | null>(current?.modelId || null);
  let reasoningEffort = $state<string | null>(source.reasoningEffort || null);
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  let text = $state(
    kickoffProp !== undefined ? composeHandOffMessage(kickoffProp, draft, carry?.contextText) : '',
  );
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  let loading = $state(kickoffProp === undefined);
  // One key per dialog: a retry after a lost response replays the first
  // call's result instead of creating a second successor.
  const idempotencyKey = crypto.randomUUID();
  let preparedCarry: HandOffCarry | null = null;
  let prepareController: AbortController | null = null;
  let sending = $state(false);
  let error = $state<string | null>(null);

  onDestroy(() => {
    prepareController?.abort();
    prepareController = null;
  });

  $effect(() => {
    if (!loading) return;
    let live = true;
    void appStore
      .dispatch(handOffKickoffRequested(workspaceId, source.id))
      .then((kickoff) => {
        if (live && loading) text = composeHandOffMessage(kickoff, draft, carry?.contextText);
      })
      .catch(() => {
        if (live) error = m.resumeCost_handOff_kickoffFailed_error();
      })
      .finally(() => {
        if (live) loading = false;
      });
    return () => {
      live = false;
    };
  });

  function handleModelChange(model: string, pick?: { providerId: string; modelId: string }) {
    modelId = pick?.modelId || model || null;
    providerId = pick?.providerId || providerId;
  }

  const canSend = $derived(!loading && !sending && text.trim().length > 0);

  function close() {
    if (sending) return;
    open = false;
    onCancel?.();
  }

  async function handleSend() {
    if (!canSend) return;
    sending = true;
    error = null;
    try {
      let effectiveCarry = carry;
      if (prepareCarry) {
        if (!preparedCarry) {
          const controller = new AbortController();
          prepareController = controller;
          try {
            const prepared = await prepareCarry(controller.signal);
            if (controller.signal.aborted) return;
            if (!prepared.ok) {
              error = prepared.error || m.resumeCost_handOff_failed_error();
              return;
            }
            preparedCarry = prepared.carry;
          } finally {
            if (prepareController === controller) prepareController = null;
          }
        }
        effectiveCarry = preparedCarry;
      }
      const imageBlocks = effectiveCarry?.imageBlocks;
      const fileBlocks = effectiveCarry?.fileBlocks;
      const noteIds = effectiveCarry?.noteIds ?? carry?.noteIds;
      const message =
        prepareCarry && effectiveCarry?.contextText
          ? appendHandOffContext(text, effectiveCarry.contextText)
          : text;
      const outcome = await appStore.dispatch(
        agentHandOffRequested(
          {
            workspaceId,
            fromAgentId: source.id,
            message,
            ...(providerId ? { provider: providerId } : {}),
            ...(modelId ? { model: modelId } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(placement ? { placement } : {}),
            idempotencyKey,
            ...(imageBlocks?.length ? { imageBlocks } : {}),
            ...(fileBlocks?.length ? { fileBlocks } : {}),
            ...(noteIds?.length ? { noteIds } : {}),
          },
          sourcePanelId ? { sourcePanelId } : undefined,
        ),
      );
      if (!outcome.ok) {
        error = outcome.error || m.resumeCost_handOff_failed_error();
        return;
      }
      open = false;
      onDone?.(outcome.result);
    } catch {
      error = m.resumeCost_handOff_failed_error();
    } finally {
      sending = false;
    }
  }
</script>

<FormDialog
  bind:open
  static={staticPosition}
  title={m.resumeCost_handOff_title()}
  description={m.resumeCost_handOff_description({ name: source.name })}
  closeLabel={m.resumeCost_handOff_cancel_label()}
  submitLabel={m.resumeCost_handOff_send_label()}
  cancelLabel={m.resumeCost_handOff_cancel_label()}
  canSubmit={canSend}
  submitBusy={sending}
  enterKey="ignore"
  focusContent
  onSubmit={handleSend}
  onCancel={close}
>
  <div class="flex flex-col gap-3" data-testid="hand-off-agent-modal">
    {#if showPicker}
      <ModelPicker
        workspaceId={placement ? undefined : workspaceId}
        machineId={placement?.nodeId}
        selectedModel={modelId ?? undefined}
        providerId={providerId ?? undefined}
        onModelChange={handleModelChange}
        showReasoning
        {reasoningEffort}
        onReasoningChange={(effort) => {
          reasoningEffort = effort;
        }}
        variant="outline"
        size="sm"
        fullWidth
        rowLabel={m.resumeCost_handOff_model_label()}
        showTriggerIcons={false}
        modalAware
      />
    {/if}
    {#if childrenRunning}
      <InputMessage>{m.resumeCost_handOff_childrenRunning_description()}</InputMessage>
    {/if}
    <Textarea
      bind:value={text}
      disabled={loading || sending}
      placeholder={loading ? m.resumeCost_handOff_loading_placeholder() : undefined}
      aria-label={m.resumeCost_handOff_message_ariaLabel()}
      class="max-h-72 min-h-48 w-full type-body"
    />
    <p class="type-caption text-muted-foreground">{m.resumeCost_handOff_editHint_description()}</p>
    {#if error}
      <InputMessage tone="error">{error}</InputMessage>
    {/if}
  </div>
</FormDialog>
