import type { PendingProposalRef } from '$shared/types';
import type { Proposal, ProposalActionDetail } from '$shared/types/proposal';
import { agentProposalResolveRequested } from '$store/renderer/slices/agent-session/agent-session-slice';
import type { ProposalLifecycleState } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-types';
import {
  applyProposalRequested,
  agentScopedProposalKey,
  proposalDismissReverted,
  proposalDismissStarted,
  proposalDismissUndoEnded,
  proposalResolutionReconciled,
} from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice';
import { appClient } from '$lib/client';
import { notify, NOTIFY_DURATION } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import type { RpcProposalResolution } from '$shared/types/rpc-proposal';
import { applyWorkspaceProposal } from '$store/renderer/slices/workspace-operations/workspace-operations-slice';
import { store as appStore } from '$store/renderer/store';
import { pendingProposalKeyOf } from './pending-proposals';
import { getProposalId } from './proposal-id';
import { clearProposalDraft } from './proposal-draft-storage';
import { applySettingsProposal, undoSettingsProposal } from './settings-proposal-actions';
import { applySpecialistProposal, undoSpecialistProposal } from './specialist-proposal-actions';

const localProposalIds = new Map<string, string>();
const resolutionRequests = new Map<string, Promise<void>>();

function proposalKey(agentId: string, proposalId: string): string {
  return `${agentId}::${proposalId}`;
}

// A legacy (title-keyed) ref key can repeat across messages, so the remembered
// card identity is scoped to the carrying message: a new card must never
// inherit an earlier card's applied/dismissed lifecycle through a shared key.
function localIdentityKey(agentId: string, ref: PendingProposalRef): string {
  return `${proposalKey(agentId, ref.proposalId)}@${ref.messageId}`;
}

export function rememberProposalIdentity(
  agentId: string,
  ref: PendingProposalRef,
  localId: string,
): void {
  localProposalIds.set(localIdentityKey(agentId, ref), localId);
}

/** Card-keyed lifecycle id a card rendered from the ref's carrying message recorded. */
export function rememberedProposalIdentity(
  agentId: string,
  ref: PendingProposalRef,
): string | undefined {
  return localProposalIds.get(localIdentityKey(agentId, ref));
}

// The daemon rejects a blank or over-256-byte origin id with -32602 before
// creating anything (PROTOCOL §5.1 "Proposal origin"). A title-keyed card can
// carry such a key; send no origin for it and keep the chat fallback instead.
const MAX_ORIGIN_ID_BYTES = 256;
function isSendableOriginId(id: string): boolean {
  return id.trim() !== '' && new TextEncoder().encode(id).length <= MAX_ORIGIN_ID_BYTES;
}

export function applyProposal(
  agentId: string,
  detail: ProposalActionDetail,
  messageId?: string,
): void {
  const { proposal } = detail;
  const proposalId = pendingProposalKeyOf(proposal);
  if (messageId) {
    rememberProposalIdentity(
      agentId,
      { proposalId, messageId },
      detail.lifecycleId ?? getProposalId(proposal),
    );
  }
  if (proposal.kind === 'workspace-transfer') {
    appStore.dispatch(
      applyProposalRequested({ proposalId: getProposalId(proposal), kind: proposal.kind, detail }),
    );
    return;
  }
  if (proposal.kind === 'workspace-create' || proposal.kind === 'bulk-op') {
    appStore.dispatch(
      applyWorkspaceProposal({
        proposal,
        editedFields: detail.editedFields,
        selectedBulkItemIds: detail.selectedBulkItemIds,
        ...(detail.lifecycleId ? { lifecycleId: detail.lifecycleId } : {}),
        // The daemon resolves the card as part of the create (intent-hq/intent#8086),
        // so the proposing agent hears about it even when this chat is closed.
        ...(proposal.kind === 'workspace-create' && agentId && isSendableOriginId(proposalId)
          ? { origin: { kind: 'proposal' as const, agentId, proposalId } }
          : {}),
      }),
    );
    return;
  }
  if (applySpecialistProposal(detail)) return;
  applySettingsProposal(detail);
}

export function undoProposal(proposalId: string): void {
  if (undoSpecialistProposal(proposalId)) return;
  undoSettingsProposal(proposalId);
}

function requestResolution(input: {
  agentId: string;
  workspaceId: string;
  proposalId: string;
  outcome: 'applied' | 'dismissed';
  detail?: string;
  clearDraftBeforeRequest?: boolean;
}): Promise<void> {
  const key = proposalKey(input.agentId, input.proposalId);
  const existing = resolutionRequests.get(key);
  if (existing) return existing;
  if (input.clearDraftBeforeRequest) clearProposalDraft(input.agentId, input.proposalId);
  const action = agentProposalResolveRequested(input.agentId, input.workspaceId, {
    proposalId: input.proposalId,
    outcome: input.outcome,
    ...(input.detail ? { detail: input.detail } : {}),
  });
  const request = appStore
    .dispatch(action)
    .then(() => {
      if (!input.clearDraftBeforeRequest) clearProposalDraft(input.agentId, input.proposalId);
    })
    .catch((error) => {
      resolutionRequests.delete(key);
      throw error;
    });
  resolutionRequests.set(key, request);
  return request;
}

