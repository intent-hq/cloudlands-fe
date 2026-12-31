<script lang="ts">
  import {
    INLINE_VISUAL_DRAFT_EVENT,
    appendInlineVisualDraft,
    type InlineVisualDraftDetail,
  } from '$features/inline-html/inline-visual-handoff';
  import { isInlineVisualSnapshot } from '$features/inline-html/inline-visual-types';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { containSelection } from '$lib/actions/contain-selection';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { selectInlineVisualDrafts } from '$store/renderer/slices/inline-visuals/inline-visuals-selectors';
  import {
    inlineVisualDraftRequested,
    inlineVisualDraftConsumed,
    inlineVisualDraftOwnerReleased,
  } from '$store/renderer/slices/inline-visuals/inline-visuals-slice';
  import { submitChatMessage } from '$features/agent/chat-submission';
  import {
    prepareChatHandOffCarry,
    submitPreparedChatMessage,
    type PreparedChatDraftCapture,
  } from '$features/agent/prepare-chat-submission';
  import { requestChatMessageRetry } from '$features/agent/chat-submission-retry';
  import {
    selectQueueMutationBlocked,
    selectAgentSubmissionDisplay,
  } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
  import {
    evidenceSubmissionIds,
    isPendingRowConfirmed,
  } from '$store/renderer/slices/pending-submissions/pending-submissions-model';
  import {
    pendingSubmissionMessage,
    processingSubmissionMessage,
  } from './pending-submission-message';
  import {
    advanceQueueDrainPrediction,
    initialQueueDrainPredictorState,
    latestDirectSendAt,
    QUEUE_DRAIN_PREDICTION_TIMEOUT_MS,
    type QueueDrainPredictorState,
  } from './queue-drain-prediction';
  import { getQueuedMessageId } from '$lib/utils/queue-info';
  import { provideOperationalPanel } from './operational-panel.svelte';
  import { COMPOSER_INSET_CLASS } from './composer-inset';
  /* eslint-disable max-lines */
  /**
   * Chat Panel Component
   *
   * A clean, focused chat interface that delegates chat side effects to Redux sagas.
   * This component is purely presentational with minimal state management.
   *
   * @component
   * @description Primary chat interface for interacting with AI agents in the workspace.
   * Manages the full chat lifecycle including initialization, message sending/receiving,
   * streaming responses, and error handling through Redux-owned chat state.
   *
   * @example
   * ```svelte
   * <ChatPanel
   *   {workspace}
   *   {agentId}
   *   agentName="Assistant"
   *   agentModel=""
   *   onClose={() => closeChat()}
   *   onChatUpdate={(update) => handleUpdate(update)}
   * />
   * ```
   *
   * @props
   * - workspace: Current workspace object
   * - agentId: Unique identifier for the agent
   * - agentName: Display name for the agent (default: 'Chat')
   * - agentModel: AI model to use (default: daemon/provider-resolved)
   * - isInitialWorkspaceAgent: Whether this is the first agent in a new workspace
   * - isNewWorkspace: Whether this is a newly created workspace
   * - onClose: Callback when chat is closed
   * - onFocus: Callback when chat gains focus
   * - onChatUpdate: Callback for chat state updates
   */

  import {
    selectComposerContextItems,
    selectPendingComposerImages,
  } from '$store/renderer/slices/transient-ui/transient-ui-selectors';
  import {
    admitImageItems,
    INLINE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGE_MAX_BYTES,
  } from './input/image-context-items';
  import {
    composerImageConsumed,
    setComposerContextItems,
  } from '$store/renderer/slices/transient-ui/transient-ui-slice';
  import { onMount, onDestroy, untrack, tick, type Snippet } from 'svelte';
  import { deepEqual, shallowEqual } from 'fast-equals';
  import { writable } from 'svelte/store';
  import { WorkspaceRebindTracker } from './workspace-rebind-tracker';
  import { shouldHandleChatFocusRequest, type ChatFocusRequest } from './chat-focus-ownership';
  import { resolveEffectiveQuotaExceeded } from './streaming-status-utils';
  import type { AgentMessage } from '$shared/types';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import {
    reportStreamLifecycle,
    streamTurnCorrelation,
  } from '$lib/utils/stream-lifecycle-telemetry';
  import {
    restoreRetiredAgentRequested,
    saveAgentSessionRequested,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import {
    agentSessionDismissQuestionsRequested,
    agentSessionEditAndRegenerateRequested,
    agentSessionRegenerateFromMessageRequested,
    agentSessionRetryFromStalledRequested,
    agentSessionRetryWithProviderRequested,
    agentSessionStopChatRequested,
    clearHistorySegment,
    HISTORY_SEGMENT_MAX,
    updateSession as updateAgentSessionFields,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    selectAgentSession,
    selectAgentIsResponding,
    selectAgentIsRunning,
    selectAgentSessionIsStreaming,
    selectAgentSessionStreamingContent,
    selectAgentMessageById,
    selectAgentMessages,
    selectAgentHistoryMessages,
    selectHistorySegmentMeta,
    selectAgentTailCapPruned,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import {
    selectCanAdministerHost,
    selectConversationGoalSupported,
    selectHostRole,
    selectPrincipalSnapshot,
  } from '$store/renderer/slices/principal/principal-selectors';
  import { predictOwnSenderAttribution } from '$lib/utils/collaborator-sender-attribution';
  import { hydrateAgentQueue } from '$features/agent/agent-queue-read-service';
  import { ensureWorkspaceDetail } from '$features/workspace/workspace-detail-hydration';
  import { workspaceSetupScriptText } from '$features/workspace/utils/workspace-setup-script';
  import {
    acquireChatInterestLease,
    releaseChatInterestLease,
  } from '$features/agent/utils/chat-interest-leases';
  import { selectNoteById } from '$store/renderer/slices/workspace-notes/workspace-notes-selectors';
  import { specDisplayTitle } from '$lib/notes/spec-title';
  import {
    selectWorkspaceTasks,
    selectWorkspaceTasksInitialized,
  } from '$store/renderer/slices/workspace-tasks/workspace-tasks-selectors';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import { selectAllTabs as selectPanelLayoutAllTabs } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { clearBrowserElementCapture } from '$store/renderer/slices/browser/browser-slice';
  import { selectPendingBrowserElementCaptures } from '$store/renderer/slices/browser/browser-selectors';
  import {
    setWorkspace as setMultiPanelWorkspace,
    updatePanels as updateMultiPanels,
    setSelection as setMultiPanelSelection,
    clearSelection as clearMultiPanelSelection,
    clearChecked as clearMultiPanelChecked,
    type PanelContextItem,
  } from '$store/renderer/slices/multi-panel-context/multi-panel-context-slice';
  import {
    selectCheckedPanels,
    selectCheckedSelections,
    selectCheckedNoteIds,
  } from '$store/renderer/slices/multi-panel-context/multi-panel-context-selectors';

  import { selectWorkspaceSetupTerminal } from '$store/renderer/slices/terminals/terminals-selectors';

  import {
    sendQueuedMessagesNowRequested,
    clearQueuedMessagesRequested,
    initializeChatRequested,
    refreshChatTranscriptRequested,
    chatRebindStarted,
    chatRebindEnded,
    chatTrackedWorkspaceSet,
    olderHistoryPageRequested,
    historyGapFillRequested,
    historySeekRequested,
    previousUserMessageLoadConsumed,
    previousUserMessageLoadReleased,
    previousUserMessageLoadRequested,
    pendingProposalRecoveryPruned,
    pendingProposalRecoveryRequested,
    pendingQuestionRecoveryRequested,
    pendingQuestionRecoveryCleared,
    messageBlockHydrationRequested,
  } from '$store/renderer/slices/chat-state/chat-state-slice';
  import {
    condensedGroupHeadersRequested,
    condensedGroupMessagesRequested,
    condensedTimelineNewerPageRequested,
    condensedTimelineOlderPageRequested,
    condensedTimelineReturnToTailRequested,
  } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
  import { selectCondensedTimelineAgentState } from '$store/renderer/slices/condensed-timeline/condensed-timeline-selectors';
  import { condensedRangeKey } from '$store/renderer/slices/condensed-timeline/condensed-timeline-types';
  import {
    adaptDaemonCondensedTimeline,
    collectDaemonCondensedMessages,
    findDaemonCondensedMessageSeq,
    findLastDaemonCondensedHumanRequestBeforeSeq,
    indexDaemonCondensedPreviousUserMessages,
    isCondensedTimelinePrepend,
  } from './condensed-timeline-adapter';
  import {
    selectAwaitingSwitchBackSnapshot,
    selectChatError,
    selectChatIsInterrupting,
    selectChatLastTurnInterrupted,
    selectChatAgentState,
    selectInitialChatHistory,
    selectInitialChatHistoryPending,
    selectChatFailureCorrelation,
    selectChatLastChunkTime,
    selectChatLastAttemptedMessage,
    selectChatModelUnavailable,
    selectChatQuotaExceeded,
    selectChatReceivedFirstChunk,
    selectChatStatusEvents,
    selectChatStreamingStartTime,
    selectFetchingGapFill,
    selectScrollbackGapBlocked,
    selectFetchingHistorySeek,
    selectFetchingOlderHistory,
    selectHistoryExhausted,
    selectHistorySeekUnsupported,
    selectHydratedBlocks,
    selectPendingProposalRecovery,
    selectPendingQuestionRecovery,
    selectPreviousUserMessageLoad,
    selectTranscriptHydratedOnce,
    selectTranscriptHydration,
    selectTranscriptSnapshotMeta,
  } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { selectWorkspaceNavigationMainPanel } from '$store/renderer/slices/workspace-navigation/workspace-navigation-selectors';
  import { selectChatDraft } from '$store/renderer/slices/transient-ui/transient-ui-selectors';
  import { setChatDraft } from '$store/renderer/slices/transient-ui/transient-ui-slice';
  import { chatDraftClearRequested } from '$store/renderer/slices/chat-drafts/chat-drafts-slice';
  import {
    presenceTypingPulse,
    presenceTypingStopped,
  } from '$store/renderer/slices/presence/presence-slice';
  import { selectPresenceOwnPrincipalId } from '$store/renderer/slices/presence/presence-selectors';
  import PresenceTypingIndicator from '$features/presence/components/PresenceTypingIndicator.svelte';

  import { selectTasksForAgent } from '$store/renderer/slices/task-agent-associations/task-agent-associations-selectors';
  import type { TaskAgentAssociation } from '$store/renderer/slices/task-agent-associations/task-agent-associations-types';
  import type { Workspace, PendingProposalRef } from '$shared/types';
  import { extractAllContent, type SuggestedPrompt, AgentStatus } from '$shared/types';
  import type { ContextItem } from './input/context-api';
  import { hydrateMessagesContent, unrequestedOmittedResourceBlockIds } from './block-hydration';
  import {
    extractAttachmentBlocks,
    planChatSend,
    type ChatSendSource,
  } from './composer-submission';
  import {
    browserCaptureTargetsAgent,
    browserCaptureToContextItems,
  } from './browser-capture-context';
  import { createFileDropTarget } from '$lib/utils/file-drop';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import type { DropSplit } from '$lib/utils/drop-split';
  import { getPanelFileDropContext } from '$lib/components/layout/panel-system/panel-file-drop-context.svelte';
  import { createChatDraftManager } from './chat-panel-draft.svelte';
  import ChatRecordingAttachments from './ChatRecordingAttachments.svelte';
  import { chatRecordingEvidence } from './chat-recording-attachments';
  import { createChatRecordingWarm } from './chat-recording-warm.svelte';
  import SimpleRichInput from './input/SimpleRichInput.svelte';
  import ChatSelectionQuotePopover from './ChatSelectionQuotePopover.svelte';
  import {
    captureTranscriptSelection,
    formatQuotedChatComment,
    isIndependentTextControl,
    isSelectionQuoteTriggerKey,
    quotePopoverBoundsEqual,
    reanchorSelectionRanges,
    selectionAnchorRectsEqual,
    type QuotePopoverBounds,
    type SelectionAnchorRect,
  } from './chat-selection-quote';
  import ChatMessage from './ChatMessage.svelte';
  import LiveRequestConversation from './LiveRequestConversation.svelte';
  import {
    hasLiveRequestTimelineWorkingIndicator,
    isMessageRenderedInlineInLiveTimeline,
    isTimelineRequestMessage,
    projectLiveRequestTimeline,
    surfaceUpdateReplies,
    type LiveRequestTimelineEntry,
  } from './live-request-timeline';
  import ScrollToBottomButton from './ScrollToBottomButton.svelte';
  import NewMessagesDivider from './NewMessagesDivider.svelte';
  import {
    resolveNewMessagesDividerAnchor,
    resolveLatchedDividerAnchor,
    dividerVisibleWhenScrolledToBottom,
    dividerDefersToTurnBoundary,
    dividerEntryScrollTop,
    resolveUnreadEntryPhase,
  } from './new-messages-divider';
  import EventWakeupBanner from './EventWakeupBanner.svelte';
  import ConversationTurnGap from './ConversationTurnGap.svelte';
  import { notify } from '$lib/components/patterns/notify';
  import { m } from '$shared/paraglide/messages.js';
  import { isDelegatedBackgroundTaskSession } from '$shared/utils/agent-session-metadata';
  import { agentDelegationParentOf } from '$shared/utils/agent-scope';
  import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
  import { getAgentStopReasonTimestamp } from '$shared/utils/agent-attention';
  import { createAppMessageId } from '$shared/utils/app-message-id';
  import { projectFailureTranscript } from './failure-transcript';
  import TurnFailureNotice from './TurnFailureNotice.svelte';
  import StreamingStatus from './StreamingStatus.svelte';
  import RegularAgentWelcome from './RegularAgentWelcome.svelte';
  import ChiefStarterPrompts from './ChiefStarterPrompts.svelte';

  import SuggestedPrompts from './SuggestedPrompts.svelte';
  import { selectAutocompleteActive } from '$store/renderer/slices/autocomplete-settings/autocomplete-settings-selectors';
  import {
    autocompleteTurnsFromMessages,
    buildAutocompleteContext,
  } from '$features/autocomplete/utils/autocomplete-context';
  import {
    isReachablePromptTarget,
    publishFocusedChatSuggestions,
  } from '$features/hardware-console/prompt-picker/chat-suggestions';
  import QuestionWizard, { type QuestionAnswer } from './questions/QuestionWizard.svelte';
  import SecretRequestCards from './secrets/SecretRequestCards.svelte';
  import { deriveSecretRequestTranscript } from './secrets/pending-secret-requests';
  import QuestionComposer from './questions/QuestionComposer.svelte';
  import {
    getChatAttentionFocusAction,
    type ChatAttentionFocusRequest,
  } from './chat-attention-focus';
  import {
    deriveMarkedQuestionRecoveryState,
    deriveWizardPendingQuestions,
  } from './questions/wizard-gate';
  import { classifyPendingQuestionMarker } from './questions/pending-questions';
  import {
    derivePendingProposalRecoveryState,
    pendingProposalLocalIdResolver,
    refProposalBody,
    selectPendingProposalTitles,
  } from './proposals/pending-proposal-recovery';
  import {
    classifyPendingProposalRefs,
    effectivelyPendingProposalRefs,
    isProposalDismissalUndoable,
  } from './proposals/pending-proposals';
  import {
    dismissProposalWithUndo,
    reconcileAppliedProposals,
    undoProposalDismissal,
  } from './proposals/proposal-action-handlers';
  import { agentScopedProposalKey } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice';
  import { selectProposalLifecycleMap } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors';
  import {
    questionWizardCollapsedChanged,
    questionWizardConsumed,
    questionWizardDraftChanged,
    questionWizardReleaseRequested,
    questionWizardResolved,
  } from '$store/renderer/slices/question-ui/question-ui-slice';
  import { selectQuestionUiConsumer } from '$store/renderer/slices/question-ui/question-ui-selectors';
  import type { QuestionWizardDraft } from '$store/renderer/slices/question-ui/question-ui-types';
  import {
    chatPanelRetryAgentRequested,
    chatPanelUiReleased,
    userMessageIndexRequested,
  } from '$store/renderer/slices/chat-panel-ui/chat-panel-ui-slice';
  import {
    selectRetryAgentUi,
    selectUserMessageIndexUi,
  } from '$store/renderer/slices/chat-panel-ui/chat-panel-ui-selectors';
  import { wizardDraftKey } from './questions/wizard-draft-key';
  import { buildAnswerSubmission } from './questions/answer-message';
  import {
    appendScrollSample,
    classifyScrollbackGesture,
    classifyScrollBurst,
    composeTranscript,
    indexPreviousUserMessages,
    isConversationStartLoaded,
    mapScrollTopToOrdinal,
    OLDER_HISTORY_INDICATOR_QUIET_MS,
    olderHistoryIndicatorAction,
    RAPID_SCROLL_WINDOW_MS,
    reconcileVirtualSpacer,
    restateFrozenSpacers,
    shouldRequestOlderHistory,
    splitUnloadedRows,
    VIRTUAL_ROW_HEIGHT_MIN_PX,
    type ScrollSample,
  } from './chat-scrollback-composition';
  import { buildDateGroupKeys } from '$lib/utils/timeFormatting';
  import {
    animateScrollTo,
    captureScrollAnchor,
    canRestoreScrollAnchor,
    followBottom,
    followToBottom,
    hasActiveFollowBottomMutation,
    restoreScrollAnchor,
    type FollowBottomState,
    type ScrollAnchor,
  } from '$lib/utils/smartScroll';
  import { getCachedChatScroll, setCachedChatScroll } from './chat-scroll-cache';
  import {
    activateChatReturnLanding,
    cancelChatReturnLanding,
    consumeReturnLandingBreadcrumb,
    createChatReturnLandingState,
    deactivateChatReturnLanding,
    decideInitialScroll,
    decideNewMessagesScroll,
    decideReturnCorrection,
    evaluateDividerEntryScroll,
    evaluateDividerSessionLatch,
    hasLatchedDividerSessionEnded,
    isHoldingRetainedWorkspaceReturn,
    isReturnLandingActive,
    markDividerEntryScrollApplied,
    recordReturnLandingUserInput,
    resolveRevealedReturnLanding,
    resolveTabReturnRestore,
    scheduleReturnSafetyNet,
    shouldDeferTranscriptRevealForPanel,
    stepReturnLandingReveal,
    syncReturnLandingScrollTop,
    type ChatReturnLandingState,
    type ReturnDividerPosition,
  } from './chat-return-landing';
  import { LogCategory, logger as persistedLogger } from '$lib/logging/logger.svelte';
  import { createScrollBottomButtonVisibility } from './scroll-bottom-button-visibility';
  import { createLogger } from '$lib/utils/client-logger';
  import { isFocusInEditableElement, isFocusInTerminal } from '$lib/utils/keyboardShortcuts';
  import Fa from 'svelte-fa';
  import { faPaperclip, faSquareCheck } from '@fortawesome/free-solid-svg-icons';
  import { crispOut, spring, springIn } from '$lib/motion';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { navigateToTask } from '$lib/utils/workspace-navigation';
  import { seekConversationToMessage, type OpenMessageEventDetail } from '$lib/utils/open-message';
  import { openTab } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import ChatFileChangesSummary from './ChatFileChangesSummary.svelte';
  import { isAggregateFileChangesRedundant } from '$lib/utils/get-file-changes-from-messages';
  import AutoCommitStatus from './AutoCommitStatus.svelte';
  import { gitReadRequested, releaseGitRead } from '$store/renderer/slices/git/git-slice';
  import { selectGitRead } from '$store/renderer/slices/git/git-selectors';
  import QueuedMessageList from './QueuedMessageList.svelte';
  import EventSubscriptionsCard from './EventSubscriptionsCard.svelte';
  import McpElicitationPrompt from './McpElicitationPrompt.svelte';
  import {
    deriveTaskProgressFromNativePlan,
    selectNativeExecutionPlan,
    type TaskProgressItem,
  } from './workspace-task-fallback';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { PanelFindBar } from '$lib/components/ui/panel-find-bar';
  import { getSelectedTextWithinSurface, normalizeSelectedText } from '$lib/utils/selected-text';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import AttentionRequestBanner from './AttentionRequestBanner.svelte';
  import BackgroundFirstMessageNotice from './BackgroundFirstMessageNotice.svelte';
  import AgentPlacementNotice from '$features/remote-machines/AgentPlacementNotice.svelte';
  import AgentStatusBar from '$features/remote-machines/AgentStatusBar.svelte';
  import { selectHomeOpeningNodeId } from '$features/workspace-home/workspace-home-selectors';
  import {
    agentCloudStartFailure,
    agentCloudWaking,
  } from '$features/remote-machines/agent-location';
  import { selectRemoteMachine } from '$features/remote-machines/remote-machines-selectors';
  import {
    getMessageNavigationStartScrollTop,
    getUserMessageNavigationItems,
    getUserMessageNavigationItemsFromIndex,
    mergeUserMessageNavigationItems,
    type ChatNavigationState,
  } from './chat-message-navigation';
  import { isBatchedDeliverySeam } from '$lib/utils/queue-info';
  import {
    isEventWakeMessage,
    isAutomaticMessage,
    isAutomaticQueuedMessage,
    hasAutomaticMessageFailure,
  } from './event-wake-summary';
  import AutomaticEventDetail from './AutomaticEventDetail.svelte';
  import {
    eventCardAssistantMarginClass,
    isAttentionQuestionAnswerSeam,
  } from './attention-flow-spacing';
  import {
    getSubscriptionCardSeam,
    hasVisibleTurnBody,
    isChatCardMessage,
  } from './subscription-card-spacing';
  import {
    captureMessageSendOrigin,
    createMessageSendLaunchBubble,
  } from './message-send-transition';
  import { createPendingSendTransitions } from './pending-send-transitions';

  import LazyTurn from './LazyTurn.svelte';
  import { fillChatViewport } from './chat-viewport-fill';
  import { captureChatReadingAnchor } from './chat-scroll-anchor';
  import PinnedTurnPrompt from './PinnedTurnPrompt.svelte';
  import { REQUEST_USER_MESSAGE_SURFACE_CLASS } from './user-message-surface';
  import {
    attachPinnedPromptMessage,
    trackPinnedPrompt,
    type PinnedPromptState,
  } from './pinned-prompt';
  import { measureScrollbarGutterWidth } from './scrollbar-gutter';
  import {
    createLazyTurnCacheScope,
    createLazyTurnHeightCache,
    getOrCreateLazyTurnHeightCache,
    type LazyTurnHeightCache,
  } from './lazy-turn-height-cache';
  import {
    CHAT_HYDRATION_FRAME_BUDGET_MS,
    CHAT_HYDRATION_MAX_ROWS_PER_FRAME,
    createMessageHydrationPolicy,
    type HydrationMessage,
  } from './message-hydration-policy';
  import {
    CHIEF_LAZY_MESSAGE_THRESHOLD,
    INITIAL_LAZY_MODE_TRACKER,
    isOlderHistoryPrepend,
    nextLazyMode,
    USER_ROW_ESTIMATED_HEIGHT,
  } from './chat-turn-virtualization';
  import {
    EMPTY_TEMPORARY_TURN_MATERIALIZATION,
    isTurnTemporarilyMaterialized,
    materializeTurn,
    releaseMaterializedTurn,
    type TemporaryTurnMaterialization,
  } from './temporary-turn-materialization';
  import InlinePermissionRequest from './InlinePermissionRequest.svelte';
  import { selectPermissionRequests } from '$store/renderer/slices/permission/permission-selectors';
  import {
    selectChatAuroraEnabled,
    selectCollapseToolRuns,
    selectCondensedConversation,
    selectIsAgentMonospace,
    selectShowContextUsageInPromptBox,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import {
    markAgentAsViewed,
    clearCurrentlyViewedAgent,
    startDividerSession,
  } from '$store/renderer/slices/unread-tracking/unread-tracking-slice';
  import {
    selectDividerSession,
    selectWatchedStreamingTail,
  } from '$store/renderer/slices/unread-tracking/unread-tracking-selectors';
  import AuroraBackground from './AuroraBackground.svelte';
  import {
    CHAT_SCROLL_END_MARKER_CLASS,
    CHAT_TRANSCRIPT_OVERFLOW_CLASS,
    chatTranscriptBottomInsetClass,
  } from './chat-queue-edge-layout';
  import {
    selectContextSpecialists,
    selectContextQuotaRetryProviderIds,
    selectContextDefaultProvider,
    selectContextProviderEntries,
    selectWorkspaceCatalogEpoch,
    selectContextEnabledProviders,
    selectContextModelProviderIds,
    selectContextReadiness,
  } from '$store/renderer/slices/provider-catalog/workspace-catalog-selectors';

  import { selectEffectiveModel } from '$store/renderer/slices/specialists/specialists-selectors';
  import { getAgentProvider } from '$shared/types/agent-session';
  import {
    selectProviderAuthFailureGuidance,
    selectProviderCatalogLoaded,
    selectProviderConfigurationLabel,
    selectTerminalLoginProviderId,
  } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { providerLoginRequested } from '$store/renderer/slices/agent-availability/agent-availability-slice';

  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { canChangeAgentProvider as resolveCanChangeAgentProvider } from './provider-lock';
  import ChatContentLane from './ChatContentLane.svelte';
  import ChatTurnNotice from './ChatTurnNotice.svelte';
  import GoalStrip from '$features/conversation-goal/components/GoalStrip.svelte';
  import ResumeCostPrompt from '$features/resume-cost/components/ResumeCostPrompt.svelte';
  import HandOffAgentModal from '$features/resume-cost/components/HandOffAgentModal.svelte';
  import ContextUsageIndicator from '$features/resume-cost/components/ContextUsageIndicator.svelte';
  import type { HandOffCarry, HandOffPrepareOutcome } from '$features/resume-cost/utils/hand-off';
  import { contextActionAvailability } from '$features/resume-cost/utils/context-usage-metrics';
  import { resumePromptForSend } from '$features/resume-cost/resume-cost-gate';
  import { selectResumePromptThresholdTokens } from '$features/resume-cost/resume-cost-selectors';
  import { agentCompactRequested } from '$features/resume-cost/resume-cost-slice';
  import type { ResumeChoice, ResumePromptInfo } from '$features/resume-cost/resume-cost-types';
  import {
    selectAgentCompactSupported,
    selectAgentHandOffSupported,
  } from '$store/renderer/slices/principal/principal-selectors';
  import { selectHidesAgentCreationActions } from '$store/renderer/slices/workspace/workspace-selectors';
  import { goalCommandSendRequested } from '$features/conversation-goal/conversation-goal-actions';
  import { isGoalCommandText } from '$features/conversation-goal/utils/goal-command';
  import { goalErrorMessage } from '$features/conversation-goal/utils/goal-error-message';
  import { InputMessage } from '$lib/components/ui/input-message';
  import { rendersReasoningAsText, suggestedPromptsFromBlocks } from './prepare-message-blocks';
  import { getModelChangeNotice } from './model-change-notice';
  import { getEffortChangeNotice } from './effort-change-notice';
  import { getProviderRehomedNotice } from './rehome-notice';
  import {
    hasOperationalAssistantMessageBoundary,
    hasOperationalAssistantTurnBoundary,
    indexConversationTurns,
    getConversationTurnKey,
    type ConversationTurn,
  } from './conversation-turns';
  import {
    createActiveTranscriptLatch,
    createChatTranscriptStructureProjector,
    getLiveStreamingAssistantMessage,
  } from './chat-transcript-structure';
  import {
    collectSearchRanges,
    createRangeForSpan,
    findChatSearchMatches,
    type ChatSearchMatch,
    type ChatSearchOptions,
  } from './chat-search';
  import { searchDisclosureStateKey, TURN_FOLD_DISCLOSURE_ID } from './turn-fold';
  import {
    AUTOMATIC_DISCLOSURE_ID,
    backgroundUpdateSectionPath,
    historyDisclosurePath,
    liveUpdateReplyId,
    queryGroupDisclosure,
    querySearchDisclosure,
    requestSearchDisclosure,
    responseDisclosurePath,
    type ChatSectionDisclosurePath,
    type MessageResponseDisclosurePaths,
  } from './chat-search-disclosure';
  import { resolveHydratedInputModel } from './input-hydration';
  import {
    deriveQueuedMessagesVisibility,
    hasAuthoritativeConversationEvidence,
    setupCardHasPrompt,
    shouldDeferTranscriptReveal,
    shouldShowEndOfListStreamingStatus,
    shouldShowPendingAssistantStatus,
    shouldShowSetupCardOnly,
    shouldShowTranscriptSkeleton,
    shouldShowTranscriptUtilityStack,
  } from './chat-panel-visibility';
  import { isUserQueuedMessage } from '$lib/utils/queued-message-visibility';
  import { getQueueSurfaceAuthors } from '$lib/utils/message-authorship';
  import { isAutomatedChatMessage } from '$lib/utils/previous-user-message';
  import WorkspaceSetupCard from '$features/onboarding/messages/WorkspaceSetupCard.svelte';
  import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';
  import { store as appStore } from '$store/renderer/store';
  import { rememberWorkspaceInitializerRecentSpecialist } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import { getEffectiveShortcut } from '$lib/utils/effective-shortcuts';
  import { matchesShortcut } from '$lib/utils/shortcut-bindings';

  const logger = createLogger('ChatPanel');

  const chatAuroraEnabled$ = selectChatAuroraEnabled();
  const collapseToolRuns$ = selectCollapseToolRuns();
  // Settings → Appearance → Condensed conversation, on by default; off shows the classic transcript.
  const condensed$ = selectCondensedConversation();
  const showContextUsageInPromptBox$ = selectShowContextUsageInPromptBox();
  const isAgentMonospace = selectIsAgentMonospace();

  // Constants
  const SCROLL_BOTTOM_THRESHOLD = 30; // pixels from bottom to consider "at bottom"
  const SCROLL_BOTTOM_BUTTON_EPSILON = 1;

  interface Props {
    workspace: Workspace;
    agentId: string;
    /** Layout identity used to target this viewer when an agent is open in multiple panes. */
    tabId?: string;
    agentName?: string;
    agentModel?: string;
    /** Whether this panel is the active/visible tab. Used to prevent input when hidden. */
    isActive?: boolean;
    isInitialWorkspaceAgent?: boolean;
    isNewWorkspace?: boolean;
    initialPrompt?: string | null;
    /** Draft prompt to pre-fill the input without sending */
    draftPrompt?: string | null;
    /** Focus the prompt once on mount after the input component is ready. */
    autoFocus?: boolean;
    /** Explicit Home attention click; does not submit or replace draft content. */
    attentionFocusRequest?: ChatAttentionFocusRequest;
    onClose?: () => void;
    onFocus?: () => void;
    onChatUpdate?: (update: {
      lastUserMessage?: string;
      lastAgentResponse?: string;
      isProcessing?: boolean;
      messageCount?: number;
    }) => void;
    /** Whether this panel is focused (has DOM focus within panel wrapper) */
    isPanelFocused?: boolean;
    /** The only chat on screen (Home's preview): the hardware prompt picker uses it while no chat has focus. */
    isFallbackPromptTarget?: boolean;
    onNavigationStateChange?: (state: ChatNavigationState) => void;
    onTaskProgressChange?: (tasks: TaskProgressItem[]) => void;
    onContextUsageMenuChange?: (content: Snippet | undefined) => void;
  }

  let {
    workspace,
    agentId,
    tabId,
    agentName = 'Chat',
    agentModel = undefined,
    isActive = true,
    isInitialWorkspaceAgent = false,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    isNewWorkspace = false,
    initialPrompt: initialPromptProp = null,
    draftPrompt = null,
    autoFocus = false,
    attentionFocusRequest,

    onClose: _onClose, // Prefix with underscore to indicate intentionally unused
    onFocus,
    onChatUpdate,
    isPanelFocused = false,
    isFallbackPromptTarget = false,
    onNavigationStateChange,
    onTaskProgressChange,
    onContextUsageMenuChange,
  }: Props = $props();

  // Prop and {#key} expressions compile to lazy getters that can re-evaluate
  // during teardown after a parent's store-backed `workspace` prop becomes
  // undefined.
  const resolvedWorkspaceId = $derived(workspace?.id ?? '');

  // True when this panel is rendering the Chief workspace, which opens directly
  // into its composer instead of showing the regular-agent welcome.
  const isChiefWorkspace = $derived(resolvedWorkspaceId === CHIEF_WORKSPACE_ID);

  // Writable store mirroring workspace.id so Redux selectors re-evaluate reactively
  // svelte-ignore state_referenced_locally -- the effects below mirror later prop changes.
  const workspaceIdStore = writable(workspace?.id ?? '');
  // svelte-ignore state_referenced_locally -- the effects below mirror later prop changes.
  const agentIdStore = writable(agentId ?? '');
  $effect(() => {
    workspaceIdStore.set(resolvedWorkspaceId);
  });
  $effect(() => {
    agentIdStore.set(agentId ?? '');
  });

  // Reactive subscription to all panel-layout tabs — triggers availablePanelContexts recompute on tab changes
  const allPanelLayoutTabs$ = selectPanelLayoutAllTabs(workspaceIdStore);
  const pendingBrowserElementCaptures$ = selectPendingBrowserElementCaptures(workspaceIdStore);
  const pendingComposerImages$ = selectPendingComposerImages(workspaceIdStore);

  // Redux selectors for chat values — called at init time, reactive via Svelte store protocol
  // Broad selector rationale: ChatPanel passes the materialized session to
  // helpers/components that need model, metadata, provider, and prompt-handled state.
  const agentSession$ = selectAgentSession(agentIdStore);
  // Claude Code agents' thinking renders as prose (see rendersReasoningAsText);
  // search, prompt chips and operational spacing follow the same rule.
  const reasoningAsText = $derived(rendersReasoningAsText($agentSession$));
  const agentSessionIsStreaming$ = selectAgentSessionIsStreaming(agentIdStore);
  const compactSupported$ = selectAgentCompactSupported();
  const handOffSupported$ = selectAgentHandOffSupported();
  const resumeThreshold$ = selectResumePromptThresholdTokens();
  const hidesAgentCreation$ = selectHidesAgentCreationActions(workspaceIdStore);
  const agentMessages$ = selectAgentMessages(agentIdStore);
  // Scrollback history segment (older rows hydrated on demand) + paging state.
  const agentHistoryMessages$ = selectAgentHistoryMessages(agentIdStore);
  const transcriptSnapshotMeta$ = selectTranscriptSnapshotMeta(agentIdStore);
  // Freeze live transcript inputs while inactive (retained workspace surfaces and
  // cached inactive tabs) and flush in one pass on reactivation or agent switch.
  const latchActiveTranscript = createActiveTranscriptLatch();
  const activeTranscript = $derived(
    latchActiveTranscript({
      messages: $agentMessages$,
      historyMessages: $agentHistoryMessages$,
      isActive,
      agentId,
    }),
  );
  const activeMessages = $derived(activeTranscript.messages);
  const activeHistoryMessages = $derived(activeTranscript.historyMessages);
  // Structural transcript metadata is derived in one pass. During a live turn,
  // replacing only the final assistant row's content reuses this projection;
  // ChatMessage keeps subscribing to that row by id, so volatile text stays live.
  const projectTranscriptStructure = createChatTranscriptStructureProjector();
  const transcriptStructure = $derived(
    projectTranscriptStructure({
      messages: activeMessages,
      isStreaming: $agentSessionIsStreaming$,
      isActive,
      agentId,
      snapshotSequence: $transcriptSnapshotMeta$?.seq,
    }),
  );
  const liveStreamingTailMessage = $derived(
    getLiveStreamingAssistantMessage(
      activeMessages,
      transcriptStructure,
      $agentSessionIsStreaming$,
    ),
  );
  const admittedPrincipal$ = selectPrincipalSnapshot();
  const queuePrincipalId = $derived($admittedPrincipal$?.principal.id ?? null);
  const autocompleteActive$ = selectAutocompleteActive();
  const submissionDisplay$ = selectAgentSubmissionDisplay(agentIdStore, workspaceIdStore);
  const queuedMessages$ = selectAgentQueueMessages(agentIdStore);
  // Bridges the gap between a turn ending and the daemon starting the queued
  // turn: queued rows the daemon is about to drain render as sent right away,
  // like an idle send, instead of sitting in the queue card while the agent
  // looks idle. Display only; the daemon's processing evidence replaces them.
  let queueDrainPredictor = $state<{ key: string; state: QueueDrainPredictorState }>({
    key: '',
    state: initialQueueDrainPredictorState,
  });
  let queueDrainClock = $state(0);
  const predictedDrainIds = $derived(new Set(queueDrainPredictor.state.prediction?.ids ?? []));
  const predictedDrainRows = $derived(
    predictedDrainIds.size === 0
      ? []
      : $queuedMessages$.filter(
          (message) =>
            predictedDrainIds.has(message.id) &&
            isUserQueuedMessage(message) &&
            // Authoritative processing rows win, even before the predictor catches up.
            !$submissionDisplay$.processing.some(
              (row) =>
                row.id === message.id ||
                (!!row.appMessageId && row.appMessageId === message.appMessageId),
            ),
        ),
  );
  const condensedTimeline$ = selectCondensedTimelineAgentState(agentIdStore);
  const daemonCondensedActive = $derived($condensed$ && $condensedTimeline$.active);
  const daemonCondensedProjection = $derived.by(() =>
    daemonCondensedActive ? adaptDaemonCondensedTimeline($condensedTimeline$) : null,
  );
  const hasTranscriptContent = $derived(
    activeMessages.length > 0 ||
      (daemonCondensedActive && (daemonCondensedProjection?.entries.length ?? 0) > 0),
  );
  const confirmedPendingIdentities = $derived.by(() => {
    const ids = new Set<string>();
    const principalId = queuePrincipalId;
    const addConfirmed = (confirmed: AgentMessage) => {
      ids.add(confirmed.id);
      if (confirmed.appMessageId) ids.add(confirmed.appMessageId);
      const queuedId = getQueuedMessageId(confirmed.metadata);
      if (queuedId) ids.add(queuedId);
      if (principalId && confirmed.role === 'user') {
        for (const id of evidenceSubmissionIds(
          {
            id: confirmed.id,
            author: confirmed.author,
            submissionIds: confirmed.metadata?.submissionIds,
            recoverySources: confirmed.metadata?.recoverySources,
          },
          principalId,
        )) {
          ids.add(id);
        }
      }
    };
    if (daemonCondensedActive) {
      for (const confirmed of collectDaemonCondensedMessages($condensedTimeline$)) {
        addConfirmed(confirmed);
      }
    } else {
      for (const confirmed of activeHistoryMessages) {
        addConfirmed(confirmed);
      }
      for (const confirmed of transcriptStructure.structuralMessages) {
        addConfirmed(confirmed);
      }
    }
    return ids;
  });
  const pendingConversationMessages = $derived(
    uniqueByKey(
      'ChatPanel.pendingConversationMessages',
      [
        ...$submissionDisplay$.conversation
          .filter(
            (row) => !isPendingRowConfirmed(row, confirmedPendingIdentities, queuePrincipalId),
          )
          .map(pendingSubmissionMessage),
        ...$submissionDisplay$.processing
          .filter(
            (row) => !isPendingRowConfirmed(row, confirmedPendingIdentities, queuePrincipalId),
          )
          .map(processingSubmissionMessage),
        ...predictedDrainRows
          .filter(
            (row) => !isPendingRowConfirmed(row, confirmedPendingIdentities, queuePrincipalId),
          )
          .map(processingSubmissionMessage),
      ],
      (message) => message.appMessageId ?? message.id,
    ),
  );
  const historySegmentMeta$ = selectHistorySegmentMeta(agentIdStore);
  // FE-owned latch: the client cap dropped live tail rows, so older rows
  // exist even when the (stale) chat-init snapshot meta says otherwise.
  const agentTailCapPruned$ = selectAgentTailCapPruned(agentIdStore);
  const fetchingOlderHistory$ = selectFetchingOlderHistory(agentIdStore);
  const fetchingGapFill$ = selectFetchingGapFill(agentIdStore);
  const scrollbackGapBlocked$ = selectScrollbackGapBlocked(agentIdStore);
  const fetchingHistorySeek$ = selectFetchingHistorySeek(agentIdStore);
  const historySeekUnsupported$ = selectHistorySeekUnsupported(agentIdStore);
  const historyExhausted$ = selectHistoryExhausted(agentIdStore);
  const pendingQuestionRecovery$ = selectPendingQuestionRecovery(agentIdStore);
  const pendingProposalRecovery$ = selectPendingProposalRecovery(agentIdStore);
  const hydratedBlocks$ = selectHydratedBlocks(agentIdStore);
  // Whole-map lifecycle readable: the tray derivation scans resolution
  // statuses across all pending proposals at once.
  const proposalLifecycleMap$ = selectProposalLifecycleMap();
  const agentTasks$ = selectTasksForAgent(workspaceIdStore, agentIdStore);
  const workspaceTasks$ = selectWorkspaceTasks(workspaceIdStore);
  const workspaceTasksInitialized$ = selectWorkspaceTasksInitialized(workspaceIdStore);
  const chatStreamingContent$ = selectAgentSessionStreamingContent(agentIdStore);
  const chatError$ = selectChatError(agentIdStore);
  const chatIsInterrupting$ = selectChatIsInterrupting(agentIdStore);
  const chatLastTurnInterrupted$ = selectChatLastTurnInterrupted(agentIdStore);
  const chatFailureCorrelation$ = selectChatFailureCorrelation(agentIdStore);
  const chatStreamingStartTime$ = selectChatStreamingStartTime(agentIdStore);
  const chatLastChunkTime$ = selectChatLastChunkTime(agentIdStore);
  const chatLastAttemptedMessage$ = selectChatLastAttemptedMessage(agentIdStore);
  // Only the active send (or authoritative queue-processing batch) owns the
  // status. A newer draft/submission must not steal a previous turn's spinner.
  const pendingStatusMessageId = $derived(
    pendingConversationMessages.find(
      (message) => message.id === $chatLastAttemptedMessage$?.submission?.reference.id,
    )?.id ??
      pendingConversationMessages.findLast(
        (message) =>
          $submissionDisplay$.processing.some((row) => row.id === message.id) ||
          predictedDrainIds.has(message.id),
      )?.id,
  );
  const chatModelUnavailable$ = selectChatModelUnavailable(agentIdStore);
  // Quota-exceeded recovery (#4455): the provider that ran out on the last
  // turn, plus the sibling providers we may offer instead.
  const chatQuotaExceeded$ = selectChatQuotaExceeded(agentIdStore);
  // Reactivity anchors for the quota-retry offer list: the enabled/available
  // set, the raw enabled flags, and the per-provider auth flags all live in
  // other slices. The raw flags are anchored separately because the picker set
  // always admits the default provider, so toggling it leaves that array
  // shallow-equal and the selector stream deduplicates the change away.
  const availableEnabledProviderIds$ = selectContextModelProviderIds(workspaceIdStore);
  const enabledProviders$ = selectContextEnabledProviders(workspaceIdStore);
  const providerStatusMap$ = selectContextReadiness(workspaceIdStore);
  // Read purely as a reactivity anchor for the display-name derivation below:
  // provider display names come from the catalog, which hydrates
  // asynchronously and can land after the quota failure does.
  const providerCatalogEntries$ = selectContextProviderEntries(workspaceIdStore);
  const workspaceCatalogEpoch$ = selectWorkspaceCatalogEpoch();
  const chatStatusEvents$ = selectChatStatusEvents(agentIdStore);
  const chatReceivedFirstChunk$ = selectChatReceivedFirstChunk(agentIdStore);
  const agentIsResponding$ = selectAgentIsResponding(agentIdStore);
  // A predicted drain owns the Thinking status before the daemon opens the turn.
  const pendingRowsProcessing = $derived($agentIsResponding$ || predictedDrainRows.length > 0);
  // Canonical "agent is running" gate for idle-only affordances (next-steps links).
  const agentIsRunning$ = selectAgentIsRunning(agentIdStore);
  const initialHistory$ = selectInitialChatHistory(agentIdStore);
  const initialHistoryPending$ = selectInitialChatHistoryPending(agentIdStore);
  const transcriptHydration$ = selectTranscriptHydration(agentIdStore);
  // First-hydration latch: false until the initial hydration settles, then
  // true for the agent's lifetime — gates the indeterminate skeleton so a
  // partially-loaded transcript never renders as if complete.
  const transcriptHydratedOnce$ = selectTranscriptHydratedOnce(agentIdStore);
  // Switch-back gate: true while a re-viewed conversation's (re)opening
  // standing subscription has not yet delivered its fresh seq-0 snapshot.
  const awaitingSwitchBackSnapshot$ = selectAwaitingSwitchBackSnapshot(agentIdStore);
  // Indeterminate first-hydration gate: while the INITIAL hydration is in
  // flight (never settled before for this agent), a partially-loaded message
  // list — e.g. the standing subscription's newest page landing ahead of the
  // paged history read — must not render as a complete conversation. Refresh
  // re-hydrations (latch already true) keep the messages visible.
  const isFirstHydrationLoading = $derived(
    !$transcriptHydratedOnce$ && $transcriptHydration$ === 'loading' && !$initialHistory$?.received,
  );
  const transcriptHydrationFailed = $derived($transcriptHydration$ === 'error');
  const authoritativeConversationEvidence = $derived(
    hasAuthoritativeConversationEvidence(
      $agentSession$ ?? null,
      $transcriptSnapshotMeta$?.totalMessages ?? 0,
    ),
  );
  // The transcript is KNOWN empty (not merely not-yet-hydrated): hydration
  // settled, no switch-back snapshot outstanding, and no durable evidence of
  // messages. A fresh mount over a still-hydrating conversation must not be
  // mistaken for an empty chat.
  const transcriptSettledEmpty = $derived(
    activeMessages.length === 0 &&
      $transcriptHydration$ === 'settled' &&
      !$awaitingSwitchBackSnapshot$ &&
      !authoritativeConversationEvidence,
  );
  // Latched "New messages" divider viewing session (entry-only, frozen).
  const dividerSession$ = selectDividerSession(agentIdStore);
  const isDelegatedBackgroundTaskAgent = $derived(isDelegatedBackgroundTaskSession($agentSession$));

  // Retired sessions (PROTOCOL §5.5 soft retire, retiredAt set) are read-only: the transcript
  // stays viewable but the composer is replaced with a restore affordance.
  const isRetiredSession = $derived(!!$agentSession$?.retiredAt);
  // An archived workspace whose folder was purged (`Retired`, PROTOCOL §5.1)
  // behaves like any archived workspace: a send unarchives it (daemon-side,
  // as a fresh checkout) and the daemon tells the agent the folder was purged.

  // Derive error state: combine transient chatError with persisted agent status.
  // After a reload, chatError is null but agent status may be Error — use
  // stopReason or a generic message so StreamingStatus shows the failure + Retry button.
  const effectiveError = $derived.by(() => {
    if ($chatError$) return $chatError$;
    if ($agentSession$?.status === AgentStatus.Error) {
      return $agentSession$.stopReason || m.chat_chatPanel_agentSpawnFailed_error();
    }
    return null;
  });

  // An agent on E2B that couldn't start shows one failure card (the placement
  // notice) in place of the generic one; the error still blocks the queue.
  const cloudStartFailed = $derived(!$chatError$ && !!agentCloudStartFailure($agentSession$));
  const turnFailureError = $derived(cloudStartFailed ? null : effectiveError);
  // While the agent's paused cloud machine wakes, the working row shows its line
  // in place of the phase line. Its start shows in the status bar on top.
  const agentMachineIdStore = writable<string | undefined>(undefined);
  $effect(() => {
    agentMachineIdStore.set($agentSession$?.nodeId);
  });
  const agentMachine$ = selectRemoteMachine(agentMachineIdStore);
  const cloudWaking = $derived(agentCloudWaking($agentSession$, $agentMachine$));

  const latestAssistantForTelemetry = $derived.by(() => {
    for (let index = activeMessages.length - 1; index >= 0; index -= 1) {
      const message = activeMessages[index];
      if (message.role === 'assistant') return message;
    }
    return undefined;
  });
  const latestAssistantTelemetryId = $derived(transcriptStructure.lastAssistantMessageId);
  const latestAssistantTelemetryBlockCount = $derived(
    latestAssistantForTelemetry?.contentBlocks?.length ?? 0,
  );

  // Confirm the primary transcript boundary from DOM that exists after the
  // update. Track only message identity, block count, and stream state so
  // token-by-token streaming updates do not run querySelectorAll every frame.
  $effect(() => {
    const messageId = latestAssistantTelemetryId;
    void latestAssistantTelemetryBlockCount;
    if (!isActive || !messageId) return;
    const storeStreamState = $agentSessionIsStreaming$ ? 'streaming' : 'idle';
    let cancelled = false;
    void (async () => {
      await tick();
      if (cancelled) return;
      const assistantRow =
        (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? panelElement?.querySelector<HTMLElement>(
              `[data-message-role="assistant"][data-message-id="${CSS.escape(messageId)}"]`,
            )
          : Array.from(
              panelElement?.querySelectorAll<HTMLElement>('[data-message-role="assistant"]') ?? [],
            ).find((row) => row.dataset.messageId === messageId)) ?? null;
      reportStreamLifecycle({
        stage: 'render',
        event: assistantRow ? 'assistant-message-committed' : 'assistant-message-not-committed',
        turnCorrelation: streamTurnCorrelation(messageId),
        correlationBasis: 'assistant-message',
        blockCount: assistantRow?.querySelectorAll('[data-message-content-block]').length ?? 0,
        storeStreamState,
        callbackResult: assistantRow ? 'delivered' : 'ignored',
      });
    })();
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    const shouldObserveError = Boolean(effectiveError || $chatModelUnavailable$);
    const failureCorrelation = $chatFailureCorrelation$;
    if (!shouldObserveError) return;
    let cancelled = false;
    void (async () => {
      await tick();
      if (cancelled) return;
      const terminalErrorVisible = Boolean(
        panelElement?.querySelector('[data-stream-terminal-error="true"]'),
      );
      reportStreamLifecycle({
        stage: 'render',
        event: terminalErrorVisible ? 'terminal-error-committed' : 'terminal-error-not-committed',
        ...failureCorrelation,
        correlationBasis: failureCorrelation?.turnCorrelation
          ? 'assistant-message'
          : failureCorrelation?.turnIdCorrelation
            ? 'turn'
            : 'unjoinable',
        terminalErrorVisible,
        storeStreamState: 'error',
        callbackResult: terminalErrorVisible ? 'delivered' : 'ignored',
      });
    })();
    return () => {
      cancelled = true;
    };
  });

  // monorepo#940: the daemon flags the parked error session as corrupted —
  // Retry will recreate the provider session instead of resuming, so the error
  // surface shows recreate-aware copy. Absent flag (older daemons / ordinary
  // errors) renders exactly as before.
  const effectiveSessionCorrupted = $derived(
    $agentSession$?.status === AgentStatus.Error && $agentSession$?.sessionCorrupted === true,
  );

  // ISO timestamp of the terminal failure — shows "X ago" next to the error
  // title. Only surfaced when the session is parked in Error (accompanies
  // stopReason); null on older daemons or transient chat errors.
  const effectiveFailedAt = $derived.by(() => {
    if ($agentSession$?.status !== AgentStatus.Error) return null;
    return getAgentStopReasonTimestamp($agentSession$);
  });

  // Track if there's a pending permission request for this agent
  // When a permission is pending, we hide the "Thinking" indicator since the permission UI shows instead
  const allPermissionRequests = selectPermissionRequests();
  const agentPermissionRequests = $derived(
    agentId ? $allPermissionRequests.filter((r) => r.sessionId === agentId) : [],
  );
  let hasPendingPermission = $derived(agentPermissionRequests.length > 0);

  $effect(() => {
    void queueDrainClock;
    const key = `${workspace?.id ?? ''}::${agentId ?? ''}`;
    const busy = $agentIsResponding$ || $agentSessionIsStreaming$;
    const queue = $queuedMessages$;
    const current = untrack(() =>
      queueDrainPredictor.key === key ? queueDrainPredictor.state : initialQueueDrainPredictorState,
    );
    const delivered = new Set<string>();
    // Evidence is only consulted while a prediction can exist.
    if (current.prediction || (current.wasBusy && !busy)) {
      for (const row of $submissionDisplay$.processing) delivered.add(row.id);
      const drained = new Set<string>();
      const appMessageIds = new Set<string>();
      for (const message of $agentMessages$) {
        const queuedId = getQueuedMessageId(message.metadata);
        if (queuedId) drained.add(queuedId);
        if (message.appMessageId) appMessageIds.add(message.appMessageId);
      }
      for (const message of queue)
        if (
          drained.has(message.id) ||
          (message.appMessageId && appMessageIds.has(message.appMessageId))
        )
          delivered.add(message.id);
    }
    const next = advanceQueueDrainPrediction(current, {
      busy,
      blocked:
        isRetiredSession || !!effectiveError || !!$chatModelUnavailable$ || hasPendingPermission,
      interrupted:
        $chatIsInterrupting$ ||
        $chatLastTurnInterrupted$ ||
        latestAssistantForTelemetry?.metadata?.stopReason === 'interrupted',
      directSendAt: latestDirectSendAt($submissionDisplay$.conversation),
      queue,
      delivered,
      now: Date.now(),
    });
    untrack(() => {
      if (queueDrainPredictor.key !== key || queueDrainPredictor.state !== next)
        queueDrainPredictor = { key, state: next };
    });
  });

  // Re-evaluate at the prediction deadline so an undelivered row returns to the queue.
  // Reading the clock re-arms the timer if it fires before Date.now() reaches
  // the deadline (timers run on a monotonic clock).
  $effect(() => {
    void queueDrainClock;
    const prediction = queueDrainPredictor.state.prediction;
    if (!prediction) return;
    const timer = setTimeout(
      () => {
        queueDrainClock += 1;
      },
      Math.max(0, prediction.startedAt + QUEUE_DRAIN_PREDICTION_TIMEOUT_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  });

  // Track previous workspace to detect changes — extracted into a helper so
  // the race-prevention logic can be unit-tested against production code.
  const rebindTracker = new WorkspaceRebindTracker();

  // DEBUG: Unique instance ID to detect duplicate ChatPanel mounts
  const instanceId = Math.random().toString(36).substring(2, 8);
  const retryAgentUi$ = selectRetryAgentUi(workspaceIdStore, instanceId);
  const homeOpeningNodeId$ = selectHomeOpeningNodeId(workspaceIdStore);
  const questionUiConsumer$ = selectQuestionUiConsumer(instanceId);
  const inlineVisualDrafts$ = selectInlineVisualDrafts(instanceId);
  const userMessageIndexUi$ = selectUserMessageIndexUi(workspace?.id ?? '', instanceId);
  let wizardPersistenceRequest: {
    messageId: string;
    requestId: string;
    storageKey: string;
  } | null = null;
  // svelte-ignore state_referenced_locally -- this records the identity at instance creation.
  logger.debug('[ChatPanel] INSTANCE CREATED', { instanceId, agentId });

  let panelInterestAgentId: string | null = null;

  function activePanelInterestAgentId(): string | null {
    return isActive && agentId && !agentId.startsWith('terminal-') ? agentId : null;
  }

  function transferPanelInterestLease(nextAgentId: string | null): void {
    if (nextAgentId === panelInterestAgentId) return;
    if (nextAgentId) acquireChatInterestLease(nextAgentId, instanceId);
    const previousAgentId = panelInterestAgentId;
    panelInterestAgentId = nextAgentId;
    if (previousAgentId) releaseChatInterestLease(previousAgentId, instanceId);
  }

  let scrollContainer = $state<HTMLDivElement>();
  const operationalPanel = provideOperationalPanel(() => scrollContainer);
  let composerElement = $state<HTMLDivElement>();
  let panelHeight = $state(0);
  let composerHeight = $state(0);
  let inputComponent = $state<SimpleRichInput>();
  // Rehydrate the transcript scroll state cached by the previous instance's
  // destroy so a remount keeps the user's reading position instead of
  // re-entering at the bottom.
  // svelte-ignore state_referenced_locally -- mount-time snapshot of the identity props.
  const cachedScroll =
    workspace?.id && agentId ? getCachedChatScroll(workspace.id, agentId) : undefined;
  // Non-null when the previous instance was scrolled away from the bottom;
  // consumed by the entry-scroll paths below instead of scrolling to bottom.
  const cachedScrollRestoreTop =
    cachedScroll && !cachedScroll.shouldFollowBottom ? cachedScroll.scrollTop : null;
  function isDividerSuppressedOnReturn(
    currentAgentId: string,
    currentSeenMarkerId: string | undefined,
  ): boolean {
    if (!currentAgentId) return false;
    const storeSeenMarkerId = selectAgentSession.select(appStore.state, currentAgentId)?.metadata
      ?.lastSeenMessageId;
    const resolvedSeenMarkerId =
      typeof storeSeenMarkerId === 'string' ? storeSeenMarkerId : currentSeenMarkerId;
    if (!resolvedSeenMarkerId) return false;
    return (
      selectWatchedStreamingTail.select(appStore.state, currentAgentId) === resolvedSeenMarkerId
    );
  }

  const initialReturnLanding = untrack(() => {
    const initialSeenMarkerId =
      typeof $agentSession$?.metadata?.lastSeenMessageId === 'string'
        ? $agentSession$.metadata.lastSeenMessageId
        : undefined;
    return createChatReturnLandingState({
      isActive,
      agentId,
      transcriptHydratedOnce: $transcriptHydratedOnce$,
      hasTranscriptContent,
      awaitingSwitchBackSnapshot: $awaitingSwitchBackSnapshot$,
      snapshotPresent: $transcriptSnapshotMeta$ !== undefined,
      dividerSessionInStore: $dividerSession$,
      cachedScroll,
      suppressDividerOnReturn: isDividerSuppressedOnReturn(agentId, initialSeenMarkerId),
    });
  });
  let returnLanding = $state.raw<ChatReturnLandingState>(initialReturnLanding.state);
  let shouldFollowBottom = $state(initialReturnLanding.shouldFollowBottom);
  let showScrollToBottom = $state(false);
  let distanceFromBottom = $state(0); // Track actual scroll distance from bottom
  // Full-history user-message index (agent.listUserMessages), fetched when the
  // navigator popover opens and cached for this agent (the panel is keyed per
  // agent). Merged with the tail-derived items — tail wins by id (freshest,
  // incl. streaming) and provides instant content before the fetch resolves;
  // any fetch failure silently leaves the tail-only fallback in place.
  const userMessageIndexItems = $derived.by(() => {
    const result = $userMessageIndexUi$?.result;
    return result?.ok ? getUserMessageNavigationItemsFromIndex(result.items) : null;
  });
  const userMessageIndexFetchInFlight = $derived($userMessageIndexUi$?.status === 'pending');
  const userMessageNavigationItems = $derived(
    mergeUserMessageNavigationItems(
      userMessageIndexItems ?? [],
      getUserMessageNavigationItems(transcriptStructure.userMessages, workspace?.ownerPrincipalId),
    ),
  );

  $effect(() => {
    onNavigationStateChange?.({
      isAtBottom: !transcriptDetached && distanceFromBottom <= SCROLL_BOTTOM_BUTTON_EPSILON,
      userMessages: userMessageNavigationItems,
      isLoadingUserMessageIndex: userMessageIndexFetchInFlight && userMessageIndexItems === null,
    });
  });

  function handleBottomStateChange(state: FollowBottomState) {
    distanceFromBottom = state.distanceFromBottom;
    scrollButtonVisibility?.update(state.distanceFromBottom);
    const effectiveFollowing = !transcriptDetached && state.isFollowing;
    // Keep the cache current before a panel-layout update can recreate this
    // chat and run the replacement instance ahead of our destroy callback.
    if (
      workspace?.id &&
      agentId &&
      scrollContainer &&
      hasTranscriptContent &&
      canRecordChatScroll(effectiveFollowing)
    ) {
      setCachedChatScroll(workspace.id, agentId, {
        scrollTop: scrollContainer.scrollTop,
        shouldFollowBottom: effectiveFollowing,
      });
    }
  }
  let scrollButtonVisibility: ReturnType<typeof createScrollBottomButtonVisibility> | null = null;
  const highlightRemovalTimers = new Set<ReturnType<typeof setTimeout>>();
  const activeAnimationFrames = new Map<number, (active: boolean) => void>();

  function waitForActiveFrame(): Promise<boolean> {
    if (!isActive || isComponentDestroyed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const frame = requestAnimationFrame(() => {
        activeAnimationFrames.delete(frame);
        resolve(isActive && !isComponentDestroyed);
      });
      activeAnimationFrames.set(frame, resolve);
    });
  }

  function cancelActiveFrames() {
    for (const [frame, resolve] of activeAnimationFrames) {
      cancelAnimationFrame(frame);
      resolve(false);
    }
    activeAnimationFrames.clear();
  }

  function scheduleHighlightRemoval(element: HTMLElement, className: string, delayMs: number) {
    if (!isActive) return;
    const timer = setTimeout(() => {
      highlightRemovalTimers.delete(timer);
      if (isActive && !isComponentDestroyed) element.classList.remove(className);
    }, delayMs);
    highlightRemovalTimers.add(timer);
  }

  $effect(() => {
    if (isActive) return;
    for (const timer of highlightRemovalTimers) clearTimeout(timer);
    highlightRemovalTimers.clear();
    cancelActiveFrames();
  });

  const initialLazyTurnCacheScope = untrack(() =>
    workspace?.id && agentId
      ? createLazyTurnCacheScope({
          workspaceId: String(workspace.id),
          agentId,
          sessionId: $agentSession$?.backendSessionId ?? $agentSession$?.acpSessionId ?? null,
        })
      : 'unbound',
  );
  let lazyTurnHeightCache = $state.raw<LazyTurnHeightCache>(
    initialLazyTurnCacheScope === 'unbound'
      ? createLazyTurnHeightCache('unbound')
      : getOrCreateLazyTurnHeightCache(initialLazyTurnCacheScope),
  );
  let lazyTurnCacheScope = initialLazyTurnCacheScope;
  let hydratedMessageIds = $state.raw<Set<string>>(new Set());

  function syncHydratedMessageIds() {
    hydratedMessageIds = new Set(messageHydrationPolicy.getHydratedIds());
  }

  // Batch-end callback: one hydratedMessageIds rebuild per policy call, not
  // one per transitioned row (a mass transition would otherwise be O(n²)).
  // Staged hydration waits out a followed-bottom mutation lease (the events
  // footer disclosure motion) so a row it sweeps into the preload band does
  // not mount mid-motion.
  const messageHydrationPolicy = createMessageHydrationPolicy([], {
    onHydrationChange: syncHydratedMessageIds,
    isHydrationHeld: () =>
      scrollContainer !== undefined && hasActiveFollowBottomMutation(scrollContainer),
    frameBudgetMs: CHAT_HYDRATION_FRAME_BUDGET_MS,
    maxRowsPerFrame: CHAT_HYDRATION_MAX_ROWS_PER_FRAME,
  });

  $effect(() => {
    const scope = createLazyTurnCacheScope({
      workspaceId: String(workspace?.id ?? ''),
      agentId,
      sessionId: $agentSession$?.backendSessionId ?? $agentSession$?.acpSessionId ?? null,
    });
    if (scope === lazyTurnCacheScope) return;
    lazyTurnCacheScope = scope;
    lazyTurnHeightCache = getOrCreateLazyTurnHeightCache(scope);
  });

  let pendingSendMessageIds = $state.raw<Set<string>>(new Set());

  function setPendingSendMessage(key: string, pending: boolean): void {
    const next = new Set(pendingSendMessageIds);
    if (pending) next.add(key);
    else next.delete(key);
    pendingSendMessageIds = next;
  }

  // The controller retries matching on its own interval until the match
  // timeout, so a transcript row that appears late (or without a message-count
  // increase) still gets its transition; on timeout the bubble fades out and
  // the row is un-hidden.
  const sendTransitions = createPendingSendTransitions({
    getScrollContainer: () => scrollContainer,
    setRowHidden: setPendingSendMessage,
  });

  function cancelAllSendTransitions(): void {
    sendTransitions.cancelAll();
  }

  function prepareMessageSendTransition(
    text: string,
    options: {
      enabled: boolean;
      followBottom: boolean;
      allowOverlap?: boolean;
      userAppMessageId?: string;
    },
  ): string {
    const userAppMessageId = options.userAppMessageId ?? createAppMessageId();
    if (!options.enabled || (!options.allowOverlap && sendTransitions.hasPending())) {
      return userAppMessageId;
    }
    if (!composerElement) return userAppMessageId;
    const origin = captureMessageSendOrigin(composerElement);
    if (origin.width <= 0) return userAppMessageId;
    const key = String(userAppMessageId);
    const launchBubble = createMessageSendLaunchBubble(
      origin,
      text,
      `${workspace?.id ?? 'workspace'}:${agentId}:${instanceId}`,
      $condensed$ ? REQUEST_USER_MESSAGE_SURFACE_CLASS : undefined,
    );
    sendTransitions.add(key, { origin, launchBubble, followBottom: options.followBottom });
    return userAppMessageId;
  }

  function startPendingSendTransitions(): boolean {
    return sendTransitions.attemptMatches();
  }

  let pinnedPrompt = $state<PinnedPromptState | null>(null);
  let pinnedPromptOverlay: HTMLDivElement | undefined = $state();
  let pinnedPromptHeight = $state(0);

  // Onboarding context — reconstructed from workspace + agent session data.
  // No external storage needed; all essential fields live on the workspace object.
  let onboardingContext = $state<{
    projectName: string;
    projectPath: string;
    branch: string;
    prompt: string;
    worktreePath?: string;
    baseRef?: string;
    repoPath?: string;
    specialistName?: string;
    specialistId?: string;
    setupScript?: string;
    skipWorktree?: boolean;
    plainFolder?: boolean;
  } | null>(null);

  function handleFocusSetupTerminal() {
    const setupTerminal = selectWorkspaceSetupTerminal.select(appStore.state, workspace.id);
    if (setupTerminal) {
      appStore.dispatch(
        openTab(workspace.id, {
          type: 'terminal',
          title: m.layout_tabTypes_terminal_title(),
          terminalId: setupTerminal.id,
          closable: true,
        }),
      );
    }
  }

  function handleRetryTranscriptHydration() {
    appStore.dispatch(refreshChatTranscriptRequested(String(workspace.id), agentId));
  }

  function handlePinnedPromptClick() {
    if (!scrollContainer || !pinnedPrompt) return;
    const source = scrollContainer.querySelector<HTMLElement>(
      `[data-pinned-prompt-id="${CSS.escape(pinnedPrompt.id)}"]`,
    );
    const turn = source?.closest<HTMLElement>('[data-conversation-turn]');
    setPinnedPrompt(null);
    if (turn) smoothScrollTo(turn, 'start');
  }

  // CRITICAL: Destruction flag to prevent async callbacks from accessing reactive state after destruction.
  // This prevents "N is not a function" errors when Svelte's reactive system tries to call
  // nullified internal functions. This MUST be set FIRST in onDestroy, before any other cleanup.
  // This is NOT reactive ($state) intentionally - we want to read it without triggering reactive tracking.
  let isComponentDestroyed = false;

  // Track container height for compact mode (line clamp 1 when short)
  // Use hysteresis to prevent flickering at the threshold boundary
  let containerHeight = $state(0);
  const COMPACT_HEIGHT_ENTER = 600; // Enter compact mode below this
  const COMPACT_HEIGHT_EXIT = 640; // Exit compact mode above this
  let isCompactMode = $state(false);

  // Width the scroll container reserves for its vertical scrollbar gutter.
  // The pinned-prompt overlay host subtracts it so the overlay lane occupies
  // the same horizontal box as the conversation column.
  let scrollbarGutterWidth = $state(0);
  /** Reported by the keyed utility card, which clears it when it unmounts. */
  let hasVisibleTranscriptUtility = $state(false);

  $effect(() => {
    if (containerHeight > 0) {
      if (!isCompactMode && containerHeight < COMPACT_HEIGHT_ENTER) {
        isCompactMode = true;
      } else if (isCompactMode && containerHeight > COMPACT_HEIGHT_EXIT) {
        isCompactMode = false;
      }
    }
  });

  const EMPTY_SUGGESTED_PROMPTS: SuggestedPrompt[] = [];

  // Hoist suggested prompts so keyboard handlers can reference them
  const suggestedPrompts = $derived.by((): SuggestedPrompt[] => {
    if ($agentIsRunning$ || pendingQuestionRecoveryLoading || activeMessages.length === 0) {
      return EMPTY_SUGGESTED_PROMPTS;
    }
    // Hide the moment the user submits a new prompt — before `agentIsRunning$`
    // flips true there is a window where the last assistant message (carrying
    // the prompts block) is still the last *assistant* message even though a
    // user message now trails it, or an optimistic pending user bubble is shown.
    const hasUserMessage = transcriptStructure.hasUserMessage;
    const showingPendingUserMessage =
      (!!pendingMessage && !hasUserMessage) || pendingConversationMessages.length > 0;
    const lastMessage = activeMessages[activeMessages.length - 1];
    if (lastMessage?.role === 'user' || showingPendingUserMessage) {
      return EMPTY_SUGGESTED_PROMPTS;
    }
    // A closing answer lifted above a later no-change note keeps its prompts.
    const liveTail = $condensed$ ? liveTimeline.at(-1) : undefined;
    const lastAssistantMessage =
      (liveTail?.kind === 'reply' && liveTail.surfacedFrom
        ? liveTail.messages.findLast((m) => m.role === 'assistant')
        : undefined) ??
      (transcriptStructure.lastAssistantMessageIndex >= 0
        ? activeMessages[transcriptStructure.lastAssistantMessageIndex]
        : undefined);
    if (!lastAssistantMessage || lastAssistantMessage.role !== 'assistant') {
      return EMPTY_SUGGESTED_PROMPTS;
    }
    // Suggested prompts stay hidden whenever the turn has pending Agent Q&A
    // questions — including while the wizard is Ignore-collapsed. Only
    // answering, dismissing, or a newer question set brings them back.
    if (pendingQuestions) {
      return EMPTY_SUGGESTED_PROMPTS;
    }
    const prompts = suggestedPromptsFromBlocks(
      lastAssistantMessage.contentBlocks ?? [],
      reasoningAsText,
    );
    return prompts.length === 0 ? EMPTY_SUGGESTED_PROMPTS : prompts;
  });

  // Composer autocomplete context (Contract §6.2): read lazily, only when a request fires.
  function readAutocompleteContext(): string {
    return buildAutocompleteContext(
      autocompleteTurnsFromMessages($agentMessages$),
      suggestedPrompts,
    );
  }

  // Agent Q&A: the daemon's pending marker is authoritative when present, so
  // its selected question-bearing assistant message stays pending across later
  // rows AND later automatic/user turns until cleared, dismissed, or
  // superseded. Transcript parsing remains the content source; legacy sessions
  // use the daemon's non-system tail rule, gated on the agent's own active
  // turn (NOT the broad running gate — an agent paused on delegated agents has
  // ended its turn and its questions must surface). Both live in
  // deriveWizardPendingQuestions so the regression suite exercises the real
  // production gate.
  const markedQuestionRecovery = $derived.by(() => {
    const markerId = $agentSession$?.metadata?.pendingQuestionsMessageId;
    if (!markerId) return null;
    void activeMessages;
    void activeHistoryMessages;
    void $pendingQuestionRecovery$;
    void $hydratedBlocks$;
    void $submissionDisplay$;
    return deriveMarkedQuestionRecoveryState(appStore.state, agentId);
  });
  const pendingQuestionRecoveryLoading = $derived(
    $transcriptHydration$ === 'settled' && markedQuestionRecovery?.loading === true,
  );
  $effect(() => {
    if ($agentSession$?.id !== agentId) return;
    const marker = classifyPendingQuestionMarker(
      $agentSession$?.metadata?.pendingQuestionsMessageId,
    );
    const tracked = $pendingQuestionRecovery$;
    if (marker.kind !== 'set') {
      if (tracked) appStore.dispatch(pendingQuestionRecoveryCleared(agentId));
      return;
    }
    if ($transcriptHydration$ === 'settled' && markedQuestionRecovery?.shouldRequest) {
      appStore.dispatch(pendingQuestionRecoveryRequested(agentId, marker.messageId));
    }
    if ($transcriptHydration$ === 'settled') {
      const marked =
        activeMessages.find((message) => message.id === marker.messageId) ??
        selectAgentMessageById.select(appStore.state, agentId, marker.messageId);
      for (const blockId of unrequestedOmittedResourceBlockIds(marked, $hydratedBlocks$)) {
        appStore.dispatch(messageBlockHydrationRequested(agentId, marked!.id, blockId));
      }
    }
  });

  const pendingQuestions = $derived.by(() => {
    const hasUserMessage = transcriptStructure.hasUserMessage;
    const showingPendingUserMessage =
      (!!pendingMessage && !hasUserMessage) || pendingConversationMessages.length > 0;
    // Reading $agentIsResponding$ keeps this $derived reactive to gate flips
    // that do not change the transcript; the dismissal marker read keeps it
    // reactive to metadata-only session updates (optimistic dismiss /
    // agent:updated); the queue read keeps it reactive to a tagged answer
    // entering/leaving the agent's queue; the shared helper re-reads all of
    // them from store state.
    void $agentIsResponding$;
    void $agentSession$?.metadata?.dismissedQuestionsMessageId;
    void $agentSession$?.metadata?.pendingQuestionsMessageId;
    void $pendingQuestionRecovery$;
    void $hydratedBlocks$;
    void $submissionDisplay$;
    void $queuedMessages$;
    return deriveWizardPendingQuestions(
      appStore.state,
      agentId,
      activeMessages,
      showingPendingUserMessage,
    );
  });

  // Register each question set with the root-owned persistence saga. The
  // reducer synchronously seeds the composer-input fallback; hydration may
  // replace it with a valid persisted value unless the user already changed
  // the draft/collapse state.
  $effect(() => {
    const pending = pendingQuestions;
    if (!pending) {
      if (wizardPersistenceRequest) {
        appStore.dispatch(
          questionWizardReleaseRequested(instanceId, wizardPersistenceRequest.requestId),
        );
        wizardPersistenceRequest = null;
      }
      return;
    }
    if (wizardPersistenceRequest?.messageId === pending.messageId) return;
    if (wizardPersistenceRequest) {
      appStore.dispatch(
        questionWizardReleaseRequested(instanceId, wizardPersistenceRequest.requestId),
      );
    }
    const requestId = crypto.randomUUID();
    const storageKey = wizardDraftKey(agentId, pending.messageId);
    wizardPersistenceRequest = { messageId: pending.messageId, requestId, storageKey };
    appStore.dispatch(
      questionWizardConsumed(
        instanceId,
        requestId,
        storageKey,
        pending.questions,
        {
          idx: 0,
          answers: pending.questions.map(() => ({ sel: [], text: '', skipped: false })),
        },
        // A rejected answer can bring back the same question after the user
        // starts another draft. Preserve that question's latched display state.
        untrack(() => questionWizardCollapsed),
      ),
    );
  });

  // The fallback is latched synchronously so newly arriving questions never
  // replace in-flight composer input while storage hydration is pending.
  let wizardCollapsedInitial: { messageId: string; collapsed: boolean } | null = null;
  const questionWizardCollapsed = $derived.by(() => {
    const id = pendingQuestions?.messageId ?? null;
    if (id === null) return false;
    if (wizardCollapsedInitial?.messageId !== id) {
      wizardCollapsedInitial = {
        messageId: id,
        collapsed: untrack(
          () =>
            !inlinePendingQuestionMessageId &&
            (inputValue.trim() !== '' || contextItems.length > 0),
        ),
      };
    }
    if ($questionUiConsumer$?.storageKey === wizardDraftKey(agentId, id)) {
      return $questionUiConsumer$.collapsed;
    }
    return wizardCollapsedInitial.collapsed;
  });

  // The consumer may still represent the immediately preceding question set
  // while the registration effect switches keys. Never hand that draft to a
  // new wizard: its answer count belongs to the old question shape.
  const questionWizardDraft = $derived.by(() => {
    const pending = pendingQuestions;
    const consumer = $questionUiConsumer$;
    return pending && consumer?.storageKey === wizardDraftKey(agentId, pending.messageId)
      ? consumer.draft
      : undefined;
  });

  /** Returns whether the change was sent; the readable follows on a later store tick. */
  function handleQuestionWizardCollapsed(collapsed: boolean): boolean {
    const pending = pendingQuestions;
    const consumer = selectQuestionUiConsumer.select(appStore.state, instanceId);
    if (!pending || !consumer || consumer.storageKey !== wizardDraftKey(agentId, pending.messageId))
      return false;
    appStore.dispatch(questionWizardCollapsedChanged(instanceId, consumer.requestId, collapsed));
    return true;
  }

  function handleQuestionWizardDraftChanged(draft: QuestionWizardDraft): void {
    const consumer = selectQuestionUiConsumer.select(appStore.state, instanceId);
    if (!consumer) return;
    appStore.dispatch(questionWizardDraftChanged(instanceId, consumer.requestId, draft));
  }

  function handleQuestionWizardResolved(): void {
    const consumer = selectQuestionUiConsumer.select(appStore.state, instanceId);
    if (!consumer) return;
    appStore.dispatch(questionWizardResolved(instanceId, consumer.requestId));
  }

  // Queue entries the user should see: user-authored ones only. Daemon-origin
  // entries (agent sends, event wakes, hook wakes, PR-monitor wakes,
  // `questions_dismissed`, `source: 'system'`, unknown types) stay hidden —
  // the list, its count, and the up-arrow edit path all use this filtered
  // view (display-only; the daemon queue and drain order are untouched).
  // Queue membership is daemon-authoritative. Persisted history can also belong
  // to a restored batch that has never reached the provider.
  // Agent secret requests (PROTOCOL §5.56), shown as composer-slot cards
  // only when the daemon advertises `secretRequests: 1`.
  const secretRequestsSupported = $derived($admittedPrincipal$?.capabilities.secretRequests === 1);
  const secretRequestTranscript = $derived(
    secretRequestsSupported
      ? deriveSecretRequestTranscript(hydrateMessagesContent(activeMessages, $hydratedBlocks$))
      : null,
  );
  const visibleQueuedMessages = $derived(
    $queuedMessages$
      .filter(isUserQueuedMessage)
      .filter((message) => !predictedDrainIds.has(message.id)),
  );
  const pendingAutomaticMessages = $derived(
    uniqueByKey(
      'ChatPanel.pendingAutomaticMessages',
      $queuedMessages$
        .filter(isAutomaticQueuedMessage)
        .filter((message) => !predictedDrainIds.has(message.id))
        .map((message): AgentMessage => ({
          id: `pending-event:${message.id}`,
          role: 'user',
          timestamp: message.queuedAt,
          metadata: message.messageMetadata,
          contentBlocks: [{ type: 'text', text: message.content }],
        })),
      (message) => message.id,
    ),
  );
  const automaticEventsNeedAttention = $derived(
    pendingAutomaticMessages.some(hasAutomaticMessageFailure),
  );

  const visibleQueueRows = $derived(
    $submissionDisplay$.queue.filter(
      (row) =>
        !row.confirmedId || visibleQueuedMessages.some((message) => message.id === row.confirmedId),
    ),
  );

  // Queue-surface attribution (multiplayer w2): on only once the workspace
  // has more than one member. Entries carry their own `author` projection;
  // the transcript's projections are the fallback for daemons that stamp
  // `fromPrincipalId` only.
  const queuedMessageAuthors = $derived(
    getQueueSurfaceAuthors(workspace?.memberCount, transcriptStructure.userMessages),
  );
  // The viewer's own rows carry no author identity (transcript and queue).
  const presenceOwnPrincipalId$ = selectPresenceOwnPrincipalId();
  const isHostOwner$ = selectCanAdministerHost();
  // The sender row the daemon will give the viewer's own sends here, shown on
  // pending conversation rows so it does not pop in when the row is confirmed.
  const hostRole$ = selectHostRole();
  const ownPendingSender = $derived(
    predictOwnSenderAttribution({
      hostRole: $hostRole$,
      principal: $admittedPrincipal$?.principal,
      workspace,
    }),
  );
  const pendingConversationIds = $derived(
    new Set($submissionDisplay$.conversation.map((submission) => submission.id)),
  );

  // Queue visibility around the wizard: hidden while the wizard is expanded,
  // shown while Ignore-collapsed. Derivation shared with the regression suite.
  const queuedMessagesVisibility = $derived(
    deriveQueuedMessagesVisibility({
      queueLength: visibleQueueRows.length,
      hasPendingQuestions: !!pendingQuestions,
      questionWizardCollapsed,
    }),
  );
  const transcriptBottomInsetClass = $derived(
    chatTranscriptBottomInsetClass({
      isChiefWorkspace,
      isCompactMode,
      // The queue now lives in the composer, so the transcript always owns its
      // normal trailing inset.
      showQueue: false,
    }),
  );

  // Dismiss = persistent, unlike Ignore: the mutation middleware stamps
  // `dismissedQuestionsMessageId` into session metadata optimistically (the
  // wizard-gate reads it, so the wizard hides immediately) and forwards
  // `agent.dismissQuestions` — the daemon persists the marker (survives
  // reload) and clears the pending question set, so the sticky wizard stays
  // hidden across later turns. On failure the middleware rolls
  // the metadata back, so the wizard re-surfaces, and surfaces the error toast.
  // Returns the dispatch promise so the wizard clears its stored draft only
  // after the dismissal is confirmed (a failure keeps the draft).
  async function handleQuestionWizardDismiss(): Promise<void> {
    if (!workspace || !pendingQuestions) return;
    await appStore.dispatch(
      agentSessionDismissQuestionsRequested(agentId, workspace.id, pendingQuestions.messageId),
    );
  }

  // Completing the wizard flattens all answers into ONE user
  // message of `Q:`/`A:` pairs sent through the ordinary send path, tagged
  // with `messageMetadata { type: "question_answers",
  // answeredQuestionsMessageId }` (wire contract). That structured tag — not
  // the text — resolves the pending set, so the wizard unmounts and the
  // composer restores; an untagged user message leaves the Q&A pending.
  function handleQuestionWizardComplete(answers: QuestionAnswer[]): boolean {
    if (!workspace || !isActive || !pendingQuestions) return false;
    logger.info('Question wizard completed', { answerCount: answers.length });
    if (
      !submitChatMessage(appStore, agentId, {
        wsId: workspace.id,
        ...buildAnswerSubmission(answers, pendingQuestions.messageId),
        agentName,
        agentModel,
        isInitialWorkspaceAgent,
      })
    )
      return false;
    void performLocalSendCleanup({ followBottom: true });
    return true;
  }

  const EMPTY_PENDING_PROPOSAL_REFS: PendingProposalRef[] = [];
  let prevOpenPendingProposalRefs: PendingProposalRef[] = EMPTY_PENDING_PROPOSAL_REFS;
  function stabilizePendingProposalRefs(next: PendingProposalRef[]): PendingProposalRef[] {
    if (next.length === 0) {
      prevOpenPendingProposalRefs = EMPTY_PENDING_PROPOSAL_REFS;
      return EMPTY_PENDING_PROPOSAL_REFS;
    }
    if (
      next.length === prevOpenPendingProposalRefs.length &&
      next.every(
        (ref, index) =>
          ref.messageId === prevOpenPendingProposalRefs[index].messageId &&
          ref.proposalId === prevOpenPendingProposalRefs[index].proposalId,
      )
    ) {
      return prevOpenPendingProposalRefs;
    }
    prevOpenPendingProposalRefs = next;
    return next;
  }

  const pendingProposalRefs = $derived(
    classifyPendingProposalRefs($agentSession$?.metadata?.pendingProposals),
  );
  // The refs still awaiting the user under the card's own rule: a ref whose
  // id already has an applied/dismissed outcome (local lifecycle or daemon
  // `proposalResolutions`) renders as settled, so the pill must ignore it.
  const openPendingProposalRefs = $derived.by(() => {
    if (pendingProposalRefs.length === 0) return EMPTY_PENDING_PROPOSAL_REFS;
    void activeMessages;
    void activeHistoryMessages;
    void $pendingProposalRecovery$;
    void $hydratedBlocks$;
    return stabilizePendingProposalRefs(
      effectivelyPendingProposalRefs(
        agentId,
        pendingProposalRefs,
        {
          lifecycle: $proposalLifecycleMap$ ?? {},
          resolutions: $agentSession$?.metadata?.proposalResolutions,
        },
        pendingProposalLocalIdResolver(appStore.state, agentId),
      ),
    );
  });

  // Targeted recovery for refs whose carrying message is not hydrated
  // (mirrors the marked-question recovery): request each missing messageId
  // once the transcript settles; prune cache entries for refs that left the
  // metadata so resolved proposals do not pin stale recoveries.
  const pendingProposalRecoveryRequests = $derived.by(() => {
    if (pendingProposalRefs.length === 0) return [];
    void activeMessages;
    void activeHistoryMessages;
    void $agentSession$?.metadata?.pendingProposals;
    void $pendingProposalRecovery$;
    void $proposalLifecycleMap$;
    return derivePendingProposalRecoveryState(appStore.state, agentId);
  });
  $effect(() => {
    if ($agentSession$?.id !== agentId) return;
    // Prune against the raw refs: a recovered body is what lets a settled
    // ref resolve its card-keyed lifecycle, so dropping it would reopen it.
    const tracked = $pendingProposalRecovery$;
    const keep = [...new Set(pendingProposalRefs.map((ref) => ref.messageId))];
    if (tracked && Object.keys(tracked).some((messageId) => !keep.includes(messageId))) {
      appStore.dispatch(pendingProposalRecoveryPruned(agentId, keep));
    }
    if ($transcriptHydration$ === 'settled') {
      for (const messageId of keep) {
        const carrying =
          activeMessages.find((message) => message.id === messageId) ??
          selectAgentMessageById.select(appStore.state, agentId, messageId);
        for (const blockId of unrequestedOmittedResourceBlockIds(carrying, $hydratedBlocks$)) {
          appStore.dispatch(messageBlockHydrationRequested(agentId, carrying!.id, blockId));
        }
      }
    }
    if (pendingProposalRecoveryRequests.length === 0 || $transcriptHydration$ !== 'settled') return;
    for (const request of pendingProposalRecoveryRequests) {
      if (request.shouldRequest) {
        appStore.dispatch(pendingProposalRecoveryRequested(agentId, request.messageId));
      }
    }
  });

  // Apply→resolve bridge. Applies key lifecycle under
  // `getProposalId(proposal)` — which can differ from the daemon's metadata
  // ref key. Inline proposal hosts capture the ref→local identity while they
  // are rendered. Any still-pending metadata ref
  // whose lifecycle shows 'applied' under either identity gets ONE
  // resolve(applied) (daemon resolution is idempotent; first outcome wins).
  $effect(() => {
    const wsId = workspace?.id;
    if (!wsId || $agentSession$?.id !== agentId) return;
    reconcileAppliedProposals({
      agentId,
      workspaceId: wsId,
      refs: pendingProposalRefs,
      lifecycle: $proposalLifecycleMap$ ?? {},
    });
  });

  // Search state
  let showSearch = $state(false);
  interface ActiveSelectionQuote {
    text: string;
    rawText: string;
    comment: string;
    ranges: Range[];
    anchorRect: SelectionAnchorRect;
    bounds: QuotePopoverBounds;
    messageIds: string[];
    occurrenceIndex: number;
  }
  let activeSelectionQuote = $state<ActiveSelectionQuote | null>(null);
  let selectionQuotePopoverRef = $state<ChatSelectionQuotePopover | null>(null);
  let isPointerSelectingTranscript = false;
  const pauseAutoFollow = $derived(showSearch || activeSelectionQuote !== null);
  let searchQuery = $state('');
  // Debounced copy of searchQuery — drives the expensive match derivation so
  // intermediate keystrokes don't trigger a full rewalk + turn re-render cascade.
  let debouncedSearchQuery = $state('');
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  type PendingSearchWork = { bindingKey: string };
  let pendingSearchWork: PendingSearchWork | null = null;
  const SEARCH_DEBOUNCE_MS = 150;
  // Number of match-neighbors (before + after the current index) to force-render
  // via LazyTurn in addition to the current match's turn. Keeps initial search
  // responsive even when a query matches hundreds of turns.
  const SEARCH_NEIGHBOR_COUNT = 1;
  let searchInputRef: HTMLInputElement | null = $state(null);
  let panelElement: HTMLElement | null = $state(null);
  let currentSearchIndex = $state(0);
  let searchOpenedDisclosures: Array<{ messageId: string; disclosureId: string; key?: string }> =
    [];
  const searchOpenedResponses = new Set<ChatSectionDisclosurePath>();
  let searchHighlightRequest = 0;

  // Tracks DOM focus within the panel wrapper. Combined with the `isPanelFocused`
  // prop (from the panel-system parent) so keyboard shortcuts that are scoped to a
  // single chat — like the suggested-prompts shortcut — only fire for the focused
  // chat when multiple chats are visible at once (split view, or Chief of Staff
  // open alongside a workspace agent panel). Updated by focusin/focusout handlers
  // on the panel wrapper plus an initial sync below.
  let isInternallyFocused = $state(false);
  const isChatFocused = $derived(isPanelFocused || isInternallyFocused);

  // Panel-wide OS-file drop target: dropping files anywhere over the chat panel
  // attaches them via SimpleRichInput's pipeline (which renders with
  // externalDropTarget so its own drag handlers/overlay stay off in this
  // context). Gated on isFileDragEvent inside the helper, so text/content and
  // tab drags are unaffected, and on input availability, so the overlay never
  // invites a drop that would be discarded (e.g. while the question wizard is
  // expanded and SimpleRichInput is unmounted).
  let isFileDragOverPanel = $state(false);
  const panelFileDrop = createFileDropTarget({
    onDragChange: (dragging) => (isFileDragOverPanel = dragging),
    onDrop: (drop) => void inputComponent?.handleDroppedFiles?.(drop),
    isEnabled: () => !!inputComponent,
  });

  // Clear stale drag state if the input unmounts mid-drag (wizard expands).
  $effect(() => {
    if (!inputComponent) panelFileDrop.reset();
  });

  // The panel header (agent name row) is part of the drop target too: while
  // this chat is the active tab and the input can accept files, register the
  // same pipeline with the surrounding panel-system Panel (context is null
  // outside a panel, e.g. the Chief of Staff sidebar). Header drags drive the
  // same overlay via isFileDragOverHeader.
  const panelFileDropContext = getPanelFileDropContext();
  let isFileDragOverHeader = $state(false);
  $effect(() => {
    if (!panelFileDropContext || !isActive || !inputComponent) return;
    const handler = {
      onDrop: (drop: DropSplit) => void inputComponent?.handleDroppedFiles?.(drop),
      onDragChange: (dragging: boolean) => (isFileDragOverHeader = dragging),
    };
    panelFileDropContext.register(handler);
    return () => {
      panelFileDropContext.unregister(handler);
      isFileDragOverHeader = false;
    };
  });

  $effect(() => {
    if (!panelElement || typeof document === 'undefined') return;
    isInternallyFocused = panelElement.contains(document.activeElement);
  });

  // Build a search catalog that matches what's actually rendered in the DOM.
  // The rendered text for a message is the result of two transforms applied by
  // MessageContent.svelte:
  //
  //   1. groupContentBlocks() splits text blocks on `<group:Name>` / `</group>`
  //      and `<think>` / `</think>` tags, consuming the tag markup and moving
  //      think content into separate `'thinking'` blocks.
  //   2. parseSuggestedPrompts(text).cleanedContent strips the
  //      `<!-- suggested-prompts … -->` comment block from each text block
  //      before markdown rendering.
  //
  // Mirroring those exact transforms (instead of re-encoding them as a regex)
  // keeps the search index in lockstep with the renderer automatically.
  //
  // Additionally, completed content groups are indexed with disclosure paths.
  // Search can temporarily reveal the exact group that owns a match, then
  // restore only the disclosure state that search changed.
  //   - Event-notification user messages are rendered as an EventWakeupBanner
  //     summary (+ optional AgentCards) instead of a ChatMessage, so the raw
  //     text never reaches the DOM.
  //
  // Skipping both categories here prevents unreachable "ghost" matches.
  // Derive all individual match positions: { messageId, matchIndex (within message), turnKey }
  // turnKey ties each match back to its enclosing conversation turn so that the
  // current-match turn (and its neighbors) can be force-rendered through the
  // LazyTurn virtualization while searching.
  // Everything search needs to prepare blocks exactly like the rendered rows.
  const chatSearchOptions: ChatSearchOptions = $derived({
    // Condensed responses retain the raw paths of each original source message and
    // own their work summary, so neither tool-run grouping nor the per-message fold apply.
    collapseToolRuns: $collapseToolRuns$ && !$condensed$,
    workspaceId: workspace?.id ? String(workspace.id) : undefined,
    reasoningAsText,
  });
  const EMPTY_SEARCH_MATCHES: ReturnType<typeof findChatSearchMatches> = [];
  const allSearchMatches = $derived.by(() => {
    if (!debouncedSearchQuery.trim()) return EMPTY_SEARCH_MATCHES;
    return findChatSearchMatches(
      activeMessages,
      debouncedSearchQuery,
      messageIdToTurnKey,
      workspace?.ownerPrincipalId,
      chatSearchOptions,
    );
  });
  // Derive the match count from allSearchMatches
  const searchMatchCount = $derived(allSearchMatches.length);

  // Small set of turnKeys that must stay force-rendered while search is active:
  // just the current match's turn plus SEARCH_NEIGHBOR_COUNT neighbors on each
  // side (with wraparound). This caps the number of LazyTurn re-renders per
  // navigation step to a constant instead of "every turn containing a match".
  const visibleSearchTurnKeys = $derived.by(() => {
    const set = new Set<string>();
    const matches = allSearchMatches;
    if (matches.length === 0) return set;
    const total = matches.length;
    for (let offset = -SEARCH_NEIGHBOR_COUNT; offset <= SEARCH_NEIGHBOR_COUNT; offset++) {
      let idx = (currentSearchIndex + offset) % total;
      if (idx < 0) idx += total;
      set.add(matches[idx].turnKey);
    }
    return set;
  });

  // Navigate to a search match (wraps around at boundaries)
  function scrollToSearchMatch(index: number) {
    if (allSearchMatches.length === 0) return;
    // Navigating to an earlier match means the user no longer wants the
    // viewport pinned to the bottom; drop follow so incoming streaming content
    // doesn't yank them away from the highlighted match.
    shouldFollowBottom = false;
    // Wrap around: going past the end cycles to the beginning, and vice versa
    let wrappedIndex = index % allSearchMatches.length;
    if (wrappedIndex < 0) wrappedIndex += allSearchMatches.length;
    currentSearchIndex = wrappedIndex;
    triggerHighlight();
  }

  // Resolve the current catalog path to the renderer's canonical identity before
  // scrolling. Admission still happens through the shared per-frame budget.
  async function materializeSearchRow(
    messageId: string,
    path: string,
    current: () => boolean,
    query?: string,
    occurrence = 0,
  ) {
    const lease = {};
    let pinned: string | undefined;
    let afterRead = operationalPanel.refreshGeometry();
    try {
      for (let attempt = 0; attempt < 40 && current() && !isComponentDestroyed; attempt++) {
        const targetKey =
          query === undefined
            ? operationalPanel.resolveTarget(messageId, path)
            : operationalPanel.resolveMatch(messageId, path, query, occurrence)?.key;
        // A live preview's child scope does not exist until its parent group is
        // admitted. Reveal that canonical parent without opening its disclosure,
        // then transfer the same lease to the actual child on the next read.
        const parentPath = path.includes(':c:') ? path.split(':c:')[0] : undefined;
        const key =
          targetKey ??
          (parentPath ? operationalPanel.resolveTarget(messageId, parentPath) : undefined);
        if (key) {
          if (pinned !== key) {
            if (pinned) operationalPanel.pin(pinned, false, lease);
            pinned = key;
            operationalPanel.pin(key, true, lease);
            afterRead = operationalPanel.refreshGeometry();
          }
          const location = operationalPanel.locate(key);
          if (location) {
            const { node, scrollRoot, top, observation } = location;
            if (
              targetKey &&
              node?.isConnected &&
              location.admitted &&
              observation?.visible &&
              observation.revision > afterRead
            )
              return node;
            const height =
              location.kind === 'group' ? operationalPanel.summaryHeight(key) : location.height;
            if (scrollRoot)
              scrollRoot.scrollTop = Math.max(0, top - (scrollRoot.clientHeight - height) / 2);
          }
        }
        // Disclosure growth can change the real scrollport without a scroll
        // event. Keep the lease until a fresh read proves the row is visible.
        afterRead = operationalPanel.refreshGeometry();
        if (!(await waitForActiveFrame())) return undefined;
        await tick();
      }
    } finally {
      if (pinned) operationalPanel.pin(pinned, false, lease);
    }
    return undefined;
  }

  async function restoreSearchDisclosures(
    container: HTMLElement | undefined,
    keepMessageId: string | undefined,
    keep: ReadonlySet<string>,
    current: () => boolean,
  ) {
    if (!current() || !container) return;
    const remaining: typeof searchOpenedDisclosures = [];
    for (const opened of [...searchOpenedDisclosures].reverse()) {
      if (
        opened.messageId === keepMessageId &&
        (opened.key
          ? [...keep].some(
              (id) =>
                searchDisclosureStateKey(keepMessageId, id, operationalPanel.resolveTarget) ===
                opened.key,
            )
          : keep.has(opened.disclosureId))
      ) {
        remaining.unshift(opened);
        continue;
      }
      const node = opened.key ? operationalPanel.locate(opened.key)?.node : undefined;
      const message = container.querySelector(
        `[data-message-id="${CSS.escape(opened.messageId)}"]`,
      );
      const disclosure = node
        ? node.querySelector('[data-chat-search-disclosure-id]')
        : querySearchDisclosure(message, opened.disclosureId);
      if (disclosure) requestSearchDisclosure(disclosure, false);
      else if (opened.key) {
        const saved = operationalPanel.state<{ expanded?: boolean; searchOwnsExpansion?: boolean }>(
          opened.key,
          () => ({}),
        );
        if (saved.searchOwnsExpansion) {
          saved.expanded = false;
          saved.searchOwnsExpansion = false;
        }
      }
      await tick();
      if (!current()) return;
    }
    searchOpenedDisclosures = remaining;
  }

  async function revealSearchMatch(
    match: ChatSearchMatch | undefined,
    container: HTMLElement | undefined,
    current = () => isActive && !isComponentDestroyed,
    query?: string,
  ) {
    if (!current()) return;
    const required = new Set(match?.disclosurePath ?? []);
    await restoreSearchDisclosures(container, match?.messageId, required, current);
    await restoreResponseSearchDisclosures(
      match ? messageIdToResponseKey.get(match.messageId) : undefined,
      current,
    );
    if (!current() || !match || !container) return;
    await revealResponseActivity(match.messageId, current, true);
    if (!current()) return;
    for (const id of match.disclosurePath) {
      // Automatic rows and the fold row sit outside the windowed rows and are always mounted.
      const row =
        id === AUTOMATIC_DISCLOSURE_ID || id === TURN_FOLD_DISCLOSURE_ID
          ? undefined
          : await materializeSearchRow(
              match.messageId,
              id.replace(/^(?:group|thinking):/, ''),
              current,
            );
      if (!current()) return;
      const message = container.querySelector(`[data-message-id="${CSS.escape(match.messageId)}"]`);
      const disclosure = querySearchDisclosure(row ?? message, id);
      if (!disclosure) continue;
      if (disclosure.getAttribute('data-chat-search-expanded') !== 'true') {
        requestSearchDisclosure(disclosure, true);
        if (
          !searchOpenedDisclosures.some(
            (opened) => opened.messageId === match.messageId && opened.disclosureId === id,
          )
        )
          searchOpenedDisclosures.push({
            messageId: match.messageId,
            disclosureId: id,
            key: searchDisclosureStateKey(match.messageId, id, operationalPanel.resolveTarget),
          });
        await tick();
        if (!current()) return;
      }
    }
    if (match.blockPath)
      await materializeSearchRow(
        match.messageId,
        match.blockPath,
        current,
        query,
        match.occurrenceInBlock,
      );
  }

  function responseActivityDisclosure(path: ChatSectionDisclosurePath): Element | undefined {
    return queryGroupDisclosure(panelElement, path);
  }

  async function restoreResponseSearchDisclosures(
    keep: MessageResponseDisclosurePaths | undefined,
    current: () => boolean,
  ) {
    for (const path of searchOpenedResponses) {
      if (path === keep?.activity || path === keep?.events || path === keep?.history || !current())
        continue;
      const disclosure = responseActivityDisclosure(path);
      if (disclosure) requestSearchDisclosure(disclosure, false);
      else {
        const saved = operationalPanel.state<{ expanded?: boolean; searchOwnsExpansion?: boolean }>(
          path,
          () => ({}),
        );
        if (saved.searchOwnsExpansion) {
          saved.expanded = false;
          saved.searchOwnsExpansion = false;
        }
      }
      searchOpenedResponses.delete(path);
      await tick();
    }
  }

  async function revealResponseActivity(
    messageId: string,
    current: () => boolean,
    searchOwned = false,
  ) {
    if (!$condensed$ || !current()) return;
    const message = daemonCondensedActive
      ? selectAgentMessageById.select(appStore.state, agentId, messageId)
      : [...$agentHistoryMessages$, ...$agentMessages$].find(
          (candidate) => candidate.id === messageId,
        );
    const keys = messageIdToResponseKey.get(messageId);
    if (!message || !keys) return;
    for (const path of [
      keys.history,
      keys.events,
      message.role === 'assistant' || keys.events ? keys.activity : undefined,
    ]) {
      if (!path || !current()) continue;
      const disclosure = responseActivityDisclosure(path);
      if (disclosure?.getAttribute('data-chat-search-expanded') === 'false') {
        requestSearchDisclosure(disclosure, true);
        if (searchOwned) searchOpenedResponses.add(path);
        await tick();
      }
    }
  }

  // Trigger highlighting after LazyTurn materialization and disclosure reveal.
  async function triggerHighlight() {
    if (!isActive) return;
    const query = untrack(() => debouncedSearchQuery);
    const index = untrack(() => currentSearchIndex);
    const isShowing = untrack(() => showSearch);
    const matches = untrack(() => allSearchMatches);
    // The condensed view renders reply sources outside the scroll viewport's rows.
    const container = untrack(() => ($condensed$ ? (panelElement ?? undefined) : scrollContainer));
    // Clearing highlights restores search-owned disclosures without taking the
    // viewport from an unrelated navigation or disabling follow-bottom.
    const getContainer =
      isShowing && query.trim() && matches[index] ? beginScrollNavigation() : undefined;
    const request = ++searchHighlightRequest;
    const binding = searchBindingKey();
    const current = () =>
      isActive &&
      !isComponentDestroyed &&
      binding === searchBindingKey() &&
      request === searchHighlightRequest &&
      (!getContainer || !!getContainer());
    await tick();
    if (!current()) return;
    await revealSearchMatch(isShowing ? matches[index] : undefined, container, current, query);
    if (!current()) return;
    await tick();
    if (!current() || !(await waitForActiveFrame()) || !current()) return;
    doHighlightSearchMatches(
      query,
      index,
      matches,
      isShowing,
      container,
      getContainer ? () => (current() ? getContainer() : null) : undefined,
    );
  }

  // Use CSS Custom Highlight API for search highlighting
  // This is a browser-native way to highlight text without modifying the DOM
  // which avoids issues with Svelte/React re-rendering and wiping out our changes
  function doHighlightSearchMatches(
    query: string,
    currentIndex: number,
    matches: ChatSearchMatch[],
    isShowing: boolean,
    container: HTMLElement | undefined,
    getContainer?: () => HTMLElement | null,
  ) {
    // Clear existing highlights
    CSS.highlights?.delete('search-results');
    CSS.highlights?.delete('current-search-result');

    if (!isShowing || !query.trim() || matches.length === 0 || !container) {
      return;
    }

    // Check if CSS Custom Highlight API is supported
    if (!CSS.highlights) {
      console.warn('[ChatPanel Search] CSS Custom Highlight API not supported');
      return;
    }

    const lowerQuery = query.trim().toLowerCase();
    const allRanges: Range[] = [];
    let currentRange: Range | null = null;

    // Index materialized messages once. Only the active match's search-owned
    // disclosure ancestors need to be present.
    const messageElById = new Map<string, Element>();
    for (const el of container.querySelectorAll('[data-message-id]')) {
      const id = (el as HTMLElement).dataset.messageId;
      if (id && !messageElById.has(id)) messageElById.set(id, el);
    }

    const matchesByBlock = new Map<
      string,
      Array<{ match: ChatSearchMatch; globalIndex: number; rowKey?: string }>
    >();
    matches.forEach((match, globalIndex) => {
      const target = operationalPanel.resolveMatch(
        match.messageId,
        match.blockPath,
        query,
        match.occurrenceInBlock,
      );
      const key = target?.key ?? `${match.messageId}\u0000${match.blockPath}`;
      const group = matchesByBlock.get(key) ?? [];
      group.push({
        match: target ? { ...match, occurrenceInBlock: target.occurrenceInRow } : match,
        globalIndex,
        rowKey: target?.key,
      });
      matchesByBlock.set(key, group);
    });

    for (const blockMatches of matchesByBlock.values()) {
      const first = blockMatches[0].match;
      const messageEl = messageElById.get(first.messageId);
      if (!messageEl) continue;
      const selector = `[data-chat-search-block-path="${CSS.escape(first.blockPath)}"]`;
      const rowKey = blockMatches[0].rowKey;
      const owner = rowKey ? operationalPanel.locate(rowKey)?.node : messageEl;
      const blockEl = first.blockPath
        ? owner?.matches(selector)
          ? owner
          : owner?.querySelector(selector)
        : owner;
      if (!blockEl) continue;

      const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
          const parent = (n as Text).parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName;
          // eslint-disable-next-line intent/no-hand-written-typing-check -- text-search walk skips form-control text; not a typing check.
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT') {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const textNodes: Text[] = [];
      const nodeStarts: number[] = [];
      const parts: string[] = [];
      let cursor = 0;
      let node: Text | null;
      while ((node = walker.nextNode() as Text | null)) {
        const text = node.textContent ?? '';
        textNodes.push(node);
        nodeStarts.push(cursor);
        parts.push(text);
        cursor += text.length;
      }

      if (cursor === 0) continue;

      const fullText = parts.join('');
      const lowerFullText = fullText.toLowerCase();
      const maxOccurrence = Math.max(...blockMatches.map(({ match }) => match.occurrenceInBlock));
      const rangesByOccurrence: Range[] = [];
      let searchPos = 0;
      while (rangesByOccurrence.length <= maxOccurrence) {
        const hit = lowerFullText.indexOf(lowerQuery, searchPos);
        if (hit === -1) break;
        const hitEnd = hit + lowerQuery.length;
        const range = createRangeForSpan(textNodes, nodeStarts, hit, hitEnd);
        if (range) rangesByOccurrence.push(range);
        searchPos = hitEnd;
      }

      for (const { match, globalIndex } of blockMatches) {
        const range = rangesByOccurrence[match.occurrenceInBlock];
        if (!range) continue;
        if (globalIndex === currentIndex) currentRange = range;
        else allRanges.push(range);
      }
    }

    // Create highlights
    if (allRanges.length > 0) {
      const searchHighlight = new Highlight(...allRanges);
      CSS.highlights.set('search-results', searchHighlight);
    }

    if (currentRange && getContainer?.()) {
      const currentSearchHighlight = new Highlight(currentRange);
      CSS.highlights.set('current-search-result', currentSearchHighlight);

      // Scroll to the current match
      const rect = currentRange.getBoundingClientRect();
      const scrollRoot = getContainer();
      if (!scrollRoot) return;
      const containerRect = scrollRoot.getBoundingClientRect();
      const elementOffsetTop = rect.top - containerRect.top + scrollRoot.scrollTop;
      const targetScrollTop = elementOffsetTop - containerRect.height / 2 + rect.height / 2;

      smoothScrollToPosition(Math.max(0, targetScrollTop), undefined, getContainer);
    }
  }

  // Flush any pending debounce so the next operation (Enter / Escape) sees
  // the latest typed query immediately.
  function flushSearchDebounce() {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    pendingSearchWork = null;
    if (debouncedSearchQuery !== searchQuery) {
      debouncedSearchQuery = searchQuery;
    }
  }

  // Close the search UI and fully reset search state. All close paths (Esc,
  // X button) must route through here so a stale `debouncedSearchQuery` or
  // pending debounce timer can't leave `allSearchMatches` populated — which
  // would otherwise show a stale match count and keep `LazyTurn` neighbors
  // force-visible the next time the search panel reopens.
  function closeSearch() {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    pendingSearchWork = null;
    showSearch = false;
    searchQuery = '';
    debouncedSearchQuery = '';
    triggerHighlight();
  }

  function navigateToPreviousSearchMatch() {
    // Pressing Enter before the debounce fires should navigate immediately
    // using the latest typed query, not the stale debounced one.
    flushSearchDebounce();
    scrollToSearchMatch(currentSearchIndex - 1);
  }

  function navigateToNextSearchMatch() {
    // Pressing Enter before the debounce fires should navigate immediately
    // using the latest typed query, not the stale debounced one.
    flushSearchDebounce();
    scrollToSearchMatch(currentSearchIndex + 1);
  }

  // Handle search input changes — debounce the expensive match derivation so
  // intermediate keystrokes don't trigger a full rewalk + LazyTurn re-render
  // cascade. An empty query flushes immediately to clear highlights.
  function searchBindingKey(): string {
    return `${workspace?.id ?? ''}\u0000${agentId ?? ''}`;
  }

  function armPendingSearch(work: PendingSearchWork) {
    if (searchDebounceTimer !== null) return;
    const timer = setTimeout(() => {
      if (searchDebounceTimer !== timer) return;
      searchDebounceTimer = null;
      if (
        isComponentDestroyed ||
        !isActive ||
        !showSearch ||
        pendingSearchWork !== work ||
        work.bindingKey !== searchBindingKey()
      ) {
        return;
      }
      pendingSearchWork = null;
      if (debouncedSearchQuery === searchQuery) return;
      debouncedSearchQuery = searchQuery;
      triggerHighlight();
    }, SEARCH_DEBOUNCE_MS);
    searchDebounceTimer = timer;
  }

  function handleSearchInput() {
    if (!isActive) return;
    currentSearchIndex = 0;
    if (debouncedSearchQuery !== searchQuery) searchHighlightRequest += 1;
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    pendingSearchWork = null;
    if (!searchQuery.trim()) {
      debouncedSearchQuery = '';
      triggerHighlight();
      return;
    }
    if (debouncedSearchQuery === searchQuery) return;
    const work = { bindingKey: searchBindingKey() };
    pendingSearchWork = work;
    armPendingSearch(work);
  }

  function openSearchFromSelection() {
    if (!isActive) return;
    const quoteFallback = untrack(() => activeSelectionQuote)?.rawText;
    const selectedText =
      getSelectedTextWithinSurface(panelElement) ??
      (quoteFallback ? normalizeSelectedText(quoteFallback) : null);

    if (selectedText) {
      if (searchDebounceTimer !== null) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
      }
      pendingSearchWork = null;
      searchQuery = selectedText;
      debouncedSearchQuery = selectedText;
      currentSearchIndex = 0;
    }

    showSearch = true;
    tick().then(() => {
      if (!isActive) return;
      searchInputRef?.focus();
      searchInputRef?.select();
      if (selectedText) triggerHighlight();
    });
  }

  // svelte-ignore state_referenced_locally -- identity snapshot is refreshed by the effect below.
  let lastSearchBindingKey = searchBindingKey();
  $effect(() => {
    const bindingKey = searchBindingKey();
    if (bindingKey !== lastSearchBindingKey) {
      lastSearchBindingKey = bindingKey;
      searchHighlightRequest += 1;
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
      pendingSearchWork = null;
      return;
    }
    if (!isActive) {
      searchHighlightRequest += 1;
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
      return;
    }
    const work = pendingSearchWork;
    if (!work) return;
    if (!showSearch || searchQuery === debouncedSearchQuery || work.bindingKey !== bindingKey) {
      pendingSearchWork = null;
      return;
    }
    armPendingSearch(work);
  });

  // The composer and Context sidebar share one canonical attachment collection.
  const composerContext$ = selectComposerContextItems(workspaceIdStore, agentIdStore);
  let contextFiles = $state.raw<Record<string, File>>({});
  const contextItems = $derived(
    $composerContext$.map((item) => ({ ...item, file: contextFiles[item.id] })),
  );

  // Track readable emissions for rendering, but read Redux synchronously so consecutive
  // input edits and send/restore see changes before the next coalesced emission.
  function getContextItems(): ContextItem[] {
    void $composerContext$;
    return selectComposerContextItems
      .select(appStore.state, workspace?.id ?? '', agentId ?? '')
      .map((item) => ({ ...item, file: contextFiles[item.id] }));
  }

  function setContextItems(items: ContextItem[]) {
    contextFiles = Object.fromEntries(
      items.flatMap((item) => (item.file ? [[item.id, item.file]] : [])),
    );
    if (!workspace?.id || !agentId) return;
    appStore.dispatch(
      setComposerContextItems(
        workspace.id,
        agentId,
        items.map(({ file: _file, ...item }) => item),
      ),
    );
  }

  // Input value
  let inputValue = $state(
    untrack(() =>
      workspace?.id ? selectChatDraft.select(appStore.state, workspace.id, agentId) : '',
    ),
  );

  type PendingDraftWrite = { workspaceId: string; agentId: string; draft: string };
  let pendingDraftWrite: PendingDraftWrite | null = null;

  function flushPendingDraftWrite(): void {
    const pending = pendingDraftWrite;
    pendingDraftWrite = null;
    if (pending) {
      appStore.dispatch(setChatDraft(pending.workspaceId, pending.agentId, pending.draft));
    }
  }

  function commitDraftWrite(draft: string): void {
    const workspaceId = workspace?.id;
    if (!workspaceId || !agentId) return;
    pendingDraftWrite = null;
    appStore.dispatch(setChatDraft(workspaceId, agentId, draft));
  }

  function scheduleDraftWrite(draft: string): void {
    const workspaceId = workspace?.id;
    if (!workspaceId || !agentId) return;
    pendingDraftWrite = { workspaceId, agentId, draft };
  }

  // Presence typing (multiplayer w5): each user edit is a pulse for this
  // agent; an emptied composer ends the episode at once (the saga throttles
  // the wire sends and ends an idle episode on its own).
  function reportTypingActivity(value: string): void {
    if (!agentId) return;
    appStore.dispatch(value.trim() ? presenceTypingPulse(agentId) : presenceTypingStopped());
  }

  // svelte-ignore state_referenced_locally -- identity snapshot is refreshed by the effect below.
  let lastDraftBindingKey = `${workspace?.id ?? ''}\u0000${agentId ?? ''}`;
  $effect(() => {
    const bindingKey = `${workspace?.id ?? ''}\u0000${agentId ?? ''}`;
    if (bindingKey === lastDraftBindingKey) return;
    flushPendingDraftWrite();
    lastDraftBindingKey = bindingKey;
  });

  // Input history for up/down arrow navigation (like terminal)
  // Stores previously sent user prompts
  let inputHistory = $state<string[]>([]);
  // Current position in history (-1 means not navigating, at "new input" position)
  let historyIndex = $state(-1);
  // Saved input when user starts navigating history
  let savedInput = $state('');
  // Track if history has been initialized from messages
  let historyInitialized = $state(false);

  /**
   * Check if a message is automated (system-initiated, not user-typed).
   * Delegates to the pure helper in previous-user-message.ts: string
   * metadata.type (except the user-authored `question_answers` tag),
   * non-empty fromAgentId, or source === 'system' — plus the legacy
   * text-prefix fallback for messages that lost metadata.
   */
  function isAutomatedMessage(message: AgentMessage): boolean {
    return isAutomatedChatMessage(message);
  }

  // Initialize input history from existing chat messages
  // This runs once when messages are first loaded
  $effect(() => {
    if (historyInitialized) return;
    const messages = $agentMessages$;
    if (messages.length === 0) return;

    // Extract user messages and build history, excluding automated messages
    const userMessages = messages
      .filter((m) => m.role === 'user' && !isAutomatedMessage(m))
      .map((m) => getPresentedUserMessageText(m, workspace?.ownerPrincipalId).trim())
      .filter((text) => text.length > 0);

    if (userMessages.length > 0) {
      // Dedupe while preserving order (most recent last)
      const seen = new Set<string>();
      const deduped: string[] = [];
      for (const msg of userMessages) {
        if (!seen.has(msg)) {
          seen.add(msg);
          deduped.push(msg);
        }
      }
      inputHistory = deduped.slice(-100); // Keep last 100
      historyInitialized = true;
    }
  });

  // Draft restore/save lifecycle (gated restore + debounced save); see
  // chat-panel-draft.svelte.ts. While gateActive the composer rejects focus
  // and typing silently while the draft loads in the background. The Redux
  // transient-ui draft (initial inputValue + setChatDraft on value change)
  // stays alongside it as the synchronous same-process remount cache.
  const draftManager = createChatDraftManager({
    active: () => isActive,
    workspaceId: () => workspace?.id,
    agentId: () => agentId,
    inputValue: () => inputValue,
    setInputValue: (text) => (inputValue = text),
    contextItems: getContextItems,
    setContextItems,
    contextItemsAreScoped: true,
    applyEditorContent: (text) => inputComponent?.setContent?.(text),
    onSaveError: (err) => {
      logger.warn('[ChatPanel] Failed to save draft', { error: String(err) });
    },
  });
  const recordingDraft = $derived(draftManager.captureDraft());
  const recordingWarm = createChatRecordingWarm({
    capture: () => recordingDraft,
    active: () => isActive && isChatFocused && !pendingEvidenceSend,
    drafts: draftManager,
  });
  const recordingAttachmentIds = $derived(
    chatRecordingEvidence(recordingDraft)?.clips.flatMap((clip) =>
      clip.contextItemId ? [clip.contextItemId] : [],
    ) ?? [],
  );

  // The event travels only through the originating transcript's DOM ancestors.
  // Queue until this exact panel has completed its draft restore; never send.
  $effect(() => {
    const element = panelElement;
    if (!element) return;
    const receive = (event: Event) => {
      event.stopPropagation();
      const detail = (event as CustomEvent<InlineVisualDraftDetail>).detail;
      if (
        !detail ||
        detail.workspaceId !== workspace?.id ||
        detail.agentId !== agentId ||
        !isActive ||
        isRetiredSession ||
        $agentSession$?.id !== agentId ||
        !isInlineVisualSnapshot(detail.snapshot)
      )
        return;
      appStore.dispatch(
        inlineVisualDraftRequested({
          id: crypto.randomUUID(),
          ownerId: instanceId,
          workspaceId: detail.workspaceId,
          agentId: detail.agentId,
          snapshot: detail.snapshot,
        }),
      );
    };
    element.addEventListener(INLINE_VISUAL_DRAFT_EVENT, receive);
    return () => element.removeEventListener(INLINE_VISUAL_DRAFT_EVENT, receive);
  });

  $effect(() => {
    const pending = $inlineVisualDrafts$;
    if (
      !isActive ||
      !inputComponent ||
      draftManager.gateActive ||
      draftManager.restorePending ||
      isRetiredSession ||
      $agentSession$?.id !== agentId ||
      !workspace?.id
    )
      return;
    const targeted = pending.filter(
      (item) => item.workspaceId === workspace.id && item.agentId === agentId,
    );
    if (!targeted.length) return;
    untrack(() => {
      let text = inputValue;
      for (const item of targeted) {
        text = appendInlineVisualDraft(text, item.snapshot);
        appStore.dispatch(inlineVisualDraftConsumed(item.id));
      }
      // Preserve contextItems and let the existing draft manager persist them.
      inputValue = text;
      commitDraftWrite(text);
      void inputComponent?.setContent?.(text);
      void tick().then(() => inputComponent?.focus?.());
    });
  });

  $effect(() => {
    const captures = $pendingBrowserElementCaptures$;
    const workspaceId = workspace?.id;
    if (!workspaceId || !agentId || !isActive || captures.length === 0) return;

    const targeted = captures.filter((capture) => browserCaptureTargetsAgent(capture, agentId));
    if (targeted.length === 0) return;

    untrack(() => {
      const currentItems = getContextItems();
      const existingIds = new Set(currentItems.map((item) => item.id));
      const additions = targeted
        .flatMap(browserCaptureToContextItems)
        .filter((item) => !existingIds.has(item.id));
      if (additions.length > 0) setContextItems([...currentItems, ...additions]);
    });
    for (const capture of targeted) {
      appStore.dispatch(clearBrowserElementCapture(workspaceId, capture.id));
    }
    void tick().then(() => inputComponent?.focus?.());
  });

  // Annotated images wait for the draft restore, which would otherwise replace them.
  $effect(() => {
    const workspaceId = workspace?.id;
    const images = $pendingComposerImages$.filter((image) => image.agentId === agentId);
    if (
      !workspaceId ||
      !isActive ||
      images.length === 0 ||
      draftManager.gateActive ||
      draftManager.restorePending ||
      isRetiredSession
    )
      return;
    untrack(() => {
      const items = getContextItems();
      const added = admitImageItems(
        items,
        images.map((image) => ({
          id: image.id,
          type: 'file',
          label: image.name,
          path: image.name,
          imageData: image.data,
          imageMimeType: image.mimeType,
        })),
        isChiefWorkspace ? INLINE_IMAGE_MAX_BYTES : REFERENCE_IMAGE_MAX_BYTES,
      );
      if (added.length > 0) setContextItems([...items, ...added]);
      for (const image of images) appStore.dispatch(composerImageConsumed(workspaceId, image.id));
    });
    void tick().then(() => inputComponent?.focus?.());
  });

  // Reference to QueuedMessageList for programmatic editing via Up arrow
  let queuedMessageListRef: QueuedMessageList | undefined = $state();

  // Derive current main panel context from workspace state
  // This shows what's currently open in the main panel (file, note, diff, etc.)
  type MainPanelContext = {
    type: 'file' | 'note' | 'spec';
    path?: string;
    title?: string;
    noteId?: string;
    kind?: 'file' | 'note' | 'spec' | 'diff';
  };

  const mainPanel = selectWorkspaceNavigationMainPanel(workspaceIdStore);
  let currentMainPanelContext = $derived.by((): MainPanelContext | null => {
    if (!workspace?.id) return null;

    if (!$mainPanel?.type || $mainPanel.type === 'empty') {
      return null;
    }

    // Handle file type
    if ($mainPanel.type === 'file' && $mainPanel.selectedFile) {
      return {
        type: 'file',
        path: $mainPanel.selectedFile,
        kind: 'file',
      };
    }

    // Handle notes type
    if ($mainPanel.type === 'notes' && $mainPanel.selectedNoteId) {
      const noteId = $mainPanel.selectedNoteId;
      const note = selectNoteById.select(appStore.state, workspace.id, noteId);
      const isSpec = noteId === 'spec';

      return {
        type: isSpec ? 'spec' : 'note',
        noteId,
        title: isSpec ? specDisplayTitle(note?.title) : note?.title || undefined,
        kind: isSpec ? 'spec' : 'note',
      };
    }

    // Handle diff types
    if ($mainPanel.type === 'file-tracking-diff' && $mainPanel.selectedFile) {
      return {
        type: 'file',
        path: $mainPanel.selectedFile,
        kind: 'diff',
      };
    }

    return null;
  });

  // Get panel layout manager for reading available panels (not agent tabs)
  const panelLayoutManager = $derived(workspace?.id ? getPanelLayoutManager(workspace.id) : null);
  let previousAvailablePanelContexts: PanelContextItem[] = [];

  function stabilizeAvailablePanelContexts(panels: PanelContextItem[]): PanelContextItem[] {
    if (deepEqual(previousAvailablePanelContexts, panels)) {
      return previousAvailablePanelContexts;
    }

    previousAvailablePanelContexts = panels;
    return panels;
  }

  // Derive available panel contexts from all open tabs (excluding agent tabs and this agent's tab)
  // Reading $allPanelLayoutTabs$ creates a reactive dependency on Redux panel-layout state,
  // so this derived recomputes whenever tabs are added, removed, or reordered.
  let availablePanelContexts = $derived.by((): PanelContextItem[] => {
    void $allPanelLayoutTabs$; // reactive dependency on panel layout tab changes
    if (!panelLayoutManager || !workspace?.id) return stabilizeAvailablePanelContexts([]);

    const panels: PanelContextItem[] = [];
    const panelIds = panelLayoutManager.getPanelIds();

    for (const panelId of panelIds) {
      const panel = panelLayoutManager.getPanel(panelId);
      if (!panel) continue;

      for (const tab of panel.tabs) {
        // Skip THIS agent's tab (the one this ChatPanel belongs to) - we don't need to include ourselves
        if (tab.type === 'agent' && tab.agentId === agentId) continue;
        // Skip tabs without useful content
        if (tab.type === 'terminal' || tab.type === 'code-review' || tab.type === 'local-changes')
          continue;
        if (tab.type === 'chat-changes') continue;

        // Check if this tab is the active tab in its panel
        const isActiveTab = panel.activeTabId === tab.id;

        // Create context item based on tab type
        let contextItem: PanelContextItem | null = null;

        if (tab.type === 'file' && tab.filePath) {
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: 'file',
            label: tab.title || tab.filePath.split('/').pop() || m.chat_shared_file_fallback(),
            filePath: tab.filePath,
            checked: false, // Default unchecked - user opts-in
            isActive: isActiveTab,
          };
        } else if (tab.type === 'note' && tab.noteId) {
          const isSpec = tab.noteId === 'spec';
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: isSpec ? 'spec' : 'note',
            label: isSpec
              ? specDisplayTitle(
                  selectNoteById.select(appStore.state, tab.workspaceId ?? workspace.id, tab.noteId)
                    ?.title ?? tab.title,
                )
              : tab.title || m.chat_shared_note_fallback(),
            noteId: tab.noteId,
            checked: false,
            isActive: isActiveTab,
          };
        } else if (tab.type === 'diff' && tab.diffPath) {
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: 'diff',
            label: tab.title || tab.diffPath.split('/').pop() || m.chat_shared_diff_fallback(),
            filePath: tab.diffPath,
            checked: false,
            isActive: isActiveTab,
          };
        } else if (tab.type === 'browser' && tab.browserUrl) {
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: 'browser',
            label: tab.title || m.chat_shared_browser_fallback(),
            browserUrl: tab.browserUrl,
            checked: false,
            isActive: isActiveTab,
          };
        } else if (
          tab.type === 'changes' ||
          tab.type === 'activity' ||
          tab.type === 'activity-changes'
        ) {
          // Include changes and activity tabs as generic context
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: 'diff', // Use 'diff' type for changes-related tabs
            label: tab.title || tab.type,
            checked: false,
            isActive: isActiveTab,
          };
        } else if (tab.type === 'agent' && tab.agentId) {
          // Include other agent tabs as context
          contextItem = {
            id: tab.id,
            panelId,
            tabId: tab.id,
            type: 'agent',
            label: tab.title || m.chat_shared_agentName_fallback(),
            agentId: tab.agentId,
            checked: false,
            isActive: isActiveTab,
          };
        }

        if (contextItem) {
          panels.push(contextItem);
        }
      }
    }

    // Sort panels: active tabs first, then alphabetically by label
    const sortedPanels = panels.sort((a, b) => {
      if (a.isActive && !b.isActive) return -1;
      if (!a.isActive && b.isActive) return 1;
      return a.label.localeCompare(b.label);
    });

    return stabilizeAvailablePanelContexts(sortedPanels);
  });

  // Update the multi-panel context store when available panels change
  // Use untrack to prevent infinite loop - we only care about the value, not reactivity of the update
  $effect(() => {
    const workspaceId = workspace?.id ?? null;
    if (!workspaceId || !isActive) return;

    flushPendingSelectionWrites();
    const panels = availablePanelContexts;
    untrack(() => {
      appStore.dispatch(setMultiPanelWorkspace(workspaceId));
      appStore.dispatch(updateMultiPanels(panels));
    });
  });

  // Sync selection context from editors to multi-panel context Redux store
  // Listen for the custom 'editor:selection-change' event dispatched by CodeEditor and TipTap
  // Editors dispatch 'editor:selection-change' custom events which we sync to Redux
  type PendingSelectionWrite =
    | {
        kind: 'set';
        key: string;
        selection: Omit<Parameters<typeof setMultiPanelSelection>[0], never>;
      }
    | { kind: 'clear'; key: string; panelId: string; tabId: string };
  let pendingSelectionWrites = new Map<string, PendingSelectionWrite>();
  let pendingSelectionFrame: number | null = null;

  function flushPendingSelectionWrites(): void {
    if (pendingSelectionFrame !== null) {
      cancelAnimationFrame(pendingSelectionFrame);
      pendingSelectionFrame = null;
    }
    const pending = pendingSelectionWrites;
    pendingSelectionWrites = new Map();
    for (const update of pending.values()) {
      if (update.kind === 'set') {
        appStore.dispatch(setMultiPanelSelection(update.selection));
      } else {
        appStore.dispatch(clearMultiPanelSelection(update.panelId, update.tabId));
      }
    }
  }

  function scheduleSelectionWrite(update: PendingSelectionWrite): void {
    pendingSelectionWrites.set(update.key, update);
    if (pendingSelectionFrame !== null) return;
    pendingSelectionFrame = requestAnimationFrame(() => {
      pendingSelectionFrame = null;
      flushPendingSelectionWrites();
    });
  }

  $effect(() => {
    if (isActive) return;
    flushPendingDraftWrite();
    flushPendingSelectionWrites();
  });

  $effect(() => {
    if (!isActive) return;
    const handleSelectionChange = (
      event: CustomEvent<{ text: string; file?: string; language?: string; source: string }>,
    ) => {
      const { text, file, language } = event.detail;
      // We use a synthetic panelId based on the file path since the legacy store
      // doesn't track panel info - this ensures selections show up in the picker
      const panelId = file || 'unknown';
      const tabId = file || 'selection';
      const key = `${panelId}\u0000${tabId}`;

      if (text?.trim()) {
        // Add selection to multi-panel context store
        // Detect if this is from a note (markdown) vs a code file
        const isNote = language === 'markdown' && !file?.includes('/');
        scheduleSelectionWrite({
          kind: 'set',
          key,
          selection: {
            panelId,
            tabId,
            sourceType: isNote ? 'note' : 'file',
            sourceLabel: file?.split('/').pop() || m.chat_chatPanel_selection_fallback(),
            filePath: isNote ? undefined : file,
            text: text,
            language: language,
            timestamp: Date.now(),
          },
        });
      } else {
        // Clear the selection when text is deselected
        // This event is only dispatched when editor.isFocused is true (user clicked within the editor)
        // so it won't clear when user clicks on chat input to send
        scheduleSelectionWrite({ kind: 'clear', key, panelId, tabId });
      }
    };

    window.addEventListener('editor:selection-change', handleSelectionChange as EventListener);
    return () => {
      window.removeEventListener('editor:selection-change', handleSelectionChange as EventListener);
    };
  });

  // Pending initial prompt data - shown immediately as optimistic UI before the message is actually sent.
  // Reads from `initialPromptProp` (passed from parent); the sessionStorage-based
  // FE-side send was removed with the daemon-owned create sequence.
  function getInitialPendingData(): { prompt: string | null; contextReferences: any[] | null } {
    if (initialPromptProp) {
      logger.info('Using initial prompt from prop for optimistic display', {
        agentId,
        promptLength: initialPromptProp.length,
      });
      return { prompt: initialPromptProp, contextReferences: null };
    }
    return { prompt: null, contextReferences: null };
  }

  // Initialize synchronously - this runs immediately when component is created
  let pendingInitialData = $state<{ prompt: string | null; contextReferences: any[] | null }>(
    getInitialPendingData(),
  );
  // Alias for backward compatibility
  let pendingInitialPrompt = $derived(pendingInitialData.prompt);

  // Transcript reveal deferral: keep the indeterminate skeleton up until the
  // resubscribe snapshot applies (or the saga-owned bounded recovery clears
  // the gate). Utility-footer reads populate independently after reveal.
  const switchBackRevealPending = $derived(
    shouldDeferTranscriptReveal({
      awaitingSwitchBackSnapshot: $awaitingSwitchBackSnapshot$,
      transcriptHydratedOnce: $transcriptHydratedOnce$,
      hasPendingInitialPrompt: Boolean(pendingInitialPrompt),
    }),
  );
  const deferTranscriptReveal = $derived(
    shouldDeferTranscriptRevealForPanel(returnLanding, agentId, switchBackRevealPending),
  );

  // Share the focused chat's suggestions with the hardware joystick ring, which
  // sends them exactly like a click, and its composer for used prompts when no
  // text field has focus. Gated like the Ctrl/Alt+1-3 shortcut, minus its
  // chip-visibility check: the ring shows the suggestion text itself.
  $effect(() => {
    if (!isActive || isRetiredSession || deferTranscriptReveal) return;
    if (!isChatFocused && !isFallbackPromptTarget) return;
    return publishFocusedChatSuggestions(
      {
        ownerId: agentId,
        prompts: suggestedPrompts,
        send: (prompt) => handleSelectSuggestedPrompt(prompt),
        insert: (text) => !draftManager.gateActive && (inputComponent?.insertText(text) ?? false),
        available: () => isReachablePromptTarget(panelElement),
      },
      { fallback: !isChatFocused },
    );
  });

  // The utility stack never precedes the transcript. Once transcript hydration
  // settles, each footer source owns its loading/failure/empty presentation.
  const showTranscriptUtilityCard = $derived(
    shouldShowTranscriptUtilityStack({
      transcriptHydratedOnce: $transcriptHydratedOnce$,
      hydrationSettled: $transcriptHydration$ === 'settled',
      revealDeferred: deferTranscriptReveal,
    }),
  );
  // Cache each segment by its selector reference. Live text and session/task
  // updates must not rescan unchanged scrollback history for a native plan.
  const EMPTY_TASK_PROGRESS_ITEMS: TaskProgressItem[] = [];
  const historyNativePlan = $derived(selectNativeExecutionPlan([activeHistoryMessages]));
  const liveNativePlan = $derived(selectNativeExecutionPlan([activeMessages]));
  const taskProgressItems = $derived(
    showTranscriptUtilityCard
      ? deriveTaskProgressFromNativePlan(
          {
            initialized: $workspaceTasksInitialized$,
            tasks: $workspaceTasks$,
            session: $agentSession$ ?? null,
          },
          liveNativePlan.present ? liveNativePlan : historyNativePlan,
        )
      : EMPTY_TASK_PROGRESS_ITEMS,
  );

  let lastReportedTaskProgressItems: TaskProgressItem[] | null = null;
  function sameTaskProgressItems(a: TaskProgressItem[], b: TaskProgressItem[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) {
      if (
        a[index].id !== b[index].id ||
        a[index].title !== b[index].title ||
        a[index].status !== b[index].status
      ) {
        return false;
      }
    }
    return true;
  }

  $effect(() => {
    if (
      lastReportedTaskProgressItems !== null &&
      sameTaskProgressItems(lastReportedTaskProgressItems, taskProgressItems)
    ) {
      return;
    }
    lastReportedTaskProgressItems = taskProgressItems;
    onTaskProgressChange?.(taskProgressItems);
  });

  // Provider/model lock — prevents changing provider or model after any message
  let canChangeProvider = $derived(
    resolveCanChangeAgentProvider({
      session: $agentSession$ ?? null,
      messages: activeMessages,
      pendingInitialPrompt,
      pendingContextReferenceCount: pendingInitialData.contextReferences?.length ?? 0,
    }),
  );

  // Hydrated input model — uses session model when available, falls back to agentModel prop
  let hydratedInputModel = $derived(resolveHydratedInputModel($agentSession$, agentModel));

  const catalogDefaultProviderId$ = selectContextDefaultProvider(workspaceIdStore);
  const providerCatalogLoaded$ = selectProviderCatalogLoaded();

  // Provider ID for the input — resolved from the agent session
  let inputProviderId = $derived.by(() => {
    if (!$agentSession$) return undefined;
    return getAgentProvider($agentSession$, $catalogDefaultProviderId$);
  });

  // Provider auth-failure login guidance: when the chat error matches the
  // provider's catalog auth-error patterns, StreamingStatus shows the login
  // command hint (and the claude-code desktop-app caveat) alongside the error.
  const chatAuthGuidance = $derived.by(() => {
    if (!effectiveError) return null;
    // Depend on the loaded flag (false → true on hydration): an error
    // rendered before `providers.catalog` lands recomputes once it does —
    // the default-provider-id string alone may not change on hydration.
    void $providerCatalogLoaded$;
    void $catalogDefaultProviderId$;
    return selectProviderAuthFailureGuidance.select(
      appStore.state,
      $agentSession$?.provider,
      $agentSession$?.model,
      effectiveError,
    );
  });

  const chatLoginProviderId = $derived.by(() => {
    void $providerCatalogLoaded$;
    return selectTerminalLoginProviderId.select(
      appStore.state,
      $agentSession$,
      chatAuthGuidance?.providerId,
    );
  });

  async function runLoginInTerminal(providerId: string) {
    try {
      await appStore.dispatch(providerLoginRequested(providerId));
    } catch (cause) {
      notify.error(cause instanceof Error ? cause.message : m.terminal_adapter_openFailed_error());
    }
  }

  const chatRunLogin = $derived.by(() => {
    const providerId = chatLoginProviderId;
    return providerId ? () => void runLoginInTerminal(providerId) : undefined;
  });

  // Create a synthetic message object for the pending prompt to use with ChatMessage component
  // Include contextReferences in metadata so they display as pills
  let pendingMessage = $derived(
    pendingInitialPrompt || pendingInitialData.contextReferences?.length
      ? ({
          id: 'pending-initial-message',
          role: 'user' as const,
          timestamp: new Date(),
          contentBlocks: pendingInitialPrompt
            ? [{ type: 'text' as const, text: pendingInitialPrompt }]
            : [],
          metadata: pendingInitialData.contextReferences?.length
            ? { contextReferences: pendingInitialData.contextReferences }
            : undefined,
        } as AgentMessage)
      : null,
  );

  // Grouped messages for display: the scrollback window + live tail when
  // attached, the window alone when detached (never a gap between them).
  // With no window rows this is exactly the old tail-only grouping.
  // NOTE: transcript search, sticky headers, pinned prompts, message
  // navigator, and the unread divider intentionally keep operating on the
  // tail ($agentMessages$) only for this iteration — history rows render but
  // are not indexed by those features.
  const windowDetached = $derived($historySegmentMeta$.detachedFromTail);
  const composedTranscript = $derived(
    composeTranscript(
      activeHistoryMessages,
      transcriptStructure.structuralMessages,
      windowDetached,
    ),
  );
  const setupCardPrompted = $derived(
    setupCardHasPrompt({
      onboardingPrompt: onboardingContext?.prompt,
      hasUserMessage:
        transcriptStructure.hasUserMessage || activeHistoryMessages.some((m) => m.role === 'user'),
      hasPendingUserMessage: Boolean(pendingMessage),
      hasPendingConversationMessage: pendingConversationMessages.length > 0,
    }),
  );
  const failureTranscript = $derived(
    projectFailureTranscript(composedTranscript, {
      agentId,
      session: $agentSession$ ?? undefined,
      transientError: $chatError$,
      // Recovery instructions must point to the queue controls rendered below.
      // Hidden automatic entries remain in the daemon queue for execution.
      queue: visibleQueuedMessages,
      foldEchoes: $condensed$,
      trailingBoundaryMessage: composedTranscript.detached
        ? $historySegmentMeta$.trailingBoundaryMessage
        : undefined,
    }),
  );
  // Keep current recovery after saved history, next to the existing queue controls.
  const recoveryAtEnd = $derived(
    failureTranscript.history.length > 0 &&
      Boolean(
        turnFailureError ||
        $chatModelUnavailable$ ||
        failureTranscript.current.state === 'attempting',
      ),
  );
  // Keep main's calendar keys before indexing the flat render list, so
  // tail-only orphan turns retain their identity when older days arrive.
  const groupedMessages = $derived.by(() => {
    const groups = composedTranscript.groups;
    const dateKeys = buildDateGroupKeys(groups);
    return groups.map((group, index) => ({
      ...group,
      groupKey: group.groupKey ?? dateKeys[index],
    }));
  });
  const lastGroupedAssistantMessageId = $derived.by((): string | undefined => {
    for (let groupIndex = groupedMessages.length - 1; groupIndex >= 0; groupIndex -= 1) {
      const messages = groupedMessages[groupIndex].messages;
      for (let msgIndex = messages.length - 1; msgIndex >= 0; msgIndex -= 1) {
        if (messages[msgIndex].role === 'assistant') return messages[msgIndex].id;
      }
    }
    return undefined;
  });
  // A detached window renders alone: no rendered turn is the conversation's
  // last one, and the forward edge renders after the window.
  const transcriptDetached = $derived(
    daemonCondensedActive ? $condensedTimeline$.prevToken !== null : composedTranscript.detached,
  );
  // True only when the conversation's TRUE START is resident — gates the
  // top-of-transcript workspace intro card so it never renders mid-history
  // (falsely signalling "you've reached the beginning" while older rows
  // still exist above the resident window).
  const conversationStartLoaded = $derived(
    daemonCondensedActive
      ? !$condensedTimeline$.hasOlder
      : !$initialHistoryPending$ &&
          isConversationStartLoaded({
            exhausted: $historyExhausted$,
            historyCount: activeHistoryMessages.length,
            tailCount: activeMessages.length,
            tailTruncated: $transcriptSnapshotMeta$?.truncated === true || $agentTailCapPruned$,
            totalMessages: $transcriptSnapshotMeta$?.totalMessages ?? 0,
          }),
  );
  const previousUserMessageTargets = $derived(
    daemonCondensedActive
      ? indexDaemonCondensedPreviousUserMessages($condensedTimeline$)
      : indexPreviousUserMessages(composedTranscript, conversationStartLoaded),
  );

  // ── Infinite scrollback triggers + no-jump prepend anchoring ──────────
  // Near-top px distance that requests one older-history page.
  const SCROLLBACK_TOP_THRESHOLD_PX = 240;

  function requestViewportFill() {
    if (
      !isActive ||
      scrollbackNavigationHold ||
      !agentId ||
      !workspace?.id ||
      !$transcriptSnapshotMeta$
    )
      return;
    if (daemonCondensedActive) {
      if (pendingCondensedReturnToTail) return;
      const condensedState = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        !condensedState.hasOlder ||
        !condensedState.nextToken ||
        condensedState.prevToken !== null ||
        condensedState.fetchingOlder ||
        condensedState.fetchingNewer ||
        condensedState.fetchingSeek ||
        condensedState.olderBlocked
      ) {
        return;
      }
      appStore.dispatch(condensedTimelineOlderPageRequested(workspace.id, agentId));
      return;
    }
    const chat = selectChatAgentState.select(appStore.state, agentId);
    const history = selectHistorySegmentMeta.select(appStore.state, agentId);
    if (
      chat.initialHistoryPending ||
      chat.scrollbackOlderBlocked ||
      chat.fetchingOlderHistory ||
      chat.fetchingGapFill ||
      chat.fetchingHistorySeek ||
      seekLandingPending ||
      history.detachedFromTail ||
      $historyExhausted$
    )
      return;
    if (
      $condensed$ &&
      (historyScrollDirection === 'newer' || $agentHistoryMessages$.length >= HISTORY_SEGMENT_MAX)
    )
      return;
    if (
      !shouldRequestOlderHistory({
        scrollTop: 0,
        threshold: 0,
        canScroll: false,
        fetching: false,
        exhausted: $historyExhausted$,
        historyCount: $agentHistoryMessages$.length,
        tailCount: $agentMessages$.length,
        tailTruncated: $transcriptSnapshotMeta$.truncated || $agentTailCapPruned$,
        totalMessages: $transcriptSnapshotMeta$.totalMessages,
      })
    )
      return;
    appStore.dispatch(olderHistoryPageRequested(workspace.id, agentId, 'viewport'));
  }

  function maybeRequestOlderHistory() {
    const container = scrollContainer;
    if (
      !isActive ||
      scrollbackNavigationHold ||
      !container ||
      !workspace?.id ||
      !agentId ||
      $initialHistoryPending$
    )
      return;
    if (daemonCondensedActive) {
      if (pendingCondensedReturnToTail) return;
      const condensedState = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        shouldFollowBottom ||
        historyScrollDirection !== 'older' ||
        !condensedState.hasOlder ||
        !condensedState.nextToken ||
        condensedState.fetchingOlder ||
        condensedState.fetchingNewer ||
        condensedState.fetchingSeek ||
        condensedState.olderBlocked
      ) {
        return;
      }
      if (container.scrollTop <= SCROLLBACK_TOP_THRESHOLD_PX) {
        appStore.dispatch(condensedTimelineOlderPageRequested(workspace.id, agentId));
      }
      return;
    }
    // A far-flick seek owns the transcript while in flight / landing: its
    // landing REPLACES the segment, so no serial page may race it.
    if ($fetchingHistorySeek$ || $fetchingGapFill$ || seekLandingPending) return;
    if (selectChatAgentState.select(appStore.state, agentId).scrollbackOlderBlocked) return;
    // Automatic fill owns short content; programmatic bottom positioning must
    // not turn into near-top prefetch while hydration is still settling.
    if (shouldFollowBottom) return;
    // Scroll/settle delivery can be caused by passive fill itself. Only
    // actual older input may continue through the resident-window cap.
    if ($condensed$ && historyScrollDirection !== 'older') return;
    const request = shouldRequestOlderHistory({
      scrollTop: container.scrollTop,
      threshold: SCROLLBACK_TOP_THRESHOLD_PX,
      canScroll: container.scrollHeight > container.clientHeight,
      fetching: $fetchingOlderHistory$,
      exhausted: $historyExhausted$,
      historyCount: $agentHistoryMessages$.length,
      tailCount: $agentMessages$.length,
      tailTruncated: $transcriptSnapshotMeta$?.truncated === true || $agentTailCapPruned$,
      totalMessages: $transcriptSnapshotMeta$?.totalMessages ?? 0,
      // Any viewport position inside the virtual spacer (reached by dragging
      // the scrollbar thumb up) drives the same older-history walk.
      spacerAbove: virtualSpacerHeight,
    });
    if (request) appStore.dispatch(olderHistoryPageRequested(workspace.id, agentId));
  }

  function requestOlderHistoryExplicit() {
    if (!isActive || !workspace?.id || !agentId || $initialHistoryPending$) return;
    if (daemonCondensedActive) {
      const condensedState = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        !condensedState.hasOlder ||
        !condensedState.nextToken ||
        condensedState.fetchingOlder ||
        condensedState.fetchingNewer ||
        condensedState.fetchingSeek
      )
        return;
      scrollbackNavigationHold = false;
      historyScrollDirection = 'older';
      shouldFollowBottom = false;
      appStore.dispatch(condensedTimelineOlderPageRequested(workspace.id, agentId));
      return;
    }
    if ($fetchingOlderHistory$ || $fetchingGapFill$ || $fetchingHistorySeek$ || seekLandingPending)
      return;
    scrollbackNavigationHold = false;
    historyScrollDirection = 'older';
    shouldFollowBottom = false;
    appStore.dispatch(olderHistoryPageRequested(workspace.id, agentId));
  }

  // ── Far-flick seek: jump instead of serial page walk ───────────────────
  // A scroll position deep inside a virtual spacer (more than
  // SCROLLBACK_SEEK_NEAR_PAGES pages from the resident edge) maps to a
  // target ordinal and — once the thumb settles for SEEK_DEBOUNCE_MS — fires
  // ONE aroundIndex seek that replaces the history segment with the landing
  // page (saga: historySeekWorker). Near-edge positions keep today's serial
  // chaining. Daemons without aroundIndex latch historySeekUnsupported and
  // everything falls back to the serial walk. The debounce IS the rapid
  // classification window: "rapid" means "moving faster than one settle
  // window can absorb", so the two are the same constant by construction.
  const SEEK_DEBOUNCE_MS = RAPID_SCROLL_WINDOW_MS;
  let seekDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  // Set from debounce fire until the landing is applied: suppresses the
  // serial trigger, the prepend anchor restore, and the frozen-phase
  // absorption (the landing handler owns spacers + scroll position).
  let seekLandingPending = $state(false);
  let pendingSeek: {
    agentId: string;
    target: number;
    history: AgentMessage[];
  } | null = null;
  const scrollbackCompletions = $state({ older: 0, gap: 0, seek: 0 });
  $effect(() => {
    if (!isActive) return;
    // Selector cadence can omit an entire fast request. The raw Redux
    // readable preserves those edges without rerendering on every action.
    let owner = untrack(() => agentId);
    let previous = selectChatAgentState.select(appStore.state, owner);
    let previousCondensed = selectCondensedTimelineAgentState.select(appStore.state, owner);
    return appStore.getReadableState().subscribe((state) => {
      const currentOwner = untrack(() => agentId);
      const current = selectChatAgentState.select(state, currentOwner);
      const currentCondensed = selectCondensedTimelineAgentState.select(state, currentOwner);
      if (currentOwner === owner) {
        untrack(() => {
          if (
            (previous.fetchingOlderHistory && !current.fetchingOlderHistory) ||
            (previousCondensed.fetchingOlder && !currentCondensed.fetchingOlder)
          )
            scrollbackCompletions.older++;
          if (
            (previous.fetchingGapFill && !current.fetchingGapFill) ||
            (previousCondensed.fetchingNewer && !currentCondensed.fetchingNewer)
          )
            scrollbackCompletions.gap++;
          if (
            (previous.fetchingHistorySeek && !current.fetchingHistorySeek) ||
            (previousCondensed.fetchingSeek && !currentCondensed.fetchingSeek)
          )
            scrollbackCompletions.seek++;
        });
      }
      owner = currentOwner;
      previous = current;
      previousCondensed = currentCondensed;
    });
  });

  function scrollbackHistoryViewIsCurrent(): boolean {
    // Themis selectors deduplicate emissions with `shallowEqual`, so an unchanged
    // ordered row list can hold a distinct array reference from the store.
    return shallowEqual(
      $agentHistoryMessages$,
      selectAgentHistoryMessages.select(appStore.state, agentId),
    );
  }

  function condensedTimelineViewIsCurrent(): boolean {
    const selected = $condensedTimeline$;
    const store = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    return (
      selected.active === store.active &&
      selected.fetchingSeek === store.fetchingSeek &&
      selected.activeSeekId === store.activeSeekId &&
      selected.fetchingNewer === store.fetchingNewer &&
      selected.fetchingOlder === store.fetchingOlder &&
      selected.prevToken === store.prevToken &&
      selected.discardEpoch === store.discardEpoch &&
      selected.items === store.items &&
      selected.groupsByKey === store.groupsByKey &&
      selected.messagesByRangeKey === store.messagesByRangeKey &&
      selected.seekTarget === store.seekTarget
    );
  }

  function isDaemonCondensedActiveOrActivating(): boolean {
    return (
      $condensed$ &&
      (daemonCondensedActive ||
        selectCondensedTimelineAgentState.select(appStore.state, agentId).active)
    );
  }

  // Estimated unloaded-row split for the current segment (above vs below).
  function currentUnloadedSplit(): { above: number; below: number } {
    return splitUnloadedRows({
      totalMessages: $transcriptSnapshotMeta$?.totalMessages ?? 0,
      residentCount: $agentHistoryMessages$.length + $agentMessages$.length,
      exhausted: $historyExhausted$,
      startOrdinalEstimate: $historySegmentMeta$.startOrdinalEstimate,
      detachedFromTail: $historySegmentMeta$.detachedFromTail,
      hiddenTailCount: composedTranscript.hiddenTail.length,
      holeRowsEstimate: $historySegmentMeta$.holeRowsEstimate,
    });
  }

  /**
   * Target ordinal (0-based from oldest) for a scroll position that
   * classifies as a far-flick seek, or null for near/resident positions
   * (serial paths apply). Covers both spacers: the above-spacer maps into
   * `[0, unloadedAbove)`; the below-spacer (open gap) maps into the hole's
   * ordinal range after the history segment.
   */
  function seekTargetOrdinalAt(scrollTop: number): number | null {
    // Raw ordinals have no pixel mapping when many rows share one Worked line.
    if ($condensed$) return null;
    if ($historySeekUnsupported$ || !workspace?.id || !agentId) return null;
    const total = $transcriptSnapshotMeta$?.totalMessages ?? 0;
    if (total <= 0) return null;
    const split = currentUnloadedSplit();
    if (scrollTop < virtualSpacerHeight) {
      const kind = classifyScrollbackGesture({
        scrollTop,
        spacerAboveHeight: virtualSpacerHeight,
        rowHeightEstimate: spacerRowHeightEma,
      });
      if (kind !== 'seek') return null;
      return mapScrollTopToOrdinal({
        scrollTop,
        spacerAboveHeight: virtualSpacerHeight,
        unloadedRowsAbove: split.above,
      });
    }
    // Below-spacer region (open history→tail hole): same near/far rule
    // against the hole's top edge, mapped into the hole's ordinal range.
    if (virtualSpacerBelowHeight > 0 && split.below > 0 && belowSpacerEl && scrollContainer) {
      const containerTop = scrollContainer.getBoundingClientRect().top;
      const spacerTop =
        belowSpacerEl.getBoundingClientRect().top - containerTop + scrollContainer.scrollTop;
      const intoSpacer = scrollTop - spacerTop;
      if (intoSpacer < 0 || intoSpacer > virtualSpacerBelowHeight) return null;
      const kind = classifyScrollbackGesture({
        scrollTop: virtualSpacerBelowHeight - intoSpacer,
        spacerAboveHeight: virtualSpacerBelowHeight,
        rowHeightEstimate: spacerRowHeightEma,
      });
      if (kind !== 'seek') return null;
      const fraction = Math.min(1, Math.max(0, intoSpacer / virtualSpacerBelowHeight));
      // Hole start ordinal = rows above the segment + the segment itself —
      // `split.above` covers both seek-seeded (start-ordinal-anchored) and
      // serial-walk (hole-estimate-anchored) segments.
      const holeStart = split.above + $agentHistoryMessages$.length;
      return Math.min(total - 1, holeStart + Math.floor(fraction * split.below));
    }
    return null;
  }

  /**
   * Viewport ∩ below-spacer test (the downward DEAD ZONE): a settled
   * position inside the below spacer that classified 'serial' has no other
   * driver — too far below the gap sentinel's rootMargin, too near the
   * hole's top edge for a seek. When it overlaps, a bounded forward gap
   * refill fires instead: each page appends at the hole's top and shrinks
   * the hole, so the chain converges onto the parked viewport (and never
   * re-seeks on estimate error).
   */
  function viewportOverlapsBelowSpacer(): boolean {
    const container = scrollContainer;
    if (!container || !$historySegmentMeta$.detachedFromTail) return false;
    if (virtualSpacerBelowHeight <= 0 || !belowSpacerEl) return false;
    const top =
      belowSpacerEl.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop;
    return (
      container.scrollTop < top + virtualSpacerBelowHeight &&
      container.scrollTop + container.clientHeight > top
    );
  }

  function viewportNearHistoryGap(): boolean {
    const container = scrollContainer;
    if (!container || !historyGapSentinel || !transcriptDetached) return false;
    const viewport = container.getBoundingClientRect();
    const gap = historyGapSentinel.getBoundingClientRect();
    return gap.top < viewport.bottom + SCROLLBACK_TOP_THRESHOLD_PX && gap.bottom > viewport.top;
  }

  /**
   * True when the reader scrolled to the END of a detached transcript: the
   * viewport sits at the bottom of the scroll extent with every window row
   * scrolled out above it (it jumped over the unloaded rows). While the
   * window's forward edge is still in view, the forward walk owns the
   * downward direction instead, so a short landing never snaps to the tail.
   */
  function viewportAtEndOfDetachedWindow(): boolean {
    const container = scrollContainer;
    const edge = historyGapSentinel;
    if (!container || !edge || !transcriptDetached) return false;
    if (virtualSpacerBelowHeight <= 0 || !belowSpacerEl) return false;
    if (container.scrollTop + container.clientHeight < container.scrollHeight - 2) return false;
    const edgeBottom =
      edge.getBoundingClientRect().bottom -
      container.getBoundingClientRect().top +
      container.scrollTop;
    return container.scrollTop >= edgeBottom;
  }

  let pendingCondensedReturnToTail = $state<{
    agentId: string;
    navigationId: number;
    seekCompletionAtStart: number;
  } | null>(null);
  let scrollToBottomNavigationId: number | null = null;

  function cancelScrollToBottomNavigation() {
    const hadActive =
      pendingCondensedReturnToTail !== null || scrollToBottomNavigationId === scrollNavigationId;
    pendingCondensedReturnToTail = null;
    scrollToBottomNavigationId = null;
    if (hadActive) scrollNavigationId++;
  }

  /**
   * Return to the end: drop the detached window and show the live tail at
   * the bottom. The window is abandoned (`clearHistorySegment`; the saga
   * watcher resets both walk cursors), so scrolling up again reloads it from
   * the tail. Zeroes both spacers in the same flush. Returns true when the
   * window was dropped.
   */
  function collapseDetachedWindow(): boolean {
    if (!isActive || !workspace?.id || !agentId || !transcriptDetached) return false;
    cancelSeekDebounce();
    clearScrollbarDragTracking();
    seekLandingPending = false;
    pendingSeek = null;
    clearPendingSpacerCompensation();
    virtualSpacerHeight = 0;
    virtualSpacerBelowHeight = 0;
    historyScrollDirection = null;
    if (daemonCondensedActive) {
      const storeCondensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        pendingCondensedReturnToTail?.agentId === agentId &&
        storeCondensed.fetchingSeek &&
        storeCondensed.activeSeekId?.startsWith('tail:')
      ) {
        shouldFollowBottom = false;
        return true;
      }
      const navigationId = ++scrollNavigationId;
      const seekCompletionAtStart = scrollbackCompletions.seek;
      scrollToBottomNavigationId = null;
      shouldFollowBottom = false;
      pendingCondensedReturnToTail = {
        agentId,
        navigationId,
        seekCompletionAtStart,
      };
      appStore.dispatch(condensedTimelineReturnToTailRequested(workspace.id, agentId));
      const after = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        !after.fetchingSeek &&
        after.prevToken !== null &&
        scrollbackCompletions.seek === seekCompletionAtStart
      ) {
        pendingCondensedReturnToTail = null;
      }
      return true;
    }
    scrollNavigationId++;
    scrollToBottomNavigationId = null;
    shouldFollowBottom = true;
    appStore.dispatch(clearHistorySegment(agentId));
    const container = scrollContainer;
    tick().then(() => {
      if (!isActive || isComponentDestroyed || !container || scrollContainer !== container) return;
      followToBottom(container);
    });
    return true;
  }

  // Async daemon-condensed return-to-tail settle: `condensedTimelineReturnToTailRequested`
  // fetches the live tail page asynchronously, so `followToBottom` must wait until
  // `condensedTimelineSeekSettled` lands the live tail (`!fetchingSeek && !transcriptDetached`).
  $effect(() => {
    const pending = pendingCondensedReturnToTail;
    const seekCompletion = scrollbackCompletions.seek;
    const fetchingSeek = $condensedTimeline$.fetchingSeek;
    const activeSeekId = $condensedTimeline$.activeSeekId;
    const detached = transcriptDetached;
    const viewIsCurrent = condensedTimelineViewIsCurrent();
    if (!pending) return;
    if (!isActive || agentId !== pending.agentId || scrollNavigationId !== pending.navigationId) {
      pendingCondensedReturnToTail = null;
      return;
    }
    if (!viewIsCurrent) return;
    if (fetchingSeek) {
      if (activeSeekId && !activeSeekId.startsWith('tail:')) {
        pendingCondensedReturnToTail = null;
      }
      return;
    }
    if (detached) {
      if (seekCompletion === pending.seekCompletionAtStart) return;
      pendingCondensedReturnToTail = null;
      shouldFollowBottom = false;
      return;
    }
    pendingCondensedReturnToTail = null;
    const container = scrollContainer;
    if (!container) return;
    shouldFollowBottom = true;
    const targetNavigationId = pending.navigationId;
    tick().then(() => {
      if (
        !isActive ||
        isComponentDestroyed ||
        scrollContainer !== container ||
        scrollNavigationId !== targetNavigationId ||
        !shouldFollowBottom
      )
        return;
      followToBottom(container);
      requestAnimationFrame(() => {
        if (
          !isActive ||
          isComponentDestroyed ||
          scrollContainer !== container ||
          scrollNavigationId !== targetNavigationId ||
          !shouldFollowBottom
        )
          return;
        followToBottom(container);
      });
    });
  });

  // The bottom of a detached transcript is not the live end: following it
  // would pin the viewport under the unloaded rows and read as a return to
  // the end. Follow-bottom resumes when the window collapses or attaches.
  $effect.pre(() => {
    if (transcriptDetached && shouldFollowBottom) shouldFollowBottom = false;
  });

  function maybeCollapseHistorySegmentAtTail(): boolean {
    if (!isActive || scrollbackNavigationHold) return false;
    if ($condensed$ && historyScrollDirection === 'older') return false;
    if ($fetchingOlderHistory$ || $fetchingGapFill$) return false;
    if ($fetchingHistorySeek$ || seekLandingPending) return false;
    if (!viewportAtEndOfDetachedWindow()) return false;
    return collapseDetachedWindow();
  }

  function cancelSeekDebounce() {
    if (seekDebounceTimer !== null) {
      clearTimeout(seekDebounceTimer);
      seekDebounceTimer = null;
    }
  }

  /**
   * Settle-point re-classification (the 'seek' arm of
   * classifySettledPosition, DOM-side): map the settled scrollTop through
   * seekTargetOrdinalAt — the same near/far classification over both
   * spacers — and dispatch ONE aroundIndex jump when the parked position is
   * still far from resident rows. Called at EVERY settle point (the seek
   * debounce firing, an older-history page settling, a gap-fill page
   * settling) so a chain never keeps serially walking toward a far target.
   * Returns true when a seek was dispatched (the caller stops its chain).
   */
  function maybeDispatchSettledSeek(): boolean {
    if (
      !isActive ||
      scrollbackNavigationHold ||
      isComponentDestroyed ||
      !scrollContainer ||
      !workspace?.id ||
      !agentId
    )
      return false;
    if ($condensed$ && shouldFollowBottom) return false;
    if ($fetchingHistorySeek$ || seekLandingPending) return false;
    if ($fetchingOlderHistory$ || $fetchingGapFill$) return false;
    // The end of the conversation is not a seek target: show the live tail.
    if (maybeCollapseHistorySegmentAtTail()) return true;
    const target = seekTargetOrdinalAt(scrollContainer.scrollTop);
    if (target === null) return false;
    cancelSeekDebounce();
    seekLandingPending = true;
    pendingSeek = {
      agentId,
      target,
      history: selectAgentHistoryMessages.select(appStore.state, agentId),
    };
    appStore.dispatch(historySeekRequested(workspace.id, agentId, target));
    return true;
  }

  // (Re)arm the settle debounce; the target is recomputed at fire time from
  // the settled scrollTop, so intermediate drag positions never fire.
  function armSeekDebounce() {
    cancelSeekDebounce();
    if (!isActive) return;
    seekDebounceTimer = setTimeout(() => {
      seekDebounceTimer = null;
      if (!isActive || isComponentDestroyed || !scrollContainer || !workspace?.id || !agentId)
        return;
      if ($fetchingHistorySeek$ || seekLandingPending) return;
      // Racing serial fetch: let it settle — the settle chains call
      // maybeDispatchSettledSeek and re-classify the parked position.
      if ($fetchingOlderHistory$ || $fetchingGapFill$) return;
      if (maybeDispatchSettledSeek()) return;
      // Settled without a far target: the below drivers decide. The end
      // of a detached transcript shows the live tail (collapse); a
      // dead-zone overlap with the below spacer chains a bounded forward
      // page; otherwise the near-top serial trigger applies.
      if (maybeCollapseHistorySegmentAtTail()) return;
      if (
        viewportOverlapsBelowSpacer() ||
        ($condensed$ && historyScrollDirection !== 'older' && viewportNearHistoryGap())
      ) {
        requestHistoryGapFill();
        return;
      }
      maybeRequestOlderHistory();
    }, SEEK_DEBOUNCE_MS);
  }

  // Seek settle: the saga replaced the segment (or failed / latched
  // unsupported). Size both spacers for the seeded segment and put the
  // target ordinal mid-viewport — the landing owns positioning, so the
  // anchor-restore and absorption effects were suppressed for this update.
  let wasFetchingHistorySeek = false;
  let handledSeekCompletion = 0;
  $effect(() => {
    const completion = scrollbackCompletions.seek;
    const currentChat = selectChatAgentState.select(appStore.state, agentId);
    const fetching = $fetchingHistorySeek$;
    const pending = seekLandingPending && pendingSeek !== null;
    if (!isActive) {
      wasFetchingHistorySeek = fetching;
      handledSeekCompletion = completion;
      seekLandingPending = false;
      pendingSeek = null;
      return;
    }
    // Retain the completion until the cadenced selectors have delivered the
    // final rows/flags, so layout and fallback use the same completed page.
    if (fetching !== currentChat.fetchingHistorySeek || !scrollbackHistoryViewIsCurrent()) return;
    // A fast transport can start and finish between Svelte effect flushes.
    // Observe the final chat state as well as our pending request, so a
    // missed loading frame cannot leave the viewport stranded in a spacer.
    const settled =
      !fetching &&
      !currentChat.initialHistoryPending &&
      (wasFetchingHistorySeek || pending || completion !== handledSeekCompletion);
    wasFetchingHistorySeek = fetching;
    handledSeekCompletion = completion;
    if (!settled || !pending) return;
    const request = pendingSeek;
    // Consume this completion before awaiting layout. Other chat updates must
    // not schedule a second landing for the same request.
    pendingSeek = null;
    const settledAgentId = agentId;
    const isCurrent = () =>
      isActive &&
      !isComponentDestroyed &&
      agentId === settledAgentId &&
      (!request || request.agentId === agentId);
    tick().then(() => {
      if (!isCurrent() || !scrollContainer) return;
      // Discard raced this settle: the dispatch that cleared
      // fetchingHistorySeek was a resumed:false reset, not a landing. The
      // discard effect below owns the viewport (followToBottom on this
      // same tick, one microtask later) — the failed-seek fallback must
      // not dispatch an older-history page against the scrollTop the
      // just-zeroed spacers clamped to an arbitrary position.
      if (discardReanchorPending) return;
      seekLandingPending = false;
      const startOrdinal = $historySegmentMeta$.startOrdinalEstimate;
      // seedHistoryAround replaces the history rows on success.
      // A failed/unsupported request leaves its old ordinal and rows intact.
      const landed = request && !shallowEqual($agentHistoryMessages$, request.history);
      if (!landed || startOrdinal === null) {
        // Failed or unsupported seek: nothing landed. Fall back to the
        // serial walk from the current position.
        maybeRequestOlderHistory();
        return;
      }
      const split = currentUnloadedSplit();
      const rowHeight = spacerRowHeightEma ?? VIRTUAL_ROW_HEIGHT_MIN_PX;
      const above = $condensed$ ? 0 : Math.round(split.above * rowHeight);
      const below = $condensed$ ? 0 : Math.round(split.below * rowHeight);
      clearPendingSpacerCompensation();
      virtualSpacerHeight = above;
      virtualSpacerBelowHeight = below;
      tick().then(() => {
        if (!isCurrent() || !scrollContainer || $condensed$) return;
        scrollContainer.scrollTop = Math.max(
          0,
          Math.round(
            above + (request.target - startOrdinal) * rowHeight - scrollContainer.clientHeight / 2,
          ),
        );
      });
    });
  });

  // Transcript discard (§7.1 `resumed: false` seq-0 snapshot, e.g. after an
  // intentd restart): the store dropped the retained transcript and the
  // reducers reset the walk cursors + fetching flags atomically — but the
  // panel-local walk geometry (spacers, seek debounce, landing-pending) was
  // sized against the discarded rows and would strand the viewport inside a
  // phantom spacer over an empty store. Zero it all and re-anchor to the
  // fresh tail. Keyed on the snapshot's OBJECT IDENTITY (every
  // chatTranscriptSnapshotApplied mints a fresh meta object) so only a NEW
  // daemon discard fires; local hydration replays retain the current walk.
  // The first observation per agent only records
  // the baseline (a mount over an already-discarded snapshot has nothing to
  // reset). Identity — not seq — because the restart sequence clears the
  // snapshot first (phase→null resets seq), and effect batching can flush
  // the clear + fresh snapshot together, where a seq comparison against the
  // pre-clear baseline could coincide and miss the discard.
  let discardBaselineAgentId: string | undefined;
  let discardBaselineMeta: typeof $transcriptSnapshotMeta$;
  // Raised synchronously by the discard reset below until its re-anchor
  // lands. The same dispatch that applies the discard also clears
  // fetchingHistorySeek (the atomic reducer reset), so with a seek in
  // flight the seek-settle effect above (created earlier, flushed earlier)
  // observes a spurious settle and schedules its landing handler one
  // microtask BEFORE this effect's followToBottom — with
  // pending seek already cleared it would take the failed-seek
  // fallback and dispatch a spurious older-history page. The flag makes it
  // stand down for the discard's re-anchor.
  let discardReanchorPending = false;
  $effect(() => {
    const meta = $transcriptSnapshotMeta$;
    const currentAgentId = agentId;
    untrack(() => {
      if (currentAgentId !== discardBaselineAgentId) {
        discardBaselineAgentId = currentAgentId;
        discardBaselineMeta = meta;
        clearPendingSpacerCompensation();
        cancelSeekDebounce();
        seekLandingPending = false;
        pendingSeek = null;
        scrollbackNavigationHold = false;
        historyScrollDirection = null;
        wasFetchingHistorySeek = false;
        handledSeekCompletion = scrollbackCompletions.seek;
        // The older-history indicator tracked the PREVIOUS agent's walk:
        // drop it instantly so switching agents mid-walk cannot carry the
        // visible indicator (or its armed hide / pending evaluation) over
        // to the newly selected agent for the quiet window.
        resetOlderHistoryIndicator();
        // Same rebaseline for the gap-fill settle tracker: the switch flips
        // $fetchingGapFill$ to the NEW agent's value, and without this a
        // mid-refill switch would read as a settle — re-running the settle
        // chain (including a possible seek dispatch) for the new agent
        // without any user scroll.
        wasFetchingGapFill = false;
        handledGapCompletion = scrollbackCompletions.gap;
        return;
      }
      if (meta === discardBaselineMeta) return;
      const isNewDiscard = meta?.resumed === false && !meta.replayed;
      discardBaselineMeta = meta;
      if (!isNewDiscard) return;
      cancelReturnLanding();
      cancelPreviousMessageLoad?.();
      cancelSeekDebounce();
      seekLandingPending = false;
      pendingSeek = null;
      discardReanchorPending = true;
      clearPendingSpacerCompensation();
      virtualSpacerHeight = 0;
      virtualSpacerBelowHeight = 0;
      shouldFollowBottom = true;
      tick().then(() => {
        discardReanchorPending = false;
        if (!isActive || isComponentDestroyed || !scrollContainer) return;
        followToBottom(scrollContainer);
      });
    });
  });

  // ── Virtual scrollbar: spacer above the resident rows ─────────────────
  // Sized to the ESTIMATED unloaded extent (unloaded rows x smoothed average
  // row height) so the scrollbar represents the full conversation. The
  // estimate is deliberately STABLE while the user interacts — the invariant
  // is that the total scroll extent only changes at quiet reconcile points
  // or boundaries:
  //
  // - FROZEN during interaction: while scroll events or older-history
  //   fetches are active the row-height EMA is locked. Every history-segment
  //   change restates both spacers count-derived — the unloaded above/below
  //   split x the frozen EMA (restateFrozenSpacers) — so cap pruning (which
  //   keeps measured height constant but moves rows out of the above
  //   extent) still shrinks the above spacer monotonically through a paging
  //   chain, with same-frame scrollTop compensation.
  // - RECONCILED when quiet: no scroll events and no fetch in flight for
  //   SPACER_QUIET_MS. The measured average row height folds into a
  //   slow-moving EMA, and the retarget applies only past a hysteresis
  //   threshold (reconcileVirtualSpacer); an applied change compensates
  //   scrollTop by the same delta in the same flush so neither the viewport
  //   nor the apparent thumb position jumps.
  // - BOUNDARIES are exact: exhaustion (or all rows resident) zeroes the
  //   spacer immediately, bypassing hysteresis and the quiet window.
  // 0 (no spacer, today's behavior) when totalMessages is unknown or the
  // walk is exhausted.
  //
  // DUAL SPACERS: a detached window splits the rows that are not rendered
  // into a spacer ABOVE it (rows older than its first row) and a spacer
  // BELOW it (unloaded rows plus the hidden tail, splitUnloadedRows). Seek-seeded windows
  // anchor the split on startOrdinalEstimate; serial-walk segments on the
  // reducer-tracked holeRowsEstimate (cap-pruned rows — attributing them
  // above used to overestimate the above extent by up to 2x mid-walk). Both
  // share the same row-height EMA and reconcile at the same quiet points.
  const SPACER_QUIET_MS = 400;
  let virtualSpacerHeight = $state(0);
  let virtualSpacerBelowHeight = $state(0);
  let belowSpacerEl = $state<HTMLElement>();
  let spacerRowHeightEma: number | null = null;
  let spacerReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  let lastScrollActivityAt = 0;
  type PendingSpacerCompensation = {
    container: HTMLElement;
    anchor: ScrollAnchor | null;
    previousScrollTop: number;
    compensation: number;
    navigationId: number;
    wasNearBottom: boolean;
    deferredAcrossDeactivate: boolean;
  };
  let pendingSpacerCompensation: PendingSpacerCompensation | null = null;
  let spacerCompensationFrame: number | null = null;

  function clearPendingSpacerCompensation() {
    pendingSpacerCompensation = null;
    if (spacerCompensationFrame !== null) {
      cancelAnimationFrame(spacerCompensationFrame);
      spacerCompensationFrame = null;
    }
  }

  function applyPendingSpacerCompensation() {
    const pending = pendingSpacerCompensation;
    if (!pending) return;
    if (
      isComponentDestroyed ||
      scrollContainer !== pending.container ||
      pending.navigationId !== scrollNavigationId ||
      $condensed$
    ) {
      clearPendingSpacerCompensation();
      return;
    }
    if (!isActive) {
      // Keep the compensation pending while hidden so reactivation applies it
      // instead of leaving scrollTop stranded inside the resized spacer.
      pending.deferredAcrossDeactivate = true;
      return;
    }
    if (pending.container.clientHeight <= 0) {
      if (spacerCompensationFrame === null) {
        spacerCompensationFrame = requestAnimationFrame(() => {
          spacerCompensationFrame = null;
          applyPendingSpacerCompensation();
        });
      }
      return;
    }
    clearPendingSpacerCompensation();
    if (
      pending.wasNearBottom &&
      !pending.deferredAcrossDeactivate &&
      shouldFollowBottom &&
      !transcriptDetached &&
      !pauseAutoFollow
    ) {
      followToBottom(pending.container);
      return;
    }
    // Restore the visible row so native anchoring isn't counted twice.
    if (pending.anchor && canRestoreScrollAnchor(pending.container, pending.anchor)) {
      restoreScrollAnchor(pending.container, pending.anchor);
    } else {
      pending.container.scrollTop = Math.max(0, pending.previousScrollTop + pending.compensation);
    }
    if (pending.deferredAcrossDeactivate) {
      returnLanding = syncReturnLandingScrollTop(returnLanding, pending.container.scrollTop);
      if (workspace?.id && agentId && !shouldFollowBottom && canRecordChatScroll(false)) {
        setCachedChatScroll(workspace.id, agentId, {
          scrollTop: pending.container.scrollTop,
          shouldFollowBottom: false,
        });
      }
    }
  }

  function queueSpacerCompensation(params: {
    container: HTMLElement;
    anchor: ScrollAnchor | null;
    previousScrollTop: number;
    compensation: number;
    navigationId: number;
    wasNearBottom: boolean;
    waitForFrame: boolean;
  }) {
    const existing = pendingSpacerCompensation;
    if (
      existing &&
      existing.container === params.container &&
      existing.navigationId === params.navigationId
    ) {
      pendingSpacerCompensation = {
        ...existing,
        compensation: existing.compensation + params.compensation,
      };
    } else {
      pendingSpacerCompensation = {
        container: params.container,
        anchor: params.anchor,
        previousScrollTop: params.previousScrollTop,
        compensation: params.compensation,
        navigationId: params.navigationId,
        wasNearBottom: params.wasNearBottom,
        deferredAcrossDeactivate: false,
      };
    }
    if (spacerCompensationFrame !== null) {
      cancelAnimationFrame(spacerCompensationFrame);
      spacerCompensationFrame = null;
    }
    void tick().then(() => {
      if (!pendingSpacerCompensation || isComponentDestroyed) return;
      if (!isActive) {
        pendingSpacerCompensation.deferredAcrossDeactivate = true;
        return;
      }
      if (!params.waitForFrame) {
        applyPendingSpacerCompensation();
        return;
      }
      if (spacerCompensationFrame !== null) {
        cancelAnimationFrame(spacerCompensationFrame);
      }
      spacerCompensationFrame = requestAnimationFrame(() => {
        spacerCompensationFrame = null;
        applyPendingSpacerCompensation();
      });
    });
  }

  function scheduleSpacerReconcile() {
    if (spacerReconcileTimer !== null) clearTimeout(spacerReconcileTimer);
    if (!isActive || $condensed$) {
      spacerReconcileTimer = null;
      return;
    }
    spacerReconcileTimer = setTimeout(() => {
      spacerReconcileTimer = null;
      if (!isActive) return;
      runSpacerReconcile(false);
    }, SPACER_QUIET_MS);
  }

  function runSpacerReconcile(force: boolean) {
    // A timer can fire after teardown; read no store until the panel is known to be live.
    if (!isActive || isComponentDestroyed || $condensed$) return;
    if ($initialHistoryPending$) return;
    const container = scrollContainer;
    if (!container) return;
    // A seek in flight / landing owns the spacers — its settle handler sizes
    // them for the seeded segment.
    if ($fetchingHistorySeek$ || seekLandingPending) return;
    // Still interacting (fetch in flight or a scroll event landed inside the
    // quiet window): stay frozen and re-arm — unless forced at a boundary.
    if (
      !force &&
      ($fetchingOlderHistory$ ||
        $fetchingGapFill$ ||
        performance.now() - lastScrollActivityAt < SPACER_QUIET_MS)
    ) {
      scheduleSpacerReconcile();
      return;
    }
    const totalMessages = $transcriptSnapshotMeta$?.totalMessages ?? 0;
    const residentCount = $agentHistoryMessages$.length + $agentMessages$.length;
    const exhausted = $historyExhausted$;
    const split = splitUnloadedRows({
      totalMessages,
      residentCount,
      exhausted,
      startOrdinalEstimate: $historySegmentMeta$.startOrdinalEstimate,
      detachedFromTail: $historySegmentMeta$.detachedFromTail,
      hiddenTailCount: composedTranscript.hiddenTail.length,
      holeRowsEstimate: $historySegmentMeta$.holeRowsEstimate,
    });
    const residentContentHeight = Math.max(
      0,
      container.scrollHeight - virtualSpacerHeight - virtualSpacerBelowHeight,
    );
    const result = reconcileVirtualSpacer({
      totalMessages,
      residentCount,
      exhausted,
      residentContentHeight,
      currentSpacerHeight: virtualSpacerHeight,
      rowHeightEma: spacerRowHeightEma,
      viewportHeight: container.clientHeight,
      unloadedRows: split.above,
    });
    spacerRowHeightEma = result.rowHeightEma;
    // Below spacer (history→tail hole): same estimate + hysteresis, EMA
    // already folded above so it is passed through unchanged.
    const belowResult = reconcileVirtualSpacer({
      totalMessages,
      residentCount,
      // The below extent zeroes when the hole closes (split.below 0), not on
      // the older walk's exhaustion.
      exhausted: false,
      residentContentHeight: 0,
      currentSpacerHeight: virtualSpacerBelowHeight,
      rowHeightEma: spacerRowHeightEma,
      viewportHeight: container.clientHeight,
      unloadedRows: split.below,
    });
    if (!result.applied && !belowResult.applied) return;
    // Same-flush scrollTop compensation: only the ABOVE spacer changes
    // content above the viewport (the below spacer sits under the resident
    // history the viewport is anchored in after a seek; when the viewport is
    // in the tail below the hole, the below delta also shifts content above
    // it — compensate for that case too).
    const previousScrollTop = container.scrollTop;
    let compensation = result.applied ? result.scrollTopDelta : 0;
    if (belowResult.applied && belowSpacerEl) {
      const spacerTopDoc =
        belowSpacerEl.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop;
      if (previousScrollTop > spacerTopDoc) compensation += belowResult.scrollTopDelta;
    }
    const anchor = captureScrollAnchor(container, undefined, { isFollowingBottom: false });
    const navigationId = scrollNavigationId;
    const wasNearBottom = shouldFollowBottom && !transcriptDetached && !pauseAutoFollow;
    if (result.applied) virtualSpacerHeight = result.spacerHeight;
    if (belowResult.applied) virtualSpacerBelowHeight = belowResult.spacerHeight;
    if (compensation === 0) return;
    // Wait for the resized spacer to reach layout before compensating.
    // A tick-only write can clamp against the old extent, land in the
    // tail, and discard the very history page navigation just opened.
    queueSpacerCompensation({
      container,
      anchor,
      previousScrollTop,
      compensation,
      navigationId,
      wasNearBottom,
      waitForFrame: true,
    });
  }

  // Reconcile scheduling: any estimate input changing (re)arms the quiet
  // timer; the exhaustion boundary reconciles immediately (target 0 exactly,
  // no hysteresis). The spacer state itself is never a dep — the effect
  // only re-arms off external inputs.
  $effect(() => {
    if (!isActive) return;
    const condensed = $condensed$;
    void ($agentHistoryMessages$.length + $agentMessages$.length);
    void $transcriptSnapshotMeta$?.totalMessages;
    if ($initialHistoryPending$) return;
    const exhausted = $historyExhausted$;
    const gapOpen = $historySegmentMeta$.detachedFromTail;
    void $fetchingOlderHistory$;
    void $fetchingGapFill$;
    void $fetchingHistorySeek$;
    if (!scrollContainer) return;
    untrack(() => {
      if (condensed) {
        clearPendingSpacerCompensation();
        virtualSpacerHeight = 0;
        virtualSpacerBelowHeight = 0;
        if (spacerReconcileTimer !== null) clearTimeout(spacerReconcileTimer);
        spacerReconcileTimer = null;
        cancelSeekDebounce();
        return;
      }
      if ((exhausted && virtualSpacerHeight > 0) || (!gapOpen && virtualSpacerBelowHeight > 0)) {
        runSpacerReconcile(true);
        return;
      }
      scheduleSpacerReconcile();
    });
  });

  // Frozen-phase restatement: any history-segment change (prepend, cap
  // pruning, gap refill) restates BOTH spacers COUNT-derived — the unloaded
  // above/below split x the FROZEN row-height EMA (restateFrozenSpacers) —
  // in the same flush as the row change. The old measured-delta absorption
  // was blind to cap pruning: a capped prepend adds about as much height as
  // it prunes (and keeps the segment length constant), so the above spacer
  // froze at a stale height while the true above count shrank with every
  // page — blank viewport mid-chain, then one big thumb snap at the forced
  // exhaustion reconcile. Counts see pruning exactly, so the above spacer
  // shrinks monotonically toward the boundary; the EMA is only refreshed at
  // quiet reconcile points, keeping the restatement stable across a chain.
  let restatedHistoryLength = -1;
  let restatedHistoryFirstId: string | undefined;
  let restatedHistoryLastId: string | undefined;
  $effect.pre(() => {
    if ($condensed$) return;
    const historyLength = $agentHistoryMessages$.length;
    const firstId = $agentHistoryMessages$[0]?.id;
    const lastId = $agentHistoryMessages$[historyLength - 1]?.id;
    if (
      historyLength === restatedHistoryLength &&
      firstId === restatedHistoryFirstId &&
      lastId === restatedHistoryLastId
    ) {
      return;
    }
    const isFirstRun = restatedHistoryLength === -1;
    restatedHistoryLength = historyLength;
    restatedHistoryFirstId = firstId;
    restatedHistoryLastId = lastId;
    if (!isActive) return;
    const container = untrack(() => scrollContainer);
    if (isFirstRun || !container) return;
    untrack(() => {
      // A seek landing REPLACES the segment (not a change to the frozen
      // extent): the seek settle handler sizes both spacers itself.
      if (seekLandingPending || $fetchingHistorySeek$) return;
      // No spacer active: nothing frozen to restate — the quiet reconcile
      // owns sizing from scratch.
      if (virtualSpacerHeight <= 0 && virtualSpacerBelowHeight <= 0) return;
      if (($transcriptSnapshotMeta$?.totalMessages ?? 0) <= 0) return;
      const restated = restateFrozenSpacers(currentUnloadedSplit(), spacerRowHeightEma);
      const previousAbove = virtualSpacerHeight;
      const previousBelow = virtualSpacerBelowHeight;
      if (restated.above === previousAbove && restated.below === previousBelow) return;
      const previousScrollTop = container.scrollTop;
      // Same-frame scrollTop compensation (the reconcile pattern): an above
      // delta shifts content above the viewport — EXCEPT when the viewport
      // is parked INSIDE the above spacer, where scrollTop must stay put so
      // the resident window rises toward it (rows materialize at the
      // resident edge, not at the viewport's ordinal). A below delta shifts
      // content above the viewport only when the viewport sits below the
      // hole. The prepended rows' own height is handled by the anchor
      // restore effect below, exactly as before.
      let compensation = 0;
      if (previousScrollTop >= previousAbove) compensation += restated.above - previousAbove;
      if (restated.below !== previousBelow && belowSpacerEl) {
        const spacerTopDoc =
          belowSpacerEl.getBoundingClientRect().top -
          container.getBoundingClientRect().top +
          container.scrollTop;
        if (previousScrollTop > spacerTopDoc) compensation += restated.below - previousBelow;
      }
      // Past the spacer, hold the visible row instead of writing an absolute
      // scrollTop: rows prepended in the same flush move it too, and native
      // anchoring may or may not have absorbed them. The absolute write
      // painted one frame shifted by their height (the scroll-up flicker).
      const anchor =
        compensation !== 0 && previousScrollTop >= previousAbove
          ? captureScrollAnchor(container, undefined, { isFollowingBottom: false })
          : null;
      const navigationId = scrollNavigationId;
      const wasNearBottom = shouldFollowBottom && !transcriptDetached && !pauseAutoFollow;
      virtualSpacerHeight = restated.above;
      virtualSpacerBelowHeight = restated.below;
      if (compensation === 0) return;
      queueSpacerCompensation({
        container,
        anchor,
        previousScrollTop,
        compensation,
        navigationId,
        wasNearBottom,
        waitForFrame: false,
      });
    });
  });

  // Clear deferred viewport work on deactivate and flush any spacer
  // compensation that was interrupted by deactivation when reactivating.
  $effect(() => {
    if (isActive) {
      untrack(() => {
        if (pendingSpacerCompensation) applyPendingSpacerCompensation();
      });
      return;
    }
    if (spacerReconcileTimer !== null) {
      clearTimeout(spacerReconcileTimer);
      spacerReconcileTimer = null;
    }
    if (pendingSpacerCompensation) {
      pendingSpacerCompensation.deferredAcrossDeactivate = true;
    }
    if (spacerCompensationFrame !== null) {
      cancelAnimationFrame(spacerCompensationFrame);
      spacerCompensationFrame = null;
    }
    cancelSeekDebounce();
    return () => {
      if (spacerReconcileTimer !== null) clearTimeout(spacerReconcileTimer);
      if (spacerCompensationFrame !== null) {
        cancelAnimationFrame(spacerCompensationFrame);
        spacerCompensationFrame = null;
      }
      cancelSeekDebounce();
    };
  });

  // Older-history scroll trigger. The saga sets the fetching flag
  // synchronously on the first dispatch, deduping the scroll-event burst.
  // Scroll events also mark interaction activity, keeping the spacer frozen
  // until the transcript goes quiet. Positions deep inside a spacer arm the
  // seek debounce INSTEAD of the serial trigger — the serial walk would
  // load every intermediate page on the way to a far target. Rapid bursts
  // (a wheel flick / thumb drag covering more than a viewport per settle
  // window — classifyScrollBurst) ALSO defer to the settle debounce even
  // over near/resident territory: chasing intermediate positions with
  // serial pages wastes fetches the settle re-classification replaces with
  // one driver picked at the parked position. The buffer ingests EVERY
  // scroll event, including programmatic ones (prepend anchor restore,
  // spacer compensation, seek-landing positioning, followToBottom on agent
  // switch/send): a gentle user scroll within one window of such a write
  // can transiently classify 'rapid' and defer its serial trigger by one
  // settle window — accepted, because the deferral is self-correcting (the
  // samples age out via appendScrollSample and the settle debounce still
  // drives the walk) and the write sites are too scattered for a reliable
  // per-site buffer reset. The same aging means no reset is needed across
  // agent switches.
  let scrollBurstSamples: ScrollSample[] = [];
  $effect(() => {
    const container = scrollContainer;
    if (!isActive || !container) return;
    scrollBurstSamples = [];
    const onScroll = () => {
      if ($condensed$ && scrollbarDragLastTop !== null) {
        if (container.scrollTop !== scrollbarDragLastTop) {
          historyScrollDirection = container.scrollTop < scrollbarDragLastTop ? 'older' : 'newer';
          if (historyScrollDirection === 'older') shouldFollowBottom = false;
        }
        scrollbarDragLastTop = container.scrollTop;
      }
      lastScrollActivityAt = performance.now();
      scheduleSpacerReconcile();
      scrollBurstSamples = appendScrollSample(scrollBurstSamples, {
        scrollTop: container.scrollTop,
        timestamp: lastScrollActivityAt,
      });
      if (seekTargetOrdinalAt(container.scrollTop) !== null) {
        armSeekDebounce();
        return;
      }
      // A sentinel may already intersect while an older walk owns the
      // window. Re-evaluate after forward scrolling; another intersection
      // edge is not guaranteed when the reader reverses direction.
      if ($condensed$ && historyScrollDirection === 'newer' && viewportNearHistoryGap()) {
        requestHistoryGapFill();
        return;
      }
      // Downward dead zone / return-to-tail: a position overlapping the
      // below spacer that classified 'serial' has NO edge-triggered driver
      // (below the forward-edge sentinel's rootMargin, too near the window
      // for a seek) — and a position at the end is back on the tail. Both
      // arm the same settle debounce; its fire re-classifies from the
      // settled position and picks the collapse or bounded forward driver.
      if (viewportOverlapsBelowSpacer() || viewportAtEndOfDetachedWindow()) {
        armSeekDebounce();
        return;
      }
      // Rapid burst over near/resident territory: defer to the settle
      // debounce — its fire (or the in-flight page's settle chain)
      // re-classifies the SETTLED position instead of chasing every
      // intermediate one with serial pages.
      if (
        classifyScrollBurst({
          samples: scrollBurstSamples,
          viewportHeight: container.clientHeight,
        }) === 'rapid'
      ) {
        armSeekDebounce();
        return;
      }
      cancelSeekDebounce();
      maybeRequestOlderHistory();
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  });

  // Chain-scoped visibility for the top "Loading older messages" indicator:
  // the raw fetching flag toggles false between every page of the settle
  // chain below, so rendering it directly blinked once per page. The
  // indicator instead tracks the WALK — shown while a fetch is in flight or
  // the settle re-evaluation is pending, hidden only after a short quiet
  // window once the chain truly stops (olderHistoryIndicatorAction).
  let olderHistoryIndicatorVisible = $state(false);
  let olderHistoryChainEvaluationPending = false;
  let olderHistoryIndicatorHideTimer: ReturnType<typeof setTimeout> | null = null;

  function syncOlderHistoryIndicator(fetching: boolean) {
    if (!isActive) return;
    const action = olderHistoryIndicatorAction({
      fetching,
      chainEvaluationPending: olderHistoryChainEvaluationPending,
      visible: olderHistoryIndicatorVisible,
      hideArmed: olderHistoryIndicatorHideTimer !== null,
    });
    if (action === 'show') {
      if (olderHistoryIndicatorHideTimer !== null) {
        clearTimeout(olderHistoryIndicatorHideTimer);
        olderHistoryIndicatorHideTimer = null;
      }
      olderHistoryIndicatorVisible = true;
    } else if (action === 'arm-hide') {
      olderHistoryIndicatorHideTimer = setTimeout(() => {
        olderHistoryIndicatorHideTimer = null;
        if (!isActive || isComponentDestroyed) return;
        olderHistoryIndicatorVisible = false;
      }, OLDER_HISTORY_INDICATOR_QUIET_MS);
    }
  }

  // Drop the indicator instantly (visible flag, armed hide timer, pending
  // chain evaluation) — the agent-change branch of the discard-baseline
  // effect above calls this so a mid-walk agent switch never carries the
  // previous agent's indicator over to the new agent for the quiet window.
  // Also rebaselines the settle tracker: the switch flips
  // $fetchingOlderHistory$ to the NEW agent's value, and without the
  // rebaseline that flip would read as the old agent's walk settling
  // (spurious settle → evaluation pending → indicator re-shown).
  function resetOlderHistoryIndicator() {
    if (olderHistoryIndicatorHideTimer !== null) {
      clearTimeout(olderHistoryIndicatorHideTimer);
      olderHistoryIndicatorHideTimer = null;
    }
    olderHistoryChainEvaluationPending = false;
    olderHistoryIndicatorVisible = false;
    wasFetchingOlderHistory = false;
    handledOlderCompletion = scrollbackCompletions.older;
  }

  // Clear the indicator hide timer on deactivate and destroy.
  $effect(() => {
    if (!isActive) untrack(resetOlderHistoryIndicator);
    return () => {
      if (olderHistoryIndicatorHideTimer !== null) clearTimeout(olderHistoryIndicatorHideTimer);
    };
  });

  // Continuous paging: the scroll listener above is edge-triggered, and a
  // prepend + anchor restore emits no scroll event — without this settle
  // re-evaluation the walk strands after one page while the user holds the
  // viewport at the top. On the fetching flag's true→false transition,
  // re-run the trigger guard AFTER the anchor restore has landed (tick +
  // double rAF orders behind the restore's tick + rAF in the prepend
  // anchoring effect below) so it measures the post-restore scrollTop.
  // Runaway-loop guards are the trigger guard's own stop conditions: the
  // restore moving the viewport past the threshold, exhaustion, or all rows
  // resident stop the chain (shouldChainOlderHistoryOnSettle). Every settle
  // point re-classifies the parked position first
  // (maybeDispatchSettledSeek — the classifySettledPosition contract): a
  // viewport still deep inside the spacer, e.g. parked there while this
  // page was in flight, issues ONE aroundIndex jump instead of serially
  // chaining every intermediate page toward it. The below drivers are
  // evaluated too (collapse, then dead-zone gap refill — same order as the
  // seek-debounce fire): a debounce consumed by this racing fetch may have
  // carried a BELOW intent (the user flicked down past the open hole), and
  // without these checks that intent would strand until the next scroll
  // event.
  let wasFetchingOlderHistory = false;
  let handledOlderCompletion = 0;
  $effect(() => {
    const completion = scrollbackCompletions.older;
    const fetching = daemonCondensedActive
      ? $condensedTimeline$.fetchingOlder
      : $fetchingOlderHistory$;
    if (!isActive) {
      wasFetchingOlderHistory = fetching;
      handledOlderCompletion = completion;
      olderHistoryChainEvaluationPending = false;
      return;
    }
    const storeFetching = daemonCondensedActive
      ? selectCondensedTimelineAgentState.select(appStore.state, agentId).fetchingOlder
      : selectChatAgentState.select(appStore.state, agentId).fetchingOlderHistory;
    const viewIsCurrent = daemonCondensedActive
      ? condensedTimelineViewIsCurrent()
      : scrollbackHistoryViewIsCurrent();
    if (fetching !== storeFetching || !viewIsCurrent) return;
    const settled = !fetching && (wasFetchingOlderHistory || completion !== handledOlderCompletion);
    wasFetchingOlderHistory = fetching;
    handledOlderCompletion = completion;
    // The pending flag is raised BEFORE the indicator sync so the settle
    // gap (fetch false, chain not yet re-evaluated) never arms the hide.
    if (settled) olderHistoryChainEvaluationPending = true;
    untrack(() => syncOlderHistoryIndicator(fetching));
    if (!settled) return;
    const settledAgentId = agentId;
    tick().then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          olderHistoryChainEvaluationPending = false;
          if (!isActive || isComponentDestroyed || agentId !== settledAgentId) return;
          if (scrollContainer && !maybeDispatchSettledSeek()) {
            if (maybeCollapseHistorySegmentAtTail()) {
              // Below intent handled; the chain (and its indicator) stops.
            } else if (
              viewportOverlapsBelowSpacer() ||
              ($condensed$ && historyScrollDirection !== 'older' && viewportNearHistoryGap())
            ) {
              requestHistoryGapFill();
            } else {
              maybeRequestOlderHistory();
            }
          }
          // The saga raises the fetching flag synchronously on dispatch, so
          // this read distinguishes "chain continued" (stay visible) from
          // "chain stopped" (arm the quiet-window hide).
          const stillFetching = daemonCondensedActive
            ? selectCondensedTimelineAgentState.select(appStore.state, settledAgentId).fetchingOlder
            : selectChatAgentState.select(appStore.state, settledAgentId).fetchingOlderHistory;
          syncOlderHistoryIndicator(stillFetching);
        });
      });
    });
  });

  function requestHistoryGapFill(trigger: 'automatic' | 'explicit' = 'automatic') {
    if (trigger === 'explicit') {
      scrollbackNavigationHold = false;
      historyScrollDirection = 'newer';
    }
    if (scrollbackNavigationHold) return;
    // A cap-pruned gap can be visible while the reader is loading older
    // responses. Its visibility must not reverse that walk automatically.
    if (trigger === 'automatic' && $condensed$ && historyScrollDirection === 'older') return;
    if (!isActive || !workspace?.id || !agentId) return;
    if (daemonCondensedActive) {
      if (pendingCondensedReturnToTail) return;
      const condensedState = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (
        !condensedState.prevToken ||
        condensedState.fetchingNewer ||
        condensedState.fetchingOlder ||
        condensedState.fetchingSeek
      )
        return;
      if (trigger === 'automatic' && condensedState.newerBlocked) return;
      appStore.dispatch(condensedTimelineNewerPageRequested(workspace.id, agentId));
      return;
    }
    if ($fetchingGapFill$ || $fetchingOlderHistory$ || !$historySegmentMeta$.detachedFromTail)
      return;
    // A failed or stalled page stops the settle chain; the forward edge
    // coming back into view is a deliberate retry. Keep the latch until that
    // request settles so the chain cannot restart on its own.
    if (
      trigger === 'automatic' &&
      selectChatAgentState.select(appStore.state, agentId).scrollbackGapBlocked
    )
      return;
    // Never race a settling seek (mirror of maybeRequestOlderHistory): the
    // seek REPLACES the segment, so a gap page anchored at the pre-seek
    // segment must not go to the wire. The saga carries the same guard;
    // this closes the panel-side dispatch window (forward-edge sentinel).
    if ($fetchingHistorySeek$ || seekLandingPending) return;
    appStore.dispatch(historyGapFillRequested(workspace.id, agentId));
  }

  // Gap-refill chaining (mirror of the older-history settle chain above,
  // for the forward walk): a refill page emits no scroll event, so on the
  // fetching flag's true→false transition re-evaluate the below drivers
  // after the anchor restore has landed. The settle re-classification runs
  // first (maybeDispatchSettledSeek): a viewport dragged far away while the
  // refill was in flight jumps there instead of continuing the refill.
  // Otherwise collapse when the viewport reached the end; another bounded
  // forward page while it still overlaps the below spacer. Stop conditions
  // are state-derived — the window attaching (detachedFromTail false) or the
  // overlap clearing ends the chain — so the loop is bounded by the rows
  // below the window.
  // A short condensed response may leave the forward edge visible without
  // a spacer; continue there until the detached window attaches to the tail.
  let wasFetchingGapFill = false;
  let handledGapCompletion = 0;
  $effect(() => {
    const completion = scrollbackCompletions.gap;
    const fetching = daemonCondensedActive ? $condensedTimeline$.fetchingNewer : $fetchingGapFill$;
    if (!isActive) {
      wasFetchingGapFill = fetching;
      handledGapCompletion = completion;
      return;
    }
    const storeFetching = daemonCondensedActive
      ? selectCondensedTimelineAgentState.select(appStore.state, agentId).fetchingNewer
      : selectChatAgentState.select(appStore.state, agentId).fetchingGapFill;
    const viewIsCurrent = daemonCondensedActive
      ? condensedTimelineViewIsCurrent()
      : scrollbackHistoryViewIsCurrent();
    if (fetching !== storeFetching || !viewIsCurrent) return;
    const settled = !fetching && (wasFetchingGapFill || completion !== handledGapCompletion);
    wasFetchingGapFill = fetching;
    handledGapCompletion = completion;
    if (!settled) return;
    const settledAgentId = agentId;
    tick().then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!isActive || isComponentDestroyed || !scrollContainer || agentId !== settledAgentId)
            return;
          if (maybeDispatchSettledSeek()) return;
          if (maybeCollapseHistorySegmentAtTail()) return;
          if (
            viewportOverlapsBelowSpacer() ||
            ($condensed$ && historyScrollDirection !== 'older' && viewportNearHistoryGap())
          ) {
            requestHistoryGapFill();
          } else {
            maybeRequestOlderHistory();
          }
        });
      });
    });
  });

  // Forward-edge sentinel: scrolling near the bottom of a detached window
  // requests the next newer page; no button, the walk is automatic.
  let historyGapSentinel = $state<HTMLElement>();
  $effect(() => {
    const sentinel = historyGapSentinel;
    const root = scrollContainer;
    if (!isActive || !sentinel || !root) return;
    const condensed = $condensed$;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          requestHistoryGapFill(condensed ? 'automatic' : 'explicit');
      },
      {
        root,
        rootMargin: condensed ? `0px 0px ${SCROLLBACK_TOP_THRESHOLD_PX}px 0px` : '160px 0px',
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // No-jump prepends/refills: history rows landing above the viewport would
  // shift the reading position (native scroll anchoring does not reliably
  // absorb them). Capture an element anchor BEFORE the DOM updates and restore
  // it after — this composes with the LazyTurn height ledger, which only
  // compensates height CHANGES of existing turns, never new siblings.
  let anchoredAgentId: string | undefined;
  let anchoredHistoryMessages: AgentMessage[] | undefined;
  let anchoredCondensedHead: { id: string; startSeq: number } | null | undefined;
  let anchoredInitialReceived = 0;
  $effect.pre(() => {
    const currentAgentId = agentId;
    const historyMessages = $agentHistoryMessages$;
    const condensedHead = daemonCondensedActive
      ? (daemonCondensedProjection?.oldestItem ?? null)
      : undefined;
    const initialReceived = $initialHistory$?.received ?? 0;
    if (!isActive || currentAgentId !== anchoredAgentId) {
      anchoredAgentId = currentAgentId;
      anchoredInitialReceived = initialReceived;
      anchoredHistoryMessages = historyMessages;
      anchoredCondensedHead = condensedHead;
      return;
    }
    const historyChanged =
      historyMessages !== anchoredHistoryMessages || initialReceived !== anchoredInitialReceived;
    const condensedPrepended = isCondensedTimelinePrepend(anchoredCondensedHead, condensedHead);
    const isFirstRun = anchoredHistoryMessages === undefined && anchoredCondensedHead === undefined;
    anchoredInitialReceived = initialReceived;
    anchoredHistoryMessages = historyMessages;
    anchoredCondensedHead = condensedHead;
    if (!historyChanged && !condensedPrepended) return;
    const container = untrack(() => scrollContainer);
    if (isFirstRun || !container) return;
    // A seek landing replaces the segment wholesale — the settle handler
    // positions the viewport at the target; restoring the pre-landing
    // anchor would fight it.
    if (
      untrack(
        () =>
          seekLandingPending ||
          scrollToBottomNavigationId === scrollNavigationId ||
          pendingCondensedReturnToTail !== null ||
          $fetchingHistorySeek$ ||
          (daemonCondensedActive && $condensedTimeline$.fetchingSeek),
      )
    )
      return;
    // Unread entry hold: every loaded row is unseen, so the prepend keeps the
    // top of the content in view instead of a row anchor (see the hold).
    if (untrack(() => unreadEntryHold !== null)) {
      void tick().then(settleUnreadEntryHold);
      return;
    }
    const following = untrack(() => shouldFollowBottom && !pauseAutoFollow);
    const anchor = following
      ? null
      : captureChatReadingAnchor(
          container,
          untrack(() => $condensed$),
        );
    const navigationId = scrollNavigationId;
    const isCurrent = () =>
      isActive &&
      !isComponentDestroyed &&
      scrollContainer === container &&
      navigationId === scrollNavigationId;
    tick().then(() => {
      if (!isCurrent()) return;
      if (following) {
        // The first overflowing page has no native bottom anchor to carry
        // its new extent. Settle in this flush, before the next frame, but
        // never reclaim follow if input or navigation released it meanwhile.
        if (shouldFollowBottom && !pauseAutoFollow) followToBottom(container);
        return;
      }
      // Restore before paint: a prepend that lands while a frame is already
      // rendering would otherwise paint shifted until the next frame.
      if (anchor) restoreScrollAnchor(container, anchor);
      requestAnimationFrame(() => {
        if (!isCurrent() || !anchor || ($condensed$ && shouldFollowBottom && !pauseAutoFollow))
          return;
        restoreScrollAnchor(container, anchor);
      });
    });
  });

  // ── Return landing, "New messages" divider, and scroll ownership ──
  // A single typed state machine (`returnLanding` in `./chat-return-landing`)
  // owns switch-back transcript retention, divider session latching, reveal
  // progression, first-message follow guarding, and initial-frame scroll
  // ownership so effect declaration order cannot introduce timing races.
  let returnLandingTimers: ReturnType<typeof setTimeout>[] = [];
  let returnLandingRestoreFrame: number | null = null;

  function clearReturnLandingSideEffects() {
    for (const timer of returnLandingTimers) clearTimeout(timer);
    returnLandingTimers = [];
    if (returnLandingRestoreFrame !== null) cancelAnimationFrame(returnLandingRestoreFrame);
    returnLandingRestoreFrame = null;
  }

  function cancelReturnLanding() {
    clearReturnLandingSideEffects();
    returnLanding = cancelChatReturnLanding(returnLanding);
  }

  // Activity transition: handles deactivation (retaining painted transcript and
  // scroll snapshot), first activation of an initially-inactive mount (remount),
  // and same-instance return (workspace vs agent-tab switch back).
  $effect(() => {
    const active = isActive;
    untrack(() => {
      if (returnLanding.active === active) return;
      if (!active) {
        localLatchedDivider = null;
        const result = deactivateChatReturnLanding(returnLanding, {
          agentId,
          hasTranscriptContent,
          deferTranscriptReveal,
          now: performance.now(),
          cachedScroll:
            workspace?.id && agentId ? getCachedChatScroll(workspace.id, agentId) : undefined,
        });
        if (result.cancelledPreviousLanding) clearReturnLandingSideEffects();
        returnLanding = result.state;
        return;
      }
      const result = activateChatReturnLanding(returnLanding, {
        agentId,
        hasTranscriptContent,
        transcriptHydratedOnce: $transcriptHydratedOnce$,
        awaitingSwitchBackSnapshot: $awaitingSwitchBackSnapshot$,
        snapshotPresent: $transcriptSnapshotMeta$ !== undefined,
        hasMountCachedScroll: cachedScroll !== undefined,
        dividerSessionInStore: agentId
          ? selectDividerSession.select(appStore.state, agentId)
          : null,
        suppressDividerOnReturn: isDividerSuppressedOnReturn(agentId, seenMarkerId),
        transcriptDetached,
        now: performance.now(),
      });
      if (result.cancelledPreviousLanding) clearReturnLandingSideEffects();
      returnLanding = result.state;
      if (result.shouldFollowBottom !== undefined) {
        shouldFollowBottom = result.shouldFollowBottom;
      }
    });
  });

  // ── "New messages" divider (unread marker, PROTOCOL §5.5 agent.markSeen) ──
  // The divider is entry-only and frozen per viewing session: on the first
  // transcript hydration the anchor is derived ONCE from the seen marker and
  // latched in Redux (unreadTracking.dividerSessionByAgentId) — `null` is
  // latched too ("session started, no divider"). First-write-wins in the
  // slice makes cached-panel remounts harmless; the latch clears only at
  // stop-looking boundaries (tab close / active-workspace switch — see
  // divider-session-boundary-service).
  const seenMarkerId = $derived(
    typeof $agentSession$?.metadata?.lastSeenMessageId === 'string'
      ? $agentSession$.metadata.lastSeenMessageId
      : undefined,
  );
  function unreadEntryPhaseFor(marker: string | undefined) {
    return resolveUnreadEntryPhase(
      $agentMessages$.map((message) => message.id),
      marker,
      {
        complete: !$initialHistoryPending$,
        truncated: $transcriptSnapshotMeta$?.truncated === true,
      },
    );
  }
  // Same-flush mirror of a divider session we just dispatched to Redux so
  // rendering and return-landing reveal do not wait for the throttled store
  // selector tick.
  let localLatchedDivider = $state<{
    agentId: string;
    session: { anchorId: string | null };
  } | null>(null);
  $effect(() => {
    if (
      $dividerSession$ !== null ||
      (localLatchedDivider && localLatchedDivider.agentId !== agentId)
    ) {
      localLatchedDivider = null;
    }
  });
  const effectiveDividerSession = $derived(
    $dividerSession$ ??
      (localLatchedDivider &&
      localLatchedDivider.agentId === agentId &&
      returnLanding.latchedDividerSessionAgentId === agentId
        ? localLatchedDivider.session
        : null),
  );
  $effect(() => {
    const active = isActive;
    const currentAgentId = agentId;
    const snapshotPresent = $transcriptSnapshotMeta$ !== undefined;
    const awaitingSwitchBack = $awaitingSwitchBackSnapshot$;
    const hydration = $transcriptHydration$;
    const historyPending = $initialHistoryPending$;
    const state = returnLanding;
    const unreadEntryPhase =
      historyPending &&
      active &&
      currentAgentId &&
      state.latchedDividerSessionAgentId !== currentAgentId
        ? unreadEntryPhaseFor(seenMarkerId)
        : 'none';
    const decision = evaluateDividerSessionLatch(state, {
      isActive: active,
      agentId: currentAgentId,
      snapshotPresent,
      awaitingSwitchBack,
      hydration,
      historyPending,
      unreadEntryPhase,
    });
    if (!decision.shouldLatch) return;
    untrack(() => {
      returnLanding = decision.state;
      appStore.dispatch(
        startDividerSession(
          currentAgentId,
          resolveNewMessagesDividerAnchor(
            $agentMessages$.map((message) => message.id),
            seenMarkerId,
          ),
        ),
      );
      const latched = selectDividerSession.select(appStore.state, currentAgentId);
      if (latched) {
        localLatchedDivider = { agentId: currentAgentId, session: latched };
      }
    });
  });
  // Rendered position comes ONLY from the latched anchor — later
  // lastSeenMessageId convergence never adds/moves/removes the divider. A
  // latched anchor no longer in the transcript (e.g. edit-and-regenerate
  // truncation) hides it without recomputing.
  const newMessagesDividerAnchorId = $derived(
    resolveLatchedDividerAnchor(
      $agentMessages$.map((message) => message.id),
      effectiveDividerSession?.anchorId ?? null,
    ),
  );
  // One-shot divider entry positioning once initial history completes.
  $effect(() => {
    const decision = evaluateDividerEntryScroll(returnLanding, {
      initialHistoryComplete: $initialHistory$?.complete === true,
      anchorId: newMessagesDividerAnchorId,
      hasCachedScrollRestore: cachedScrollRestoreTop !== null,
      shouldFollowBottom,
      showSearch: pauseAutoFollow,
    });
    if (!decision.shouldScroll) return;
    untrack(() => {
      returnLanding = decision.state;
      void scrollToNewMessagesDivider(decision.anchorId);
    });
  });

  // ── Unread entry hold while progressive initial history streams (§7.1) ──
  // Rows arrive newest-first, so until the seen-marker row lands every loaded
  // row is unseen and the reading point is the TOP of the loaded content.
  // Following the bottom here and only scrolling to the divider on completion
  // produced a late jump. Instead, entry holds the viewport at the top of the
  // loaded rows (follow off) while older unseen rows prepend; when the marker
  // row lands (the divider latches early, above) it settles ONCE: follow the
  // bottom when the unseen tail fits on screen, otherwise put the divider at
  // the top of the viewport. Completion then never re-scrolls. If the transfer
  // completes without the marker, a truncated transcript means the marker is
  // older than the initial window (stay at the oldest loaded unseen row); a
  // whole loaded transcript means a dangling marker (follow the bottom).
  // User scroll input, re-enabled follow (send, scroll-to-bottom), or search
  // release the hold. The captured marker is used throughout so a mark-seen
  // landing at completion cannot reclassify the entry.
  let unreadEntryHold = $state<{ marker: string } | null>(null);
  let unreadEntryHoldConsidered = false;
  $effect(() => {
    if (unreadEntryHoldConsidered || !$initialHistoryPending$ || $agentMessages$.length === 0)
      return;
    unreadEntryHoldConsidered = true;
    untrack(() => {
      const marker = seenMarkerId;
      // A remount (cached scroll) keeps the previous instance's position or
      // follow; a divider session already latched without an anchor (first
      // write wins) will never render a divider to settle on.
      const latched = effectiveDividerSession;
      if (
        !marker ||
        returnLanding.dividerEntryScrollApplied ||
        cachedScroll ||
        (latched && !latched.anchorId) ||
        pauseAutoFollow
      )
        return;
      const phase = unreadEntryPhaseFor(marker);
      if (phase !== 'marker-pending' && phase !== 'marker-loaded') return;
      unreadEntryHold = { marker };
      shouldFollowBottom = false;
      void tick().then(settleUnreadEntryHold);
    });
  });
  // Settle points while holding: the latched divider rendering, and transfer
  // completion.
  $effect(() => {
    if (!unreadEntryHold) return;
    if (!newMessagesDividerAnchorId && !effectiveDividerSession && $initialHistoryPending$) return;
    void tick().then(settleUnreadEntryHold);
  });
  function releaseUnreadEntryHold() {
    unreadEntryHold = null;
    returnLanding = markDividerEntryScrollApplied(returnLanding);
  }
  function settleUnreadEntryHold() {
    const hold = unreadEntryHold;
    const container = scrollContainer;
    if (!hold || isComponentDestroyed || !container) return;
    if (shouldFollowBottom || pauseAutoFollow) {
      releaseUnreadEntryHold();
      return;
    }
    const phase = unreadEntryPhaseFor(hold.marker);
    if (phase === 'marker-pending') {
      container.scrollTop = 0;
      return;
    }
    if (phase === 'marker-beyond-window') {
      releaseUnreadEntryHold();
      return;
    }
    if (phase === 'none') {
      releaseUnreadEntryHold();
      shouldFollowBottom = true;
      followToBottom(container);
      return;
    }
    const target =
      container.querySelector<HTMLElement>('[data-new-messages-divider]') ??
      (newMessagesDividerAnchorId
        ? container.querySelector<HTMLElement>(
            `[data-message-id="${CSS.escape(newMessagesDividerAnchorId)}"]`,
          )
        : null);
    if (!target) {
      const anchor = newMessagesDividerAnchorId;
      const latched = effectiveDividerSession;
      if (anchor) {
        // Latched anchor whose turn is not rendered (virtualized): hand off
        // to the force-rendering entry scroll.
        releaseUnreadEntryHold();
        void scrollToNewMessagesDivider(anchor);
      } else if (latched) {
        // Latched without a (present) anchor — e.g. the live marker advanced
        // to the newest row mid-transfer: no divider will render, so enter
        // like a normal open.
        releaseUnreadEntryHold();
        shouldFollowBottom = true;
        followToBottom(container);
      } else if ($initialHistoryPending$) {
        // The early latch has not landed yet; its anchor change settles again.
        container.scrollTop = 0;
      } else if ($transcriptHydration$ === 'error') {
        releaseUnreadEntryHold();
      }
      // Otherwise the completion latch lands once hydration settles; the
      // divider-session change settles again.
      return;
    }
    releaseUnreadEntryHold();
    const containerRect = container.getBoundingClientRect();
    const targetOffsetTop =
      container.scrollTop + (target.getBoundingClientRect().top - containerRect.top);
    if (
      dividerVisibleWhenScrolledToBottom(
        targetOffsetTop,
        container.scrollHeight,
        container.clientHeight,
      )
    ) {
      shouldFollowBottom = true;
      followToBottom(container);
      return;
    }
    container.scrollTop = Math.min(
      targetOffsetTop,
      Math.max(0, container.scrollHeight - container.clientHeight),
    );
  }
  // One-shot guard: the cached scroll position is applied once on the first
  // transcript availability after remount, never again on later hydrations.
  let hasConsumedCachedScrollRestore = false;
  // Retry budget once the container has rendered but is still shorter than
  // the cached position (rows still streaming in / late layout).
  const CACHED_SCROLL_RESTORE_MAX_ATTEMPTS = 60;
  let cachedScrollRestoreAttempts = 0;
  let cachedScrollRestoreRetryFrame: number | null = null;
  $effect(() => {
    if (isActive && !$initialHistoryPending$) {
      if (cachedScrollRestoreTop !== null && !hasConsumedCachedScrollRestore)
        scheduleCachedScrollRestoreRetry();
      return;
    }
    if (cachedScrollRestoreRetryFrame !== null) {
      cancelAnimationFrame(cachedScrollRestoreRetryFrame);
      cachedScrollRestoreRetryFrame = null;
    }
    return () => {
      if (cachedScrollRestoreRetryFrame !== null)
        cancelAnimationFrame(cachedScrollRestoreRetryFrame);
    };
  });
  function scheduleCachedScrollRestoreRetry() {
    if (!isActive || cachedScrollRestoreRetryFrame !== null) return;
    cachedScrollRestoreRetryFrame = requestAnimationFrame(() => {
      cachedScrollRestoreRetryFrame = null;
      if (!isActive || isComponentDestroyed) return;
      applyCachedScrollRestore();
    });
  }
  // Reapply the previous instance's scroll position (see cachedScrollRestoreTop
  // above). Returns true when the cached position was consumed.
  function applyCachedScrollRestore(): boolean {
    if (
      !isActive ||
      $initialHistoryPending$ ||
      cachedScrollRestoreTop === null ||
      hasConsumedCachedScrollRestore
    )
      return false;
    // Not consumed until the container is bound, so a premature call cannot
    // silently drop the cached position.
    if (!scrollContainer) return false;
    // Never apply (and consume) against an unrendered (skeleton/collapsed)
    // or still-short container: the browser clamps the write to ~0 and the
    // panel would land at the top of the transcript. Retry on animation
    // frames until the transcript can hold the position. While the container
    // has not rendered at all (zero client height) the retry keeps waiting;
    // once rendered, the bounded budget ends with a clamped apply — the
    // content is then genuinely shorter (e.g. pruned scrollback rows) and
    // the nearest valid position is the correct landing.
    const maxScrollTop = scrollContainer.scrollHeight - scrollContainer.clientHeight;
    if (maxScrollTop < cachedScrollRestoreTop) {
      const rendered = scrollContainer.clientHeight > 0;
      if (!rendered || cachedScrollRestoreAttempts < CACHED_SCROLL_RESTORE_MAX_ATTEMPTS) {
        // The switch-back skeleton is not the transcript: wait it out
        // without spending the budget.
        if (rendered && !deferTranscriptReveal) cachedScrollRestoreAttempts += 1;
        scheduleCachedScrollRestoreRetry();
        return false;
      }
    }
    hasConsumedCachedScrollRestore = true;
    // The unread-divider entry scroll is superseded — the user already had a
    // deliberate reading position when the panel was unmounted.
    returnLanding = markDividerEntryScrollApplied(returnLanding);
    scrollContainer.scrollTop = cachedScrollRestoreTop;
    return true;
  }
  // The deferred restore must never fire after the user has started
  // scrolling: while the transcript is still shorter than the cached
  // position (rows streaming in / LazyTurn placeholders under-reporting
  // height) the retry loop stays pending, and a late apply would yank the
  // viewport away from the position the user just chose.
  function cancelPendingCachedScrollRestore() {
    if (cachedScrollRestoreTop === null || hasConsumedCachedScrollRestore) return;
    hasConsumedCachedScrollRestore = true;
    if (cachedScrollRestoreRetryFrame !== null) {
      cancelAnimationFrame(cachedScrollRestoreRetryFrame);
      cachedScrollRestoreRetryFrame = null;
    }
  }
  // First user-initiated scroll intent cancels the pending restore: wheel,
  // touch, or a pointer grab on the scrollbar track (a pointerdown on the
  // container itself with offsetX past the content box — clientWidth
  // excludes the scrollbar gutter). Plain clicks inside the content are not
  // scroll intents.
  $effect(() => {
    const container = scrollContainer;
    if (!isActive || !container) return;
    const cancel = () => {
      returnLanding = recordReturnLandingUserInput(returnLanding, {
        initialHistoryPending: $initialHistoryPending$,
      });
      unreadEntryHold = null;
      cancelPendingCachedScrollRestore();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === container && event.offsetX >= container.clientWidth) {
        cancel();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (RETURN_LANDING_SCROLL_KEYS.has(event.key)) {
        returnLanding = recordReturnLandingUserInput(returnLanding);
      }
    };
    container.addEventListener('wheel', cancel, { passive: true });
    container.addEventListener('touchstart', cancel, { passive: true });
    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('keydown', onKeyDown);
    return () => {
      container.removeEventListener('wheel', cancel);
      container.removeEventListener('touchstart', cancel);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('keydown', onKeyDown);
    };
  });

  // ── Return landing reveal and safety net ──
  // From the reveal until the first user scroll input, a safety net moves a
  // blank viewport to the landing target and records a persisted breadcrumb.
  const RETURN_LANDING_SCROLL_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    ' ',
  ]);
  const TAB_RETURN_RESTORE_MAX_ATTEMPTS = 30;

  // Reveal: drives the return-landing state machine through gate, snapshot,
  // settle, divider latch, and throttled selector propagation to `revealed`.
  $effect(() => {
    const container = scrollContainer;
    const active = isActive;
    const currentAgentId = agentId;
    const hasContent = hasTranscriptContent;
    const revealPending = switchBackRevealPending;
    const awaitingSwitchBack = $awaitingSwitchBackSnapshot$;
    const snapshotPresent = $transcriptSnapshotMeta$ !== undefined;
    const historyPending = $initialHistoryPending$;
    const hydration = $transcriptHydration$;
    const dividerSessionInSelector = effectiveDividerSession;
    const state = returnLanding;
    if (!state.landing || state.landing.phase === 'revealed') return;
    untrack(() => {
      const dividerSessionInStore = currentAgentId
        ? selectDividerSession.select(appStore.state, currentAgentId)
        : null;
      const step = stepReturnLandingReveal(state, {
        isActive: active,
        agentId: currentAgentId,
        hasContainer: Boolean(container),
        hasTranscriptContent: hasContent,
        switchBackRevealPending: revealPending,
        awaitingSwitchBack,
        snapshotPresent,
        historyPending,
        hydration,
        dividerSessionInSelector,
        dividerSessionInStore,
      });
      if (step.state !== state) {
        returnLanding = step.state;
      }
      if (!step.revealed) return;
      const landingId = step.landing.id;
      void tick().then(() => {
        if (isComponentDestroyed || !isActive) return;
        const resolved = resolveRevealedReturnLanding(returnLanding, landingId, {
          newMessagesDividerAnchorId,
          showSearch: pauseAutoFollow,
          transcriptDetached,
        });
        if (resolved.state !== returnLanding) {
          returnLanding = resolved.state;
        }
        if (resolved.action === 'none') return;
        if (resolved.action === 'scroll-to-divider-instant') {
          void scrollToNewMessagesDivider(resolved.anchorId, { instant: true });
          return;
        }
        if (resolved.shouldFollowBottom !== undefined) {
          shouldFollowBottom = resolved.shouldFollowBottom;
        }
        applyReturnLanding(landingId, 0);
      });
      scheduleReturnSafetyNet({
        now: () => performance.now(),
        schedule: (fn, ms) => {
          returnLandingTimers.push(setTimeout(fn, ms));
        },
        check: (settling) => {
          if (!isReturnLandingActive(returnLanding, landingId)) return 'stop';
          runReturnSafetyNet(landingId, settling);
          return 'continue';
        },
        onEnd: () => {
          if (returnLanding.landing?.id === landingId) cancelReturnLanding();
        },
      });
    });
  });

  function isReturnLandingCurrent(landingId: number): HTMLElement | null {
    const container = scrollContainer;
    return container &&
      isActive &&
      !isComponentDestroyed &&
      isReturnLandingActive(returnLanding, landingId)
      ? container
      : null;
  }

  function applyReturnLanding(landingId: number, attempts: number) {
    const container = isReturnLandingCurrent(landingId);
    const landing = returnLanding.landing;
    if (!container || !landing || landing.id !== landingId) return;
    if (landing.restoreTop !== null) {
      const decision = resolveTabReturnRestore({
        restoreTop: landing.restoreTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        attempts,
        maxAttempts: TAB_RETURN_RESTORE_MAX_ATTEMPTS,
      });
      if (decision === 'wait') {
        returnLandingRestoreFrame = requestAnimationFrame(() => {
          returnLandingRestoreFrame = null;
          applyReturnLanding(landingId, attempts + 1);
        });
        return;
      }
      if (decision === 'restore') {
        container.scrollTop = landing.restoreTop;
        return;
      }
      if (transcriptDetached) {
        container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
        return;
      }
      shouldFollowBottom = true;
    }
    // A latched divider is landed by the one-shot entry scroll.
    if (newMessagesDividerAnchorId && !returnLanding.dividerEntryScrollApplied) return;
    if (shouldFollowBottom && !transcriptDetached && !pauseAutoFollow) followToBottom(container);
  }

  function viewportHasMessageRow(container: HTMLElement): boolean {
    const box = container.getBoundingClientRect();
    for (const row of container.querySelectorAll<HTMLElement>(
      '[data-message-id], [data-request-background-group]',
    )) {
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom - 1) return true;
    }
    return false;
  }

  function returnDividerPosition(container: HTMLElement): ReturnDividerPosition {
    const divider = container.querySelector<HTMLElement>('[data-new-messages-divider]');
    if (!isVisibleInScrollContainer(container, divider)) return 'none';
    const box = container.getBoundingClientRect();
    const rect = divider.getBoundingClientRect();
    if (rect.bottom <= box.top) return 'above';
    if (rect.top >= box.bottom) return 'below';
    return 'visible';
  }

  function runReturnSafetyNet(landingId: number, settling: boolean) {
    const container = scrollContainer;
    const landing = returnLanding.landing;
    if (!container || !isActive || isComponentDestroyed || !landing || landing.id !== landingId)
      return;
    const cacheRestorePending = cachedScrollRestoreTop !== null && !hasConsumedCachedScrollRestore;
    const fetching = {
      older: $fetchingOlderHistory$ || (daemonCondensedActive && $condensedTimeline$.fetchingOlder),
      gap: $fetchingGapFill$ || (daemonCondensedActive && $condensedTimeline$.fetchingNewer),
      seek:
        $fetchingHistorySeek$ ||
        seekLandingPending ||
        (daemonCondensedActive &&
          ($condensedTimeline$.fetchingSeek || pendingCondensedReturnToTail !== null)),
    };
    const busy =
      switchBackRevealPending ||
      fetching.older ||
      fetching.gap ||
      fetching.seek ||
      pauseAutoFollow ||
      cacheRestorePending ||
      returnLandingRestoreFrame !== null;
    const divider = returnDividerPosition(container);
    const hasVisibleRow = viewportHasMessageRow(container);
    const correction = decideReturnCorrection({
      kind: landing.kind,
      settling,
      userScrolled: landing.userScrolled,
      busy,
      following: shouldFollowBottom,
      hasVisibleRow,
      divider,
    });
    if (correction === 'none') return;
    const breadcrumb = consumeReturnLandingBreadcrumb(returnLanding, landingId);
    if (breadcrumb.shouldRecord) {
      returnLanding = breadcrumb.state;
      // i18n-ignore (internal diagnostic event name)
      persistedLogger.warn(LogCategory.AGENT, 'chat-return-landing-correction', {
        correction,
        returnKind: landing.kind,
        returnPath: landing.path,
        awayMs: landing.awayMs,
        following: shouldFollowBottom,
        hasVisibleRow,
        divider,
        skeleton: deferTranscriptReveal,
        cacheRestorePending,
        tabRestoreTop: landing.restoreTop,
        unreadEntryHold: unreadEntryHold !== null,
        scrollTop: Math.round(container.scrollTop),
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        spacerAbove: Math.round(virtualSpacerHeight),
        spacerBelow: Math.round(virtualSpacerBelowHeight),
        fetching,
      });
    }
    if (unreadEntryHold) releaseUnreadEntryHold();
    const rawDivider = container.querySelector<HTMLElement>('[data-new-messages-divider]');
    const dividerElement = isVisibleInScrollContainer(container, rawDivider) ? rawDivider : null;
    if (correction === 'divider' && dividerElement) {
      beginScrollNavigation();
      const box = container.getBoundingClientRect();
      const targetOffsetTop =
        container.scrollTop + (dividerElement.getBoundingClientRect().top - box.top);
      container.scrollTop = dividerEntryScrollTop(
        targetOffsetTop,
        container.clientHeight,
        container.scrollHeight,
      );
      return;
    }
    if (transcriptDetached) {
      container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      return;
    }
    shouldFollowBottom = true;
    followToBottom(container);
  }
  // A cache write must record a real, user-held reading position: never
  // while this instance's own cached restore is still pending (until it is
  // consumed the current scrollTop is not user-chosen), and — away from the
  // bottom — never from a collapsed/unrendered container, whose clamped
  // scrollTop of ~0 would overwrite a useful cached position and land the
  // next mount at the top. With follow engaged the recorded scrollTop is
  // ignored on restore, so container dimensions do not matter.
  function canRecordChatScroll(isFollowing: boolean): boolean {
    if (!scrollContainer) return false;
    if (cachedScrollRestoreTop !== null && !hasConsumedCachedScrollRestore) return false;
    if (!isFollowing && scrollContainer.scrollHeight <= scrollContainer.clientHeight) return false;
    // Stop-looking boundary (workspace switch / tab close): the boundary
    // saga clears the cache and ends this agent's divider session in the
    // same dispatch tick, BEFORE Svelte's teardown flush destroys this
    // panel. When the session this instance latched has ended, this is a
    // boundary teardown — not a column-windowing remount — and recording
    // would repopulate the entry the boundary just cleared, so the next
    // entry would restore a stale position instead of following the entry
    // policy (bottom / divider).
    if (
      hasLatchedDividerSessionEnded(
        returnLanding,
        agentId,
        agentId ? selectDividerSession.select(appStore.state, agentId) : null,
      )
    ) {
      return false;
    }
    return true;
  }
  const auggieSessionId = $derived(transcriptStructure.latestAuggieSessionId);
  const totalTurnCount = $derived(transcriptStructure.userTurnCount);

  // PERF: Enable lazy loading only for larger conversations, latched across
  // background older-history prepends (see nextLazyMode). The decision crosses
  // on either the user-turn count OR the total message count (currentCount) so
  // assistant-heavy transcripts (Chief-of-staff threads) virtualize despite a
  // low turn count. Chief threads use a lower message threshold so their
  // assistant-heavy transcripts engage virtualization much sooner. Mutating the
  // plain (non-$state) tracker inside the derived is safe: re-evaluation with
  // unchanged inputs is idempotent (`unchanged` → latch), and deriveds are
  // lazy, so the latch is best-effort — a prepend coalesced with an append into
  // one observed transition recomputes from the threshold, failing open to the
  // pre-latch behavior. Do not make the tracker stateful.
  let lazyModeTracker = INITIAL_LAZY_MODE_TRACKER;
  const shouldUseLazyLoading = $derived.by(() => {
    const structural = transcriptStructure.structuralMessages;
    const currentCount = structural.length;
    const currentNewestId = structural[currentCount - 1]?.id;
    const messageThreshold = isChiefWorkspace ? CHIEF_LAZY_MESSAGE_THRESHOLD : undefined;
    lazyModeTracker = nextLazyMode(
      lazyModeTracker,
      currentCount,
      currentNewestId,
      totalTurnCount,
      messageThreshold,
    );
    return lazyModeTracker.mode;
  });

  $effect(() => {
    if (pendingConversationMessages.length === 0) return;
    tick().then(() => {
      if (isComponentDestroyed) return;
      const started = startPendingSendTransitions();
      if (!started && scrollContainer && shouldFollowBottom && !pauseAutoFollow)
        followToBottom(scrollContainer);
    });
  });

  // Track previous message count and newest row to detect new messages and to
  // distinguish appended NEW messages from the background older-history
  // prepend (list grew, newest row unchanged), which must stay scroll-neutral.
  let previousMessageCount = $state(0);
  let previousNewestMessageId: string | undefined = undefined;

  // Auto-scroll to bottom when new messages are added and shouldFollowBottom is true
  $effect(() => {
    const currentCount = activeMessages.length;
    const currentNewestId = activeMessages[currentCount - 1]?.id;
    // Scroll to bottom when:
    // 1. New message added AND following is enabled, OR
    // 2. First message added (transition from empty to non-empty) - always scroll to show the new content
    const isFirstMessage = previousMessageCount === 0 && currentCount > 0;
    const hasNewMessages =
      currentCount > previousMessageCount &&
      !isOlderHistoryPrepend(
        previousMessageCount,
        previousNewestMessageId,
        currentCount,
        currentNewestId,
      );
    if (hasNewMessages) {
      const decision = untrack(() =>
        decideNewMessagesScroll(returnLanding, {
          isFirstMessage,
          shouldFollowBottom,
          initialHistoryPending: $initialHistoryPending$,
          hasPendingCachedScrollRestore:
            cachedScrollRestoreTop !== null && !hasConsumedCachedScrollRestore,
          hasUnreadEntryHold: unreadEntryHold !== null,
          newMessagesDividerAnchorId,
        }),
      );
      if (decision.action === 'restore-cached') {
        tick().then(() => {
          if (isComponentDestroyed) return;
          applyCachedScrollRestore();
        });
      } else if (decision.action === 'scroll-to-divider') {
        returnLanding = decision.state;
        void scrollToNewMessagesDivider(decision.anchorId);
      } else {
        if (decision.enableFollow) {
          shouldFollowBottom = true;
        }
        const shouldScroll = decision.action === 'follow-bottom';
        tick().then(() => {
          // Guard against component destruction during tick
          if (isComponentDestroyed) return;
          const startedTransition = startPendingSendTransitions();
          if (!startedTransition && scrollContainer && shouldScroll && !pauseAutoFollow)
            followToBottom(scrollContainer);
        });
      }
    }
    previousMessageCount = currentCount;
    previousNewestMessageId = currentNewestId;
  });

  // Helper functions for O(1) lookups
  function getMessageIndex(messageId: string): number {
    return transcriptStructure.messageIndexById.get(messageId) ?? -1;
  }

  function getMessageTurnNumber(messageId: string): number {
    return transcriptStructure.assistantTurnNumberById.get(messageId) ?? 0;
  }

  // A turn notice the transcript renders (mirrors the notice rows below).
  function isRenderedTurnNotice(notice: AgentMessage): boolean {
    return Boolean(
      getModelChangeNotice(notice) ||
      getEffortChangeNotice(notice) ||
      getProviderRehomedNotice(notice),
    );
  }

  // Compute the turn structure and both virtualization/search indexes in one
  // transcript pass rather than regrouping each date bucket for every consumer.
  let previousResponseOwner: string | undefined;
  let previousResponseKeys: ReadonlyMap<string, string> | undefined;
  let previousLiveTimelineOwner: string | undefined;
  let previousLiveTimelineKeys: ReadonlyMap<string, string> | undefined;
  const livePromotedMessageIds = $derived(
    new Set([
      ...pendingProposalRefs.map((proposal) => proposal.messageId),
      ...(pendingQuestions ? [pendingQuestions.messageId] : []),
    ]),
  );
  const liveVisibleMessageIds = $derived(
    activeSelectionQuote?.messageIds.length
      ? new Set([...livePromotedMessageIds, ...activeSelectionQuote.messageIds])
      : livePromotedMessageIds,
  );
  const liveQuotedMessageIds = $derived(
    activeSelectionQuote?.messageIds.length ? new Set(activeSelectionQuote.messageIds) : undefined,
  );
  const liveTimelineStreaming = $derived(
    !transcriptDetached && $agentSessionIsStreaming$ && !pendingStatusMessageId,
  );
  const liveParentAgentId = $derived(
    $agentSession$ ? agentDelegationParentOf($agentSession$) : null,
  );
  const trailingBoundaryMessage = $derived(
    transcriptDetached ? $historySegmentMeta$.trailingBoundaryMessage : undefined,
  );
  // A detached window has newer rows below it. Skip trailing closing-answer
  // lifting unless the pruned row immediately below is known to start a new request.
  const trailingScopeOpen = $derived(
    transcriptDetached &&
      !(
        trailingBoundaryMessage &&
        isTimelineRequestMessage(trailingBoundaryMessage, {
          parentAgentId: liveParentAgentId,
          promotedMessageIds: livePromotedMessageIds,
          isInitialMessage: false,
        })
      ),
  );
  const trailingReplyTruncated = $derived(
    daemonCondensedActive
      ? false
      : transcriptDetached &&
          !!trailingBoundaryMessage &&
          (trailingBoundaryMessage.role === 'assistant' ||
            trailingBoundaryMessage.role === 'tool') &&
          !livePromotedMessageIds.has(trailingBoundaryMessage.id),
  );
  const liveTimeline = $derived.by((): LiveRequestTimelineEntry[] => {
    if (daemonCondensedProjection) {
      return failureTranscript.collapsedMessageIds.size === 0
        ? daemonCondensedProjection.entries
        : daemonCondensedProjection.entries.filter(
            (entry) =>
              entry.kind !== 'notice' ||
              !failureTranscript.collapsedMessageIds.has(entry.message.id),
          );
    }
    const liveTail = liveStreamingTailMessage;
    const entries = projectLiveRequestTimeline(
      uniqueByKey(
        'ChatPanel.liveTimelineMessages',
        groupedMessages
          .flatMap((group) => group.messages)
          .filter((message) => !failureTranscript.collapsedMessageIds.has(message.id))
          .map((message) => (liveTail && message.id === liveTail.id ? liveTail : message)),
        (message) => message.id,
      ),
      {
        promotedMessageIds: livePromotedMessageIds,
        parentAgentId: liveParentAgentId,
        hasOlder: !conversationStartLoaded,
        previousEntryKeys:
          previousLiveTimelineOwner === agentId ? previousLiveTimelineKeys : undefined,
      },
    );
    previousLiveTimelineOwner = agentId;
    previousLiveTimelineKeys = new Map(
      entries.flatMap((entry) => {
        const sources =
          entry.kind === 'reply'
            ? entry.messages
            : entry.kind === 'updates'
              ? entry.sections.flatMap((section) => [section.input, ...section.messages])
              : [entry.message];
        return sources.map((message) => [message.id, entry.id] as const);
      }),
    );
    // Keys come from the unlifted timeline: a lifted reply keeps its updates row's identity.
    return surfaceUpdateReplies(entries, {
      streaming: liveTimelineStreaming,
      reasoningAsText,
      hasNewerRows: trailingScopeOpen,
    });
  });
  // Runtime fallback when a tray click cannot reach an inline question card.
  let inlineQuestionFallbackMessageId = $state<string | null>(null);
  $effect(() => {
    void agentId;
    if (
      inlineQuestionFallbackMessageId &&
      (!$condensed$ || pendingQuestions?.messageId !== inlineQuestionFallbackMessageId)
    ) {
      inlineQuestionFallbackMessageId = null;
    }
  });
  const inlinePendingQuestionMessageId = $derived.by(() => {
    if (!$condensed$ || !pendingQuestions) return null;
    const messageId = pendingQuestions.messageId;
    if (inlineQuestionFallbackMessageId === messageId) return null;
    if (
      daemonCondensedProjection?.failureRunsByAnchor.has(messageId) ||
      failureTranscript.runsByAnchor.has(messageId)
    ) {
      return null;
    }
    return isMessageRenderedInlineInLiveTimeline(liveTimeline, messageId) ? messageId : null;
  });
  const liveAgentRequestIds = $derived(
    new Set(
      liveTimeline.flatMap((entry) =>
        entry.kind === 'request' && entry.fromAgent ? [entry.message.id] : [],
      ),
    ),
  );
  const conversationTurnIndex = $derived.by(() => {
    const indexed = indexConversationTurns(groupedMessages, {
      humanResponse: $condensed$,
      previousResponseKeys:
        $condensed$ && previousResponseOwner === agentId ? previousResponseKeys : undefined,
      keepMessageId: newMessagesDividerAnchorId,
    });
    previousResponseOwner = agentId;
    previousResponseKeys = $condensed$ ? indexed.turnKeyByMessageId : undefined;
    return indexed;
  });
  // Responses have one keyed parent across date buckets and history segments.
  // Moving a response into an older date when pages join must not remount it.
  const conversationRenderItems = $derived(
    conversationTurnIndex.groups.flatMap((indexedGroup, groupIndex) =>
      indexedGroup.turns.map((turn, turnIndex) => ({
        kind: 'turn' as const,
        key: getConversationTurnKey(turn, indexedGroup.group.groupKey, groupIndex, turnIndex, {
          humanResponse: $condensed$,
        }),
        indexedGroup,
        groupIndex,
        turnIndex,
        turn,
      })),
    ),
  );
  const hydrationMessages = $derived.by((): HydrationMessage[] =>
    conversationTurnIndex.groups
      .flatMap(({ turns }) =>
        turns.flatMap((turn) => [
          ...(turn.userMessage ? [turn.userMessage] : []),
          ...turn.bodyMessages,
        ]),
      )
      .map(({ id, role }) => ({ id, role })),
  );

  const lastConversationTurn = $derived.by((): ConversationTurn | null => {
    if (transcriptDetached) return null;
    return (
      conversationTurnIndex.groups.findLast(({ turns }) => turns.length > 0)?.turns.at(-1) ?? null
    );
  });
  const sharedResponseIsWorking = $derived(
    $condensed$ &&
      !transcriptDetached &&
      $agentSessionIsStreaming$ &&
      !pendingStatusMessageId &&
      hasLiveRequestTimelineWorkingIndicator(liveTimeline, {
        isStreaming: liveTimelineStreaming,
        liveMessageId: lastGroupedAssistantMessageId,
      }),
  );

  // Hide the aggregate file-changes row when it merely duplicates the last
  // turn's per-turn row (same set of changed file paths)
  const showAggregateFileChangesSummary = $derived.by(() => {
    return (
      transcriptStructure.assistantMessageIds.length > 1 &&
      !isAggregateFileChangesRedundant(activeMessages)
    );
  });

  const showEndOfListStreamingStatus = $derived(
    $condensed$
      ? hasTranscriptContent &&
          shouldShowPendingAssistantStatus({
            isStreaming: $agentSessionIsStreaming$,
            isProcessing: $agentIsResponding$,
            error: turnFailureError,
            modelUnavailable: $chatModelUnavailable$,
          })
      : shouldShowEndOfListStreamingStatus({
          isStreaming: $agentSessionIsStreaming$,
          isProcessing: $agentIsResponding$,
          error: $chatError$,
          modelUnavailable: $chatModelUnavailable$,
          hasMessages: activeMessages.length > 0,
          lastTurnHasAssistantMessages: (lastConversationTurn?.assistantMessages.length ?? 0) > 0,
          lastAssistantMessageIsStreaming:
            $agentSessionIsStreaming$ && (lastConversationTurn?.assistantMessages.length ?? 0) > 0,
        }),
  );

  // PERF: Pre-compute global turn index map for lazy loading decisions
  // Maps turnKey (userMessageId or `group-${groupIndex}-turn-${turnIndex}`) to global index
  const globalTurnIndexMap = $derived(conversationTurnIndex.globalIndexByTurnKey);
  const autoCommitTurnByFinalAssistantId = $derived.by(() => {
    const turns = new Map<string, number>();
    for (const item of conversationRenderItems) {
      if (item.kind !== 'turn') continue;
      const lastAssistant = item.turn.assistantMessages.at(-1);
      const index = globalTurnIndexMap.get(item.key);
      if (lastAssistant && index !== undefined) turns.set(lastAssistant.id, index);
    }
    return turns;
  });

  // Map each messageId to its enclosing turnKey. Used by allSearchMatches so that
  // matches in virtualized message placeholders can be force-rendered during search.
  const messageIdToTurnKey = $derived(conversationTurnIndex.turnKeyByMessageId);
  function isMessageRenderedInCurrentWindow(messageId: string): boolean {
    if (daemonCondensedActive) {
      return daemonCondensedProjection?.renderedMessageIds.has(messageId) ?? false;
    }
    return messageIdToTurnKey.has(messageId);
  }
  const messageIdToResponseKey = $derived.by(() => {
    const keys = new Map<string, MessageResponseDisclosurePaths>();
    if ($condensed$) {
      const cutoff = liveTimeline.findLastIndex((entry) => entry.kind === 'request');
      let historyId = `leading-${liveTimeline[0]?.id}`;
      for (const [index, entry] of liveTimeline.entries()) {
        if (entry.kind === 'request') historyId = entry.id;
        const history = index < cutoff ? historyDisclosurePath(historyId) : undefined;
        if (entry.kind === 'reply') {
          for (const message of entry.messages)
            keys.set(message.id, { activity: responseDisclosurePath(entry.id), history });
        } else if (entry.kind === 'updates' && entry.daemonGroup) {
          const { item, headers, sectionMessagesByKey } = entry.daemonGroup;
          const sections =
            item.visibleUpdateCount === 1 && item.singleSection
              ? [item.singleSection]
              : (headers?.sections ?? []);
          for (const section of sections) {
            const rangeKey = condensedRangeKey(section.startSeq, section.endSeq);
            const sectionMessages = sectionMessagesByKey[rangeKey]?.messages ?? [];
            for (const message of sectionMessages) {
              keys.set(message.id, {
                activity: responseDisclosurePath(section.id),
                events: backgroundUpdateSectionPath(item.id, section.id),
                history,
              });
            }
          }
          if (item.liveSection && !keys.has(item.liveSection.message.id)) {
            const nextEntry = liveTimeline[index + 1];
            const surfacedIds = item.surfacedSectionIds?.length
              ? new Set(item.surfacedSectionIds)
              : null;
            const liveTailBelowSurfaced =
              nextEntry?.kind === 'reply' &&
              Boolean(nextEntry.surfacedFrom) &&
              (surfacedIds === null || surfacedIds.has(nextEntry.surfacedFrom!));
            keys.set(item.liveSection.message.id, {
              activity: responseDisclosurePath(
                liveTailBelowSurfaced
                  ? `surfaced-${item.liveSection.id}`
                  : liveUpdateReplyId(item.id),
              ),
              history,
            });
          }
        } else if (entry.kind === 'updates') {
          for (const section of entry.sections)
            for (const message of [section.input, ...section.messages])
              keys.set(message.id, {
                activity: responseDisclosurePath(section.id),
                events: backgroundUpdateSectionPath(entry.id, section.id),
                history,
              });
        } else if (history) {
          keys.set(entry.message.id, { history });
        }
      }
      return keys;
    }
    return keys;
  });

  let offscreenPendingProposalMessageId = $state<string | null>(null);

  // The card a ref points at, by key: the pending wrapper InlineProposal tags
  // with its daemon-parity key (id or title, so id-less cards resolve to the
  // right card, not the message's first one), else an exact applyToolCallId.
  function findPendingProposalCardByKey(
    message: HTMLElement,
    ref: PendingProposalRef,
    claimed: Set<Element> = new Set(),
  ): HTMLElement | null {
    const unclaimed = (selector: string) =>
      Array.from(message.querySelectorAll<HTMLElement>(selector)).find(
        (candidate) => !claimed.has(candidate),
      ) ?? null;
    const key = CSS.escape(ref.proposalId);
    return (
      unclaimed(`[data-pending-proposal-key="${key}"]`) ??
      unclaimed(`[data-apply-tool-call-id="${key}"]`)
    );
  }

  function findPendingProposalCard(
    message: HTMLElement,
    ref: PendingProposalRef,
    claimed: Set<Element> = new Set(),
  ): HTMLElement | null {
    return (
      findPendingProposalCardByKey(message, ref, claimed) ??
      Array.from(message.querySelectorAll<HTMLElement>('[data-proposal-kind]')).find(
        (candidate) => !claimed.has(candidate),
      ) ??
      null
    );
  }

  // The condensed view lists pending proposals in the composer watch tray
  // instead of floating a pill over the transcript.
  const watchTrayShown = $derived($condensed$ && !!workspace?.id && showTranscriptUtilityCard);
  const trayProposalKey = (ref: PendingProposalRef) => `${ref.messageId}:${ref.proposalId}`;
  const isRefDismissalUndoable = (ref: PendingProposalRef) =>
    isProposalDismissalUndoable(
      $proposalLifecycleMap$?.[agentScopedProposalKey(agentId, ref.proposalId)],
    );
  // A dismissed proposal keeps its place in the tray while Undo is on offer.
  const trayProposalRefs = $derived.by(() => {
    if (!watchTrayShown) return EMPTY_PENDING_PROPOSAL_REFS;
    if (!pendingProposalRefs.some(isRefDismissalUndoable)) return openPendingProposalRefs;
    const open = new Set(openPendingProposalRefs.map(trayProposalKey));
    return pendingProposalRefs.filter(
      (ref) => open.has(trayProposalKey(ref)) || isRefDismissalUndoable(ref),
    );
  });
  const trayProposalTitles$ = $derived(selectPendingProposalTitles(agentId, trayProposalRefs));
  const trayProposals = $derived(
    uniqueByKey(
      'ChatPanel.trayProposals',
      trayProposalRefs.map((ref, index) => ({
        key: trayProposalKey(ref),
        title: $trayProposalTitles$[index] || m.chat_watchTray_proposalFallback_label(),
        dismissed: isRefDismissalUndoable(ref),
      })),
      (proposal) => proposal.key,
    ),
  );
  // Questions answered at their source message scroll away as updates arrive;
  // the composer surface is always in view and needs no tray entry.
  const trayQuestions = $derived(
    uniqueByKey(
      'ChatPanel.trayQuestions',
      watchTrayShown && inlinePendingQuestionMessageId && pendingQuestions
        ? pendingQuestions.questions.map((question) => ({
            key: question.attachmentId,
            title: question.question,
          }))
        : [],
      (question) => question.key,
    ),
  );

  // Watch pending turns against the transcript viewport. The persistent
  // LazyTurn shell survives content hydration changes, so observation does
  // not go stale when a card is replaced by a placeholder and restored.
  $effect(() => {
    const refs = openPendingProposalRefs;
    const root = scrollContainer;
    if (!isActive || !root || refs.length === 0) {
      offscreenPendingProposalMessageId = null;
      return;
    }
    void activeMessages;
    void $pendingProposalRecovery$;
    void $proposalLifecycleMap$;

    const retainedMessageId = untrack(() => offscreenPendingProposalMessageId);
    if (retainedMessageId && !refs.some((ref) => ref.messageId === retainedMessageId)) {
      offscreenPendingProposalMessageId = null;
    }

    let disposed = false;
    let observer: IntersectionObserver | null = null;
    tick().then(() => {
      if (disposed || !isActive || scrollContainer !== root) return;
      const refKeysByTarget = new Map<Element, string[]>();
      const visibility = new Map<string, boolean>();
      const claimed = new Set<Element>();
      const recovered = $pendingProposalRecovery$;
      for (const ref of refs) {
        const refKey = `${ref.messageId}\u0000${ref.proposalId}`;
        const message = root.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(ref.messageId)}"]`,
        );
        let target = message?.closest<HTMLElement>('[data-lazy-turn-key]') ?? null;
        if (!target) {
          const turnKey = messageIdToTurnKey.get(ref.messageId);
          target = turnKey
            ? root.querySelector<HTMLElement>(`[data-lazy-turn-key="${CSS.escape(turnKey)}"]`)
            : null;
        }
        if (!target && message) target = findPendingProposalCard(message, ref, claimed);
        if (!target) {
          const recoveredEntry = recovered?.[ref.messageId];
          if (
            recoveredEntry?.status === 'found' &&
            recoveredEntry.proposals?.some((entry) => entry.proposalId === ref.proposalId)
          ) {
            visibility.set(refKey, false);
          }
          continue;
        }
        claimed.add(target);
        refKeysByTarget.set(target, [...(refKeysByTarget.get(target) ?? []), refKey]);
      }
      if (refKeysByTarget.size === 0 || typeof IntersectionObserver === 'undefined') {
        offscreenPendingProposalMessageId =
          refs.find((ref) => visibility.get(`${ref.messageId}\u0000${ref.proposalId}`) === false)
            ?.messageId ?? null;
        return;
      }
      // Keep the last observation until the replacement observer samples;
      // clearing it here resizes the transcript on every streamed update.
      observer = new IntersectionObserver(
        (entries) => {
          if (disposed) return;
          for (const entry of entries) {
            for (const refKey of refKeysByTarget.get(entry.target) ?? []) {
              visibility.set(refKey, entry.isIntersecting);
            }
          }
          offscreenPendingProposalMessageId =
            refs.find((ref) => visibility.get(`${ref.messageId}\u0000${ref.proposalId}`) === false)
              ?.messageId ?? null;
        },
        { root, threshold: 0.01 },
      );
      for (const target of refKeysByTarget.keys()) observer.observe(target);
    });

    return () => {
      disposed = true;
      observer?.disconnect();
    };
  });

  const autoCommitConsumerId = `auto-commit:${crypto.randomUUID()}`;
  const autoCommitRead$ = selectGitRead(workspaceIdStore, autoCommitConsumerId);
  const autoCommitStatuses = $derived(
    $autoCommitRead$?.result?.kind === 'autoCommitStatus' ? $autoCommitRead$.result.statuses : [],
  );
  $effect(() => {
    if (!isActive || !workspace?.id || !agentId) return;
    const wsId = workspace.id;
    const requestId = crypto.randomUUID();
    appStore.dispatch(
      gitReadRequested(wsId, autoCommitConsumerId, requestId, {
        kind: 'autoCommitStatus',
        agentId,
      }),
    );
    return () => {
      appStore.dispatch(releaseGitRead(wsId, autoCommitConsumerId, requestId));
    };
  });

  // Get tasks assigned to this agent (reactive via Redux task-agent association state)

  // Get the current specialist ID from the session metadata
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const currentSpecialistId = $derived.by(() => {
    const session = $agentSession$;
    if (!session) return null;
    return session.metadata?.specialist || session.agentMetadata?.specialist || null;
  });

  // Generate URL for task navigation
  function getTaskUrl(task: TaskAgentAssociation): string {
    if (!workspace?.id) return '#';
    const url = new URL(window.location.href);
    url.searchParams.set('selectedNoteId', task.noteId);
    url.searchParams.set('mainContentType', 'notes');
    url.searchParams.set('taskText', task.taskText);
    url.searchParams.delete('selectedFile');
    return url.toString();
  }

  // Handle clicking on the task pill - navigate and scroll to the task
  async function handleTaskPillClick(e: MouseEvent, task: TaskAgentAssociation) {
    e.preventDefault();
    // Use taskText to find the task since we don't have position stored
    // Pass -1 as position to force text-based search
    await navigateToTask(task.noteId, -1, task.taskText);
  }

  // Initialize chat on mount
  onMount(() => {
    // Establish interest before initialization can open a subscription and
    // before any viewed-agent sweep can decide which registrations to keep.
    transferPanelInterestLease(activePanelInterestAgentId());

    logger.info('ChatPanel mounted', {
      instanceId,
      agentId,
      workspace: workspace?.id,
    });

    // Permission store is now auto-initialized via Redux saga — no manual initialize() needed

    // Guard: Don't initialize chat for terminal IDs - they should use Terminal component
    if (agentId?.startsWith('terminal-')) {
      logger.warn('ChatPanel mounted with terminal ID - this should not happen', { agentId });
      return;
    }

    // Dispatch initializeChatRequested to the saga — it handles session lookup,
    // disk restore, retry with backoff, message loading, and streaming setup.
    // The saga uses takeLatest to cancel stale init calls automatically.
    if (workspace && agentId) {
      // Mirror to Redux so the send-message saga can detect workspace changes
      appStore.dispatch(chatTrackedWorkspaceSet(agentId, workspace.id));

      appStore.dispatch(
        initializeChatRequested(agentId, {
          wsId: workspace.id,
          options: {
            agentName,
            agentModel,
            isInitialWorkspaceAgent,
          },
        }),
      );

      logger.info('Dispatched initializeChatRequested on mount', {
        agentId,
        workspaceId: workspace.id,
      });

      // Reconcile the queued-messages mirror from the daemon — a missed
      // `agent:queue:updated` (e.g. while this panel was unmounted or during a
      // reconnect gap) would otherwise leave stale drained rows rendered
      // forever (monorepo#1749).
      void hydrateAgentQueue(agentId, workspace?.id);

      // Reconstruct onboarding context entirely from workspace + agent session.
      // No external storage needed — all essential data lives on the workspace object.
      const repoName =
        workspace.repositoryName || workspace.repositoryPath?.split('/').pop() || workspace.title;
      if (repoName) {
        const session = $agentSession$;
        onboardingContext = {
          projectName: repoName,
          projectPath: workspace.repositoryPath || '',
          branch: workspace.branch || '',
          prompt: workspace.initialPrompt || '',
          worktreePath: workspace.worktreePath || workspace.repositoryPath || '',
          baseRef: workspace.baseRef ? `origin/${workspace.baseRef}` : 'origin/main',
          repoPath: workspace.repositoryPath || '',
          specialistName: session?.name,
          specialistId: (session?.metadata as any)?.specialist,
          // The wire serves `setupScript` as a `{ script, ... }` record
          // (PROTOCOL §5.25); the card renders the script text.
          setupScript: workspaceSetupScriptText(workspace.setupScript),
          skipWorktree: workspace.skipWorktree,
          plainFolder: isPlainFolderWorkspace(workspace),
        };
        // `setupScript` is detail-only (absent from slim `workspace.list`
        // rows), so an undefined value on the list-backed prop does not mean
        // "no script". Pull the detail once (single-flighted per workspace)
        // and patch the setup card when it arrives.
        if (isInitialWorkspaceAgent && workspace.setupScript === undefined) {
          const wsId = workspace.id;
          void ensureWorkspaceDetail(wsId).then((detail) => {
            const setupScript = workspaceSetupScriptText(detail?.setupScript);
            if (!setupScript || !onboardingContext || workspace?.id !== wsId) return;
            onboardingContext = { ...onboardingContext, setupScript };
          });
        }
      }
    }

    // Chat values are reactive via Redux selectors.
    // No manual Redux store subscription needed — selectors provide always-current values.
    // Initial-message delivery is owned by the daemon (harvested from
    // metadata.initialMessage on workspace create); the ChatPanel no longer
    // sends anything on mount — chat-history hydration renders the daemon-
    // delivered message once it arrives.

    // Empty chats start at the top and unlock until the first send. Non-empty
    // chats are positioned by the follow action itself. A still-hydrating
    // transcript (empty store, hydration not settled) is left untouched: the
    // first-hydration auto-scroll effect owns that entry. The settled-empty
    // branch only fires on a remount over an already-settled store (a new
    // agent's hydration settles after this frame); either way an empty
    // container sits at 0, so this is a no-op safeguard, not the entry owner.
    const initialScrollFrame = requestAnimationFrame(() => {
      const cachedUnreadAnchorId = isHoldingRetainedWorkspaceReturn(returnLanding)
        ? resolveNewMessagesDividerAnchor(
            $agentMessages$.map((message) => message.id),
            seenMarkerId,
          )
        : null;
      const action = decideInitialScroll(returnLanding, {
        isActive,
        hasContainer: Boolean(scrollContainer),
        hasTranscriptContent,
        transcriptSettledEmpty,
        hasCachedScrollRestore: cachedScrollRestoreTop !== null,
        hasUnreadEntryHold: unreadEntryHold !== null,
        hasCachedUnreadAnchor: cachedUnreadAnchorId !== null,
        transcriptDetached,
        newMessagesDividerAnchorId,
      });
      if (action === 'none' || !scrollContainer) return;
      if (action === 'restore-cached') {
        applyCachedScrollRestore();
      } else if (action === 'peek-unread-anchor' && cachedUnreadAnchorId) {
        const messageEl = scrollContainer.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(cachedUnreadAnchorId)}"]`,
        );
        const anchorLazyEl = scrollContainer.querySelector<HTMLElement>(
          `[data-lazy-turn-key="${CSS.escape(cachedUnreadAnchorId)}"]`,
        );
        const turnKey = messageIdToTurnKey.get(cachedUnreadAnchorId) ?? cachedUnreadAnchorId;
        const turnEl =
          turnKey !== cachedUnreadAnchorId
            ? scrollContainer.querySelector<HTMLElement>(
                `[data-lazy-turn-key="${CSS.escape(turnKey)}"]`,
              )
            : null;
        const peekTarget = isVisibleInScrollContainer(scrollContainer, messageEl)
          ? messageEl
          : isVisibleInScrollContainer(scrollContainer, anchorLazyEl)
            ? anchorLazyEl
            : isVisibleInScrollContainer(scrollContainer, turnEl)
              ? turnEl
              : null;
        if (peekTarget) {
          const containerRect = scrollContainer.getBoundingClientRect();
          const peekRect = peekTarget.getBoundingClientRect();
          const targetEdge =
            peekTarget === messageEl || peekTarget === anchorLazyEl
              ? peekRect.bottom
              : peekRect.top;
          const targetOffsetTop = scrollContainer.scrollTop + (targetEdge - containerRect.top);
          if (
            dividerVisibleWhenScrolledToBottom(
              targetOffsetTop,
              scrollContainer.scrollHeight,
              scrollContainer.clientHeight,
            )
          ) {
            scrollContainer.scrollTop = Math.max(
              0,
              scrollContainer.scrollHeight - scrollContainer.clientHeight,
            );
          } else {
            scrollContainer.scrollTop = dividerEntryScrollTop(
              targetOffsetTop,
              scrollContainer.clientHeight,
              scrollContainer.scrollHeight,
            );
          }
        }
      } else if (action === 'peek-read-bottom') {
        scrollContainer.scrollTop = Math.max(
          0,
          scrollContainer.scrollHeight - scrollContainer.clientHeight,
        );
      } else if (action === 'follow-bottom') {
        shouldFollowBottom = true;
        followToBottom(scrollContainer);
      } else if (action === 'empty-top') {
        scrollContainer.scrollTop = 0;
        shouldFollowBottom = false;
      }
    });

    return () => cancelAnimationFrame(initialScrollFrame);
  });

  $effect(() => {
    transferPanelInterestLease(activePanelInterestAgentId());
  });

  // ── Auto-focus on mount (used by Chief of Staff) ──
  function shouldSkipPromptAutoFocus(): boolean {
    if (typeof document === 'undefined') return true;
    const activeElement = document.activeElement;
    return isTextEntryTarget(activeElement) && !panelElement?.contains(activeElement);
  }

  onMount(() => {
    if (!autoFocus) return;

    const autoFocusTimer = setTimeout(async () => {
      await tick();
      if (!isActive) return;
      if (shouldSkipPromptAutoFocus()) return;
      focusPrompt();
    }, 100);

    return () => clearTimeout(autoFocusTimer);
  });

  $effect(() => {
    const transitionWorkspaceId = workspace?.id;
    const transitionAgentId = agentId;
    if (!transitionWorkspaceId || !transitionAgentId) return;
    return cancelAllSendTransitions;
  });

  // WORKSPACE REBIND FIX: Reactively re-initialize chat state when the workspace
  // changes underneath an already-mounted ChatPanel. Without this, the panel stays stuck
  // on the pre-send conversation snapshot because initializeChatRequested only runs on mount and
  // during workspace rebind. During workspace restore/rebind the workspace prop changes
  // but the component does not remount (AgentTabType keys by agentId only).
  $effect(() => {
    const currentWorkspaceId = workspace?.id;
    if (!currentWorkspaceId || !agentId) return;

    // Check if workspace actually changed (also handles null/first-run guard)
    if (!untrack(() => rebindTracker.shouldRebind(currentWorkspaceId))) return;

    logger.info('[ChatPanel] Workspace changed underneath mounted panel, re-initializing chat', {
      instanceId,
      agentId,
      previousWorkspaceId: rebindTracker.trackedWorkspaceId,
      newWorkspaceId: currentWorkspaceId,
    });

    // Save previous workspace ID so we can revert on failure.
    // Update tracking variable (untracked to avoid re-triggering this effect).
    untrack(() => {
      rebindTracker.recordRebind(currentWorkspaceId);
      // Mirror to Redux so the send-message saga can read rebind state
      appStore.dispatch(chatTrackedWorkspaceSet(agentId, currentWorkspaceId));
    });

    // Re-initialize via saga — takeLatest automatically cancels any in-flight older init,
    // replacing the stale-result guard that used to be handled manually.
    const rebindGeneration = untrack(() => rebindTracker.startRebind());
    appStore.dispatch(chatRebindStarted(agentId));

    appStore.dispatch(
      initializeChatRequested(agentId, {
        wsId: currentWorkspaceId,
        options: {
          agentName,
          agentModel,
          isInitialWorkspaceAgent,
        },
      }),
    );

    // Reconcile the queued-messages mirror alongside the transcript re-init
    // (monorepo#1749).
    void hydrateAgentQueue(agentId, workspace?.id);

    // The saga is fire-and-forget from the component's perspective.
    // End rebind tracking immediately — the saga handles its own cancellation.
    rebindTracker.endRebind(rebindGeneration);
    appStore.dispatch(chatRebindEnded(agentId));
  });

  // Message navigation state
  let currentMessageIndex = $state(-1); // -1 means at bottom (no selection)

  function getRenderedPanelHeaderBottom(): number | undefined {
    const ownerPanel = panelElement?.closest<HTMLElement>('[data-panel-id]');
    if (!ownerPanel) return undefined;
    const header = Array.from(
      ownerPanel.querySelectorAll<HTMLElement>('[data-panel-content-header]'),
    ).find((candidate) => candidate.closest('[data-panel-id]') === ownerPanel);
    return header?.getBoundingClientRect().bottom;
  }

  // A single owner spans lazy rendering and animation. Returning null cancels
  // animateScrollTo before either its next write or its completion callback.
  let scrollNavigationId = 0;
  let scrollbackNavigationHold = $state(false);
  let historyScrollDirection = $state<'older' | 'newer' | null>(null);
  const OVERLAY_SCROLLBAR_EDGE_PX = 20;
  const SCROLLBAR_TRACK_SETTLE_MS = 600;
  let scrollbarDragLastTop: number | null = null;
  let scrollbarDragReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  function clearScrollbarDragTracking() {
    if (scrollbarDragReleaseTimer !== null) {
      clearTimeout(scrollbarDragReleaseTimer);
      scrollbarDragReleaseTimer = null;
    }
    scrollbarDragLastTop = null;
  }
  $effect(() => {
    void agentId;
    void $condensed$;
    pendingCondensedReturnToTail = null;
    scrollToBottomNavigationId = null;
    historyScrollDirection = null;
    clearScrollbarDragTracking();
  });
  let previousMessageLoadingId = $state<string | null>(null);
  let cancelPreviousMessageLoad: (() => void) | null = null;
  $effect(() => {
    if (!isActive) {
      pendingCondensedReturnToTail = null;
      scrollToBottomNavigationId = null;
      clearScrollbarDragTracking();
    }
    if (!isActive || shouldFollowBottom) {
      scrollbackNavigationHold = false;
      historyScrollDirection = null;
    }
  });
  function beginScrollNavigation(): () => HTMLElement | null {
    cancelPreviousMessageLoad?.();
    searchHighlightRequest++;
    const navigationId = ++scrollNavigationId;
    const container = scrollContainer ?? null;
    pendingCondensedReturnToTail = null;
    scrollToBottomNavigationId = null;
    clearScrollbarDragTracking();
    shouldFollowBottom = false;
    scrollbackNavigationHold = false;
    historyScrollDirection = null;
    cancelSeekDebounce();
    scheduleDeepOpenRelease();
    return () =>
      isActive &&
      !isComponentDestroyed &&
      navigationId === scrollNavigationId &&
      scrollContainer === container
        ? container
        : null;
  }

  function preserveCollapsedResponse(header: HTMLElement) {
    const container = scrollContainer;
    const response = header.parentElement;
    if (!container || !response) return;
    const offset = response.getBoundingClientRect().top - header.getBoundingClientRect().top;
    if (offset >= -1) return;
    // The sticky row is reading navigation. Move its natural position to the
    // visible control before shortening the body, keeping the answer here.
    const current = beginScrollNavigation()();
    if (current !== container) return;
    scrollbackNavigationHold = true;
    const scale = container.getBoundingClientRect().height / container.offsetHeight;
    container.scrollTop += offset / (scale || 1);
  }

  /**
   * Smoothly scroll an element into view with a custom duration.
   * Uses easeOutCubic for a natural feel.
   */
  function smoothScrollTo(
    element: HTMLElement,
    block: 'start' | 'center' | 'end' = 'center',
    duration: number = 150,
    getContainer = beginScrollNavigation(),
  ) {
    const getTargetContainer = () => {
      const container = getContainer();
      // Transcript replacement can remove the target while its viewport survives.
      // Cancel before the next geometry read or animation write in that case.
      return container?.contains(element) ? container : null;
    };
    const container = getTargetContainer();
    if (!container) return;

    // Explicit navigation owns the viewport until the user returns to bottom.
    // Programmatic scroll events intentionally do not release followBottom.
    shouldFollowBottom = false;
    const targetScrollTop = (container: HTMLElement) => {
      const containerRect = container.getBoundingClientRect();
      const elementRect = element.getBoundingClientRect();
      if (block === 'center') {
        return (
          container.scrollTop +
          (elementRect.top - containerRect.top) -
          containerRect.height / 2 +
          elementRect.height / 2
        );
      }
      if (block === 'start') {
        return getMessageNavigationStartScrollTop({
          currentScrollTop: container.scrollTop,
          targetTop: elementRect.top,
          containerTop: containerRect.top,
          headerBottom: getRenderedPanelHeaderBottom(),
        });
      }
      return container.scrollTop + (elementRect.bottom - containerRect.bottom) + 1;
    };

    if (prefersReducedMotion()) {
      container.scrollTop = targetScrollTop(container);
      return;
    }
    animateScrollTo(getTargetContainer, targetScrollTop, duration);
  }

  /**
   * Smoothly scroll to a specific position with the moderate motion tier.
   */
  function smoothScrollToPosition(
    top: number,
    duration: number = spring.moderate.settleMs,
    getContainer = beginScrollNavigation(),
  ) {
    if (!getContainer()) return;
    shouldFollowBottom = false;
    animateScrollTo(getContainer, top, duration);
  }

  // Navigate to a specific message by index
  function navigateToMessage(index: number) {
    if (!scrollContainer) return;

    const messages = $agentMessages$;
    if (messages.length === 0) return;

    // Clamp index to valid range, or -1 for "at bottom"
    if (index < 0) {
      currentMessageIndex = -1;
      if (collapseDetachedWindow()) return;
      beginScrollNavigation();
      shouldFollowBottom = true;
      followToBottom(scrollContainer);
      return;
    }

    if (index >= messages.length) {
      index = messages.length - 1;
    }

    currentMessageIndex = index;

    // Find the message element by data-message-index
    const targetElement = scrollContainer.querySelector(
      `[data-message-index="${index}"]`,
    ) as HTMLElement;

    if (targetElement) {
      smoothScrollTo(targetElement, 'center');

      // // Flash highlight effect
      // targetElement.classList.add('message-highlight-flash');
      // setTimeout(() => {
      //   targetElement.classList.remove('message-highlight-flash');
      // }, 600);
    }
  }

  // Handle navigate-message event from keyboard shortcuts
  function handleNavigateMessage(event: Event) {
    const customEvent = event as CustomEvent<{ direction: 'previous' | 'next' }>;
    const direction = customEvent.detail?.direction;

    if (!direction) return;

    const messages = $agentMessages$;
    if (messages.length === 0) return;

    if (direction === 'previous') {
      // If at bottom (no selection), go to last message
      if (currentMessageIndex === -1) {
        navigateToMessage(messages.length - 1);
      } else if (currentMessageIndex > 0) {
        navigateToMessage(currentMessageIndex - 1);
      } else {
        // At first message, scroll to top
        smoothScrollToPosition(0);
      }
    } else {
      // next
      if (currentMessageIndex === -1) {
        // Already at bottom, do nothing
        return;
      } else if (currentMessageIndex < messages.length - 1) {
        navigateToMessage(currentMessageIndex + 1);
      } else {
        // At last message, go to bottom
        navigateToMessage(-1);
      }
    }
  }

  // Set up message navigation listener
  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    window.addEventListener('navigate-message', handleNavigateMessage);

    return () => {
      window.removeEventListener('navigate-message', handleNavigateMessage);
    };
  });

  // Listen for scroll-to-turn events (from agent attribution badges)
  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const handleScrollToTurn = (event: Event) => {
      const { agentId: targetAgentId, turnNumber } = (event as CustomEvent).detail || {};

      // Only handle if this is for our agent
      if (targetAgentId !== agentId) return;

      logger.info('[ChatPanel] Scroll to turn requested', { targetAgentId, turnNumber });

      // Find the message element with the matching turn number
      const messageElement = scrollContainer?.querySelector(
        `[data-turn-number="${turnNumber}"]`,
      ) as HTMLElement | null;

      if (messageElement) {
        smoothScrollTo(messageElement, 'center');
        // Add highlight effect
        messageElement.classList.add('highlight-flash');
        scheduleHighlightRemoval(messageElement, 'highlight-flash', 1500);
      } else {
        logger.warn('[ChatPanel] Could not find message for turn', { turnNumber });
      }
    };

    window.addEventListener('agent:scroll-to-turn', handleScrollToTurn);

    return () => {
      window.removeEventListener('agent:scroll-to-turn', handleScrollToTurn);
    };
  });

  // Activity items open the agent and request the most precise matching chat location.
  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const handleScrollToActivity = (event: Event) => {
      const {
        agentId: targetAgentId,
        messageId,
        toolCallId,
        turnNumber,
      } = (event as CustomEvent).detail || {};
      if (targetAgentId !== agentId || !scrollContainer) return;

      const toolSelector = toolCallId
        ? `[data-tool-call-id="${CSS.escape(toolCallId)}"], [data-tool-use-id="${CSS.escape(toolCallId)}"]`
        : null;
      const messageSelector = messageId ? `[data-message-id="${CSS.escape(messageId)}"]` : null;
      const turnSelector =
        typeof turnNumber === 'number' ? `[data-turn-number="${turnNumber}"]` : null;
      const targetElement =
        (toolSelector && scrollContainer.querySelector(toolSelector)) ||
        (messageSelector && scrollContainer.querySelector(messageSelector)) ||
        (turnSelector && scrollContainer.querySelector(turnSelector));

      if (targetElement instanceof HTMLElement) {
        smoothScrollTo(targetElement, 'center');
        targetElement.classList.add('highlight-flash');
        scheduleHighlightRemoval(targetElement, 'highlight-flash', 1500);
      }
    };

    window.addEventListener('agent:scroll-to-activity', handleScrollToActivity);
    return () => window.removeEventListener('agent:scroll-to-activity', handleScrollToActivity);
  });

  // Listen for scroll-to-subscription events (from AgentSubscriptions component)
  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const handleScrollToSubscription = (event: Event) => {
      const { agentId: targetAgentId } = (event as CustomEvent).detail || {};

      // Only handle if this is for our agent
      if (targetAgentId !== agentId) return;

      logger.info('[ChatPanel] Scroll to subscription requested', { targetAgentId });

      // Find the message that contains a subscribe_to_events or create_agent tool call
      // These are the tools that create subscriptions
      const subscriptionToolNames = ['subscribe_to_events', 'create_agent', 'delegate'];

      // Search messages from newest to oldest to find the most recent subscription
      const allMessages = [...$agentMessages$].reverse();

      for (const message of allMessages) {
        if (message.role !== 'assistant') continue;

        // Check content blocks for tool use
        const contentBlocks = message.contentBlocks || [];
        const hasSubscriptionTool = contentBlocks.some((block: any) => {
          if (block.type !== 'tool_use') return false;
          const toolName = block.name || '';
          return subscriptionToolNames.some((name) => toolName.includes(name));
        });

        if (hasSubscriptionTool) {
          // Find and scroll to this message
          const messageElement = scrollContainer?.querySelector(
            `[data-message-id="${message.id}"]`,
          ) as HTMLElement | null;

          if (messageElement) {
            smoothScrollTo(messageElement, 'center');
            // Add highlight effect
            messageElement.classList.add('highlight-flash');
            scheduleHighlightRemoval(messageElement, 'highlight-flash', 1500);
            logger.info('[ChatPanel] Scrolled to subscription message', { messageId: message.id });
            return;
          }
        }
      }

      logger.warn('[ChatPanel] Could not find subscription message');
    };

    window.addEventListener('agent:scroll-to-subscription', handleScrollToSubscription);

    return () => {
      window.removeEventListener('agent:scroll-to-subscription', handleScrollToSubscription);
    };
  });

  // --- Deep-open at a message (openMessage helper, $lib/utils/open-message) ---
  // The helper hydrates the store (seek page when needed) and hands the DOM
  // work off via 'chat:open-message' on a retry ladder; this panel force-renders
  // the target's turn through LazyTurn, scrolls to it with a brief flash, and
  // highlights the query terms via the CSS Custom Highlight API (cleared on the
  // next user interaction or a short timeout — no persistent markup).
  let deepOpenTurnKey = $state<string | null>(null);
  let deepOpenFollowingTurnKey = $state<string | null>(null);
  let deepOpenReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  let temporaryTurnMaterialization = $state<TemporaryTurnMaterialization>({
    ...EMPTY_TEMPORARY_TURN_MATERIALIZATION,
  });
  const handledOpenMessageRequestIds = new Set<string>();
  const pendingOpenMessageRequestIds = new Set<string>();
  let clearDeepOpenHighlight: (() => void) | null = null;
  const DEEP_OPEN_HIGHLIGHT_NAME = 'deep-open-match';
  const DEEP_OPEN_HIGHLIGHT_TIMEOUT_MS = 8000;

  function isMessageForceVisible(messageId: string): boolean {
    if (!shouldUseLazyLoading) return true;
    if (messageId === inlinePendingQuestionMessageId) return true;
    if (activeSelectionQuote?.messageIds.includes(messageId)) return true;
    const turnKey = messageIdToTurnKey.get(messageId);
    if (!turnKey) return true;
    const isLastTurn =
      !transcriptDetached && globalTurnIndexMap.get(turnKey) === globalTurnIndexMap.size - 1;
    return (
      isTurnTemporarilyMaterialized(temporaryTurnMaterialization, turnKey) ||
      ($agentSessionIsStreaming$ && isLastTurn) ||
      visibleSearchTurnKeys.has(turnKey) ||
      deepOpenTurnKey === turnKey ||
      deepOpenFollowingTurnKey === turnKey
    );
  }

  // The controller order is the composed history + live-tail chronology, not
  // turn position. User, assistant, and inline system rows register with the shared
  // observer and follow the asymmetric displayport frontier; user rows never
  // dehydrate once hydrated (see message-hydration-policy.ts).
  $effect(() => {
    const messages = hydrationMessages;
    messageHydrationPolicy.setScope(
      `${String(workspace?.id ?? '')}:${agentId}:${$agentSession$?.backendSessionId ?? $agentSession$?.acpSessionId ?? ''}`,
    );
    messageHydrationPolicy.setActive(isActive);
    if (!isActive) return;
    messageHydrationPolicy.updateMessages(messages);
    for (const message of messages) {
      messageHydrationPolicy.setForced(message.id, isMessageForceVisible(message.id));
    }
    lazyTurnHeightCache.retain(messages.map((message) => message.id));
    syncHydratedMessageIds();
  });

  function handleTurnEditStateChange(turnKey: string, isEditing: boolean) {
    temporaryTurnMaterialization = isEditing
      ? materializeTurn(temporaryTurnMaterialization, 'editing', turnKey)
      : releaseMaterializedTurn(temporaryTurnMaterialization, 'editing', turnKey);
  }

  function scheduleDeepOpenRelease(turnKey = deepOpenTurnKey) {
    if (deepOpenReleaseTimer !== null) clearTimeout(deepOpenReleaseTimer);
    if (!isActive) {
      deepOpenReleaseTimer = null;
      return;
    }
    deepOpenReleaseTimer = setTimeout(() => {
      if (!isActive) return;
      if (deepOpenTurnKey === turnKey) {
        deepOpenTurnKey = null;
        deepOpenFollowingTurnKey = null;
      }
      deepOpenReleaseTimer = null;
    }, 200);
  }

  $effect(() => {
    if (isActive) return;
    const previousNavigationId = scrollNavigationId;
    scrollNavigationId++;
    if (pendingSpacerCompensation?.navigationId === previousNavigationId) {
      pendingSpacerCompensation.navigationId = scrollNavigationId;
    }
    trayQuestionRevealRequestId++;
    trayQuestionReveal = null;
    cancelPreviousMessageLoad?.();
    if (deepOpenReleaseTimer !== null) clearTimeout(deepOpenReleaseTimer);
    deepOpenReleaseTimer = null;
    deepOpenTurnKey = null;
    deepOpenFollowingTurnKey = null;
    untrack(() => clearDeepOpenHighlight?.());
  });

  function isVisibleInScrollContainer(
    container: HTMLElement | null | undefined,
    el: HTMLElement | null,
  ): el is HTMLElement {
    if (!container || !el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    if (typeof getComputedStyle === 'function' && getComputedStyle(el).display === 'none') {
      return false;
    }
    if (container.clientHeight > 0 && el.getClientRects().length === 0) return false;
    return true;
  }

  // Force-render a message's turn through the LazyTurn virtualization (reuses
  // the deep-open force-visible key) and resolve its DOM element once rendered.
  // Drops follow so the placeholder expanding doesn't yank the viewport back
  // down. Checks immediately after tick() before falling back to frame retries.
  async function forceRenderAndFindMessage(
    messageId: string,
    getContainer: () => HTMLElement | null,
    { includeFollowingTurn = false }: { includeFollowingTurn?: boolean } = {},
  ): Promise<HTMLElement | null> {
    if (!getContainer()) return null;
    if (deepOpenReleaseTimer !== null) clearTimeout(deepOpenReleaseTimer);
    deepOpenReleaseTimer = null;
    const anchorTurnKey = messageIdToTurnKey.get(messageId) ?? messageId;
    deepOpenTurnKey = anchorTurnKey;
    if (includeFollowingTurn) {
      const anchorTurnIndex = globalTurnIndexMap.get(anchorTurnKey);
      const nextItem =
        anchorTurnIndex !== undefined ? conversationRenderItems[anchorTurnIndex + 1] : undefined;
      deepOpenFollowingTurnKey = nextItem?.key ?? null;
    } else {
      deepOpenFollowingTurnKey = null;
    }
    shouldFollowBottom = false;
    await tick();
    if (!getContainer() || !scrollContainer) return null;
    const selector = `[data-message-id="${CSS.escape(messageId)}"]`;
    const immediate = scrollContainer.querySelector<HTMLElement>(selector);
    if (
      scrollContainer.clientHeight > 0 &&
      isVisibleInScrollContainer(scrollContainer, immediate)
    ) {
      return immediate;
    }
    if (
      ($condensed$ && !isMessageRenderedInCurrentWindow(messageId)) ||
      immediate?.closest('[hidden]')
    ) {
      scheduleDeepOpenRelease();
      return null;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise(requestAnimationFrame);
      if (!getContainer() || !scrollContainer) return null;
      const targetElement = scrollContainer.querySelector<HTMLElement>(selector);
      if (isVisibleInScrollContainer(scrollContainer, targetElement)) return targetElement;
    }
    logger.warn('[ChatPanel] Message turn not rendered after force-visible', { messageId });
    scheduleDeepOpenRelease();
    return null;
  }

  type PendingProposalReveal =
    'shown' | 'cancelled' | 'seek-failed' | 'message-not-rendered' | 'card-not-found';

  // Bring the ref's card into view: seek history when its message is outside
  // the loaded window, force-render its (possibly virtualized) turn, find the
  // card by key, scroll and flash. 'cancelled' means a newer navigation or
  // deactivation took over; every other non-'shown' outcome is a real miss.
  async function revealPendingProposal(
    ref: PendingProposalRef,
    getContainer: () => HTMLElement | null,
  ): Promise<PendingProposalReveal> {
    if (!isMessageRenderedInCurrentWindow(ref.messageId)) {
      const found = await seekConversationToMessage(agentId, ref.messageId, workspace?.id);
      if (!getContainer()) return 'cancelled';
      if (!found) return 'seek-failed';
      if (isDaemonCondensedActiveOrActivating()) {
        while (getContainer() && !condensedTimelineViewIsCurrent()) {
          if (!(await waitForActiveFrame())) return 'cancelled';
        }
        if (!getContainer()) return 'cancelled';
      }
      await tick();
      if (!getContainer()) return 'cancelled';
    }
    if (daemonCondensedActive) {
      await revealResponseActivity(ref.messageId, () => Boolean(getContainer()));
      if (!getContainer()) return 'cancelled';
    }
    const message = await forceRenderAndFindMessage(ref.messageId, getContainer);
    if (!getContainer()) return 'cancelled';
    if (!message) return 'message-not-rendered';
    let card: HTMLElement | null = null;
    for (let attempt = 0; attempt < 5 && !card; attempt++) {
      if (attempt > 0) await new Promise(requestAnimationFrame);
      else await tick();
      if (!getContainer()) return 'cancelled';
      card = findPendingProposalCardByKey(message, ref);
    }
    if (!card) {
      scheduleDeepOpenRelease();
      return 'card-not-found';
    }
    smoothScrollTo(card, 'center', undefined, getContainer);
    card.classList.add('highlight-flash');
    scheduleHighlightRemoval(card, 'highlight-flash', 1500);
    scheduleDeepOpenRelease();
    return 'shown';
  }

  async function scrollToPendingProposal(): Promise<void> {
    const messageId = offscreenPendingProposalMessageId;
    const ref = openPendingProposalRefs.find((candidate) => candidate.messageId === messageId);
    if (!messageId || !ref) {
      offscreenPendingProposalMessageId = null;
      return;
    }
    await showPendingProposal(ref);
  }

  function revealTrayProposal(key: string): void {
    const ref = trayProposalRefs.find((candidate) => trayProposalKey(candidate) === key);
    if (ref) void showPendingProposal(ref);
  }

  function dismissTrayProposal(key: string): void {
    const ref = openPendingProposalRefs.find((candidate) => trayProposalKey(candidate) === key);
    if (!ref) return;
    dismissProposalWithUndo({
      agentId,
      workspaceId: resolvedWorkspaceId,
      ref,
      proposal: refProposalBody(appStore.state, agentId, ref),
    });
  }

  function undoTrayProposalDismissal(key: string): void {
    const ref = trayProposalRefs.find((candidate) => trayProposalKey(candidate) === key);
    if (ref) undoProposalDismissal(agentId, ref.proposalId);
  }

  type InlineQuestionRevealOutcome =
    'shown' | 'cancelled' | 'seek-failed' | 'message-not-rendered' | 'card-not-found';

  function findVisibleInlineQuestionWizard(container: HTMLElement | null): HTMLElement | null {
    if (!container) return null;
    const wizard = container.querySelector<HTMLElement>('[data-question-wizard]');
    if (!wizard || !wizard.isConnected) return null;
    if (wizard.closest('[hidden]')) return null;
    if (typeof getComputedStyle === 'function' && getComputedStyle(wizard).display === 'none') {
      return null;
    }
    if (container.clientHeight > 0 && wizard.getClientRects().length === 0) return null;
    return wizard;
  }

  async function revealInlineQuestions(
    messageId: string,
    getContainer: () => HTMLElement | null,
    isCurrent: () => boolean,
  ): Promise<InlineQuestionRevealOutcome> {
    if (!isCurrent()) return 'cancelled';
    const initialContainer = getContainer();
    if (!initialContainer) return 'card-not-found';
    let wizard = findVisibleInlineQuestionWizard(initialContainer);
    if (wizard) {
      smoothScrollTo(wizard, 'center', undefined, getContainer);
      questionWizard?.focusQuestion();
      return 'shown';
    }

    if (!isMessageRenderedInCurrentWindow(messageId)) {
      const found = await seekConversationToMessage(agentId, messageId, workspace?.id);
      if (!isCurrent() || !getContainer()) return 'cancelled';
      if (!found) return 'seek-failed';
      if (isDaemonCondensedActiveOrActivating()) {
        while (isCurrent() && getContainer() && !condensedTimelineViewIsCurrent()) {
          if (!(await waitForActiveFrame())) return 'cancelled';
        }
        if (!isCurrent() || !getContainer()) return 'cancelled';
      }
      await tick();
      if (!isCurrent() || !getContainer()) return 'cancelled';
    }

    await revealResponseActivity(messageId, () => isCurrent() && Boolean(getContainer()));
    if (!isCurrent() || !getContainer()) return 'cancelled';

    const message = await forceRenderAndFindMessage(messageId, getContainer);
    if (!isCurrent() || !getContainer()) return 'cancelled';
    if (!message) return 'message-not-rendered';

    for (let attempt = 0; attempt < 5 && !wizard; attempt++) {
      if (attempt > 0) await new Promise(requestAnimationFrame);
      else await tick();
      if (!isCurrent() || !getContainer()) return 'cancelled';
      wizard = findVisibleInlineQuestionWizard(getContainer());
    }
    if (!wizard) {
      scheduleDeepOpenRelease();
      return 'card-not-found';
    }

    smoothScrollTo(wizard, 'center', undefined, getContainer);
    questionWizard?.focusQuestion();
    scheduleDeepOpenRelease();
    return 'shown';
  }

  function fallbackInlineQuestionsToComposer(
    messageId: string,
    key: string,
    reason: Exclude<InlineQuestionRevealOutcome, 'shown' | 'cancelled'>,
    requestId: number,
  ): void {
    logger.warn(
      '[ChatPanel] Inline pending question card not reachable from the tray; falling back to composer',
      {
        agentId,
        messageId,
        questionKey: key,
        reason,
      },
    );
    // If the question resolved while we looked, leave the composer alone.
    if (!isActive || pendingQuestions?.messageId !== messageId) return;
    inlineQuestionFallbackMessageId = messageId;
    if (questionWizardCollapsed) handleQuestionWizardCollapsed(false);
    trayQuestionReveal = { messageId, key, target: 'composer', requestId };
  }

  async function showInlineQuestions(
    messageId: string,
    key: string,
    requestId: number,
  ): Promise<void> {
    const getContainer = beginScrollNavigation();
    const isCurrent = () =>
      isActive && !isComponentDestroyed && trayQuestionRevealRequestId === requestId;
    const outcome = await revealInlineQuestions(messageId, getContainer, isCurrent);
    if (outcome === 'shown' || outcome === 'cancelled' || !isCurrent()) return;
    fallbackInlineQuestionsToComposer(messageId, key, outcome, requestId);
  }

  function revealTrayQuestions(key: string): void {
    const messageId = inlinePendingQuestionMessageId;
    if (!messageId) return;
    const requestId = ++trayQuestionRevealRequestId;
    // A hidden card that cannot reopen is still worth revealing or recovering in the composer.
    if (questionWizardCollapsed && !handleQuestionWizardCollapsed(false)) {
      void showInlineQuestions(messageId, key, requestId);
      return;
    }
    trayQuestionReveal = { messageId, key, target: 'inline', requestId };
  }

  async function showPendingProposal(ref: PendingProposalRef): Promise<void> {
    const getContainer = beginScrollNavigation();
    const outcome = await revealPendingProposal(ref, getContainer);
    if (outcome === 'shown' || outcome === 'cancelled') return;
    logger.warn('[ChatPanel] Pending proposal card not reachable from the pill', {
      agentId,
      messageId: ref.messageId,
      proposalId: ref.proposalId,
      reason: outcome,
    });
    const stillPending = openPendingProposalRefs.some(
      (candidate) =>
        candidate.messageId === ref.messageId && candidate.proposalId === ref.proposalId,
    );
    // A ref settled while we looked: the pill is stale, not the user's problem.
    if (!stillPending) {
      if (offscreenPendingProposalMessageId === ref.messageId)
        offscreenPendingProposalMessageId = null;
      return;
    }
    notify.warning(m.chat_proposalTray_notFound_error(), {
      key: `pending-proposal-not-found:${agentId}`,
    });
  }

  // Entry positioning for the unread marker: force-render the anchor message's
  // turn (it may be a virtualized LazyTurn placeholder), then decide where to
  // land. If the divider would still be visible with the viewport scrolled
  // fully to the bottom (the whole unseen tail fits on screen), enter like a
  // normal conversation: scroll to the end with auto-follow enabled — the
  // frozen divider stays rendered where it is. Otherwise land the viewport on
  // the "New messages" divider with follow disabled
  // (forceRenderAndFindMessage drops it) so streaming growth doesn't yank the
  // viewport down. Falls back to today's scroll-to-bottom if the anchor never
  // renders.
  async function scrollToNewMessagesDivider(anchorMessageId: string, { instant = false } = {}) {
    const getContainer = beginScrollNavigation();
    if (!getContainer() || !scrollContainer) return;

    const anchorTurnKey = messageIdToTurnKey.get(anchorMessageId) ?? anchorMessageId;
    const anchorTurnIndex = globalTurnIndexMap.get(anchorTurnKey);
    const anchorItem =
      anchorTurnIndex !== undefined ? conversationRenderItems[anchorTurnIndex] : undefined;
    const nextItem =
      anchorTurnIndex !== undefined ? conversationRenderItems[anchorTurnIndex + 1] : undefined;
    const lazyKeysToCheck = new Set<string>([anchorMessageId, anchorTurnKey]);
    if (nextItem) lazyKeysToCheck.add(nextItem.key);
    for (const item of [anchorItem, nextItem]) {
      if (!item) continue;
      if (item.turn.userMessage) lazyKeysToCheck.add(item.turn.userMessage.id);
      for (const msg of item.turn.bodyMessages) lazyKeysToCheck.add(msg.id);
    }
    let turnsNeedMaterialize = false;
    for (const key of lazyKeysToCheck) {
      if (
        scrollContainer.querySelector(
          `[data-lazy-turn-key="${CSS.escape(key)}"][data-lazy-visible="false"]`,
        ) !== null
      ) {
        turnsNeedMaterialize = true;
        break;
      }
    }

    const existingDivider = scrollContainer.querySelector<HTMLElement>(
      '[data-new-messages-divider]',
    );
    let targetElement: HTMLElement | null =
      scrollContainer.clientHeight > 0 &&
      !turnsNeedMaterialize &&
      isVisibleInScrollContainer(scrollContainer, existingDivider)
        ? existingDivider
        : null;

    if (!targetElement) {
      const anchorElement = await forceRenderAndFindMessage(anchorMessageId, getContainer, {
        includeFollowingTurn: true,
      });
      if (!getContainer() || !scrollContainer) return;
      const dividerElement = scrollContainer.querySelector<HTMLElement>(
        '[data-new-messages-divider]',
      );
      targetElement = isVisibleInScrollContainer(scrollContainer, dividerElement)
        ? dividerElement
        : anchorElement;
    }

    if (!targetElement) {
      shouldFollowBottom = true;
      followToBottom(scrollContainer);
      scheduleDeepOpenRelease();
      return;
    }
    const containerRect = scrollContainer.getBoundingClientRect();
    const targetRect = targetElement.getBoundingClientRect();
    const targetOffsetTop = scrollContainer.scrollTop + (targetRect.top - containerRect.top);
    if (
      dividerVisibleWhenScrolledToBottom(
        targetOffsetTop,
        scrollContainer.scrollHeight,
        scrollContainer.clientHeight,
      )
    ) {
      shouldFollowBottom = true;
      followToBottom(scrollContainer);
      scheduleDeepOpenRelease();
      return;
    }
    shouldFollowBottom = false;
    // Land the divider's top edge at DIVIDER_ENTRY_VIEWPORT_FRACTION of the
    // viewport height from the top so most of the viewport shows unseen
    // content.
    const entryScrollTop = dividerEntryScrollTop(
      targetOffsetTop,
      scrollContainer.clientHeight,
      scrollContainer.scrollHeight,
    );
    if (instant || prefersReducedMotion()) {
      scrollContainer.scrollTop = entryScrollTop;
    } else {
      smoothScrollToPosition(entryScrollTop, undefined, getContainer);
    }
    scheduleDeepOpenRelease();
  }

  // Collect ranges for every case-insensitive occurrence of each query token
  // inside the message element (same text-node walk as the search highlighter,
  // scoped to one message).
  function applyDeepOpenQueryHighlight(messageEl: HTMLElement, query: string) {
    if (!CSS.highlights) return;
    clearDeepOpenHighlight?.();
    const ranges = collectSearchRanges(messageEl, query);
    if (ranges.length === 0) return;
    CSS.highlights.set(DEEP_OPEN_HIGHLIGHT_NAME, new Highlight(...ranges));
    const clear = () => {
      CSS.highlights?.delete(DEEP_OPEN_HIGHLIGHT_NAME);
      window.removeEventListener('pointerdown', clear, true);
      window.removeEventListener('keydown', clear, true);
      window.removeEventListener('wheel', clear, true);
      clearTimeout(timer);
      clearDeepOpenHighlight = null;
    };
    const timer = setTimeout(clear, DEEP_OPEN_HIGHLIGHT_TIMEOUT_MS);
    // Capture phase: any interaction anywhere (click, keypress, manual scroll)
    // clears the transient highlight. The programmatic smooth scroll fires no
    // wheel events, so it never self-clears.
    window.addEventListener('pointerdown', clear, true);
    window.addEventListener('keydown', clear, true);
    window.addEventListener('wheel', clear, true);
    clearDeepOpenHighlight = clear;
  }

  $effect(() => {
    if (isActive) return;
    untrack(() => clearDeepOpenHighlight?.());
  });

  async function handleOpenMessage(event: Event) {
    const detail = (event as CustomEvent<OpenMessageEventDetail | undefined>).detail;
    if (
      !isActive ||
      !detail ||
      detail.agentId !== agentId ||
      (detail.targetTabId !== undefined && detail.targetTabId !== tabId) ||
      detail.signal?.aborted
    )
      return;
    // The helper dispatches on a retry ladder (the panel may still be
    // mounting); dedup so a successfully handled request runs exactly once.
    if (
      handledOpenMessageRequestIds.has(detail.requestId) ||
      pendingOpenMessageRequestIds.has(detail.requestId)
    )
      return;

    // Search and deep links share one navigation generation. A slower reveal
    // must never scroll or highlight after a newer target has taken over.
    const getContainer = beginScrollNavigation();
    const request = ++searchHighlightRequest;
    const binding = searchBindingKey();
    const current = () =>
      !detail.signal?.aborted &&
      (detail.targetTabId === undefined || detail.targetTabId === tabId) &&
      !!getContainer() &&
      binding === searchBindingKey() &&
      request === searchHighlightRequest;
    pendingOpenMessageRequestIds.add(detail.requestId);
    try {
      // Force-render only the target's turn through LazyTurn; individual rows
      // still enter through the panel-wide admission budget.
      deepOpenTurnKey = messageIdToTurnKey.get(detail.messageId) ?? detail.messageId;
      deepOpenFollowingTurnKey = null;
      shouldFollowBottom = false;
      if (isDaemonCondensedActiveOrActivating()) {
        while (current() && !condensedTimelineViewIsCurrent()) {
          if (!(await waitForActiveFrame())) return;
        }
        if (!current()) return;
      }
      await tick();
      if (!current() || !(await waitForActiveFrame()) || !current()) return;
      await revealResponseActivity(detail.messageId, current);
      if (!current()) return;
      const targetElement = panelElement?.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(detail.messageId)}"]`,
      );
      if (!targetElement) return;
      const automaticDisclosure = querySearchDisclosure(targetElement, AUTOMATIC_DISCLOSURE_ID);
      if (automaticDisclosure?.getAttribute('data-chat-search-expanded') === 'false') {
        requestSearchDisclosure(automaticDisclosure, true);
        await tick();
        if (!current()) return;
      }
      handledOpenMessageRequestIds.add(detail.requestId);
      const targetMessage = daemonCondensedActive
        ? selectAgentMessageById.select(appStore.state, agentId, detail.messageId)
        : [...$agentHistoryMessages$, ...$agentMessages$].find(
            (message) => message.id === detail.messageId,
          );
      const match =
        detail.query && targetMessage
          ? findChatSearchMatches(
              [targetMessage],
              detail.query,
              messageIdToTurnKey,
              workspace?.ownerPrincipalId,
              chatSearchOptions,
            )[0]
          : undefined;
      if (match) await revealSearchMatch(match, panelElement ?? undefined, current, detail.query);
      if (!current()) return;
      if (!match?.blockPath)
        smoothScrollTo(targetElement, 'center', undefined, () =>
          current() ? getContainer() : null,
        );
      scheduleDeepOpenRelease();
      targetElement.classList.add('message-highlight-flash');
      scheduleHighlightRemoval(targetElement, 'message-highlight-flash', 600);
      if (detail.query) applyDeepOpenQueryHighlight(targetElement, detail.query);
    } finally {
      pendingOpenMessageRequestIds.delete(detail.requestId);
      // A retry for a superseded target must not become a new navigation.
      if (request !== searchHighlightRequest) handledOpenMessageRequestIds.add(detail.requestId);
    }
  }

  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const listener = (event: Event) => void handleOpenMessage(event);
    window.addEventListener('chat:open-message', listener);

    return () => {
      window.removeEventListener('chat:open-message', listener);
      clearDeepOpenHighlight?.();
      if (deepOpenReleaseTimer !== null) clearTimeout(deepOpenReleaseTimer);
    };
  });

  // Listen for panel:focus-content events (from panel keyboard navigation)
  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const handlePanelFocusContent = (event: Event) => {
      const detail = (event as CustomEvent<ChatFocusRequest>).detail;
      const ownerPanelId =
        panelElement?.closest<HTMLElement>('[data-panel-id]')?.dataset.panelId ?? null;
      if (
        shouldHandleChatFocusRequest(detail, {
          agentId,
          workspaceId: workspace.id,
          panelId: ownerPanelId,
          isActive,
          isPanelFocused,
        })
      ) {
        logger.debug('[ChatPanel] Panel focus event received, focusing prompt', {
          agentId,
          panelId: detail.panelId,
        });
        focusPrompt();
      }
    };

    window.addEventListener('panel:focus-content', handlePanelFocusContent);

    return () => {
      window.removeEventListener('panel:focus-content', handlePanelFocusContent);
    };
  });

  // The followBottom action is the only scroll authority. Its geometry callback
  // drives this damped control state without adding a second scroll listener.
  onMount(() => {
    scrollButtonVisibility = createScrollBottomButtonVisibility({
      atBottomThreshold: SCROLL_BOTTOM_THRESHOLD,
      onVisibilityChange: (visible) => {
        showScrollToBottom = visible;
      },
    });
    scrollButtonVisibility.update(distanceFromBottom);

    return () => {
      scrollButtonVisibility?.destroy();
      scrollButtonVisibility = null;
    };
  });
  function setPinnedPrompt(next: PinnedPromptState | null) {
    if (next?.id === pinnedPrompt?.id && next?.message === pinnedPrompt?.message) return;
    pinnedPrompt = next;
  }

  // Track container height for compact mode using ResizeObserver
  $effect(() => {
    if (!isActive) return;
    let destroyed = false;
    let readinessFrame: number | null = null;
    let observer: ResizeObserver | null = null;

    const setupWhenReady = () => {
      readinessFrame = null;
      if (destroyed) return;
      if (!scrollContainer || !composerElement) {
        readinessFrame = requestAnimationFrame(setupWhenReady);
        return;
      }
      observer = new ResizeObserver((entries) => {
        let scrollContainerResized = false;
        for (const entry of entries) {
          if (entry.target === scrollContainer) {
            const newHeight = entry.contentRect.height;
            if (newHeight !== containerHeight) {
              containerHeight = newHeight;
            }
            scrollContainerResized = true;
          } else if (entry.target === composerElement) {
            const newHeight = entry.contentRect.height;
            if (newHeight !== composerHeight) {
              composerHeight = newHeight;
            }
          } else if (entry.target === pinnedPromptOverlay) {
            pinnedPromptHeight = entry.contentRect.height;
          }
        }
        if (scrollContainerResized && scrollContainer) {
          const gutterWidth = measureScrollbarGutterWidth(scrollContainer);
          if (gutterWidth !== scrollbarGutterWidth) {
            scrollbarGutterWidth = gutterWidth;
          }
        }
      });
      observer.observe(scrollContainer);
      observer.observe(composerElement);
      if (pinnedPromptOverlay) observer.observe(pinnedPromptOverlay);
    };
    readinessFrame = requestAnimationFrame(setupWhenReady);

    return () => {
      destroyed = true;
      if (readinessFrame !== null) cancelAnimationFrame(readinessFrame);
      observer?.disconnect();
    };
  });

  // Resident predecessors use the canonical transcript index. Unknown ones
  // require an anchored backward walk.
  async function scrollToPreviousUserMessage(currentMessageId: string) {
    if (!isActive || !scrollContainer || previousMessageLoadingId === currentMessageId) return;
    let previousMessage: { id: string } | null | undefined =
      previousUserMessageTargets.get(currentMessageId);
    const getContainer = beginScrollNavigation();
    const originAgentId = agentId;
    const originWorkspaceId = workspace.id;
    const originDaemonCondensed = daemonCondensedActive;
    const originCondensedEpoch = originDaemonCondensed
      ? selectCondensedTimelineAgentState.select(appStore.state, originAgentId).discardEpoch
      : 0;
    let epoch = selectChatAgentState.select(appStore.state, originAgentId).scrollbackDiscardEpoch;
    let cancelled = false;
    let requestId: string | null = null;
    const ownsRequest = () =>
      requestId === null ||
      selectPreviousUserMessageLoad.select(appStore.state, originAgentId)?.requestId === requestId;
    const current = () =>
      !cancelled &&
      !!getContainer() &&
      agentId === originAgentId &&
      workspace.id === originWorkspaceId &&
      !!selectAgentSession.select(appStore.state, originAgentId) &&
      (originDaemonCondensed
        ? daemonCondensedActive &&
          selectCondensedTimelineAgentState.select(appStore.state, originAgentId).discardEpoch ===
            originCondensedEpoch
        : selectChatAgentState.select(appStore.state, originAgentId).scrollbackDiscardEpoch ===
          epoch) &&
      ownsRequest();
    const finish = () => {
      cancelled = true;
      if (cancelPreviousMessageLoad !== finish) return;
      cancelPreviousMessageLoad = null;
      previousMessageLoadingId = null;
      if (requestId === null) return;
      if (
        ownsRequest() &&
        !!selectAgentSession.select(appStore.state, originAgentId) &&
        selectChatAgentState.select(appStore.state, originAgentId).scrollbackDiscardEpoch === epoch
      ) {
        // This seek lands on a message, not an estimated ordinal. Its caller
        // owns positioning; don't run the far-flick seek's settle positioning.
        wasFetchingHistorySeek = false;
        seekLandingPending = false;
      }
      appStore.dispatch(previousUserMessageLoadReleased(originAgentId, requestId));
    };
    cancelPreviousMessageLoad = finish;
    try {
      if (previousMessage === undefined && originDaemonCondensed) {
        previousMessageLoadingId = currentMessageId;
        scrollbackNavigationHold = true;
        const MAX_CONDENSED_PREVIOUS_WALK_PAGES = 25;
        let walkedPages = 0;
        const startState = selectCondensedTimelineAgentState.select(appStore.state, originAgentId);
        const originMessageSeq = findDaemonCondensedMessageSeq(startState, currentMessageId);
        while (current() && previousMessage === undefined) {
          let storeState = selectCondensedTimelineAgentState.select(appStore.state, originAgentId);
          while (
            current() &&
            (storeState.fetchingOlder || storeState.fetchingNewer || storeState.fetchingSeek)
          ) {
            if (!(await waitForActiveFrame())) return;
            storeState = selectCondensedTimelineAgentState.select(appStore.state, originAgentId);
          }
          if (!current()) return;
          const targets = indexDaemonCondensedPreviousUserMessages(storeState);
          previousMessage = targets.get(currentMessageId);
          if (previousMessage === undefined && originMessageSeq !== null) {
            const fallback = findLastDaemonCondensedHumanRequestBeforeSeq(
              storeState,
              originMessageSeq,
            );
            if (fallback) previousMessage = fallback;
          }
          if (previousMessage !== undefined) break;
          if (!storeState.hasOlder || !storeState.nextToken) {
            previousMessage = null;
            break;
          }
          if (walkedPages >= MAX_CONDENSED_PREVIOUS_WALK_PAGES) {
            throw new Error('Previous user message walk exceeded page limit');
          }
          walkedPages++;
          const tokenBefore = storeState.nextToken;
          const itemsBefore = storeState.items;
          appStore.dispatch(condensedTimelineOlderPageRequested(originWorkspaceId, originAgentId));
          let settledState = selectCondensedTimelineAgentState.select(
            appStore.state,
            originAgentId,
          );
          while (current() && settledState.fetchingOlder) {
            if (!(await waitForActiveFrame())) return;
            settledState = selectCondensedTimelineAgentState.select(appStore.state, originAgentId);
          }
          if (!current()) return;
          if (
            settledState.olderBlocked ||
            (settledState.hasOlder &&
              settledState.nextToken === tokenBefore &&
              settledState.items === itemsBefore)
          ) {
            throw new Error('Previous user message walk failed');
          }
        }
        if (!current()) return;
        while (current() && !condensedTimelineViewIsCurrent()) {
          if (!(await waitForActiveFrame())) return;
        }
        if (!current()) return;
        await tick();
      } else if (previousMessage === undefined) {
        previousMessageLoadingId = currentMessageId;
        // Let any already-running page settle before reserving the shared
        // seek slot, which excludes serial/gap/ordinal paging in every panel.
        while (current()) {
          const chat = selectChatAgentState.select(appStore.state, originAgentId);
          if (
            !chat.fetchingOlderHistory &&
            !chat.fetchingGapFill &&
            !chat.fetchingHistorySeek &&
            !seekLandingPending
          )
            break;
          if (!(await waitForActiveFrame())) return;
        }
        if (!current()) return;
        cancelSeekDebounce();
        seekLandingPending = true;
        requestId = createAppMessageId();
        // The saga reserves the shared seek slot synchronously in this dispatch.
        appStore.dispatch(
          previousUserMessageLoadRequested(
            originWorkspaceId,
            originAgentId,
            requestId,
            currentMessageId,
          ),
        );
        epoch = selectChatAgentState.select(appStore.state, originAgentId).scrollbackDiscardEpoch;
        let load = selectPreviousUserMessageLoad.select(appStore.state, originAgentId);
        while (current() && load?.status === 'loading') {
          if (!(await waitForActiveFrame())) return;
          load = selectPreviousUserMessageLoad.select(appStore.state, originAgentId);
        }
        if (!current() || !load || load.status === 'cancelled') return;
        appStore.dispatch(previousUserMessageLoadConsumed(originAgentId, requestId));
        if (load.status === 'error') throw new Error('Previous user message walk failed');
        previousMessage = load.targetId ? { id: load.targetId } : null;
        await tick();
        if (!current()) return;
        const split = currentUnloadedSplit();
        const rowHeight = spacerRowHeightEma ?? VIRTUAL_ROW_HEIGHT_MIN_PX;
        clearPendingSpacerCompensation();
        virtualSpacerHeight = $condensed$ ? 0 : Math.round(split.above * rowHeight);
        virtualSpacerBelowHeight = $condensed$ ? 0 : Math.round(split.below * rowHeight);
        await tick();
      }
      if (!current()) return;
      if (!previousMessage) {
        scrollbackNavigationHold = true;
        smoothScrollToPosition(0, undefined, getContainer);
        return;
      }
      const targetElement = await forceRenderAndFindMessage(previousMessage.id, getContainer);
      if (!current()) return;
      if (!targetElement) throw new Error('Previous user message could not be rendered');
      scrollbackNavigationHold = true;
      smoothScrollTo(targetElement, 'start', undefined, getContainer);
      scheduleDeepOpenRelease();
    } catch (error) {
      if (current()) {
        scrollbackNavigationHold = false;
        logger.warn('Previous user message navigation failed', { error, currentMessageId });
        notify.error(m.chat_chatPanel_previousMessageLoad_error());
      }
    } finally {
      finish();
    }
  }

  $effect(() => {
    const container = scrollContainer;
    if (!isActive || !container) return;
    const cancel = () => {
      const held = scrollbackNavigationHold;
      scrollbackNavigationHold = false;
      if (!cancelPreviousMessageLoad && !held) return;
      scrollNavigationId++;
      cancelPreviousMessageLoad?.();
    };
    const directHistoryScroll = (up: boolean, target: EventTarget | null, allowChain = true) => {
      // A nested transcript control can consume this input without moving
      // the outer viewport. Do not turn that into an outer history walk or
      // cancel an outer scroll-to-bottom navigation.
      for (
        let node = target instanceof Element ? target : null;
        node && node !== container;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          ['auto', 'scroll'].includes(style.overflowY) &&
          node.scrollHeight > node.clientHeight &&
          ((up ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight) ||
            style.overscrollBehaviorY !== 'auto' ||
            !allowChain)
        )
          return;
      }
      if (up) {
        cancelScrollToBottomNavigation();
        shouldFollowBottom = false;
      }
      if (!$condensed$) return;
      historyScrollDirection = up ? 'older' : 'newer';
      if (up) {
        maybeRequestOlderHistory();
      } else if (viewportNearHistoryGap()) requestHistoryGapFill();
    };
    const onWheel = (event: WheelEvent) => {
      cancel();
      clearScrollbarDragTracking();
      if (event.deltaY !== 0) directHistoryScroll(event.deltaY < 0, event.target);
    };
    let touchY = 0;
    const onTouchStart = (event: TouchEvent) => {
      cancel();
      clearScrollbarDragTracking();
      touchY = event.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY ?? touchY;
      if (next !== touchY) directHistoryScroll(next > touchY, event.target);
      touchY = next;
    };
    // Capture phase runs before `use:followBottom`'s bubble-phase keydown handler so
    // pressing End on a detached transcript returns to the live tail instead of
    // letting followBottom lock onto the bottom of the stale detached window.
    const onDetachedEndKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'End' || !transcriptDetached) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        isFocusInEditableElement(target) ||
        target?.closest(
          'button, a[href], [role="button"], [role="link"], [role="slider"], [role="spinbutton"]',
        )
      )
        return;
      event.preventDefault();
      unreadEntryHold = null;
      cancel();
      clearScrollbarDragTracking();
      collapseDetachedWindow();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancel();
        cancelScrollToBottomNavigation();
        clearScrollbarDragTracking();
        return;
      }
      // Match followBottom's scroll keys (plus Space/Shift+Space), while leaving
      // editing and control navigation to the focused element.
      if (
        event.defaultPrevented ||
        !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key) ||
        (event.key === ' ' && (event.ctrlKey || event.metaKey || event.altKey))
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        isFocusInEditableElement(target) ||
        target?.closest(
          'button, a[href], [role="button"], [role="link"], [role="slider"], [role="spinbutton"]',
        )
      )
        return;
      // Keyboard scrolling is user scroll intent: release the unread entry hold.
      unreadEntryHold = null;
      cancel();
      clearScrollbarDragTracking();
      directHistoryScroll(
        ['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey),
        event.target,
        false,
      );
    };
    const onPointerDown = (event: PointerEvent) => {
      // Use gutter geometry for classic scrollbars and an edge band fallback for
      // macOS overlay scrollbars where `offsetWidth === clientWidth`.
      if (event.button !== 0 || event.target !== container) {
        clearScrollbarDragTracking();
        return;
      }
      if (container.scrollHeight <= container.clientHeight) {
        clearScrollbarDragTracking();
        return;
      }
      const gutterWidth = Math.max(0, container.offsetWidth - container.clientWidth);
      const rect = container.getBoundingClientRect();
      const visualGutterWidth =
        gutterWidth > 0 && container.offsetWidth > 0
          ? gutterWidth * (rect.width / container.offsetWidth)
          : OVERLAY_SCROLLBAR_EDGE_PX;
      const inGutter =
        getComputedStyle(container).direction === 'rtl'
          ? event.clientX <= rect.left + visualGutterWidth
          : event.clientX >= rect.right - visualGutterWidth;
      if (!inGutter) {
        clearScrollbarDragTracking();
        return;
      }
      if (scrollbarDragReleaseTimer !== null) {
        clearTimeout(scrollbarDragReleaseTimer);
        scrollbarDragReleaseTimer = null;
      }
      cancel();
      cancelScrollToBottomNavigation();
      historyScrollDirection = null;
      scrollbarDragLastTop = container.scrollTop;
    };
    const onPointerUp = () => {
      if (scrollbarDragLastTop === null) return;
      if (scrollbarDragReleaseTimer !== null) clearTimeout(scrollbarDragReleaseTimer);
      scrollbarDragReleaseTimer = setTimeout(() => {
        scrollbarDragReleaseTimer = null;
        scrollbarDragLastTop = null;
      }, SCROLLBAR_TRACK_SETTLE_MS);
    };
    const onScrollEnd = () => {
      if (scrollbarDragReleaseTimer !== null) clearScrollbarDragTracking();
    };
    container.addEventListener('wheel', onWheel, { passive: true });
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: true });
    container.addEventListener('keydown', onDetachedEndKeyDown, true);
    container.addEventListener('keydown', onKeyDown);
    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('scrollend', onScrollEnd, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('keydown', onDetachedEndKeyDown, true);
      container.removeEventListener('keydown', onKeyDown);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('scrollend', onScrollEnd);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      clearScrollbarDragTracking();
    };
  });

  // Track if draft prompt has been applied to prevent re-applying on re-renders
  let draftPromptApplied = $state(false);
  // Flash the input to draw attention when draft prompt is applied
  let showInputFlash = $state(false);
  let draftPromptApplyTimer: ReturnType<typeof setTimeout> | null = null;
  let draftPromptFlashTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelDraftPromptTimers() {
    if (draftPromptApplyTimer !== null) clearTimeout(draftPromptApplyTimer);
    if (draftPromptFlashTimer !== null) clearTimeout(draftPromptFlashTimer);
    draftPromptApplyTimer = null;
    draftPromptFlashTimer = null;
    showInputFlash = false;
  }

  $effect(() => {
    void isActive;
    if (!isActive) cancelDraftPromptTimers();
    return cancelDraftPromptTimers;
  });

  // Handle draft prompt - pre-fill the input without sending
  $effect(() => {
    if (!isActive || !draftPrompt || draftPromptApplied || draftPromptApplyTimer !== null) return;
    if (!$agentSession$) return; // Wait for session to be ready

    // Pre-fill the input
    logger.info('[ChatPanel] Pre-filling input with draft prompt', {
      agentId,
      promptLength: draftPrompt.length,
    });

    // Use a small delay to ensure the input component is ready
    draftPromptApplyTimer = setTimeout(async () => {
      draftPromptApplyTimer = null;
      if (!isActive) return;
      inputValue = draftPrompt;
      await inputComponent?.setContent?.(draftPrompt);
      if (!isActive) return;
      inputComponent?.focus?.();
      draftPromptApplied = true;

      // Trigger subtle flash animation
      showInputFlash = true;
      draftPromptFlashTimer = setTimeout(() => {
        draftPromptFlashTimer = null;
        if (isActive) showInputFlash = false;
      }, 600);
    }, 100);
  });

  // Track unread status - mark agent as viewed when this panel is active
  // This prevents the workspace from being shown as "unread" in the spaces list
  // when the user is actively viewing the agent in the panel layout.
  // This handles the panel layout case.
  // Guard: only dispatch when agentId or isActive actually change to prevent cyclical re-dispatches.
  let lastViewedAgentId: string | undefined;
  let lastIsActive: boolean | undefined;
  $effect(() => {
    if (agentId === lastViewedAgentId && isActive === lastIsActive) return;
    const previousAgentId = lastViewedAgentId;
    lastViewedAgentId = agentId;
    lastIsActive = isActive;
    if (agentId && isActive) {
      appStore.dispatch(markAgentAsViewed(agentId));
    } else {
      // Panel is no longer active (user switched to another tab) —
      // clear so new messages for this agent are properly marked as unread.
      // Scoped to this panel's agent so a deactivating background panel's
      // trailing clear cannot tear down the newly viewed agent's chat
      // (monorepo#1215).
      const scopeAgentId = agentId || previousAgentId;
      if (scopeAgentId) {
        appStore.dispatch(clearCurrentlyViewedAgent(scopeAgentId));
      }
    }
  });

  // NOTE: the seen marker (agent.markSeen, PROTOCOL §5.5) is NOT advanced
  // from this component. It advances at three discrete triggers handled in
  // middleware — turn finish (streamEnded, gated on viewed tab + window
  // focus), user send (sendMessage), and stop-looking boundaries (tab close /
  // workspace switch via the divider-session boundary seam). See
  // $features/agent/mark-agent-seen.

  onDestroy(() => {
    // CRITICAL: Set destruction flag FIRST, before any other cleanup.
    // This prevents async callbacks (like unifiedOrchestrator.getQueue().then(...))
    // from accessing reactive state after destruction, which would cause
    // "N is not a function" errors in Svelte's reactive system.
    isComponentDestroyed = true;
    if (wizardPersistenceRequest) {
      appStore.dispatch(
        questionWizardReleaseRequested(instanceId, wizardPersistenceRequest.requestId),
      );
      wizardPersistenceRequest = null;
    }
    appStore.dispatch(inlineVisualDraftOwnerReleased(instanceId));
    if (workspace?.id) appStore.dispatch(chatPanelUiReleased(workspace.id, instanceId));
    transferPanelInterestLease(null);
    flushPendingDraftWrite();
    flushPendingSelectionWrites();
    cancelAllSendTransitions();
    if (cachedScrollRestoreRetryFrame !== null) {
      cancelAnimationFrame(cachedScrollRestoreRetryFrame);
      cachedScrollRestoreRetryFrame = null;
    }
    clearPendingSpacerCompensation();
    cancelReturnLanding();
    for (const timer of highlightRemovalTimers) clearTimeout(timer);
    highlightRemovalTimers.clear();
    cancelActiveFrames();

    // Cache the transcript scroll state so a remount restores the user's
    // reading position instead of re-entering at the bottom. Guarded
    // so a collapsed container or a pending (unconsumed) restore cannot
    // record a clamped ~0 scrollTop over a useful cached position.
    const effectiveFollowing = !transcriptDetached && shouldFollowBottom;
    if (
      workspace?.id &&
      agentId &&
      scrollContainer &&
      hasTranscriptContent &&
      canRecordChatScroll(effectiveFollowing)
    ) {
      setCachedChatScroll(workspace.id, agentId, {
        scrollTop: scrollContainer.scrollTop,
        shouldFollowBottom: effectiveFollowing,
      });
    }
    clearScrollbarDragTracking();

    // Clear currently viewed agent so other agents can properly be marked as
    // unread — scoped so a cached background tab's destroy cannot tear down
    // the currently viewed agent's chat (monorepo#1215).
    if (agentId) {
      appStore.dispatch(clearCurrentlyViewedAgent(agentId));
    }

    cancelPreviousMessageLoad?.();
    logger.info('ChatPanel destroyed', { instanceId, agentId });
    // Clean up subscriptions and scroll manager
    searchHighlightRequest += 1;
    pendingSearchWork = null;
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (deepOpenReleaseTimer !== null) clearTimeout(deepOpenReleaseTimer);
    messageHydrationPolicy.dispose();
    // Note: followBottom action cleanup is handled automatically by Svelte
    // Don't clear chat data - just cleanup listeners
    // The service will persist data for when the panel is reopened
  });

  // Notify parent of chat state updates (replaces the old store subscription callback)
  $effect(() => {
    if (typeof onChatUpdate !== 'function' || activeMessages.length === 0) return;
    const messages = activeMessages;
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');
    const lastAgentMessage = [...messages].reverse().find((m) => m.role === 'assistant');

    onChatUpdate({
      lastUserMessage: lastUserMessage
        ? getPresentedUserMessageText(lastUserMessage, workspace?.ownerPrincipalId)
        : undefined,
      lastAgentResponse: lastAgentMessage ? extractAllContent(lastAgentMessage) : undefined,
      isProcessing: $agentIsResponding$,
      messageCount: messages.length,
    });
  });

  function queueMutationBlocked(messageId?: string) {
    return (
      !workspace ||
      selectQueueMutationBlocked.select(appStore.state, agentId, workspace.id, messageId)
    );
  }

  async function handleSendAllQueuedMessages(messageIds: string[]) {
    if (!workspace || queueMutationBlocked())
      throw new Error(m.agent_chatSend_sendNowRejected_error());
    const originAgentId = agentId;
    const originWorkspaceId = workspace.id;
    const outcome = await appStore.dispatch(
      sendQueuedMessagesNowRequested(originAgentId, originWorkspaceId, [...messageIds]),
    );
    if (
      outcome === 'delivered' &&
      agentId === originAgentId &&
      workspace?.id === originWorkspaceId
    ) {
      void performLocalSendCleanup({ clearInput: false, followBottom: true });
    }
    return outcome;
  }

  async function handleClearAllQueuedMessages(messageIds: string[]) {
    if (!workspace || queueMutationBlocked())
      throw new Error(m.agent_chatSend_sendNowRejected_error());
    await appStore.dispatch(clearQueuedMessagesRequested(agentId, workspace.id, [...messageIds]));
  }

  // Build workspace context string for agent messages

  // Input history navigation callbacks (terminal-like up/down arrow)
  function handleHistoryPrev(): string | null {
    // If there are visible queued messages and we're not already navigating
    // history, edit the last queued message instead of cycling through sent
    // history
    if (visibleQueuedMessages.length > 0 && historyIndex === -1 && !inputValue.trim()) {
      const editStarted = queuedMessageListRef?.editLastMessage?.();
      if (editStarted) {
        // Return null so TipTapEditor doesn't change the input content
        // Focus will move to QueuedMessageList's inline edit textarea
        return null;
      }
    }

    if (inputHistory.length === 0) {
      return null;
    }

    if (historyIndex === -1) {
      // Starting to navigate - save current input
      savedInput = inputValue;
      historyIndex = inputHistory.length - 1;
    } else if (historyIndex > 0) {
      // Move to older entry
      historyIndex = historyIndex - 1;
    } else {
      // Already at oldest entry
      return null;
    }

    return inputHistory[historyIndex];
  }

  function handleHistoryNext(): string | null {
    if (historyIndex === -1) {
      // Not navigating history
      return null;
    }

    if (historyIndex < inputHistory.length - 1) {
      // Move to newer entry
      historyIndex = historyIndex + 1;
      return inputHistory[historyIndex];
    } else {
      // At the end of history - restore saved input
      historyIndex = -1;
      return savedInput;
    }
  }

  // Reset history navigation when user types
  function resetHistoryNavigation() {
    historyIndex = -1;
    savedInput = '';
  }

  // Add to input history when a message is sent
  function addToInputHistory(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;

    // Remove duplicate if it exists (move to end instead)
    const filtered = inputHistory.filter((item) => item !== trimmed);
    // Add to end (most recent)
    inputHistory = [...filtered, trimmed];

    // Limit history size to 100 entries
    if (inputHistory.length > 100) {
      inputHistory = inputHistory.slice(-100);
    }

    // Reset navigation state
    resetHistoryNavigation();
  }

  function performLocalSendCleanup(options: {
    clearInput?: boolean;
    /** Keep context chips and checked panels (a `/goal` command never sends them). */
    keepContext?: boolean;
    followBottom?: boolean;
    historyText?: string | null;
  }) {
    // Scroll + follow re-lock run synchronously: a stalled or rejecting
    // drafts.clear must never delay or skip them.
    if (options.followBottom) {
      beginScrollNavigation();
      // The sent message lands in the live tail, which a detached window
      // hides: return to the end first (collapse follows the bottom itself).
      if (!collapseDetachedWindow()) {
        shouldFollowBottom = true;
        if (scrollContainer) followToBottom(scrollContainer);
      }
    }

    if (options.historyText) {
      addToInputHistory(options.historyText);
    }

    if (options.clearInput) {
      // A drafts.get request may still be pending while the composer is usable.
      // Once this send owns the empty state, that stale response must not
      // restore the just-sent prompt into the editor.
      draftManager.invalidatePendingRestore();
      if (!options.keepContext) {
        setContextItems([]);
        // Checked panels/selections were folded into this send; uncheck them so
        // they do not ride along with the next message. A selection write still
        // deferred to the next frame must land first, or it would re-check
        // itself after the cleanup.
        flushPendingSelectionWrites();
        appStore.dispatch(clearMultiPanelChecked());
      }
      inputValue = '';
      inputComponent?.clear();
      commitDraftWrite('');
      appStore.dispatch(presenceTypingStopped());
      // Clear draft from backend when message is sent
      if (workspace && agentId) {
        appStore.dispatch(chatDraftClearRequested(workspace.id, agentId));
      }
    }
  }

  // Extract imageBlocks from any context item with imageData/imageMimeType
  // (file-type attachments and legacy inline-image items alike) plus
  // already-placed image items (attachmentId + imageMimeType → reference
  // arm, monorepo#3338), and attachment-reference fileBlocks from the
  // remaining placed-attachment items (file.placeAttachment — UUID +
  // metadata, no bytes). Inline image blocks are placed and swapped to
  // references by the send saga before the wire call.

  let pendingEvidenceSend = $state.raw<{
    capture: PreparedChatDraftCapture;
    controller: AbortController;
  } | null>(null);
  $effect(() => {
    const pending = pendingEvidenceSend;
    if (pending && (!isActive || !draftManager.isCurrentDraft(pending.capture)))
      pending.controller.abort();
  });
  onDestroy(() => pendingEvidenceSend?.controller.abort());

  // Conversation goal: a leading `/goal` composer send is a daemon command,
  // not a message. It gets no optimistic bubble, launch animation or thinking
  // state; the composer clears only when the daemon accepts it.
  const goalSupported$ = selectConversationGoalSupported();
  let goalCommandError = $state<string | null>(null);
  // The agent whose `/goal` request is in flight; a late outcome for another
  // agent (the panel switched) is ignored and never blocks this one.
  let goalCommandPendingAgent: string | null = null;
  $effect(() => {
    void inputValue;
    void agentId;
    goalCommandError = null;
  });

  function sendGoalCommand(text: string): boolean {
    if (!$goalSupported$ || !workspace || !isGoalCommandText(text)) return false;
    if (goalCommandPendingAgent === agentId) return true;
    const sentAgentId = agentId;
    const capture = draftManager.captureDraft();
    const { imageBlocks, fileBlocks } = extractAttachmentBlocks([
      ...getContextItems(),
      ...(inputComponent?.getInlineImageContextItems?.() ?? []),
    ]);
    if (imageBlocks.length > 0 || fileBlocks.length > 0 || (capture?.attachments.length ?? 0) > 0) {
      goalCommandError = goalErrorMessage({ kind: 'attachments' });
      return true;
    }
    goalCommandPendingAgent = sentAgentId;
    goalCommandError = null;
    void appStore
      .dispatch(goalCommandSendRequested(workspace.id, sentAgentId, text))
      .then((outcome) => {
        if (agentId !== sentAgentId) return;
        if (!outcome.ok) {
          goalCommandError = goalErrorMessage(outcome.error);
          return;
        }
        if (capture ? draftManager.isCurrentDraft(capture) : inputValue === text)
          void performLocalSendCleanup({
            clearInput: true,
            keepContext: true,
            followBottom: true,
            historyText: text,
          });
      })
      .catch(() => {
        if (agentId === sentAgentId) goalCommandError = goalErrorMessage({ kind: 'failed' });
      })
      .finally(() => {
        if (goalCommandPendingAgent === sentAgentId) goalCommandPendingAgent = null;
      });
    return true;
  }

  // Resume cost (PROTOCOL `methods/agents.md` "Resume cost"): before a user
  // send re-sends a large, cache-expired context, ask first. The draft stays
  // in the composer until a choice sends it; Cancel keeps it.
  let resumePrompt = $state.raw<{
    agentId: string;
    text: string;
    source: ChatSendSource;
    info: ResumePromptInfo;
  } | null>(null);
  let handOffDraft = $state.raw<{
    agentId: string;
    text: string;
    source: ChatSendSource;
    carry: HandOffCarry;
    cleanup: Parameters<typeof performLocalSendCleanup>[0];
    capture?: PreparedChatDraftCapture;
    prepareCarry?: (signal: AbortSignal) => Promise<HandOffPrepareOutcome>;
  } | null>(null);

  // The composer as an ordinary send reads it: attachments and checked notes
  // ride on the successor's first message, and the context an ordinary send
  // passes as stdinContext is appended to its text.
  function readComposerForSend() {
    return {
      contextItems: [
        ...getContextItems(),
        ...(inputComponent?.getInlineImageContextItems?.() ?? []),
        ...(inputComponent?.getMentionContextItems?.() ?? []),
      ],
      checkedPanels: selectCheckedPanels.select(appStore.state),
      checkedSelections: selectCheckedSelections.select(appStore.state),
      noteIds: selectCheckedNoteIds.select(appStore.state),
      pickedMentions: inputComponent?.getPickedMentionsMetadata?.(),
    };
  }

  function openHandOffFromDraft(text: string, source: ChatSendSource) {
    const plan = planChatSend(source, text, readComposerForSend);
    const fields = plan.fields as {
      contextItems?: ContextItem[];
      imageBlocks?: HandOffCarry['imageBlocks'];
      fileBlocks?: HandOffCarry['fileBlocks'];
      noteIds?: string[];
      workspaceContextStr?: string;
    };
    const capture = source === 'composer' ? draftManager.captureDraft() : null;
    const hasEvidence = !!capture?.attachments.some((item) => item.screen !== undefined);
    handOffDraft = {
      agentId,
      text,
      source,
      carry: {
        ...(!hasEvidence && fields.imageBlocks?.length ? { imageBlocks: fields.imageBlocks } : {}),
        ...(!hasEvidence && fields.fileBlocks?.length ? { fileBlocks: fields.fileBlocks } : {}),
        ...(fields.noteIds?.length ? { noteIds: fields.noteIds } : {}),
        ...(fields.workspaceContextStr ? { contextText: fields.workspaceContextStr } : {}),
      },
      cleanup: plan.cleanup,
      ...(hasEvidence && capture
        ? {
            capture,
            prepareCarry: (signal: AbortSignal) =>
              prepareChatHandOffCarry({
                capture,
                drafts: draftManager,
                items: fields.contextItems ?? [],
                text,
                noteIds: fields.noteIds,
                signal,
                warm: recordingWarm,
              }),
          }
        : {}),
    };
  }

  function handleResumeChoice(choice: ResumeChoice) {
    const held = resumePrompt;
    resumePrompt = null;
    if (!held || held.agentId !== agentId || choice === 'cancel') return;
    if (choice === 'handOff') {
      openHandOffFromDraft(held.text, held.source);
      return;
    }
    handleSend(held.text, held.source, { resumeChoice: choice });
  }

  function handleContextCompact() {
    if (!workspace || !agentId) return;
    return appStore.dispatch(agentCompactRequested(workspace.id, agentId));
  }

  function handleContextHandOff() {
    if (!workspace || !agentId) return;
    flushPendingDraftWrite();
    openHandOffFromDraft(inputValue, 'composer');
  }

  const contextActions = $derived(
    contextActionAvailability({
      session: $agentSession$,
      compactSupported: $compactSupported$,
      handOffSupported: $handOffSupported$,
      hidesAgentCreation: $hidesAgentCreation$,
      isResponding: $agentIsResponding$,
    }),
  );
  const hasContextUsage = $derived(!!$agentSession$?.contextUsage);

  $effect(() => {
    const update = onContextUsageMenuChange;
    if (!update || !hasContextUsage || $showContextUsageInPromptBox$ || isRetiredSession) return;
    update(contextUsageMenu);
    return () => update(undefined);
  });

  // The successor got the draft and its context: clear them as an ordinary
  // send does, unless the user edited the composer since.
  function handleHandOffDone() {
    const held = handOffDraft;
    handOffDraft = null;
    if (held?.source !== 'composer') return;
    // The successor tab may already have taken focus in this panel before
    // `onDone` runs, so compare the captured draft without gating on `isActive`.
    const unchanged = held.capture
      ? draftManager.isCurrentDraft(held.capture, { allowInactive: true })
      : inputValue.trim() === held.text.trim();
    if (unchanged) void performLocalSendCleanup(held.cleanup);
  }

  // Handle sending messages
  function handleSend(
    text: string,
    source: ChatSendSource,
    {
      resumeChoice,
      forceSubmit = false,
    }: { resumeChoice?: 'send' | 'compact'; forceSubmit?: boolean } = {},
  ) {
    // Gather DOM state only. Validation, queue decisions, serialization,
    // shared/domain cleanup, and send side effects live in sagas.
    if (!workspace || !isActive) {
      logger.warn('[ChatPanel] Dropping send: panel has no workspace or is inactive', {
        agentId,
        hasWorkspace: !!workspace,
        isActive,
      });
      return;
    }
    flushPendingDraftWrite();
    if (source === 'composer' && sendGoalCommand(text)) return;
    if (!forceSubmit && !resumeChoice) {
      const resume = resumePromptForSend(appStore.state, agentId);
      if (resume) {
        resumePrompt = { agentId, text, source, info: resume };
        return;
      }
    }
    const compactFirst = resumeChoice === 'compact' ? { compactFirst: true } : {};

    // A suggested prompt sends bare and leaves the composer intact; only a
    // composer submit reads (and afterwards clears) the composer's context.
    const plan = planChatSend(source, text, readComposerForSend);
    const userAppMessageId = createAppMessageId();
    const animateSend = (forceSubmit || !$agentIsResponding$) && !plan.hasAttachments;

    const payload = {
      wsId: workspace.id,
      text,
      userAppMessageId,
      ...plan.fields,
      agentName,
      agentModel,
      isInitialWorkspaceAgent,
      ...compactFirst,
      ...(forceSubmit ? { forceSubmit: true } : {}),
    };
    const capture = source === 'composer' ? draftManager.captureDraft() : null;
    if (capture?.attachments.some((attachment) => attachment.screen !== undefined)) {
      if (pendingEvidenceSend) return;
      const pending = { capture, controller: new AbortController() };
      pendingEvidenceSend = pending;
      // The application service owns persistence, preparation and admission. UI cleanup is
      // conditional on the unchanged capture, so typing during preparation is retained.
      void submitPreparedChatMessage({
        capture,
        drafts: draftManager,
        items: 'contextItems' in plan.fields ? plan.fields.contextItems : [],
        payload,
        signal: pending.controller.signal,
        warm: recordingWarm,
      })
        .then((admitted) => {
          if (admitted && draftManager.isCurrentDraft(capture)) {
            prepareMessageSendTransition(text, {
              enabled: false,
              followBottom: true,
              userAppMessageId,
            });
            void performLocalSendCleanup(plan.cleanup);
          }
        })
        .finally(() => {
          if (pendingEvidenceSend === pending) pendingEvidenceSend = null;
        });
      return;
    }

    // Dispatch all orchestration to the send-message saga
    if (!submitChatMessage(appStore, agentId, payload)) return;

    prepareMessageSendTransition(text, {
      enabled: animateSend,
      allowOverlap: forceSubmit,
      followBottom: true,
      userAppMessageId,
    });

    void performLocalSendCleanup(plan.cleanup);
  }

  // Handle stopping the current generation
  function handleStop() {
    appStore.dispatch(agentSessionStopChatRequested(agentId));
  }

  // Handle retrying the last failed message
  function handleRetry() {
    if (!workspace || !agentId) return;

    // When agent status is "error" (spawn failure after retries exhausted),
    // call the new agent.retry RPC to redrive the failed spawn.
    // Otherwise fall through to the regular retry-last-message path.
    const currentStatus = $agentSession$?.status;
    if (currentStatus === AgentStatus.Error) {
      const pending = selectRetryAgentUi.select(appStore.state, workspace.id, instanceId);
      if (pending?.status === 'pending') return;
      appStore.dispatch(
        chatPanelRetryAgentRequested(workspace.id, instanceId, crypto.randomUUID(), agentId),
      );
      return;
    }

    // Normal retry path for non-error statuses
    void requestChatMessageRetry(agentId, workspace.id);
  }

  // Handle retrying with a specific model (when current model is unavailable)
  function handleRetryWithModel(model: string) {
    if (!workspace) return;
    void requestChatMessageRetry(agentId, workspace.id, model);
  }

  // Handle retrying the quota-failed turn on a different provider (#4455).
  // The saga owns the two-step move (resolve a model on the target provider,
  // switch the live session, then redrive) — this only names the provider.
  function handleRetryWithProvider(providerId: string) {
    if (!workspace) return;
    appStore.dispatch(agentSessionRetryWithProviderRequested(agentId, workspace.id, providerId));
  }

  // Handle retrying from a stalled turn: cancel it and re-send the same input
  // (monorepo#3402). The saga no-ops if the stall cleared before it runs.
  function handleStalledRetry() {
    if (!workspace) return;
    appStore.dispatch(agentSessionRetryFromStalledRequested(agentId, workspace.id));
  }

  // Retired sessions (PROTOCOL §5.5) are read-only: withhold the mutating
  // retry callbacks so StreamingStatus never renders Retry/Retry-with-model
  // or stalled-retry affordances that would hit the daemon's retired-session
  // guard.
  const gatedRetry = $derived(isRetiredSession ? undefined : handleRetry);
  const gatedRetryWithModel = $derived(isRetiredSession ? undefined : handleRetryWithModel);
  const gatedRetryWithProvider = $derived(isRetiredSession ? undefined : handleRetryWithProvider);
  const gatedStalledRetry = $derived(isRetiredSession ? undefined : handleStalledRetry);

  const effectiveQuotaExceeded = $derived(
    resolveEffectiveQuotaExceeded({
      liveQuotaExceeded: $chatQuotaExceeded$,
      liveError: $chatError$,
      session: $agentSession$,
    }),
  );

  /**
   * The exhausted provider, carrying its configuration label — StreamingStatus
   * cannot resolve that name itself because the offer list below deliberately
   * excludes the exhausted provider.
   */
  const quotaExceeded = $derived.by(() => {
    const quota = effectiveQuotaExceeded;
    if (!quota) return null;
    void $providerCatalogEntries$;
    void $workspaceCatalogEpoch$;
    return {
      ...quota,
      displayName: selectProviderConfigurationLabel.select(
        appStore.state,
        quota.providerId,
        workspace?.id,
      ),
    };
  });

  /**
   * Providers we can offer as a quota retry target: the
   * "enabled ∧ visible ∧ probe-available ∧ signed-in" set minus the provider
   * that just ran out (`selectQuotaRetryProviderIds`). The exhausted one is
   * covered by the banner's plain Retry (limits reset), a signed-out one would
   * be a dead end, and an empty list leaves only that plain Retry. Each offer
   * is labelled by configuration: when a named profile runs out, its provider's
   * Default (a separate account and quota) reads `<Provider> · Default`, not a
   * bare name that looks like the same provider again.
   */
  const quotaRetryProviders = $derived.by(() => {
    const quota = effectiveQuotaExceeded;
    if (!quota) return [];
    void $providerCatalogEntries$;
    void $availableEnabledProviderIds$;
    void $enabledProviders$;
    void $providerStatusMap$;
    void $workspaceCatalogEpoch$;
    return selectContextQuotaRetryProviderIds
      .select(appStore.state, quota.providerId, workspace?.id)
      .map((id) => ({
        id,
        displayName: selectProviderConfigurationLabel.select(appStore.state, id, workspace?.id),
      }));
  });

  // Handle changing the specialist for an agent
  // The specialist can be changed at any time - even after messages have been sent.
  // The new specialist behavior will apply to subsequent messages.
  function handleSpecialistChange(specialistId: string | null) {
    if (!workspace || !agentId) return;

    const session = $agentSession$;
    if (!session) return;

    logger.info('Changing agent specialist', { agentId, specialistId });
    // A composer pick counts as a recent use for every specialist picker's MRU order.
    appStore.dispatch(rememberWorkspaceInitializerRecentSpecialist(specialistId));

    let behaviorPrompt: string | undefined;
    let newModel: string | null | undefined;
    let specialistName: string | undefined;

    if (specialistId) {
      // Direct specialist selected
      const reduxState = appStore.state;
      const specialist = selectContextSpecialists
        .select(reduxState, workspace.id)
        .find((s) => s.id === specialistId);
      behaviorPrompt = specialist ? specialist.defaultBehaviorPrompt : undefined;
      // Prefer the workspace's explicit or daemon-resolved model before the current session.
      newModel =
        selectEffectiveModel.select(reduxState, specialistId, workspace.id) || session.model;
      specialistName = specialist?.name;
    } else {
      // Blank agent - no specialist
      newModel = session.model;
    }

    // Update session metadata with new specialist AND behavior prompt
    // The backend reads behaviorPrompt from metadata to build the system prompt
    // Update only the fields this picker owns; copied metadata is never a patch.
    appStore.dispatch(
      updateAgentSessionFields(agentId, {
        model: newModel,
        metadataPatch: {
          specialist: specialistId === null ? { op: 'clear' } : { op: 'set', value: specialistId },
          behaviorPrompt: { op: 'set', value: behaviorPrompt ?? '' },
          specialistName: { op: 'set', value: specialistName ?? '' },
        },
      }),
    );

    // Persist only the specialist fields resolved by this picker change.
    const saveAction = saveAgentSessionRequested(workspace.id, agentId, true, {
      specialistUpdate: {
        specialist: specialistId,
        rememberSpecialist: true,
        ...(specialistId && newModel !== undefined ? { model: newModel } : {}),
        ...(specialistId === null
          ? { systemPrompt: null }
          : behaviorPrompt !== undefined
            ? { systemPrompt: behaviorPrompt }
            : {}),
      },
      specialistRollback: {
        model: session.model,
        metadataPatch: {
          specialist:
            session.metadata?.specialist === undefined
              ? { op: 'clear' }
              : { op: 'set', value: session.metadata.specialist },
          behaviorPrompt:
            session.metadata?.behaviorPrompt === undefined
              ? { op: 'clear' }
              : { op: 'set', value: session.metadata.behaviorPrompt },
          specialistName:
            session.metadata?.specialistName === undefined
              ? { op: 'clear' }
              : { op: 'set', value: session.metadata.specialistName },
        },
      },
    });
    // The mutation saga owns rollback and the user-visible error; retain
    // specialist-specific failure context in the log.
    void appStore.dispatch(saveAction).catch((error) => {
      logger.error('Failed to persist agent specialist change', { agentId, error });
    });
    logger.info('Agent specialist change dispatched', {
      agentId,
      specialistId,
      newModel,
      hasBehaviorPrompt: !!behaviorPrompt,
      behaviorPromptLength: behaviorPrompt?.length || 0,
    });
  }

  function handleForceSubmitQueued() {
    if (!workspace || !isActive || isRetiredSession) return;
    if (pendingQuestions && !questionWizardCollapsed) return;
    queuedMessageListRef?.forceSendQueued?.();
  }

  // Handle editing a user message and regenerating. The confirmation gate
  // lives in ChatMessage (the edit UI) — by the time this runs the user has
  // already confirmed the destructive truncation. `blocks` carries the
  // attachment blocks rebuilt from the edit strip (imageBlocks +
  // attachment-reference fileBlocks) so attachments ride the regenerated
  // message (PROTOCOL §5.5).
  function handleEditMessage(
    messageId: string,
    newText: string,
    model?: string,
    blocks?: {
      imageBlocks?: Array<{
        type: 'image';
        data?: string;
        mimeType?: string;
        attachmentId?: string;
      }>;
      fileBlocks?: Array<{
        type: 'file';
        attachmentId: string;
        fileName: string;
        mimeType?: string;
        size?: number;
      }>;
    },
  ) {
    if (!workspace) return;
    const options =
      model || blocks?.imageBlocks?.length || blocks?.fileBlocks?.length
        ? {
            ...(model ? { model } : {}),
            ...(blocks?.imageBlocks?.length ? { imageBlocks: blocks.imageBlocks } : {}),
            ...(blocks?.fileBlocks?.length ? { fileBlocks: blocks.fileBlocks } : {}),
          }
        : undefined;
    const action = agentSessionEditAndRegenerateRequested(
      agentId,
      workspace.id,
      messageId,
      newText,
      options,
    );
    appStore.dispatch(action);
    // Failures are surfaced via toast by the edit-regenerate saga.
    // No launch-bubble transition on this path (there is no composer origin);
    // just re-engage auto-follow and scroll so the regeneration is visible.
    void performLocalSendCleanup({ followBottom: true });
  }

  // Handle regenerating from a specific assistant message
  function handleRegenerateFromMessage(assistantMessageId: string) {
    if (!workspace) return;
    const action = agentSessionRegenerateFromMessageRequested(
      agentId,
      workspace.id,
      assistantMessageId,
    );
    appStore.dispatch(action);
    // Failures are surfaced via toast by the regenerate saga (before it
    // delegates) or by the edit-regenerate saga it delegates to.
  }

  // Handle selecting a suggested prompt (click, Ctrl/Alt+1-3, starter
  // prompts) - sends the prompt bare and keeps the composer draft intact.
  function handleSelectSuggestedPrompt(prompt: string) {
    handleSend(prompt, 'suggested-prompt');
  }

  function isSuggestedPromptShortcutVisible(index: number): boolean {
    const hint = scrollContainer?.querySelectorAll<HTMLElement>('[data-suggested-prompt-hint]')[
      index
    ];
    // Hidden hints still occupy layout (reserved space), so their box is not proof.
    if (!scrollContainer || !hint || hint.dataset.hintVisible !== 'true') return false;
    // Read the targeted hint at keypress time: scroll/resize can precede an
    // IntersectionObserver delivery, and only part of the prompt list may be visible.
    const target = hint.getBoundingClientRect();
    const clip = scrollContainer.getBoundingClientRect();
    return (
      target.width > 0 &&
      target.height > 0 &&
      target.top >= Math.max(clip.top, 0) &&
      target.bottom <= Math.min(clip.bottom, window.innerHeight) &&
      target.left >= Math.max(clip.left, 0) &&
      target.right <= Math.min(clip.right, window.innerWidth)
    );
  }

  // Handle editing a suggested prompt - loads into input without sending
  async function handleEditSuggestedPrompt(prompt: string) {
    if (!isActive) return;
    inputValue = prompt;
    await inputComponent?.setContent?.(prompt);
    if (!isActive) return;
    inputComponent?.focus?.();
  }

  let questionWizard = $state<QuestionWizard>();
  let handledAttentionFocus = $state(0);
  $effect(() => {
    const request = attentionFocusRequest;
    const action = getChatAttentionFocusAction(request, {
      active: isActive,
      handledRequestId: handledAttentionFocus,
      questionMessageId: pendingQuestions?.messageId ?? null,
      collapsed: questionWizardCollapsed,
      questionReady: !!questionWizard,
      promptReady: !!inputComponent && !draftManager.gateActive,
    });
    if (!request || !action) return;
    if (action === 'expand-question' || action === 'collapse-question') {
      const collapsed = action === 'collapse-question';
      handleQuestionWizardCollapsed(collapsed);
      return;
    }
    let cancelled = false;
    void tick().then(() => {
      if (cancelled || !isActive || attentionFocusRequest?.requestId !== request.requestId) return;
      const focused = action === 'focus-question' ? questionWizard?.focusQuestion() : focusPrompt();
      if (focused) handledAttentionFocus = request.requestId;
    });
    return () => {
      cancelled = true;
    };
  });

  // The question a tray row asked to show. A hidden card reopens on a later
  // store tick, so scrolling and focus wait until it is open.
  let trayQuestionRevealRequestId = 0;
  let trayQuestionReveal = $state<{
    messageId: string;
    key: string;
    target: 'inline' | 'composer';
    requestId: number;
  } | null>(null);
  $effect(() => {
    const reveal = trayQuestionReveal;
    if (!reveal) return;
    const idx = pendingQuestions?.questions.findIndex((q) => q.attachmentId === reveal.key) ?? -1;
    const targetValid =
      reveal.target === 'inline'
        ? inlinePendingQuestionMessageId === reveal.messageId
        : pendingQuestions?.messageId === reveal.messageId &&
          inlinePendingQuestionMessageId === null;
    if (!isActive || !targetValid || idx < 0) {
      trayQuestionReveal = null;
      return;
    }
    if (questionWizardCollapsed) {
      handleQuestionWizardCollapsed(false);
      return;
    }
    const draft = questionWizardDraft;
    if (!draft || $questionUiConsumer$?.status !== 'ready') return;
    if (draft.idx !== idx) {
      handleQuestionWizardDraftChanged({ ...draft, idx });
      return;
    }
    if (reveal.target === 'composer') {
      if (!questionWizard) return;
      let cancelled = false;
      void tick().then(() => {
        if (cancelled || trayQuestionRevealRequestId !== reveal.requestId) return;
        trayQuestionReveal = null;
        questionWizard?.focusQuestion();
      });
      return () => {
        cancelled = true;
      };
    }
    let cancelled = false;
    void tick().then(() => {
      if (cancelled || trayQuestionRevealRequestId !== reveal.requestId) return;
      trayQuestionReveal = null;
      void showInlineQuestions(reveal.messageId, reveal.key, reveal.requestId);
    });
    return () => {
      cancelled = true;
    };
  });

  // Export functions for parent components
  export function focusPrompt(): boolean {
    if (!isActive) return false;
    const result = inputComponent?.focus?.() ?? false;
    if (result && typeof result === 'boolean') {
      onFocus?.();
      return result;
    }
    return false;
  }

  function clearSelectionQuoteHighlight() {
    if (typeof CSS !== 'undefined') {
      CSS.highlights?.delete('chat-quote-selection');
    }
  }

  function setSelectionQuoteHighlight(ranges: readonly Range[]) {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    CSS.highlights.set('chat-quote-selection', new Highlight(...ranges));
  }

  function measureQuotePopoverBounds(): QuotePopoverBounds {
    const viewportRight = typeof window !== 'undefined' ? window.innerWidth : 1000;
    const viewportBottom = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = panelElement?.getBoundingClientRect();
    if (!rect) {
      return { left: 0, top: 0, right: viewportRight, bottom: viewportBottom };
    }
    return {
      left: Math.max(0, rect.left),
      top: Math.max(0, rect.top),
      right: Math.min(viewportRight, rect.right),
      bottom: Math.min(viewportBottom, rect.bottom),
    };
  }

  function canStartSelectionQuote(): boolean {
    if (!isActive || !scrollContainer || !panelElement || !inputComponent) return false;
    if (!workspace || !$agentSession$ || isRetiredSession || draftManager.gateActive) return false;
    if (pendingQuestions && !questionWizardCollapsed) return false;
    return true;
  }

  function releaseSelectionQuoteScrollPause() {
    const container = scrollContainer;
    if (!container || !shouldFollowBottom || container.clientHeight <= 0) return;
    const distance = Math.max(
      0,
      container.scrollHeight - container.clientHeight - container.scrollTop,
    );
    if (distance > 2) {
      shouldFollowBottom = false;
    }
  }

  function cancelSelectionQuote() {
    if (untrack(() => activeSelectionQuote) !== null) {
      releaseSelectionQuoteScrollPause();
      activeSelectionQuote = null;
      clearSelectionQuoteHighlight();
    }
  }

  function openSelectionQuoteFromSelection(): boolean {
    if (untrack(() => activeSelectionQuote) !== null) return false;

    if (
      !canStartSelectionQuote() ||
      untrack(() => showSearch) ||
      isIndependentTextControl(document.activeElement) ||
      isFocusInTerminal(document.activeElement as HTMLElement | null)
    ) {
      return false;
    }

    const captured = captureTranscriptSelection(scrollContainer);
    if (!captured) return false;

    setSelectionQuoteHighlight(captured.ranges);
    window.getSelection()?.removeAllRanges();
    activeSelectionQuote = {
      text: captured.text,
      rawText: captured.rawText,
      comment: '',
      ranges: captured.ranges,
      anchorRect: captured.anchorRect,
      bounds: measureQuotePopoverBounds(),
      messageIds: captured.messageIds,
      occurrenceIndex: captured.occurrenceIndex,
    };
    return true;
  }

  function commitSelectionQuote(comment: string) {
    const quote = untrack(() => activeSelectionQuote);
    if (!quote) return;
    releaseSelectionQuoteScrollPause();
    activeSelectionQuote = null;
    clearSelectionQuoteHighlight();
    window.getSelection()?.removeAllRanges();
    const formatted = formatQuotedChatComment(quote.text, comment);
    if (!formatted) return;
    if (inputComponent?.appendText(formatted)) {
      onFocus?.();
    }
  }

  function handleSelectionQuoteKeyDown(event: KeyboardEvent): boolean {
    if (!isActive) return false;

    if (activeSelectionQuote) {
      if (!(selectionQuotePopoverRef?.isAwaitingInitialFocus() ?? true)) return false;
      if (event.isComposing) return false;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelSelectionQuote();
        return true;
      }
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        commitSelectionQuote(activeSelectionQuote.comment);
        return true;
      }
      if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        activeSelectionQuote = {
          ...activeSelectionQuote,
          comment: activeSelectionQuote.comment.slice(0, -1),
        };
        return true;
      }
      if (
        isSelectionQuoteTriggerKey(event) ||
        (!event.defaultPrevented &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          event.key === ' ')
      ) {
        event.preventDefault();
        event.stopPropagation();
        activeSelectionQuote = {
          ...activeSelectionQuote,
          comment: activeSelectionQuote.comment + event.key,
        };
        return true;
      }
      return false;
    }

    if (!canStartSelectionQuote() || !isSelectionQuoteTriggerKey(event)) return false;
    if (
      isIndependentTextControl(event.target) ||
      isIndependentTextControl(document.activeElement) ||
      isFocusInTerminal(document.activeElement as HTMLElement | null)
    ) {
      return false;
    }

    const captured = captureTranscriptSelection(scrollContainer);
    if (!captured) return false;

    event.preventDefault();
    event.stopPropagation();
    setSelectionQuoteHighlight(captured.ranges);
    window.getSelection()?.removeAllRanges();
    activeSelectionQuote = {
      text: captured.text,
      rawText: captured.rawText,
      comment: event.key,
      ranges: captured.ranges,
      anchorRect: captured.anchorRect,
      bounds: measureQuotePopoverBounds(),
      messageIds: captured.messageIds,
      occurrenceIndex: captured.occurrenceIndex,
    };
    return true;
  }

  $effect(() => {
    const container = scrollContainer;
    if (!isActive || !container) return;

    let suppressNextClick = false;
    let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

    const clearSuppressClick = () => {
      suppressNextClick = false;
      if (suppressClickTimer !== null) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      clearSuppressClick();
      isPointerSelectingTranscript = true;
    };

    const onPointerUp = () => {
      if (!isPointerSelectingTranscript) return;
      isPointerSelectingTranscript = false;
      if (openSelectionQuoteFromSelection()) {
        // Suppress the synthetic click that follows a pointer drag-select so
        // clickable commentable rows (e.g. suggested prompts) do not activate.
        suppressNextClick = true;
        suppressClickTimer = setTimeout(clearSuppressClick, 0);
      }
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressNextClick) return;
      clearSuppressClick();
      event.preventDefault();
      event.stopPropagation();
    };

    const onSelectionChange = () => {
      if (isPointerSelectingTranscript) return;
      openSelectionQuoteFromSelection();
    };

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('click', onClickCapture, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      isPointerSelectingTranscript = false;
      clearSuppressClick();
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  });

  $effect(() => {
    if (showSearch) cancelSelectionQuote();
  });

  $effect(() => {
    if (!isActive) return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      handleSelectionQuoteKeyDown(event);
    };
    window.addEventListener('keydown', onCaptureKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onCaptureKeyDown, true);
    };
  });

  $effect(() => {
    const active = isActive;
    const currentAgentId = agentId;
    const currentWorkspaceId = resolvedWorkspaceId;
    void currentAgentId;
    void currentWorkspaceId;
    if (!active) cancelSelectionQuote();
    return () => {
      cancelSelectionQuote();
    };
  });

  $effect(() => {
    const quote = activeSelectionQuote;
    const container = scrollContainer;
    if (!quote || !container) return;
    let ranges = untrack(() => quote.ranges);
    const anchorTarget = untrack(() => ({
      rawText: quote.rawText,
      text: quote.text,
      messageIds: quote.messageIds,
      occurrenceIndex: quote.occurrenceIndex,
    }));
    let mutationFrame: number | null = null;

    const updateAnchor = () => {
      const current = untrack(() => activeSelectionQuote);
      if (!current) return;
      const resolved = reanchorSelectionRanges(container, ranges, anchorTarget);
      if (!resolved) return;
      if (resolved.reanchored) {
        ranges = resolved.ranges;
        current.ranges = resolved.ranges;
        setSelectionQuoteHighlight(resolved.ranges);
      }
      const nextBounds = measureQuotePopoverBounds();
      if (!selectionAnchorRectsEqual(current.anchorRect, resolved.anchorRect)) {
        current.anchorRect = resolved.anchorRect;
      }
      if (!quotePopoverBoundsEqual(current.bounds, nextBounds)) {
        current.bounds = nextBounds;
      }
    };

    const scheduleAnchorSync = () => {
      if (mutationFrame !== null) return;
      mutationFrame = requestAnimationFrame(() => {
        mutationFrame = null;
        updateAnchor();
      });
    };

    const observer = new MutationObserver(scheduleAnchorSync);
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    container.addEventListener('scroll', updateAnchor, { passive: true });
    window.addEventListener('resize', updateAnchor, { passive: true });
    return () => {
      if (mutationFrame !== null) cancelAnimationFrame(mutationFrame);
      observer.disconnect();
      container.removeEventListener('scroll', updateAnchor);
      window.removeEventListener('resize', updateAnchor);
    };
  });

  export function scrollToTop() {
    if (!isActive) return;
    // Explicit navigation (controls outside the scroll container) ends the
    // return landing so its safety net never pulls the viewport back.
    cancelReturnLanding();
    smoothScrollToPosition(0);
  }

  const showJumpToLatest = $derived(showScrollToBottom || transcriptDetached);

  /** The watch tray floats over the transcript, which scrolls and fades beneath it. */
  const composerOverlayPx = $derived(
    !!workspace?.id && showTranscriptUtilityCard && $condensed$ && hasVisibleTranscriptUtility
      ? 44
      : 0,
  );
  /** Clear the band under the watch tray, then fade the transcript in above it. */
  function transcriptBottomFade(overlay: number, fade: number) {
    return `linear-gradient(to top, transparent ${overlay}px, rgb(0 0 0 / 0.3) ${overlay + fade * 0.3}px, rgb(0 0 0 / 0.7) ${overlay + fade * 0.6}px, #000 ${overlay + fade}px)`;
  }

  export function scrollToBottom() {
    if (!isActive) return;
    cancelReturnLanding();
    if (unreadEntryHold) releaseUnreadEntryHold();
    cancelPendingCachedScrollRestore();
    const container = scrollContainer;
    if (!container) return;
    // The end of a detached transcript is not loaded: show the live tail.
    if (collapseDetachedWindow()) return;
    const getContainer = beginScrollNavigation();
    if (prefersReducedMotion()) {
      shouldFollowBottom = true;
      followToBottom(container);
      return;
    }
    shouldFollowBottom = false;
    const navigationId = scrollNavigationId;
    scrollToBottomNavigationId = navigationId;
    animateScrollTo(
      getContainer,
      (current) => Math.max(0, current.scrollHeight - current.clientHeight),
      spring.moderate.settleMs,
      () => {
        if (scrollToBottomNavigationId === navigationId) scrollToBottomNavigationId = null;
        if (!getContainer()) return;
        shouldFollowBottom = true;
        followToBottom(container);
      },
    );
  }

  export async function navigateToUserMessage(messageId: string): Promise<boolean> {
    if (!isActive) return false;
    cancelReturnLanding();
    if (!userMessageNavigationItems.some((message) => message.id === messageId)) return false;
    const getContainer = beginScrollNavigation();
    // Index-only row: the message is outside the loaded transcript (neither
    // the loaded scrollback nor the live tail — messageIdToTurnKey spans
    // both). Seek the page containing it (§5.5 aroundMessageId) into the
    // history segment, same as the deep-open helper; on failure (message deleted
    // / seek rejected) the helper logs and we bail, leaving the conversation
    // where it is. Resident rows scroll directly, keeping the tail intact.
    if (agentId && !isMessageRenderedInCurrentWindow(messageId)) {
      if (!(await seekConversationToMessage(agentId, messageId, workspace?.id))) return false;
      if (!getContainer()) return false;
      if (isDaemonCondensedActiveOrActivating()) {
        while (getContainer() && !condensedTimelineViewIsCurrent()) {
          if (!(await waitForActiveFrame())) return false;
        }
        if (!getContainer()) return false;
      }
      await tick();
    }
    if (!getContainer()) return false;
    const targetElement = await forceRenderAndFindMessage(messageId, getContainer);
    if (!getContainer() || !targetElement) return false;
    currentMessageIndex = getMessageIndex(messageId);
    smoothScrollTo(targetElement, 'start', undefined, getContainer);
    targetElement.classList.add('message-highlight-flash');
    scheduleHighlightRemoval(targetElement, 'message-highlight-flash', 600);
    scheduleDeepOpenRelease();
    return true;
  }

  /**
   * Refresh the full-history user-message index (called when the navigator
   * popover opens). Single-flight; a daemon that predates the method
   * (unsupported) is remembered so reopen stays tail-only without refetching.
   * Other failures keep the cached index (or tail-only) silently.
   */
  export function refreshUserMessageIndex(): void {
    const workspaceId = workspace?.id;
    if (!isActive || !workspaceId || !agentId) return;
    const current = selectUserMessageIndexUi.select(appStore.state, workspaceId, instanceId);
    if (current?.status === 'pending' || current?.unsupported) return;
    appStore.dispatch(
      userMessageIndexRequested(
        workspaceId,
        instanceId,
        crypto.randomUUID(),
        agentId,
        selectChatAgentState.select(appStore.state, agentId).scrollbackDiscardEpoch,
      ),
    );
  }

  export function getMessages() {
    return $agentMessages$;
  }

  export function getNavigationState() {
    if (!isActive) {
      return {
        userMessageCount: $agentMessages$.filter((message) => message.role === 'user').length,
        currentMessageIndex: -1,
        isAtTop: false,
        isAtBottom: false,
      };
    }
    const userMessages = $agentMessages$.filter((m) => m.role === 'user');
    return {
      userMessageCount: userMessages.length,
      currentMessageIndex: -1, // Not tracking current visible message in simplified version
      isAtTop: scrollContainer ? scrollContainer.scrollTop === 0 : true,
      isAtBottom:
        !transcriptDetached &&
        (scrollContainer
          ? scrollContainer.scrollTop >=
            scrollContainer.scrollHeight - scrollContainer.clientHeight - SCROLL_BOTTOM_THRESHOLD
          : true),
    };
  }

  export function navigateToPrevious() {
    // Not implemented in simplified version - could add if needed
    logger.debug('navigateToPrevious not implemented in ChatPanel');
  }

  export function navigateToNext() {
    // Not implemented in simplified version - could add if needed
    logger.debug('navigateToNext not implemented in ChatPanel');
  }

  // Resend/regenerate the last assistant message (triggered by Alt+Enter)
  function handleResendLastMessage() {
    const messages = $agentMessages$;
    if (messages.length === 0) return;

    // Find the last assistant message
    const lastAssistantMessage = [...messages].reverse().find((m) => m.role === 'assistant');
    if (lastAssistantMessage) {
      handleRegenerateFromMessage(lastAssistantMessage.id);
    } else {
      logger.debug('No assistant message to regenerate');
    }
  }

  // Listen for resend message event (Alt+Enter keyboard shortcut). The layout
  // broadcasts the event to every active panel, so only the focused chat
  // regenerates when several are visible (split view, Chief alongside an agent
  // tab). Regeneration is destructive, so only the chat that actually contains
  // keyboard focus qualifies: `isPanelFocused` is the panel system's retained
  // selection and is not cleared when focus moves to another chat or to non-chat
  // controls, so it is deliberately not consulted here. With focus on <body>,
  // no chat regenerates. Focus is read at event time, not tracked by this
  // effect, so the listener's lifecycle still follows `isActive` alone.
  function ownsResendShortcut(): boolean {
    const focused = document.activeElement;
    return !!focused && focused !== document.body && !!panelElement?.contains(focused);
  }

  $effect(() => {
    if (!isActive || typeof window === 'undefined') return;

    const handleResendEvent = () => {
      if (!ownsResendShortcut()) return;
      handleResendLastMessage();
    };

    window.addEventListener('chat:resend-message', handleResendEvent);

    return () => {
      window.removeEventListener('chat:resend-message', handleResendEvent);
    };
  });
</script>

{#snippet pendingAutomaticContent()}
  <div class="min-w-0">
    {#each pendingAutomaticMessages as message (message.id)}
      <AutomaticEventDetail {message} {workspace} />
    {/each}
  </div>
{/snippet}

{#snippet cloudWakeLine()}
  {#if agentId}
    <AgentPlacementNotice {agentId} phaseLine />
  {/if}
{/snippet}

{#snippet contextUsage(placement: 'composer' | 'menu')}
  <ContextUsageIndicator
    {placement}
    usage={$agentSession$?.contextUsage}
    thresholdTokens={$resumeThreshold$}
    cacheStateSupported={$compactSupported$}
    canCompact={contextActions.canCompact}
    compactDisabled={contextActions.compactDisabled}
    canHandOff={contextActions.canHandOff}
    onCompact={handleContextCompact}
    onHandOff={handleContextHandOff}
  />
{/snippet}

{#snippet contextUsageMenu()}
  {@render contextUsage('menu')}
{/snippet}

<svelte:window
  onkeydown={(e) => {
    if (!isActive) return;
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    if (
      isPanelFocused &&
      !isFocusInEditableElement(e.target as Element | null) &&
      matchesShortcut(e, getEffectiveShortcut('chat.focus-input'), isMac)
    ) {
      e.preventDefault();
      focusPrompt();
      return;
    }
    if (!e.defaultPrevented && matchesShortcut(e, 'mod+f', isMac)) {
      // Only open search if this panel is focused and active, and focus is not in terminal
      if (
        (isPanelFocused || activeSelectionQuote !== null) &&
        isActive &&
        !isFocusInTerminal(document.activeElement as HTMLElement | null)
      ) {
        e.preventDefault();
        openSearchFromSelection();
      }
    }

    // Suggested prompt shortcuts: Ctrl+1/2/3 (Mac) / Alt+1/2/3 (Win/Linux)
    // Mac uses Ctrl because ⌥+number produces special chars and ⌘+number is tab switching.
    // Win/Linux uses Alt because Ctrl+number is tab switching.
    // Gated on `isChatFocused` so only the focused chat reacts when multiple chats are
    // visible at once (split view, or Chief of Staff open alongside a workspace agent panel).
    // While the switch-back reveal is deferred the chips are hidden, so their
    // shortcuts are inert too.
    if (isActive && isChatFocused && suggestedPrompts.length > 0 && !deferTranscriptReveal) {
      // On macOS, Alt+number produces special characters (e.g. Alt+7 → ¶), so e.key is NOT
      // the digit. Use e.code to get the physical key when a modifier is held.
      let num = parseInt(e.key, 10);
      if (isNaN(num) && e.code.startsWith('Digit')) {
        num = parseInt(e.code.slice(5), 10);
      }
      if (num >= 1 && num <= Math.min(suggestedPrompts.length, 3)) {
        const promptIndex = num - 1;
        const isMac = navigator.platform.toUpperCase().includes('MAC');
        const hasModifier = isMac
          ? e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey // Ctrl on Mac
          : e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey; // Alt on Win/Linux
        if (hasModifier && isSuggestedPromptShortcutVisible(promptIndex)) {
          e.preventDefault();
          const prompt = suggestedPrompts[promptIndex];
          handleSelectSuggestedPrompt(prompt);
        }
      }
    }
  }}
/>

<div
  bind:this={panelElement}
  bind:clientHeight={panelHeight}
  class="chat-panel-container group/panel flex flex-col h-full w-full min-w-0 relative z-20"
  class:chief-chat-panel={isChiefWorkspace}
  class:request-chat-panel={$condensed$}
  role="region"
  aria-label={agentName}
  data-agent-model={agentModel}
  data-annotation-agent={isRetiredSession ? undefined : agentId}
  data-annotation-workspace={isRetiredSession ? undefined : workspace?.id}
  onfocusin={() => {
    isInternallyFocused = true;
  }}
  onfocusout={(e) => {
    const next = e.relatedTarget as Element | null;
    if (!next || !panelElement?.contains(next)) {
      isInternallyFocused = false;
    }
  }}
  ondragenter={panelFileDrop.handleDragEnter}
  ondragleave={panelFileDrop.handleDragLeave}
  ondragover={panelFileDrop.handleDragOver}
  ondrop={panelFileDrop.handleDrop}
>
  <!-- Let the panel clip the regular Aurora at its inner border edge. -->
  {#if isActive && $chatAuroraEnabled$ && $agentSessionIsStreaming$ && !isChiefWorkspace}
    <div
      class="composer-aurora-host pointer-events-none absolute inset-x-0 bottom-0 z-0 overflow-hidden"
      style:height={`calc(${composerHeight}px + 10rem)`}
      data-testid="composer-aurora-host"
      in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
      out:crispOut={{ tier: 'moderate' }}
    >
      <AuroraBackground {agentId} />
    </div>
  {/if}

  <!-- Full-panel drop zone overlay (file drags only) -->
  {#if isFileDragOverPanel || isFileDragOverHeader}
    <div
      class="absolute inset-0 z-50 flex items-center justify-center rounded-lg border border-dashed border-primary bg-primary/5 pointer-events-none"
      data-testid="chat-panel-drop-overlay"
    >
      <div class="flex flex-col items-start gap-2 text-left text-primary-ink">
        <Fa icon={faPaperclip} class="w-6 h-6" />
        <span class="text-sm font-medium">{m.chat_richInput_dropFiles_label()}</span>
      </div>
    </div>
  {/if}

  <!-- Search Bar -->
  {#if showSearch}
    <PanelFindBar
      bind:query={searchQuery}
      bind:inputRef={searchInputRef}
      placeholder={m.chat_chatSearch_input_placeholder()}
      currentMatchIndex={currentSearchIndex}
      totalMatches={searchMatchCount}
      disableNavigationWhenNoMatches={false}
      resultVariant="muted"
      inputClass="w-48"
      onInput={handleSearchInput}
      onPrevious={navigateToPreviousSearchMatch}
      onNext={navigateToNextSearchMatch}
      onClose={closeSearch}
    />
  {/if}

  {#snippet pendingQuestionContent()}
    {#if pendingQuestions}
      {#key pendingQuestions.messageId}
        <QuestionWizard
          bind:this={questionWizard}
          questions={pendingQuestions.questions}
          workspaceId={workspace?.id}
          draft={questionWizardDraft}
          onDraftChange={handleQuestionWizardDraftChanged}
          onResolved={handleQuestionWizardResolved}
          collapsed={questionWizardCollapsed}
          onToggleCollapsed={handleQuestionWizardCollapsed}
          onComplete={handleQuestionWizardComplete}
          onDismiss={handleQuestionWizardDismiss}
        />
      {/key}
    {/if}
  {/snippet}

  {#if resumePrompt && resumePrompt.agentId === agentId}
    <ResumeCostPrompt
      open
      agentName={$agentSession$?.name || agentName}
      info={resumePrompt.info}
      onChoice={handleResumeChoice}
    />
  {/if}
  {#if handOffDraft && handOffDraft.agentId === agentId && workspace && $agentSession$}
    <HandOffAgentModal
      open
      workspaceId={resolvedWorkspaceId}
      agent={$agentSession$}
      draft={handOffDraft.text}
      carry={handOffDraft.carry}
      prepareCarry={handOffDraft.prepareCarry}
      onDone={handleHandOffDone}
      onCancel={() => (handOffDraft = null)}
    />
  {/if}

  <!-- The agent's machine start and setup (hidden for a local agent or once it runs).
       In a panel it shows above the panel header, not here. -->
  {#if workspace?.id && agentId}
    {#key agentId}
      <AgentStatusBar {agentId} homeOpeningNodeId={$homeOpeningNodeId$} {isActive} />
    {/key}
  {/if}
  <!-- Pinned conversation goal (hidden when unset or unsupported) -->
  <GoalStrip
    workspaceId={workspace?.id}
    {agentId}
    readonly={isRetiredSession}
    class="relative z-20 shrink-0"
  />

  <!-- Messages Area -->
  <div
    class="chat-transcript-area w-full relative flex-1 flex flex-col min-h-0 z-10"
    style:--chat-composer-overlay="{composerOverlayPx}px"
  >
    <!-- Inline-end padding compensates the scroll container's scrollbar gutter
         so the lane's box matches the conversation column's box. -->
    <div
      bind:this={pinnedPromptOverlay}
      class="pointer-events-none absolute inset-x-0 top-0 z-40"
      style:padding-inline-end="{scrollbarGutterWidth}px"
      data-testid="pinned-prompt-overlay-host"
      aria-live="off"
    >
      <!-- Gated behind the switch-back reveal deferral: `pinnedPrompt` is
           retained state from the pre-switch transcript (trackPinnedPrompt only
           clears it on a later animation frame after the turns unmount), so it
           would otherwise paint stale message content above the skeleton. -->
      {#if pinnedPrompt && !deferTranscriptReveal}
        <!-- Share the transcript inset so the pinned bubble aligns with its source. -->
        <ChatContentLane
          operational
          data-testid="pinned-prompt-overlay-lane"
          chief={isChiefWorkspace}
        >
          <PinnedTurnPrompt
            message={pinnedPrompt.message}
            surface={pinnedPrompt.surface}
            {workspace}
            senderNavigates={$condensed$}
            onActivate={handlePinnedPromptClick}
          />
        </ChatContentLane>
      {/if}
    </div>
    <!-- followBottom, native anchoring, and the LazyTurn ledger own scroll compensation. -->
    <div
      bind:this={scrollContainer}
      data-lightbox-gallery
      use:containSelection
      use:fillChatViewport={{
        enabled:
          isActive &&
          !!$transcriptSnapshotMeta$ &&
          !isFirstHydrationLoading &&
          !$awaitingSwitchBackSnapshot$ &&
          !$fetchingOlderHistory$ &&
          !$fetchingGapFill$ &&
          !$fetchingHistorySeek$ &&
          !(
            daemonCondensedActive &&
            ($condensedTimeline$.fetchingOlder ||
              $condensedTimeline$.fetchingNewer ||
              $condensedTimeline$.fetchingSeek)
          ) &&
          !seekLandingPending,
        revision: `${agentId}:${$transcriptSnapshotMeta$?.seq}:${$agentHistoryMessages$.length}:${$agentMessages$.length}:${daemonCondensedProjection?.entries.length ?? 0}`,
        hydrate: (id) => messageHydrationPolicy.setForced(id, true),
        requestOlder: requestViewportFill,
      }}
      use:trackPinnedPrompt={{
        enabled: isActive && containerHeight >= 400,
        onChange: setPinnedPrompt,
      }}
      use:followBottom={{
        enabled: isActive,
        // While search is open we drive our own programmatic scrolls (to the
        // current match), so we drop `follow` to keep the mutation/resize
        // observers from yanking the viewport to the bottom when a LazyTurn
        // placeholder expands between us computing and applying the match's
        // scroll target.
        follow:
          shouldFollowBottom &&
          !pauseAutoFollow &&
          (hasTranscriptContent || pendingConversationMessages.length > 0),
        canAutoFollow: !transcriptDetached && !pauseAutoFollow,
        threshold: 100,
        layoutNeutralBottomAnchor: true,
        onFollowChange: (f) => {
          shouldFollowBottom = f && !transcriptDetached;
        },
        onScrollStateChange: handleBottomStateChange,
      }}
      class="flex-1 {CHAT_TRANSCRIPT_OVERFLOW_CLASS}"
      class:agent-font-monospace={$isAgentMonospace}
      style="scrollbar-gutter: stable;"
      style:padding-bottom="calc(var(--chat-composer-gap) + {composerOverlayPx}px)"
      style:mask-image={distanceFromBottom <= SCROLL_BOTTOM_BUTTON_EPSILON
        ? undefined
        : $condensed$
          ? transcriptBottomFade(composerOverlayPx, Math.min(56, distanceFromBottom))
          : `linear-gradient(to bottom, black calc(100% - ${Math.min(40, distanceFromBottom)}px), transparent)`}
      style:--chat-pinned-prompt-height="{pinnedPromptHeight}px"
      style:--chat-transcript-viewport-height="{containerHeight}px"
      data-testid="chat-transcript-scroll-viewport"
      data-condensed-transcript={$condensed$ ? '' : undefined}
      data-message-controls-root
    >
      <!-- Indeterminate transcript skeleton rows — shared by the first-hydration
             branch and the switch-back reveal deferral so both windows paint the
             exact same visual. -->
      {#snippet transcriptSkeletonRows()}
        <div class="flex flex-col gap-4 p-4 w-full" data-testid="chat-transcript-skeleton">
          <!-- User message skeleton -->
          <div class="flex justify-end">
            <div class="flex flex-col gap-1.5 max-w-[70%]">
              <Skeleton class="h-4 w-48 ml-auto" />
              <Skeleton class="h-4 w-32 ml-auto" />
            </div>
          </div>
          <!-- Assistant message skeleton -->
          <div class="flex gap-2">
            <Skeleton class="h-6 w-6 rounded-full shrink-0" />
            <div class="flex flex-col gap-1.5 flex-1">
              <Skeleton class="h-4 w-full max-w-[300px]" />
              <Skeleton class="h-4 w-full max-w-[250px]" />
              <Skeleton class="h-4 w-full max-w-[280px]" />
            </div>
          </div>
          <!-- Another user message skeleton -->
          <div class="flex justify-end">
            <div class="flex flex-col gap-1.5 max-w-[70%]">
              <Skeleton class="h-4 w-36 ml-auto" />
            </div>
          </div>
          <!-- Another assistant message skeleton -->
          <div class="flex gap-2">
            <Skeleton class="h-6 w-6 rounded-full shrink-0" />
            <div class="flex flex-col gap-1.5 flex-1">
              <Skeleton class="h-4 w-full max-w-[320px]" />
              <Skeleton class="h-4 w-full max-w-[200px]" />
            </div>
          </div>
        </div>
      {/snippet}
      <ChatContentLane
        class="conversation-column flex min-h-full flex-col {isChiefWorkspace
          ? ''
          : 'pt-8'} {transcriptBottomInsetClass}"
        operational
        data-testid="chat-transcript-inner"
        data-structural-recompute-count={transcriptStructure.recomputeCount}
        chief={isChiefWorkspace}
      >
        <!-- Task Assignment Pill -->
        {#if $agentTasks$.length > 0}
          {@const task = $agentTasks$[0]}
          <a
            href={getTaskUrl(task)}
            class="flex items-center gap-1.5 px-2.5 py-1 mt-2 text-xs rounded-full border border-border bg-background hover:bg-muted transition-colors w-fit cursor-pointer no-underline mb-2"
            onclick={(e) => handleTaskPillClick(e, task)}
          >
            <Fa icon={faSquareCheck} class="text-ghost opacity-50" size="w-3 h-3" />
            <span class="text-subtle truncate max-w-[200px]">
              {task.taskText || m.chat_chatPanel_assignedTask_fallback()}
            </span>
          </a>
        {/if}

        {#if transcriptHydrationFailed && !hasTranscriptContent && pendingConversationMessages.length === 0}
          <div class="flex min-h-48 flex-col items-start justify-center gap-3 p-6 text-left">
            <p class="text-sm text-muted-foreground">{m.chat_shared_actionFailed_label()}</p>
            <Button variant="outline" onclick={handleRetryTranscriptHydration}>
              {m.chat_shared_retry_label()}
            </Button>
          </div>
        {:else if deferTranscriptReveal}
          <!-- Switch-back reveal deferral: the retained transcript may be stale
               while the re-opened subscription's seq-0 snapshot is in flight —
               hold the indeterminate skeleton so the transcript reveals in one
               paint (snapshot applied, subscription closed, or bounded fallback). -->
          {@render transcriptSkeletonRows()}
        {:else if isChiefWorkspace && !isInitialWorkspaceAgent && !hasTranscriptContent && !$agentSessionIsStreaming$ && $agentSession$ && !pendingInitialPrompt && $transcriptHydration$ === 'settled' && !authoritativeConversationEvidence && pendingConversationMessages.length === 0}
          <ChiefStarterPrompts onSelect={handleSelectSuggestedPrompt} compact={isCompactMode} />
        {:else if !isInitialWorkspaceAgent && !hasTranscriptContent && !$agentSessionIsStreaming$ && $agentSession$ && !pendingInitialPrompt && $transcriptHydration$ === 'settled' && !authoritativeConversationEvidence && pendingConversationMessages.length === 0}
          <!-- Welcome page: settled hydration + zero messages + no durable conversation evidence. -->
          <div class="mt-16"></div>
          <RegularAgentWelcome
            workspaceId={workspace?.id}
            onSpecialistChange={handleSpecialistChange}
            session={$agentSession$}
          />
        {:else if onboardingContext && shouldShowSetupCardOnly( { isInitialWorkspaceAgent, hasOnboardingContext: true, hasOnboardingPrompt: Boolean(onboardingContext.prompt?.trim()), hasMessages: hasTranscriptContent || pendingConversationMessages.length > 0, isStreaming: $agentSessionIsStreaming$, hasPendingInitialPrompt: Boolean(pendingInitialPrompt), hydrationSettled: $transcriptHydration$ === 'settled' } )}
          <!-- Initial workspace agent with no prompt, hydration settled — show setup card only, no skeletons (a loading transcript falls through to the skeleton branch below) -->
          <div class="workspace-setup-card-alignment pt-16 pb-6">
            <WorkspaceSetupCard
              repoName={onboardingContext.projectName ||
                onboardingContext.projectPath?.split('/').pop() ||
                m.chat_chatPanel_yourProject_fallback()}
              repoPath={onboardingContext.repoPath || onboardingContext.projectPath}
              worktreePath={onboardingContext.worktreePath}
              workspaceId={workspace?.id}
              branch={onboardingContext.branch}
              baseRef={onboardingContext.baseRef || 'origin/main'}
              specialistName={onboardingContext.specialistName}
              specialistId={onboardingContext.specialistId}
              hasPrompt={false}
              repoStatus="done"
              branchStatus="done"
              agentStatus="done"
              setupScriptStatus={onboardingContext.setupScript ? 'done' : undefined}
              setupScriptContent={onboardingContext.setupScript}
              onFocusSetupTerminal={onboardingContext.setupScript
                ? handleFocusSetupTerminal
                : undefined}
              skipIsolation={onboardingContext.skipWorktree}
              plainFolder={onboardingContext.plainFolder}
            />
          </div>
        {:else if shouldShowTranscriptSkeleton( { isFirstHydrationLoading, hasSession: Boolean($agentSession$), hydrationSettled: $transcriptHydration$ === 'settled', hasMessages: hasTranscriptContent || pendingConversationMessages.length > 0, isStreaming: $agentSessionIsStreaming$, hasPendingInitialPrompt: Boolean(pendingInitialPrompt) } )}
          <!-- Skeleton: initial newest-window hydration is unresolved (session
               not yet initialized or transcript still loading). -->
          {@render transcriptSkeletonRows()}
        {:else}
          <!-- Pending initial prompt - shown as optimistic UI immediately -->
          <!-- FIX: Keep showing pendingMessage until a USER message arrives in $agentMessages$ -->
          <!-- This prevents the flash where pendingMessage disappears but only assistant streaming content has arrived -->
          {@const hasUserMessage = transcriptStructure.hasUserMessage}
          {@const pendingCondition = pendingMessage && !hasUserMessage}
          {@const messagesCondition = hasUserMessage || hasTranscriptContent}
          {#if pendingCondition}
            <!-- Get any streaming assistant messages to render alongside the pending user message -->
            {@const streamingAssistantMessageIds = transcriptStructure.assistantMessageIds}
            {#if initialPromptProp}
              <!-- No animation - parent already showed optimistic message, but we need to keep showing it -->
              <div class="w-full">
                {#if isInitialWorkspaceAgent && onboardingContext}
                  <div class="workspace-setup-card-alignment pt-16 pb-6">
                    <WorkspaceSetupCard
                      repoName={onboardingContext.projectName ||
                        onboardingContext.projectPath?.split('/').pop() ||
                        m.chat_chatPanel_yourProject_fallback()}
                      repoPath={onboardingContext.repoPath || onboardingContext.projectPath}
                      worktreePath={onboardingContext.worktreePath}
                      workspaceId={workspace?.id}
                      branch={onboardingContext.branch}
                      baseRef={onboardingContext.baseRef || 'origin/main'}
                      specialistName={onboardingContext.specialistName}
                      specialistId={onboardingContext.specialistId}
                      hasPrompt={setupCardPrompted}
                      repoStatus="done"
                      branchStatus="done"
                      agentStatus="done"
                      setupScriptStatus={onboardingContext.setupScript ? 'done' : undefined}
                      setupScriptContent={onboardingContext.setupScript}
                      onFocusSetupTerminal={onboardingContext.setupScript
                        ? handleFocusSetupTerminal
                        : undefined}
                      skipIsolation={onboardingContext.skipWorktree}
                      plainFolder={onboardingContext.plainFolder}
                    />
                  </div>
                {/if}
                <!-- Conversation turn container - constrains sticky behavior -->
                <div class="conversation-turn">
                  <div class="message-nav-target z-10 mb-8 bg-transparent">
                    <ChatMessage
                      message={pendingMessage}
                      {workspace}
                      ownPrincipalId={$presenceOwnPrincipalId$}
                      backendSessionId={auggieSessionId}
                    />
                  </div>

                  <!-- Render any streaming assistant messages -->
                  {#each streamingAssistantMessageIds as messageId, index (messageId)}
                    {@const isLastMessage = index === streamingAssistantMessageIds.length - 1}
                    {@const isCurrentlyStreaming =
                      isLastMessage && $agentSessionIsStreaming$ && !pendingStatusMessageId}
                    <div
                      data-message-id={messageId}
                      data-message-role="assistant"
                      class="message-nav-target"
                    >
                      <ChatMessage
                        {agentId}
                        {messageId}
                        ownsMessageIdentity={false}
                        {workspace}
                        ownPrincipalId={$presenceOwnPrincipalId$}
                        isStreaming={isCurrentlyStreaming}
                        isLastConversationMessage={isLastMessage}
                        backendSessionId={auggieSessionId}
                      />
                    </div>
                    {#if !pendingStatusMessageId && ((isCurrentlyStreaming && ($agentIsResponding$ || $agentSessionIsStreaming$)) || (isLastMessage && (turnFailureError || $chatModelUnavailable$)))}
                      <div class={isCompactMode ? 'mb-2' : 'mb-16'}>
                        <StreamingStatus
                          isStreaming={$agentSessionIsStreaming$}
                          isProcessing={$agentIsResponding$}
                          processQueueHint={$agentSession$?.processQueueHint}
                          lastChunkTime={$chatLastChunkTime$}
                          receivedFirstChunk={$chatReceivedFirstChunk$}
                          streamingContentLength={$chatStreamingContent$?.length ?? 0}
                          error={turnFailureError}
                          recoveryState={failureTranscript.current.state}
                          authGuidance={chatAuthGuidance}
                          onRunLogin={chatRunLogin}
                          sessionCorrupted={effectiveSessionCorrupted}
                          failedAt={effectiveFailedAt}
                          modelUnavailable={$chatModelUnavailable$}
                          {quotaExceeded}
                          {quotaRetryProviders}
                          {hasPendingPermission}
                          startLine={cloudWaking ? cloudWakeLine : null}
                          onRetry={gatedRetry}
                          onRetryWithModel={gatedRetryWithModel}
                          onRetryWithProvider={gatedRetryWithProvider}
                          onStop={handleStop}
                          onStalledRetry={gatedStalledRetry}
                          statusEvents={$chatStatusEvents$}
                          streamingStartTime={$chatStreamingStartTime$}
                        />
                      </div>
                    {/if}
                  {/each}

                  <!-- Show streaming status while waiting for first assistant message -->
                  {#if streamingAssistantMessageIds.length === 0 && !pendingStatusMessageId}
                    <div class="mb-4">
                      <StreamingStatus
                        isStreaming={$agentSessionIsStreaming$}
                        isProcessing={$agentIsResponding$}
                        processQueueHint={$agentSession$?.processQueueHint}
                        lastChunkTime={$chatLastChunkTime$}
                        receivedFirstChunk={$chatReceivedFirstChunk$}
                        streamingContentLength={$chatStreamingContent$?.length ?? 0}
                        error={turnFailureError}
                        recoveryState={failureTranscript.current.state}
                        authGuidance={chatAuthGuidance}
                        onRunLogin={chatRunLogin}
                        sessionCorrupted={effectiveSessionCorrupted}
                        failedAt={effectiveFailedAt}
                        modelUnavailable={$chatModelUnavailable$}
                        {quotaExceeded}
                        {quotaRetryProviders}
                        {hasPendingPermission}
                        startLine={cloudWaking ? cloudWakeLine : null}
                        onRetry={gatedRetry}
                        onRetryWithModel={gatedRetryWithModel}
                        onRetryWithProvider={gatedRetryWithProvider}
                        onStop={handleStop}
                        onStalledRetry={gatedStalledRetry}
                        statusEvents={$chatStatusEvents$}
                        streamingStartTime={$chatStreamingStartTime$}
                      />
                    </div>
                  {/if}
                </div>
              </div>
            {:else}
              <!-- With animation - normal case where parent didn't show optimistic message -->
              <!-- NOTE: Removed in:fly transition to debug duplicate flash issue -->
              <div class="w-full">
                {#if isInitialWorkspaceAgent && onboardingContext}
                  <div class="workspace-setup-card-alignment pt-16 pb-6">
                    <WorkspaceSetupCard
                      repoName={onboardingContext.projectName ||
                        onboardingContext.projectPath?.split('/').pop() ||
                        m.chat_chatPanel_yourProject_fallback()}
                      repoPath={onboardingContext.repoPath || onboardingContext.projectPath}
                      worktreePath={onboardingContext.worktreePath}
                      workspaceId={workspace?.id}
                      branch={onboardingContext.branch}
                      baseRef={onboardingContext.baseRef || 'origin/main'}
                      specialistName={onboardingContext.specialistName}
                      specialistId={onboardingContext.specialistId}
                      hasPrompt={setupCardPrompted}
                      repoStatus="done"
                      branchStatus="done"
                      agentStatus="done"
                      setupScriptStatus={onboardingContext.setupScript ? 'done' : undefined}
                      setupScriptContent={onboardingContext.setupScript}
                      onFocusSetupTerminal={onboardingContext.setupScript
                        ? handleFocusSetupTerminal
                        : undefined}
                      skipIsolation={onboardingContext.skipWorktree}
                      plainFolder={onboardingContext.plainFolder}
                    />
                  </div>
                {/if}
                <!-- Conversation turn container - constrains sticky behavior -->
                <div class="conversation-turn">
                  <div class="message-nav-target z-10 mb-8">
                    <ChatMessage
                      message={pendingMessage}
                      {workspace}
                      ownPrincipalId={$presenceOwnPrincipalId$}
                      backendSessionId={auggieSessionId}
                    />
                  </div>

                  <!-- Render any streaming assistant messages -->
                  {#each streamingAssistantMessageIds as messageId, index (messageId)}
                    {@const isLastMessage = index === streamingAssistantMessageIds.length - 1}
                    {@const isCurrentlyStreaming =
                      isLastMessage && $agentSessionIsStreaming$ && !pendingStatusMessageId}
                    <div
                      data-message-id={messageId}
                      data-message-role="assistant"
                      class="message-nav-target"
                    >
                      <ChatMessage
                        {agentId}
                        {messageId}
                        ownsMessageIdentity={false}
                        {workspace}
                        ownPrincipalId={$presenceOwnPrincipalId$}
                        isStreaming={isCurrentlyStreaming}
                        isLastConversationMessage={isLastMessage}
                        backendSessionId={auggieSessionId}
                      />
                    </div>
                    {#if !pendingStatusMessageId && ((isCurrentlyStreaming && ($agentIsResponding$ || $agentSessionIsStreaming$)) || (isLastMessage && ($chatError$ || $chatModelUnavailable$)))}
                      <div class={isCompactMode ? 'mb-2' : 'mb-16'}>
                        <StreamingStatus
                          isStreaming={$agentSessionIsStreaming$}
                          isProcessing={$agentIsResponding$}
                          processQueueHint={$agentSession$?.processQueueHint}
                          lastChunkTime={$chatLastChunkTime$}
                          receivedFirstChunk={$chatReceivedFirstChunk$}
                          streamingContentLength={$chatStreamingContent$?.length ?? 0}
                          error={turnFailureError}
                          recoveryState={failureTranscript.current.state}
                          authGuidance={chatAuthGuidance}
                          onRunLogin={chatRunLogin}
                          sessionCorrupted={effectiveSessionCorrupted}
                          failedAt={effectiveFailedAt}
                          modelUnavailable={$chatModelUnavailable$}
                          {quotaExceeded}
                          {quotaRetryProviders}
                          {hasPendingPermission}
                          startLine={cloudWaking ? cloudWakeLine : null}
                          onRetry={gatedRetry}
                          onRetryWithModel={gatedRetryWithModel}
                          onRetryWithProvider={gatedRetryWithProvider}
                          onStop={handleStop}
                          onStalledRetry={gatedStalledRetry}
                          statusEvents={$chatStatusEvents$}
                          streamingStartTime={$chatStreamingStartTime$}
                        />
                      </div>
                    {/if}
                  {/each}

                  <!-- Show streaming status while waiting for first assistant message -->
                  {#if streamingAssistantMessageIds.length === 0 && !pendingStatusMessageId}
                    <div class="mb-4">
                      <StreamingStatus
                        isStreaming={$agentSessionIsStreaming$}
                        isProcessing={$agentIsResponding$}
                        processQueueHint={$agentSession$?.processQueueHint}
                        lastChunkTime={$chatLastChunkTime$}
                        receivedFirstChunk={$chatReceivedFirstChunk$}
                        streamingContentLength={$chatStreamingContent$?.length ?? 0}
                        error={turnFailureError}
                        recoveryState={failureTranscript.current.state}
                        authGuidance={chatAuthGuidance}
                        onRunLogin={chatRunLogin}
                        sessionCorrupted={effectiveSessionCorrupted}
                        failedAt={effectiveFailedAt}
                        modelUnavailable={$chatModelUnavailable$}
                        {quotaExceeded}
                        {quotaRetryProviders}
                        {hasPendingPermission}
                        startLine={cloudWaking ? cloudWakeLine : null}
                        onRetry={gatedRetry}
                        onRetryWithModel={gatedRetryWithModel}
                        onRetryWithProvider={gatedRetryWithProvider}
                        onStop={handleStop}
                        onStalledRetry={gatedStalledRetry}
                        statusEvents={$chatStatusEvents$}
                        streamingStartTime={$chatStreamingStartTime$}
                      />
                    </div>
                  {/if}
                </div>
              </div>
            {/if}
          {/if}

          <!-- Fallback: Show streaming/processing status when no messages and no pending message -->
          <!-- This covers the window where the backend starts processing before the user message echo arrives -->
          {#if !pendingStatusMessageId && !pendingCondition && !messagesCondition && ($agentIsResponding$ || $agentSessionIsStreaming$ || $chatError$ || $chatModelUnavailable$)}
            <div class="w-full">
              <div class="mb-4">
                <StreamingStatus
                  isStreaming={$agentSessionIsStreaming$}
                  isProcessing={$agentIsResponding$}
                  processQueueHint={$agentSession$?.processQueueHint}
                  lastChunkTime={$chatLastChunkTime$}
                  receivedFirstChunk={$chatReceivedFirstChunk$}
                  streamingContentLength={$chatStreamingContent$?.length ?? 0}
                  error={turnFailureError}
                  recoveryState={failureTranscript.current.state}
                  authGuidance={chatAuthGuidance}
                  onRunLogin={chatRunLogin}
                  sessionCorrupted={effectiveSessionCorrupted}
                  failedAt={effectiveFailedAt}
                  modelUnavailable={$chatModelUnavailable$}
                  {quotaExceeded}
                  {quotaRetryProviders}
                  {hasPendingPermission}
                  startLine={cloudWaking ? cloudWakeLine : null}
                  onRetry={gatedRetry}
                  onRetryWithModel={gatedRetryWithModel}
                  onRetryWithProvider={gatedRetryWithProvider}
                  onStop={handleStop}
                  onStalledRetry={gatedStalledRetry}
                  statusEvents={$chatStatusEvents$}
                  streamingStartTime={$chatStreamingStartTime$}
                  class={turnFailureError ? 'mt-0' : undefined}
                />
              </div>
            </div>
          {/if}

          <!-- IMPORTANT: Only show messages when NOT showing pending message to avoid duplicate display -->
          <!-- When pendingCondition is true, we show the optimistic user message + streaming status -->
          <!-- When pendingCondition is false and we have messages, we show the actual message list -->
          {#if messagesCondition && !pendingCondition}
            <!-- Consume spare viewport space above the rows so older pages grow
                 upward even before there is a scrollable extent to follow. -->
            <div class="mt-auto w-full">
              <!-- Virtual scrollback spacer: estimated extent of the unloaded
                   rows above the resident window, so the scrollbar represents
                   the full conversation (see estimateVirtualSpacerHeight).
                   Shrinks as real rows land; absent when everything is
                   resident or totalMessages is unknown. These geometry-only
                   spacers must not transition: the global reduced-motion
                   duration otherwise animates their default transition-property
                   of all, briefly exposing an old extent to scroll compensation. -->
              {#if !$condensed$ && virtualSpacerHeight > 0}
                <div
                  class="transition-none"
                  style="height: {virtualSpacerHeight}px;"
                  data-testid="chat-virtual-scrollback-spacer"
                  aria-hidden="true"
                ></div>
              {/if}
              <!-- Workspace intro card: conversation-start chrome. Gated on
                   the TRUE START being resident — mid-history (older rows
                   still above the resident window) it must not render, or it
                   falsely signals the beginning of the conversation; the
                   older-history loading affordance below renders instead. -->
              {#if isInitialWorkspaceAgent && onboardingContext && conversationStartLoaded}
                <div class="workspace-setup-card-alignment pt-16 pb-6">
                  <WorkspaceSetupCard
                    repoName={onboardingContext.projectName ||
                      onboardingContext.projectPath?.split('/').pop() ||
                      m.chat_chatPanel_yourProject_fallback()}
                    repoPath={onboardingContext.repoPath || onboardingContext.projectPath}
                    worktreePath={onboardingContext.worktreePath}
                    workspaceId={workspace?.id}
                    branch={onboardingContext.branch}
                    baseRef={onboardingContext.baseRef || 'origin/main'}
                    specialistName={onboardingContext.specialistName}
                    specialistId={onboardingContext.specialistId}
                    hasPrompt={setupCardPrompted}
                    repoStatus="done"
                    branchStatus="done"
                    agentStatus="done"
                    setupScriptStatus={onboardingContext.setupScript ? 'done' : undefined}
                    setupScriptContent={onboardingContext.setupScript}
                    onFocusSetupTerminal={onboardingContext.setupScript
                      ? handleFocusSetupTerminal
                      : undefined}
                    skipIsolation={onboardingContext.skipWorktree}
                    plainFolder={onboardingContext.plainFolder}
                  />
                </div>
              {/if}
              <!-- Inline (mid-turn) divider placement; suppressed when the anchor
                   is the turn's last rendered message and another turn follows —
                   the divider then renders after the inter-turn spacer instead. -->
              {#snippet newMessagesDividerAfter(messageId: string, deferToTurnBoundary: boolean)}
                {#if newMessagesDividerAnchorId === messageId && !deferToTurnBoundary}
                  <NewMessagesDivider />
                {/if}
              {/snippet}
              <!-- Older-history loading affordance: small top indicator while
                   the on-demand scrollback walk is active. Chain-scoped, not
                   per-fetch: it stays up across the settle-chain gaps between
                   pages and hides after a short quiet window once the walk
                   stops (see syncOlderHistoryIndicator). -->
              {#if olderHistoryIndicatorVisible || (daemonCondensedActive && $condensedTimeline$.fetchingOlder) || ($initialHistoryPending$ && ($initialHistory$?.received ?? 0) > 0)}
                <div
                  class="flex items-center justify-start gap-2 py-2 text-left text-xs text-muted-foreground"
                  data-testid="chat-older-history-loading"
                  aria-live="polite"
                >
                  <IntentMarkLoader size={12} />
                  <span>{m.chat_chatPanel_loadingOlderMessages_label()}</span>
                </div>
              {:else if daemonCondensedActive && !$condensedTimeline$.fetchingOlder && $condensedTimeline$.hasOlder && $condensedTimeline$.olderBlocked}
                <div class="flex items-center justify-start py-2 text-left">
                  <Button
                    variant="ghost"
                    size="sm"
                    class="text-xs text-muted-foreground"
                    data-testid="chat-older-history-load-button"
                    onclick={requestOlderHistoryExplicit}
                  >
                    {m.chat_chatPanel_loadOlderMessages_label()}
                  </Button>
                </div>
              {:else if $condensed$ && !daemonCondensedActive && !$initialHistoryPending$ && !$fetchingOlderHistory$ && !conversationStartLoaded && $agentHistoryMessages$.length >= HISTORY_SEGMENT_MAX}
                <div class="flex items-center justify-start py-2 text-left">
                  <Button
                    variant="ghost"
                    size="sm"
                    class="text-xs text-muted-foreground"
                    data-testid="chat-older-history-load-button"
                    onclick={requestOlderHistoryExplicit}
                  >
                    {m.chat_chatPanel_loadOlderMessages_label()}
                  </Button>
                </div>
              {/if}
              {#if $condensed$}
                <LiveRequestConversation
                  {reasoningAsText}
                  entries={liveTimeline}
                  {agentId}
                  workspaceId={resolvedWorkspaceId}
                  isStreaming={liveTimelineStreaming}
                  {trailingReplyTruncated}
                  hasNewerRows={transcriptDetached}
                  streamingStartedAt={$chatStreamingStartTime$ ?? undefined}
                  liveMessageId={lastGroupedAssistantMessageId}
                  requestAnchor={attachPinnedPromptMessage}
                  messageIndex={getMessageIndex}
                  turnNumber={getMessageTurnNumber}
                  visibleMessageIds={liveVisibleMessageIds}
                  quotedMessageIds={liveQuotedMessageIds}
                  hiddenAppMessageIds={pendingSendMessageIds}
                  onCollapse={preserveCollapsedResponse}
                  onRequestGroupHeaders={daemonCondensedActive
                    ? (startSeq, endSeq) =>
                        appStore.dispatch(
                          condensedGroupHeadersRequested(
                            resolvedWorkspaceId,
                            agentId,
                            startSeq,
                            endSeq,
                          ),
                        )
                    : undefined}
                  onLoadMoreGroupHeaders={daemonCondensedActive
                    ? (startSeq, endSeq) =>
                        appStore.dispatch(
                          condensedGroupHeadersRequested(
                            resolvedWorkspaceId,
                            agentId,
                            startSeq,
                            endSeq,
                            { loadMore: true },
                          ),
                        )
                    : undefined}
                  onRequestGroupMessages={daemonCondensedActive
                    ? (startSeq, endSeq, loadMore) =>
                        appStore.dispatch(
                          condensedGroupMessagesRequested(
                            resolvedWorkspaceId,
                            agentId,
                            startSeq,
                            endSeq,
                            loadMore ? { loadMore: true } : undefined,
                          ),
                        )
                    : undefined}
                >
                  {#snippet messageContent(message, streaming, input)}
                    <LazyTurn
                      turnKey={message.id}
                      {isActive}
                      scrollRoot={scrollContainer}
                      heightCache={lazyTurnHeightCache}
                      hydrationController={messageHydrationPolicy}
                      hydrated={hydratedMessageIds.has(message.id)}
                      forceVisible={isMessageForceVisible(message.id) ||
                        message.id === inlinePendingQuestionMessageId}
                    >
                      {#snippet children()}
                        {#if daemonCondensedProjection?.failureRunsByAnchor.has(message.id) || failureTranscript.runsByAnchor.has(message.id)}
                          {@const daemonRun = daemonCondensedProjection?.failureRunsByAnchor.get(
                            message.id,
                          )}
                          <TurnFailureNotice
                            condensed
                            records={daemonRun?.records ??
                              failureTranscript.runsByAnchor.get(message.id)?.records}
                            totalCount={daemonRun?.recordedFailureCount}
                          />
                        {:else}
                          <div
                            class="min-w-0"
                            data-testid={message.id === inlinePendingQuestionMessageId
                              ? 'request-needs-input'
                              : undefined}
                          >
                            {#if isAutomaticMessage(message) && isEventWakeMessage(message)}
                              <EventWakeupBanner
                                metadata={message.metadata as {
                                  type: 'event_notification';
                                  eventCount: number;
                                  eventTypes: string[];
                                  events?: Array<{
                                    type: string;
                                    data: Record<string, unknown>;
                                    timestamp: string;
                                  }>;
                                }}
                                messageText={extractAllContent(message)}
                                asDivider
                                embedded
                                subtle
                                integrated
                                suppressTopGap
                                showAgentCards={!isDelegatedBackgroundTaskAgent}
                                {workspace}
                              />
                            {:else}
                              <ChatMessage
                                {message}
                                {agentId}
                                messageId={message.id}
                                ownsMessageIdentity={false}
                                proseInset="message"
                                requestLayout
                                failureEchoText={failureTranscript.echoTextByMessageId.get(
                                  message.id,
                                )}
                                {workspace}
                                ownPrincipalId={$presenceOwnPrincipalId$}
                                isStreaming={streaming}
                                agentRequest={liveAgentRequestIds.has(message.id)}
                                subtleAutomatic={isAutomaticMessage(message) &&
                                  !liveAgentRequestIds.has(message.id)}
                                suppressAutomatedWakeTopSpacing
                                isLastConversationMessage={!transcriptDetached &&
                                  message.id === lastGroupedAssistantMessageId}
                                onEditSubmit={isRetiredSession || isAutomaticMessage(message)
                                  ? undefined
                                  : (text, model, blocks) =>
                                      handleEditMessage(message.id, text, model, blocks)}
                                onEditStateChange={(editing) =>
                                  handleTurnEditStateChange(
                                    messageIdToTurnKey.get(message.id) ?? message.id,
                                    editing,
                                  )}
                                editModel={message.metadata?.model ?? hydratedInputModel}
                                onScrollToPrevious={() => scrollToPreviousUserMessage(message.id)}
                                previousMessageLoading={previousMessageLoadingId === message.id}
                                onRegenerate={isRetiredSession || message.role !== 'assistant'
                                  ? undefined
                                  : () => handleRegenerateFromMessage(message.id)}
                                backendSessionId={auggieSessionId}
                                suppressCoordinationStoppedIndicator={input
                                  ? isAutomatedMessage(input)
                                  : false}
                              />
                            {/if}
                            {#if message.id === inlinePendingQuestionMessageId}
                              <div class="mt-3">{@render pendingQuestionContent()}</div>
                            {/if}
                            {#if message.role === 'assistant'}
                              <div class="w-full" data-after-assistant-message={message.id}>
                                <ChatFileChangesSummary
                                  workspaceId={resolvedWorkspaceId}
                                  message={liveStreamingTailMessage?.id === message.id
                                    ? liveStreamingTailMessage
                                    : message}
                                  isStreaming={streaming}
                                  {agentId}
                                  turnNumber={getMessageTurnNumber(message.id)}
                                />
                              </div>
                              {#if autoCommitTurnByFinalAssistantId.has(message.id)}
                                <AutoCommitStatus
                                  status={autoCommitStatuses[
                                    autoCommitTurnByFinalAssistantId.get(message.id) ?? 0
                                  ]}
                                  workspaceId={resolvedWorkspaceId}
                                />
                              {/if}
                            {/if}
                          </div>
                        {/if}
                      {/snippet}
                    </LazyTurn>
                  {/snippet}
                  {#snippet afterMessage(messageId)}
                    {@render newMessagesDividerAfter(messageId, false)}
                  {/snippet}
                </LiveRequestConversation>
              {:else}
                <!-- A folded advisory run keeps its first row's identity as repeats arrive. -->
                {#each conversationRenderItems as item (item.turn.foldedMessages?.[0]?.id ?? item.key)}
                  {@const { turn, indexedGroup, groupIndex, turnIndex } = item}
                  {@const turns = indexedGroup.turns}
                  {@const turnKey = item.key}
                  <!-- "Last" means last RENDERED turn (globalTurnIndexMap indexes the
                       turns groupIntoTurns produced), not the last raw date group — a
                       trailing group holding only unrecognized system/error rows
                       renders no turn and must not count as a follower. -->
                  {@const isEventNotification = isEventWakeMessage(turn.userMessage ?? undefined)}
                  {@const nextTurn =
                    turns[turnIndex + 1] ??
                    conversationTurnIndex.groups
                      .slice(groupIndex + 1)
                      .find(({ turns }) => turns.length > 0)?.turns[0]}
                  {@const nextTurnIsEventNotification = isEventWakeMessage(
                    nextTurn?.userMessage ?? undefined,
                  )}
                  {@const nextTurnHasUserMessage = Boolean(
                    nextTurn?.userMessage && !nextTurnIsEventNotification,
                  )}
                  {@const currentIsChatCard = isChatCardMessage(turn.userMessage)}
                  {@const nextIsChatCard = isChatCardMessage(nextTurn?.userMessage)}
                  {@const isLastTurnInConversation =
                    !transcriptDetached &&
                    globalTurnIndexMap.get(turnKey) === globalTurnIndexMap.size - 1}
                  {@const showPendingAssistantStatus =
                    !transcriptDetached &&
                    !pendingStatusMessageId &&
                    isLastTurnInConversation &&
                    turn.assistantMessages.length === 0 &&
                    shouldShowPendingAssistantStatus({
                      isStreaming: $agentSessionIsStreaming$,
                      isProcessing: $agentIsResponding$,
                      error: turnFailureError,
                      modelUnavailable: $chatModelUnavailable$,
                    })}
                  {@const hasTurnBody = hasVisibleTurnBody({
                    assistantMessages: turn.assistantMessages,
                    hasVisibleNotice:
                      turn.bodyMessages.some((message) => message.role === 'system') ||
                      turn.noticeMessages.some((notice) => isRenderedTurnNotice(notice)),
                    hasPendingStatus:
                      showPendingAssistantStatus ||
                      (groupIndex === groupedMessages.length - 1 &&
                        turnIndex === turns.length - 1 &&
                        turn.assistantMessages.length > 0 &&
                        Boolean(
                          $agentSessionIsStreaming$ || turnFailureError || $chatModelUnavailable$,
                        )),
                    suppressCoordinationStoppedIndicator: turn.userMessage
                      ? isAutomatedMessage(turn.userMessage)
                      : false,
                  })}
                  {@const subscriptionCardSeam = getSubscriptionCardSeam(
                    currentIsChatCard && !hasTurnBody,
                    nextIsChatCard,
                  )}
                  {@const compactOperationalTurnBoundary = hasOperationalAssistantTurnBoundary(
                    turn,
                    nextTurn,
                    reasoningAsText,
                  )}
                  {@const zeroOperationalTurnBoundary = compactOperationalTurnBoundary}
                  {@const attentionQuestionAnswerTurnSeam = isAttentionQuestionAnswerSeam(
                    turn,
                    nextTurn,
                  )}
                  <!-- Adjacent user rows sharing queueInfo.batchId (one batch
                       flush) get a compact seam — covers plain user messages
                       AND wake/event-notification cards on either side. The
                       structured attention-to-answer flow has its own rhythm. -->
                  {@const batchedDeliveryTurnSeam =
                    !attentionQuestionAnswerTurnSeam && isBatchedDeliverySeam(turn, nextTurn)}
                  <!-- Seam BEFORE this turn: the same batch test against the
                       previous rendered turn (crossing group boundaries like
                       nextTurn). When true, the preceding gap owns the
                       seam and this turn's rows drop their own top margins. -->
                  {@const prevTurn =
                    turns[turnIndex - 1] ??
                    conversationTurnIndex.groups
                      .slice(0, groupIndex)
                      .findLast(({ turns }) => turns.length > 0)
                      ?.turns.at(-1)}
                  {@const batchedSeamBefore = Boolean(
                    prevTurn &&
                    !isAttentionQuestionAnswerSeam(prevTurn, turn) &&
                    isBatchedDeliverySeam(prevTurn, turn),
                  )}
                  {@const cardSpacingOwnedBefore = Boolean(prevTurn && currentIsChatCard)}
                  <!-- Conversation turn container - constrains sticky behavior -->
                  <!-- Fallback chain mirrors the row render order below. Edge case:
                       a user message with metadata.type === 'event_notification' but
                       no eventTypes (and no [WORKSPACE EVENTS] prefix) renders neither
                       the banner nor the user row, yet still counts as "last rendered"
                       here — if it is the anchor, the divider renders at the turn
                       boundary (previously it rendered nowhere). -->
                  {@const turnLastRenderedMessageId =
                    turn.bodyMessages[turn.bodyMessages.length - 1]?.id ??
                    turn.noticeMessages.findLast((notice) => isRenderedTurnNotice(notice))?.id ??
                    turn.userMessage?.id ??
                    null}
                  {@const dividerAtTurnBoundary = dividerDefersToTurnBoundary(
                    newMessagesDividerAnchorId,
                    turnLastRenderedMessageId,
                    !isLastTurnInConversation,
                  )}
                  <div class="conversation-turn" data-conversation-turn>
                    <!-- Event wakeup banner - shown when agent is woken by a subscription -->
                    <!-- Also detect [WORKSPACE EVENTS] messages as a fallback in case metadata is missing -->
                    {#if turn.userMessage && isEventNotification}
                      {@const message = turn.userMessage}
                      {@const globalIndex = getMessageIndex(message.id)}
                      {@const messageText = extractAllContent(message)}
                      <!-- Source wake-up row remains owned by this transcript turn. -->
                      <div
                        data-message-id={message.id}
                        data-pinnable-user-prompt
                        data-pinned-prompt-id={message.id}
                        data-message-index={globalIndex}
                        class="message-nav-target relative z-10 {eventCardAssistantMarginClass(
                          message,
                          hasTurnBody,
                        )}"
                        use:attachPinnedPromptMessage={message}
                        transition:safeDisclosureTransition={{ tier: 'moderate' }}
                      >
                        {#each turn.foldedMessages ?? [] as folded (folded.id)}
                          <span
                            data-message-id={folded.id}
                            data-message-index={getMessageIndex(folded.id)}
                            class="pointer-events-none absolute inset-0"
                            aria-hidden="true"
                          ></span>
                        {/each}
                        <EventWakeupBanner
                          metadata={message.metadata as {
                            type: 'event_notification';
                            eventCount: number;
                            eventTypes: string[];
                            events?: Array<{
                              type: string;
                              data: Record<string, unknown>;
                              timestamp: string;
                            }>;
                          }}
                          {messageText}
                          asDivider={true}
                          compact={isCompactMode}
                          suppressTopGap={batchedSeamBefore || cardSpacingOwnedBefore}
                          showAgentCards={!isDelegatedBackgroundTaskAgent}
                          {workspace}
                        />
                      </div>
                      {@render newMessagesDividerAfter(message.id, dividerAtTurnBoundary)}
                    {/if}
                    <!-- User message source row; the independent overlay never moves this node. -->
                    <!-- Also skip messages starting with [WORKSPACE EVENTS] as a fallback in case metadata is missing -->
                    {#if turn.userMessage && !isEventNotification}
                      {@const message = turn.userMessage}
                      {@const globalIndex = getMessageIndex(message.id)}
                      <!-- Outer div stays always mounted: it carries the nav/
                           pinned-prompt/send-transition anchors (data attributes
                           and geometry) that scroll restoration and the pinned
                           prompt overlay query even while the row's content is a
                           virtualized placeholder. Only the inner ChatMessage
                           goes through LazyTurn. -->
                      <div
                        data-message-id={message.id}
                        data-message-role="user"
                        data-pinned-prompt-id={message.id}
                        data-send-app-message-id={message.appMessageId}
                        aria-hidden={pendingSendMessageIds.has(
                          String(message.appMessageId ?? ''),
                        ) || undefined}
                        data-message-index={globalIndex}
                        class="message-nav-target relative z-20"
                        class:mb-0={batchedDeliveryTurnSeam || (currentIsChatCard && !hasTurnBody)}
                        class:mb-6={!batchedDeliveryTurnSeam && currentIsChatCard && hasTurnBody}
                        class:mb-5={!batchedDeliveryTurnSeam &&
                          !currentIsChatCard &&
                          isAutomatedMessage(message)}
                        class:mb-7={!batchedDeliveryTurnSeam &&
                          !currentIsChatCard &&
                          !isAutomatedMessage(message)}
                        class:invisible={pendingSendMessageIds.has(
                          String(message.appMessageId ?? ''),
                        )}
                        use:attachPinnedPromptMessage={message}
                      >
                        <LazyTurn
                          turnKey={message.id}
                          {isActive}
                          scrollRoot={scrollContainer}
                          heightCache={lazyTurnHeightCache}
                          hydrationController={messageHydrationPolicy}
                          hydrated={hydratedMessageIds.has(message.id)}
                          forceVisible={isMessageForceVisible(message.id)}
                          estimatedHeight={USER_ROW_ESTIMATED_HEIGHT}
                        >
                          {#snippet children()}
                            {@const isInitialAgentRequest =
                              (message.seq !== undefined
                                ? message.seq === 0
                                : conversationStartLoaded &&
                                  groupedMessages[0]?.messages[0]?.id === message.id) &&
                              getAgentMessageAttribution(message.metadata) !== null}
                            <ChatMessage
                              {message}
                              {agentId}
                              messageId={message.id}
                              ownsMessageIdentity={false}
                              {workspace}
                              ownPrincipalId={$presenceOwnPrincipalId$}
                              agentRequest={isInitialAgentRequest}
                              onEditSubmit={isRetiredSession || isAutomaticMessage(message)
                                ? undefined
                                : (newText, model, blocks) =>
                                    handleEditMessage(message.id, newText, model, blocks)}
                              onEditStateChange={(isEditing) =>
                                handleTurnEditStateChange(turnKey, isEditing)}
                              editModel={turn.assistantMessages[0]?.metadata?.model ??
                                hydratedInputModel}
                              onScrollToPrevious={() => scrollToPreviousUserMessage(message.id)}
                              previousMessageLoading={previousMessageLoadingId === message.id}
                              backendSessionId={auggieSessionId}
                              suppressAutomatedWakeTopSpacing={batchedSeamBefore ||
                                cardSpacingOwnedBefore}
                            />
                          {/snippet}
                        </LazyTurn>
                      </div>
                      {@render newMessagesDividerAfter(message.id, dividerAtTurnBoundary)}
                    {/if}

                    <!-- Persisted notices retain their canonical rendering and identity. -->
                    {#each turn.noticeMessages as noticeMessage (noticeMessage.id)}
                      <ChatTurnNotice message={noticeMessage} workspaceId={workspace?.id} />
                      {#if isRenderedTurnNotice(noticeMessage)}
                        {@render newMessagesDividerAfter(noticeMessage.id, dividerAtTurnBoundary)}
                      {/if}
                    {/each}

                    <!-- Show status when active but no assistant message yet, or when there's an error/modelUnavailable -->
                    {#if showPendingAssistantStatus && !recoveryAtEnd}
                      <div class={sharedResponseIsWorking ? '' : isCompactMode ? 'mb-2' : 'mb-8'}>
                        <StreamingStatus
                          showThinking={!sharedResponseIsWorking}
                          isStreaming={$agentSessionIsStreaming$}
                          isProcessing={$agentIsResponding$}
                          processQueueHint={$agentSession$?.processQueueHint}
                          lastChunkTime={$chatLastChunkTime$}
                          receivedFirstChunk={$chatReceivedFirstChunk$}
                          streamingContentLength={$chatStreamingContent$?.length ?? 0}
                          error={turnFailureError}
                          recoveryState={failureTranscript.current.state}
                          authGuidance={chatAuthGuidance}
                          onRunLogin={chatRunLogin}
                          sessionCorrupted={effectiveSessionCorrupted}
                          failedAt={effectiveFailedAt}
                          modelUnavailable={$chatModelUnavailable$}
                          {quotaExceeded}
                          {quotaRetryProviders}
                          {hasPendingPermission}
                          startLine={cloudWaking ? cloudWakeLine : null}
                          onRetry={gatedRetry}
                          onRetryWithModel={gatedRetryWithModel}
                          onRetryWithProvider={gatedRetryWithProvider}
                          onStop={handleStop}
                          onStalledRetry={gatedStalledRetry}
                          statusEvents={$chatStatusEvents$}
                          streamingStartTime={$chatStreamingStartTime$}
                        />
                      </div>
                    {/if}

                    <!-- Assistant output and historical notices in transcript order -->
                    <!-- PERF: Key by message.id for efficient updates during streaming -->
                    {#each turn.bodyMessages as message, bodyIndex (message.id)}
                      {@const isLastTurn = isLastTurnInConversation}
                      {@const isLastAssistant =
                        message.role === 'assistant' &&
                        message.id ===
                          turn.assistantMessages[turn.assistantMessages.length - 1]?.id}
                      {@const isLastMessage = isLastTurn && isLastAssistant}
                      {@const isCurrentlyStreaming =
                        isLastMessage && $agentSessionIsStreaming$ && !pendingStatusMessageId}
                      {@const compactPreviousMessageBoundary =
                        hasOperationalAssistantMessageBoundary(
                          turn.bodyMessages[bodyIndex - 1],
                          message,
                          reasoningAsText,
                        )}
                      {@const compactNextMessageBoundary = hasOperationalAssistantMessageBoundary(
                        message,
                        turn.bodyMessages[bodyIndex + 1],
                        reasoningAsText,
                      )}
                      {@const turnNumber = getMessageTurnNumber(message.id)}
                      {@const globalIndex = getMessageIndex(message.id)}
                      {#if !failureTranscript.collapsedMessageIds.has(message.id)}
                        <LazyTurn
                          turnKey={message.id}
                          {isActive}
                          scrollRoot={scrollContainer}
                          heightCache={lazyTurnHeightCache}
                          hydrationController={messageHydrationPolicy}
                          hydrated={hydratedMessageIds.has(message.id)}
                          forceVisible={isMessageForceVisible(message.id)}
                        >
                          {#snippet children()}
                            <div
                              data-message-id={message.id}
                              data-message-role={message.role}
                              data-message-index={globalIndex}
                              data-turn-number={turnNumber}
                              class="message-nav-target"
                              data-operational-message-seam={compactPreviousMessageBoundary
                                ? 'true'
                                : undefined}
                            >
                              {#if failureTranscript.runsByAnchor.has(message.id)}
                                <TurnFailureNotice
                                  records={failureTranscript.runsByAnchor.get(message.id)?.records}
                                />
                              {:else}
                                <ChatMessage
                                  {message}
                                  {agentId}
                                  messageId={message.id}
                                  ownsMessageIdentity={false}
                                  {workspace}
                                  ownPrincipalId={$presenceOwnPrincipalId$}
                                  isStreaming={isCurrentlyStreaming}
                                  isLastConversationMessage={isLastMessage}
                                  onEditSubmit={isRetiredSession || message.role !== 'assistant'
                                    ? undefined
                                    : (newText, model, blocks) =>
                                        handleEditMessage(message.id, newText, model, blocks)}
                                  onScrollToPrevious={() => scrollToPreviousUserMessage(message.id)}
                                  previousMessageLoading={previousMessageLoadingId === message.id}
                                  onRegenerate={isRetiredSession || message.role !== 'assistant'
                                    ? undefined
                                    : () => handleRegenerateFromMessage(message.id)}
                                  backendSessionId={auggieSessionId}
                                  suppressCoordinationStoppedIndicator={turn.userMessage
                                    ? isAutomatedMessage(turn.userMessage)
                                    : false}
                                />
                              {/if}
                            </div>
                            <!-- Show streaming status while streaming or when there's an error/modelUnavailable -->
                            {#if !recoveryAtEnd && !pendingStatusMessageId && ((isCurrentlyStreaming && ($agentIsResponding$ || $agentSessionIsStreaming$)) || (isLastMessage && (turnFailureError || $chatModelUnavailable$)))}
                              <div
                                class={sharedResponseIsWorking
                                  ? ''
                                  : isCompactMode
                                    ? 'mb-2'
                                    : 'mb-16'}
                              >
                                <StreamingStatus
                                  showThinking={!sharedResponseIsWorking}
                                  isStreaming={$agentSessionIsStreaming$}
                                  isProcessing={$agentIsResponding$}
                                  processQueueHint={$agentSession$?.processQueueHint}
                                  lastChunkTime={$chatLastChunkTime$}
                                  receivedFirstChunk={$chatReceivedFirstChunk$}
                                  streamingContentLength={$chatStreamingContent$?.length ?? 0}
                                  error={turnFailureError}
                                  recoveryState={failureTranscript.current.state}
                                  authGuidance={chatAuthGuidance}
                                  onRunLogin={chatRunLogin}
                                  sessionCorrupted={effectiveSessionCorrupted}
                                  failedAt={effectiveFailedAt}
                                  modelUnavailable={$chatModelUnavailable$}
                                  {quotaExceeded}
                                  {quotaRetryProviders}
                                  {hasPendingPermission}
                                  startLine={cloudWaking ? cloudWakeLine : null}
                                  onRetry={gatedRetry}
                                  onRetryWithModel={gatedRetryWithModel}
                                  onRetryWithProvider={gatedRetryWithProvider}
                                  onStop={handleStop}
                                  onStalledRetry={gatedStalledRetry}
                                  statusEvents={$chatStatusEvents$}
                                  streamingStartTime={$chatStreamingStartTime$}
                                />
                              </div>
                            {/if}
                            <!-- Show file changes after each assistant turn -->
                            {#if message.role === 'assistant'}
                              <div
                                class="w-full"
                                class:mb-1={!compactNextMessageBoundary &&
                                  !(isLastAssistant && compactOperationalTurnBoundary) &&
                                  !(
                                    isLastAssistant &&
                                    (nextTurnHasUserMessage ||
                                      nextIsChatCard ||
                                      (isLastTurn && pendingConversationMessages.length > 0))
                                  )}
                                data-after-assistant-message={message.id}
                              >
                                <ChatFileChangesSummary
                                  workspaceId={resolvedWorkspaceId}
                                  message={liveStreamingTailMessage?.id === message.id
                                    ? liveStreamingTailMessage
                                    : message}
                                  isStreaming={isCurrentlyStreaming}
                                  {agentId}
                                  {turnNumber}
                                />
                              </div>
                              <!-- Show auto-commit status after the last assistant message of each turn -->
                              {#if isLastAssistant}
                                <AutoCommitStatus
                                  status={autoCommitStatuses[globalTurnIndexMap.get(turnKey) ?? 0]}
                                  workspaceId={resolvedWorkspaceId}
                                />
                              {/if}
                            {/if}
                          {/snippet}
                        </LazyTurn>
                      {/if}
                      {@render newMessagesDividerAfter(message.id, dividerAtTurnBoundary)}
                    {/each}
                  </div>
                  <!-- Editorial rhythm between turns (not after the last one).
                       Must stay the negation of dividerDefersToTurnBoundary's
                       hasFollowingTurn input so a deferred divider always follows
                       a spacer. -->
                  {#if !isLastTurnInConversation}
                    <ConversationTurnGap
                      currentIsEventNotification={isEventNotification}
                      currentHasAssistantMessages={turn.assistantMessages.length > 0}
                      nextIsEventNotification={nextTurnIsEventNotification}
                      nextHasUserMessage={nextTurnHasUserMessage}
                      compactOperationalSeam={compactOperationalTurnBoundary}
                      zeroToolSeam={zeroOperationalTurnBoundary}
                      batchedDeliverySeam={batchedDeliveryTurnSeam}
                      attentionQuestionAnswerSeam={attentionQuestionAnswerTurnSeam}
                      {subscriptionCardSeam}
                    />
                  {/if}
                  <!-- Turn-boundary divider placement: the anchor is this turn's
                       last rendered message and another turn follows, so the
                       divider sits after the spacer, directly above the next turn. -->
                  {#if dividerAtTurnBoundary}
                    <NewMessagesDivider />
                  {/if}
                {/each}
              {/if}
              <!-- Detached window: the rows below it (unloaded rows and the
                   live tail) are not rendered. The sentinel loads forward
                   pages as the reader nears the window's bottom edge; the
                   spacer keeps the scrollbar representing the rest of the
                   conversation, and reaching the end shows the live tail. -->
              {#if transcriptDetached}
                <div
                  bind:this={historyGapSentinel}
                  class="flex min-h-8 items-center justify-start py-3 text-left"
                  data-testid="chat-history-forward-edge"
                >
                  {#if $fetchingGapFill$ || (daemonCondensedActive && $condensedTimeline$.fetchingNewer)}
                    <div
                      class="flex items-center gap-2 text-xs text-muted-foreground"
                      aria-live="polite"
                    >
                      <IntentMarkLoader size={12} />
                      <span>{m.chat_chatPanel_historyGapLoading_label()}</span>
                    </div>
                  {:else if $scrollbackGapBlocked$ || (daemonCondensedActive && $condensedTimeline$.newerBlocked)}
                    <Button
                      variant="ghost"
                      size="sm"
                      class="text-xs text-muted-foreground"
                      data-testid="chat-history-gap-load-button"
                      onclick={() => requestHistoryGapFill('explicit')}
                    >
                      {m.chat_shared_retry_label()}
                    </Button>
                  {/if}
                </div>
                {#if !$condensed$ && virtualSpacerBelowHeight > 0}
                  <div
                    bind:this={belowSpacerEl}
                    class="transition-none"
                    style="height: {virtualSpacerBelowHeight}px;"
                    data-testid="chat-virtual-scrollback-spacer-below"
                    aria-hidden="true"
                  ></div>
                {/if}
              {/if}
              {#if !(transcriptDetached && $condensed$) && (showEndOfListStreamingStatus || recoveryAtEnd) && !pendingStatusMessageId}
                <div
                  class={sharedResponseIsWorking
                    ? ''
                    : `pt-1 ${isCompactMode || recoveryAtEnd ? 'mb-2' : 'mb-16'}`}
                  data-testid="end-of-list-streaming-status"
                >
                  <StreamingStatus
                    showThinking={!sharedResponseIsWorking}
                    isStreaming={$agentSessionIsStreaming$}
                    isProcessing={$agentIsResponding$}
                    processQueueHint={$agentSession$?.processQueueHint}
                    lastChunkTime={$chatLastChunkTime$}
                    receivedFirstChunk={$chatReceivedFirstChunk$}
                    streamingContentLength={$chatStreamingContent$?.length ?? 0}
                    error={turnFailureError}
                    recoveryState={failureTranscript.current.state}
                    authGuidance={chatAuthGuidance}
                    onRunLogin={chatRunLogin}
                    sessionCorrupted={effectiveSessionCorrupted}
                    failedAt={effectiveFailedAt}
                    modelUnavailable={$chatModelUnavailable$}
                    {quotaExceeded}
                    {quotaRetryProviders}
                    {hasPendingPermission}
                    startLine={cloudWaking ? cloudWakeLine : null}
                    onRetry={gatedRetry}
                    onRetryWithModel={gatedRetryWithModel}
                    onRetryWithProvider={gatedRetryWithProvider}
                    onStop={handleStop}
                    onStalledRetry={gatedStalledRetry}
                    statusEvents={$chatStatusEvents$}
                    streamingStartTime={$chatStreamingStartTime$}
                  />
                </div>
              {/if}
            </div>
          {/if}
        {/if}

        <!-- Aggregate File Changes Summary (show if more than one assistant message and it isn't redundant with the last turn's row, updates during streaming) -->
        {#if showAggregateFileChangesSummary && !deferTranscriptReveal}
          <div class="w-full">
            <ChatFileChangesSummary
              workspaceId={resolvedWorkspaceId}
              messages={activeMessages}
              suffix={m.chat_chatPanel_fileChangesAggregate_suffix()}
              isAggregate={true}
              isStreaming={$agentSessionIsStreaming$}
              {agentId}
            />
          </div>
        {/if}

        <!-- Inline Permission Requests (filtered by current agent) -->
        {#if agentId && agentPermissionRequests.length > 0}
          {@const currentRequest = agentPermissionRequests[0]}
          <div class="w-full px-2">
            <InlinePermissionRequest
              request={currentRequest}
              pendingCount={agentPermissionRequests.length}
              keyboardShortcutsEnabled={isActive && isChatFocused}
            />
          </div>
        {/if}

        {#if workspace?.id && agentId}
          <AgentPlacementNotice
            {agentId}
            failedAt={effectiveFailedAt}
            queued={visibleQueuedMessages.length > 0}
            onRetry={failureTranscript.current.state === 'attempting' ? undefined : gatedRetry}
            retrying={$retryAgentUi$?.status === 'pending'}
            turnError={$chatError$}
          />
          <AttentionRequestBanner {agentId} />
          <BackgroundFirstMessageNotice
            workspaceId={workspace.id}
            {agentId}
            {isInitialWorkspaceAgent}
          />
        {/if}

        <!-- Follow-up actions belong to the response and scroll with the transcript. -->
        {#if !isRetiredSession && suggestedPrompts.length > 0 && !deferTranscriptReveal}
          <div class="mt-6 w-full">
            <SuggestedPrompts
              prompts={suggestedPrompts}
              onSelect={handleSelectSuggestedPrompt}
              onEdit={handleEditSuggestedPrompt}
              compact={isCompactMode}
              showShortcutHints={isChatFocused}
              reserveShortcutHintSpace
              workspaceId={workspace?.id}
            />
          </div>
        {/if}

        {#if pendingConversationMessages.length > 0}
          <!-- Use the same turn boundaries as confirmed messages. These rows
               remain display-only until authoritative transcript evidence arrives. -->
          <div class="w-full" class:mt-auto={!hasTranscriptContent}>
            {#each pendingConversationMessages as message, index (message.appMessageId ?? message.id)}
              {@const ownsStatus =
                message.id === pendingStatusMessageId &&
                shouldShowPendingAssistantStatus({
                  isStreaming: $agentSessionIsStreaming$,
                  isProcessing: pendingRowsProcessing,
                  error: turnFailureError,
                  modelUnavailable: $chatModelUnavailable$,
                })}
              {#if index > 0 || lastConversationTurn || hasTranscriptContent}
                <ConversationTurnGap
                  currentIsEventNotification={index === 0 &&
                    isEventWakeMessage(lastConversationTurn?.userMessage ?? undefined)}
                  currentHasAssistantMessages={index === 0 &&
                    (lastConversationTurn?.assistantMessages.length ?? 0) > 0}
                  nextIsEventNotification={false}
                  nextHasUserMessage={true}
                  subscriptionCardSeam={getSubscriptionCardSeam(
                    index > 0
                      ? pendingConversationMessages[index - 1].id !== pendingStatusMessageId
                      : isChatCardMessage(lastConversationTurn?.userMessage) &&
                          !hasVisibleTurnBody({
                            assistantMessages: lastConversationTurn?.assistantMessages ?? [],
                            hasVisibleNotice:
                              (lastConversationTurn?.bodyMessages ?? []).some(
                                (row) => row.role === 'system',
                              ) ||
                              (lastConversationTurn?.noticeMessages ?? []).some(
                                isRenderedTurnNotice,
                              ),
                            hasPendingStatus:
                              !pendingStatusMessageId &&
                              shouldShowPendingAssistantStatus({
                                isStreaming: $agentSessionIsStreaming$,
                                isProcessing: $agentIsResponding$,
                                error: turnFailureError,
                                modelUnavailable: $chatModelUnavailable$,
                              }),
                          }),
                    true,
                  )}
                />
              {/if}
              <div>
                <!-- Above a visible queue card, the final pending row keeps its turn
                     gap even without a working status so it never sits flush on the
                     card. Without a queue it stays unpadded so confirmation does not
                     shift the bottom-aligned row. -->
                <div
                  class="w-full"
                  class:mb-6={ownsStatus ||
                    (queuedMessagesVisibility.showQueue &&
                      index === pendingConversationMessages.length - 1)}
                  data-message-id={message.id}
                  data-message-role="user"
                  data-send-app-message-id={message.appMessageId}
                  aria-hidden={pendingSendMessageIds.has(String(message.appMessageId ?? '')) ||
                    undefined}
                  class:invisible={pendingSendMessageIds.has(String(message.appMessageId ?? ''))}
                >
                  <ChatMessage
                    {agentId}
                    {message}
                    {workspace}
                    ownPrincipalId={$presenceOwnPrincipalId$}
                    pendingSender={pendingConversationIds.has(message.id) ? ownPendingSender : null}
                    ownsMessageIdentity={false}
                  />
                </div>
                {#if ownsStatus}
                  <div class={isCompactMode ? 'mb-2' : 'mb-8'}>
                    <StreamingStatus
                      isStreaming={$agentSessionIsStreaming$}
                      isProcessing={pendingRowsProcessing}
                      processQueueHint={$agentSession$?.processQueueHint}
                      lastChunkTime={$chatLastChunkTime$}
                      receivedFirstChunk={$chatReceivedFirstChunk$}
                      streamingContentLength={$chatStreamingContent$?.length ?? 0}
                      error={turnFailureError}
                      recoveryState={failureTranscript.current.state}
                      authGuidance={chatAuthGuidance}
                      onRunLogin={chatRunLogin}
                      sessionCorrupted={effectiveSessionCorrupted}
                      failedAt={effectiveFailedAt}
                      modelUnavailable={$chatModelUnavailable$}
                      {quotaExceeded}
                      {quotaRetryProviders}
                      {hasPendingPermission}
                      startLine={cloudWaking ? cloudWakeLine : null}
                      onRetry={gatedRetry}
                      onRetryWithModel={gatedRetryWithModel}
                      onRetryWithProvider={gatedRetryWithProvider}
                      onStop={handleStop}
                      onStalledRetry={gatedStalledRetry}
                      statusEvents={$chatStatusEvents$}
                      streamingStartTime={$chatStreamingStartTime$}
                    />
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}

        <!-- Rendered messages own the spare space above them. Keep the utility
             stack bottom-aligned independently for empty/loading entry states. -->
        <div
          class:mt-auto={pendingConversationMessages.length === 0 &&
            (!hasTranscriptContent ||
              deferTranscriptReveal ||
              isFirstHydrationLoading ||
              (!!pendingMessage && !transcriptStructure.hasUserMessage))}
          data-testid="transcript-utility-stack"
        >
          {#key `${workspace?.id}::${agentId}`}
            <!-- Keep private edit recovery alive after the final queue row disappears. -->
            <div
              hidden={!!pendingQuestions && !questionWizardCollapsed}
              class:pt-6={queuedMessagesVisibility.showQueue}
              class:pb-2={queuedMessagesVisibility.showQueue}
              style:--queued-messages-max-height="{Math.max(120, containerHeight / 2)}px"
            >
              <QueuedMessageList
                bind:this={queuedMessageListRef}
                disabled={isRetiredSession}
                messages={visibleQueuedMessages}
                displayRows={visibleQueueRows}
                {agentId}
                workspaceId={workspace?.id}
                authors={queuedMessageAuthors}
                ownPrincipalId={queuePrincipalId}
                presentationPrincipalId={$presenceOwnPrincipalId$}
                ownerPrincipalId={workspace?.ownerPrincipalId}
                ownSender={ownPendingSender}
                isHostOwner={$isHostOwner$}
                onsendall={handleSendAllQueuedMessages}
                onclearall={handleClearAllQueuedMessages}
                onsenddelivered={() =>
                  void performLocalSendCleanup({ clearInput: false, followBottom: true })}
                ondone={() => inputComponent?.focus?.()}
              />
            </div>
          {/key}
          <!-- {#key} forces a full remount when workspace or agent changes,
             preventing stale utility UI from leaking across switches.
             Hidden until transcript hydration settles; the workspace-task
             task progress is routed to the panel header instead. -->
          {#if workspace?.id && showTranscriptUtilityCard && !$condensed$}
            {#key `${resolvedWorkspaceId}::${agentId}`}
              <EventSubscriptionsCard
                workspaceId={resolvedWorkspaceId}
                {agentId}
                {isActive}
                compact={isCompactMode}
                bind:visible={hasVisibleTranscriptUtility}
              />
            {/key}
          {/if}
        </div>

        <!-- Zero-size semantic end marker; followBottom owns exact bottom anchoring. -->
        <div class={CHAT_SCROLL_END_MARKER_CLASS} data-testid="chat-scroll-end-marker"></div>
      </ChatContentLane>
    </div>
    <!-- A detached transcript never holds the live end, so the way back to
         it stays available even at the bottom of the window. -->
    {#if isActive && !$condensed$ && showJumpToLatest && !deferTranscriptReveal}
      <div
        class="pointer-events-none absolute inset-x-0 bottom-3 z-40 flex justify-center"
        style:margin-bottom="var(--chat-composer-gap)"
        style:padding-inline-end="{scrollbarGutterWidth}px"
      >
        <div class="pointer-events-auto">
          <ScrollToBottomButton floating onclick={scrollToBottom} />
        </div>
      </div>
    {/if}
  </div>

  <!-- Message Input with Aurora Background -->
  <div
    bind:this={composerElement}
    class="conversation-composer relative z-10 w-full pointer-events-none"
    style:z-index={$condensed$ ? 20 : undefined}
    class:input-flash={showInputFlash}
    data-streaming={$agentSessionIsStreaming$}
    data-testid="chat-composer-shell"
  >
    <!-- Aurora northern lights effect during streaming. The regular host is owned
         by the complete chat surface above. The chief variant remains composer-owned
         and bleeds further left/bottom so the shader crosses the
         ChiefCard px-2 inset and the sidebar frame's pl-2/pb-2 window inset (the
         ancestors clip with an 8px overflow-clip-margin), touching the app window's
         left/bottom edges. -->
    {#if isActive && $chatAuroraEnabled$ && $agentSessionIsStreaming$ && isChiefWorkspace}
      <div
        class="composer-aurora-host pointer-events-none absolute -left-4 -right-2 -bottom-4 z-0 overflow-hidden"
        style="height: calc(100% + 10rem); left: var(--chief-aurora-left, -1rem); right: var(--chief-aurora-right, -0.5rem); bottom: var(--chief-aurora-bottom, -1rem); border-bottom-left-radius: var(--chief-aurora-radius, 0); border-bottom-right-radius: var(--chief-aurora-radius, 0);"
        data-testid="composer-aurora-host"
        in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
        out:crispOut={{ tier: 'moderate' }}
      >
        <AuroraBackground {agentId} />
      </div>
    {/if}

    <div
      class="composer-prompt-layer relative z-10 w-full"
      style:padding-inline-end="{scrollbarGutterWidth}px"
      data-testid="composer-prompt-layer"
      data-has-transcript-utility={hasVisibleTranscriptUtility}
    >
      <ChatContentLane
        data-testid="chat-composer-lane"
        chief={isChiefWorkspace}
        composer
        operational
      >
        <!-- The condensed watch tray joins the composer while open (WatchTray styles). -->
        <div
          class="pointer-events-auto w-full min-w-0"
          class:watch-tray-dock={$condensed$}
          data-testid="chat-composer-controls-inner"
          onfocusout={flushPendingDraftWrite}
        >
          {#if workspace?.id && showTranscriptUtilityCard && $condensed$}
            {#key `${resolvedWorkspaceId}::${agentId}`}
              <div class:regular-chat-content-inset={!isChiefWorkspace}>
                <EventSubscriptionsCard
                  workspaceId={resolvedWorkspaceId}
                  {agentId}
                  {isActive}
                  condensed
                  tray
                  suppressTopGap
                  pendingCount={pendingAutomaticMessages.length}
                  attention={automaticEventsNeedAttention}
                  pendingContent={pendingAutomaticContent}
                  pendingMessages={pendingAutomaticMessages}
                  {workspace}
                  reserveEnd={isActive && showJumpToLatest && !deferTranscriptReveal}
                  proposals={trayProposals}
                  onRevealProposal={revealTrayProposal}
                  onDismissProposal={dismissTrayProposal}
                  onUndoDismissProposal={undoTrayProposalDismissal}
                  questions={trayQuestions}
                  onRevealQuestions={revealTrayQuestions}
                  bind:visible={hasVisibleTranscriptUtility}
                />
              </div>
            {/key}
          {/if}
          {#if workspace?.id && !isRetiredSession}
            {#key `${resolvedWorkspaceId}::${agentId}`}
              <div class:regular-chat-content-inset={!isChiefWorkspace}>
                <McpElicitationPrompt workspaceId={resolvedWorkspaceId} {agentId} {isActive} />
              </div>
            {/key}
          {/if}
          {#if isRetiredSession}
            <div
              class="flex w-full items-center justify-between gap-3 px-4 py-3 text-sm text-muted-foreground sm:px-6"
              data-testid="chat-retired-banner"
            >
              <span class="min-w-0 truncate">{m.chat_chatPanel_retiredReadOnly_label()}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="chat-retired-restore"
                onclick={() => {
                  if (workspace?.id && agentId) {
                    appStore.dispatch(restoreRetiredAgentRequested(workspace.id, agentId));
                  }
                }}
              >
                {m.workspace_agentsList_restoreRetired_button()}
              </Button>
            </div>
          {:else}
            {#if offscreenPendingProposalMessageId && !watchTrayShown}
              <div
                class="flex w-full justify-center px-4 pb-2"
                data-testid="pending-proposal-chip-slot"
              >
                <Button
                  type="button"
                  variant="floating"
                  size="sm"
                  class="h-7 rounded-full px-3 type-caption"
                  data-testid="pending-proposal-chip"
                  onclick={scrollToPendingProposal}
                >
                  {m.chat_proposalTray_title()}
                </Button>
              </div>
            {/if}
            {#if workspace && agentId && secretRequestTranscript}
              <SecretRequestCards
                transcript={secretRequestTranscript}
                workspaceId={resolvedWorkspaceId}
                {agentId}
                resolutions={$agentSession$?.metadata?.secretRequestResolutions}
              />
            {/if}
            <QuestionComposer
              expanded={!!pendingQuestions &&
                !questionWizardCollapsed &&
                !inlinePendingQuestionMessageId}
              active={isActive && isChatFocused}
              maxHeight={panelHeight > 0 ? panelHeight - 48 : undefined}
            >
              {#snippet question()}
                {#if !inlinePendingQuestionMessageId}{@render pendingQuestionContent()}{/if}
              {/snippet}
              {#if !pendingQuestionRecoveryLoading || pendingQuestions || questionWizardCollapsed}
                <div class="relative min-w-0">
                  <!-- A detached transcript never holds the live end, so the way back
                       to it stays available even at the bottom of the window. It shares
                       the watch tray row, at its end. -->
                  {#if isActive && $condensed$ && showJumpToLatest && !deferTranscriptReveal}
                    <div
                      class="jump-to-latest-slot pointer-events-auto absolute bottom-full right-0 z-20 mb-3"
                    >
                      <ScrollToBottomButton floating compact onclick={scrollToBottom} />
                    </div>
                  {:else if workspace && agentId && !$condensed$}
                    <PresenceTypingIndicator
                      workspaceId={resolvedWorkspaceId}
                      {agentId}
                      class="pointer-events-none absolute inset-x-0 bottom-full mb-1 bg-background"
                    />
                  {/if}
                  {#if goalCommandError}
                    <InputMessage
                      tone="error"
                      class="mb-1.5 {COMPOSER_INSET_CLASS}"
                      data-testid="goal-command-error">{goalCommandError}</InputMessage
                    >
                  {/if}
                  <SimpleRichInput
                    bind:this={inputComponent}
                    customContextAttachmentIds={recordingAttachmentIds}
                    bind:contextItems={getContextItems, setContextItems}
                    bind:value={inputValue}
                    onvaluechange={(value) => {
                      scheduleDraftWrite(value);
                      reportTypingActivity(value);
                    }}
                    onsubmit={(text: string) => handleSend(text, 'composer')}
                    onforcesubmit={(text: string) =>
                      handleSend(text, 'composer', { forceSubmit: true })}
                    onforcesubmitqueued={handleForceSubmitQueued}
                    onstop={handleStop}
                    onHistoryPrev={handleHistoryPrev}
                    onHistoryNext={handleHistoryNext}
                    autocompleteContext={$autocompleteActive$ ? readAutocompleteContext : null}
                    disabled={!workspace || !$agentSession$}
                    inputLocked={draftManager.gateActive}
                    isStreaming={$agentSessionIsStreaming$}
                    isResponding={$agentIsResponding$}
                    {workspace}
                    currentContext={currentMainPanelContext}
                    {agentId}
                    selectedModel={hydratedInputModel}
                    compactMode={isCompactMode}
                    editorClassName={`${COMPOSER_INSET_CLASS} w-full`}
                    contentInsetClassName={`${COMPOSER_INSET_CLASS} w-full`}
                    actionBarEndClassName={COMPOSER_INSET_CLASS}
                    edgeDocked
                    enableScreenshotCapture
                    externalDropTarget
                    requiresModelSwitchConfirmation={!canChangeProvider}
                    providerId={inputProviderId}
                  >
                    {#snippet footerStatus()}
                      {#if workspace && agentId && $condensed$}
                        <PresenceTypingIndicator
                          workspaceId={resolvedWorkspaceId}
                          {agentId}
                          class="pointer-events-none min-w-0 px-1"
                        />
                      {/if}
                    {/snippet}
                    {#snippet beforeSendAction()}
                      {#if $showContextUsageInPromptBox$ && !isRetiredSession}
                        {@render contextUsage('composer')}
                      {/if}
                    {/snippet}
                    {#snippet renderCustomAttachments()}
                      <ChatRecordingAttachments
                        capture={recordingDraft}
                        drafts={draftManager}
                        beforeOpen={() => recordingWarm.beforeEditorOpen()}
                        onReviewChange={(opening, review) =>
                          recordingWarm.editorState(opening, review)}
                        disabled={!workspace || !$agentSession$ || draftManager.gateActive}
                        onRemove={(id) => inputComponent?.removeAttachment(id) ?? false}
                      />
                    {/snippet}
                  </SimpleRichInput>
                </div>
              {/if}
            </QuestionComposer>
          {/if}
        </div>
      </ChatContentLane>
    </div>
  </div>
  {#if activeSelectionQuote}
    <ChatSelectionQuotePopover
      bind:this={selectionQuotePopoverRef}
      quotedText={activeSelectionQuote.text}
      copyText={activeSelectionQuote.rawText}
      value={activeSelectionQuote.comment}
      anchorRect={activeSelectionQuote.anchorRect}
      bounds={activeSelectionQuote.bounds}
      onValueChange={(nextValue) => {
        if (activeSelectionQuote) activeSelectionQuote.comment = nextValue;
      }}
      onCommit={commitSelectionQuote}
      onCancel={cancelSelectionQuote}
    />
  {/if}
</div>

<style>
  .chat-panel-container {
    --chat-composer-gap: 1.25rem;
    container: chat-panel / inline-size;
  }

  /* The open watch tray spans the composer width, so the jump button steps aside
     at once and returns only after the tray has shrunk back (--spring-slow). */
  .composer-prompt-layer:has(:global([data-testid='watch-tray'][data-widened='true']))
    .jump-to-latest-slot {
    opacity: 0;
    pointer-events: none;
    transition-delay: 0s;
  }

  .jump-to-latest-slot {
    transition: opacity var(--spring-fast-exit) var(--spring-fast-ease) var(--spring-slow);
  }

  @container style(--motion-reduced: 1) {
    .jump-to-latest-slot {
      transition: none;
    }
  }

  .chat-transcript-area {
    margin-bottom: calc(-1 * (var(--chat-composer-gap) + var(--chat-composer-overlay, 0px)));
  }

  .workspace-setup-card-alignment {
    --chat-operational-row-inline-padding: 0.5rem;
    --chat-operational-leading-gap: 0.5rem;
    margin-left: -0.5rem;
    text-align: left;
  }

  @container chat-panel (max-width: 639.98px) {
    .request-chat-panel :global(.regular-chat-content-inset) {
      --chat-operational-row-inline-padding: 0.5rem;
      --chat-operational-leading-gap: 0.25rem;
    }

    .workspace-setup-card-alignment {
      margin-left: 1.5rem;
    }
  }

  /* Keep style invalidation local without paint-containing sticky descendants. */
  /* Chromium can flash sticky layers as they cross a paint-containment boundary. */
  :global(.conversation-turn) {
    contain: style;
  }

  /* Paint containment on the sticky node itself causes the same compositor instability. */
  :global(.message-nav-target) {
    contain: style;
  }

  /* Flash animation for message navigation */
  :global(.message-highlight-flash) {
    animation: message-flash calc(var(--spring-slow) * 2.5) var(--spring-exit-ease);
  }

  /* Flash animation for scroll-to-turn navigation */
  :global(.highlight-flash) {
    animation: highlight-flash calc(var(--spring-slow) * 6) var(--spring-exit-ease);
  }

  @container style(--motion-reduced: 1) {
    :global(.message-highlight-flash),
    :global(.highlight-flash),
    .input-flash :global(.rich-input-container) {
      animation: none;
      opacity: 0.9;
    }
  }

  @keyframes message-flash {
    0% {
      background-color: hsl(var(--accent) / 0.3);
    }
    100% {
      background-color: transparent;
    }
  }

  @keyframes highlight-flash {
    0%,
    30% {
      background-color: hsl(var(--accent) / 0.25);
      border-radius: 0.5rem;
    }
    100% {
      background-color: transparent;
    }
  }

  /* Subtle flash animation for input when draft prompt is applied */
  .input-flash :global(.rich-input-container) {
    animation: input-flash calc(var(--spring-slow) * 2.5) var(--spring-exit-ease);
  }

  @keyframes input-flash {
    0% {
      box-shadow: inset 0 0 0 2px hsl(var(--primary) / 0.4);
    }
    50% {
      box-shadow: inset 0 0 0 2px hsl(var(--primary) / 0.2);
    }
    100% {
      box-shadow: none;
    }
  }

  @container style(--motion-reduced: 1) {
    :global(.conversation-column *),
    .conversation-composer {
      scroll-behavior: auto;
    }
  }

  /* CSS Custom Highlight API styles for search */
  ::highlight(search-results) {
    background-color: hsl(var(--primary) / 0.2);
    color: inherit;
  }

  ::highlight(current-search-result) {
    background-color: hsl(var(--primary));
    color: hsl(var(--primary-foreground));
  }

  /* Transient query-term highlight for deep-open navigation (openMessage) */
  ::highlight(deep-open-match) {
    background-color: hsl(var(--primary) / 0.35);
    color: inherit;
  }

  /* Active snippet highlight while typing an inline quoted comment */
  ::highlight(chat-quote-selection) {
    background-color: hsl(var(--primary) / 0.25);
    color: inherit;
  }
</style>
