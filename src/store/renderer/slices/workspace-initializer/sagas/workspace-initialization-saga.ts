import {
  call,
  cancelled,
  fork,
  put,
  race,
  take,
  takeEvery,
  type SagaGenerator,
} from 'typed-redux-saga';

import { appClient } from '$lib/client';
import { notify } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import { abortAttachmentUpload, type ContextItem } from '$lib/components/chat/input/context-api';
import {
  redeemStagedAttachments,
  retainImagePlacementIdentity,
  sendHeldFirstMessage,
} from '$lib/components/workspace/initializer/staged-attachments';
import {
  releaseWorkspaceInitializationPreparation,
  resolveWorkspaceInitializationPreparation,
} from '$lib/components/workspace/initializer/workspace-initialization-preparation';
import { invoke } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { WORKSPACE_CHANNELS } from '$shared/ipc/channels';
import type { Workspace, WorkspaceId } from '$shared/types';
import { store as appStore } from '../../../store';
import { resolveNewWorkspaceInitialAgent } from '../../panel-layout/panel-layout-slice';
import {
  selectPrincipalActionContext,
  selectWorkspaceCreationVisible,
} from '../../principal/principal-selectors';
import { openWorkspaceTab, restoreWorkspaceTab } from '../../tab-state/tab-state-slice';
import { setInitialAgentId } from '../../workspace-agents/workspace-agents-slice';
import {
  goToStep,
  resetOnboarding,
  setOnboardingWorkspaceId,
} from '../../onboarding/onboarding-slice';
import { setHasCompletedProviderSetup } from '../../user-preferences/user-preferences-slice';
import {
  beginWorkspaceCreateProgress,
  clearWorkspaceCreateProgress,
} from '../../workspace-create-progress/workspace-create-progress-slice';
import { hydrateWorkspaceNavigation } from '../../workspace-navigation/workspace-navigation-slice';
import { setWorkspaceEntity } from '../../workspace/workspace-slice';
import { createWorkspaceWithLayout } from '../../workspace/sagas/create-workspace-saga';
import {
  cloudTenantNeedsMachine,
  formatWorkspaceCreateErrorToast,
  type WorkspaceCreateErrorToast,
} from '../../workspace/utils/workspace-create-error-toast';
import { selectCurrentConnectionIsCloud } from '$store/renderer/slices/connections/connections-selectors';
import { workspaceClient } from '../../workspace/utils/workspace.client';
import { recordLastUsedSetupScript } from '$features/setup-scripts/last-used';
import { importSession } from '$features/session-import/importable-sessions.client';
import { selectProviderDisplayName } from '../../provider-catalog/provider-catalog-selectors';
import { placementFailure } from '$features/remote-machines/agent-location';
import {
  selectWorkspaceBackgroundFirstMessageDelivery,
  selectWorkspaceInitializationOutcome,
  selectWorkspaceInitializationResume,
} from '../workspace-initializer-selectors';
import {
  setWorkspaceInitializerAgentForRepo,
  setWorkspaceInitializerBranchForRepo,
  setCompactWorkspaceInitializerFormState,
  setWorkspaceInitializerLastSelectedRepo,
  setWorkspaceInitializerLastSubmittedAgent,
  workspaceBackgroundFirstMessageDeliveryCleared,
  workspaceBackgroundFirstMessageDeliveryFailed,
  workspaceBackgroundFirstMessageDeliveryStarted,
  workspaceBackgroundFirstMessageRetryRequested,
  workspaceInitializationFinished,
  workspaceInitializationPrepared,
  workspaceInitializationRequested,
  workspaceInitializationResumeRequested,
  workspaceInitializationResumeStored,
  clearWorkspaceInitializationResume,
  clearWorkspaceInitializationOutcome,
  workspaceInitializationSubmitted,
  workspaceInitializerDraftClearRequested,
  workspaceInitializerDraftSaveCancelled,
} from '../workspace-initializer-slice';
import type {
  WorkspaceBackgroundFirstMessageDelivery,
  WorkspaceInitializationConsumer,
  WorkspaceInitializationHeldMessage,
  WorkspaceInitializationOutcome,
  WorkspaceInitializationRequest,
  WorkspaceInitializationResult,
  WorkspaceInitializationStagedItem,
} from '../workspace-initializer-types';
import type { BaseRefreshFailure } from '$shared/types/base-refresh-failure';
import {
  buildWorkspaceInitializationResume,
  buildWorkspaceInitializationRetry,
  prepareCompactWorkspaceInitialization,
  prepareOnboardingWorkspaceInitialization,
  withContinueFromLastFetched,
  type PreparedWorkspaceInitialization,
} from './workspace-initialization-submission';

const logger = createLogger('WorkspaceInitializationSaga');

interface InitializationRun {
  seq: number;
  consumer: WorkspaceInitializationConsumer;
  progressId: string;
  request: WorkspaceInitializationRequest;
  success: (result: WorkspaceInitializationResult) => { type: string };
  failure: (error: Error) => { type: string };
}

