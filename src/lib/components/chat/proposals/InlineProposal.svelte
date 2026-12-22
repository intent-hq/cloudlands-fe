<script lang="ts">
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { getContext, onDestroy, onMount, tick, untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import type { Proposal } from '$shared/types/proposal';
  import {
    selectAgentMessageById,
    selectAgentSession,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectHydratedBlocks } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { selectProposalLifecycleMap } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors';
  import { hydrateMessageContent } from '../block-hydration';
  import ProposalCard from './ProposalCard.svelte';
  import RpcCallProposalCard from './RpcCallProposalCard.svelte';
  import {
    classifyPendingProposalRefs,
    getProposalLifecycleEntry,
    isPendingProposalCard,
    isProposalDismissalUndoable,
    pendingProposalKeyOf,
    proposalOutcomeOf,
    proposalsOf,
  } from './pending-proposals';
  import {
    applyProposal,
    dismissProposalWithUndo,
    reconcileAppliedProposals,
    rememberProposalIdentity,
    resolveRpcProposal,
    undoProposal,
    undoProposalDismissal,
  } from './proposal-action-handlers';
  import {
    clearProposalDraft,
    loadProposalDraft,
    saveProposalDraft,
    type ProposalCardDraft,
  } from './proposal-draft-storage';
  import { getCardProposalId } from './proposal-id';
  import { openCreatedWorkspace } from './open-created-workspace';
  import { OPERATIONAL_ASSISTANT_PROSE_INSET_CLASS } from '../operational-disclosure-row';

  interface Props {
    agentId: string;
    workspaceId: string;
    messageId: string;
    proposal: Proposal;
  }

  let { agentId, workspaceId, messageId, proposal }: Props = $props();
  const proposalId = $derived(pendingProposalKeyOf(proposal));
  const localProposalId = $derived(getCardProposalId(proposal, agentId, messageId));
  const agentSession$ = $derived(selectAgentSession(agentId));
  const carryingMessage$ = $derived(selectAgentMessageById(agentId, messageId));
  const hydratedBlocks$ = $derived(selectHydratedBlocks(agentId));
  const hydratedCarryingMessage = $derived(
    $carryingMessage$ ? hydrateMessageContent($carryingMessage$, $hydratedBlocks$) : undefined,
  );
  const lifecycleMap$ = selectProposalLifecycleMap();
  let initialDraft = $state<ProposalCardDraft | null>(null);
  let initialDraftLoaded = $state(false);
  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDraft: ProposalCardDraft | null = null;

  const pendingRefs = $derived(
    classifyPendingProposalRefs($agentSession$?.metadata?.pendingProposals),
  );
  const matchingRef = $derived(
    pendingRefs.find((ref) => ref.proposalId === proposalId && ref.messageId === messageId),
  );
  const lifecycleEntry = $derived(
    getProposalLifecycleEntry($lifecycleMap$, agentId, proposalId, localProposalId),
  );
  const outcomeSources = $derived({
    lifecycle: $lifecycleMap$,
    resolutions: $agentSession$?.metadata?.proposalResolutions,
  });
  const outcome = $derived(proposalOutcomeOf(agentId, outcomeSources, proposalId, localProposalId));
  const isApplied = $derived(outcome === 'applied');
  const isDismissed = $derived(outcome === 'dismissed');
  // Same rule as the composer pill (`effectivelyPendingProposalRefs` in ChatPanel).
  const isPending = $derived(
    isPendingProposalCard({
      agentId,
      refs: pendingRefs,
      sources: outcomeSources,
      proposal,
      messageId,
      localId: localProposalId,
      messageProposals: hydratedCarryingMessage ? proposalsOf(hydratedCarryingMessage) : undefined,
    }),
  );
  const canUndoDismissal = $derived(isProposalDismissalUndoable(lifecycleEntry));
  const canUndo = $derived(
    lifecycleEntry?.status === 'applied' &&
      (proposal.kind === 'settings-change' || proposal.kind === 'specialist-edit'),
  );
  // The local apply result, else the daemon-recorded link — covers cards
  // applied by the agent (`ws.workspace.applyProposal`), another client, or
  // before a restart, sibling follow-up cards included.
  const daemonCreatedWorkspaceId = $derived(
    proposal.kind === 'workspace-create'
      ? $agentSession$?.metadata?.proposalCreatedWorkspaces?.[proposalId]
      : undefined,
  );
  const createdWorkspaceId = $derived(
    isApplied ? (lifecycleEntry?.result?.workspaceId ?? daemonCreatedWorkspaceId) : undefined,
  );

  const launchError = $derived(isApplied ? lifecycleEntry?.result?.launchError : undefined);

  const prepareOpen =
    getContext<() => ((id: string) => void) | undefined>('bench-workspace-created');
  let pendingOpen = $state.raw<{
    key: string;
    previous: typeof lifecycleEntry;
    open: (id: string) => void;
  }>();
  $effect(() => {
    if (!pendingOpen) return;
    const { key, open } = pendingOpen;
    const entry = $lifecycleMap$[key];
    // A retry may render once before the saga replaces the previous failure.
    if (key === localProposalId && entry === pendingOpen.previous && !isDismissed) return;
    if (
      key !== localProposalId ||
      isDismissed ||
      entry?.status === 'failed' ||
      entry?.status === 'dismissed' ||
      (entry?.status === 'idle' && entry.completedAt != null)
    ) {
      pendingOpen = undefined;
      return;
    }
    if (entry?.status !== 'applied') return;
    pendingOpen = undefined;
    const result = entry.result;
    if (
      !result?.workspaceId ||
      result.launchError ||
      (result.proposalOrigin &&
        (result.proposalOrigin.outcome !== 'applied' ||
          result.proposalOrigin.proposalId !== proposalId))
    )
      return;
    const id = result.workspaceId;
    untrack(() => open(id));
  });

  function flushDraft(): void {
    if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    if (!pendingDraft) return;
    saveProposalDraft(agentId, proposalId, pendingDraft);
    pendingDraft = null;
  }

  function discardDraft(): void {
    if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    pendingDraft = null;
    clearProposalDraft(agentId, proposalId);
  }

  function handleDraftChange(draft: ProposalCardDraft): void {
    pendingDraft = draft;
    if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(flushDraft, 300);
  }

  let hostElement = $state<HTMLElement | null>(null);
  let undoButton = $state<HTMLElement | null>(null);

  /** How far dismissing scrolled the chat, so Undo can scroll it back. */
  let dismissScroll = 0;
  /** Measures the chat before the card and its short outcome swap; returns the step to run after. */
  let measureSwap: ((scroller: HTMLElement) => () => void) | null = null;

  function findScroller(): HTMLElement | null {
    let element = hostElement?.parentElement ?? null;
    while (element && !/auto|scroll/.test(getComputedStyle(element).overflowY))
      element = element.parentElement;
    return element;
  }

  $effect.pre(() => {
    void canUndoDismissal;
    const measure = measureSwap;
    measureSwap = null;
    const scroller = measure ? findScroller() : null;
    if (measure && scroller) void tick().then(measure(scroller));
  });

  function handleDismiss(): void {
    // Undo takes the place of the button that was pressed: hold the bottom edge still.
    measureSwap = (scroller) => {
      const before = scroller.scrollTop;
      const bottom = hostElement?.getBoundingClientRect().bottom ?? 0;
      return () => {
        if (!hostElement) return;
        const scale = scroller.getBoundingClientRect().height / scroller.offsetHeight || 1;
        scroller.scrollTop += (hostElement.getBoundingClientRect().bottom - bottom) / scale;
        dismissScroll = scroller.scrollTop - before;
        undoButton?.focus({ preventScroll: true });
      };
    };
    dismissProposalWithUndo({ agentId, workspaceId, ref: { proposalId, messageId }, proposal });
  }

  function handleUndoDismiss(): void {
    measureSwap = (scroller) => {
      const target = scroller.scrollTop - dismissScroll;
      return () => {
        scroller.scrollTop = target;
        dismissScroll = 0;
      };
    };
    undoProposalDismissal(agentId, proposalId);
  }

  async function handleOpenWorkspace(event: MouseEvent): Promise<void> {
    if (!createdWorkspaceId) return;
    event.preventDefault();
    await openCreatedWorkspace(createdWorkspaceId);
  }

  $effect(() => {
    rememberProposalIdentity(agentId, { proposalId, messageId }, localProposalId);
    void $lifecycleMap$;
    if (!matchingRef) return;
    reconcileAppliedProposals({
      agentId,
      workspaceId,
      refs: [matchingRef],
      lifecycle: $lifecycleMap$,
    });
  });

  // Edits survive an undone dismissal: the remounted card starts from them.
  $effect(() => {
    if (lifecycleEntry?.status !== 'dismissing') return;
    flushDraft();
    initialDraft = loadProposalDraft(agentId, proposalId);
  });

  // A resolution converging from the daemon (`proposalResolutions` via
  // `agent:updated`, e.g. another client or the agent's own applyProposal)
  // never passes through the local apply/dismiss handlers that clear the
  // stored draft, so retire the edited fields here for either source.
  $effect(() => {
    if (lifecycleEntry?.status === 'dismissing' || (!isApplied && !isDismissed)) return;
    discardDraft();
  });

  onMount(() => {
    initialDraft = loadProposalDraft(agentId, proposalId);
    initialDraftLoaded = true;
  });
  onDestroy(flushDraft);
</script>

{#if isPending || isApplied || isDismissed}
  <!-- The composer pill's click finds the card a pending ref points at by
       this daemon-parity key (id or title), so id-less cards resolve too. -->
  <div
    class="my-4 {OPERATIONAL_ASSISTANT_PROSE_INSET_CLASS}"
    bind:this={hostElement}
    data-inline-proposal
    data-pending-proposal-key={isPending || canUndoDismissal ? proposalId : undefined}
  >
    <div class="max-w-160">
      {#if isPending && proposal.kind === 'rpc-call'}
        <RpcCallProposalCard
          {proposal}
          onResolve={(decision) => resolveRpcProposal(agentId, workspaceId, proposalId, decision)}
        />
      {:else if isPending}
        {#if initialDraftLoaded}
          <ProposalCard
            {proposal}
            lifecycleId={localProposalId}
            resolvedCreatedWorkspaceId={daemonCreatedWorkspaceId}
            proposer={$agentSession$}
            suppressLocalDiscard
            {initialDraft}
            onDraftChange={handleDraftChange}
            onApply={(detail) => {
              if (
                workspaceId === CHIEF_WORKSPACE_ID &&
                detail.proposal.kind === 'workspace-create'
              ) {
                const open = prepareOpen?.();
                if (open)
                  pendingOpen = {
                    key: localProposalId,
                    previous: $lifecycleMap$[localProposalId],
                    open,
                  };
              }
              applyProposal(agentId, detail, messageId);
            }}
            onDiscard={handleDismiss}
            onUndo={undoProposal}
          />
        {/if}
      {:else}
        <section
          class="flex min-w-0 w-full items-center gap-3 rounded-(--radius-medium) border border-border bg-card px-3 py-2.5"
          data-inline-proposal-outcome={isApplied ? 'applied' : 'dismissed'}
          data-proposal-id={proposalId}
        >
          <div class="min-w-0 flex-1">
            <p class="type-body truncate font-medium text-foreground">{proposal.preview.title}</p>
            {#if launchError}
              <p class="type-caption text-warning-ink" data-testid="proposal-launch-error">
                {launchError}
              </p>
            {:else}
              <p
                class={isApplied
                  ? 'type-caption text-success'
                  : 'type-caption text-muted-foreground'}
              >
                {isApplied && proposal.kind === 'workspace-create'
                  ? m.chat_proposalCard_workspaceCreated_label()
                  : isApplied
                    ? m.chat_shared_appliedStatus_label()
                    : m.chat_shared_dismissedStatus_label()}
              </p>
            {/if}
          </div>
          {#if createdWorkspaceId}
            <a href={`/workspace/${createdWorkspaceId}`} onclick={handleOpenWorkspace}>
              <Button size="sm">{m.chat_proposalCard_openWorkspace_label()}</Button>
            </a>
          {:else if canUndoDismissal}
            <Button bind:ref={undoButton} variant="outline" size="sm" onclick={handleUndoDismiss}>
              {m.chat_shared_undo_label()}
            </Button>
          {:else if canUndo}
            <Button variant="outline" size="sm" onclick={() => undoProposal(localProposalId)}>
              {m.chat_shared_undo_label()}
            </Button>
          {/if}
        </section>
      {/if}
    </div>
  </div>
{/if}
