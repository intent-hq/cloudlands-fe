import {
  selectForceSendSteersAgent,
  selectSteerByDefaultAgent,
} from '$features/agent-steer/agent-steer-selectors';
import { selectQueueMutationBlocked } from '../../pending-submissions/pending-submissions-selectors';
import { remoteAttachmentFailure } from '$features/remote-machines/agent-location';
import { prepareSubmissionRetry } from '$features/agent/chat-submission-retry';
import { loadChatTranscript } from '$features/agent/chat-read-service';
import { pickModelForProvider } from '$features/agent/provider-switch-targets';
import {
  selectSubmissionIsCurrent,
  selectSubmissionObserved,
  selectPendingSubmissionEntry,
} from '../../pending-submissions/pending-submissions-selectors';
import {
  pendingSubmissionSending,
  pendingSubmissionSettled,
} from '../../pending-submissions/pending-submissions-slice';
import { reconcileQueuedMessage } from '$features/agent/utils/reconcile-queued-message';
import { captureAgentMutationOwnership } from '$features/agent/agent-read-ownership';
import { selectAgentSessionWorkspaceId } from '../../agent-session/agent-session-selectors';
import {
  call,
  cancelled,
  delay,
  put,
  race,
  spawn,
  take,
  takeEvery,
  type SagaGenerator,
} from 'typed-redux-saga';
import { confirm } from '$lib/components/patterns/confirm';
import {
  UNSLOTH_SWITCH_CONFIRM_KEY,
  unslothModelSwitchFromError,
  withoutUnslothSwitchConfirmation,
  type UnslothModelSwitchRefusal,
} from '$shared/unsloth-model-switch';