function isAdmissionCurrent(admission: string, dispatch: typeof appStore.dispatch): boolean {
  return (
    appStore.dispatch === dispatch &&
    selectPrincipalActionContext.select(appStore.state) === admission &&
    selectWorkspaceCreationVisible.select(appStore.state)
  );
}

function isAttemptDetached(seq: number, consumer: WorkspaceInitializationConsumer): boolean {
  const outcome = selectWorkspaceInitializationOutcome.select(
    appStore.state,
    consumer.id,
    consumer.resourceId,
  );
  return outcome?.seq === seq && outcome.detached === true;
}

function isCurrentAttempt(
  seq: number,
  consumer: WorkspaceInitializationConsumer,
  admission: string,
  dispatch: typeof appStore.dispatch,
): boolean {
  const outcome = selectWorkspaceInitializationOutcome.select(
    appStore.state,
    consumer.id,
    consumer.resourceId,
  );
  return (
    outcome?.seq === seq && outcome.status === 'pending' && isAdmissionCurrent(admission, dispatch)
  );
}

function current(action: InitializationRun, dispatch = appStore.dispatch): boolean {
  return isCurrentAttempt(action.seq, action.consumer, action.request.admission, dispatch);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || 'Failed to create workspace');
}

function* finishAttempt(
  seq: number,
  consumer: WorkspaceInitializationConsumer,
  entrypoint: WorkspaceInitializationRequest['entrypoint'],
  outcome: Omit<WorkspaceInitializationOutcome, 'id' | 'resourceId' | 'seq' | 'entrypoint'>,
): SagaGenerator<void> {
  yield* put(workspaceInitializationFinished({ ...consumer, seq, entrypoint, ...outcome }));
}

function* finish(
  action: InitializationRun,
  outcome: Omit<WorkspaceInitializationOutcome, 'id' | 'resourceId' | 'seq' | 'entrypoint'>,
): SagaGenerator<void> {
  yield* finishAttempt(action.seq, action.consumer, action.request.entrypoint, outcome);
}

function detachedFailureToast(
  stage: WorkspaceInitializationOutcome['stage'],
  error: unknown,
  cloudTenant = false,
): WorkspaceCreateErrorToast {
  const detail = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (stage === 'pull') {
    const title = m.workspace_compactInitializer_pullFailed_error();
    return detail && detail !== 'pull-failed' && detail !== title
      ? { title, description: detail }
      : { title };
  }
  if (stage === 'attachments') {
    return {
      title: m.workspace_compactInitializer_attachmentPlacementFailed_title(),
      description: m.workspace_compactInitializer_attachmentPlacementFailed_error(),
    };
  }
  if (stage === 'first-message') {
    return {
      title: m.workspace_compactInitializer_firstMessageSendFailed_title(),
      description:
        detail && detail !== 'first-message-send-failed'
          ? m.workspace_compactInitializer_firstMessageSendFailedDetail_description({ detail })
          : m.workspace_compactInitializer_firstMessageSendFailed_description(),
    };
  }
  return formatWorkspaceCreateErrorToast(error, { cloudTenant });
}

function* notifyDetachedFailure(
  stage: WorkspaceInitializationOutcome['stage'],
  error: unknown,
): SagaGenerator<void> {
  const cloudTenant = yield* selectCurrentConnectionIsCloud.effect();
  const { title, description } = detachedFailureToast(stage, error, cloudTenant);
  if (description) {
    yield* call(notify.error, title, { description });
  } else {
    yield* call(notify.error, title);
  }
}

function* complete(
  request: WorkspaceInitializationRequest,
  workspaceId: string,
  skipDraft = false,
): SagaGenerator<void> {
  const record = request.setupScriptRecord;
  if (record) {
    yield* call(
      recordLastUsedSetupScript,
      record.repoPath,
      { name: record.name, content: record.content, nameSource: record.nameSource },
      record.githubUrl,
    );
  }
  const { lastSelectedRepo, compactFormState, onboarding, draft } = request.completion ?? {};
  if (lastSelectedRepo) yield* put(setWorkspaceInitializerLastSelectedRepo(lastSelectedRepo));
  if (compactFormState) yield* put(setCompactWorkspaceInitializerFormState(compactFormState));
  if (draft && !skipDraft) {
    // Cancel the queued save before clearing so a close/unmount cannot re-save the prompt.
    yield* put(
      workspaceInitializerDraftSaveCancelled(
        draft.ownerId,
        draft.restoreRequestId,
        request.admission,
      ),
    );
    if (draft.clear) {
      yield* put(
        workspaceInitializerDraftClearRequested(
          draft.ownerId,
          crypto.randomUUID(),
          draft.restoreRequestId,
          request.admission,
        ),
      );
    }
  }
  if (onboarding) {
    yield* put(resetOnboarding(request.admission));
    yield* put(setHasCompletedProviderSetup(true));
    yield* put(setOnboardingWorkspaceId(workspaceId));
    yield* put(goToStep('ready'));
  }
}

