import { dockSendTimingFor } from '$store/renderer/utils/submission-timing';
import { selectDockDraftSynchronization } from '../dock-conversation-selectors';
import type { SharedDraftSnapshot } from '$shared/types/chat-draft-sync';
import {
  evidenceMessageItems,
  prepareEvidenceMessage,
} from '$features/hud/composer/prepare-evidence-message';
import { DockSendError, dockSendFailure } from '$features/hud/composer/dock-send-diagnostics';
import { createLogger } from '$lib/utils/client-logger';
import { dockMediaEditSaga } from './dock-media-edit-saga';
import { dockContextLinksSaga } from './dock-context-links-saga';
import { dockShortcutSaga } from './dock-shortcut-saga';
import { readDockLastTool } from '../dock-composer-last-tool';
import {
  extractAttachmentBlocks,
  buildWorkspaceContextString,
} from '$lib/components/chat/composer-submission';
import {
  serializeDraftAttachments,
  deserializeDraftAttachments,
  readDraftAttachmentScreens,
} from '$lib/components/chat/chat-draft-attachments';
import {
  DOCK_EVIDENCE_LIMITS,
  dockEvidenceFingerprint,
  dockEvidenceId,
  dockEvidenceImageItemIds,
  dockClipItemIds,
  fromDockDraftEvidence,
  hasDockEvidence,
  toDockDraftEvidence,
  validDockWireTokens,
  type DockComposerEvidence,
  type DockImagePlacementRecord,
} from '$shared/dock-evidence';
import { formatInteger } from '$lib/i18n/format';
import { captureDockPlacementBinding } from '$features/hud/composer/dock-evidence-placement';
import { dockEvidenceSaga, evidenceOf, dockMediaNativeService } from './dock-evidence-saga';
import { dockNativeSessionSaga } from './dock-native-session-saga';
import { hasBlockingAttachments } from '$lib/components/chat/input/context-api';
import { setComposerContextItems } from '../../transient-ui/transient-ui-slice';
import { readDockLastAgent, rememberDockLastAgent } from '../dock-conversation-last-agent';
import { selectComposerContextItems } from '../../transient-ui/transient-ui-selectors';
import {
  selectCheckedPanels,
  selectCheckedSelections,
} from '../../multi-panel-context/multi-panel-context-selectors';
import { createAppMessageId } from '$shared/utils/app-message-id';
import {
  selectPendingSubmissionEntry,
  selectPendingSubmissionsState,
} from '../../pending-submissions/pending-submissions-selectors';
import {
  takeEveryFromSelector,
  takeLatestFromSelector,
  type SelectorChannelPayload,
} from '@themislib/themis/saga';
import {
  selectConversationGoalSupported,
  selectPrincipalActionContext,
} from '../../principal/principal-selectors';
import { isGoalCommandText } from '$features/conversation-goal/utils/goal-command';
import { sendDockGoalCommand } from './dock-goal-command';
import { call, fork, put, take, takeLatest, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import {
  createCollection,
  getItem,
  getItems,
} from '@themislib/themis/utils/collections/collection-utils';
import { store as appStore } from '$store/renderer/store';
import { appClient } from '$lib/client';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { WorkspaceStatus } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import { loadDockConversationAgents } from '$features/hud/dock-conversation-agents';
import {
  acquireChatInterestLease,
  releaseChatInterestLease,
} from '$features/agent/utils/chat-interest-leases';
import { admitChatMessage } from '$features/agent/chat-submission';
import { resumePromptForSend } from '$features/resume-cost/resume-cost-gate';
import { dockResumePromptOpened } from '$features/resume-cost/resume-cost-slice';
import { handOffCarryFromPrepared } from '$features/resume-cost/utils/hand-off-carry';
import { requestChatMessageRetry } from '$features/agent/chat-submission-retry';
import { hydrateAgentQueue } from '$features/agent/agent-queue-read-service';
import { getPrincipalActionContext } from '../../principal/principal-context';
import { createChiefVirtualWorkspace } from '../../workspace-agents/chief-virtual-workspace';
import { selectChiefActiveAgentId } from '../../sidebar-nav/sidebar-nav-selectors';
import { selectWorkspaceParticipationContext } from '../../workspace/workspace-selectors';
import { setWorkspaceEntity } from '../../workspace/workspace-slice';
import {
  chatTrackedWorkspaceSet,
  initializeChatRequested,
  sendMessage,
} from '../../chat-state/chat-state-slice';
import {
  chatDraftOwnerOpened,
  chatDraftOwnerReleased,
  chatDraftRestoreRequested,
  chatDraftRestoreSettled,
  chatDraftSaveScheduled,
  chatDraftSaveCancelled,
  chatDraftClearRequested,
} from '../../chat-drafts/chat-drafts-slice';
import { selectChatDraftOwnerView } from '../../chat-drafts/chat-drafts-selectors';
import { selectDockConversationView } from '../dock-conversation-selectors';
import {
  openDockConversationRequested,
  closeDockConversationRequested,
  selectDockConversationAgentRequested,
  reloadDockConversationRequested,
  sendDockConversationRequested,
  retryDockConversationSendRequested,
  dockConversationContextSet,
  dockEvidenceServerCapabilitiesProbeRequested,
  dockEvidenceToolRemembered,
  dockConversationLoaded,
  dockConversationFailed,
  dockConversationDraftChanged,
  dockConversationContextItemsChanged,
  dockConversationDraftRestored,
  dockConversationDraftShared,
  dockConversationDraftAdmitted,
  dockConversationHandOffAdmitted,
  dockConversationDraftRecovered,
  prepareDockHandOffCarryRequested,
  clearDockHandOffDraftRequested,
  dockConversationDeliveryTracked,
  dockConversationDeliverySettled,
  dockConversationRetryArmed,
  dockConversationSendState,
  dockEvidenceAnnotationEndRequested,
  dockEvidenceCleared,
  dockEvidenceRestored,
  dockEvidenceShared,
  dockEvidencePlacementRecorded,
} from '../dock-conversation-slice';

const sendLogger = createLogger('DockSend');

function current(generation: number, authority: string): boolean {
  return (
    appStore.state.dockConversation.generation === generation &&
    getPrincipalActionContext(appStore.state) === authority
  );
}
/** Draft attachments with the pair's screen evidence (dimensions, numbered marks, clips). */
function draftAttachments(
  workspaceId: string,
  agentId: string,
  items = selectComposerContextItems.select(appStore.state, workspaceId, agentId),
) {
  return serializeDraftAttachments(items, toDockDraftEvidence(evidenceOf(workspaceId, agentId)));
}
function* applySharedDraft(
  workspaceId: string,
  agentId: string,
  snapshot: SharedDraftSnapshot,
  revision: number,
): SagaGenerator<SharedDraftSnapshot> {
  const items = deserializeDraftAttachments(snapshot.attachments);
  const present = new Set(items.map((item) => item.id));
  const evidence = fromDockDraftEvidence(
    dockEvidenceId(workspaceId, agentId),
    readDraftAttachmentScreens(snapshot.attachments).filter(([id]) => present.has(id)),
    items.map((item) => ({
      contextItemId: item.id,
      attachmentId: item.attachmentId,
      path: item.path,
    })),
  );
  yield* put(setComposerContextItems(workspaceId, agentId, items));
  yield* put(dockEvidenceShared(workspaceId, agentId, evidence));
  yield* put(
    dockConversationDraftShared(workspaceId, agentId, snapshot.text, items.length > 0, revision),
  );
  // The dirty baseline must use the same parsed projection as draftAttachments.
  // Derive it from the requested snapshot, never from intervening local typing.
  return {
    text: snapshot.text,
    attachments: serializeDraftAttachments(items, toDockDraftEvidence(evidence)),
  };
}
function* saveDrafts(
  ownerId: string,
  workspaceId: string,
  agentId: string,
  authority: string,
): SagaGenerator<void> {
  let baseline = JSON.stringify({
    text:
      getItem(appStore.state.dockConversation.drafts, dockEvidenceId(workspaceId, agentId))?.text ??
      '',
    attachments: draftAttachments(workspaceId, agentId),
  });
  let observed = selectDockDraftSynchronization.select(appStore.state, workspaceId, agentId);
  let evidenceSnapshot = JSON.stringify(toDockDraftEvidence(observed.evidence));
  let applyingShared = false;
  function* saveCurrent(): SagaGenerator<void> {
    if (getPrincipalActionContext(appStore.state) !== authority) return;
    const draft = getItem(
      appStore.state.dockConversation.drafts,
      dockEvidenceId(workspaceId, agentId),
    );
    if (!draft?.restored) return;
    yield* put(
      chatDraftSaveScheduled(ownerId, crypto.randomUUID(), {
        workspaceId,
        agentId,
        text: draft.text,
        attachments: draftAttachments(workspaceId, agentId),
        rollback: null,
      }),
    );
  }
  // Other services own shared-draft and native evidence actions. Observe their
  // resulting pair state; these selector workers cancel with this conversation.
  yield* takeEveryFromSelector(
    selectDockDraftSynchronization,
    [workspaceId, agentId],
    function* ({ payload }) {
      if (getPrincipalActionContext(appStore.state) !== authority) return;
      const previous = observed;
      observed = payload;
      const nextEvidence = JSON.stringify(toDockDraftEvidence(payload.evidence));
      const evidenceChanged = nextEvidence !== evidenceSnapshot;
      evidenceSnapshot = nextEvidence;
      // Applying a peer snapshot updates evidence before text. Never publish
      // that intermediate document back as a new local edit.
      if (applyingShared) return;
      if (payload.clearRevision !== previous.clearRevision)
        baseline = JSON.stringify({ text: '', attachments: [] });
      const shared = payload.shared;
      if (shared && shared !== previous.shared) {
        const draft = getItem(
          appStore.state.dockConversation.drafts,
          dockEvidenceId(workspaceId, agentId),
        );
        if (!draft) return;
        const snapshot = JSON.stringify({
          text: draft.text,
          attachments: draftAttachments(workspaceId, agentId),
        });
        if (shared.origin === ownerId || snapshot === JSON.stringify(shared.snapshot))
          baseline = JSON.stringify(shared.snapshot);
        else if (snapshot === baseline) {
          applyingShared = true;
          try {
            baseline = JSON.stringify(
              yield* applySharedDraft(workspaceId, agentId, shared.snapshot, draft.revision),
            );
          } finally {
            applyingShared = false;
          }
        }
      } else if (evidenceChanged) yield* saveCurrent();
    },
  );
  yield* takeEvery(
    [dockConversationDraftChanged, dockConversationDraftRecovered],
    function* ({ payload: [ws, agent] }) {
      if (ws === workspaceId && agent === agentId) yield* saveCurrent();
    },
  );
}
function* conversationLifetime(): SagaGenerator<void> {
  const { workspaceId, generation, agentId: requestedAgent } = appStore.state.dockConversation;
  if (!workspaceId) return;
  const authority = getPrincipalActionContext(appStore.state);
  if (!authority) {
    yield* put(dockConversationFailed(generation, m.dock_conversation_offline_description()));
    return;
  }
  const identity = JSON.stringify([
    appStore.state.connections.windowBackendId,
    appStore.state.principal.snapshot?.principal.id,
  ]);
  yield* put(dockConversationContextSet(identity, authority));
  let leasedAgent: string | null = null;
  const ownerId = `dock-conversation:${crypto.randomUUID()}`;
  try {
    const workspace =
      workspaceId === CHIEF_WORKSPACE_ID
        ? createChiefVirtualWorkspace()
        : yield* call([appClient.workspaces, appClient.workspaces.get], workspaceId);
    if (!current(generation, authority)) return;
    if (!workspace || workspace.status === WorkspaceStatus.Deleted || workspace.pendingDeleteAt)
      throw new Error('unavailable');
    yield* put(setWorkspaceEntity(workspace));
    const agents = yield* call(loadDockConversationAgents, workspaceId);
    if (!current(generation, authority)) return;
    const selectedChief =
      workspaceId === CHIEF_WORKSPACE_ID ? selectChiefActiveAgentId.select(appStore.state) : null;
    const backendScope = appStore.state.connections.windowBackendId;
    const remembered = requestedAgent ? null : readDockLastAgent(backendScope, workspaceId);
    const chosen = requestedAgent
      ? agents.find((row) => row.id === requestedAgent)
      : workspaceId === CHIEF_WORKSPACE_ID
        ? (agents.find((row) => row.id === selectedChief) ?? agents[0])
        : (agents.find((row) => row.id === remembered) ?? agents.find((row) => row.isMain));
    if (!chosen) {
      yield* put(
        dockConversationLoaded(
          generation,
          workspaceId,
          workspace.title || workspaceId,
          agents,
          null,
        ),
      );
      return;
    }
    const target = yield* call([appClient.agents, appClient.agents.get], chosen.id, workspaceId);
    if (!current(generation, authority)) return;
    if (
      !target ||
      target.workspaceId !== workspaceId ||
      target.retiredAt ||
      target.pendingDeleteAt ||
      target.status === 'deleted'
    )
      throw new Error('unavailable');
    leasedAgent = chosen.id;
    if (requestedAgent) rememberDockLastAgent(backendScope, workspaceId, chosen.id);
    acquireChatInterestLease(chosen.id, ownerId);
    yield* put(chatTrackedWorkspaceSet(chosen.id, workspaceId));
    yield* put(initializeChatRequested(chosen.id, { wsId: workspaceId }));
    yield* put(
      dockConversationLoaded(
        generation,
        workspaceId,
        workspace.title || workspaceId,
        agents,
        chosen.id,
      ),
    );
    yield* fork(function* () {
      yield* call(hydrateAgentQueue, chosen.id, workspaceId);
    });
    yield* put(chatDraftOwnerOpened(ownerId));
    const requestId = crypto.randomUUID();
    const restoreRevision =
      getItem(appStore.state.dockConversation.drafts, dockEvidenceId(workspaceId, chosen.id))
        ?.revision ?? 0;
    const restoreItems = JSON.stringify(
      selectComposerContextItems.select(appStore.state, workspaceId, chosen.id),
    );
    yield* put(chatDraftRestoreRequested(ownerId, requestId, workspaceId, chosen.id));
    while (true) {
      const restore = selectChatDraftOwnerView.select(appStore.state, ownerId)?.restore;
      if (restore?.requestId === requestId && restore.status !== 'pending') {
        if (!current(generation, authority)) return;
        if (restore.status === 'failed') throw new Error('draft-restore-failed');
        const existing = getItem(
          appStore.state.dockConversation.drafts,
          JSON.stringify([workspaceId, chosen.id]),
        );
        const shared = selectChatDraftOwnerView.select(appStore.state, ownerId)?.shared;
        if (
          shared &&
          (existing?.revision ?? 0) === restoreRevision &&
          JSON.stringify(
            selectComposerContextItems.select(appStore.state, workspaceId, chosen.id),
          ) === restoreItems
        ) {
          yield* applySharedDraft(workspaceId, chosen.id, shared.snapshot, restoreRevision);
          break;
        }
        // Live pair-scoped attachments and user edits win over a late restore.
        if (
          (!existing || existing.revision === 0) &&
          selectComposerContextItems.select(appStore.state, workspaceId, chosen.id).length === 0
        ) {
          const attachments = restore.draft?.attachments ?? [];
          const restoredItems = deserializeDraftAttachments(attachments);
          yield* put(setComposerContextItems(workspaceId, chosen.id, restoredItems));
          // Marks persist beside their screenshot; only still-present items rebuild evidence.
          const present = new Set(restoredItems.map((item) => item.id));
          yield* put(
            dockEvidenceRestored(
              workspaceId,
              chosen.id,
              fromDockDraftEvidence(
                dockEvidenceId(workspaceId, chosen.id),
                readDraftAttachmentScreens(attachments).filter(([id]) => present.has(id)),
                restoredItems.map((item) => ({
                  contextItemId: item.id,
                  attachmentId: item.attachmentId,
                  path: item.path,
                })),
              ),
            ),
          );
        }
        yield* put(
          dockConversationDraftRestored(
            workspaceId,
            chosen.id,
            restore.draft?.text ?? '',
            !!restore.draft?.attachments.length,
          ),
        );
        break;
      }
      yield* take(chatDraftRestoreSettled);
    }
    yield* fork(saveDrafts, ownerId, workspaceId, chosen.id, authority);
    const draft = getItem(
      appStore.state.dockConversation.drafts,
      JSON.stringify([workspaceId, chosen.id]),
    );
    if (draft && draft.revision > 0)
      yield* put(
        chatDraftSaveScheduled(ownerId, crypto.randomUUID(), {
          workspaceId,
          agentId: chosen.id,
          text: draft.text,
          attachments: draftAttachments(workspaceId, chosen.id),
          rollback: null,
        }),
      );
    // Root takeLatest cancels this lifetime on selection, close, or reload.
    yield* take(closeDockConversationRequested);
  } catch {
    if (current(generation, authority))
      yield* put(dockConversationFailed(generation, m.dock_conversation_loadFailed_error()));
  } finally {
    // A keyed composer cannot finish an in-flight placement after it unmounts.
    // Keep its staged file as a retryable draft, never a permanently placing pill.
    if (leasedAgent && getPrincipalActionContext(appStore.state) === authority) {
      const items = selectComposerContextItems.select(appStore.state, workspaceId, leasedAgent);
      if (items.some((item) => item.placementStatus === 'placing')) {
        const retained = items.map((item) =>
          item.placementStatus === 'placing'
            ? { ...item, placementStatus: 'failed' as const, placementProgress: undefined }
            : item,
        );
        yield* put(setComposerContextItems(workspaceId, leasedAgent, retained));
        const draft = getItem(
          appStore.state.dockConversation.drafts,
          JSON.stringify([workspaceId, leasedAgent]),
        );
        if (draft?.restored)
          yield* put(
            chatDraftSaveScheduled(ownerId, crypto.randomUUID(), {
              workspaceId,
              agentId: leasedAgent,
              text: draft.text,
              attachments: draftAttachments(workspaceId, leasedAgent, retained),
              rollback: null,
            }),
          );
      }
    }
    if (leasedAgent) releaseChatInterestLease(leasedAgent, ownerId);
    if (getPrincipalActionContext(appStore.state) !== authority)
      yield* put(chatDraftSaveCancelled(ownerId));
    yield* put(chatDraftOwnerReleased(ownerId));
  }
}
function* sendReply(
  action:
    | ReturnType<typeof sendDockConversationRequested>
    | ReturnType<typeof retryDockConversationSendRequested>,
): SagaGenerator<void> {
  const { workspaceId, agentId, generation, authority } = appStore.state.dockConversation;
  const retry = action.type === retryDockConversationSendRequested.type;
  const prompt = action.type === sendDockConversationRequested.type ? action.payload[0] : undefined;
  if (prompt && (prompt.workspaceId !== workspaceId || prompt.agentId !== agentId)) return;
  const view = selectDockConversationView.select(appStore.state);
  if (
    !workspaceId ||
    !agentId ||
    !authority ||
    !current(generation, authority) ||
    !selectWorkspaceParticipationContext.select(appStore.state, workspaceId) ||
    view.loading ||
    view.attention ||
    view.sending ||
    (retry && !view.canRetry) ||
    (!retry && view.blocked)
  )
    return;
  const draft = getItem(
    appStore.state.dockConversation.drafts,
    JSON.stringify([workspaceId, agentId]),
  );
  const pairItems = selectComposerContextItems.select(appStore.state, workspaceId, agentId);
  // The click also owns an immutable evidence snapshot. Raw screenshots are not
  // sent as-is: each is replaced by its burned composite (marks + numbers).
  const liveEvidence = evidenceOf(workspaceId, agentId);
  const evidenceOwned = new Set([
    ...dockEvidenceImageItemIds(liveEvidence),
    ...dockClipItemIds(liveEvidence),
  ]);
  const promptItems = prompt?.contextItems ?? pairItems;
  // Snapshot the entire prompt before target validation; no File handles cross Redux.
  // Evidence bytes are never composer pills, so they join from the pair if omitted.
  const clickedItems = structuredClone([
    ...promptItems,
    ...pairItems.filter(
      (row) => evidenceOwned.has(row.id) && !promptItems.some((item) => item.id === row.id),
    ),
  ]);
  const clickedDraft = draft
    ? { text: prompt?.text ?? draft.text, revision: draft.revision }
    : null;
  const evidence: DockComposerEvidence | null =
    liveEvidence && hasDockEvidence(liveEvidence) ? structuredClone(liveEvidence) : null;
  const sendItems = evidenceMessageItems(clickedItems, evidence);
  const blocks = extractAttachmentBlocks(sendItems);
  if (
    !retry &&
    (!clickedDraft ||
      hasBlockingAttachments(clickedItems) ||
      !!liveEvidence?.capture.pending ||
      !!liveEvidence?.images.some((image) => image.mediaError) ||
      !!liveEvidence?.clips.some((clip) => clip.mediaError) ||
      // Narration or chips not yet committed by the editor would be lost or resent.
      (liveEvidence?.insertions.length ?? 0) > 0 ||
      liveEvidence?.dictation?.status === 'transcribing' ||
      liveEvidence?.clips.some(
        (clip) => clip.status === 'recording' || clip.status === 'placing',
      ) ||
      !validDockWireTokens(clickedDraft.text, evidence ?? undefined) ||
      (!clickedDraft.text.trim() &&
        !sendItems.length &&
        !blocks.imageBlocks.length &&
        !blocks.fileBlocks.length &&
        !evidence))
  )
    return;
  // A `/goal` command refuses every attachment itself, before the file limit.
  if (
    !retry &&
    clickedDraft &&
    selectConversationGoalSupported.select(appStore.state) &&
    isGoalCommandText(clickedDraft.text)
  ) {
    yield* sendDockGoalCommand({
      generation,
      workspaceId,
      agentId,
      text: clickedDraft.text,
      revision: clickedDraft.revision,
      composerSubmissionId: prompt?.submissionId ?? null,
      hasAttachments: blocks.imageBlocks.length > 0 || blocks.fileBlocks.length > 0 || !!evidence,
      isCurrent: () => current(generation, authority),
    });
    return;
  }
  // A restored or pasted draft can exceed the ordinary-file limit the editor enforces on add.
  // Evidence screenshots and clips are separate; refusal keeps the draft and admits nothing.
  const ordinaryFiles = clickedItems.filter(
    (item) =>
      item.type === 'file' && !item.imageData && !item.imageMimeType && !evidenceOwned.has(item.id),
  ).length;
  if (!retry && ordinaryFiles > DOCK_EVIDENCE_LIMITS.files) {
    yield* put(
      dockConversationSendState(
        generation,
        false,
        m.dock_composer_fileLimit_error({ limit: formatInteger(DOCK_EVIDENCE_LIMITS.files) }),
      ),
    );
    return;
  }
  const contextFingerprint = JSON.stringify(pairItems);
  const evidenceFingerprint = evidence ? dockEvidenceFingerprint(evidence) : undefined;
  const scopedContext = appStore.state.multiPanelContext.workspaceId === workspaceId;
  const checkedPanels = scopedContext ? selectCheckedPanels.select(appStore.state) : [];
  const checkedSelections = scopedContext ? selectCheckedSelections.select(appStore.state) : [];
  // Placement requests bind to the backend this click belongs to.
  const binding = captureDockPlacementBinding();
  const clickedPayload = {
    wsId: workspaceId,
    text: clickedDraft?.text ?? '',
    contextItems: sendItems,
    workspaceContextStr: buildWorkspaceContextString(sendItems, checkedPanels, checkedSelections),
    ...(blocks.imageBlocks.length ? { imageBlocks: blocks.imageBlocks } : {}),
    ...(blocks.fileBlocks.length ? { fileBlocks: blocks.fileBlocks } : {}),
    ...(prompt?.forceSubmit ? { forceSubmit: true } : {}),
  };
  yield* put(dockConversationSendState(generation, true, null));
  // Cancelling the saga also retires its async shared preparation continuation.
  let preparationActive = true;
  const timing = dockSendTimingFor(prompt?.submissionId);
  try {
    timing?.stage('target');
    const target = yield* call([appClient.agents, appClient.agents.get], agentId, workspaceId);
    if (!current(generation, authority)) return;
    if (
      !target ||
      target.workspaceId !== workspaceId ||
      target.retiredAt ||
      target.pendingDeleteAt ||
      target.status === 'deleted'
    )
      throw new Error('unavailable');
    const latestView = selectDockConversationView.select(appStore.state);
    if (latestView.attention || (retry && !latestView.canRetry)) return;
    if (retry) {
      if (draft && draft.delivery?.revision === draft.revision)
        yield* put(dockConversationRetryArmed(workspaceId, agentId, draft.revision));
      yield* call(requestChatMessageRetry, agentId, workspaceId);
      return;
    }
    // The click owns this immutable snapshot. Edits made during validation are
    // a different draft revision and must neither be sent nor cleared here.
    if (!clickedDraft) return;
    // Resume cost: before a user send re-sends a large, cache-expired context,
    // hold it for the resume prompt. The draft stays; an answer resends it.
    if (!prompt?.resumeChoice) {
      const resume = resumePromptForSend(appStore.state, agentId, { session: target });
      if (resume) {
        yield* put(
          dockResumePromptOpened(
            {
              workspaceId,
              agentId,
              text: clickedDraft.text,
              contextItems: structuredClone(promptItems),
              draftRevision: clickedDraft.revision,
              contextFingerprint,
              ...(evidenceFingerprint ? { evidenceFingerprint } : {}),
              ...(prompt?.forceSubmit ? { forceSubmit: true } : {}),
              ...(prompt?.submissionId ? { submissionId: prompt.submissionId } : {}),
            },
            resume,
          ),
        );
        return;
      }
    }
    timing?.stage('preparation');
    const payload = yield* call(prepareEvidenceMessage, {
      timing,
      workspaceId,
      agentId,
      evidence,
      clickedItems,
      sendItems,
      clickedPayload,
      binding,
      service: dockMediaNativeService(),
      current: () => preparationActive && current(generation, authority),
      onRecord: (record: DockImagePlacementRecord) =>
        appStore.dispatch(dockEvidencePlacementRecorded(workspaceId, agentId, record)),
    });
    if (!current(generation, authority)) return;
    if (!payload) {
      yield* put(
        dockConversationSendState(generation, false, m.dock_conversation_nothingToSend_error()),
      );
      return;
    }
    const appMessageId = createAppMessageId();
    const admitted = admitChatMessage(appStore, agentId, {
      ...payload,
      userAppMessageId: appMessageId,
    });
    if (!admitted) throw new Error('not-admitted');
    timing?.admit(admitted.scope, admitted.submission.id);
    // Register draft ownership before dispatch can produce a fast acknowledgement.
    yield* put(
      dockConversationDeliveryTracked(workspaceId, agentId, {
        reference: { scope: admitted.scope, id: admitted.submission.id },
        revision: clickedDraft.revision,
        authority,
        contextFingerprint,
        ...(evidenceFingerprint ? { evidenceFingerprint } : {}),
        recovery: {
          text: clickedDraft.text,
          contextItems: createCollection('id', clickedItems),
          ...(evidence ? { evidence } : {}),
        },
        composerSubmissionId: prompt?.submissionId,
      }),
    );
    // Match main chat: local admission owns cleanup, not a later daemon acknowledgement.
    yield* clearAdmittedDraft(workspaceId, agentId);
    // Sending ends an annotate session; its marks went with this message.
    if (evidence && evidenceOf(workspaceId, agentId)?.annotation)
      yield* put(dockEvidenceAnnotationEndRequested(workspaceId, agentId));
    yield* put(
      sendMessage(agentId, {
        ...payload,
        userAppMessageId: appMessageId,
        submission: { scope: admitted.scope, id: admitted.submission.id },
        ...(prompt?.resumeChoice === 'compact' ? { compactFirst: true } : {}),
      }),
    );
    yield* reconcileDeliveries();
  } catch (error) {
    // Stage and bounded code only: never the prompt, file names or ids.
    timing?.finish('failed');
    sendLogger.warn('Dock reply send failed', dockSendFailure(error, 'admission'));
    if (current(generation, authority))
      yield* put(
        dockConversationSendState(
          generation,
          false,
          error instanceof DockSendError && error.code === 'image-budget-exceeded'
            ? m.dock_conversation_imageBudget_error()
            : m.dock_conversation_sendFailed_error(),
        ),
      );
    return;
  } finally {
    preparationActive = false;
    timing?.cancelBeforeAdmission();
    if (current(generation, authority) && appStore.state.dockConversation.sending)
      yield* put(dockConversationSendState(generation, false, null));
  }
}
function* trackRetryAdmissions(): SagaGenerator<void> {
  const authority = getPrincipalActionContext(appStore.state);
  if (!authority) return;
  for (const draft of getItems(appStore.state.dockConversation.drafts)) {
    const prior = draft.delivery;
    if (!prior || prior.authority !== authority || draft.retryRevision !== draft.revision) continue;
    const currentEntry = selectPendingSubmissionsState.select(appStore.state).byAgentId[
      prior.reference.scope.agentId
    ];
    if (!currentEntry || currentEntry.scope.workspaceId !== prior.reference.scope.workspaceId)
      continue;
    const entry = selectPendingSubmissionEntry.select(appStore.state, currentEntry.scope);
    if (!entry) continue;
    const candidates = getItems(entry.submissions).filter(
      (input) => input.id !== prior.reference.id && input.content === draft.text.trim(),
    );
    // Ambiguous ownership never authorizes clearing a draft.
    if (candidates.length !== 1) continue;
    yield* put(
      dockConversationDeliveryTracked(entry.scope.workspaceId, entry.scope.agentId, {
        reference: { scope: entry.scope, id: candidates[0].id },
        revision: draft.revision,
        authority,
        contextFingerprint: prior.contextFingerprint,
        recovery: prior.recovery,
        composerSubmissionId: prior.composerSubmissionId,
      }),
    );
    yield* clearAdmittedDraft(entry.scope.workspaceId, entry.scope.agentId);
  }
}
function* clearAdmittedDraft(workspaceId: string, agentId: string): SagaGenerator<void> {
  const draft = getItem(
    appStore.state.dockConversation.drafts,
    JSON.stringify([workspaceId, agentId]),
  );
  const delivery = draft?.delivery;
  if (!draft || !delivery || delivery.authority !== getPrincipalActionContext(appStore.state))
    return;
  if (
    draft.revision !== delivery.revision ||
    (delivery.contextFingerprint !== undefined &&
      delivery.contextFingerprint !==
        JSON.stringify(selectComposerContextItems.select(appStore.state, workspaceId, agentId))) ||
    (delivery.evidenceFingerprint !== undefined &&
      delivery.evidenceFingerprint !== dockEvidenceFingerprint(evidenceOf(workspaceId, agentId)))
  )
    return;
  yield* put(dockConversationDraftAdmitted(workspaceId, agentId, delivery.revision));
  if (delivery.evidenceFingerprint !== undefined)
    yield* put(dockEvidenceCleared(workspaceId, agentId, delivery.evidenceFingerprint));
  yield* put(setComposerContextItems(workspaceId, agentId, []));
  yield* put(chatDraftClearRequested(workspaceId, agentId));
}
function* reconcileDeliveries(): SagaGenerator<void> {
  for (const draft of getItems(appStore.state.dockConversation.drafts)) {
    const delivery = draft.delivery;
    if (!delivery || delivery.authority !== getPrincipalActionContext(appStore.state)) continue;
    const { scope, id } = delivery.reference;
    const entry = selectPendingSubmissionEntry.select(appStore.state, scope);
    if (!entry) continue;
    const tombstone = getItem(entry.tombstones, id);
    const accepted =
      getItem(entry.submissions, id)?.status === 'accepted' ||
      getItem(entry.operations, id)?.observed === true ||
      (!!tombstone && tombstone.reason !== 'rejected');
    if (accepted || tombstone?.reason === 'rejected')
      yield* put(dockConversationDeliverySettled(scope.workspaceId, scope.agentId, id));
    // Late delivery evidence may resolve an uncertain prompt we restored. Clear
    // only that still-matching recovery, never a subsequent edit or another pair.
    if (accepted) yield* clearAdmittedDraft(scope.workspaceId, scope.agentId);
    const failedOrUncertain =
      tombstone?.reason === 'rejected' || getItem(entry.submissions, id)?.status === 'uncertain';
    if (
      failedOrUncertain &&
      delivery.recovery &&
      delivery.clearedRevision === draft.revision &&
      !draft.text &&
      selectComposerContextItems.select(appStore.state, scope.workspaceId, scope.agentId).length ===
        0
    ) {
      const items = getItems(delivery.recovery.contextItems);
      yield* put(setComposerContextItems(scope.workspaceId, scope.agentId, items));
      // The exact sent evidence returns with its screenshots; live evidence is never replaced.
      if (delivery.recovery.evidence)
        yield* put(
          dockEvidenceRestored(scope.workspaceId, scope.agentId, delivery.recovery.evidence),
        );
      yield* put(
        dockConversationDraftRecovered(
          scope.workspaceId,
          scope.agentId,
          draft.revision,
          JSON.stringify(items),
        ),
      );
    }
  }
}
function* prepareHandOffCarry(
  action: ReturnType<typeof prepareDockHandOffCarryRequested>,
): SagaGenerator<void> {
  const [prompt] = action.payload;
  const { workspaceId, agentId, generation, authority } = appStore.state.dockConversation;
  if (
    !workspaceId ||
    !agentId ||
    !authority ||
    prompt.workspaceId !== workspaceId ||
    prompt.agentId !== agentId ||
    !current(generation, authority) ||
    !selectWorkspaceParticipationContext.select(appStore.state, workspaceId)
  ) {
    yield* put(action.success({ ok: false, error: m.dock_conversation_sendFailed_error() }));
    return;
  }
  const draft = getItem(
    appStore.state.dockConversation.drafts,
    JSON.stringify([workspaceId, agentId]),
  );
  const pairItems = selectComposerContextItems.select(appStore.state, workspaceId, agentId);
  const liveEvidence = evidenceOf(workspaceId, agentId);
  const contextFingerprint = JSON.stringify(pairItems);
  const evidence: DockComposerEvidence | null =
    liveEvidence && hasDockEvidence(liveEvidence) ? structuredClone(liveEvidence) : null;
  const evidenceFingerprint = evidence ? dockEvidenceFingerprint(evidence) : undefined;
  // Fail closed if the draft, context items or screen evidence changed after the
  // resume prompt froze this send (e.g. via shared draft sync or the annotation bar).
  if (
    !draft ||
    (prompt.draftRevision !== undefined && draft.revision !== prompt.draftRevision) ||
    (prompt.contextFingerprint !== undefined && contextFingerprint !== prompt.contextFingerprint) ||
    (prompt.evidenceFingerprint !== undefined &&
      evidenceFingerprint !== prompt.evidenceFingerprint) ||
    (prompt.evidenceFingerprint === undefined &&
      prompt.draftRevision !== undefined &&
      evidenceFingerprint !== undefined)
  ) {
    yield* put(action.success({ ok: false, error: m.dock_conversation_sendFailed_error() }));
    return;
  }
  const evidenceOwned = new Set([
    ...dockEvidenceImageItemIds(liveEvidence),
    ...dockClipItemIds(liveEvidence),
  ]);
  const promptItems = prompt.contextItems;
  const clickedItems = structuredClone([
    ...promptItems,
    ...pairItems.filter(
      (row) => evidenceOwned.has(row.id) && !promptItems.some((item) => item.id === row.id),
    ),
  ]);
  const sendItems = evidenceMessageItems(clickedItems, evidence);
  const blocks = extractAttachmentBlocks(sendItems);
  if (
    hasBlockingAttachments(clickedItems) ||
    !!liveEvidence?.capture.pending ||
    !!liveEvidence?.images.some((image) => image.mediaError) ||
    !!liveEvidence?.clips.some((clip) => clip.mediaError) ||
    (liveEvidence?.insertions.length ?? 0) > 0 ||
    liveEvidence?.dictation?.status === 'transcribing' ||
    liveEvidence?.clips.some((clip) => clip.status === 'recording' || clip.status === 'placing') ||
    !validDockWireTokens(prompt.text, evidence ?? undefined)
  ) {
    yield* put(action.success({ ok: false, error: m.dock_conversation_sendFailed_error() }));
    return;
  }
  const ordinaryFiles = clickedItems.filter(
    (item) =>
      item.type === 'file' && !item.imageData && !item.imageMimeType && !evidenceOwned.has(item.id),
  ).length;
  if (ordinaryFiles > DOCK_EVIDENCE_LIMITS.files) {
    yield* put(
      action.success({
        ok: false,
        error: m.dock_composer_fileLimit_error({
          limit: formatInteger(DOCK_EVIDENCE_LIMITS.files),
        }),
      }),
    );
    return;
  }
  const binding = captureDockPlacementBinding();
  let preparationActive = true;
  try {
    const target = yield* call([appClient.agents, appClient.agents.get], agentId, workspaceId);
    if (!current(generation, authority)) {
      yield* put(action.success({ ok: false, error: m.dock_conversation_sendFailed_error() }));
      return;
    }
    if (
      !target ||
      target.workspaceId !== workspaceId ||
      target.retiredAt ||
      target.pendingDeleteAt ||
      target.status === 'deleted'
    )
      throw new Error('unavailable');
    const payload = yield* call(prepareEvidenceMessage, {
      workspaceId,
      agentId,
      evidence,
      clickedItems,
      sendItems,
      clickedPayload: {
        wsId: workspaceId,
        text: prompt.text,
        contextItems: sendItems,
        // Checked panels and selections are already in the modal's editable message;
        // leave empty so `prepareEvidenceMessage` returns only screen-evidence context.
        workspaceContextStr: '',
        ...(blocks.imageBlocks.length ? { imageBlocks: blocks.imageBlocks } : {}),
        ...(blocks.fileBlocks.length ? { fileBlocks: blocks.fileBlocks } : {}),
      },
      binding,
      service: dockMediaNativeService(),
      current: () => preparationActive && current(generation, authority),
      onRecord: (record: DockImagePlacementRecord) =>
        appStore.dispatch(dockEvidencePlacementRecorded(workspaceId, agentId, record)),
    });
    if (!current(generation, authority) || !payload) {
      yield* put(action.success({ ok: false, error: m.dock_conversation_sendFailed_error() }));
      return;
    }
    yield* put(
      action.success({
        ok: true,
        carry: handOffCarryFromPrepared(payload),
        clear: {
          workspaceId,
          agentId,
          revision: draft.revision,
          contextFingerprint,
          ...(evidenceFingerprint ? { evidenceFingerprint } : {}),
          composerSubmissionId: prompt.submissionId ?? null,
        },
      }),
    );
  } catch (error) {
    sendLogger.warn('Dock hand-off preparation failed', dockSendFailure(error, 'admission'));
    yield* put(
      action.success({
        ok: false,
        error:
          error instanceof DockSendError && error.code === 'image-budget-exceeded'
            ? m.dock_conversation_imageBudget_error()
            : m.dock_conversation_sendFailed_error(),
      }),
    );
  } finally {
    preparationActive = false;
  }
}
function* clearHandOffDraft(
  action: ReturnType<typeof clearDockHandOffDraftRequested>,
): SagaGenerator<void> {
  const [snapshot] = action.payload;
  const { workspaceId, agentId } = snapshot;
  const dock = appStore.state.dockConversation;
  if (!dock.authority || dock.authority !== getPrincipalActionContext(appStore.state)) return;
  const draft = getItem(dock.drafts, JSON.stringify([workspaceId, agentId]));
  if (!draft || draft.revision !== snapshot.revision) return;
  if (
    snapshot.contextFingerprint !==
    JSON.stringify(selectComposerContextItems.select(appStore.state, workspaceId, agentId))
  )
    return;
  const liveEvidence = evidenceOf(workspaceId, agentId);
  const liveEvidenceFingerprint =
    liveEvidence && hasDockEvidence(liveEvidence)
      ? dockEvidenceFingerprint(liveEvidence)
      : undefined;
  if (snapshot.evidenceFingerprint !== liveEvidenceFingerprint) return;
  yield* put(
    dockConversationHandOffAdmitted(
      workspaceId,
      agentId,
      snapshot.revision,
      snapshot.composerSubmissionId ?? null,
    ),
  );
  if (snapshot.evidenceFingerprint !== undefined) {
    yield* put(dockEvidenceCleared(workspaceId, agentId, snapshot.evidenceFingerprint));
    if (evidenceOf(workspaceId, agentId)?.annotation)
      yield* put(dockEvidenceAnnotationEndRequested(workspaceId, agentId));
  }
  yield* put(setComposerContextItems(workspaceId, agentId, []));
  yield* put(chatDraftClearRequested(workspaceId, agentId));
}
export function* dockConversationSaga(): SagaGenerator<void> {
  yield* fork(dockContextLinksSaga);
  yield* fork(dockShortcutSaga);
  yield* fork(dockEvidenceSaga);
  yield* fork(dockMediaEditSaga);
  yield* fork(dockNativeSessionSaga);
  yield* takeEvery(
    dockConversationContextItemsChanged,
    function* ({ payload: [workspaceId, agentId, items] }) {
      const dock = appStore.state.dockConversation;
      if (!dock.authority || dock.authority !== getPrincipalActionContext(appStore.state)) return;
      if (dock.workspaceId !== workspaceId || dock.agentId !== agentId) return;
      const draft = getItem(dock.drafts, JSON.stringify([workspaceId, agentId]));
      if (!draft) return;
      // Evidence-owned screenshots and clips are not composer pills; an editor
      // snapshot that omits them must not drop the bytes their marks depend on.
      const evidence = evidenceOf(workspaceId, agentId);
      const owned = new Set([...dockEvidenceImageItemIds(evidence), ...dockClipItemIds(evidence)]);
      const retained = selectComposerContextItems
        .select(appStore.state, workspaceId, agentId)
        .filter((row) => owned.has(row.id) && !items.some((item) => item.id === row.id));
      yield* put(setComposerContextItems(workspaceId, agentId, [...items, ...retained]));
      yield* put(dockConversationDraftChanged(workspaceId, agentId, draft.text));
    },
  );
  yield* takeLatest(
    [
      openDockConversationRequested,
      closeDockConversationRequested,
      selectDockConversationAgentRequested,
      reloadDockConversationRequested,
    ],
    function* (action) {
      if (action.type === openDockConversationRequested.type) {
        const workspaceId = appStore.state.dockConversation.workspaceId;
        if (workspaceId) {
          const tool = readDockLastTool(appStore.state.connections.windowBackendId, workspaceId);
          if (tool) yield* put(dockEvidenceToolRemembered(workspaceId, tool));
        }
        yield* put(dockEvidenceServerCapabilitiesProbeRequested());
      }
      yield* conversationLifetime();
    },
  );
  // Each generation owns its synchronous sending guard; an older target
  // awaiting validation must not suppress a newly selected target's send.
  yield* takeEvery([sendDockConversationRequested, retryDockConversationSendRequested], sendReply);
  yield* takeEvery(prepareDockHandOffCarryRequested, prepareHandOffCarry);
  yield* takeEvery(clearDockHandOffDraftRequested, clearHandOffDraft);
  // Canonical chat-read owns submission action watchers. The companion observes
  // their resulting state solely to reconcile its own draft revision.
  yield* takeEveryFromSelector(selectPendingSubmissionsState, function* () {
    yield* trackRetryAdmissions();
    yield* reconcileDeliveries();
  });
  yield* takeLatestFromSelector(
    selectPrincipalActionContext,
    function* ({ payload }: SelectorChannelPayload<string | null>) {
      const dock = appStore.state.dockConversation;
      if (dock.workspaceId && dock.authority !== payload)
        yield* put(reloadDockConversationRequested());
    },
  );
}