import { agentClient } from '$features/agent/agent.client';
import { sendMessage as sendAgentMessage } from '$features/agent/agent-send';
import {
  getAgentQueueEventSnapshotSeq,
  hydrateAgentQueue,
} from '$features/agent/agent-queue-read-service';
import {
  buildRecordedAttempt,
  buildQueuedRecordedAttempt,
} from '$features/agent/utils/build-recorded-attempt';
import {
  imageRetryBlocks,
  toImageReferenceBlocks,
  type WireImageBlock,
} from '$lib/components/chat/input/image-attachment-placement';
import { getActiveStalledEvent } from '$lib/components/chat/streaming-status-utils';
import { appClient } from '$lib/client';
import { createLogger } from '$lib/utils/client-logger';
import { m } from '$shared/paraglide/messages.js';
import { providerRefBaseId, providerReplacementFromError } from '$shared/provider-profiles';
import { selectProviderDisplayName } from '../../provider-catalog/provider-catalog-selectors';
import type { AuggieModel } from '$features/auggie/auggie-models.client';
import type { QueuedMessage } from '$shared/types';
import { AgentStatus } from '$shared/types';
import { takeEveryByContextFIFO } from '../../../utils/context-saga-effects';
import {
  agentSessionRetryFromStalledRequested,
  agentSessionRetryLastMessageRequested,
  agentSessionRetryWithModelRequested,
  agentSessionRetryWithProviderRequested,
  agentSessionStopChatRequested,
  updateSession,
} from '../../agent-session/agent-session-slice';
import {
  selectAgentIsResponding,
  selectAgentSession,
} from '../../agent-session/agent-session-selectors';
import {
  queuedMessageMutationFinished,
  queuedMessageMutationRequested,
  removeQueuedMessageFromAgentQueue,
  replaceAgentQueue,
  upsertQueuedMessageInAgentQueue,
} from '../../agent-queue/agent-queue-slice';
import { selectAgentQueueMessages } from '../../agent-queue/agent-queue-selectors';
import type {
  QueuedMessageMutationRequest,
  QueuedMessageMutationResult,
} from '../../agent-queue/agent-queue-types';
import { getModelsForProviderForLoadingState } from '../../model/model-utils';
import { selectProviderModels } from '../../model/model-selectors';
import { CHIEF_WORKSPACE_ID } from '../../sidebar-nav/sidebar-nav-types';
import { selectDesktopViewId } from '../../machine-rail/machine-rail-selectors';
import { desktopView } from '$shared/desktop-views';
import { withVoiceContextRule } from '$shared/assistant-view-context';
import { clearChatDraft } from '../../transient-ui/transient-ui-slice';
import { selectWorkspaceById } from '../../workspace/workspace-selectors';
import { createChiefVirtualWorkspace } from '../../workspace-agents/chief-virtual-workspace';
import { workspaceUnmounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import {
  chatErrorCleared,
  chatLastAttemptedMessageSet,
  chatModelUnavailableCleared,
  chatQueueProcessingReceived,
  chatQueuedRetryRecordSet,
  chatQueuedRetryRecordUpdated,
  chatQueuedSendStarted,
  chatSendFailed,
  chatReset,
  chatSendStarted,
  chatStopCompleted,
  chatStopInitiated,
  refreshChatTranscriptRequested,
  sendMessage,
  sendQueuedMessagesNowRequested,
  clearQueuedMessagesRequested,
  transcriptHydrationSettled,
  transcriptHydrationFailed,
} from '../chat-state-slice';
import {
  selectChatLastAttemptedMessage,
  selectChatLastChunkTime,
  selectChatStatusEvents,
  selectTranscriptHydration,
} from '../chat-state-selectors';
import type { QueuedMessageSendOutcome, SendMessagePayload } from '../chat-state-types';

const logger = createLogger('ChatSendSaga');
const CANCELLED_ERROR = 'Chat send operation cancelled';

type SendAction = ReturnType<typeof sendMessage>;
type QueuedMutationAction = ReturnType<typeof queuedMessageMutationRequested>;
type SendQueuedBatchAction = ReturnType<typeof sendQueuedMessagesNowRequested>;
type ClearQueuedAction = ReturnType<typeof clearQueuedMessagesRequested>;
type StopAction = ReturnType<typeof agentSessionStopChatRequested>;
type RetryAction = ReturnType<typeof agentSessionRetryLastMessageRequested>;
type RetryModelAction = ReturnType<typeof agentSessionRetryWithModelRequested>;
type RetryProviderAction = ReturnType<typeof agentSessionRetryWithProviderRequested>;
type RetryFromStalledAction = ReturnType<typeof agentSessionRetryFromStalledRequested>;
type ChatCommand =
  | SendAction
  | QueuedMutationAction
  | SendQueuedBatchAction
  | ClearQueuedAction
  | StopAction
  | RetryAction
  | RetryModelAction
  | RetryProviderAction
  | RetryFromStalledAction;

const ORDINARY_CHAT_COMMANDS = [
  sendMessage,
  queuedMessageMutationRequested,
  sendQueuedMessagesNowRequested,
  clearQueuedMessagesRequested,
  agentSessionRetryLastMessageRequested,
  agentSessionRetryWithModelRequested,
  agentSessionRetryWithProviderRequested,
  agentSessionRetryFromStalledRequested,
];

type LifecycleSendOptions = {
  submission?: SendMessagePayload['submission'];
  imageBlocks?: SendMessagePayload['imageBlocks'];
  fileBlocks?: SendMessagePayload['fileBlocks'];
  noteIds?: string[];
  messageMetadata?: SendMessagePayload['messageMetadata'];
  userAppMessageId?: string;
  model?: string;
  priority?: 'interrupt' | 'steer';
  /** Resume cost: compact the agent's context first (`agent.compact { thenMessage }`). */
  compactFirst?: boolean;
};

function hasSendableMessageContent(
  text: string,
  blocks?: Pick<LifecycleSendOptions, 'imageBlocks' | 'fileBlocks'>,
): boolean {
  return (
    text.trim().length > 0 ||
    (blocks?.imageBlocks?.length ?? 0) > 0 ||
    (blocks?.fileBlocks?.length ?? 0) > 0
  );
}

function* waitForTranscriptRefresh(agentId: string, wsId: string): SagaGenerator<boolean> {
  while (true) {
    const { settled, unmounted } = yield* race({
      // Every terminal history outcome must release this agent's send FIFO.
      settled: take([transcriptHydrationSettled, transcriptHydrationFailed, chatReset]),
      unmounted: take(workspaceUnmounted),
    });
    if (unmounted?.payload[0] === wsId) return true;
    if (!settled || settled.payload[0] !== agentId) continue;
    if (settled.type === chatReset.type) return false;
    yield* delay(0);
    const status = yield* selectTranscriptHydration.effect(agentId);
    if (status !== 'loading') return status === 'settled';
  }
}

function* hydrateBeforeSend(agentId: string, wsId: string): SagaGenerator<boolean> {
  const session = yield* selectAgentSession.effect(agentId);
  if (session && session.messages.length > 0) return true;
  const hydration = yield* selectTranscriptHydration.effect(agentId);
  if (session && hydration === 'settled') return true;
  yield* put(refreshChatTranscriptRequested(wsId, agentId));
  return yield* call(waitForTranscriptRefresh, agentId, wsId);
}

function* sendQueuedNow(
  agentId: string,
  wsId: string,
  messageId: string,
  mode?: 'steer',
): SagaGenerator<QueuedMessageSendOutcome> {
  if (yield* selectQueueMutationBlocked.effect(agentId, wsId, messageId))
    throw new Error(m.agent_chatSend_sendNowRejected_error());
  const ownership = captureAgentMutationOwnership(agentId, wsId);
  let result = yield* call([appClient.agents, appClient.agents.sendQueuedNow], {
    agentId,
    workspaceId: wsId,
    messageId,
    ...(mode ? { mode } : {}),
  });
  // The agent lost steer support after the click: the entry is still queued,
  // so send it once as an interrupt (the default mode).
  if (mode === 'steer' && result.steerUnsupported) {
    logger.info('Queued steer refused (steer-unsupported); sending as interrupt', {
      agentId,
      messageId,
    });
    result = yield* call([appClient.agents, appClient.agents.sendQueuedNow], {
      agentId,
      workspaceId: wsId,
      messageId,
    });
  }
  if (!result.success) {
    throw new Error(result.error ?? m.agent_chatSend_sendNowRejected_error());
  }
  // A restored/quarantined entry is still queued, NOT a started turn. The
  // daemon's queue events reconcile it; never remove then resend on the FE.
  if (result.quarantined) return 'quarantined';
  if (result.queued) return 'queued';
  if ((yield* mutationIsCurrent(agentId, ownership)) && typeof result.turnId === 'string') {
    yield* put(chatQueueProcessingReceived(agentId, result.turnId));
  }
  return 'delivered';
}

function* removeQueued(request: QueuedMessageMutationRequest): SagaGenerator<string | undefined> {
  const { agentId, workspaceId, messageId } = request;
  yield* put(removeQueuedMessageFromAgentQueue(agentId, messageId));
  try {
    const result = yield* call(
      [appClient.agents, appClient.agents.removeQueued],
      agentId,
      messageId,
      workspaceId,
    );
    if (result.success) return undefined;
    logger.warn('Queue removal failed; keeping optimistic removal', {
      agentId,
      messageId,
      error: result.error,
    });
    return result.error ?? '';
  } catch (error) {
    logger.error('Queue removal threw; keeping optimistic removal', { agentId, messageId, error });
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Hold, release or save a queued entry. Only the daemon's echoed entry updates the
 * mirror and the parked retry record; without an echo the queue snapshot sync owns it.
 */
function* editQueued(
  request: QueuedMessageMutationRequest,
  content: string,
  editing: boolean | undefined,
): SagaGenerator<QueuedMessageMutationResult> {
  const { agentId, workspaceId, messageId } = request;
  const ownership = captureAgentMutationOwnership(agentId, workspaceId);
  const queueSeqAtEdit = getAgentQueueEventSnapshotSeq(agentId, workspaceId);
  const result = yield* call(
    [appClient.agents, appClient.agents.editQueued],
    agentId,
    messageId,
    content,
    editing,
    workspaceId,
  );
  if (!result.success) {
    logger.error('Failed to edit queued message', { messageId, error: result.error });
    return { status: 'failed', ...(result.error ? { error: result.error } : {}) };
  }
  const echoed = result.queuedMessage;
  if (echoed && (yield* mutationIsCurrent(agentId, ownership))) {
    const existing = yield* selectAgentQueueMessages.effect(agentId, workspaceId);
    if (
      getAgentQueueEventSnapshotSeq(agentId, workspaceId) === queueSeqAtEdit &&
      existing.some((message) => message.id === echoed.id)
    ) {
      yield* put(upsertQueuedMessageInAgentQueue(agentId, echoed));
    }
    yield* put(chatQueuedRetryRecordUpdated(agentId, messageId, echoed.content));
  }
  return { status: 'succeeded' };
}

function* requestIsStale(request: QueuedMessageMutationRequest): SagaGenerator<boolean> {
  const stored = yield* selectAgentSessionWorkspaceId.effect(request.agentId);
  return stored !== undefined && stored !== request.workspaceId;
}

function* performQueuedMutation(
  request: QueuedMessageMutationRequest,
): SagaGenerator<QueuedMessageMutationResult> {
  if (yield* requestIsStale(request)) return { status: 'cancelled' };
  if (
    yield* selectQueueMutationBlocked.effect(
      request.agentId,
      request.workspaceId,
      request.messageId,
    )
  )
    return { status: 'failed', error: m.agent_chatSend_sendNowRejected_error() };
  const { operation } = request;
  if (operation.kind === 'edit') {
    return yield* call(editQueued, request, operation.content, operation.editing);
  }
  if (operation.kind === 'remove') {
    const error = yield* call(removeQueued, request);
    return error === undefined
      ? { status: 'succeeded' }
      : { status: 'failed', ...(error ? { error } : {}) };
  }
  // The row owns a send-now error. Do not replace the running turn's retry
  // payload, clear the composer, or fall back to an ordinary send.
  const sendOutcome = yield* call(
    sendQueuedNow,
    request.agentId,
    request.workspaceId,
    request.messageId,
    operation.mode,
  );
  return { status: 'succeeded', sendOutcome };
}

function* handleQueuedMutation(action: QueuedMutationAction): SagaGenerator<void> {
  const [request] = action.payload;
  let settled = false;
  try {
    const result = yield* call(performQueuedMutation, request);
    yield* put(queuedMessageMutationFinished(request.requestId, result));
    settled = true;
  } catch (error) {
    yield* put(
      queuedMessageMutationFinished(request.requestId, {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) {
      yield* put(queuedMessageMutationFinished(request.requestId, { status: 'cancelled' }));
    }
  }
}

function* handleSendQueuedBatch(action: SendQueuedBatchAction): SagaGenerator<void> {
  const [agentId, wsId, messageIds] = action.payload;
  const ownership = captureAgentMutationOwnership(agentId, wsId);
  let settled = false;
  try {
    if (!(yield* mutationIsCurrent(agentId, ownership))) throw new Error(CANCELLED_ERROR);
    if (yield* selectQueueMutationBlocked.effect(agentId, wsId))
      throw new Error(m.agent_chatSend_sendNowRejected_error());
    const result = yield* call([appClient.agents, appClient.agents.sendQueuedMessagesNow], {
      agentId,
      workspaceId: wsId,
      messageIds,
    });
    if (!result.success) throw new Error(result.error ?? m.agent_chatSend_sendNowRejected_error());
    const outcome: QueuedMessageSendOutcome = result.quarantined
      ? 'quarantined'
      : result.queued
        ? 'queued'
        : 'delivered';
    // The batch RPC emits queue:processing itself; events own turn promotion.
    yield* put(action.success(outcome));
    settled = true;
  } catch (error) {
    yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) yield* put(action.failure(new Error(CANCELLED_ERROR)));
  }
}

function* handleClearQueued(action: ClearQueuedAction): SagaGenerator<void> {
  const [agentId, wsId, messageIds] = action.payload;
  const ownership = captureAgentMutationOwnership(agentId, wsId);
  let settled = false;
  try {
    for (const messageId of new Set(messageIds)) {
      if (yield* selectQueueMutationBlocked.effect(agentId, wsId))
        throw new Error(m.agent_chatSend_sendNowRejected_error());
      if (!(yield* mutationIsCurrent(agentId, ownership))) throw new Error(CANCELLED_ERROR);
      const result = yield* call(
        { context: appClient.agents, fn: appClient.agents.removeQueued },
        agentId,
        messageId,
        wsId,
      );
      if (!result.success)
        throw new Error(result.error ?? m.agent_chatSend_sendNowRejected_error());
      if (!(yield* mutationIsCurrent(agentId, ownership))) throw new Error(CANCELLED_ERROR);
      yield* put(removeQueuedMessageFromAgentQueue(agentId, messageId));
    }
    yield* put(action.success(undefined as void));
    settled = true;
  } catch (error) {
    yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) yield* put(action.failure(new Error(CANCELLED_ERROR)));
  }
}

function* mutationIsCurrent(
  agentId: string,
  ownership: ReturnType<typeof captureAgentMutationOwnership>,
): SagaGenerator<boolean> {
  return ownership.isCurrent(yield* selectAgentSessionWorkspaceId.effect(agentId));
}

function* dispatchToLifecycle(
  agentId: string,
  wsId: string,
  text: string,
  workspaceContextStr: string | undefined,
  options: LifecycleSendOptions,
  skipQueueCheck: boolean,
): SagaGenerator<void> {
  const ownership = captureAgentMutationOwnership(agentId, wsId);
  const submission = options.submission;
  function* current(): SagaGenerator<boolean> {
    return (
      (yield* mutationIsCurrent(agentId, ownership)) &&
      (!submission || (yield* selectSubmissionIsCurrent.effect(submission)))
    );
  }
  const supported = submission
    ? (yield* selectPendingSubmissionEntry.effect(submission.scope))?.supported === true
    : false;
  function* settle(
    outcome: 'accepted' | 'rejected' | 'uncertain',
    row?: QueuedMessage,
    queued = false,
  ): SagaGenerator<void> {
    if (submission && (yield* current()))
      yield* put(
        pendingSubmissionSettled(submission.scope, submission.id, outcome, Date.now(), row, queued),
      );
  }
  if (!(yield* current())) return;
  const workspace =
    wsId === CHIEF_WORKSPACE_ID
      ? createChiefVirtualWorkspace()
      : yield* selectWorkspaceById.effect(wsId);
  if (!workspace) {
    yield* settle('rejected');
    yield* put(chatSendFailed(agentId, m.agent_chatSend_workspaceNotFound_error({ id: wsId })));
    return;
  }
  const content = workspaceContextStr ? `${workspaceContextStr}\n\n${text.trim()}` : text.trim();

  // Pre-upload inline images (monorepo#3338): place each one into the
  // workspace's attachment registry (one placement request per image,
  // chunked when large) and swap the wire blocks to attachment references —
  // the send/queue frame stays constant-size. The chief workspace is
  // virtual (no attachment registry), so its sends keep the inline arm.
  // After success the recorded attempt carries the reference blocks (no
  // MB-scale base64 parked in Redux; a retry passes references through
  // untouched). Placement failure fails the send with the per-image reason
  // (never a silent drop) and records the retry blocks — references for the
  // images that did place, the inline blocks tagged with their placement
  // identity for the rest — so "Try again" replays instead of re-placing.
  if ((options.imageBlocks?.length ?? 0) > 0 && wsId !== CHIEF_WORKSPACE_ID) {
    const imageBlocks = options.imageBlocks as WireImageBlock[];
    try {
      options = {
        ...options,
        imageBlocks: yield* call(toImageReferenceBlocks, wsId, imageBlocks),
      };
    } catch (error) {
      if (!(yield* current())) return;
      yield* put(
        chatLastAttemptedMessageSet(
          agentId,
          buildRecordedAttempt(content, {
            ...options,
            imageBlocks: imageRetryBlocks(error, imageBlocks),
          }),
        ),
      );
      yield* settle('rejected');
      yield* put(chatSendFailed(agentId, error instanceof Error ? error.message : String(error)));
      return;
    }
  }

  if (!(yield* current())) return;
  const historyReady = yield* call(hydrateBeforeSend, agentId, wsId);
  if (!(yield* current())) return;
  if (!historyReady) {
    yield* put(chatLastAttemptedMessageSet(agentId, buildRecordedAttempt(content, options)));
    yield* settle('rejected');
    yield* put(chatSendFailed(agentId, m.agent_chatSend_historyFailed_error()));
    return;
  }
  const recordedAttempt = buildRecordedAttempt(content, {
    ...options,
    messageMetadata: withoutUnslothSwitchConfirmation(options.messageMetadata),
  });
  const isResponding = yield* selectAgentIsResponding.effect(agentId);
  if (!skipQueueCheck && isResponding) {
    if (!submission) yield* put(clearChatDraft(wsId, agentId));
    try {
      const queueOptions = {
        workspaceId: wsId,
        ...(supported && submission ? { messageId: submission.id } : {}),
        ...(options.imageBlocks !== undefined ? { imageBlocks: options.imageBlocks } : {}),
        ...(options.fileBlocks !== undefined ? { fileBlocks: options.fileBlocks } : {}),
        ...(options.messageMetadata !== undefined
          ? { messageMetadata: withoutUnslothSwitchConfirmation(options.messageMetadata) }
          : {}),
      };
      // Captured BEFORE the wire call: an authoritative snapshot folded while
      // the RPC is in flight — a live agent:queue:updated fold
      // (monorepo#2481) or a hydrate-reconciled fold (monorepo#2486) —
      // advances this seq, and the queue-on-send seed below must then yield
      // to it.
      yield* put(chatQueuedSendStarted(agentId));
      const queueSeqAtSend = getAgentQueueEventSnapshotSeq(agentId, wsId);
      if (submission) yield* put(pendingSubmissionSending(submission.scope, submission.id));
      const result = yield* call(
        [appClient.agents, appClient.agents.queue],
        agentId,
        content,
        queueOptions,
      );
      if (!(yield* current())) return;
      if (!result.success) {
        yield* put(chatLastAttemptedMessageSet(agentId, recordedAttempt));
        yield* settle('rejected');
        yield* put(
          chatSendFailed(
            agentId,
            result.error
              ? (remoteAttachmentFailure(result.error) ?? result.error)
              : m.agent_chatSend_queueRejected_error(),
          ),
        );
        return;
      }
      yield* put(chatErrorCleared(agentId));
      yield* put(chatModelUnavailableCleared(agentId));
      const queuedMessage = result.queuedMessage;
      if (supported) {
        yield* settle('accepted', queuedMessage, true);
        const turnId = result.turnId ?? queuedMessage?.turnId;
        if (queuedMessage && typeof turnId === 'string') {
          const retryMessage = (yield* selectAgentQueueMessages.effect(agentId, wsId)).find(
            (message) => message.id === queuedMessage.id || message.turnId === turnId,
          );
          yield* put(
            chatQueuedRetryRecordSet(
              agentId,
              queuedMessage.id,
              buildQueuedRecordedAttempt(retryMessage ?? queuedMessage, recordedAttempt),
              turnId,
              !retryMessage && (yield* selectSubmissionObserved.effect(submission!)),
            ),
          );
        }
        void loadChatTranscript(agentId, wsId);
        yield* call(() => hydrateAgentQueue(agentId, wsId).catch(() => undefined));
        return;
      }
      if (queuedMessage) {
        const turnId = result.turnId ?? queuedMessage.turnId;
        let retryMessage: QueuedMessage | undefined = queuedMessage;
        // Seed only when no authoritative snapshot — live agent:queue:updated
        // fold or hydrate-reconciled fold — landed since the send started: a
        // snapshot (including the shrunk-after-drain one) is at least as
        // fresh as this echo, so seeding over it would re-add a just-drained
        // row (monorepo#2481).
        if ((yield* current()) && getAgentQueueEventSnapshotSeq(agentId, wsId) === queueSeqAtSend) {
          const existing = yield* selectAgentQueueMessages.effect(agentId, wsId);
          const next = reconcileQueuedMessage(existing, queuedMessage);
          yield* put(replaceAgentQueue(agentId, next, wsId));
        } else if (yield* current()) {
          logger.debug(
            'queue-on-send seed superseded by an authoritative snapshot; reconciling via hydrate',
            { agentId, queuedMessageId: queuedMessage.id },
          );
          // Client-side apply order cannot rank the superseding snapshot
          // against this echo — a hydrate whose getQueue the daemon served
          // BEFORE this send would wrongly suppress a still-queued row
          // (monorepo#2486 review). By now the daemon has processed the
          // enqueue, so one reconciling hydrate returns the true queue in
          // both directions: the row if still queued, without it if drained.
          // Swallowed on failure — the enqueue itself succeeded, so a hydrate
          // error must not surface as chatSendFailed; the service leaves the
          // prior mirror intact on error.
          yield* call(() => hydrateAgentQueue(agentId, wsId).catch(() => undefined));
          retryMessage = (yield* selectAgentQueueMessages.effect(agentId, wsId)).find(
            (message) => message.id === queuedMessage.id || message.turnId === turnId,
          );
        }
        if (typeof turnId === 'string' && (yield* current())) {
          const record = buildQueuedRecordedAttempt(retryMessage ?? queuedMessage, recordedAttempt);
          yield* put(
            retryMessage
              ? chatQueuedRetryRecordSet(agentId, retryMessage.id, record, turnId)
              : chatQueuedRetryRecordSet(agentId, queuedMessage.id, record, turnId, true),
          );
        }
      }
      yield* settle('rejected');
    } catch (error) {
      if (!(yield* current())) return;
      const message = error instanceof Error ? error.message : String(error);
      yield* put(chatLastAttemptedMessageSet(agentId, recordedAttempt));
      yield* settle('uncertain');
      yield* put(chatSendFailed(agentId, m.agent_chatSend_queueFailed_error({ error: message })));
    }
    return;
  }

  yield* put(chatSendStarted(agentId, wsId, undefined, undefined, options.userAppMessageId));
  yield* put(chatLastAttemptedMessageSet(agentId, recordedAttempt));
  if (!submission) yield* put(clearChatDraft(wsId, agentId));
  try {
    if (submission) yield* put(pendingSubmissionSending(submission.scope, submission.id));
    yield* call(sendAgentMessage, agentId, content, workspace, options);
  } catch (error) {
    if (!(yield* mutationIsCurrent(agentId, ownership))) return;
    if (submission && !(yield* selectPendingSubmissionEntry.effect(submission.scope))) return;
    // The Unsloth switch refusal is a known pre-send refusal: nothing persisted.
    const unslothSwitch = unslothModelSwitchFromError(error);
    yield* settle(unslothSwitch ? 'rejected' : 'uncertain');
    yield* put(chatSendFailed(agentId, yield* sendFailureMessage(agentId, error)));
    if (unslothSwitch)
      yield* spawn(confirmUnslothSwitchAndResend, agentId, wsId, unslothSwitch, ownership);
  }
}

/**
 * The managed Unsloth server holds one model (PROTOCOL §5.5). Ask before a
 * send loads another one and unloads it for the listed agents; on confirm,
 * resend the refused message once with the confirmation flag.
 */
function* confirmUnslothSwitchAndResend(
  agentId: string,
  wsId: string,
  refusal: UnslothModelSwitchRefusal,
  ownership: ReturnType<typeof captureAgentMutationOwnership>,
): SagaGenerator<void> {
  const refused = yield* selectChatLastAttemptedMessage.effect(agentId);
  if (!refused) return;
  const accepted = yield* call(confirm, {
    title: m.agent_unslothSwitch_confirm_title(),
    description:
      refusal.agents.length === 1
        ? m.agent_unslothSwitch_confirmDescription_one({ model: refusal.requestedModel })
        : m.agent_unslothSwitch_confirmDescription_many({
            model: refusal.requestedModel,
            count: refusal.agents.length,
          }),
    items: refusal.agents.map((agent) => ({
      label: agent.agentName,
      ...(agent.workspaceTitle ? { detail: agent.workspaceTitle } : {}),
    })),
    confirmLabel: m.agent_unslothSwitch_confirm_label(),
    destructive: true,
  });
  // The confirmation covers only the refused attempt, for the same owner: a
  // newer send or retry, or an ownership change, voids it.
  if (!accepted || !(yield* mutationIsCurrent(agentId, ownership))) return;
  if ((yield* selectChatLastAttemptedMessage.effect(agentId)) !== refused) return;
  // The user confirmed loading this model; a model change since then voids it.
  const model = refused.options?.model ?? (yield* selectAgentSession.effect(agentId))?.model;
  if (model !== refusal.requestedModel) return;
  const admission = yield* call(prepareSubmissionRetry, agentId, wsId, refused);
  if (!admission || (admission !== 'legacy' && !admission.isCurrent())) return;
  // Resend through the agent's command queue, once, with the confirmation.
  yield* put(
    sendMessage(agentId, {
      wsId,
      text: refused.text,
      imageBlocks: refused.options?.imageBlocks,
      fileBlocks: refused.options?.fileBlocks,
      noteIds: refused.options?.noteIds,
      model: refusal.requestedModel,
      messageMetadata: { ...refused.options?.messageMetadata, [UNSLOTH_SWITCH_CONFIRM_KEY]: true },
      ...(admission !== 'legacy'
        ? {
            userAppMessageId: admission.submission.appMessageId,
            submission: { scope: admission.scope, id: admission.submission.id },
          }
        : {}),
    }),
  );
}

/**
 * A turn refused with `provider-profile-replacement-required` (§5.54) asks the
 * user to pick a replacement and flags the session so the model picker shows
 * the same prompt; it never retries on another account. Other failures keep
 * their message.
 */
function* sendFailureMessage(agentId: string, error: unknown): SagaGenerator<string> {
  if (unslothModelSwitchFromError(error)) return m.agent_unslothSwitch_notSent_error();
  const replacement = providerReplacementFromError(error);
  if (!replacement) {
    const message = error instanceof Error ? error.message : String(error);
    return remoteAttachmentFailure(message) ?? message;
  }
  yield* put(updateSession(agentId, { providerReplacementRequired: replacement }));
  const provider = yield* selectProviderDisplayName.effect(
    providerRefBaseId(replacement.providerRef),
  );
  return m.chat_modelPicker_warning_tooltip({
    title: m.chat_modelPicker_replacementRequired_title(),
    description:
      replacement.reason === 'provider-disabled'
        ? m.chat_modelPicker_replacementProviderDisabled_description({ provider })
        : m.chat_modelPicker_replacementProfileMissing_description({ provider }),
  });
}

function* handleSend(action: SendAction): SagaGenerator<void> {
  const { agentId, payload } = action.payload;
  if (!agentId || !payload.wsId) return;
  if (payload.queuedMessageId) {
    const ownership = captureAgentMutationOwnership(agentId, payload.wsId);
    try {
      yield* call(sendQueuedNow, agentId, payload.wsId, payload.queuedMessageId);
    } catch (error) {
      if (!(yield* mutationIsCurrent(agentId, ownership))) return;
      yield* put(chatLastAttemptedMessageSet(agentId, null));
      yield* put(chatSendFailed(agentId, error instanceof Error ? error.message : String(error)));
    }
    return;
  }
  if (!hasSendableMessageContent(payload.text, payload)) return;
  const forceSubmit = payload.forceSubmit === true;
  const steer =
    forceSubmit &&
    ((yield* selectSteerByDefaultAgent.effect(agentId)) ||
      (yield* selectForceSendSteersAgent.effect(agentId)));
  const view =
    payload.wsId === CHIEF_WORKSPACE_ID && !payload.text.trimStart().startsWith('/')
      ? desktopView(yield* selectDesktopViewId.effect())
      : undefined;
  const text =
    payload.wsId === CHIEF_WORKSPACE_ID ? withVoiceContextRule(payload.text) : payload.text;
  yield* dispatchToLifecycle(
    agentId,
    payload.wsId,
    view?.assistantContext ? text.trimEnd() + view.assistantContext : text,
    payload.workspaceContextStr,
    {
      submission: payload.submission,
      ...(payload.model !== undefined ? { model: payload.model } : {}),
      imageBlocks: payload.imageBlocks,
      fileBlocks: payload.fileBlocks,
      noteIds: payload.noteIds,
      messageMetadata: view?.assistantContext
        ? { ...payload.messageMetadata, desktopViewNote: view.id }
        : payload.messageMetadata,
      userAppMessageId: payload.userAppMessageId,
      priority: steer ? 'steer' : forceSubmit ? 'interrupt' : undefined,
      ...(payload.compactFirst ? { compactFirst: true } : {}),
    },
    forceSubmit,
  );
}

/**
 * Stop the agent's in-flight turn, bracketing the RPC with the
 * chatStopInitiated/chatStopCompleted interrupt flags. chatStopCompleted is
 * put exactly once on every path (success, throw, cancellation).
 */
function* performStop(agentId: string): SagaGenerator<void> {
  yield* put(chatStopInitiated(agentId));
  try {
    const result = yield* call(
      [appClient.agents, appClient.agents.stop],
      agentId,
      yield* selectAgentSessionWorkspaceId.effect(agentId),
    );
    if (!result.success)
      logger.warn('Agent stop was not acknowledged', { agentId, error: result.error });
  } finally {
    yield* put(chatStopCompleted(agentId));
  }
}

function* handleStop(action: StopAction): SagaGenerator<void> {
  const [agentId] = action.payload;
  let settled = false;
  try {
    const session = yield* selectAgentSession.effect(agentId);
    if (!session) {
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }
    try {
      yield* call(performStop, agentId);
      yield* put(action.success(undefined as void));
      settled = true;
    } catch (error) {
      yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
      settled = true;
    }
  } finally {
    if (!settled && (yield* cancelled())) {
      yield* put(action.failure(new Error(CANCELLED_ERROR)));
    }
  }
}

async function showNothingToRetry(): Promise<void> {
  try {
    const { notify } = await import('$lib/components/patterns/notify');
    notify.info(m.agent_chatSend_nothingToRetry_toast());
  } catch (error) {
    logger.error('Failed to surface retry no-op feedback', error);
  }
}

function* retryLastMessage(
  action: RetryAction | RetryModelAction,
  model?: string,
): SagaGenerator<void> {
  const [agentId, wsId] = action.payload;
  let settled = false;
  try {
    const lastAttempted = yield* selectChatLastAttemptedMessage.effect(agentId);
    if (!lastAttempted || !hasSendableMessageContent(lastAttempted.text, lastAttempted.options)) {
      yield* call(showNothingToRetry);
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }
    const retry = lastAttempted.submission
      ? yield* call(prepareSubmissionRetry, agentId, wsId, lastAttempted, model)
      : 'legacy';
    if (!retry) {
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }
    yield* call(
      dispatchToLifecycle,
      agentId,
      wsId,
      lastAttempted.text,
      undefined,
      {
        ...(retry !== 'legacy'
          ? {
              submission: { scope: retry.scope, id: retry.submission.id },
              userAppMessageId: retry.submission.appMessageId,
            }
          : {}),
        imageBlocks: lastAttempted.options?.imageBlocks,
        fileBlocks: lastAttempted.options?.fileBlocks,
        noteIds: lastAttempted.options?.noteIds,
        messageMetadata: lastAttempted.options?.messageMetadata,
        model: model ?? lastAttempted.options?.model,
      },
      false,
    );
    yield* put(action.success(undefined as void));
    settled = true;
  } catch (error) {
    yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) {
      yield* put(action.failure(new Error(CANCELLED_ERROR)));
    }
  }
}

function* handleRetry(action: RetryAction): SagaGenerator<void> {
  yield* call(retryLastMessage, action);
}

function* handleRetryWithModel(action: RetryModelAction): SagaGenerator<void> {
  yield* call(retryLastMessage, action, action.payload[2]);
}

async function showRetryProviderError(message: string): Promise<void> {
  try {
    const { notify } = await import('$lib/components/patterns/notify');
    notify.error(message, { duration: 6000 });
  } catch (error) {
    logger.error('Failed to surface provider-retry failure', error);
  }
}

/**
 * Retry the quota-failed turn on a different provider (#4455).
 *
 * Three ordered steps, each a hard gate on the next:
 *   1. Resolve a concrete model on the target provider from its `models.list`
 *      catalog. An empty/failed catalog aborts with a toast rather than
 *      calling setModel with a guessed id the daemon would reject.
 *   2. Switch the LIVE session via `agent.setModel` with an explicit
 *      `providerId` — the only FE→daemon path that carries a provider for a
 *      running agent (the daemon owns the child respawn + history replay).
 *   3. Only on a successful switch, redrive the failed turn inline in this
 *      handler so nothing queued behind it on the per-agent FIFO can move
 *      the session again before the redrive goes out:
 *      - an `error` session — every terminal quota failure, whether the
 *        composer, a wake (PR monitor, hook, sibling agent) or anything else
 *        started the turn — goes through the daemon's `agent.retry`, like the
 *        plain Retry button (intent-hq/intent#7226). The daemon holds the
 *        failed message requeued at its queue front and redrives it on the
 *        session's CURRENT model: the one step 2 just set;
 *      - otherwise the composer's resendable `lastAttemptedMessage` goes
 *        through the retry-with-model path with the picked model as an
 *        explicit override.
 *
 * When there is neither an `error` session nor a resendable message there is
 * nothing to redrive, so the handler reports that BEFORE step 1 instead of
 * moving the session to a new provider and then re-running nothing.
 *
 * A failed switch must NOT retry — that would re-send to the exhausted
 * provider and fail on quota all over again, which is exactly what the
 * banner exists to avoid.
 */
function* handleRetryWithProvider(action: RetryProviderAction): SagaGenerator<void> {
  const [agentId, wsId, providerId] = action.payload;
  let settled = false;
  try {
    // An `error` session ALWAYS redrives through the daemon, exactly like the
    // plain Retry button: the daemon holds the failed message requeued at its
    // queue front, so a renderer-side resend would run the prompt twice (the
    // resend, then the requeued copy), and `lastAttemptedMessage` may be a
    // leftover from an earlier composer turn rather than the turn that failed
    // (a wake-started turn never records one, intent-hq/intent#7226).
    const daemonRedrive = (yield* selectAgentSession.effect(agentId))?.status === AgentStatus.Error;
    const lastAttempted = yield* selectChatLastAttemptedMessage.effect(agentId);
    if (
      !daemonRedrive &&
      (!lastAttempted || !hasSendableMessageContent(lastAttempted.text, lastAttempted.options))
    ) {
      yield* call(showNothingToRetry);
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }

    let models: AuggieModel[] = [];
    try {
      const catalog = yield* call(getModelsForProviderForLoadingState, providerId, {
        workspaceId: wsId,
      });
      models = catalog.models;
    } catch (error) {
      logger.warn('Provider retry aborted; model catalog fetch failed', {
        agentId,
        providerId,
        error,
      });
    }
    // The user's configured model for this provider (`model.providerDefaults`,
    // mirrored renderer-side as `providerModels`), so a failover lands where
    // they already said it should.
    const providerModels = yield* selectProviderModels.effect();
    const model = pickModelForProvider(models, providerModels[providerId]);
    if (!model) {
      yield* call(
        showRetryProviderError,
        m.agent_chatSend_retryProviderNoModels_toast({ provider: providerId }),
      );
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }

    const result = yield* call(
      [agentClient, agentClient.setModel],
      agentId,
      model.value,
      wsId,
      providerId,
    );
    const switchError = result.ok
      ? result.data.success
        ? undefined
        : (result.data.error ?? m.agent_chatSend_retryProviderSwitchRejected_error())
      : result.error;
    if (switchError) {
      logger.warn('Provider retry aborted; setModel failed', {
        agentId,
        providerId,
        model: model.value,
        error: switchError,
      });
      yield* call(
        showRetryProviderError,
        m.agent_chatSend_retryProviderSwitchFailed_toast({
          provider: providerId,
          error: switchError,
        }),
      );
      yield* put(action.failure(new Error(switchError)));
      settled = true;
      return;
    }

    logger.info('Switched session provider for quota retry', {
      agentId,
      providerId,
      model: model.value,
    });
    // Both redrives run INLINE (a `call`, never a `put` back onto the FIFO):
    // the provider buttons stay rendered while this handler's catalog and
    // setModel RPCs are in flight, so a second click may already be queued
    // behind us. A put-back redrive would land AFTER that click, whose own
    // setModel has by then moved the session to a different provider. Calling
    // here keeps switch + redrive atomic per handler.
    if (daemonRedrive) {
      yield* call(redriveRequeuedTurn, action, agentId, wsId, providerId);
      settled = true;
      return;
    }
    // Non-error session: resend the composer's last attempt with an EXPLICIT
    // model override rather than the plain last-message retry. The plain path
    // resolves the wire model as `lastAttempted.options?.model ?? session.model`
    // — the first is the exhausted provider's model recorded on the original
    // attempt, and the second is the Redux session, which still holds the old
    // model until the daemon's asynchronous `agent:updated` lands. Either way
    // the redrive would re-send the model we just switched away from,
    // defeating the whole recovery. Passing `model.value` wins that `??` chain
    // outright, so the turn is issued on the provider the user actually
    // picked. `retryLastMessage` settles the synthetic action itself and
    // reports retry failures; this handler only awaits the inline worker, not
    // its request promise.
    const redrive = agentSessionRetryWithModelRequested(agentId, wsId, model.value);
    yield* call(retryLastMessage, redrive, model.value);
    yield* put(action.success(undefined as void));
    settled = true;
  } catch (error) {
    yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) {
      yield* put(action.failure(new Error(CANCELLED_ERROR)));
    }
  }
}

/**
 * Provider-retry redrive for an `error` session (intent-hq/intent#7226): ask
 * the daemon to redrive the message it requeued at the failure, now on the
 * provider the caller just switched to (`agent.retry` uses the session's
 * current model). Mirrors the plain Retry button's `error`-status path
 * (`chat-panel-ui-saga` `retryAgent`), except the failure banner is only
 * cleared once the daemon accepted the retry, so a refused retry leaves the
 * failure — and its recovery affordances — in place. A deleted agent
 * (`notFound`) drops its stale failure instead of offering Retry forever,
 * as `agent-failure-toast-saga` does. Settles `action`.
 */
function* redriveRequeuedTurn(
  action: RetryProviderAction,
  agentId: string,
  wsId: string,
  providerId: string,
): SagaGenerator<void> {
  const result = yield* call([appClient.agents, appClient.agents.retry], agentId, wsId);
  if (!result.ok && result.notFound) {
    logger.info('Provider retry target was deleted; dropping its stale failure', { agentId });
    yield* put(chatErrorCleared(agentId));
    yield* put(action.success(undefined as void));
    return;
  }
  if (!result.ok) {
    logger.warn('Provider retry switched provider but agent.retry failed', {
      agentId,
      providerId,
      error: result.error,
    });
    yield* call(
      showRetryProviderError,
      m.agent_chatSend_retryProviderRedriveFailed_toast({
        provider: providerId,
        error: result.error,
      }),
    );
    yield* put(action.failure(new Error(result.error)));
    return;
  }
  yield* put(chatErrorCleared(agentId));
  yield* put(
    updateSession(agentId, {
      status: result.redriven === false ? AgentStatus.RuntimeIdle : AgentStatus.Pending,
      stopReason: null,
    }),
  );
  if (result.redriven === false) yield* call(showNothingToRetry);
  yield* put(action.success(undefined as void));
}

function matchesUserStop(agentId: string) {
  return (action: { type: string; payload?: unknown }) =>
    action.type === agentSessionStopChatRequested.type &&
    Array.isArray(action.payload) &&
    action.payload[0] === agentId;
}

/**
 * Retry from the stalled state (monorepo#3402): cancel the hung turn and
 * re-send the identical last user input. Guarded on the stall still being
 * active when the command runs — a resumed event, a stream delta, or turn
 * end between the click and this handler makes it a silent no-op, so no
 * duplicate send can race a recovering turn. The re-send goes out through
 * the direct-send arm with `priority: 'interrupt'` (like force-send) so a
 * turn the daemon still considers in flight is preempted instead of the
 * retry auto-queueing behind it (docs/protocol/07-agent-streaming.md).
 */
function* handleRetryFromStalled(action: RetryFromStalledAction): SagaGenerator<void> {
  const [agentId, wsId] = action.payload;
  let settled = false;
  try {
    const statusEvents = yield* selectChatStatusEvents.effect(agentId);
    const lastChunkTime = yield* selectChatLastChunkTime.effect(agentId);
    if (!getActiveStalledEvent(statusEvents, lastChunkTime)) {
      logger.info('Stalled retry skipped; stall no longer active', { agentId });
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }
    const lastAttempted = yield* selectChatLastAttemptedMessage.effect(agentId);
    if (!lastAttempted || !hasSendableMessageContent(lastAttempted.text, lastAttempted.options)) {
      // Nothing recorded to re-send — just cancel the hung turn.
      yield* call(showNothingToRetry);
      yield* call(performStop, agentId);
      yield* put(action.success(undefined as void));
      settled = true;
      return;
    }
    // A user Cancel (agentSessionStopChatRequested) races the retry: it is
    // handled by a separate takeEvery, so without this guard the retry would
    // still re-send after the user chose to stop. Losing the race abandons
    // the re-send; the concurrent stop handler owns cancelling the turn.
    const { stoppedByUser } = yield* race({
      retried: call(function* retrySequence(): SagaGenerator<void> {
        yield* call(performStop, agentId);
        yield* call(
          dispatchToLifecycle,
          agentId,
          wsId,
          lastAttempted.text,
          undefined,
          {
            imageBlocks: lastAttempted.options?.imageBlocks,
            fileBlocks: lastAttempted.options?.fileBlocks,
            noteIds: lastAttempted.options?.noteIds,
            messageMetadata: lastAttempted.options?.messageMetadata,
            model: lastAttempted.options?.model,
            priority: 'interrupt' as const,
          },
          true,
        );
      }),
      stoppedByUser: take(matchesUserStop(agentId)),
    });
    if (stoppedByUser) {
      logger.info('Stalled retry abandoned; user requested stop', { agentId });
    }
    yield* put(action.success(undefined as void));
    settled = true;
  } catch (error) {
    yield* put(action.failure(error instanceof Error ? error : new Error(String(error))));
    settled = true;
  } finally {
    if (!settled && (yield* cancelled())) {
      yield* put(action.failure(new Error(CANCELLED_ERROR)));
    }
  }
}

function getCommandAgentId(action: ChatCommand): string {
  if (action.type === sendMessage.type) return (action as SendAction).payload.agentId;
  if (action.type === queuedMessageMutationRequested.type)
    return (action as QueuedMutationAction).payload[0].agentId;
  return (
    action as
      | SendQueuedBatchAction
      | ClearQueuedAction
      | StopAction
      | RetryAction
      | RetryModelAction
      | RetryProviderAction
      | RetryFromStalledAction
  ).payload[0];
}

function* rejectCommand(action: ChatCommand, error: Error): SagaGenerator<void> {
  if (action.type === queuedMessageMutationRequested.type) {
    yield* put(
      queuedMessageMutationFinished(
        (action as QueuedMutationAction).payload[0].requestId,
        error.message === CANCELLED_ERROR
          ? { status: 'cancelled' }
          : { status: 'failed', error: error.message },
      ),
    );
  } else if (action.type === sendQueuedMessagesNowRequested.type) {
    yield* put((action as SendQueuedBatchAction).failure(error));
  } else if (action.type === clearQueuedMessagesRequested.type) {
    yield* put((action as ClearQueuedAction).failure(error));
  } else if (action.type === agentSessionStopChatRequested.type) {
    yield* put((action as StopAction).failure(error));
  } else if (action.type === agentSessionRetryLastMessageRequested.type) {
    yield* put((action as RetryAction).failure(error));
  } else if (action.type === agentSessionRetryWithModelRequested.type) {
    yield* put((action as RetryModelAction).failure(error));
  } else if (action.type === agentSessionRetryWithProviderRequested.type) {
    yield* put((action as RetryProviderAction).failure(error));
  } else if (action.type === agentSessionRetryFromStalledRequested.type) {
    yield* put((action as RetryFromStalledAction).failure(error));
  }
}

function* runChatCommand(action: ChatCommand): SagaGenerator<void> {
  try {
    if (action.type === sendMessage.type) {
      yield* call(handleSend, action as SendAction);
    } else if (action.type === queuedMessageMutationRequested.type) {
      yield* call(handleQueuedMutation, action as QueuedMutationAction);
    } else if (action.type === sendQueuedMessagesNowRequested.type) {
      yield* call(handleSendQueuedBatch, action as SendQueuedBatchAction);
    } else if (action.type === clearQueuedMessagesRequested.type) {
      yield* call(handleClearQueued, action as ClearQueuedAction);
    } else if (action.type === agentSessionStopChatRequested.type) {
      yield* call(handleStop, action as StopAction);
    } else if (action.type === agentSessionRetryLastMessageRequested.type) {
      yield* call(handleRetry, action as RetryAction);
    } else if (action.type === agentSessionRetryFromStalledRequested.type) {
      yield* call(handleRetryFromStalled, action as RetryFromStalledAction);
    } else if (action.type === agentSessionRetryWithProviderRequested.type) {
      yield* call(handleRetryWithProvider, action as RetryProviderAction);
    } else {
      yield* call(handleRetryWithModel, action as RetryModelAction);
    }
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    logger.error('Chat command failed unexpectedly', {
      agentId: getCommandAgentId(action),
      actionType: action.type,
      error: failure,
    });
    if (action.type === sendMessage.type) {
      yield* put(chatSendFailed(getCommandAgentId(action), failure.message));
    } else {
      yield* call(rejectCommand, action, failure);
    }
  }
}

function* discardPendingCommand(action: ChatCommand): SagaGenerator<void> {
  yield* call(rejectCommand, action, new Error(CANCELLED_ERROR));
}

export function* chatSendSaga(): SagaGenerator<void> {
  yield* takeEvery(agentSessionStopChatRequested, runChatCommand);
  yield* takeEveryByContextFIFO(ORDINARY_CHAT_COMMANDS, getCommandAgentId, runChatCommand, {
    onDiscardPending: discardPendingCommand,
  });
}