function* storePrNumber(workspaceId: string, prNumber: number): SagaGenerator<void> {
  const result = yield* call(() =>
    workspaceClient.update({ id: workspaceId as WorkspaceId, prNumber }),
  );
  if (!result.ok) logger.warn('Failed to store PR number on workspace', { error: result.error });
}

function* registerRecent(
  repository: NonNullable<WorkspaceInitializationRequest['recentGitHubRepository']>,
): SagaGenerator<void> {
  try {
    yield* call(invoke, WORKSPACE_CHANNELS.ADD_RECENT_REPOSITORY, repository);
  } catch (error) {
    logger.warn('Failed to register picked repo as recent', { error });
  }
}

/** Import the picked session as the workspace's first agent (`agent.importSession`). */
function* importSessionAgent(
  request: WorkspaceInitializationRequest,
  workspaceId: string,
): SagaGenerator<string> {
  const session = request.importSession;
  if (!session) throw new Error('missing-import-session');
  let imported: Awaited<ReturnType<typeof importSession>>;
  try {
    imported = yield* call(importSession, { workspaceId, ...session });
  } catch (error) {
    throw new Error(m.sessionImport_create_importFailed_error({ detail: errorMessage(error) }));
  }
  // Load-only providers resume the original session: it now continues here.
  if (!imported.forked) {
    yield* call(
      notify.info,
      m.sessionImport_create_notForked_info({
        provider: selectProviderDisplayName.select(appStore.state, session.provider),
      }),
    );
  }
  return imported.agent.id;
}

function* installWorkspace(
  action: InitializationRun,
  workspace: Workspace,
  dispatch: typeof appStore.dispatch,
  agentId?: string,
  resolveInitialAgent = false,
): SagaGenerator<void> {
  const { request } = action;
  try {
    const { workspaceStorageManager } = yield* call(
      () => import('../../workspace/utils/workspace-storage-manager'),
    );
    if (!current(action, dispatch)) return;
    workspaceStorageManager.clearState(workspace.id);
  } catch (error) {
    logger.debug('Could not clear workspace storage state', { error });
  }
  if (!current(action, dispatch)) return;
  yield* put(setWorkspaceEntity(workspace));
  if (agentId) yield* put(setInitialAgentId(workspace.id, agentId));
  if (agentId && resolveInitialAgent) {
    yield* put(resolveNewWorkspaceInitialAgent(workspace.id, agentId, request.agentTitle));
  }
  yield* put(
    hydrateWorkspaceNavigation(workspace.id, {
      version: 2,
      workspace: { id: workspace.id },
      mainPanel: { type: 'empty' },
      drawer: { open: false, type: null, itemId: null },
      navigation: { history: [], currentIndex: -1 },
      ui: { hasInitialized: false },
    }),
  );
  yield* put(
    isAttemptDetached(action.seq, action.consumer)
      ? restoreWorkspaceTab(workspace.id)
      : openWorkspaceTab(workspace.id),
  );
}

function* deliverHeldPayloadWithGuard(
  workspaceId: string,
  agentId: string | undefined,
  heldMessage: WorkspaceInitializationHeldMessage,
  rawStagedItems: WorkspaceInitializationStagedItem[],
  isCurrent: () => boolean,
): SagaGenerator<
  Pick<WorkspaceInitializationOutcome, 'stage' | 'error' | 'stagedItems' | 'retryImageBlocks'>
> {
  const items = rawStagedItems as ContextItem[];
  const redemption = yield* call(
    redeemStagedAttachments,
    workspaceId,
    items,
    undefined,
    undefined,
    isCurrent,
  );
  const stagedItems = redemption.items as WorkspaceInitializationStagedItem[];
  if (!isCurrent()) return {};
  if (redemption.failedCount > 0) {
    return {
      stage: 'attachments',
      error: 'attachment-placement-failed',
      stagedItems,
    };
  }
  const sent = yield* call(
    sendHeldFirstMessage,
    {
      workspaceId,
      agentId,
      content: heldMessage.content,
      imageBlocks: heldMessage.imageBlocks,
      contextReferences: heldMessage.contextReferences,
    },
    redemption.fileBlocks,
    undefined,
    undefined,
    isCurrent,
  );
  if (!isCurrent()) return {};
  if (!sent.sent) {
    return {
      stage: 'first-message',
      error: sent.errorDetail || 'first-message-send-failed',
      stagedItems: retainImagePlacementIdentity(
        redemption.items,
        sent.imageBlocks,
      ) as WorkspaceInitializationStagedItem[],
      retryImageBlocks: sent.imageBlocks,
    };
  }
  return { stagedItems };
}

function* deliverHeldMessage(
  action: InitializationRun,
  workspaceId: string,
  dispatch: typeof appStore.dispatch,
  agentId: string | undefined,
): SagaGenerator<
  Pick<WorkspaceInitializationOutcome, 'stage' | 'error' | 'stagedItems' | 'retryImageBlocks'>
