import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import { selectSteerByDefaultAgent } from '$features/agent-steer/agent-steer-selectors';
import { store } from '$store/renderer/store';
import { sendMessage } from '$store/renderer/slices/chat-state/chat-state-slice';
import { selectPendingSubmissionEntry } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
import type { SubmissionReference } from '$store/renderer/slices/pending-submissions/pending-submissions-types';
import { admitChatMessage } from './chat-submission';

const POLL_MS = 100;
const SETTLE_MS = 10_000;

/** Undefined while the daemon has not answered. */
function submissionOutcome({ scope, id }: SubmissionReference): boolean | undefined {
  const entry = selectPendingSubmissionEntry.select(store.state, scope);
  // The chat owns an admitted message: from here it is sent, or it shows its own failure and retry.
  if (!entry?.supported) return true;
  if (getItem(entry.tombstones, id)?.reason === 'rejected') return false;
  const status = getItem(entry.submissions, id)?.status;
  return status === 'preparing' || status === 'sending' ? undefined : true;
}

/** Send text to an agent's chat from outside its composer; false when it is known not to be sent. */
export async function deliverChatMessage(
  agentId: string,
  message: { wsId: string; text: string; agentName?: string },
): Promise<boolean> {
  // As in the composer: with "Steer by default", a busy agent gets the message in its current turn.
  const forceSubmit = selectSteerByDefaultAgent.select(store.state, agentId);
  const payload = { ...message, forceSubmit };
  const admitted = admitChatMessage(store, agentId, payload);
  if (!admitted) return false;
  const submission = { scope: admitted.scope, id: admitted.submission.id };
  store.dispatch(
    sendMessage(agentId, {
      ...payload,
      submission,
      userAppMessageId: admitted.submission.appMessageId,
    }),
  );
  const deadline = Date.now() + SETTLE_MS;
  let outcome = submissionOutcome(submission);
  while (outcome === undefined && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    outcome = submissionOutcome(submission);
  }
  return outcome ?? true;
}
