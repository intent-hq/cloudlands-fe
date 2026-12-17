<script lang="ts">
  import {
    canonicalImageMimeType,
    isSupportedImageMimeType,
    imageAttachmentName,
  } from './input/image-attachment-format';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  /* eslint-disable max-lines */
  import {
    faFile,
    faCodeCompare,
    faNoteSticky,
    faClipboard,
    faCircleExclamation,
    faSquare,
    faUser,
    faTerminal,
    faPlay,
    faFolder,
    faBell,
    faImage,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { memberMentionLabel, memberMentionSubtitle } from '$lib/utils/member-mention-token';
  import { folderSidebarTarget } from '$lib/services/mentions/chip';
  import { locateItemInSidebarRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { Button } from '$lib/components/ui/button';
  import { onDestroy, tick } from 'svelte';
  import { readable } from 'svelte/store';
  import StreamingMessageContent from './StreamingMessageContent.svelte';
  import { getResponseActivityContext } from './response-activity-context';

  import MessageActions from './MessageActions.svelte';
  import SimpleRichInput from './input/SimpleRichInput.svelte';
  import type { AgentMessage, Workspace } from '$shared/types';
  import { extractAllContent } from '$shared/types';
  import { replyCopyText } from './reply-copy-text';
  import RulesInspector from './RulesInspector.svelte';
  import InterruptionNotice from './InterruptionNotice.svelte';
  import ModelChangeNotice from './ModelChangeNotice.svelte';
  import EffortChangeNotice from './EffortChangeNotice.svelte';
  import DiscussionRequestNotice from './DiscussionRequestNotice.svelte';
  import BlockerReportNotice from './BlockerReportNotice.svelte';
  import TurnFailureNotice from './TurnFailureNotice.svelte';
  import { hideFailureEcho } from './failure-transcript';
  import BrowserErrorNotice from './BrowserErrorNotice.svelte';
  import { browserConnectErrorPort } from './failure-text';
  import { getModelChangeNotice } from './model-change-notice';
  import { getEffortChangeNotice } from './effort-change-notice';
  import { getAttentionNotice } from './attention-notice';
  import {
    consumeDockEvidencePrefix,
    parseStoredMessage,
    restoreDockEvidenceForEdit,
  } from '$lib/utils/parseStoredMessage';
  import { notify } from '$lib/components/patterns/notify';
  import { safeDisclosureTransition } from './disclosure-motion';
  import type { ContextItem } from './input/context-api';
  import type { FileBlock, ImageBlock } from '$lib/client/app-client';
  import { openWorkspaceAttachment } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { formatFileSize } from '$lib/utils/file-utils';
  import ProviderIcon from '$features/context/components/ContextProviderIcon.svelte';
  import type { ContextProvider } from '$features/context/types';
  import { handleLink } from '$features/navigation/link-handler';
  import {
    selectAllNotes,
    selectSpec,
  } from '$store/renderer/slices/workspace-notes/workspace-notes-selectors';
  import { specDisplayTitle } from '$lib/notes/spec-title';
  import {
    selectAgentMessageById,
    selectAgentRendersReasoningAsText,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { selectHydratedBlocks } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { messageBlockHydrationRequested } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { hydratedBlockKey } from '$store/renderer/slices/chat-state/chat-state-types';
  import {
    cutMessageBlockIds,
    isHydrationPending,
    mergeHydratedContent,
    withoutOmittedStubs,
  } from './block-hydration';
  import { createLogger } from '$lib/utils/client-logger';
  import { shouldShowStoppedIndicator as resolveShouldShowStoppedIndicator } from './message-display-utils';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import { classifyMarkdownContent } from '$lib/utils/markdown-content-complexity';
  import { splitTextByUrls } from './message-link-utils';
  import { decodeInlineMention, findInlineMentions } from './mention-match-utils';
  import { readPickedMentionTokens } from '$lib/services/mentions/registry';
  import { noteUrl } from '$shared/constants/intent-links';
  import {
    REQUEST_USER_MESSAGE_SURFACE_CLASS,
    USER_MESSAGE_SURFACE_CLASS,
    USER_MESSAGE_TEXT_CLASS,
    type AssistantProseInset,
  } from './user-message-surface';
  import {
    isQuestionOnlyContent,
    resolveStoppedIndicatorLabel,
    resolveFinishReasonNotice,
  } from './message-display-utils';
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import PrincipalAvatar from '$lib/components/ui/PrincipalAvatar.svelte';
  import EditRegenerateConfirmDialog from './EditRegenerateConfirmDialog.svelte';
  import { evictAttachmentImageUrl, resolveAttachmentImageUrl } from './attachment-image-url';
  import { onBackendReconnected } from '$lib/client/live/backend-transport';
  import { isFileBlock, isImageBlock } from '$shared/types/content-block.guards';
  import type { ContentBlock } from '$shared/types/content-block';
  import { isInsideOpenedUpdateBody } from './opened-update-context';
  import AgentMessageAttributionHeader from './AgentMessageAttributionHeader.svelte';
  import UpdateSourceAvatar from './UpdateSourceAvatar.svelte';
  import { openMessageSender } from './open-message-sender';
  import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
  import {
    getCollaboratorSenderAttribution,
    type CollaboratorSenderAttribution,
  } from '$lib/utils/collaborator-sender-attribution';
  import {
    getHumanMessageAuthor,
    getMessageAuthorLabel,
    getMessageAuthorTooltip,
    isUserAuthoredMetadata,
  } from '$lib/utils/message-authorship';
  import { getQueueInfo } from '$lib/utils/queue-info';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import {
    consumeEditedCaptureEnvelope,
    dockCaptureDisplayCandidates,
    editedCaptureCards,
    dockEvidenceMarks,
    dockEvidenceRecordingNumbers,
    isDockEvidenceMessage,
    splitScreenTokens,
  } from '$lib/utils/dock-evidence-display';
  import EditedCaptureCard from './EditedCaptureCard.svelte';
  import {
    browserReadsWorkspaceImage,
    browserWorkspaceImage,
  } from '$lib/actions/browser-workspace-image';
  import AutomatedWakeCardHeader from './AutomatedWakeCardHeader.svelte';
  import { getAutomatedWakePresentation } from './automated-wake-presentation';
  import { AUTOMATIC_DISCLOSURE_ID, searchDisclosureEvents } from './chat-search-disclosure';
  import { messageClamp } from './message-clamp';
  import { isAutomaticMessage } from './event-wake-summary';
  import {
    safeSubscriptionSlide,
    SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
    SUBSCRIPTION_CARD_SURFACE_CLASS,
    SUBSCRIPTION_IN_THREAD_CARD_SPACING_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_WAKE_BODY_PADDING_CLASS,
    WAKE_INLINE_DISCLOSURE_ROW_CLASS,
  } from './subscription-disclosure';
  import QuestionsDismissedNotice from './QuestionsDismissedNotice.svelte';
  import SecretRequestNotice from './secrets/SecretRequestNotice.svelte';
  import { getSecretRequestNotice } from './secrets/secret-request-notice';
  import { getQuestionsDismissedNotice } from './questions-dismissed-notice';
  import AutoUnarchivedNotice from './AutoUnarchivedNotice.svelte';
  import { getAutoUnarchivedNotice } from './auto-unarchived-notice';
  import GoalNotice from '$features/conversation-goal/components/GoalNotice.svelte';
  import { getGoalNotice } from '$features/conversation-goal/utils/goal-command';
  import ProviderRehomedNotice from './ProviderRehomedNotice.svelte';
  import { getProviderRehomedNotice } from './rehome-notice';
  import ProviderFailoverNotice from './ProviderFailoverNotice.svelte';
  import { getProviderSwitchNotice } from './provider-failover-notice';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import {
    CHAT_OPERATIONAL_ICON_CLASS,
    REQUEST_OPERATIONAL_GUTTER_CLASS,
  } from './operational-disclosure-row';

  import { WorkspaceId } from '$shared/types/branded-ids';
  import { canOpenAgentPath } from './agent-path-actions';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';
  import {
    openWorkspaceFile,
    openWorkspaceNote,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { getWorkspaceRouteContext } from '$lib/utils/workspace-route-context';
  import { parseFilePathLineSuffix } from '$shared/utils/link-helpers';

  const routeWorkspaceId = getWorkspaceRouteContext()?.workspaceId ?? undefined;

  const logger = createLogger('ChatMessage');
  // Status rows separate themselves from reply content above them; directly
  // after an empty reply there is nothing to separate from, so the turn seam
  // alone spaces them and they sit centered between the surrounding cards.
  const responseActivity = getResponseActivityContext();
  const TRAILING_STATUS_ROW_CLASS = 'mt-5 [[data-operational-stack-empty]+&]:mt-0';

  function getOwningWorkspaceId(): string | undefined {
    return workspace?.id ? String(workspace.id) : routeWorkspaceId;
  }

  function getSpecLabel(): string {
    return specDisplayTitle(getOwningWorkspaceId() ? $spec$?.title : undefined);
  }

  function getPanelOptions(event?: MouseEvent, line?: number) {
    const target = event?.target;
    const sourcePanelId =
      target instanceof HTMLElement
        ? target.closest<HTMLElement>('[data-panel-id]')?.dataset.panelId
        : undefined;
    return {
      ...(line !== undefined ? { line } : {}),
      openInAdjacentPanel: Boolean(event?.metaKey || event?.ctrlKey),
      sourcePanelId,
    };
  }

  function openChatFile(path: string, event?: MouseEvent, line?: number) {
    if (readOnly || !canOpenAgentPath(appStore.state, agentId)) return;
    const workspaceId = getOwningWorkspaceId();
    if (!workspaceId) return;
    appStore.dispatch(
      openWorkspaceFile(workspaceId, path, {
        ...getPanelOptions(event, line),
        preferDiffIfChanged: true,
      }),
    );
  }

  function revealChatFolder(path: string) {
    if (readOnly || !canOpenAgentPath(appStore.state, agentId)) return;
    const workspaceId = getOwningWorkspaceId();
    if (!workspaceId) return;
    appStore.dispatch(locateItemInSidebarRequested(workspaceId, folderSidebarTarget(path)));
  }

  function openChatNote(noteId: string, event?: MouseEvent) {
    if (readOnly) return;
    const workspaceId = getOwningWorkspaceId();
    if (!workspaceId) return;
    appStore.dispatch(openWorkspaceNote(workspaceId, noteId, getPanelOptions(event)));
  }
  // Type for parsed context items (pills shown before text)
  interface ContextPill {
    type:
      'file' | 'diff' | 'note' | 'spec' | 'selection' | 'linear' | 'github' | 'sentry' | 'external';
    label: string;
    icon: typeof faFile;
    /** File path for file/diff pills */
    path?: string;
    line?: number;
    /** Note ID for note pills */
    noteId?: string;
    /** External URL for external references */
    url?: string;
    /** Full content for tooltip */
    content?: string;
  }

  /**
   * Fix GitHub URL for PRs and issues
   * The stored URL may be incorrect (e.g., author's profile instead of PR/issue URL)
   * Identifier format: "owner/repo#number" -> URL: "https://github.com/owner/repo/pull/number" or "/issues/number"
   */
  function fixGitHubUrl(
    provider: string,
    identifier: string | undefined,
    rawUrl: string | undefined,
    metadata?: Record<string, any>,
  ): string | undefined {
    if (provider === 'github' && identifier) {
      const match = identifier.match(/^([^/]+)\/([^#]+)#(\d+)$/);
      if (match) {
        const [, owner, repo, number] = match;
        // Use 'pull' for PRs, 'issues' for issues
        // Check if metadata has sourceBranch (indicates it's a PR)
        const isPR = Boolean(metadata?.sourceBranch);
        const pathType = isPR ? 'pull' : 'issues';
        return `https://github.com/${owner}/${repo}/${pathType}/${number}`;
      }
    }
    return rawUrl;
  }
  // Type for inline message segments (text interspersed with mentions)
  type MessageSegment =
    | { type: 'text'; content: string }
    | {
        type: 'mention';
        mentionType: string;
        description?: string;
        label: string;
        id: string;
        identifier?: string;
        icon: typeof faFile;
        path?: string;
        line?: number;
        noteId?: string;
        url?: string;
      }
    | { type: 'screen-ref'; kind: 'mark' | 'clip-start' | 'clip-end'; n: number };

  interface Props {
    /**
     * Fallback message object. Used when `agentId` + `messageId` are not both
     * provided (e.g. pending/optimistic messages), or if `selectAgentMessageById`
     * returns `undefined` for a message supplied directly outside Redux. When
     * both ids are supplied and present in Redux, the live selector result takes
     * precedence over this prop.
     */
    message?: AgentMessage;
    /** Agent session id; when paired with `messageId`, enables per-message Redux subscription. */
    agentId?: string;
    /** Message id; when paired with `agentId`, enables per-message Redux subscription. */
    messageId?: string;
    isStreaming?: boolean;
    /** The request layout owns the reply column instead of the operational gutter. */
    proseInset?: AssistantProseInset;
    /** Use compact system/status rows inside the request conversation. */
    requestLayout?: boolean;
    expandAutomatic?: boolean;
    /** An agent's brief that starts the conversation: rendered as its request prompt. */
    agentRequest?: boolean;
    /** Keep historical wake summaries below the answer's visual hierarchy. */
    subtleAutomatic?: boolean;
    animationDelay?: number;
    hideToolCalls?: boolean;
    sessionMetadata?: any; // Session metadata containing applied rules
    /** Workspace for SimpleRichInput in edit mode */
    workspace?: Workspace | null;
    /**
     * The viewer's own principal (`presence.ownPrincipalId`): their own rows
     * render no author identity. `null` = not yet known, every author shown.
     */
    ownPrincipalId?: string | null;
    /**
     * Predicted sender attribution for the viewer's own display-only pending
     * row (`predictOwnSenderAttribution`), so its author row matches the
     * confirmed row instead of popping in. Used only when the row itself
     * resolves no collaborator sender; never pass it for confirmed rows.
     */
    pendingSender?: CollaboratorSenderAttribution | null;
    /**
     * Called when user wants to edit and resend the message. `blocks`
     * carries the attachment content blocks restored/edited in the edit
     * strip (PROTOCOL §5.5) so edit/regenerate never drops attachments.
     */
    onEditSubmit?: (
      newText: string,
      model?: string,
      blocks?: { imageBlocks?: ImageBlock[]; fileBlocks?: FileBlock[] },
    ) => void;
    /** Model to pre-select in the model picker when editing */
    editModel?: string | null;
    /** Called when user wants to regenerate the assistant response */
    onRegenerate?: () => void;
    /** Called when user wants to fork the conversation from this message */
    onFork?: () => void;
    /** Called when user votes on assistant response */
    onVote?: (vote: 'up' | 'down') => void;
    onCopy?: () => void;
    onRegisterRef?: (element: HTMLDivElement) => void;
    /** Called when user wants to scroll to previous user message */
    onScrollToPrevious?: () => void;
    previousMessageLoading?: boolean;
    /** Keeps an edited virtualized turn materialized until edit mode closes. */
    onEditStateChange?: (isEditing: boolean) => void;
    isSticky?: boolean;
    onStickyClick?: () => void;
    /** Backend session ID (auggie ID) for debugging */
    backendSessionId?: string | null;
    /** Hide noisy stopped badges for interrupted automated coordination turns. */
    suppressCoordinationStoppedIndicator?: boolean;
    /** Reply text that only repeats this turn's failure notice; the recovery card shows it. */
    failureEchoText?: string;
    /** Disable all outbound actions in isolated catalog and visual-test previews. */
    readOnly?: boolean;
    /** False when an outer transcript row owns the canonical message identity attributes. */
    ownsMessageIdentity?: boolean;
    /**
     * Drop the automated wake card's external top margin when the preceding
     * batched-delivery gap already owns the seam.
     */
    suppressAutomatedWakeTopSpacing?: boolean;
    /** True when this message is the conversation's final assistant message. */
    isLastConversationMessage?: boolean;
  }

  let {
    message: messageProp,
    agentId,
    messageId,
    isStreaming = false,
    proseInset = true,
    requestLayout = false,
    expandAutomatic = false,
    agentRequest = false,
    subtleAutomatic = false,
    animationDelay: _animationDelay = 0,
    hideToolCalls = false,
    sessionMetadata,
    workspace = null,
    ownPrincipalId = null,
    pendingSender = null,
    onEditSubmit,
    editModel,
    onRegenerate,
    onFork,
    onVote,
    onCopy,
    onRegisterRef,
    onScrollToPrevious,
    previousMessageLoading = false,
    onEditStateChange,
    isSticky = false,
    onStickyClick,
    backendSessionId,
    suppressCoordinationStoppedIndicator = false,
    failureEchoText,
    readOnly = false,
    ownsMessageIdentity = true,
    suppressAutomatedWakeTopSpacing = false,
    isLastConversationMessage = false,
  }: Props = $props();

  // Only messages with a spec pill read this, so a spec rename updates them.
  const spec$ = selectSpec(readable(getOwningWorkspaceId() ?? ''));

  // Per-message Redux subscription. Must be called at component-init time
  // (top of <script>) per src/store/renderer/AGENTS.md §5. The selector short-circuits
  // to `undefined` when either id is empty, so subscribing unconditionally with
  // empty-string fallbacks is safe and avoids a conditional-store gotcha with
  // Svelte's `$store` auto-subscription.
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; keyed component identity is fixed.
  const storeMessage$ = selectAgentMessageById(agentId ?? '', messageId ?? '');

  // Lazy full-block hydration (§5.5 slim projection →
  // agent.getMessageBlock) for user-message attached images: the slim
  // projection may serve them as write-time thumbnails (dataTruncated /
  // dataIsThumbnail), so the lightbox fetches the original on demand.
  // Init-time subscription per src/store/renderer/AGENTS.md §5.
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; keyed component identity is fixed.
  const hydratedBlocks$ = selectHydratedBlocks(agentId ?? '');

  // Looked-up message drives ALL downstream $derived values, the optional identity
  // attributes, and the `{#if !message}` guard. When both ids are provided we
  // prefer the live Redux reference and fall back to `messageProp` if the row
  // is supplied directly outside `agentSessions` (e.g. optimistic or condensed
  // rows), avoiding a spurious "Loading..." placeholder.
  let message = $derived(agentId && messageId ? ($storeMessage$ ?? messageProp) : messageProp);
  let messageCreatedAt = $derived.by(() => {
    if (!message || !('createdAt' in message)) return undefined;
    const value = message.createdAt;
    return typeof value === 'string' || typeof value === 'number' || value instanceof Date
      ? value
      : undefined;
  });
  // Edit mode state
  let isEditing = $state(false);
  let editValue = $state('');
  let editContextItems = $state<ContextItem[]>([]);
  let originalEditContextItems = $state.raw<ContextItem[]>([]);
  let editSelectedModel = $state<string | null | undefined>(undefined);
  // Go/no-go confirmation gate before the destructive edit-and-regenerate.
  let showEditConfirm = $state(false);

  let role = $derived(
    message
      ? typeof message.role === 'string'
        ? (message.role as 'user' | 'assistant' | 'system')
        : (String(message.role).toLowerCase() as 'user' | 'assistant' | 'system')
      : 'assistant',
  );
  // Daemon-persisted model-change transcript row (metadata type "model_changed")
  let modelChangeNotice = $derived(getModelChangeNotice(message));
  // An app tab error sent as a message reads as a notice, not a bubble.
  const browserErrorPort = $derived.by(() => {
    if (role !== 'user' || !message) return null;
    const blocks = message.contentBlocks ?? [];
    if (blocks.length === 0 || blocks.some((block) => block.type !== 'text')) return null;
    return browserConnectErrorPort(extractAllContent(message));
  });
  let effortChangeNotice = $derived(getEffortChangeNotice(message));

  let questionsDismissedNotice = $derived(getQuestionsDismissedNotice(message));
  let secretRequestNotice = $derived(getSecretRequestNotice(message));

  // Daemon-persisted auto-unarchive transcript row (metadata type "auto_unarchived")
  let autoUnarchivedNotice = $derived(getAutoUnarchivedNotice(message));

  // Daemon-persisted conversation goal row (metadata type "goal_command")
  let goalNotice = $derived(getGoalNotice(message));

  // Daemon-persisted provider re-home transcript row (metadata type "provider_rehomed")
  let providerRehomedNotice = $derived(getProviderRehomedNotice(message));

  // Daemon-persisted automatic provider switch rows (provider_failover,
  // provider_returned, provider_auto_selected)
  let providerFailoverNotice = $derived(getProviderSwitchNotice(message));

  // Daemon-persisted attention-request row (meta.kind "discussion-request"/"blocker-report")
  let attentionNotice = $derived(getAttentionNotice(message));

  let shouldShowStoppedIndicator = $derived.by(() => {
    return resolveShouldShowStoppedIndicator({
      message,
      isStreaming,
      suppressCoordinationStoppedIndicator,
    });
  });

  // Reason-specific Stopped label (PROTOCOL §7 interrupted-row metadata);
  // legacy rows without `interruptReason` keep the generic "Stopped".
  let stoppedIndicatorLabel = $derived.by(() => {
    const label = resolveStoppedIndicatorLabel(message);
    switch (label.kind) {
      case 'preempted-by-message':
        return m.chat_chatMessage_stoppedPreemptedByMessage_label();
      case 'preempted-by-agent':
        return m.chat_chatMessage_stoppedPreemptedByAgent_label({ name: label.name });
      case 'daemon-shutdown':
        return m.chat_chatMessage_stoppedDaemonRestarted_label();
      case 'agent-stopped':
        return m.chat_chatMessage_stoppedAgentTerminated_label();
      case 'system-suspend':
        return m.chat_chatMessage_stoppedSystemSuspend_label();
      case 'stopped':
        return m.chat_chatMessage_stopped_label();
      default: {
        // Compile-time exhaustiveness: a new descriptor kind is a type error
        // here; at runtime it still falls back to the generic "Stopped".
        const _exhaustive: never = label;
        void _exhaustive;
        return m.chat_chatMessage_stopped_label();
      }
    }
  });

  // Abnormal-finish notice (PROTOCOL §7.3 `metadata.finishReason`): rendered
  // once the turn is over — live via the `agent:stream:end` finishReason
  // stamp, and after reload from the persisted row metadata. Suppressed while
  // streaming so it never flashes mid-turn.
  let finishReasonNoticeLabel = $derived.by(() => {
    if (isStreaming) return undefined;
    const notice = resolveFinishReasonNotice(message);
    if (!notice) return undefined;
    switch (notice.kind) {
      case 'refusal':
        return m.chat_chatMessage_finishReasonRefusal_label();
      case 'max-tokens':
        return m.chat_chatMessage_finishReasonMaxTokens_label();
      case 'cancelled-empty':
        return m.chat_chatMessage_finishReasonCancelledEmpty_label();
      default: {
        // Compile-time exhaustiveness: a new descriptor kind is a type error
        // here; at runtime an unknown kind renders no notice.
        const _exhaustive: never = notice;
        void _exhaustive;
        return undefined;
      }
    }
  });

  // Sender attribution for agent-to-agent messages (metadata-first, null when
  // metadata is absent or malformed so plain user messages render unchanged).
  // An agent request names its sender like a human author instead of a disclosure card.
  const requestSender = $derived(
    agentRequest && role === 'user' ? getAgentMessageAttribution(message?.metadata) : null,
  );
  const requestSenderName = $derived(
    requestSender?.kind === 'chief' ? m.layout_chiefCard_title() : requestSender?.displayName,
  );
  let agentAttribution = $derived(
    role === 'user' && !agentRequest ? getAgentMessageAttribution(message?.metadata) : null,
  );
  let isAgentMessageExpanded = $state(false);
  // Inside an opened update card the card header already names the sender.
  const bodyOnly = isInsideOpenedUpdateBody();
  let agentMessageBodyId = $derived(`agent-message-body-${message?.id ?? 'pending'}`);

  // Queued-delivery info for messages drained from the pending queue
  // (metadata-first, null when absent/malformed; exact legacy note removal is
  // owned separately by the immutable user-message presentation boundary).
  let queueInfo = $derived(role === 'user' ? getQueueInfo(message?.metadata) : null);

  // Delivered background-hook and PR-monitor wakes share one metadata-first
  // classifier, including the protocol's legacy text prefixes.
  let automatedWakePresentation = $derived(
    role === 'user' ? getAutomatedWakePresentation(message) : null,
  );
  // Automatic inputs keep the full transcript's chat cards unless a condensed host owns them.
  const condensedHost = $derived(requestLayout || subtleAutomatic || expandAutomatic || bodyOnly);
  const condensedAutomatic = $derived(
    condensedHost && !agentRequest && isAutomaticMessage(message),
  );
  const genericAutomaticWake = $derived(
    subtleAutomatic &&
      !agentAttribution &&
      !automatedWakePresentation &&
      isAutomaticMessage(message),
  );
  const hasWakeDisclosure = $derived(!!automatedWakePresentation || genericAutomaticWake);
  let isAutomatedWakeExpanded = $state(false);
  let automaticExpansionOwnedBySearch = false;
  function expandAutomaticForSearch() {
    if (agentAttribution && !isAgentMessageExpanded) {
      automaticExpansionOwnedBySearch = true;
      isAgentMessageExpanded = true;
    } else if (hasWakeDisclosure && !isAutomatedWakeExpanded) {
      automaticExpansionOwnedBySearch = true;
      isAutomatedWakeExpanded = true;
    }
  }
  function restoreAutomaticAfterSearch() {
    if (!automaticExpansionOwnedBySearch) return;
    automaticExpansionOwnedBySearch = false;
    isAgentMessageExpanded = false;
    isAutomatedWakeExpanded = false;
  }
  $effect(() => {
    if (expandAutomatic) {
      isAgentMessageExpanded = true;
      isAutomatedWakeExpanded = true;
    }
  });
  let automatedWakeBodyId = $derived(`automated-wake-body-${message?.id ?? 'pending'}`);

  // Condensed prompts and briefs clamp by rendered height, markdown included, with a visible toggle.
  const clampBody = $derived(
    requestLayout &&
      !isSticky &&
      !agentAttribution &&
      !automatedWakePresentation &&
      !condensedAutomatic,
  );
  let clampOverflows = $state(false);
  let clampExpanded = $state(false);
  const clampCollapsed = $derived(clampBody && clampOverflows && !clampExpanded);
  let clampBodyId = $derived(`message-clamp-body-${message?.id ?? 'pending'}`);

  async function toggleClamp(event: MouseEvent) {
    event.stopPropagation();
    if (!clampExpanded) {
      clampExpanded = true;
      return;
    }
    // Folding from deep in a long prompt keeps the toggle under the pointer instead of
    // dropping the reader somewhere further down the transcript.
    const toggle = event.currentTarget as HTMLElement;
    const body = document.getElementById(clampBodyId);
    const scroller = toggle.closest<HTMLElement>('[data-testid="chat-transcript-scroll-viewport"]');
    const before = toggle.getBoundingClientRect().top;
    const bodyAbove =
      !!body &&
      !!scroller &&
      body.getBoundingClientRect().top < scroller.getBoundingClientRect().top;
    clampExpanded = false;
    await tick();
    if (bodyAbove && scroller) scroller.scrollTop += toggle.getBoundingClientRect().top - before;
  }

  // Human author identity (multiplayer w2): shown only once the workspace has
  // more than one member, on plain human rows — agent-to-agent sends and
  // automated wakes carry their own sender header. Reads the daemon's
  // serve-time `author` projection verbatim; single-member workspaces, the
  // viewer's own local rows and rows without the projection render unchanged.
  // Portable human snapshots remain visible without current membership.
  //
  // A row whose content starts with the daemon's collaborator sender preamble
  // (exact match against the text rebuilt from the same projection) always
  // shows the sender chip with its matched historical provenance. The preamble is
  // display-stripped; guest roles remain visible while member chips show identity only.
  // The workspace owner's own rows never qualify (the daemon prepends the
  // preamble for collaborators only), so an owner-typed lookalike line stays.
  let collaboratorSender = $derived(
    role === 'user' && !agentAttribution && !automatedWakePresentation
      ? (getCollaboratorSenderAttribution(message, workspace?.ownerPrincipalId) ??
          (pendingSender && isUserAuthoredMetadata(message?.metadata) ? pendingSender : null))
      : null,
  );
  const projectedHumanAuthor = $derived(getHumanMessageAuthor(message, ownPrincipalId));
  let humanAuthor = $derived(
    collaboratorSender
      ? collaboratorSender.author
      : role === 'user' &&
          ((workspace?.memberCount ?? 0) >= 2 || projectedHumanAuthor?.principalId === null) &&
          !agentAttribution &&
          !automatedWakePresentation
        ? projectedHumanAuthor
        : null,
  );
  let humanAuthorLabel = $derived(humanAuthor ? getMessageAuthorLabel(humanAuthor) : null);
  const humanAuthorRoleLabel = $derived(
    humanAuthor?.principalId &&
      workspace?.ownerPrincipalId &&
      humanAuthor.principalId === workspace.ownerPrincipalId
      ? m.workspace_share_role_owner_label()
      : collaboratorSender?.role === 'guest'
        ? m.chat_chatMessage_collaboratorRole_label()
        : null,
  );

  // Local state
  let messageElement = $state<HTMLDivElement>();
  let showRulesInspector = $state(false);

  // Lightbox state for sent image attachments
  let lightboxOpen = $state(false);
  let lightboxImageUrl = $state('');
  let lightboxImageName = $state('');
  let lightboxOpenerElement: HTMLButtonElement | null = $state(null);

  // Parse context pills from message text
  // Context format: [Currently viewing file: path] or [Currently viewing note: title] etc.
  function parseContextFromMessage(text: string): {
    pills: ContextPill[];
    cleanText: string;
    evidence: boolean;
    editedCaptures: boolean;
    captureMetadata: Record<string, unknown> | null;
  } {
    const pills: ContextPill[] = [];
    let cleanText = text;
    let evidence = false;
    let editedCaptures = false;
    let captureMetadata: Record<string, unknown> | null = null;
    const candidates = dockCaptureDisplayCandidates(message?.metadata);

    // Match context patterns at the start of the message
    // Each pattern can optionally be followed by a code block containing the content
    const contextPatterns = [
      {
        // File context with optional code block content
        regex: /^\[Currently viewing file: ([^\]]+)\](?:\n```[^\n]*\n[\s\S]*?\n```)?\n*/,
        type: 'file' as const,
        icon: faFile,
      },
      {
        // Diff context with optional code block content
        regex: /^\[Currently viewing diff for: ([^\]]+)\](?:\n```[^\n]*\n[\s\S]*?\n```)?\n*/,
        type: 'diff' as const,
        icon: faCodeCompare,
      },
      {
        // Note context with optional code block content
        regex: /^\[Currently viewing note: ([^\]]+)\](?:\n```[^\n]*\n[\s\S]*?\n```)?\n*/,
        type: 'note' as const,
        icon: faNoteSticky,
      },
      {
        // Spec context with optional code block content
        regex: /^\[Currently viewing: Spec\](?:\n```[^\n]*\n[\s\S]*?\n```)?\n*/,
        type: 'spec' as const,
        icon: faClipboard,
      },
      {
        // Selected text with source file and code block
        regex: /^\[Selected text from ([^\]:]+):\n```\n([\s\S]*?)\n```\]\n*/,
        type: 'selection' as const,
        icon: faFile,
        hasSource: true,
      },
      {
        // Selected text with code block (no source)
        regex: /^\[Selected text:\n```\n([\s\S]*?)\n```\]\n*/,
        type: 'selection' as const,
        icon: faFile,
      },
      {
        // Selected text from chat input with code block
        regex: /^\[Selected text from chat input:\n```\n([\s\S]*?)\n```\]\n*/,
        type: 'selection' as const,
        icon: faFile,
      },
    ];

    // Keep parsing until no more context patterns match
    let foundMatch = true;
    while (foundMatch) {
      foundMatch = false;
      const matching = !editedCaptures
        ? candidates.filter((candidate) => consumeEditedCaptureEnvelope(cleanText, candidate))
        : [];
      const edited = matching.length === 1 && consumeEditedCaptureEnvelope(cleanText, matching[0]);
      if (edited) {
        editedCaptures = true;
        captureMetadata = matching[0];
        cleanText = edited.remaining;
        foundMatch = true;
        continue;
      }
      // A batch contribution owns both adjacent producer blocks only after its
      // exact Edited envelope matches. Never trust a batch's unrelated Screen block.
      if (!editedCaptures && !isDockEvidenceMessage(message?.metadata)) {
        const screen = consumeDockEvidencePrefix(cleanText, { trusted: true });
        const matches = screen
          ? candidates.flatMap((candidate) => {
              const envelope = consumeEditedCaptureEnvelope(screen.remaining, candidate);
              return envelope ? [{ candidate, envelope }] : [];
            })
          : [];
        if (matches.length === 1) {
          captureMetadata = matches[0].candidate;
          editedCaptures = true;
          evidence = true;
          cleanText = matches[0].envelope.remaining;
          foundMatch = true;
          continue;
        }
      }
      // Keep display and edit recognition identical. The message's own metadata
      // trusts the exact header + fence; without it only a valid body is accepted.
      // The agent-readable block stays in the text sent to the agent; it is hidden
      // here (no pill: the attachments and inline chips already show it).
      const prefix = consumeDockEvidencePrefix(cleanText, {
        trusted: isDockEvidenceMessage(message?.metadata),
      });
      if (prefix) {
        evidence = true;
        cleanText = prefix.remaining;
        foundMatch = true;
        continue;
      }
      for (const pattern of contextPatterns) {
        const match = cleanText.match(pattern.regex);
        if (match) {
          foundMatch = true;
          let label: string;
          let path: string | undefined;
          let line: number | undefined;
          let noteId: string | undefined;

          if (pattern.type === 'spec') {
            label = getSpecLabel();
          } else if (pattern.type === 'selection') {
            // For selections with source, match[1] is source, match[2] is text
            // For selections without source, match[1] is text
            const hasSource = 'hasSource' in pattern && pattern.hasSource;
            const text = hasSource ? match[2] : match[1];
            const source = hasSource ? match[1] : null;
            const truncatedText = `"${text.substring(0, 30)}${text.length > 30 ? '...' : ''}"`;
            label = source ? `${truncatedText} from ${source}` : truncatedText;
            if (source) {
              path = source; // Source file for selection
            }
          } else {
            label = match[1];
          }

          // Capture path/noteId based on type
          if (pattern.type === 'file' || pattern.type === 'diff') {
            const parsedTarget = parseFilePathLineSuffix(match[1]);
            path = parsedTarget.path;
            line = parsedTarget.line;
          } else if (pattern.type === 'note') {
            // For notes, the label is the title - we'd need the ID to navigate
            // Store the title as noteId for now (the navigation will need to look it up)
            noteId = match[1];
          } else if (pattern.type === 'spec') {
            noteId = 'spec';
          }

          pills.push({
            type: pattern.type,
            label,
            icon: pattern.icon,
            path,
            line,
            noteId,
          });
          cleanText = cleanText.replace(pattern.regex, '');
          break;
        }
      }
    }

    return { pills, cleanText: cleanText.trim(), evidence, editedCaptures, captureMetadata };
  }

  // Parse text into segments with inline mentions rendered as chips
  // Matches @note[...], @note/..., @file paths, @context[...], etc.
  // refsByIdentifier: Map of identifier -> context reference (for URL lookup)
  function parseInlineMentions(
    text: string,
    refsByIdentifier?: Map<string, any>,
    picked: readonly string[] | null = null,
  ): MessageSegment[] {
    const segments: MessageSegment[] = [];

    let lastIndex = 0;

    // Matching lives in mention-match-utils; `picked` limits file and folder
    // chips to the ones the sender picked from the @ menu.
    for (const match of findInlineMentions(text, picked)) {
      // Add text before the match
      if (match.index > lastIndex) {
        const textBefore = text.slice(lastIndex, match.index);
        if (textBefore) {
          segments.push({ type: 'text', content: textBefore });
        }
      }

      const fullMatch = match.fullMatch; // e.g., "@context[linear|AU-123|Title]" or "@note/spec"
      const decoded = decodeInlineMention(match);

      if (decoded.kind === 'text') {
        segments.push({ type: 'text', content: fullMatch });
      } else if (decoded.kind === 'member') {
        const { member } = decoded;
        segments.push({
          type: 'mention',
          mentionType: 'member',
          label: memberMentionLabel(member.label),
          description: memberMentionSubtitle(member),
          id: member.id,
          icon: faUser,
        });
      } else if (decoded.kind === 'context') {
        const { provider, identifier, title } = decoded;
        // Look up URL and metadata from refs if not already set
        const ref = identifier ? refsByIdentifier?.get(identifier) : undefined;
        let url = decoded.url || ref?.url;

        // Fix GitHub URLs - the stored URL may be the author's profile instead of the PR/issue URL
        if (provider === 'github') {
          url = fixGitHubUrl(provider, identifier, url, ref?.metadata);
        }

        // ProviderIcon is used in the template for context providers; this is the fallback.
        const icon = provider === 'linear' ? faClipboard : faFile;

        segments.push({
          type: 'mention',
          mentionType: provider,
          label: title, // Just the title, identifier shown separately
          identifier: identifier || undefined,
          id: identifier || title,
          icon,
          url,
        });
      } else if (decoded.kind === 'note') {
        // The id drives lookup/navigation; the saved title is the fallback label.
        const { note } = decoded;
        const owningWsId = getOwningWorkspaceId() ?? '';
        const crossWorkspace = !!note.workspaceId && note.workspaceId !== owningWsId;
        const lookupWsId = crossWorkspace ? note.workspaceId! : owningWsId;
        const matchingNote =
          selectAllNotes.select(appStore.state, lookupWsId).find((n) => n.id === note.id) ?? null;
        const isSpec = note.id === 'spec' && !crossWorkspace;

        segments.push({
          type: 'mention',
          mentionType: isSpec ? 'spec' : 'note',
          label: matchingNote?.title || note.title,
          id: note.id,
          icon: isSpec ? faClipboard : faNoteSticky,
          noteId: note.id,
          url: crossWorkspace && !readOnly ? noteUrl(note.id, note.workspaceId) : undefined,
        });
      } else if (decoded.kind === 'runtime') {
        // Terminal/script chips name a live resource; there is no click target.
        const { mention } = decoded;
        segments.push({
          type: 'mention',
          mentionType: mention.kind,
          label: mention.name,
          id: mention.id,
          icon: mention.kind === 'terminal' ? faTerminal : faPlay,
        });
      } else if (decoded.kind === 'folder') {
        segments.push({
          type: 'mention',
          mentionType: 'folder',
          label: decoded.label,
          id: decoded.path,
          icon: faFolder,
          path: decoded.path,
        });
      } else {
        segments.push({
          type: 'mention',
          mentionType: 'file',
          label: decoded.label,
          id: decoded.path,
          icon: faFile,
          path: decoded.path,
          line: decoded.line,
        });
      }

      lastIndex = match.index + fullMatch.length;
    }

    // Add remaining text after last match
    if (lastIndex < text.length) {
      const remaining = text.slice(lastIndex);
      if (remaining) {
        segments.push({ type: 'text', content: remaining });
      }
    }

    // If no matches found, return the whole text as a single segment
    if (segments.length === 0 && text) {
      segments.push({ type: 'text', content: text });
    }

    return segments;
  }

  // Convert context references from message metadata to pills

  function contextReferencesToPills(contextRefs: any[]): ContextPill[] {
    const pills: ContextPill[] = [];
    for (const ref of contextRefs) {
      const refType = ref.type || ref.itemType || '';
      const provider = ref.provider || ref.source || '';

      // Handle Linear issues
      if (refType === 'linear' || refType === 'linear-issue' || provider === 'linear') {
        pills.push({
          type: 'linear',
          label: ref.identifier || ref.title || m.chat_chatMessage_linearIssue_fallback(),
          icon: faFile,
          url: ref.url,
          content: ref.title || ref.description,
        });
      }
      // Handle GitHub issues
      else if (refType === 'github' || refType === 'github-issue' || provider === 'github') {
        // Fix the URL - it may be the author's profile URL instead of the PR/issue URL
        const fixedUrl = fixGitHubUrl(provider, ref.identifier, ref.url, ref.metadata);
        pills.push({
          type: 'github',
          label: ref.identifier || ref.title || m.chat_chatMessage_githubIssue_fallback(),
          icon: faFile,
          url: fixedUrl,
          content: ref.title || ref.description,
        });
      }
      // Handle Sentry issues
      else if (refType === 'sentry' || refType === 'sentry-issue' || provider === 'sentry') {
        pills.push({
          type: 'sentry',
          label: ref.identifier || ref.title || m.chat_chatMessage_sentryIssue_fallback(),
          icon: faFile,
          url: ref.url,
          content: ref.title || ref.description,
        });
      }
      // Handle internal note references
      else if (refType === 'note') {
        pills.push({
          type: 'note',
          label: ref.title || ref.identifier || m.chat_shared_note_fallback(),
          icon: faNoteSticky,
          noteId: ref.noteId || ref.identifier,
          content: ref.content || ref.description,
        });
      }
      // Handle spec references
      else if (refType === 'spec') {
        pills.push({
          type: 'spec',
          label: getSpecLabel(),
          icon: faClipboard,
          content: ref.content || ref.description,
        });
      }
      // Handle file references
      else if (refType === 'file') {
        const parsedTarget = parseFilePathLineSuffix(ref.path || '');
        pills.push({
          type: 'file',
          label: ref.path?.split('/').pop() || ref.title || m.chat_shared_file_fallback(),
          icon: faFile,
          path: parsedTarget.path || undefined,
          line: parsedTarget.line,
          content: ref.content,
        });
      }
      // Handle diff references
      else if (refType === 'diff') {
        const parsedTarget = parseFilePathLineSuffix(ref.path || '');
        pills.push({
          type: 'diff',
          label: ref.path?.split('/').pop() || m.chat_shared_diff_fallback(),
          icon: faCodeCompare,
          path: parsedTarget.path || undefined,
          line: parsedTarget.line,
          content: ref.content,
        });
      }
      // Generic external reference with URL
      else if (ref.url) {
        pills.push({
          type: 'external',
          label: ref.title || ref.identifier || m.chat_chatMessage_externalLink_fallback(),
          icon: faFile,
          url: ref.url,
          content: ref.content || ref.description,
        });
      }
    }
    return pills;
  }

  // Handle clicking on a context pill to navigate to the referenced content
  async function handlePillClick(pill: ContextPill, event?: MouseEvent) {
    if (readOnly) return;
    // Handle external links (Linear, GitHub, Sentry, etc.) via unified link handler
    if (pill.url) {
      const wsId = getOwningWorkspaceId();
      if (wsId) {
        await handleLink(pill.url, {
          workspaceId: WorkspaceId(wsId),
          event,
        });
      }
      return;
    }
    if (pill.type === 'spec') {
      openChatNote('spec', event);
    } else if (pill.type === 'file' && pill.path) {
      openChatFile(pill.path, event, pill.line);
    } else if (pill.type === 'diff' && pill.path) {
      // For diffs, open the file - the diff view would need to be triggered separately
      openChatFile(pill.path, event, pill.line);
    } else if (pill.type === 'note' && pill.noteId) {
      // noteId is actually the note title from the context string
      // Look up the actual note ID from the title
      const noteTitle = pill.noteId;
      const wsId = getOwningWorkspaceId() ?? '';
      const allNotes = selectAllNotes.select(appStore.state, wsId);
      const matchingNote = allNotes.find((n) => n.title === noteTitle) ?? null;
      if (matchingNote) {
        openChatNote(matchingNote.id, event);
      }
    } else if (pill.type === 'selection' && pill.path) {
      openChatFile(pill.path, event, pill.line);
    }
  }

  // Extract text content for display from contentBlocks
  function extractTextFromMessage(): string {
    if (message?.contentBlocks && Array.isArray(message.contentBlocks)) {
      return message.contentBlocks
        .filter((block: any) => block.type === 'text' && block.text)
        .map((block: any) => block.text)
        .join('');
    }
    return '';
  }

  // Extract image blocks from contentBlocks, substituting cached full blocks
  // for slim-truncated ones (§5.5) so a hydrated attachment renders/opens at
  // full resolution. Includes attachment-reference blocks (attachmentId, no
  // bytes — monorepo#3338); those resolve to workspace-file:// URLs below.
  const imageBlocks = $derived.by(() => {
    if (!message?.contentBlocks || !Array.isArray(message.contentBlocks)) {
      return [];
    }
    return mergeHydratedContent(
      message.contentBlocks,
      message?.id ?? messageId,
      $hydratedBlocks$,
    ).filter(
      (block: any) =>
        block.type === 'image' &&
        !(block.mimeType && !isSupportedImageMimeType(block.mimeType)) &&
        ((block.data && block.mimeType) || block.attachmentId || block.dataTruncated === true),
    );
  });

  // Resolved workspace-file:// URLs for attachment-reference image blocks,
  // keyed by attachmentId. Registry rows are immutable so each id resolves
  // once (module-level cache dedupes across messages); a failed resolve
  // leaves the key unset and the thumbnail renders a placeholder.
  let referenceImageUrls = $state<Record<string, string>>({});
  // Attachment ids whose resolved <img> failed to load in this instance: they
  // keep the placeholder here (no resolve/fail loop), while the evicted
  // module cache lets the next render elsewhere retry.
  let failedReferenceImages = $state<Record<string, true>>({});
  // A backend drop fails every thumbnail read closed (no retry window), so
  // once the window's backend reconnects, forget the failures and let the
  // resolve effect below fetch those attachments again.
  $effect(() =>
    onBackendReconnected(() => {
      if (Object.keys(failedReferenceImages).length === 0) return;
      failedReferenceImages = {};
    }),
  );
  $effect(() => {
    const wsId = getOwningWorkspaceId();
    if (!wsId) return;
    for (const block of imageBlocks) {
      const attachmentId = (block as ContentBlock).attachmentId;
      if (
        !attachmentId ||
        referenceImageUrls[attachmentId] !== undefined ||
        failedReferenceImages[attachmentId]
      ) {
        continue;
      }
      void resolveAttachmentImageUrl(wsId, attachmentId).then((url) => {
        if (url) referenceImageUrls = { ...referenceImageUrls, [attachmentId]: url };
        else failedReferenceImages = { ...failedReferenceImages, [attachmentId]: true };
      });
    }
  });

  /** Renderable src for an image block: inline data URL or resolved reference URL. */
  function imageBlockSrc(block: ContentBlock): string | null {
    if (block.attachmentId) {
      if (failedReferenceImages[block.attachmentId]) return null;
      return referenceImageUrls[block.attachmentId] ?? null;
    }
    if (block.data && block.mimeType)
      return `data:${canonicalImageMimeType(block.mimeType)};base64,${block.data}`;
    return null;
  }

  // A resolved reference thumbnail failed to load (the protocol handler
  // refused the read, e.g. its backend is disconnected): fall back to the
  // placeholder tile and evict the URL so the next render re-resolves.
  function handleReferenceImageError(block: ContentBlock, src: string) {
    const attachmentId = block.attachmentId;
    if (!attachmentId) return;
    logger.warn('Attachment thumbnail failed to load', { attachmentId, url: src });
    const wsId = getOwningWorkspaceId();
    if (wsId) evictAttachmentImageUrl(wsId, attachmentId);
    const { [attachmentId]: _dropped, ...rest } = referenceImageUrls;
    referenceImageUrls = rest;
    failedReferenceImages = { ...failedReferenceImages, [attachmentId]: true };
  }

  // Truncated attachment awaiting hydration before its lightbox opens.
  // Keeps the pre-click thumbnail block so the settle effect can still open
  // something if the block list shifts underneath the fetch.
  let pendingLightboxHydration = $state<{
    blockId: string;
    openerElement: HTMLButtonElement;
    index: number;
    thumbnailBlock: ContentBlock;
  } | null>(null);

  function isAttachmentHydrationLoading(blockId: string | undefined): boolean {
    return blockId
      ? isHydrationPending($hydratedBlocks$, message?.id ?? messageId, [blockId])
      : false;
  }

  // Open image in lightbox. A slim-truncated attachment (thumbnail-only data,
  // §5.5) first fetches the original via agent.getMessageBlock; the effect
  // below opens the lightbox once hydration settles. Attachment-reference
  // blocks open their resolved workspace-file:// URL directly (full bytes
  // served by the protocol handler — no hydration round-trip needed).
  function openImageLightbox(
    imageBlock: ContentBlock,
    openerElement: HTMLButtonElement,
    index: number = 0,
  ) {
    if (readOnly) return;
    if (imageBlock.attachmentId) {
      const url = referenceImageUrls[imageBlock.attachmentId];
      if (!url) return;
      lightboxImageUrl = url;
      lightboxImageName =
        imageBlock.fileName ||
        m.chat_chatMessage_attachedImage_fallback({ number: formatInteger(index + 1) });
      lightboxOpenerElement = openerElement;
      lightboxOpen = true;
      return;
    }
    const hydrationMessageId = message?.id ?? messageId;
    if (imageBlock.dataTruncated === true && agentId && hydrationMessageId && imageBlock.id) {
      if (pendingLightboxHydration?.blockId === imageBlock.id) return;
      pendingLightboxHydration = {
        blockId: imageBlock.id,
        openerElement,
        index,
        thumbnailBlock: imageBlock,
      };
      appStore.dispatch(messageBlockHydrationRequested(agentId, hydrationMessageId, imageBlock.id));
      return;
    }
    if (!isImageBlock(imageBlock) || !imageBlock.data) return;
    lightboxImageUrl = `data:${canonicalImageMimeType(imageBlock.mimeType)};base64,${imageBlock.data}`;
    lightboxImageName =
      imageBlock.fileName ||
      m.chat_chatMessage_attachedImage_fallback({ number: formatInteger(index + 1) });
    lightboxOpenerElement = openerElement;
    lightboxOpen = true;
  }

  // Once the pending block's fetch settles, open the lightbox with the merged
  // block: hydrated full data on success, the original thumbnail on failure
  // (graceful fallback — the merge leaves errored blocks untouched). The
  // block is looked up by id only — an index fallback could open a different
  // image if the block list shifted between click and settle. If the id is
  // gone (or the merged block is no longer a valid image), fall back to the
  // pre-click thumbnail so the click never silently no-ops.
  $effect(() => {
    const pending = pendingLightboxHydration;
    if (!pending) return;
    // Reactive trigger only: the throttled selector readable re-runs this
    // effect on each store cadence tick.
    const hydratedFromReadable = $hydratedBlocks$;
    // Decide on a FRESH store read, not the readable: its emit lags the
    // request dispatch by up to one cadence tick (throttledSelectorFrequency),
    // so on the click's own flush it still shows the pre-request map — no
    // `loading` entry — and this effect would open the thumbnail immediately.
    const hydrated = agentId
      ? selectHydratedBlocks.select(appStore.state, agentId)
      : hydratedFromReadable;
    const hydrationMessageId = message?.id ?? messageId;
    if (isHydrationPending(hydrated, hydrationMessageId, [pending.blockId])) return;
    const mergedContent = Array.isArray(message?.contentBlocks)
      ? mergeHydratedContent(message.contentBlocks, hydrationMessageId, hydrated)
      : [];
    const merged = mergedContent.find((b: any) => b.id === pending.blockId);
    const block = merged && isImageBlock(merged) ? merged : pending.thumbnailBlock;
    if (block === pending.thumbnailBlock || block.dataTruncated === true) {
      logger.warn(
        // i18n-ignore (diagnostic log line, not user-facing)
        'Attachment lightbox falling back to thumbnail: hydration did not yield a full image block',
        { agentId, messageId: hydrationMessageId, blockId: pending.blockId },
      );
    }
    pendingLightboxHydration = null;
    // Legacy slim images have no thumbnail to fall back to. Keep the tile
    // actionable for retry rather than opening an empty data URL on failure.
    if (!isImageBlock(block) || !block.data) return;
    lightboxImageUrl = `data:${canonicalImageMimeType(block.mimeType)};base64,${block.data}`;
    lightboxImageName =
      block.fileName ||
      m.chat_chatMessage_attachedImage_fallback({ number: formatInteger(pending.index + 1) });
    lightboxOpenerElement = pending.openerElement;
    lightboxOpen = true;
  });

  // Extract attachment-reference file blocks from contentBlocks (attachmentId,
  // no bytes; PROTOCOL §5.5). A file block without an attachmentId is served
  // as text by the daemon (`degrade_inline_file_blocks`) and never renders as a chip.
  const fileBlocks = $derived.by(() => {
    if (!message?.contentBlocks || !Array.isArray(message.contentBlocks)) {
      return [];
    }
    return mergeHydratedContent(
      message.contentBlocks,
      message?.id ?? messageId,
      $hydratedBlocks$,
    ).flatMap<ContentBlock & { fileName: string }>((block) => {
      if (isFileBlock(block)) return [block];
      if (block.type === 'image' && block.mimeType && !isSupportedImageMimeType(block.mimeType)) {
        return [
          {
            ...block,
            type: 'file' as const,
            fileName: block.fileName || imageAttachmentName(block.mimeType, 'image'),
          },
        ];
      }
      return [];
    });
  });

  let pendingFileHydration = $state<string | null>(null);

  function canHydrateFile(block: ContentBlock): boolean {
    return !!(block.dataTruncated && block.id && agentId && (message?.id ?? messageId));
  }

  function hydrateFileAttachment(block: ContentBlock) {
    const hydrationMessageId = message?.id ?? messageId;
    if (readOnly || !agentId || !hydrationMessageId || !block.id || !canHydrateFile(block)) return;
    pendingFileHydration = block.id;
    appStore.dispatch(messageBlockHydrationRequested(agentId, hydrationMessageId, block.id));
  }

  $effect(() => {
    const blockId = pendingFileHydration;
    if (!blockId) return;
    const hydratedFromReadable = $hydratedBlocks$;
    // Use fresh state on the click flush; the readable can still precede the request.
    const hydrated = agentId
      ? selectHydratedBlocks.select(appStore.state, agentId)
      : hydratedFromReadable;
    const hydrationMessageId = message?.id ?? messageId;
    if (isHydrationPending(hydrated, hydrationMessageId, [blockId])) return;
    pendingFileHydration = null;
    const block = mergeHydratedContent(
      message?.contentBlocks ?? [],
      hydrationMessageId,
      hydrated,
    ).find((candidate) => candidate.id === blockId);
    // Failed hydration stays actionable for retry; never download a truncated preview.
    if (!block?.data || block.dataTruncated || block.type !== 'image') return;
    const link = document.createElement('a');
    link.href = `data:application/octet-stream;base64,${block.data}`;
    link.download = block.fileName || imageAttachmentName(block.mimeType, 'image');
    link.click();
  });

  // Secondary text for a file chip: size and/or mime from the block's
  // metadata; empty string when neither is present.
  function fileChipSecondaryText(block: ContentBlock): string {
    const parts: string[] = [];
    if (typeof block.size === 'number') parts.push(formatFileSize(block.size));
    if (block.mimeType) parts.push(block.mimeType);
    return parts.join(' • '); // i18n-ignore (mime type + formatted size separator)
  }

  // Click on an attachment-reference chip: the workspace-navigation tab saga
  // resolves the registry row by attachmentId (file.getAttachmentInfo,
  // PROTOCOL §5.9) and opens the stored workspace-relative path in a file
  // tab. A missing file (deleted from disk out-of-band) or a failed lookup
  // surfaces a toast — never a crash.
  function openAttachmentReference(block: ContentBlock & { attachmentId?: string }) {
    if (readOnly) return;
    const wsId = getOwningWorkspaceId();
    if (!block.attachmentId || !wsId) return;
    appStore.dispatch(openWorkspaceAttachment(wsId, block.attachmentId, block.fileName ?? ''));
  }

  // Parse context and get clean text for user messages
  const parsedMessage = $derived.by(() => {
    const rawText =
      automatedWakePresentation?.bodyText ??
      (role === 'user' && message
        ? getPresentedUserMessageText(fullTextMessage ?? message, workspace?.ownerPrincipalId)
        : extractTextFromMessage());
    if (role === 'user') {
      const parsed = parseContextFromMessage(rawText);
      // Get metadata refs for URL lookup
      const metadataRefs = message?.metadata?.contextReferences;

      // Build a map of identifier -> ref for quick URL lookup
      const refsByIdentifier = new Map<string, any>();
      if (Array.isArray(metadataRefs)) {
        for (const ref of metadataRefs) {
          if (ref.identifier) {
            refsByIdentifier.set(ref.identifier, ref);
          }
        }
      }

      // Parse inline mentions first to collect which identifiers are in the text
      // (we'll skip adding metadata pills for these since they're already shown inline)
      const mentionSegments = parseInlineMentions(
        parsed.cleanText,
        refsByIdentifier,
        readPickedMentionTokens(message?.metadata),
      );
      // Evidence messages show their reference tokens as the composer's chips.
      const segments: MessageSegment[] =
        parsed.evidence || parsed.editedCaptures || isDockEvidenceMessage(message?.metadata)
          ? mentionSegments.flatMap((segment): MessageSegment[] =>
              segment.type === 'text' ? splitScreenTokens(segment.content) : [segment],
            )
          : mentionSegments;

      // Collect identifiers that appear as inline mentions in the text
      const inlineIdentifiers = new Set<string>();
      for (const seg of segments) {
        if (seg.type === 'mention' && seg.id) {
          inlineIdentifiers.add(seg.id);
        }
      }

      // Add context references from metadata ONLY if they're not already shown as inline mentions
      if (Array.isArray(metadataRefs) && metadataRefs.length > 0) {
        // Filter out refs that are already shown as inline mentions
        const nonDuplicateRefs = metadataRefs.filter(
          (ref) => !ref.identifier || !inlineIdentifiers.has(ref.identifier),
        );
        if (nonDuplicateRefs.length > 0) {
          const metadataPills = contextReferencesToPills(nonDuplicateRefs);
          parsed.pills = [...metadataPills, ...parsed.pills];
        }
      }

      return { ...parsed, segments };
    }
    return {
      pills: [],
      cleanText: rawText,
      evidence: false,
      editedCaptures: false,
      captureMetadata: null,
      segments: [{ type: 'text' as const, content: rawText }] as MessageSegment[],
    };
  });
  const automaticWakeSummary = $derived(
    parsedMessage.cleanText.replace(/\s+/g, ' ').trim() ||
      m.chat_eventSubscriptions_eventsHeading_label(),
  );

  // Evidence chips and attachment labels come from the message's own metadata.
  const evidenceMetadata = $derived(
    parsedMessage.captureMetadata ??
      (isDockEvidenceMessage(message?.metadata)
        ? (message?.metadata as unknown as Record<string, unknown>)
        : null),
  );
  const captureCards = $derived(
    parsedMessage.editedCaptures
      ? editedCaptureCards(parsedMessage.captureMetadata, message?.contentBlocks ?? [])
      : [],
  );
  const captureResourceIds = $derived(
    new Set(
      captureCards.flatMap((capture) => [
        ...(capture.primaryId ? [capture.primaryId] : []),
        ...(capture.frames ?? []).map((frame) => frame.attachment_id),
      ]),
    ),
  );
  const captureImageSources = $derived(
    Object.fromEntries(
      imageBlocks
        .filter((block) => block.attachmentId && captureResourceIds.has(block.attachmentId))
        .map((block) => [block.attachmentId!, imageBlockSrc(block)]),
    ),
  );
  const ordinaryImageBlocks = $derived(
    imageBlocks.filter(
      (block) => !block.attachmentId || !captureResourceIds.has(block.attachmentId),
    ),
  );
  const ordinaryFileBlocks = $derived(
    fileBlocks.filter(
      (block) => !block.attachmentId || !captureResourceIds.has(block.attachmentId),
    ),
  );
  function openCaptureImage(id: string, opener: HTMLButtonElement) {
    const index = imageBlocks.findIndex((block) => block.attachmentId === id);
    if (index >= 0) openImageLightbox(imageBlocks[index], opener, index);
  }
  const evidenceMarks = $derived(dockEvidenceMarks(evidenceMetadata));
  const toolLabels: Record<string, string> = {
    pick: m.dock_composer_pick_label(),
    box: m.dock_composer_box_label(),
    pen: m.dock_composer_pen_label(),
    arrow: m.annotation_arrow_label(),
  };
  function screenRefLabel(segment: { kind: 'mark' | 'clip-start' | 'clip-end'; n: number }) {
    const n = formatInteger(segment.n);
    if (segment.kind === 'clip-start') return m.dock_composer_recordingStart_chip({ n });
    if (segment.kind === 'clip-end') return m.dock_composer_recordingEnd_chip({ n });
    const mark = evidenceMarks.get(segment.n);
    return m.chat_screenReference_ariaLabel({
      number: n,
      label: mark?.name || (mark?.tool ? (toolLabels[mark.tool] ?? '') : ''),
    });
  }
  /** A sent recording reads 'Recording n', not its file name. */
  function fileChipName(block: ContentBlock): string {
    const n =
      (parsedMessage.evidence || evidenceMetadata) && block.attachmentId
        ? dockEvidenceRecordingNumbers(evidenceMetadata, fileBlocks).get(block.attachmentId)
        : undefined;
    return n ? m.dock_composer_recordingStart_chip({ n: formatInteger(n) }) : `${block.fileName}`;
  }

  // Single-message bound (§5.5): a message that alone was over the page
  // budget arrives with text previews (`textTruncated`) and omitted-block
  // stubs (`bodyOmitted`). Loaded blocks are merged back in; unloaded stubs
  // are hidden until "Show full message" loads them.
  const hydrationMessageKey = $derived(message?.id ?? messageId);
  const mergedContent = $derived(
    mergeHydratedContent(message?.contentBlocks || [], hydrationMessageKey, $hydratedBlocks$),
  );
  // Offered only once the message is complete: while it streams, the live
  // preview keeps growing and a loaded copy would go stale. In collapsed
  // condensed mode, skip omitted tool/thinking work blocks until the user
  // expands the work disclosure so "Show full message" only fetches visible
  // answer content.
  const cutBlockIds = $derived(
    isStreaming || message?.isStreaming === true
      ? []
      : cutMessageBlockIds(message?.contentBlocks || [], hydrationMessageKey, $hydratedBlocks$, {
          skipCollapsedWork: Boolean(
            role === 'assistant' && responseActivity?.enabled && !responseActivity.expanded,
          ),
          reasoningAsText: Boolean(responseActivity?.reasoningAsText),
        }),
  );
  const fullMessageLoading = $derived(
    isHydrationPending($hydratedBlocks$, hydrationMessageKey, cutBlockIds),
  );
  const fullMessageFailed = $derived(
    !!hydrationMessageKey &&
      cutBlockIds.some(
        (blockId) =>
          $hydratedBlocks$?.[hydratedBlockKey(hydrationMessageKey, blockId)]?.status === 'error',
      ),
  );
  // The user-message text view reads the merged blocks once any are loaded.
  const fullTextMessage = $derived(
    message && mergedContent !== message.contentBlocks
      ? { ...message, contentBlocks: mergedContent }
      : undefined,
  );
  function showFullMessage() {
    if (!agentId || !hydrationMessageKey) return;
    for (const blockId of cutBlockIds) {
      appStore.dispatch(messageBlockHydrationRequested(agentId, hydrationMessageKey, blockId));
    }
  }

  // Get combined content for StreamingMessageContent - use $derived for reactivity
  const combinedContent = $derived(
    hideFailureEcho(withoutOmittedStubs(mergedContent), failureEchoText),
  );

  // Agent Q&A wizard-only rendering: question-only turns render no bubble.
  const questionOnlyTurn = $derived(role === 'assistant' && isQuestionOnlyContent(combinedContent));

  // Get plain text from message for copying/editing
  function getMessageText(): string {
    if (message?.contentBlocks && Array.isArray(message.contentBlocks)) {
      return message.contentBlocks
        .filter((block) => block.type === 'text' && block.text)
        .map((block) => block.text)
        .join('');
    }
    return '';
  }

  // Safely stringify a value, handling circular references and errors
  function safeStringify(value: any, indent: number = 2): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, indent);
    } catch {
      return String(value);
    }
  }

  // Get full message text including tool calls for clipboard copy
  function getFullMessageText(): string {
    const parts: string[] = [];
    // Track tool IDs we've already processed from contentBlocks to avoid duplication
    const processedToolIds = new Set<string>();

    // Extract text and tool blocks from contentBlocks
    if (role === 'user' && message) {
      const presentedText = getPresentedUserMessageText(message, workspace?.ownerPrincipalId);
      if (presentedText.trim()) parts.push(presentedText);
    }
    if (message?.contentBlocks && Array.isArray(message.contentBlocks)) {
      for (const block of message.contentBlocks) {
        if (block.type === 'text') {
          if (role === 'user') continue;
          const text = (block as any).text || (block as any).content || '';
          if (text.trim()) {
            parts.push(text);
          }
        } else if (block.type === 'tool_use') {
          const name = (block as any).name || (block as any).toolName || 'unknown';
          const input = (block as any).input || {};
          parts.push(`🔧 Tool: ${name}\nInput:\n${safeStringify(input)}`);
          // Track the tool ID to avoid duplication from toolCalls array
          const toolId = (block as any).id || (block as any).toolCallId;
          if (toolId) processedToolIds.add(toolId);
        } else if (block.type === 'tool_result') {
          const isError = (block as any).is_error || (block as any).isError || false;
          const content =
            (block as any).content || (block as any).output || (block as any).text || '';
          // i18n-ignore (plain-text clipboard transcript serialization)
          const prefix = isError ? '❌ Tool Error' : '✅ Tool Result';
          parts.push(`${prefix}:\n${safeStringify(content)}`);
          // Track the tool_use_id to avoid duplication from toolResults array
          const toolUseId = (block as any).tool_use_id || (block as any).toolCallId;
          if (toolUseId) processedToolIds.add(toolUseId);
        } else if (block.type === 'thinking' && (block as any).text) {
          parts.push(`💭 Thinking:\n${(block as any).text}`);
        }
      }
    }

    // Include tool calls from the toolCalls array (skip if already in contentBlocks)
    if (message?.toolCalls && Array.isArray(message.toolCalls)) {
      for (const toolCall of message.toolCalls) {
        // Skip if we already processed this tool from contentBlocks
        if (toolCall.id && processedToolIds.has(toolCall.id)) continue;
        const name = toolCall.name || (toolCall as any).toolName || 'unknown';
        const args =
          toolCall.arguments || (toolCall as any).input || (toolCall as any).parameters || {};
        let output = `🔧 Tool: ${name}\nInput:\n${safeStringify(args)}`;
        if (toolCall.error) {
          output += `\n❌ Error: ${typeof toolCall.error === 'string' ? toolCall.error : safeStringify(toolCall.error)}`;
        } else if (toolCall.result !== undefined) {
          output += `\n✅ Result:\n${safeStringify(toolCall.result)}`;
        }
        parts.push(output);
      }
    }

    // Include tool results from the toolResults array (skip if already in contentBlocks)
    if (message?.toolResults && Array.isArray(message.toolResults)) {
      for (const result of message.toolResults) {
        // Skip if we already processed this result from contentBlocks
        if (result.toolCallId && processedToolIds.has(result.toolCallId)) continue;
        const isError = result.isError || false;
        const content = result.content || '';
        // i18n-ignore (plain-text clipboard transcript serialization)
        const prefix = isError ? '❌ Tool Error' : '✅ Tool Result';
        parts.push(`${prefix}:\n${safeStringify(content)}`);
      }
    }

    return parts.join('\n\n');
  }

  // Copy on an agent reply takes only the text it shows as the answer, read from the
  // same content and reasoning choice as StreamingMessageContent; the full transcript
  // is the fallback.
  async function handleCopy() {
    const reasoningAsText = responseActivity?.enabled
      ? (responseActivity.reasoningAsText ?? false)
      : selectAgentRendersReasoningAsText.select(appStore.state, agentId ?? '');
    const text =
      (role === 'assistant' && replyCopyText(combinedContent, { reasoningAsText })) ||
      getFullMessageText();
    await navigator.clipboard.writeText(text);
    onCopy?.();
  }

  // Handle edit mode
  function handleStartEdit() {
    // Presentation-only delivery notes stay out of edit/retry text while the
    // canonical stored content remains unchanged.
    const rawText = message
      ? getPresentedUserMessageText(message, workspace?.ownerPrincipalId)
      : getMessageText();
    const evidenceMessage = isDockEvidenceMessage(message?.metadata);
    const parsed = parseStoredMessage(rawText, {
      trustedEvidence: evidenceMessage,
      metadata: message?.metadata,
      blocks: message?.contentBlocks ?? [],
    });
    editValue = parsed.userMessage;
    // Evidence screenshots are 'Image n' in image order, recordings 'Recording n'.
    let imageNumber = 0;
    const imageLabel = () =>
      m.chat_screenEvidence_image_label({ n: formatInteger((imageNumber += 1)) });
    const recordingNumbers =
      evidenceMessage ||
      parsed.contextItems.some((item) => item.metadata?.kind === 'dock_screen_evidence')
        ? dockEvidenceRecordingNumbers(
            evidenceMetadata,
            (message?.contentBlocks ?? []).filter(isFileBlock),
          )
        : new Map<string, number>();

    // Start with parsed context items (from text patterns)
    const contextItemsForEdit: ContextItem[] = parsed.contextItems.map((item) =>
      item.metadata?.kind === 'spec' ? { ...item, label: getSpecLabel() } : item,
    );

    // Extract image blocks from contentBlocks and add as context items
    if (message?.contentBlocks && Array.isArray(message.contentBlocks)) {
      message.contentBlocks.forEach((block: any, index: number) => {
        if (block.type === 'image' && block.attachmentId) {
          // Attachment-reference image block (monorepo#3338): restore as a
          // placed image item (UUID + mime marker, no bytes) so the edit
          // re-sends the same reference without re-uploading.
          contextItemsForEdit.push({
            id: `image-attachment-${block.attachmentId}`,
            type: 'file',
            label: imageLabel(),
            description: block.mimeType || 'image',
            attachmentId: block.attachmentId,
            // `imageMimeType` doubles as the image marker downstream; a
            // reference persisted without a mime keeps the neutral 'image'
            // marker rather than fabricating one — the wire mimeType is
            // optional on the reference arm and is omitted at re-send.
            imageMimeType: block.mimeType || 'image',
          });
        } else if (block.type === 'image' && block.data && block.mimeType) {
          contextItemsForEdit.push({
            id: `image-${message.id}-${index}`,
            type: 'file',
            label: imageLabel(),
            description: block.mimeType,
            imageData: block.data,
            imageMimeType: block.mimeType,
          });
        } else if (isFileBlock(block)) {
          // Attachment-reference block: restore as a placed-attachment item
          // (UUID + metadata only) so the re-send builds the same reference.
          contextItemsForEdit.push({
            id: `attachment-${block.attachmentId}`,
            type: 'file',
            label: recordingNumbers.has(block.attachmentId)
              ? m.dock_composer_recordingStart_chip({
                  n: formatInteger(recordingNumbers.get(block.attachmentId)!),
                })
              : block.fileName,
            metadata: { fileName: block.fileName },
            description: block.mimeType || m.chat_shared_file_fallback(),
            attachmentId: block.attachmentId,
            attachmentMimeType: block.mimeType,
            attachmentSize: block.size,
          });
        }
      });
    }

    editContextItems = contextItemsForEdit;
    originalEditContextItems = structuredClone(contextItemsForEdit);
    editSelectedModel = editModel;
    isEditing = true;
    onEditStateChange?.(true);
  }

  function handleCancelEdit() {
    isEditing = false;
    onEditStateChange?.(false);
    editValue = '';
    editContextItems = [];
    originalEditContextItems = [];
    editSelectedModel = undefined;
  }

  onDestroy(() => {
    if (isEditing) onEditStateChange?.(false);
  });

  // Editing regenerates from this message onward — a destructive daemon-side
  // truncation (agent.editAndRegenerate, PROTOCOL §5.5) — so gate the dispatch
  // behind an explicit confirmation; cancel keeps edit mode + draft intact.
  // Confirm sends the edited text + selected model plus the attachment blocks
  // rebuilt from the edit strip's context items (image blocks and
  // attachment-reference file blocks — §5.5 accepts both on
  // agent.editAndRegenerate), so attachments survive edit/regenerate; then
  // handleCancelEdit exits edit mode.
  function handleConfirmEditSubmit() {
    showEditConfirm = false;
    const content = restoreDockEvidenceForEdit(
      originalEditContextItems,
      editContextItems,
      editValue,
    );
    if (content === null) {
      // Keep both text and remaining media available for correction. The user
      // can remove the evidence context explicitly; never invent new joins.
      notify.error(m.agent_editRegenerate_failed_error());
      return;
    }
    // An attachmentId item marked as an image (imageMimeType) re-sends as an
    // image-reference block (monorepo#3338); inline imageData items re-send
    // inline (the edit saga places them and swaps to references).
    const imageBlocks: ImageBlock[] = editContextItems
      .filter((item) => (item.imageData || item.attachmentId) && item.imageMimeType)
      .map((item) =>
        item.attachmentId
          ? {
              type: 'image' as const,
              attachmentId: item.attachmentId,
              // The neutral 'image' marker (reference restored without a
              // mime) stays off the wire — mimeType is optional on the
              // reference arm.
              ...(item.imageMimeType!.includes('/') ? { mimeType: item.imageMimeType! } : {}),
            }
          : {
              type: 'image' as const,
              data: item.imageData!,
              mimeType: item.imageMimeType!,
              ...(item.placementFileName ? { placementFileName: item.placementFileName } : {}),
            },
      );
    const fileBlocks: FileBlock[] = editContextItems
      .filter((item) => item.attachmentId && !item.imageMimeType)
      .map((item) => ({
        type: 'file' as const,
        attachmentId: item.attachmentId!,
        // A recording shows 'Recording n' but is re-sent under its stored file name.
        fileName: typeof item.metadata?.fileName === 'string' ? item.metadata.fileName : item.label,
        ...(item.attachmentMimeType ? { mimeType: item.attachmentMimeType } : {}),
        ...(item.attachmentSize !== undefined ? { size: item.attachmentSize } : {}),
      }));
    const blocks =
      imageBlocks.length > 0 || fileBlocks.length > 0
        ? {
            ...(imageBlocks.length > 0 ? { imageBlocks } : {}),
            ...(fileBlocks.length > 0 ? { fileBlocks } : {}),
          }
        : undefined;
    onEditSubmit?.(content, editSelectedModel ?? undefined, blocks);
    handleCancelEdit();
  }

  // Register element reference
  $effect(() => {
    if (messageElement && onRegisterRef) {
      onRegisterRef(messageElement);
    }
  });

  // Format duration in seconds with one decimal place
  function formatDuration(ms?: number): string {
    if (!ms) return '';
    return (ms / 1000).toFixed(1) + 's';
  }

  // Format token count with k suffix for thousands
  function formatTokenCount(count?: number): string {
    if (!count) return '';
    if (count >= 1000) {
      return (count / 1000).toFixed(1) + 'k';
    }
    return count.toString();
  }

  // Get metadata display info for assistant messages
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const metadataInfo = $derived.by(() => {
    if (role !== 'assistant' || !message?.metadata) {
      return null;
    }

    const metadata = message.metadata;
    const parts: string[] = [];

    // Add duration
    if (metadata.duration_ms) {
      parts.push(formatDuration(metadata.duration_ms));
    }

    // Add model name
    if (metadata.model) {
      parts.push(metadata.model);
    }

    // Add token count (total tokens if available, otherwise completion tokens)
    const tokenCount = metadata.usage?.totalTokens || metadata.usage?.completionTokens;
    if (tokenCount) {
      parts.push(formatTokenCount(tokenCount) + ' tokens');
    }

    return parts.length > 0 ? parts : null;
  });