> {
  if (!action.request.heldMessage) return {};
  return yield* call(
    deliverHeldPayloadWithGuard,
    workspaceId,
    agentId,
    action.request.heldMessage,
    action.request.stagedItems,
    () => current(action, dispatch),
  );
}

function* runBackgroundFirstMessageDelivery(
  record: WorkspaceBackgroundFirstMessageDelivery,
  dispatch: typeof appStore.dispatch,
): SagaGenerator<void> {
  const { workspaceId, agentId, admission, heldMessage, stagedItems, retryImageBlocks } = record;
  const isAdmitted = () =>
    isAdmissionCurrent(admission, dispatch) &&
    selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, workspaceId)?.status ===
      'sending';
  const effectiveHeldMessage: WorkspaceInitializationHeldMessage = retryImageBlocks
    ? { ...heldMessage, imageBlocks: retryImageBlocks }
    : heldMessage;
  try {
    const delivery = yield* call(
      deliverHeldPayloadWithGuard,
      workspaceId,
      agentId,
      effectiveHeldMessage,
      stagedItems,
      isAdmitted,
    );
    if (!isAdmitted()) return;
    if (!delivery.stage) {
      yield* put(workspaceBackgroundFirstMessageDeliveryCleared(workspaceId));
      return;
    }
    const failureStage = delivery.stage === 'attachments' ? 'attachments' : 'first-message';
    yield* put(
      workspaceBackgroundFirstMessageDeliveryFailed({
        workspaceId,
        stage: failureStage,
        error: delivery.error,
        stagedItems: delivery.stagedItems ?? stagedItems,
        retryImageBlocks: delivery.retryImageBlocks ?? retryImageBlocks,
      }),
    );
    yield* notifyDetachedFailure(failureStage, delivery.error);
  } catch (error) {
    if (!isAdmitted()) return;
    const message = errorMessage(error);
    logger.warn('Background first-message delivery failed', {
      workspaceId,
      error: message,
    });
    yield* put(
      workspaceBackgroundFirstMessageDeliveryFailed({
        workspaceId,
        stage: 'first-message',
        error: message,
        stagedItems,
        retryImageBlocks,
      }),
    );
    yield* notifyDetachedFailure('first-message', error);
  }
}

function* retryBackgroundFirstMessageDelivery(
  action: ReturnType<typeof workspaceBackgroundFirstMessageRetryRequested>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  const dispatch = appStore.dispatch;
  const existing = selectWorkspaceBackgroundFirstMessageDelivery.select(
    appStore.state,
    workspaceId,
  );
  if (!existing || existing.status !== 'failed') return;
  if (!isAdmissionCurrent(existing.admission, dispatch)) {
    yield* put(workspaceBackgroundFirstMessageDeliveryCleared(workspaceId));
    return;
  }
  const nextRecord: WorkspaceBackgroundFirstMessageDelivery = {
    ...existing,
    status: 'sending',
    error: undefined,
  };
  yield* put(workspaceBackgroundFirstMessageDeliveryStarted(nextRecord));
  yield* call(runBackgroundFirstMessageDelivery, nextRecord, dispatch);
}

