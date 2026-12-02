import {
  agentSessionRetryLastMessageRequested,
  agentSessionRetryWithModelRequested,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { sendMessage } from '$store/renderer/slices/chat-state/chat-state-slice';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '$store/renderer/store';
import type { LastAttemptedMessage } from '$store/renderer/slices/chat-state/chat-state-types';
import { selectChatLastAttemptedMessage } from '$store/renderer/slices/chat-state/chat-state-selectors';
import { selectPendingSubmissionEntry } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
import { evidenceSubmissionIds } from '$store/renderer/slices/pending-submissions/pending-submissions-model';
import type { SubmissionEvidence } from '$store/renderer/slices/pending-submissions/pending-submissions-types';
import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
import { selectAgentMessages } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { submissionHistoryEvidence } from './submission-evidence';
import { m } from '$shared/paraglide/messages.js';
import { admitChatMessage, submitChatMessage } from './chat-submission';
import { hydrateAgentQueue } from './agent-queue-read-service';
import { loadChatTranscript } from './chat-read-service';

/** Prior identity is provenance, never permission to reuse an old admission. */
export async function prepareSubmissionRetry(
  agentId: string,
  workspaceId: string,
  attempt: LastAttemptedMessage,
  model?: string,
) {
  const prior = attempt.submission;
  if (!prior) return 'legacy' as const;
  const reference = prior.reference;
  const attemptIsCurrent = () =>
    reference.scope.agentId === agentId &&
    reference.scope.workspaceId === workspaceId &&
    selectChatLastAttemptedMessage.select(store.state, agentId) === attempt;
  const current = () =>
    attemptIsCurrent()
      ? selectPendingSubmissionEntry.select(store.state, reference.scope)
      : undefined;
  const payload = {
    wsId: workspaceId,
    text: attempt.text,
    imageBlocks: attempt.options?.imageBlocks,
    fileBlocks: attempt.options?.fileBlocks,
    noteIds: attempt.options?.noteIds,
    messageMetadata: attempt.options?.messageMetadata,
    model: model ?? attempt.options?.model,
  };
  const entry = current();
  if (!entry) {
    if (!attemptIsCurrent()) return null;
    // A reconnect or access change dropped the record (its scope is gone),
    // but the attempt is still the one on screen: retry it as a new admission.
    if (prior.outcome !== 'uncertain') return admitChatMessage(store, agentId, payload);
    await reconcileDelivery(agentId, workspaceId);
    if (!attemptIsCurrent()) return null;
    const delivered = () =>
      deliveryObserved(agentId, workspaceId, reference.id, reference.scope.principalId);
    if (delivered()) return null;
    // No record means no live evidence fence: read again before the chosen send.
    await offerWarnedResend(
      `submission-retry:${workspaceId}:${agentId}:${reference.id}`,
      async () => {
        await reconcileDelivery(agentId, workspaceId);
        if (attemptIsCurrent() && !delivered()) submitChatMessage(store, agentId, payload);
      },
    );
    return null;
  }
  if (!entry.supported) return 'legacy' as const;
  if (prior.outcome === 'rejected') {
    const tombstone = getItem(entry.tombstones, reference.id);
    if (getItem(entry.submissions, reference.id) || (tombstone && tombstone.reason !== 'rejected'))
      return null;
    return admitChatMessage(store, agentId, payload);
  }
  if (prior.outcome === 'accepted') return admitChatMessage(store, agentId, payload);

  // Queue absence is not delivery proof. Read both sources, with their normal
  // ownership/generation fences, before offering an explicitly warned resend.
  await reconcileDelivery(agentId, workspaceId);
  const reconciled = current();
  if (!reconciled || getItem(reconciled.submissions, reference.id)?.status !== 'uncertain')
    return null;
  await offerWarnedResend(
    `submission-retry:${workspaceId}:${agentId}:${reference.id}`,
    () => {
      const latest = current();
      // An open choice cannot outlive new evidence, a newer draft's send,
      // or an access/ownership lifetime. A later retry can reconcile again.
      if (
        !latest ||
        latest.generation !== reconciled.generation ||
        latest.submissions !== reconciled.submissions ||
        latest.observationVersion !== reconciled.observationVersion ||
        getItem(latest.submissions, reference.id)?.status !== 'uncertain'
      )
        return;
      submitChatMessage(store, agentId, payload);
    },
    () => current() === reconciled,
  );
  return null;
}

function reconcileDelivery(agentId: string, workspaceId: string) {
  return Promise.all([
    hydrateAgentQueue(agentId, workspaceId).catch(() => undefined),
    loadChatTranscript(agentId, workspaceId).catch(() => undefined),
  ]);
}

function deliveryObserved(
  agentId: string,
  workspaceId: string,
  submissionId: string,
  principalId: string,
): boolean {
  const rows: SubmissionEvidence[] = [
    ...selectAgentQueueMessages.select(store.state, agentId, workspaceId),
    ...submissionHistoryEvidence(selectAgentMessages.select(store.state, agentId)),
  ];
  return rows.some((row) => evidenceSubmissionIds(row, principalId).includes(submissionId));
}

/** Delivery is unknown: resend only on an explicit choice, at most once. */
async function offerWarnedResend(
  key: string,
  resend: () => void | Promise<void>,
  stillOpen: () => boolean = () => true,
): Promise<void> {
  const { notify } = await import('$lib/components/patterns/notify');
  if (!stillOpen()) return;
  let used = false;
  const cancel = () => {
    used = true;
  };
  notify.warning(m.agent_chatSend_uncertainRetry_description(), {
    key,
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: m.agent_chatSend_resend_label(),
      onClick: () => {
        if (used) return;
        used = true;
        void resend();
      },
    },
    cancel: { label: m.chat_richInput_cancel_label(), onClick: cancel },
    onDismiss: cancel,
  });
}

/** UI retries admit synchronously before the retry can enter the per-agent FIFO. */
export async function requestChatMessageRetry(
  agentId: string,
  workspaceId: string,
  model?: string,
) {
  const attempt = selectChatLastAttemptedMessage.select(store.state, agentId);
  const admission = attempt?.submission
    ? await prepareSubmissionRetry(agentId, workspaceId, attempt, model)
    : 'legacy';
  if (!admission) return;
  if (admission === 'legacy') {
    await store.dispatch(
      model === undefined
        ? agentSessionRetryLastMessageRequested(agentId, workspaceId)
        : agentSessionRetryWithModelRequested(agentId, workspaceId, model),
    );
    return;
  }
  if (!admission.isCurrent() || !attempt) return;
  store.dispatch(
    sendMessage(agentId, {
      wsId: workspaceId,
      text: attempt.text,
      imageBlocks: attempt.options?.imageBlocks,
      fileBlocks: attempt.options?.fileBlocks,
      noteIds: attempt.options?.noteIds,
      messageMetadata: attempt.options?.messageMetadata,
      model: model ?? attempt.options?.model,
      userAppMessageId: admission.submission.appMessageId,
      submission: { scope: admission.scope, id: admission.submission.id },
    }),
  );
}