</script>

{#snippet fullMessageAction()}
  <!-- Single-message bound (§5.5): load the cut text and omitted blocks. -->
  <div class="mt-2 flex flex-wrap items-center gap-2" data-testid="chat-message-full-message">
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="chat-message-show-full-message"
      disabled={fullMessageLoading || !agentId}
      onclick={showFullMessage}
    >
      {fullMessageLoading
        ? m.chat_chatMessage_loadingFullMessage_label()
        : m.chat_chatMessage_showFullMessage_button()}
    </Button>
    {#if fullMessageFailed && !fullMessageLoading}
      <span class="type-caption text-danger" role="status">
        {m.chat_chatMessage_fullMessageFailed_label()}
      </span>
    {/if}
  </div>
{/snippet}

{#if !message}
  <!-- Guard against null message prop -->
  <div class="type-caption p-2 text-subtle">{m.chat_chatMessage_loading_label()}</div>
{:else if modelChangeNotice}
  <!-- Daemon-persisted model-change notice row - centered inline divider -->
  <ModelChangeNotice
    workspaceId={getOwningWorkspaceId()}
    notice={modelChangeNotice}
    fallbackText={extractAllContent(message) || undefined}
  />
{:else if effortChangeNotice}
  <EffortChangeNotice
    notice={effortChangeNotice}
    fallbackText={extractAllContent(message) || undefined}
  />
{:else if questionsDismissedNotice}
  <QuestionsDismissedNotice title={extractAllContent(message) || undefined} />
{:else if secretRequestNotice}
  <SecretRequestNotice notice={secretRequestNotice} />
{:else if goalNotice}
  <!-- Daemon-persisted conversation goal notice row - centered inline divider -->
  <GoalNotice
    notice={goalNotice}
    fallbackText={extractAllContent(message) || undefined}
    workspaceId={getOwningWorkspaceId()}
    {agentId}
  />
{:else if autoUnarchivedNotice}
  <!-- Daemon-persisted auto-unarchive notice row - centered inline divider -->
  <AutoUnarchivedNotice title={extractAllContent(message) || undefined} />
{:else if providerRehomedNotice}
  <!-- Daemon-persisted provider re-home notice row - centered inline divider -->
  <ProviderRehomedNotice
    workspaceId={getOwningWorkspaceId()}
    notice={providerRehomedNotice}
    fallbackText={extractAllContent(message) || undefined}
  />
{:else if providerFailoverNotice}
  <!-- Daemon-persisted quota failover notice row - centered inline divider -->
  <ProviderFailoverNotice
    workspaceId={getOwningWorkspaceId()}
    notice={providerFailoverNotice}
    fallbackText={extractAllContent(message) || undefined}
  />
{:else if browserErrorPort !== null && message}
  <div data-message-id={ownsMessageIdentity ? message.id : undefined}>
    <BrowserErrorNotice port={browserErrorPort} text={extractAllContent(message)} />
  </div>
{:else if questionOnlyTurn && !shouldShowStoppedIndicator && !finishReasonNoticeLabel}
  <!-- Agent Q&A is wizard-only: question-only turns render no bubble -->{:else}
  <div
    bind:this={messageElement}
    class="{role === 'user' && !condensedAutomatic
      ? 'user-message'
      : 'relative assistant-message'} group group/message transition-transform duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
    data-message-id={ownsMessageIdentity ? message?.id : undefined}
    data-message-role={ownsMessageIdentity ? (condensedAutomatic ? 'event' : role) : undefined}
    inert={readOnly}
  >
    {#if role === 'user'}
      {#if isEditing}
        <!-- Edit mode - use SimpleRichInput for rich editing experience -->
        <div class="rounded-xs" transition:safeDisclosureTransition={{ tier: 'moderate' }}>
          <SimpleRichInput
            bind:value={editValue}
            bind:contextItems={editContextItems}
            {workspace}
            autoFocus
            editMode={true}
            selectedModel={editSelectedModel}
            onmodelChange={(model) => (editSelectedModel = model)}
            placeholder={m.chat_chatMessage_edit_placeholder()}
            onsubmit={() => (showEditConfirm = true)}
            oncancel={handleCancelEdit}
          />
        </div>
      {:else}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          data-testid="user-message-surface"
          data-conversation-role={condensedAutomatic ? 'event' : 'user'}
          data-automated-wake-card={hasWakeDisclosure ? '' : undefined}
          data-external-spacing-owner={automatedWakePresentation && !suppressAutomatedWakeTopSpacing
            ? 'automated-wake-card'
            : undefined}
          class="{agentAttribution
            ? `relative ${SUBSCRIPTION_CARD_CONTAINMENT_CLASS} ${subtleAutomatic ? '' : SUBSCRIPTION_CARD_SURFACE_CLASS}`
            : automatedWakePresentation
              ? `relative ${suppressAutomatedWakeTopSpacing || subtleAutomatic ? 'mt-0' : SUBSCRIPTION_IN_THREAD_CARD_SPACING_CLASS} ${SUBSCRIPTION_CARD_CONTAINMENT_CLASS} ${subtleAutomatic ? '' : SUBSCRIPTION_CARD_SURFACE_CLASS}`
              : genericAutomaticWake
                ? `relative ${SUBSCRIPTION_CARD_CONTAINMENT_CLASS}`
                : condensedAutomatic
                  ? 'relative min-w-0 px-2 py-1 text-muted-foreground'
                  : parsedMessage.editedCaptures
                    ? 'relative overflow-hidden rounded-(--radius-large) border border-border bg-surface-2 shadow-none p-2 text-card-foreground'
                    : requestLayout
                      ? REQUEST_USER_MESSAGE_SURFACE_CLASS
                      : USER_MESSAGE_SURFACE_CLASS} {onEditSubmit &&
          !agentAttribution &&
          !automatedWakePresentation
            ? 'cursor-pointer'
            : 'cursor-default'}"
          ondblclick={() =>
            onEditSubmit && !agentAttribution && !automatedWakePresentation && handleStartEdit()}
        >
          <!-- Actions -->
          {#if (!agentAttribution && !hasWakeDisclosure) || isAgentMessageExpanded || (hasWakeDisclosure && isAutomatedWakeExpanded && queueInfo)}
            <MessageActions
              role="user"
              onCopy={handleCopy}
              requestId={backendSessionId ?? undefined}
              {onScrollToPrevious}
              {previousMessageLoading}
              timestamp={message.timestamp}
              createdAt={messageCreatedAt}
              {queueInfo}
              class="absolute right-1 z-10 {agentAttribution || hasWakeDisclosure
                ? 'bottom-1'
                : 'top-1'}"
            />
          {/if}

          <!-- Sender attribution header for agent-to-agent messages -->
          {#if (agentAttribution || hasWakeDisclosure) && !bodyOnly}
            <div
              data-chat-search-disclosure-id={AUTOMATIC_DISCLOSURE_ID}
              data-chat-search-expanded={agentAttribution
                ? isAgentMessageExpanded
                : isAutomatedWakeExpanded}
              use:searchDisclosureEvents={{
                onExpand: expandAutomaticForSearch,
                onRestore: restoreAutomaticAfterSearch,
              }}
            >
              {#if agentAttribution}
                <AgentMessageAttributionHeader
                  attribution={agentAttribution}
                  expanded={isAgentMessageExpanded}
                  controlsId={agentMessageBodyId}
                  subtle={subtleAutomatic}
                  {readOnly}
                  conversationWorkspaceId={getOwningWorkspaceId()}
                  ontoggle={() => {
                    automaticExpansionOwnedBySearch = false;
                    isAgentMessageExpanded = !isAgentMessageExpanded;
                  }}
                />
              {:else if automatedWakePresentation}
                <AutomatedWakeCardHeader
                  presentation={automatedWakePresentation}
                  expanded={isAutomatedWakeExpanded}
                  controlsId={automatedWakeBodyId}
                  subtle={subtleAutomatic}
                  plain={requestLayout}
                  resultStatus={condensedHost}
                  timestamp={requestLayout ? String(message.timestamp) : undefined}
                  {workspace}
                  ontoggle={() => {
                    automaticExpansionOwnedBySearch = false;
                    isAutomatedWakeExpanded = !isAutomatedWakeExpanded;
                  }}
                />
              {:else}
                <Button
                  type="button"
                  variant="plain"
                  truncateLabel={false}
                  labelClass="type-caption flex min-w-0 items-center gap-2"
                  class="{WAKE_INLINE_DISCLOSURE_ROW_CLASS} h-auto! justify-start! text-left"
                  aria-label={automaticWakeSummary}
                  aria-expanded={isAutomatedWakeExpanded}
                  aria-controls={automatedWakeBodyId}
                  data-testid="automated-wake-toggle"
                  onclick={() => {
                    automaticExpansionOwnedBySearch = false;
                    isAutomatedWakeExpanded = !isAutomatedWakeExpanded;
                  }}
                >
                  <span class={SUBSCRIPTION_LEADING_COLUMN_CLASS} aria-hidden="true">
                    <Fa icon={faBell} size={14} class="size-3.5! shrink-0" />
                  </span>
                  <span
                    class="min-w-0 truncate font-medium"
                    use:truncatedTitle={automaticWakeSummary}>{automaticWakeSummary}</span
                  >
                </Button>
              {/if}
            </div>
          {:else if bodyOnly && agentAttribution && (agentAttribution.kind === 'lineage' || agentAttribution.kind === 'chief')}
            <AgentMessageAttributionHeader
              attribution={agentAttribution}
              expanded={true}
              controlsId={agentMessageBodyId}
              subtle={subtleAutomatic}
              {readOnly}
              conversationWorkspaceId={getOwningWorkspaceId()}
              showToggle={false}
              crossWorkspaceOnly
              ontoggle={() => {}}
              class="mb-1 px-0! hover:bg-transparent! focus-within:bg-transparent!"
            />
          {:else if condensedAutomatic && !bodyOnly}
            <div class="type-body text-muted-foreground">
              {m.chat_eventSubscriptions_eventsHeading_label()}
            </div>
          {/if}

          {#if requestSender && !isSticky}
            <div
              class="type-caption mb-1 flex min-w-0 items-center gap-1.5 text-subtle"
              data-testid="request-agent-sender"
            >
              <span class="shrink-0" aria-hidden="true"
                ><UpdateSourceAvatar agentId={requestSender.fromAgentId} /></span
              >
              {#if requestSender.kind === 'chief' && !requestSender.sourceUrl}
                <span class="truncate" use:truncatedTitle={requestSenderName}
                  >{requestSenderName}</span
                >
              {:else}
                <Button
                  type="button"
                  variant="plain"
                  class="type-caption h-auto! min-w-0 cursor-pointer rounded p-0 text-subtle hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  title={m.chat_msgAttribution_openAgent_title({ name: requestSenderName ?? '' })}
                  onclick={(event) => {
                    const wsId = getOwningWorkspaceId();
                    void openMessageSender(
                      event,
                      requestSender,
                      wsId ? WorkspaceId(wsId) : undefined,
                    );
                  }}
                  ondblclick={(event) => event.stopPropagation()}
                  data-testid="request-agent-sender-link"
                >
                  <span class="truncate">{requestSenderName}</span>
                </Button>
              {/if}
            </div>
          {/if}

          <!-- Human author identity in multi-member workspaces, and the
               historical member or guest sender chip on preamble-carrying rows -->
          {#if humanAuthor && !isSticky}
            <div
              class="type-caption mb-1 flex min-w-0 items-center gap-1.5 text-subtle"
              data-testid="user-message-author"
              data-principal-id={humanAuthor.principalId}
              data-sender-role={collaboratorSender?.role === 'member'
                ? 'member'
                : collaboratorSender
                  ? 'collaborator'
                  : undefined}
              aria-label={collaboratorSender?.role === 'guest'
                ? m.chat_chatMessage_collaboratorAuthor_ariaLabel({
                    name: humanAuthorLabel ?? m.chat_chatMessage_authorUnknown_label(),
                  })
                : humanAuthorRoleLabel
                  ? m.workspace_share_member_identityRole_label({
                      handle: humanAuthorLabel ?? m.chat_chatMessage_authorUnknown_label(),
                      role: humanAuthorRoleLabel,
                    })
                  : m.chat_chatMessage_author_ariaLabel({
                      name: humanAuthorLabel ?? m.chat_chatMessage_authorUnknown_label(),
                    })}
            >
              <Tooltip content={getMessageAuthorTooltip(humanAuthor)} class="shrink-0">
                <span
                  role="img"
                  aria-label={humanAuthorLabel ?? m.chat_chatMessage_authorUnknown_label()}
                >
                  <PrincipalAvatar
                    avatarUrl={humanAuthor.avatarUrl}
                    label={humanAuthor.displayName?.trim() || humanAuthor.login?.trim() || ''}
                    size={16}
                    class="font-medium leading-none text-muted-foreground"
                    referrerpolicy="no-referrer"
                    testid="user-message-author-avatar"
                  />
                </span>
              </Tooltip>
              <span class="truncate" data-testid="user-message-author-name"
                >{humanAuthorLabel ?? m.chat_chatMessage_authorUnknown_label()}</span
              >
              {#if humanAuthorRoleLabel}
                <span aria-hidden="true" class="shrink-0">·</span>
                <span class="shrink-0" data-testid="user-message-author-role"
                  >{humanAuthorRoleLabel}</span
                >
              {/if}
            </div>
          {/if}

          {#if bodyOnly || ((!agentAttribution || isAgentMessageExpanded) && (!hasWakeDisclosure || isAutomatedWakeExpanded))}
            <div
              id={agentAttribution
                ? agentMessageBodyId
                : hasWakeDisclosure
                  ? automatedWakeBodyId
                  : undefined}
              class={bodyOnly && (agentAttribution || hasWakeDisclosure)
                ? 'w-full min-w-0 max-w-full overflow-hidden'
                : agentAttribution || hasWakeDisclosure
                  ? `w-full min-w-0 max-w-full overflow-hidden ${requestLayout && subtleAutomatic ? 'px-3 py-2' : `${genericAutomaticWake ? '' : 'border-t border-border'} ${hasWakeDisclosure ? SUBSCRIPTION_WAKE_BODY_PADDING_CLASS : 'px-3 py-2'}`}`
                  : 'contents'}
              data-testid={agentAttribution
                ? 'agent-message-expanded-body'
                : hasWakeDisclosure
                  ? 'automated-wake-details'
                  : undefined}
              transition:safeSubscriptionSlide
            >
              {#snippet messageImagePreviews()}
                {#if captureCards.length && !isSticky}
                  <div class="mb-3 flex min-w-0 flex-wrap gap-2" data-message-attachments>
                    {#each captureCards as capture (capture.id)}
                      <EditedCaptureCard
                        compact
                        {capture}
                        workspaceId={getOwningWorkspaceId()}
                        {readOnly}
                        videoMimeType={fileBlocks.find(
                          (block) => block.attachmentId === capture.primaryId,
                        )?.mimeType === 'video/webm'
                          ? 'video/webm'
                          : 'video/mp4'}
                        images={captureImageSources}
                        imageFailures={failedReferenceImages}
                        onImage={openCaptureImage}
                        onImageError={(id, src) => {
                          const block = imageBlocks.find((block) => block.attachmentId === id);
                          if (block) handleReferenceImageError(block, src);
                        }}
                        onOpenFile={(id) => {
                          const block = fileBlocks.find((block) => block.attachmentId === id);
                          if (block) openAttachmentReference(block);
                        }}
                      />
                    {/each}
                  </div>
                {/if}
                <!-- Attached images -->
                {#if ordinaryImageBlocks.length > 0 && !isSticky}
                  <div
                    class="flex flex-wrap gap-1.5 {parsedMessage.editedCaptures ? 'mb-3' : 'mt-2'}"
                    data-message-attachments
                  >
                    {#each ordinaryImageBlocks as imageBlock, i (i)}
                      {@const src = imageBlockSrc(imageBlock)}
                      <Button
                        type="button"
                        variant="plain"
                        wrapContent={false}
                        class="relative group/image p-0 border-0 bg-transparent cursor-pointer overflow-hidden {parsedMessage.editedCaptures
                          ? 'w-24 h-16 rounded-lg'
                          : 'w-10 h-10 rounded'} shrink-0 {isAttachmentHydrationLoading(
                          imageBlock.id,
                        )
                          ? 'animate-pulse'
                          : ''}"
                        aria-busy={isAttachmentHydrationLoading(imageBlock.id)}
                        data-lightbox-opener
                        onclick={(e) => {
                          openImageLightbox(
                            imageBlock,
                            e.currentTarget as HTMLButtonElement,
                            imageBlocks.indexOf(imageBlock),
                          );
                        }}
                        onkeydown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.currentTarget.click();
                          }
                        }}
                        aria-label={m.chat_chatMessage_viewAttachedImage_ariaLabel({
                          number: formatInteger(i + 1),
                          total: formatInteger(imageBlocks.length),
                        })}
                      >
                        {#if src}
                          <img
                            {src}
                            alt={m.chat_chatMessage_attachedImage_alt({
                              number: formatInteger(i + 1),
                            })}
                            class="w-full h-full rounded border border-border object-cover hover:opacity-90 transition-opacity"
                            use:browserWorkspaceImage={{
                              source: src,
                              onError: () => handleReferenceImageError(imageBlock, src),
                            }}
                            onerror={() => {
                              // Web renderers read the bytes over the daemon instead.
                              if (!browserReadsWorkspaceImage(src))
                                handleReferenceImageError(imageBlock, src);
                            }}
                          />
                        {:else}
                          <!-- Reference still resolving, failed to load, or its
                         file is gone: neutral placeholder tile instead of a
                         broken img. -->
                          <div
                            class={requestLayout
                              ? 'flex w-full h-full items-center justify-center rounded border border-border bg-muted/50 text-muted-foreground'
                              : 'w-full h-full rounded border border-border bg-muted/50'}
                            data-testid="chat-message-image-placeholder"
                          >
                            {#if requestLayout}<Fa icon={faImage} size={14} />{/if}
                          </div>
                        {/if}
                      </Button>
                    {/each}
                  </div>
                {/if}
                <!-- Attached files: attachment-reference chips open the file in a
               tab (resolved by attachmentId). -->
                {#if ordinaryFileBlocks.length > 0 && !isSticky}
                  <div
                    class="flex flex-wrap gap-1.5 {parsedMessage.editedCaptures ? 'mb-3' : 'mt-2'}"
                    data-message-attachments
                  >
                    {#each ordinaryFileBlocks as fileBlock, i (i)}
                      {@const secondary = fileChipSecondaryText(fileBlock)}
                      <Button
                        type="button"
                        variant="plain"
                        data-testid="chat-message-file-chip"
                        class="type-caption flex cursor-pointer items-center gap-1.5 rounded border border-border bg-muted/50 px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        href={!fileBlock.attachmentId && fileBlock.data && !fileBlock.dataTruncated
                          ? `data:application/octet-stream;base64,${fileBlock.data}`
                          : undefined}
                        download={!fileBlock.attachmentId ? fileBlock.fileName : undefined}
                        disabled={isAttachmentHydrationLoading(fileBlock.id) ||
                          (pendingFileHydration !== null && canHydrateFile(fileBlock)) ||
                          (!fileBlock.attachmentId &&
                            !fileBlock.data &&
                            !canHydrateFile(fileBlock))}
                        onclick={() => {
                          if (fileBlock.attachmentId) openAttachmentReference(fileBlock);
                          else if (fileBlock.dataTruncated) hydrateFileAttachment(fileBlock);
                        }}
                        title={m.chat_chatMessage_openAttachment_title({
                          name: fileChipName(fileBlock),
                        })}
                      >
                        <Fa icon={faFile} class="w-3 h-3" />
                        <span class="truncate" style="max-width: 150px;"
                          >{fileChipName(fileBlock)}</span
                        >
                        {#if secondary}
                          <span class="shrink-0">{secondary}</span>
                        {/if}
                      </Button>
                    {/each}
                  </div>
                {/if}
              {/snippet}
              {#if parsedMessage.editedCaptures}{@render messageImagePreviews()}{/if}
              <div
                data-chat-commentable="user"
                class="type-body select-text text-pretty {(requestLayout || bodyOnly) &&
                subtleAutomatic
                  ? 'font-normal text-muted-foreground'
                  : agentAttribution || automatedWakePresentation
                    ? 'font-medium text-foreground'
                    : condensedAutomatic
                      ? 'font-normal text-muted-foreground'
                      : parsedMessage.editedCaptures
                        ? 'px-2 type-body font-normal text-card-foreground selection:bg-primary selection:text-primary-foreground'
                        : USER_MESSAGE_TEXT_CLASS} {agentAttribution
                  ? ''
                  : isSticky
                    ? 'line-clamp-2'
                    : automatedWakePresentation || condensedAutomatic
                      ? 'max-w-full [overflow-wrap:anywhere]'
                      : clampBody
                        ? 'transition-[max-height] duration-spring-moderate ease-spring-moderate motion-reduce:transition-none data-message-clamped:[mask-image:linear-gradient(to_bottom,#000_calc(100%-2lh),transparent)]'
                        : 'line-clamp-6'} {isSticky ||
                clampCollapsed ||
                (onEditSubmit && !agentAttribution && !automatedWakePresentation)
                  ? 'cursor-pointer'
                  : 'cursor-text'}"
                id={clampBody ? clampBodyId : undefined}
                use:messageClamp={{
                  enabled: clampBody,
                  expanded: clampExpanded,
                  onOverflowChange: (overflows) => (clampOverflows = overflows),
                }}
                data-expanded={agentAttribution
                  ? isAgentMessageExpanded
                  : hasWakeDisclosure
                    ? isAutomatedWakeExpanded
                    : undefined}
                onclick={(e) => {
                  if (isSticky && onStickyClick) {
                    e.preventDefault();
                    e.stopPropagation();
                    onStickyClick();
                    return;
                  }
                  // A clamped prompt opens first; selecting its text does not.
                  if (clampCollapsed) {
                    e.stopPropagation();
                    if (window.getSelection()?.isCollapsed !== false) clampExpanded = true;
                    return;
                  }
                  if (onEditSubmit && !agentAttribution && !automatedWakePresentation) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleStartEdit();
                  }
                }}
              >
                {#if automatedWakePresentation?.kind === 'script'}
                  <span class="whitespace-pre-wrap">{automatedWakePresentation.bodyText}</span>
                  {#if automatedWakePresentation.attribution.matchedLine !== undefined}
                    <p class="type-caption text-muted-foreground" data-chat-commentable="false">
                      {m.chat_scriptMonitor_untrusted_description()}
                    </p>
                    <pre class="whitespace-pre-wrap break-all font-mono">{automatedWakePresentation
                        .attribution.matchedLine}</pre>
                  {/if}
                {:else}
                  <!-- Context pills from metadata (e.g., PR references, Linear issues) -->
                  {#each parsedMessage.pills as pill, i (`${pill.type}-${pill.label}-${i}`)}
                    {@const isClickable = !!(
                      pill.path ||
                      pill.noteId ||
                      pill.url ||
                      pill.type === 'spec'
                    )}
                    <Button
                      type="button"
                      variant="plain"
                      class="type-caption mx-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-muted/60 px-1.5 py-1 align-middle font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
                      title={pill.content || pill.path || pill.noteId || undefined}
                      onclick={(e) => {
                        e.stopPropagation();
                        handlePillClick(pill, e);
                      }}
                      disabled={!isClickable}
                    >
                      <Fa icon={pill.icon} size="12" class="opacity-50" />
                      <span
                        class="truncate font-medium"
                        style="max-width: 180px;"
                        use:truncatedTitle={pill.label}>{pill.label}</span
                      >
                    </Button>
                  {/each}
                  <!-- Render text with inline @mentions as chips -->
                  {#each parsedMessage.segments as segment, i (i)}
                    {#if segment.type === 'text'}
                      {#if !automatedWakePresentation && (!agentAttribution || bodyOnly) && classifyMarkdownContent(segment.content, false) === 'static'}
                        <MarkdownViewer
                          content={segment.content}
                          className={parsedMessage.segments.length > 1
                            ? 'user-message-inline-markdown'
                            : ''}
                          workspaceId={getOwningWorkspaceId()}
                          allowFileMedia={false}
                          autoDetectMentions={false}
                          showSourceWhileLoading
                          renderRichFencesAsCode
                          chatImageThumbnails
                        />
                      {:else}
                        <span class="whitespace-pre-wrap"
                          >{#each splitTextByUrls(segment.content) as part, j (j)}{#if part.type === 'link'}<a
                                href={part.url}
                                class="cursor-pointer break-all underline underline-offset-2 hover:opacity-80"
                                onclick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const wsId = getOwningWorkspaceId();
                                  handleLink(part.url, {
                                    workspaceId: wsId ? WorkspaceId(wsId) : undefined,
                                    event: e,
                                  });
                                }}>{part.url}</a
                              >{:else}{part.content}{/if}{/each}</span
                        >
                      {/if}
                    {:else if segment.type === 'screen-ref'}
                      <!-- The composer's reference chip: a mark's number disc, or a
                       recording start/end pill. -->
                      <span
                        class="screen-reference-chip"
                        data-reference-kind={segment.kind === 'mark' ? undefined : segment.kind}
                        data-reference-number={segment.n}
                        role="img"
                        aria-label={screenRefLabel(segment)}
                        >{segment.kind === 'mark'
                          ? formatInteger(segment.n)
                          : screenRefLabel(segment)}</span
                      >
                    {:else if segment.type === 'mention'}
                      {@const isContextProvider = [
                        'linear',
                        'github',
                        'sentry',
                        'browser',
                      ].includes(segment.mentionType)}
                      {@const isClickable = !!(
                        segment.path ||
                        segment.noteId ||
                        segment.mentionType === 'spec' ||
                        segment.url
                      )}
                      <Button
                        type="button"
                        variant="plain"
                        class="type-caption mx-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-muted/60 px-1.5 py-1 align-middle font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
                        title={segment.description || segment.path || segment.noteId || undefined}
                        onclick={(e) => {
                          e.stopPropagation();
                          if (segment.url) {
                            const wsId = getOwningWorkspaceId();
                            if (wsId) {
                              handleLink(segment.url, {
                                workspaceId: WorkspaceId(wsId),
                                event: e,
                              });
                            }
                          } else if (segment.path && segment.mentionType === 'folder') {
                            revealChatFolder(segment.path);
                          } else if (segment.path) {
                            openChatFile(segment.path, e, segment.line);
                          } else if (segment.noteId) {
                            if (segment.mentionType === 'spec') {
                              openChatNote('spec', e);
                            } else {
                              openChatNote(segment.noteId, e);
                            }
                          }
                        }}
                        disabled={!isClickable}
                      >
                        {#if isContextProvider}
                          <ProviderIcon
                            provider={segment.mentionType as ContextProvider}
                            size={12}
                            class="shrink-0 opacity-30"
                          />
                        {:else}
                          <Fa icon={segment.icon} size="12" class="opacity-30" />
                        {/if}
                        {#if segment.identifier}
                          <span class="text-subtle shrink-0">{segment.identifier}</span>
                        {/if}
                        <span
                          class="truncate"
                          style="max-width: 180px;"
                          use:truncatedTitle={segment.label}>{segment.label}</span
                        >
                      </Button>
                    {/if}
                  {/each}
                {/if}
              </div>
              {#if clampBody && clampOverflows}
                <Button
                  type="button"
                  variant="plain"
                  class="type-body mt-1 h-auto! cursor-pointer rounded-xs p-0 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  aria-expanded={clampExpanded}
                  aria-controls={clampBodyId}
                  data-testid="message-clamp-toggle"
                  onclick={toggleClamp}
                  ondblclick={(event) => event.stopPropagation()}
                  >{clampExpanded
                    ? m.chat_chatMessage_showLess_label()
                    : m.chat_chatMessage_showMore_label()}</Button
                >
              {/if}
              {#if !parsedMessage.editedCaptures}{@render messageImagePreviews()}{/if}
              {#if cutBlockIds.length > 0}
                {@render fullMessageAction()}
              {/if}

              <!-- Send failure indicator for optimistic user messages -->
              {#if message?.error}
                <div
                  class="type-caption mt-2 flex items-center gap-2 font-medium text-danger"
                  title={message.error}
                >
                  <Fa icon={faCircleExclamation} class="size-2.5 mt-px" />
                  <span>{m.chat_chatMessage_failedToSend_label()}</span>
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    {:else if role === 'assistant'}
      <!-- Assistant Message -->
      <!-- Reserve action space for prose and inline visual controls, never empty or tool-only rows. -->
      <div
        class="type-body {responseActivity?.flushProse
          ? ''
          : 'has-[[data-assistant-prose]]:min-h-8'} has-[[data-inline-html]]:pb-8 text-pretty text-foreground"
      >
        <StreamingMessageContent
          content={combinedContent}
          messageTimestamp={message?.timestamp}
          {isStreaming}
          {proseInset}
          {hideToolCalls}
          workspaceId={getOwningWorkspaceId()}
          {agentId}
          messageId={message?.id ?? messageId}
          {isLastConversationMessage}
          metadata={message?.metadata}
          foldTurn={!requestLayout}
        />
        {#if cutBlockIds.length > 0}
          {@render fullMessageAction()}
        {/if}

        {#snippet stoppedIndicatorLeading()}
          {#if requestLayout}
            <span
              class="{CHAT_OPERATIONAL_ICON_CLASS} inline-flex items-center justify-center text-muted-foreground opacity-60"
              aria-hidden="true"
            >
              <span class="size-2 rounded-xs bg-current"></span>
            </span>
          {:else}
            <Fa icon={faSquare} class="{CHAT_OPERATIONAL_ICON_CLASS} text-subtle opacity-50" />
          {/if}
        {/snippet}
        {#snippet stoppedIndicatorSummary()}
          <span
            class={requestLayout
              ? 'type-body font-normal text-muted-foreground opacity-60'
              : 'font-medium text-subtle'}>{stoppedIndicatorLabel}</span
          >
        {/snippet}
        {#snippet finishReasonLeading()}
          <Fa
            icon={faCircleExclamation}
            class="{CHAT_OPERATIONAL_ICON_CLASS} text-subtle opacity-50"
          />
        {/snippet}
        {#snippet finishReasonSummary()}
          <!-- Stop reasons wrap: the reason is the part the reader needs. -->
          <span class="block whitespace-normal break-words font-medium text-subtle"
            >{finishReasonNoticeLabel}</span
          >
        {/snippet}

        <!-- Stopped indicator for interrupted messages -->
        {#if shouldShowStoppedIndicator}
          <ChatOperationalRow
            leading={stoppedIndicatorLeading}
            summary={stoppedIndicatorSummary}
            class={requestLayout
              ? `${REQUEST_OPERATIONAL_GUTTER_CLASS} mt-2 [[data-operational-stack-empty]+&]:mt-0`
              : TRAILING_STATUS_ROW_CLASS}
            testId="stopped-indicator"
          />
        {/if}

        <!-- Abnormal-finish notice (refusal / token limit / empty cancel, PROTOCOL §7.3) -->
        {#if finishReasonNoticeLabel}
          <ChatOperationalRow
            leading={finishReasonLeading}
            summary={finishReasonSummary}
            multiline
            class={requestLayout
              ? `${REQUEST_OPERATIONAL_GUTTER_CLASS} mt-2 [[data-operational-stack-empty]+&]:mt-0`
              : TRAILING_STATUS_ROW_CLASS}
            testId="finish-reason-notice"
          />
        {/if}

        <!-- Actions for assistant messages: overlay without shifting content on hover/focus -->
        {#if !isStreaming && !questionOnlyTurn}
          <MessageActions
            role="assistant"
            {onRegenerate}
            {onScrollToPrevious}
            {previousMessageLoading}
            {onFork}
            {onVote}
            onCopy={handleCopy}
            requestId={backendSessionId ?? undefined}
            timestamp={message.timestamp}
            createdAt={messageCreatedAt}
            class="absolute bottom-0 right-0 z-10"
          />
        {/if}
      </div>
    {:else if role === 'system'}
      <!-- System Message - attention-request notice or interruption banner -->
      {#if attentionNotice?.kind === 'discussion-request'}
        <DiscussionRequestNotice reason={attentionNotice.reason} />
      {:else if attentionNotice?.kind === 'blocker-report'}
        <BlockerReportNotice reason={attentionNotice.reason} />
      {:else if attentionNotice?.kind === 'turn-failure'}
        <TurnFailureNotice reason={attentionNotice.reason} />
      {:else}
        <InterruptionNotice message={extractAllContent(message)} compact={requestLayout} />
      {/if}
    {/if}
  </div>
{/if}

{#if showRulesInspector}
  <RulesInspector
    rules={sessionMetadata?.appliedRules}
    onClose={() => (showRulesInspector = false)}
  />
{/if}

<!-- Image Lightbox for sent message attachments -->
<ImageLightbox
  bind:open={lightboxOpen}
  imageUrl={lightboxImageUrl}
  imageName={lightboxImageName}
  openerElement={lightboxOpenerElement}
/>

<!-- Destructive-truncation confirmation before edit-and-regenerate -->
<EditRegenerateConfirmDialog
  open={showEditConfirm}
  onConfirm={handleConfirmEditSubmit}
  onCancel={() => (showEditConfirm = false)}
/>

<style>
  :global(.user-message-inline-markdown),
  :global(.user-message-inline-markdown > p) {
    display: inline;
  }

  /* A sent message's screen references: the composer's chip look. */
  .screen-reference-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    vertical-align: baseline;
    min-width: 18px;
    height: 18px;
    margin-inline: 1px;
    padding-inline: 2px;
    border-radius: var(--radius-full);
    background: var(--color-primary);
    color: var(--color-primary-foreground);
    font-size: var(--text-caption-size);
    line-height: 1;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .screen-reference-chip[data-reference-kind] {
    padding-inline: 6px;
  }
</style>