function* initialize(action: InitializationRun): SagaGenerator<void> {
  const { request, progressId } = action;
  let settled = false;
  let stage: WorkspaceInitializationOutcome['stage'] = request.resume ? 'attachments' : 'create';
  let workspaceId = request.resume?.workspaceId;
  let agentId = request.resume?.agentId;
  let workspacePath = request.resume?.workspacePath;
  let pullCompleted = false;
  let backgroundDeliveryRecorded = false;
  let backgroundDeliveryForked = false;
  // Set while a created workspace still has to be read and installed.
  let installPending = request.resume?.install === true;
  const dispatch = appStore.dispatch;
  if (!current(action, dispatch)) {
    yield* call(abortPreCreateUploads, request.createRequest);
    const failure = new Error('initialization-cancelled');
    yield* finish(action, { status: 'cancelled', stage, error: failure.message });
    yield* put(action.failure(failure));
    return;
  }
  if (!request.resume) yield* put(beginWorkspaceCreateProgress(progressId));
  try {
    if (request.pull && !request.resume) {
      stage = 'pull';
      if (!current(action, dispatch)) {
        yield* call(abortPreCreateUploads, request.createRequest);
        throw new Error('initialization-cancelled');
      }
      const pull = yield* call(
        [appClient.git, appClient.git.pull],
        request.pull.repositoryPath,
        request.pull.branch,
      );
      if (!current(action, dispatch)) {
        yield* call(abortPreCreateUploads, request.createRequest);
        throw new Error('initialization-cancelled');
      }
      if (!pull.success) {
        yield* call(abortPreCreateUploads, request.createRequest);
        throw new Error(pull.error || 'pull-failed');
      }
      pullCompleted = true;
    }
    if (!request.resume) {
      stage = 'create';
      if (!request.createRequest) throw new Error('missing-create-request');
      if (!current(action, dispatch)) {
        yield* call(abortPreCreateUploads, request.createRequest);
        throw new Error('initialization-cancelled');
      }
      const result = yield* call(
        createWorkspaceWithLayout,
        {
          ...request.createRequest,
          progressId,
        },
        { agentTitle: request.agentTitle },
      );
      if (!current(action, dispatch)) {
        if (!result.ok) yield* call(abortPreCreateUploads, request.createRequest);
        throw new Error('initialization-cancelled');
      }
      const startOnNodeId = startOnPlacementNodeId(request.createRequest);
      let workspace: Workspace;
      let resolveInitialAgent = false;
      if (!result.ok) {
        if (result.errorCode === 'pull-failed') {
          stage = 'pull';
          yield* call(abortPreCreateUploads, request.createRequest);
          throw Object.assign(new Error(result.error || 'pull-failed'), {
            errorCode: result.errorCode,
          });
        }
        // A remote start failure after the workspace committed (PROTOCOL
        // nodes.md "Placement subset"): the workspace and its agent exist, so
        // open it and warn rather than offer a Create that would duplicate it.
        const launchNodeId = result.errorCode === 'launch-failed' ? startOnNodeId : undefined;
        const launchMachine = launchNodeId ? startOnMachineName(launchNodeId) : '';
        const message = launchNodeId
          ? m.workspace_startOn_launchFailed_error({
              machine: launchMachine,
              cause: placementFailure(
                { detail: result.launchFailure?.cause ?? result.error },
                launchMachine,
              ).message,
            })
          : result.error;
        const launch = launchNodeId ? result.launchFailure : undefined;
        if (!launch) {
          yield* call(abortPreCreateUploads, request.createRequest);
          // An Intent cloud tenant runs repository workspaces only on a
          // machine or sandbox: say so instead of the daemon's detail.
          const needsMachine =
            (yield* selectCurrentConnectionIsCloud.effect()) &&
            cloudTenantNeedsMachine({ code: result.errorCode, reason: result.errorReason });
          throw Object.assign(
            new Error(needsMachine ? m.workspace_cloudTenant_needsMachine_description() : message),
            {
              errorCode: result.errorCode,
              baseRefreshFailure: result.baseRefreshFailure,
              ...(needsMachine
                ? { data: { code: result.errorCode, reason: result.errorReason } }
                : {}),
            },
          );
        }
        // Keep its identity first: if the read below fails, the failure is
        // resumable and a retry installs this workspace instead of creating.
        workspaceId = launch.workspaceId;
        agentId = launch.agentId;
        resolveInitialAgent = true;
        if (launch.workspace) {
          yield* call(notify.warning, message);
          workspace = launch.workspace;
        } else {
          installPending = true;
          stage = 'post-create';
          const kept = yield* call(fetchCreatedWorkspace, launch.workspaceId);
          if (!current(action, dispatch)) throw new Error('initialization-cancelled');
          if (!kept.workspace) {
            throw Object.assign(new Error(message), { errorCode: result.errorCode });
          }
          yield* call(notify.warning, message);
          workspace = kept.workspace;
        }
      } else {
        if (request.createRequest.pullSourceBranch) pullCompleted = true;
        if (startOnNodeId && !isOnMachine(result.data.initialAgent, startOnNodeId))
          yield* call(
            notify.warning,
            m.workspace_startOn_notOnMachine_warning({
              machine: startOnMachineName(startOnNodeId),
            }),
          );
        if (
          result.data.importedSession &&
          !result.data.importedSession.forked &&
          request.importSessionProvider
        ) {
          yield* call(
            notify.info,
            m.sessionImport_create_notForked_info({
              provider: selectProviderDisplayName.select(
                appStore.state,
                request.importSessionProvider,
              ),
            }),
          );
        }
        workspace = result.data.workspace;
        agentId = result.data.initialAgent?.id;
      }
      workspaceId = workspace.id;
      workspacePath = workspace.worktreePath || workspace.repositoryPath || workspace.path;
      stage = 'post-create';
      if (request.importSession && !agentId) {
        // A failed import is resumable: a retry reads, imports and installs.
        installPending = true;
        agentId = yield* call(importSessionAgent, request, workspace.id);
        resolveInitialAgent = true;
        if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      }
      yield* call(installWorkspace, action, workspace, dispatch, agentId, resolveInitialAgent);
      if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      installPending = false;
    } else if (installPending && workspaceId) {
      stage = 'post-create';
      const kept = yield* call(fetchCreatedWorkspace, workspaceId);
      if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      if (!kept.workspace) {
        throw new Error(m.workspace_loader_openFailed_error({ error: kept.error }));
      }
      workspacePath =
        kept.workspace.worktreePath || kept.workspace.repositoryPath || kept.workspace.path;
      if (request.importSession && !agentId) {
        agentId = yield* call(importSessionAgent, request, workspaceId);
        if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      }
      yield* call(installWorkspace, action, kept.workspace, dispatch, agentId, true);
      if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      installPending = false;
    }
    if (!workspaceId) throw new Error('missing-workspace-id');
    const backgroundHeldDelivery = Boolean(
      request.heldMessage && request.deliverHeldMessageInBackground && !request.resume,
    );
    let delivery: Pick<
      WorkspaceInitializationOutcome,
      'stage' | 'error' | 'stagedItems' | 'retryImageBlocks'
    > = {};
    if (!backgroundHeldDelivery) {
      stage = request.heldMessage ? 'attachments' : 'post-create';
      delivery = yield* call(deliverHeldMessage, action, workspaceId, dispatch, agentId);
      if (!current(action, dispatch)) throw new Error('initialization-cancelled');
      if (delivery.stage) {
        const detached = isAttemptDetached(action.seq, action.consumer);
        if (!detached) {
          yield* put(
            workspaceInitializationResumeStored(
              buildWorkspaceInitializationResume(action.consumer.id, request, {
                ...delivery,
                workspaceId,
                agentId,
                workspacePath,
              }),
            ),
          );
        } else {
          if (request.heldMessage) {
            const failureStage = delivery.stage === 'attachments' ? 'attachments' : 'first-message';
            yield* put(
              workspaceBackgroundFirstMessageDeliveryStarted({
                workspaceId,
                agentId,
                admission: request.admission,
                status: 'failed',
                stage: failureStage,
                error: delivery.error,
                heldMessage: request.heldMessage,
                stagedItems: delivery.stagedItems ?? request.stagedItems,
                ...(delivery.retryImageBlocks
                  ? { retryImageBlocks: delivery.retryImageBlocks }
                  : {}),
              }),
            );
          }
          yield* notifyDetachedFailure(delivery.stage, delivery.error);
        }
        yield* finish(action, {
          status: 'failure',
          ...delivery,
          workspaceId,
          agentId,
          workspacePath,
          ...(pullCompleted ? { pullCompleted: true } : {}),
          ...(detached ? {} : { resumable: true }),
        });
        if (detached) {
          yield* put(clearWorkspaceInitializationOutcome(action.consumer.id, action.seq));
        }
        yield* put(action.failure(new Error(delivery.error)));
        settled = true;
        return;
      }
    }
    stage = 'post-create';
    const detached = isAttemptDetached(action.seq, action.consumer);
    yield* put(setWorkspaceInitializerLastSubmittedAgent(request.lastSubmittedAgent));
    if (request.rememberAgentRepoKey) {
      yield* put(
        setWorkspaceInitializerAgentForRepo(
          request.rememberAgentRepoKey,
          request.lastSubmittedAgent,
        ),
      );
    }
    if (request.rememberBranch) {
      yield* put(
        setWorkspaceInitializerBranchForRepo(
          request.rememberBranch.repoPath,
          request.rememberBranch.branch,
        ),
      );
    }
    if (request.selectedPrNumber) yield* fork(storePrNumber, workspaceId, request.selectedPrNumber);
    if (request.recentGitHubRepository) yield* fork(registerRecent, request.recentGitHubRepository);
    yield* put(clearWorkspaceInitializationResume(action.consumer.id));
    const backgroundDeliveryRecord: WorkspaceBackgroundFirstMessageDelivery | null =
      backgroundHeldDelivery && request.heldMessage
        ? {
            workspaceId,
            agentId,
            admission: request.admission,
            status: 'sending',
            heldMessage: request.heldMessage,
            stagedItems: request.stagedItems,
          }
        : null;
    if (backgroundDeliveryRecord) {
      yield* put(workspaceBackgroundFirstMessageDeliveryStarted(backgroundDeliveryRecord));
      backgroundDeliveryRecorded = true;
    }
    yield* call(complete, request, workspaceId, detached);
    // Continue from last-fetched: only the creating computer is told the base may be stale.
    if (request.staleBase)
      yield* call(
        notify.warning,
        m.workspace_create_staleBase_toast({
          base: request.staleBase.baseRef,
          remote: request.staleBase.remote,
        }),
      );
    if (backgroundDeliveryRecord) {
      backgroundDeliveryForked = true;
      yield* fork(runBackgroundFirstMessageDelivery, backgroundDeliveryRecord, dispatch);
    }
    const clearDetached = detached || isAttemptDetached(action.seq, action.consumer);
    yield* finish(action, {
      status: 'success',
      workspaceId,
      agentId,
      workspacePath,
      ...(pullCompleted ? { pullCompleted: true } : {}),
      stagedItems: delivery.stagedItems,
    });
    if (clearDetached) {
      yield* put(clearWorkspaceInitializationOutcome(action.consumer.id, action.seq));
    }
    yield* put(action.success({ workspaceId, agentId, workspacePath }));
    settled = true;
  } catch (error) {
    if (backgroundDeliveryRecorded && !backgroundDeliveryForked && workspaceId) {
      yield* put(workspaceBackgroundFirstMessageDeliveryCleared(workspaceId));
    }
    const cancelledAttempt =
      !current(action, dispatch) || errorMessage(error) === 'initialization-cancelled';
    const detached = !cancelledAttempt && isAttemptDetached(action.seq, action.consumer);
    const errorCode = (error as { errorCode?: string })?.errorCode;
    const baseRefreshFailure = (error as { baseRefreshFailure?: BaseRefreshFailure })
      ?.baseRefreshFailure;
    const resumable =
      !cancelledAttempt &&
      !detached &&
      !!workspaceId &&
      (stage === 'post-create' || stage === 'attachments');
    if (resumable && workspaceId) {
      yield* put(
        workspaceInitializationResumeStored(
          buildWorkspaceInitializationResume(action.consumer.id, request, {
            workspaceId,
            agentId,
            workspacePath,
            ...(installPending ? { install: true } : {}),
          }),
        ),
      );
    } else if (!cancelledAttempt && stage === 'create') {
      yield* put(clearWorkspaceInitializationResume(action.consumer.id));
    }
    if (detached) {
      yield* notifyDetachedFailure(stage, error);
    }
    yield* finish(action, {
      status: cancelledAttempt ? 'cancelled' : 'failure',
      stage,
      workspaceId,
      agentId,
      workspacePath,
      ...(pullCompleted ? { pullCompleted: true } : {}),
      error: errorMessage(error),
      ...(errorCode ? { errorCode } : {}),
      ...(baseRefreshFailure ? { baseRefreshFailure } : {}),
      ...(resumable ? { resumable: true } : {}),
    });
    if (detached) {
      yield* put(clearWorkspaceInitializationOutcome(action.consumer.id, action.seq));
    }
    yield* put(action.failure(error instanceof Error ? error : new Error(errorMessage(error))));
    settled = true;
  } finally {
    if (!request.resume) yield* put(clearWorkspaceCreateProgress(progressId));
    if (!settled && (yield* cancelled())) {
      if (!workspaceId) yield* call(abortPreCreateUploads, request.createRequest);
      const failure = new Error('initialization-cancelled');
      yield* finish(action, { status: 'cancelled', stage, error: failure.message });
      yield* put(action.failure(failure));
    }
  }
}