function dismissProposal(
  agentId: string,
  workspaceId: string,
  ref: PendingProposalRef,
): Promise<void> {
  return requestResolution({
    agentId,
    workspaceId,
    proposalId: ref.proposalId,
    outcome: 'dismissed',
  });
}

export function reconcileAppliedProposals(input: {
  agentId: string;
  workspaceId: string;
  refs: readonly PendingProposalRef[];
  lifecycle: ProposalLifecycleState;
}): void {
  for (const ref of input.refs) {
    const localId = rememberedProposalIdentity(input.agentId, ref);
    const scoped = input.lifecycle[agentScopedProposalKey(input.agentId, ref.proposalId)];
    const local = localId ? input.lifecycle[localId] : undefined;
    const applied =
      scoped?.status === 'applied' ? scoped : local?.status === 'applied' ? local : null;
    if (!applied) continue;
    // A daemon that handles `workspace.create` `origin` reports it on the
    // result: it resolved the card itself, or declined it on purpose (e.g. a
    // replay naming another card) — resolving it here would undo that.
    // Only an older daemon (no report) needs this client-side fallback.
    if (applied.result?.proposalOrigin ?? local?.result?.proposalOrigin) continue;
    // A `launch-failed` create is an error the daemon resolves itself; never resolve after one.
    if (applied.result?.launchError ?? local?.result?.launchError) continue;
    const workspaceId = applied.result?.workspaceId ?? local?.result?.workspaceId;
    // i18n-ignore (wire detail appended to the model notice, not UI copy)
    const detail = workspaceId ? `Created workspace ${workspaceId}.` : undefined;
    void requestResolution({
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      proposalId: ref.proposalId,
      outcome: 'applied',
      detail,
      clearDraftBeforeRequest: true,
    }).catch(() => {});
  }
}

/**
 * Approve or reject an Assistant `rpc-call` card. The daemon runs the calls it
 * holds (never the card's copy) and resolves the proposal for every client.
 */
export async function resolveRpcProposal(
  agentId: string,
  workspaceId: string,
  proposalId: string,
  decision: 'approve' | 'reject',
): Promise<RpcProposalResolution> {
  const result = await appClient.agents.resolveRpcProposal({
    agentId,
    workspaceId,
    proposalId,
    decision,
  });
  if (result.success) {
    appStore.dispatch(
      proposalResolutionReconciled({
        proposalId: agentScopedProposalKey(agentId, proposalId),
        outcome: result.outcome,
        completedAt: Date.now(),
      }),
    );
  }
  return result;
}

/** Open undo windows, by agent-scoped proposal key. */
const undoTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Dismiss at once, with Undo offered in place on the card and its tray row.
 * The daemon hears about it only when the undo window ends, because its
 * resolution is final and wakes the agent. Quitting before then leaves the
 * proposal waiting.
 */
export function dismissProposalWithUndo(input: {
  agentId: string;
  workspaceId: string;
  ref: PendingProposalRef;
  /** The proposal's body, when loaded. */
  proposal?: Proposal;
}): void {
  const { agentId, workspaceId, ref, proposal } = input;
  const lifecycleId = agentScopedProposalKey(agentId, ref.proposalId);
  if (undoTimers.has(lifecycleId)) return;
  const revert = () => {
    appStore.dispatch(proposalDismissReverted(lifecycleId));
  };
  const commit = async () => {
    undoTimers.delete(lifecycleId);
    appStore.dispatch(proposalDismissUndoEnded(lifecycleId));
    if (proposal?.kind === 'rpc-call') {
      const result = await resolveRpcProposal(agentId, workspaceId, ref.proposalId, 'reject');
      if (result.success) return;
      notify.error(m.chat_rpcProposal_resolveFailed_error({ error: result.error }));
      revert();
      return;
    }
    // The mutation saga reports the error.
    await dismissProposal(agentId, workspaceId, ref).catch(revert);
  };
  appStore.dispatch(proposalDismissStarted({ proposalId: lifecycleId, startedAt: Date.now() }));
  undoTimers.set(
    lifecycleId,
    setTimeout(() => void commit(), NOTIFY_DURATION.undoable),
  );
}

export function undoProposalDismissal(agentId: string, proposalId: string): void {
  const lifecycleId = agentScopedProposalKey(agentId, proposalId);
  const timer = undoTimers.get(lifecycleId);
  if (timer === undefined) return;
  clearTimeout(timer);
  undoTimers.delete(lifecycleId);
  appStore.dispatch(proposalDismissReverted(lifecycleId));
}