type RequestedAction = ReturnType<typeof workspaceInitializationRequested>;
type SubmittedAction = ReturnType<typeof workspaceInitializationSubmitted>;
type ResumeAction = ReturnType<typeof workspaceInitializationResumeRequested>;

function* waitForSubmissionRelease(action: SubmittedAction): SagaGenerator<true> {
  while (true) {
    const released = yield* take(clearWorkspaceInitializationOutcome);
    const [id, seq] = released.payload;
    if (id === action.payload.consumer.id && (seq === undefined || seq === action.seq)) return true;
  }
}

function* requestInitialization(action: RequestedAction): SagaGenerator<void> {
  const { request, consumer, progressId } = action.payload;
  yield* call(initialize, {
    seq: action.seq,
    consumer,
    progressId,
    request,
    success: (result: WorkspaceInitializationResult) => action.success(result),
    failure: (error: Error) => action.failure(error),
  });
}

function* submit(action: SubmittedAction): SagaGenerator<void> {
  const { submission, consumer, progressId } = action.payload;
  const dispatch = appStore.dispatch;
  const isCurrent = () => isCurrentAttempt(action.seq, consumer, submission.admission, dispatch);
  let prepared: PreparedWorkspaceInitialization | null = null;
  let preparationSettled = false;
  try {
    if (!isCurrent()) throw new Error('initialization-cancelled');
    const preparationResult = submission.preparationId
      ? yield* race({
          preparation: call(resolveWorkspaceInitializationPreparation, submission.preparationId),
          released: call(waitForSubmissionRelease, action),
        })
      : undefined;
    if (preparationResult?.released === true) throw new Error('initialization-cancelled');
    const preparation = preparationResult?.preparation;
    if (submission.preparationId && (!preparation || !isCurrent()))
      throw new Error('initialization-cancelled');
    const preparedSubmission = preparation ? { ...submission, ...preparation } : submission;
    prepared =
      preparedSubmission.entrypoint === 'compact'
        ? yield* call(prepareCompactWorkspaceInitialization, preparedSubmission, isCurrent)
        : yield* call(prepareOnboardingWorkspaceInitialization, preparedSubmission, isCurrent);
    if (!prepared || !isCurrent()) throw new Error('initialization-cancelled');
    prepared = withContinueFromLastFetched(prepared, submission.continueFromLastFetched);
    yield* put(workspaceInitializationPrepared(consumer.id, action.seq, prepared.prepared));
    preparationSettled = true;
  } catch (error) {
    if (prepared?.request.createRequest) {
      yield* call(abortPreCreateUploads, prepared.request.createRequest);
    }
    const cancelledAttempt = !isCurrent() || errorMessage(error) === 'initialization-cancelled';
    const detached = !cancelledAttempt && isAttemptDetached(action.seq, consumer);
    if (!cancelledAttempt)
      logger.error('Workspace initialization preparation failed', error as Error);
    if (detached) {
      yield* notifyDetachedFailure('prepare', error);
    }
    yield* finishAttempt(action.seq, consumer, submission.entrypoint, {
      status: cancelledAttempt ? 'cancelled' : 'failure',
      stage: 'prepare',
      error: errorMessage(error),
    });
    if (detached) {
      yield* put(clearWorkspaceInitializationOutcome(consumer.id, action.seq));
    }
    yield* put(action.failure(error instanceof Error ? error : new Error(errorMessage(error))));
    preparationSettled = true;
    return;
  } finally {
    if (submission.preparationId)
      yield* call(releaseWorkspaceInitializationPreparation, submission.preparationId);
    if (!preparationSettled && (yield* cancelled())) {
      if (prepared?.request.createRequest) {
        yield* call(abortPreCreateUploads, prepared.request.createRequest);
      }
      const failure = new Error('initialization-cancelled');
      yield* finishAttempt(action.seq, consumer, submission.entrypoint, {
        status: 'cancelled',
        stage: 'prepare',
        error: failure.message,
      });
      yield* put(action.failure(failure));
    }
  }
  yield* call(initialize, {
    seq: action.seq,
    consumer,
    progressId,
    request: prepared.request,
    success: (result: WorkspaceInitializationResult) => action.success(result),
    failure: (error: Error) => action.failure(error),
  });
}

function* resume(action: ResumeAction): SagaGenerator<void> {
  const { input, consumer, progressId } = action.payload;
  const stored = selectWorkspaceInitializationResume.select(appStore.state, consumer.id);
  if (
    !stored ||
    stored.request.admission !== input.admission ||
    stored.request.entrypoint !== input.entrypoint
  ) {
    const failure = new Error(
      stored ? 'initialization-cancelled' : 'missing-initialization-resume',
    );
    yield* finishAttempt(action.seq, consumer, input.entrypoint, {
      status: stored ? 'cancelled' : 'failure',
      stage: 'attachments',
      error: failure.message,
    });
    yield* put(action.failure(failure));
    return;
  }
  yield* call(initialize, {
    seq: action.seq,
    consumer,
    progressId,
    request: buildWorkspaceInitializationRetry(stored, input),
    success: (result: WorkspaceInitializationResult) => action.success(result),
    failure: (error: Error) => action.failure(error),
  });
}

/** Best-effort abort of any pre-uploaded `workspace-create` sessions after a failed create. */
async function abortPreCreateUploads(
  createRequest: WorkspaceInitializationRequest['createRequest'],
): Promise<void> {
  const attachments = [
    ...(createRequest?.initialAgent?.attachments ?? []),
    ...(createRequest?.importSession?.attachments ?? []),
  ];
  for (const att of attachments) {
    if (att.uploadId) {
      await abortAttachmentUpload(att.uploadId).catch(() => {});
    }
  }
}

/** Read the workspace a `launch-failed` create committed; `error` says why it can't be read. */
async function fetchCreatedWorkspace(
  workspaceId: string,
): Promise<{ workspace: Workspace; error?: undefined } | { workspace: null; error: string }> {
  try {
    const workspace = await appClient.workspaces.get(workspaceId);
    return workspace ? { workspace } : { workspace: null, error: workspaceId };
  } catch (error) {
    logger.warn('Could not read the workspace kept by a failed remote start', {
      workspaceId,
      error,
    });
    return { workspace: null, error: errorMessage(error) };
  }
}

/** Start On: the machine `initialAgent.placement` names, if any. */
function startOnPlacementNodeId(createRequest: unknown): string | undefined {
  const placement = (createRequest as { initialAgent?: { placement?: { nodeId?: unknown } } })
    ?.initialAgent?.placement;
  return typeof placement?.nodeId === 'string' ? placement.nodeId : undefined;
}

function startOnMachineName(nodeId: string): string {
  return (
    appStore.state.remoteMachines?.machines[nodeId]?.name ?? m.remoteAgent_location_unknownMachine()
  );
}

/** The created initial agent runs on `nodeId` (an older backend may ignore the placement). */
function isOnMachine(initialAgent: unknown, nodeId: string): boolean {
  const agent = (initialAgent ?? {}) as {
    nodeId?: unknown;
    placement?: { target?: unknown; nodeId?: unknown };
  };
  return (
    agent.placement?.target === 'remote' && (agent.nodeId ?? agent.placement?.nodeId) === nodeId
  );
}

export function* workspaceInitializationSaga(): SagaGenerator<void> {
  yield* takeEvery(workspaceInitializationRequested, requestInitialization);
  yield* takeEvery(workspaceInitializationSubmitted, submit);
  yield* takeEvery(workspaceInitializationResumeRequested, resume);
  yield* takeEvery(
    workspaceBackgroundFirstMessageRetryRequested,
    retryBackgroundFirstMessageDelivery,
  );
}
