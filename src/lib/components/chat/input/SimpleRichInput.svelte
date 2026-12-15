<script lang="ts">
  import {
    selectForceSendSteersAgent,
    selectSteerByDefaultAgent,
  } from '$features/agent-steer/agent-steer-selectors';
  import { forceSendHintLabel } from '$features/agent-steer/force-send-hint';
  import { GOAL_COMMAND_NAME } from '$features/conversation-goal/utils/goal-command';
  import type { SlashBuiltinCommand } from './slash-skill-command';
  import { selectWorkspaceParticipationContext } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectConversationGoalSupported,
    selectWorkspaceCreationVisible,
  } from '$store/renderer/slices/principal/principal-selectors';
  import { selectAgentProvider } from '$store/renderer/slices/agent-session/agent-session-selectors';
  /* eslint-disable max-lines */
  import { onDestroy, onMount, tick, type Snippet } from 'svelte';
  import { composerMinHeight } from '../composer-height';
  import { pickedMentionsMetadata } from '$lib/services/mentions/registry';
  import { writable } from 'svelte/store';
  import { notify } from '$lib/components/patterns/notify';
  import { withToastCountdown } from '$lib/components/patterns/notify';
  import { createLogger } from '$lib/utils/client-logger';
  import { electronAPI } from '$lib/electron-bridge';
  import { isElectronPlatform } from '$lib/utils/platform-capabilities';
  import { base64ByteSize, base64ToBlob } from '$lib/utils/image-actions';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import DockComposerCapturePicker from '$features/hud/components/DockComposerCapturePicker.svelte';
  import ChatScreenshotEditor from './ChatScreenshotEditor.svelte';
  import {
    browserPageCaptureFor,
    captureBrowserPage,
  } from '$lib/components/browser/browser-page-capture';
  import type { Workspace } from '$shared/types';
  import type {
    EditorScreenReference,
    DockEvidenceInsertion,
    DockInsertionPart,
    DockReferenceEdit,
    DockCaptureMode,
    ChatScreenshotPixels,
    DockNativeResult,
  } from '$shared/dock-evidence';
  import { dockCaptureModesFor } from '$shared/dock-evidence';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
  import {
    selectEffectiveDefaultProviderId,
    selectProviderCatalogEntries,
    selectNormalizedProviderId,
    selectProviderDisplayName,
  } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import {
    enhancePrompt,
    EnhancePromptUnavailableError,
    enhanceUnavailableDetail,
    isEnhancePromptAvailable,
  } from '$lib/client/live/live-prompt-enhancement';
  import { TooltipShortcut } from '$lib/components/ui/tooltip';
  import DictationStopButton from '$features/voice/components/DictationStopButton.svelte';
  import TooltipRich from '$lib/components/ui/tooltip/TooltipRich.svelte';
  import ArrowUpIcon from 'phosphor-svelte/lib/ArrowUpIcon';

  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import {
    faMicrophone,
    faPaperclip,
    faXmark,
    faPlus,
    faWandMagicSparkles,
    faRotateLeft,
    faAt,
  } from '$lib/icons/phosphor-icons';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import {
    selectPttRecording,
    selectVoiceTranscribing,
  } from '$store/renderer/slices/hardware-console/hardware-console-selectors';
  import {
    cancelComposerMicRecording,
    isComposerMicRecording,
    toggleComposerMicRecording,
  } from '$features/hardware-console/voice/composer-mic-controller';
  import { cancelActiveTranscription } from '$features/hardware-console/voice/transcription-cancellation';
  import { showVoiceSetupToast } from '$features/hardware-console/voice/voice-setup-toast';
  import { selectEffectiveVoiceEngine } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import type { PttContext } from '$features/hardware-console/voice/ptt-controller';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import TipTapEditor from './TipTapEditor.svelte';
  import ModelPicker from './ModelPicker.svelte';
  import ModelSwitchConfirmDialog from '../ModelSwitchConfirmDialog.svelte';
  import Header from '$lib/components/ui/Header.svelte';
  import AttachmentPreview from '../AttachmentPreview.svelte';
  import ContextChip from '../ContextChip.svelte';
  import ContextPickerButton from './ContextPickerButton.svelte';
  import * as Menu from '$lib/components/ui/menu';
  import * as Popover from '$lib/components/ui/popover';
  import { OVERLAY_VIEWPORT_GUTTER } from '$lib/components/ui/overlay-positioning';
  import { ShortcutChip } from '$lib/components/ui/kbd';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { registerEnhancingComposer } from './enhance-escape';
  import type { StackedMenuGroup } from '$lib/components/ui/menu';
  import { parseImageDataUrl } from './image-data-url';
  import { editableImageMimeType, isSupportedImageMimeType } from './image-attachment-format';
  import {
    selectAgentSkillsMachine,
    selectAgentSkillsNodeState,
    selectAgentSkillsState,
    selectSkills,
    selectSkillsError,
    selectSkillsLoading,
  } from '$store/renderer/slices/skills/skills-selectors';
  import {
    loadAgentSkillsRequested,
    loadSkillsRequested,
  } from '$store/renderer/slices/skills/skills-slice';
  import { remoteSlashCopy } from './remote-agent-skills';

  import {
    togglePanel as togglePanelAction,
    toggleSelection as toggleSelectionAction,
  } from '$store/renderer/slices/multi-panel-context/multi-panel-context-slice';
  import {
    selectPanels,
    selectSelections,
  } from '$store/renderer/slices/multi-panel-context/multi-panel-context-selectors';

  import { safeDisclosureTransition } from '../disclosure-motion';
  import { effectiveShortcutReadable } from '$lib/utils/effective-shortcuts';

  const logger = createLogger('SimpleRichInput');

  const pttRecording$ = selectPttRecording();
  const voiceTranscribing$ = selectVoiceTranscribing();
  const effectiveVoiceEngine$ = selectEffectiveVoiceEngine();
  const sendShortcut$ = effectiveShortcutReadable('chat.send');
  const forceSendShortcut$ = effectiveShortcutReadable('chat.force-send');

  // Catalog-backed local shims for the legacy provider-config helpers.
  function normalizeProviderId(providerId: string): string {
    void $providerCatalogEntries$;
    return selectNormalizedProviderId.select(appStore.state, providerId, workspace?.id);
  }
  function providerDisplayName(providerId: string): string {
    void $providerCatalogEntries$;
    return selectProviderDisplayName.select(appStore.state, providerId, workspace?.id);
  }
  function parseCompoundModelId(compoundModelId: string): {
    providerId: string;
    modelId: string;
  } {
    const { providerId, modelId } = splitLegacyCompoundId(compoundModelId);
    return { providerId: providerId ?? $defaultProviderId$, modelId };
  }

  type MainPanelContext = {
    type: 'file' | 'note' | 'spec';
    path?: string;
    title?: string;
    noteId?: string;
    kind?: 'file' | 'note' | 'spec' | 'diff';
  };

  interface Props {
    value: string;
    placeholder?: string;
    /** Opt-in: the editor follows later `placeholder` changes. */
    reactivePlaceholder?: boolean;
    /**
     * The host holds content not yet in `value` (e.g. live dictation): Send stays
     * available and the host's submit barrier commits it before sending.
     */
    pendingContent?: boolean;
    /** The host is preparing this submission: Send shows a busy state. */
    submitPending?: boolean;
    disabled?: boolean;
    editableWhileDisabled?: boolean;
    /**
     * Transient editor-only lock (e.g. an in-flight draft restore): the editor
     * rejects focus/typing and submit is blocked, but the action bar keeps its
     * normal enabled styling and the placeholder stays visible.
     */
    inputLocked?: boolean;
    workspace: Workspace | null;
    isStreaming?: boolean;
    /**
     * Canonical "agent is actively responding" signal — true during the
     * pre-first-chunk processing window in addition to active streaming.
     * Drives the Stop-button visibility so it matches the Thinking indicator.
     */
    isResponding?: boolean;
    contextItems?: ContextItem[];
    currentContext?: MainPanelContext | null;
    editorSelection?: string | null;
    selectedModel?: string | null;
    isModelLocked?: boolean;
    providerId?: string;
    /**
     * When true (conversation has started), a mid-conversation model/provider
     * switch must be confirmed via a warning dialog before it is applied.
     */
    requiresModelSwitchConfirmation?: boolean;
    agentId?: string;
    autoFocus?: boolean;
    /** Edit mode - shows cancel button and changes submit label */
    editMode?: boolean;
    /** Whether the parent panel is focused - dims action bar when false */
    panelFocused?: boolean;
    /** Whether to use compact mode (shorter height for short panels) */
    compactMode?: boolean;
    /** Optional detached-host ceiling; preserves room for the transcript. */
    maxComposerHeight?: number;
    /** Render as the inset ChatPanel composer surface. */
    edgeDocked?: boolean;
    enableScreenshotCapture?: boolean;
    /** Toast after images are added; compact hosts rely on the staged thumbnail. */
    announceAddedImages?: boolean;
    /** Tooltip explaining an enabled composer's Send that is disabled only by an empty draft. */
    sendDisabledTooltip?: string;
    /** Padding/spacing class applied to the rich text editor content. */
    editorClassName?: string;
    /** Override the horizontal inset applied to context rows and the action bar. */
    contentInsetClassName?: string;
    /** Override the action bar's important trailing-edge padding (defaults to `pr-1.5!`). */
    actionBarEndClassName?: string;
    /** Optional local portal target for composer tooltips. */
    tooltipPortalTarget?: Element | string;
    /** Host tools replace the default attach/enhance/mic group; Send stays canonical. */
    composerActions?: Snippet;
    /** Quiet status beside the model picker, such as who else is typing. */
    footerStatus?: Snippet;
    /** Optional trailing control rendered immediately before the Send/Stop button. */
    beforeSendAction?: Snippet;
    /** Hosts may render the existing attachment collection as a single compact row. */
    renderAttachments?: Snippet<[ContextItem[]]>;
    /** A host can replace selected attachment tiles without hiding ordinary context items. */
    renderCustomAttachments?: Snippet;
    customContextAttachmentIds?: readonly string[];
    fileAttachmentPolicy?: FileAttachmentPolicy;
    screenReferences?: readonly EditorScreenReference[];
    screenInsertions?: readonly DockEvidenceInsertion[];
    screenInterim?: readonly DockInsertionPart[];
    /** Dictation is live (its words land at one speech point). */
    screenSpeechActive?: boolean;
    onScreenInsertionApplied?: (id: string, text: string) => void;
    onCompositionChange?: (composing: boolean) => void;
    onUserTextInput?: () => void;
    /** A user edit deleted or brought back reference chips (marks follow their chips). */
    onScreenReferencesEdited?: (edit: DockReferenceEdit) => void;
    /** A host with an async stop/flush barrier performs the evidence drain before admission. */
    deferScreenEvidenceFlush?: boolean;
    /**
     * The parent owns file drag-and-drop (e.g. ChatPanel's full-panel drop
     * target): the container's own drag handlers and drop overlay are disabled
     * so drag events bubble up, and the parent forwards dropped files via
     * `handleDroppedFiles()`.
     */
    externalDropTarget?: boolean;
    onsubmit?: (value: string) => void;
    onforcesubmit?: (value: string) => void; // Interrupt streaming and send immediately
    /** Called on `chat.force-send` when the composer is blank, to send queued messages immediately. */
    onforcesubmitqueued?: () => void;
    onenhance?: () => void | Promise<void>;
    onstop?: () => void;
    /** Cancel callback for edit mode */
    oncancel?: () => void;
    oncontextAdd?: (item: ContextItem) => void;
    oncontextRemove?: (id: string) => void;
    onmodelChange?: (modelId: string) => void;
    /** `programmatic`: the editor changed itself (screen-reference renumbering), not the user. */
    onvaluechange?: (value: string, change?: { programmatic: boolean }) => void;
    /** Callback to get previous history item (up arrow) - returns null if at start of history */
    onHistoryPrev?: () => string | null;
    /** Callback to get next history item (down arrow) - returns null if at end of history */
    onHistoryNext?: () => string | null;
    /** Composer autocomplete context getter; `null`/absent turns ghost-text suggestions off. */
    autocompleteContext?: (() => string) | null;
  }

  // Import ContextItem from context-api.ts
  import { hasBlockingAttachments, type ContextItem } from './context-api';
  import {
    canUseHostFilePaths,
    extractPlacementErrorDetail,
    isPlacementCancellation,
    mintPlacementIdempotencyKey,
    placeAttachmentViaTransport,
  } from './attachment-placement';
  import { splitDroppedItems } from '$lib/utils/drop-split';
  import { fileAttachmentRejection, type FileAttachmentPolicy } from './file-attachment-policy';
  import { cn } from '$lib/utils';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { sourcePathForFile } from '$lib/in-app-file-inputs';
  import {
    formatFileSize,
    imageFilesToContextItems,
    admitImageItems,
    maxMegabytes,
    INLINE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGE_MAX_BYTES,
  } from './image-context-items';
  export type { ContextItem };

  let {
    value = $bindable(''),
    placeholder = m.chat_richInput_askAnything_placeholder(),
    reactivePlaceholder = false,
    pendingContent = false,
    submitPending = false,
    disabled = false,
    enableScreenshotCapture = false,
    editableWhileDisabled = false,
    inputLocked = false,
    workspace,
    isStreaming = false,
    isResponding = false,
    contextItems = $bindable([]),

    currentContext: _currentContext, // Now using multi-panel-context Redux slice instead
    editorSelection = $bindable<string | null>(null),
    selectedModel: propSelectedModel,
    isModelLocked = false,
    providerId: propProviderId,
    requiresModelSwitchConfirmation = false,
    agentId,
    autoFocus = false,
    editMode = false,

    panelFocused = true,

    compactMode: _compactMode = false, // Reserved for future use
    maxComposerHeight,
    edgeDocked = false,
    announceAddedImages = true,
    sendDisabledTooltip,
    editorClassName = 'px-2!',
    contentInsetClassName = undefined,
    actionBarEndClassName = 'pr-1.5!',
    tooltipPortalTarget,
    composerActions,
    footerStatus,
    beforeSendAction,
    renderAttachments,
    renderCustomAttachments,
    customContextAttachmentIds = [],
    fileAttachmentPolicy,
    screenReferences,
    screenInsertions,
    screenInterim,
    screenSpeechActive,
    onScreenInsertionApplied,
    onCompositionChange,
    onUserTextInput,
    onScreenReferencesEdited,
    deferScreenEvidenceFlush = false,
    externalDropTarget = false,
    onsubmit,
    onforcesubmit,
    onforcesubmitqueued,
    onenhance,
    onstop,
    oncancel,
    oncontextAdd,
    oncontextRemove,
    onmodelChange,
    onvaluechange,
    onHistoryPrev,
    onHistoryNext,
    autocompleteContext = null,
  }: Props = $props();

  // Selector readables are created at component init; mirror the reactive prop
  // so a composer moved between workspaces follows that workspace's skill roster.
  // svelte-ignore state_referenced_locally -- intentional initial prop snapshot.
  const workspaceIdStore = writable(workspace?.id ?? '');
  const defaultProviderId$ = selectEffectiveDefaultProviderId(workspaceIdStore);
  const providerCatalogEntries$ = selectProviderCatalogEntries(workspaceIdStore);

  let disposed = false;
  const lifetimeAborter = new AbortController();

  function updateValue(nextValue: string, change?: { programmatic: boolean }) {
    if (disposed) return;
    value = nextValue;
    if (change) onvaluechange?.(nextValue, change);
    else onvaluechange?.(nextValue);
  }

  // §5.31 gate — enhance is auggie-only; gated on the settings-derived
  // effective provider, matching the daemon's derivation.
  const enhanceAvailable = $derived(isEnhancePromptAvailable($defaultProviderId$));

  const contentInsetClasses = $derived(contentInsetClassName ?? 'px-2');

  // Track if enhancement is in progress
  let isEnhancing = $state(false);
  let enhanceRequestId = $state(0); // Monotonic generation; cancellation advances it
  let enhancementUndoValue = $state<string | null>(null);
  let enhancedPromptValue = $state<string | null>(null);
  let tiptap: any = $state(null);
  let modelPickerRef: {
    open: () => void;
    clearFallbackWarning: () => void;
  } | null = $state(null);
  let contextPickerRef: { open: (anchor?: HTMLElement) => Promise<void> } | null = $state(null);
  let promptActionsOpen = $state(false);
  let contextFlyoutOpen = $state(false);
  let contextFlyoutTrigger = $state<HTMLDivElement | null>(null);
  let contextFlyoutRef = $state<HTMLDivElement | null>(null);
  let contextFlyoutSide = $state<'right' | 'bottom'>('right');
  const contextFlyoutGap = 4;
  let restoreContextTrigger = false;
  let insertingContextMention = false;
  const contextFlyoutId = $props.id();
  // svelte-ignore state_referenced_locally -- intentional initial snapshots for transition detection.
  let previousDisabled = $state(disabled);
  // svelte-ignore state_referenced_locally -- intentional initial snapshots for transition detection.
  let previousInputLocked = $state(inputLocked);
  let hasInlineImages = $state(false);

  $effect(() => {
    workspaceIdStore.set(workspace?.id ?? '');
  });
  const skills$ = selectSkills(workspaceIdStore);
  const skillsLoading$ = selectSkillsLoading(workspaceIdStore);
  const skillsError$ = selectSkillsError(workspaceIdStore);
  // Workspace hydration loads skills only for workspaces with a folder; the
  // Assistant has none, so its composer loads the user's global skills itself.
  const assistantComposer = $derived(workspace?.id === CHIEF_WORKSPACE_ID);
  $effect(() => {
    if (assistantComposer) appStore.dispatch(loadSkillsRequested(CHIEF_WORKSPACE_ID));
  });

  // A remote agent's `/` menu lists its machine's skills (PROTOCOL §5.34).
  const skillsAgentIdStore = writable(agentId ?? '');
  $effect(() => {
    skillsAgentIdStore.set(agentId ?? '');
  });
  const agentSkills$ = selectAgentSkillsState(skillsAgentIdStore);
  const skillsMachine$ = selectAgentSkillsMachine(skillsAgentIdStore);
  const skillsNodeState$ = selectAgentSkillsNodeState(skillsAgentIdStore);
  const skillsMachine = $derived(agentId ? $skillsMachine$ : undefined);
  const skillsWorkspaceId = $derived(workspace?.id);
  // Re-read when the agent, its machine or that machine's connection changes.
  $effect(() => {
    void $skillsNodeState$;
    if (skillsMachine && agentId && skillsWorkspaceId) {
      appStore.dispatch(loadAgentSkillsRequested(skillsWorkspaceId, agentId));
    }
  });
  const composerSkillsLoading = $derived(
    skillsMachine ? $agentSkills$.loading && $agentSkills$.skills.length === 0 : $skillsLoading$,
  );
  const composerSkillsError = $derived(skillsMachine ? $agentSkills$.error : $skillsError$);
  const remoteSkillsCopy = $derived(
    remoteSlashCopy(
      skillsMachine
        ? {
            machine: skillsMachine,
            skills: $agentSkills$.skills,
            stale: $agentSkills$.stale,
            unavailable: $agentSkills$.unavailable,
            ready: $agentSkills$.loaded && !$agentSkills$.error,
          }
        : undefined,
    ),
  );
  // Built-in `/goal` (conversation goal): an agent conversation on a daemon
  // that advertises `conversationGoal: 1`.
  const goalSupported$ = selectConversationGoalSupported();
  const slashCommands = $derived<SlashBuiltinCommand[]>(
    agentId && $goalSupported$
      ? [{ name: GOAL_COMMAND_NAME, description: m.chat_slashCommand_goal_description() }]
      : [],
  );
  const composerSkills = $derived(
    skillsMachine ? (remoteSkillsCopy.hideSkills ? [] : $agentSkills$.skills) : $skills$,
  );

  const participation$ = selectWorkspaceParticipationContext(workspaceIdStore);
  const creation$ = selectWorkspaceCreationVisible();
  const admitted = $derived(workspace?.id ? !!$participation$ : $creation$);
  const screenshotAvailable = $derived(enableScreenshotCapture && admitted && isElectronPlatform());
  const screenshotModes = $derived(
    screenshotAvailable ? dockCaptureModesFor(electronAPI().platform) : undefined,
  );
  const imageMaxBytes = $derived(
    workspace?.id === CHIEF_WORKSPACE_ID ? INLINE_IMAGE_MAX_BYTES : REFERENCE_IMAGE_MAX_BYTES,
  );
  // A browser page on screen in this workspace adds Browser to the screenshot menu.
  const browserCapturePage = $derived(
    screenshotAvailable ? browserPageCaptureFor(workspace?.id) : undefined,
  );
  let screenshotMode = $state<DockCaptureMode>('fullscreen');
  let screenshotRevision = $state(0);
  /** The open screenshot editor: a new capture, or an attached image (`replaceId`) edited again. */
  let screenshotReview = $state.raw<{
    id: string;
    pixels: ChatScreenshotPixels;
    replaceId?: string;
    name?: string;
  } | null>(null);
  let screenshotRequest = $state.raw<{
    workspaceId: string | undefined;
    agentId: string | undefined;
    aborter: AbortController;
  } | null>(null);
  const screenshotLabels = $derived({
    capture: m.dock_composer_screenshotAction_label(),
    captureMode: {
      window: m.dock_composer_captureWindow_label(),
      region: m.dock_composer_captureRegion_label(),
    },
    captureModes: {
      fullscreen: m.dock_composer_captureFullscreen_label(),
      window: m.dock_composer_captureWindow_label(),
      region: m.dock_composer_captureRegion_label(),
    },
    captureOptions: m.dock_composer_captureModes_ariaLabel(),
    actionHints: { capture: { label: m.dock_composer_screenshotAction_label() } },
  });

  $effect(() => {
    if (screenshotRequest && !isCurrentScreenshot(screenshotRequest)) cancelScreenshot();
  });

  // Derived state: whether there's content to send (text, context items, or inline images).
  // Blocked while any attachment placement is in flight or failed — a failed
  // pill must be retried or removed before the message can go out.
  let canSend = $derived(
    admitted &&
      (value.trim() || contextItems.length > 0 || hasInlineImages || pendingContent) &&
      !screenshotRequest &&
      !hasBlockingAttachments(contextItems),
  );

  // Separate image attachments from other context items for Slack-style layout
  // An item is an image attachment only if we can actually render a thumbnail:
  // - Has both imageData AND imageMimeType (base64 data URL), OR
  // - Has a File object with an image/* mime type
  const imageAttachments = $derived(
    contextItems.filter(
      (item) =>
        item.type === 'file' &&
        ((item.imageData && isSupportedImageMimeType(item.imageMimeType)) ||
          (item.file && isSupportedImageMimeType(item.file.type))),
    ),
  );
  const nonImageItems = $derived(
    contextItems.filter(
      (item) =>
        !(
          item.type === 'file' &&
          ((item.imageData && isSupportedImageMimeType(item.imageMimeType)) ||
            (item.file && isSupportedImageMimeType(item.file.type)))
        ),
    ),
  );

  // The Stop affordance mirrors the Thinking indicator: visible for the entire
  // turn the agent is responding, not just while text chunks are streaming.
  // The broader "coordinator waiting on delegated children" state (PROTOCOL §5.5
  // isWaitingForOtherAgents) is intentionally NOT a Stop condition — there is
  // no turn to stop while a parent is idle-waiting, and that affordance lives
  // on sidebar/list surfaces (IDLE-1).
  let showStopButton = $derived(isStreaming || isResponding);
  const micRecording = $derived($pttRecording$ && isComposerMicRecording());
  const micTranscribing = $derived($voiceTranscribing$);

  const micContext: PttContext = {
    dispatch: (action) => appStore.dispatch(action as { type: string }),
    showHint: (message) => notify.info(message),
  };

  function handleMicClick() {
    if (!micRecording && selectEffectiveVoiceEngine.select(appStore.state) === 'unavailable') {
      showVoiceSetupToast();
      return;
    }
    toggleComposerMicRecording(micContext, agentId);
  }

  // Toolbar-button pattern: swallow mousedown's default action (focus) so
  // clicking the mic never blurs the editor — the caret stays in the input
  // across start/stop/cancel clicks. The click itself still fires.
  function handleMicMouseDown(event: MouseEvent) {
    event.preventDefault();
  }

  function handleMicEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !micRecording) return;
    if (cancelComposerMicRecording(micContext)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function handleMicCancelTranscription() {
    cancelActiveTranscription();
  }

  async function restoreComposerFocus() {
    await tick();
    if (!containerRef) return;
    const active = containerRef.ownerDocument.activeElement;
    if (active && active !== containerRef.ownerDocument.body && !containerRef.contains(active))
      return;
    await focus();
  }

  $effect(() => {
    const justEnabled = previousDisabled && !disabled;
    previousDisabled = disabled;

    if (justEnabled) {
      void restoreComposerFocus();
    }
  });

  $effect(() => {
    const justUnlocked = previousInputLocked && !inputLocked;
    previousInputLocked = inputLocked;

    if (justUnlocked) {
      void restoreComposerFocus();
    }
  });

  // Export focus method for parent components
  export async function focus(): Promise<boolean> {
    if (inputLocked) {
      return false;
    }

    if (disabled && !editableWhileDisabled) {
      return false;
    }

    if (tiptap?.focus) {
      const focused = tiptap.focus();
      if (focused) {
        return true;
      }
    }

    await tick();

    if (tiptap?.focus) {
      const focused = tiptap.focus();
      if (focused) {
        return true;
      }
    }

    return false;
  }

  /** Insert text at the composer cursor without sending. */
  export function insertText(text: string): boolean {
    if (disposed || inputLocked || (disabled && !editableWhileDisabled)) return false;
    return tiptap?.insertPlainText(text) ?? false;
  }

  /** Append text at the end of the composer (preserving existing draft content) and focus at the end. */
  export function appendText(text: string): boolean {
    if (disposed || inputLocked || (disabled && !editableWhileDisabled)) return false;
    return tiptap?.appendPlainText(text) ?? false;
  }

  // Export clear method for parent components
  /** The text the editor holds now, including just-committed screen evidence. */
  export function getValue(): string {
    return value;
  }

  export function flushScreenEvidence(): boolean {
    return tiptap?.flushScreenEvidence() ?? false;
  }

  export function removeAttachment(id: string): boolean {
    if (disposed || disabled || inputLocked || !contextItems.some((item) => item.id === id))
      return false;
    removeContextItem(id);
    return true;
  }

  export async function retryAttachment(id: string): Promise<void> {
    if (disposed || disabled || inputLocked) return;
    await runPlacement(id);
  }

  export function clear() {
    cancelScreenshot();
    if (tiptap?.clear) {
      tiptap.clear();
    }
    updateValue('');
    contextItems = [];
    hasInlineImages = false;
  }

  // Export setContent method for parent components (e.g., suggested prompts)
  export async function setContent(text: string) {
    updateValue(text);
    if (tiptap?.setContent) {
      await tiptap.setContent(text);
    }
  }

  /**
   * Get inline images from the editor as context items.
   * Call this before submitting to capture any images pasted inline.
   */
  export function getInlineImageContextItems(): ContextItem[] {
    const inlineImages = tiptap?.getInlineImages?.() ?? [];
    logger.info('SimpleRichInput: Getting inline images from editor', {
      inlineImageCount: inlineImages.length,
      inlineImageSources: inlineImages.map((img: { src: string; alt?: string }) => ({
        alt: img.alt,
        srcLength: img.src?.length || 0,
        isDataUrl: img.src?.startsWith('data:') || false,
      })),
    });

    return inlineImages
      .map((img: { src: string; alt?: string }, index: number) => {
        // Parse data URL to extract mime type and base64 data
        // NOTE: We use string operations instead of regex here because base64
        // data URLs can be multi-megabyte strings that cause stack overflows
        // in the regex engine when using capture groups like (.+)$.
        const src = img.src ?? '';
        if (!src.startsWith('data:')) {
          logger.warn('SimpleRichInput: Failed to parse image data URL', {
            index,
            alt: img.alt,
            srcLength: src.length,
          });
          return null;
        }
        const parsed = parseImageDataUrl(src);
        if (!parsed) {
          logger.warn('SimpleRichInput: Failed to parse image data URL', {
            index,
            alt: img.alt,
            srcLength: src.length,
          });
          return null;
        }
        const { mimeType, data: base64Data } = parsed;
        logger.info('SimpleRichInput: Parsed inline image', {
          index,
          mimeType,
          dataLength: base64Data.length,
        });
        return {
          id: `inline-image-${Date.now()}-${index}`,
          type: 'file' as const,
          label: img.alt || `Image ${index + 1}`,
          description: mimeType,
          imageData: base64Data,
          imageMimeType: mimeType,
        };
      })
      .filter(Boolean) as ContextItem[];
  }

  /**
   * Get file/folder/note mentions from the editor as context items.
   * Call this before submitting to capture @-mentioned files so the backend
   * receives their paths as context references.
   */
  export function getMentionContextItems(): ContextItem[] {
    const mentions = tiptap?.getMentions?.() ?? [];
    return mentions
      .filter((m: { type: string }) => m.type === 'file' || m.type === 'folder')
      .map(
        (
          m: {
            id: string;
            label: string;
            type: string;
            uri: string;
            meta?: Record<string, unknown>;
          },
          index: number,
        ) => ({
          id: `mention-${Date.now()}-${index}`,
          type: 'file' as const,
          label: m.label,
          // Path chips label themselves with any line suffix (`a.ts:12`); the
          // path lives in meta (`filename` for bare file names).
          path:
            (m.meta?.fullPath as string) ||
            (m.meta?.path as string) ||
            (m.meta?.filename as string) ||
            m.label,
        }),
      );
  }

  /**
   * The message metadata recording which file and folder chips are in the
   * editor, so the sent bubble chips only those and leaves typed or pasted
   * `@text` (`@scope/pkg@1.2.3`) as text.
   */
  export function getPickedMentionsMetadata(): Record<string, unknown> {
    return pickedMentionsMetadata(tiptap?.getMentions?.() ?? []);
  }

  let fileInput = $state<HTMLInputElement | null>(null);

  // Track dismissed main panel context - stores a key that identifies the dismissed context
  // When the main panel changes to something different, we reset this to show the new context
  // Multi-panel context store data (Redux selectors as Svelte readables)
  const panelsReadable = selectPanels();
  const selectionsReadable = selectSelections();
  let availablePanels = $derived($panelsReadable);
  let availableSelections = $derived($selectionsReadable);

  // Handlers for picker buttons
  function handleTogglePanel(id: string) {
    appStore.dispatch(togglePanelAction(id));
  }

  function handleToggleSelection(id: string) {
    appStore.dispatch(toggleSelectionAction(id));
  }

  // Resize functionality
  let isResizing = $state(false);
  let containerHeight = $state<number | null>(null); // null = use auto-expand mode
  let isComposerFocused = $state(false);
  let isComposerHovered = $state(false);
  let isDragging = $state(false);
  let dragCounter = $state(0);
  let initialY = 0;
  let initialHeight = 0;

  // Track parent panel height for max height calculation
  let parentPanelHeight = $state<number | null>(null);
  let containerRef = $state<HTMLDivElement | null>(null);

  // Height constraints for auto-expand
  const MIN_HEIGHT = 65;
  const MAX_HEIGHT_PERCENTAGE = 0.8; // Max 80% of parent panel
  const MAX_HEIGHT_ABSOLUTE = 800; // Absolute max in pixels
  const FALLBACK_MAX_HEIGHT = 300;

  const hasComposerContent = $derived(
    value.trim().length > 0 || contextItems.length > 0 || hasInlineImages,
  );
  const showPlaceholder = $derived(inputLocked || (isComposerFocused && !hasComposerContent));
  // Automatic geometry expands only for real composer content. Focus reveals
  // the placeholder without changing the compact idle height.
  const dynamicDefaultHeight = $derived(composerMinHeight(parentPanelHeight, hasComposerContent));

  // Calculate max height based on parent panel (80% of panel height, capped)
  let maxAutoHeight = $derived.by(() => {
    if (maxComposerHeight !== undefined) return Math.max(MIN_HEIGHT, maxComposerHeight);
    if (parentPanelHeight && parentPanelHeight > 0) {
      const percentageHeight = Math.floor(parentPanelHeight * MAX_HEIGHT_PERCENTAGE);
      return Math.min(percentageHeight, MAX_HEIGHT_ABSOLUTE);
    }
    return FALLBACK_MAX_HEIGHT;
  });

  // When user manually resizes, we use their height; otherwise auto-expand
  let isAutoExpand = $derived(containerHeight === null);
  const ringState = $derived(
    isDragging
      ? 'drag'
      : isComposerFocused
        ? 'focus'
        : isComposerHovered && !disabled
          ? 'hover'
          : 'rest',
  );
  const edgeShadow = 'none';
  const composerStyle = $derived(
    `${
      containerHeight === null
        ? `min-height: ${dynamicDefaultHeight}px; max-height: ${maxAutoHeight}px;`
        : `height: ${Math.min(containerHeight, maxComposerHeight ?? MAX_HEIGHT_ABSOLUTE)}px;`
    }${edgeShadow ? ` box-shadow: ${edgeShadow};` : ''}`,
  );

  // Model selection
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; later prop changes sync below.
  let selectedModel = $state<string | null | undefined>(propSelectedModel);

  // Track the last notified model to prevent infinite loops
  // svelte-ignore state_referenced_locally -- tracks the initial notification baseline.
  let lastNotifiedModel: string | null | undefined = propSelectedModel;

  // Track if user has made a local change that should take precedence over props
  let userChangedModel = $state(false);

  // Update internal model when prop changes (but only if user hasn't made a local change)
  $effect(() => {
    if (propSelectedModel !== selectedModel && !userChangedModel) {
      selectedModel = propSelectedModel;
      lastNotifiedModel = propSelectedModel;
    }
    // Reset the flag when prop catches up to our local change
    if (propSelectedModel === selectedModel) {
      userChangedModel = false;
    }
  });

  // Update parent when model changes internally (via binding, not callback)
  // Note: The onModelChange callback in the ModelPicker sets userChangedModel directly
  $effect(() => {
    if (selectedModel && onmodelChange && selectedModel !== lastNotifiedModel) {
      lastNotifiedModel = selectedModel;
      onmodelChange(selectedModel);
    }
  });

  const providerAgentIdStore = writable(agentId ?? '');
  const agentProvider$ = selectAgentProvider(providerAgentIdStore);
  $effect(() => {
    providerAgentIdStore.set(agentId ?? '');
  });
  // ⌘Enter steers instead of interrupting when the user opted in and this
  // busy agent can take a steer (`agentSteer: 1`, `steerable`); the hint follows.
  const defaultSteer$ = selectSteerByDefaultAgent(providerAgentIdStore);
  const steerFirst = $derived(showStopButton && !editMode && !!onforcesubmit && $defaultSteer$);
  const busyLabel = $derived(
    steerFirst ? m.chat_queuedMessages_steer_label() : m.chat_richInput_queueMessage_ariaLabel(),
  );
  const forceSendSteers$ = selectForceSendSteersAgent(providerAgentIdStore);

  const hydratedPropProviderId = $derived.by(() => {
    if (propProviderId) {
      return normalizeProviderId(propProviderId);
    }

    if (!agentId) {
      return $defaultProviderId$;
    }

    return $agentProvider$;
  });
  let localProviderId = $state<string | undefined>(undefined);

  $effect(() => {
    if (localProviderId && hydratedPropProviderId === localProviderId) {
      localProviderId = undefined;
    }
  });

  const selectedProviderId = $derived.by(() => {
    return localProviderId || hydratedPropProviderId;
  });

  // Mid-conversation switch confirmation dialog state. The pending resolver
  // settles the promise returned to ModelPicker's confirmModelChange gate.
  let modelSwitchDialog = $state<{
    isProviderChange: boolean;
    fromModelLabel: string;
    toModelLabel: string;
    fromProviderName: string;
    toProviderName: string;
    fromProviderId: string;
    toProviderId: string;
    resolve: (confirmed: boolean) => void;
  } | null>(null);

  function describeModelForDialog(model: string | null | undefined): {
    modelLabel: string;
    providerName: string;
    providerId: string;
  } {
    if (!model) {
      const provider = selectedProviderId || $defaultProviderId$;
      return {
        modelLabel: m.chat_richInput_defaultModel_label(),
        providerName: providerDisplayName(provider),
        providerId: normalizeProviderId(provider),
      };
    }
    // Bare (non-compound) ids belong to the agent's current provider, not the
    // default provider parseCompoundModelId falls back to.
    const rawProvider = model.includes(':')
      ? parseCompoundModelId(model).providerId
      : selectedProviderId || $defaultProviderId$;
    return {
      modelLabel: parseCompoundModelId(model).modelId,
      providerName: providerDisplayName(rawProvider),
      providerId: normalizeProviderId(rawProvider),
    };
  }

  function confirmModelSwitch(
    from: string | null | undefined,
    to: string | null,
    labels?: { from: string; to: string; fromProviderId?: string; toProviderId?: string },
  ): boolean | Promise<boolean> {
    if (!requiresModelSwitchConfirmation) return true;

    // Settle any previously pending dialog so its awaiter never hangs.
    modelSwitchDialog?.resolve(false);
    const fromInfo = describeModelForDialog(from);
    const toInfo = describeModelForDialog(to);
    if (labels?.fromProviderId) {
      fromInfo.providerId = labels.fromProviderId;
      fromInfo.providerName = providerDisplayName(labels.fromProviderId);
    }
    if (labels?.toProviderId) {
      toInfo.providerId = labels.toProviderId;
      toInfo.providerName = providerDisplayName(labels.toProviderId);
    }
    return new Promise<boolean>((resolve) => {
      modelSwitchDialog = {
        // Compare normalized provider ids, not display names — unknown ids
        // fall back to the default config's display name and would misclassify
        // a cross-provider switch as model-only.
        isProviderChange: fromInfo.providerId !== toInfo.providerId,
        fromModelLabel: labels?.from ?? fromInfo.modelLabel,
        toModelLabel: labels?.to ?? toInfo.modelLabel,
        fromProviderName: fromInfo.providerName,
        toProviderName: toInfo.providerName,
        fromProviderId: fromInfo.providerId,
        toProviderId: toInfo.providerId,
        resolve,
      };
    });
  }

  function settleModelSwitchDialog(confirmed: boolean) {
    modelSwitchDialog?.resolve(confirmed);
    modelSwitchDialog = null;
  }

  onDestroy(() => {
    disposed = true;
    cancelScreenshot();
    lifetimeAborter.abort();
    for (const aborter of placementAborters.values()) aborter.abort();
    placementAborters.clear();
    settleModelSwitchDialog(false);
    // Keyed composers can reopen the same agent before an old request settles.
    // Retire both pending results and any surviving toast's Undo closure.
    enhanceRequestId += 1;
    isEnhancing = false;
    enhancementUndoValue = null;
    enhancedPromptValue = null;
  });

  /**
   * In-flight placement cancellers keyed by context-item id. Removing an
   * attachment mid-upload aborts the transfer (and the daemon-side staged
   * session) instead of letting it commit after the pill disappeared.
   * Transient UI-only state — never Redux.
   */
  const placementAborters = new Map<string, AbortController>();

  function removeContextItem(id: string) {
    placementAborters.get(id)?.abort();
    placementAborters.delete(id);
    contextItems = contextItems.filter((item) => item.id !== id);
    oncontextRemove?.(id);
  }

  function handleSubmit() {
    if (screenReferences && !deferScreenEvidenceFlush && !flushScreenEvidence()) return;
    if (!canSend || disabled || inputLocked || isEnhancing) {
      return;
    }
    handleCancelEnhance();
    // Clear any model fallback warning since user is sending a message with the new model
    modelPickerRef?.clearFallbackWarning();
    // Allow submission even if processing - the parent will handle stopping the current message
    (steerFirst ? onforcesubmit : onsubmit)?.(value);
  }

  function handleForceSubmit() {
    if (screenReferences && !deferScreenEvidenceFlush && !flushScreenEvidence()) return;
    if (disabled || inputLocked || isEnhancing) {
      return;
    }
    if (canSend) {
      handleCancelEnhance();
      (steerFirst ? onsubmit : onforcesubmit)?.(value);
      return;
    }
    if (
      !editMode &&
      admitted &&
      !hasComposerContent &&
      !pendingContent &&
      !screenshotRequest &&
      !micRecording &&
      !micTranscribing
    ) {
      onforcesubmitqueued?.();
    }
  }

  async function handleEnhancePrompt() {
    if (disposed) return;
    if (!admitted || !enhanceAvailable || disabled) return;
    if (!value.trim() || isEnhancing) return;

    const originalPrompt = value;
    enhancementUndoValue = null;
    enhancedPromptValue = null;
    isEnhancing = true;
    const currentRequestId = ++enhanceRequestId;

    try {
      // Call the enhance handler if provided
      if (onenhance) {
        await onenhance();
      } else {
        // No handler provided: enhance through the daemon (agent.enhancePrompt, PROTOCOL §5.31)
        const result = await enhancePrompt(value, { model: selectedModel ?? undefined });

        // Only the latest, still-active request may update the prompt.
        if (currentRequestId !== enhanceRequestId) {
          return;
        }

        enhancementUndoValue = originalPrompt;
        enhancedPromptValue = result.enhanced;
        updateValue(result.enhanced);
        // Capture THIS enhancement's undo state in the closure: a lingering
        // toast's Undo must not revert a newer enhancement (or a cancelled
        // one) based on whatever the component state holds at click time.
        const undoValueForToast = originalPrompt;
        const enhancedValueForToast = result.enhanced;
        notify.success(
          m.chat_richInput_promptEnhanced_toast(),
          withToastCountdown({
            duration: 10000,
            action: {
              label: m.chat_richInput_undoEnhance_label(),
              onClick: () => {
                if (
                  enhancementUndoValue !== undoValueForToast ||
                  enhancedPromptValue !== enhancedValueForToast
                ) {
                  return;
                }
                handleUndoEnhance();
              },
            },
          }),
        );
      }
    } catch (error) {
      // Ignore errors from requests invalidated by cancellation or a newer request.
      if (currentRequestId !== enhanceRequestId) {
        return;
      }
      logger.error('Failed to enhance prompt:', error);
      notify.error(
        error instanceof EnhancePromptUnavailableError
          ? m.chat_richInput_enhanceUnavailable_error()
          : error instanceof Error && error.message
            ? m.chat_richInput_enhanceFailedDetail_error({ detail: error.message })
            : m.chat_richInput_enhanceFailed_error(),
        // The backend's reason (e.g. no machine for quick actions is online)
        // is temporary: the button stays and the next use asks again.
        enhanceUnavailableDetail(error),
      );
    } finally {
      if (currentRequestId === enhanceRequestId) {
        isEnhancing = false;
      }
    }
  }

  function handleCancelEnhance() {
    if (isEnhancing) {
      enhanceRequestId += 1;
      isEnhancing = false;
      enhancementUndoValue = null;
      enhancedPromptValue = null;
    }
  }

  function handleUndoEnhance() {
    if (enhancementUndoValue === null) return;
    const originalPrompt = enhancementUndoValue;
    enhancementUndoValue = null;
    enhancedPromptValue = null;
    updateValue(originalPrompt);
    void tick().then(() => focus());
  }

  function handleFileSelect() {
    fileInput?.click();
  }

  function isCurrentScreenshot(request: NonNullable<typeof screenshotRequest>): boolean {
    return (
      !disposed &&
      screenshotRequest === request &&
      screenshotAvailable &&
      !disabled &&
      !inputLocked &&
      request.workspaceId === workspace?.id &&
      request.agentId === agentId
    );
  }

  function cancelScreenshot(): void {
    screenshotRequest?.aborter.abort();
    screenshotRequest = null;
    screenshotReview = null;
  }

  async function attachScreenshot(file: File): Promise<boolean> {
    const request = screenshotRequest;
    if (!request || !isCurrentScreenshot(request)) return false;
    const attached = await processImageFiles([file], request.aborter.signal);
    if (!attached || !isCurrentScreenshot(request)) return false;
    cancelScreenshot();
    return true;
  }

  type ScreenshotCapture = (
    requestId: string,
    signal: AbortSignal,
  ) => Promise<DockNativeResult<ChatScreenshotPixels>>;

  function canStartScreenshot(): boolean {
    return (
      !screenshotRequest &&
      !screenshotReview &&
      screenshotAvailable &&
      !disabled &&
      !inputLocked &&
      !disposed
    );
  }

  function editableImageType(item: ContextItem): ChatScreenshotPixels['mimeType'] | undefined {
    return item.imageData ? editableImageMimeType(item.imageMimeType) : undefined;
  }

  /** Reopen an attached image in the screenshot editor; saving replaces it in place. */
  async function editImageAttachment(id: string): Promise<void> {
    const item = contextItems.find((candidate) => candidate.id === id);
    const mimeType = item && editableImageType(item);
    if (!item?.imageData || !mimeType) return;
    if (screenshotRequest || screenshotReview || disabled || inputLocked || disposed) return;
    let size: { width: number; height: number };
    try {
      const bitmap = await createImageBitmap(base64ToBlob(item.imageData, mimeType));
      size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
    } catch (error) {
      logger.warn('Could not open image attachment for editing', { error });
      return;
    }
    if (screenshotRequest || screenshotReview || disposed) return;
    if (!contextItems.some((candidate) => candidate.id === id)) return;
    screenshotReview = {
      id: crypto.randomUUID(),
      pixels: { base64: item.imageData, mimeType, ...size },
      replaceId: id,
      name: item.label,
    };
  }

  async function replaceImageAttachment(file: File): Promise<boolean> {
    const review = screenshotReview;
    const replaceId = review?.replaceId;
    if (!review || !replaceId || disposed) return false;
    const items = await imageFilesToContextItems([file], {
      maxBytes: imageMaxBytes,
      signal: lifetimeAborter.signal,
    });
    if (disposed || screenshotReview !== review) return false;
    const others = contextItems.filter((item) => item.id !== replaceId);
    const [edited] = admitImageItems(others, items, imageMaxBytes);
    if (!edited) return false;
    // Keep the chip's id so it stays in place in the row.
    // Removed elsewhere (another window shares the draft): never bring it back.
    if (!contextItems.some((item) => item.id === replaceId)) {
      screenshotReview = null;
      return false;
    }
    const replacement = { ...edited, id: replaceId };
    contextItems = contextItems.map((item) => (item.id === replaceId ? replacement : item));
    oncontextRemove?.(replaceId);
    oncontextAdd?.(replacement);
    screenshotReview = null;
    return true;
  }

  $effect(() => {
    const replaceId = screenshotReview?.replaceId;
    if (replaceId && !contextItems.some((item) => item.id === replaceId)) screenshotReview = null;
  });

  function deleteEditedImage(): void {
    const replaceId = screenshotReview?.replaceId;
    screenshotReview = null;
    if (replaceId && contextItems.some((item) => item.id === replaceId))
      removeContextItem(replaceId);
  }

  function takeScreenshot(mode: DockCaptureMode): Promise<void> | undefined {
    if (!canStartScreenshot()) return;
    const channel = IPC_CHANNELS.CHAT_SCREENSHOT.CONTROL;
    const api = electronAPI();
    screenshotMode = mode;
    return runScreenshot(async (requestId, signal) => {
      const cancelNative = () =>
        void api.invoke(channel, { action: 'cancel', requestId }).catch(() => {});
      signal.addEventListener('abort', cancelNative, { once: true });
      try {
        return await api.invoke(channel, { action: 'capture', requestId, mode });
      } finally {
        signal.removeEventListener('abort', cancelNative);
      }
    });
  }

  /** Capture the shown browser page and open it in the screenshot editor. */
  function takeBrowserScreenshot(): Promise<void> | undefined {
    const page = browserCapturePage;
    if (!page || !canStartScreenshot()) return;
    return runScreenshot(async (_requestId, signal) => ({
      ok: true,
      value: await captureBrowserPage(page, signal),
    }));
  }

  async function runScreenshot(capture: ScreenshotCapture): Promise<void> {
    const request = { workspaceId: workspace?.id, agentId, aborter: new AbortController() };
    const requestId = crypto.randomUUID();
    const name = 'screenshot.png';
    screenshotRequest = request;
    try {
      const result = await capture(requestId, request.aborter.signal);
      if (!isCurrentScreenshot(request)) return;
      if (!result.ok) {
        if (result.detail === 'cancelled') return;
        notify.error(
          result.error === 'permission'
            ? m.dock_composer_screenPermission_tooltip()
            : result.error === 'limit'
              ? m.chat_richInput_filesTooLarge_error({
                  max: maxMegabytes(imageMaxBytes),
                  names: name,
                })
              : m.browser_embedded_screenshotFailed_error(),
        );
        return;
      }
      if (base64ByteSize(result.value.base64) > imageMaxBytes) {
        notify.error(
          m.chat_richInput_filesTooLarge_error({ max: maxMegabytes(imageMaxBytes), names: name }),
        );
        return;
      }
      screenshotRevision += 1;
      screenshotReview = { id: requestId, pixels: result.value };
    } catch (error) {
      if (!isCurrentScreenshot(request)) return;
      logger.warn('Could not attach screenshot', { error });
      notify.error(m.browser_embedded_screenshotFailed_error());
    } finally {
      if (screenshotRequest === request && !screenshotReview) {
        screenshotRequest = null;
        void restoreComposerFocus();
      }
    }
  }

  async function handleFileChange(e: Event) {
    const target = e.target as HTMLInputElement;
    const files = target.files;
    if (!files || files.length === 0) return;

    await processImageFiles(Array.from(files));

    // Reset the input
    target.value = '';
  }

  // Handle drag events for file drop
  function handleDragEnter(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    dragCounter++;
    if (e.dataTransfer?.types.includes('Files')) {
      isDragging = true;
    }
  }

  function handleDragLeave(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    dragCounter--;
    if (dragCounter === 0) {
      isDragging = false;
    }
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDragging = false;
    dragCounter = 0;

    // Folder detection must happen HERE, synchronously in the drop event —
    // webkitGetAsEntry() returns null once the event loop turns.
    const { files, folderFiles } = splitDroppedItems(e.dataTransfer);
    if (files.length === 0 && folderFiles.length === 0) return;

    await handleDroppedFiles({ files, folderFiles });
  }

  // Export for parents that own the drop target (externalDropTarget, e.g.
  // ChatPanel's full-panel drop zone) — forwards dropped files into the same
  // attach pipeline as a direct drop on the input. Accepts either a plain
  // File[] (legacy callers, no folder info) or a DropSplit captured at drop
  // time — folder entries are only detectable inside the drop event, so the
  // split travels with the files.
  export async function handleDroppedFiles(
    dropped: File[] | { files: File[]; folderFiles: File[] },
  ) {
    const { files, folderFiles } = Array.isArray(dropped)
      ? { files: dropped, folderFiles: [] }
      : dropped;
    if (files.length === 0 && folderFiles.length === 0) return;

    if (folderFiles.length > 0) {
      // Folders are path-only references — the agent reads them off the
      // host filesystem, which remote daemons and orchestrators cannot do.
      // Any folder in the drop rejects the WHOLE drop when host paths are
      // unavailable (files included).
      if (!canUseHostFilePaths()) {
        notify.error(m.chat_richInput_folderDropRemote_error());
        return;
      }
      for (const folder of folderFiles) {
        addFolderReference(folder);
      }
    }
    if (files.length > 0) {
      await processImageFiles(files);
    }
  }

  /**
   * Add a dropped folder as a path-only reference (local daemon only) —
   * the same folder-mention chip an @-mention inserts, so the send path
   * serializes the absolute host path into the message the same way
   * (`toPromptToken` folder case) and `getMentionContextItems()` carries it
   * as a context item. Never placed via `file.placeAttachment` (the daemon
   * rejects directories).
   *
   * The whole feature is predicated on the absolute host path: when the
   * Electron `getPathForFile` bridge is unavailable or returns '' (e.g.
   * dev:web), the folder is SKIPPED with a toast — a bare folder name would
   * serialize as a workspace-relative-looking mention that silently resolves
   * to the wrong directory (or nothing) on the daemon side.
   */
  function addFolderReference(folder: File) {
    const absolutePath =
      (
        window as unknown as { electronAPI?: { getPathForFile?: (f: File) => string } }
      ).electronAPI?.getPathForFile?.(folder) ?? '';
    if (!absolutePath) {
      logger.warn('Dropped folder has no resolvable absolute path; skipping', {
        name: folder.name,
      });
      notify.error(m.onboarding_promptStep_attachmentNoPath_error({ name: folder.name }));
      return;
    }
    // Windows-aware basename fallback ('\' or '/' separators).
    const label = folder.name || absolutePath.split(/[/\\]/).pop() || absolutePath;
    tiptap?.insertMention?.({
      // Same id convention as folder @-mentions (mention-system providers):
      // path-keyed, so two dropped folders sharing a basename stay distinct.
      id: `folder-${absolutePath}`,
      label,
      type: 'folder',
      uri: `devspace://folder/${encodeURIComponent(absolutePath)}`,
      meta: { path: absolutePath, fullPath: absolutePath },
    });
  }

  // Handle clipboard paste for files (images and non-images alike)
  async function handlePaste(e: ClipboardEvent) {
    const clipboard = e.clipboardData;
    if (!clipboard) return;

    const pastedFiles: File[] = [];
    for (const item of Array.from(clipboard.items ?? [])) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          pastedFiles.push(file);
        }
      }
    }

    // Some native paste events expose files without readable item entries.
    // The two lists normally describe the same files: use files only as a
    // fallback so one paste stages each attachment and its notification once.
    if (pastedFiles.length === 0) pastedFiles.push(...Array.from(clipboard.files ?? []));

    if (pastedFiles.length > 0) {
      e.preventDefault(); // Prevent default paste behavior for files
      await processImageFiles(pastedFiles);
    }
  }

  /**
   * Process dropped/pasted files: images become context items (attachment
   * flow), non-image files are placed into the workspace via the daemon.
   */
  async function processImageFiles(files: File[], signal = lifetimeAborter.signal) {
    if (disposed) return;
    // Images travel as attachment-reference blocks (monorepo#3338), so the
    // composer cap matches the daemon's 30 MiB reference-image limit. The
    // chief virtual workspace has no attachment registry — its images stay
    // inline, so it keeps the legacy 10 MB inline-frame cap.
    const imageFiles: File[] = [];
    const notified = new Set<'disabled' | 'limit'>();
    for (const file of files) {
      if (disposed) return;
      // Non-image files of ANY size are placed into the workspace via the
      // daemon (file.placeAttachment, PROTOCOL §5.9) and referenced by an
      // attachment block — never inlined, never dropped.
      if (!file.type.startsWith('image/')) {
        const rejected = fileAttachmentRejection(contextItems, fileAttachmentPolicy);
        if (rejected && fileAttachmentPolicy) {
          if (!notified.has(rejected)) {
            notified.add(rejected);
            notify.error(
              rejected === 'disabled'
                ? fileAttachmentPolicy.unavailableMessage
                : fileAttachmentPolicy.limitMessage,
            );
          }
          continue;
        }
        await placeNonImageFile(file);
        continue;
      }
      imageFiles.push(file);
    }

    if (disposed) return;
    const items = await imageFilesToContextItems(imageFiles, {
      maxBytes: imageMaxBytes,
      signal,
      announceSuccess: announceAddedImages,
    });
    if (disposed || signal.aborted) return;
    const admitted = admitImageItems(contextItems, items, imageMaxBytes);
    for (const item of admitted) {
      if (disposed) return;
      contextItems = [...contextItems, item];
      oncontextAdd?.(item);
    }
    return admitted.length > 0;
  }

  /**
   * Place a non-image attachment of any size into the workspace via the
   * daemon (`file.placeAttachment`, PROTOCOL §5.9) and hold the returned
   * `attachmentId` + metadata on a context item. The send path builds an
   * attachment-reference file block from the item — no bytes, no mentions,
   * no host paths in the message.
   *
   * Placement is sourcePath-only (never base64): the item is added
   * immediately in the `placing` state, then flips to `placed` or `failed`.
   * A failed item shows a retry affordance in the pill and blocks send until
   * retried or removed. The item carries one placement `idempotencyKey`
   * (`file.placeAttachment` keyed placement) for its whole attempt series, so a retry after a lost reply
   * replays the committed attachment instead of placing a duplicate.
   */
  async function placeNonImageFile(file: File) {
    if (disposed) return;
    const fileName =
      file.name === 'image.png' || file.name === 'image.jpg' || !file.name
        ? `pasted-file-${Date.now()}.${file.type.split('/')[1] || 'bin'}`
        : file.name;

    const sourcePath = sourcePathForFile(file);

    const mimeType = file.type || undefined;
    const itemId = `attachment-pending-${Date.now()}-${fileName}`;
    const contextItem: ContextItem = {
      id: itemId,
      type: 'file',
      label: fileName,
      description: m.chat_richInput_fileTypeSize_description({
        type: file.type || m.chat_richInput_unknownType_fallback(),
        size: formatFileSize(file.size),
      }),
      path: fileName,
      attachmentMimeType: mimeType,
      attachmentSize: file.size,
      placementStatus: 'placing',
      sourcePath,
      placementIdempotencyKey: mintPlacementIdempotencyKey(),
    };
    contextItems = [...contextItems, contextItem];

    await runPlacement(itemId);
  }

  /**
   * Run (or re-run, on retry) `file.placeAttachment` for a staged context
   * item using its captured `sourcePath` (transport-aware: the data arm
   * carries the bytes when the backend is remote). Mutates the item's
   * placement status in place: `placing` → `placed` (with attachment
   * metadata) or `failed` (pill shows retry; send stays blocked).
   */
  async function runPlacement(itemId: string) {
    if (disposed) return;
    const item = contextItems.find((i) => i.id === itemId);
    if (!item) return;

    const patchItem = (patch: Partial<ContextItem>) => {
      if (disposed) return;
      contextItems = contextItems.map((i) => (i.id === itemId ? { ...i, ...patch } : i));
    };

    if (!workspace?.id || !item.sourcePath) {
      // No resolvable source path (e.g. pasted bytes without a backing file)
      // or no workspace — placement cannot proceed without a source to read.
      logger.error('Attachment placement not possible', {
        fileName: item.label,
        hasWorkspace: !!workspace?.id,
        hasSourcePath: !!item.sourcePath,
      });
      patchItem({ placementStatus: 'failed' });
      notify.error(m.chat_richInput_attachmentPlaceFailed_error({ name: item.label }));
      return;
    }

    // Staged items (modal/onboarding) may predate the key — mint once here
    // and keep it on the item so every later retry reuses it.
    const idempotencyKey = item.placementIdempotencyKey ?? mintPlacementIdempotencyKey();
    patchItem({
      placementStatus: 'placing',
      placementError: undefined,
      placementProgress: undefined,
      placementIdempotencyKey: idempotencyKey,
    });
    const aborter = new AbortController();
    placementAborters.set(itemId, aborter);
    try {
      const result = await placeAttachmentViaTransport(
        workspace.id,
        item.label,
        {
          sourcePath: item.sourcePath,
          mimeType: item.attachmentMimeType,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        },
        (fraction) => patchItem({ placementProgress: fraction }),
        aborter.signal,
      );

      if (disposed || aborter.signal.aborted) return;
      patchItem({
        placementStatus: 'placed',
        placementProgress: undefined,
        label: result.fileName,
        path: result.path,
        attachmentId: result.attachmentId,
        attachmentMimeType: result.mimeType ?? item.attachmentMimeType,
        attachmentSize: result.size,
      });
      const placed = contextItems.find((i) => i.id === itemId);
      if (placed) oncontextAdd?.(placed);
      if (disposed) return;
      logger.debug('Placed attachment in workspace', {
        fileName: result.fileName,
        attachmentId: result.attachmentId,
        size: result.size,
      });
      notify.success(m.chat_richInput_addedFile_toast({ name: result.fileName }));
    } catch (error) {
      if (disposed) return;
      if (isPlacementCancellation(error, aborter.signal)) {
        // User removed the attachment mid-upload — the item is already gone
        // and the daemon session was aborted; no failure UI.
        logger.debug('Attachment placement cancelled', { fileName: item.label });
        return;
      }
      logger.error('Failed to place attachment', { fileName: item.label, error });
      const detail = extractPlacementErrorDetail(error);
      patchItem({
        placementStatus: 'failed',
        placementError: detail,
        placementProgress: undefined,
      });
      notify.error(
        detail
          ? m.chat_richInput_attachmentPlaceFailedDetail_error({ name: item.label, detail })
          : m.chat_richInput_attachmentPlaceFailed_error({ name: item.label }),
      );
    } finally {
      placementAborters.delete(itemId);
    }
  }

  // Set up ResizeObserver to track parent panel height. The observer delivers
  // an initial callback on observe() with the current size, so no synchronous
  // clientHeight read (forced reflow) is needed here — and the effect must not
  // read parentPanelHeight, or every resize would tear down and recreate it.
  $effect(() => {
    if (!containerRef) return;

    const parentPanel = containerRef.closest('.group\\/panel') as HTMLElement | null;
    if (!parentPanel) return;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === parentPanel) {
          parentPanelHeight = entry.contentRect.height;
        }
      }
    });
    resizeObserver.observe(parentPanel);

    return () => {
      resizeObserver.disconnect();
    };
  });

  onMount(() => {
    // Note: Selection changes from editors (CodeEditor/Monaco) are synced to the
    // multi-panel-context Redux store via ChatPanel which watches editor:selection-change events.
  });

  // Listen for global model picker shortcut (Cmd+Alt+.)
  $effect(() => {
    if (typeof window === 'undefined') return;

    const handleOpenModelPicker = () => {
      if (!panelFocused) return;
      modelPickerRef?.open();
    };

    window.addEventListener('chat:open-model-picker', handleOpenModelPicker);

    return () => {
      window.removeEventListener('chat:open-model-picker', handleOpenModelPicker);
    };
  });

  $effect(() => {
    if (typeof window === 'undefined') return;

    const handleEnhancePromptEvent = () => {
      if (panelFocused) void handleEnhancePrompt();
    };
    const handleAttachContextEvent = () => {
      if (panelFocused && containerRef) void contextPickerRef?.open(containerRef);
    };
    const handleAttachFilesEvent = () => {
      if (panelFocused) handleFileSelect();
    };

    window.addEventListener('chat:enhance-prompt', handleEnhancePromptEvent);
    window.addEventListener('chat:attach-context', handleAttachContextEvent);
    window.addEventListener('chat:attach-files', handleAttachFilesEvent);

    return () => {
      window.removeEventListener('chat:enhance-prompt', handleEnhancePromptEvent);
      window.removeEventListener('chat:attach-context', handleAttachContextEvent);
      window.removeEventListener('chat:attach-files', handleAttachFilesEvent);
    };
  });

  // Track the last owning workspace ID for local change detection.
  let lastWorkspaceId = $state<string | undefined>(undefined);

  // Keep the local workspace snapshot aligned with the owning component prop;
  // workspace identity is supplied by the route/component boundary.
  $effect(() => {
    if (workspace?.id && workspace.id !== lastWorkspaceId) {
      lastWorkspaceId = workspace.id;
    }
  });

  // Resize handlers - double-click to reset to auto-expand mode
  function handleResizeDoubleClick() {
    containerHeight = null; // Reset to auto-expand mode
  }

  function startResize(e: MouseEvent) {
    isResizing = true;
    initialY = e.clientY;
    // Use current rendered height as starting point
    initialHeight = containerRef?.offsetHeight ?? MIN_HEIGHT;
    e.preventDefault();
  }

  function handleResize(e: MouseEvent) {
    if (!isResizing) return;

    // In edit mode, handle is at bottom so dragging down increases height
    // Otherwise, handle is at top so dragging up increases height
    const deltaY = editMode ? e.clientY - initialY : initialY - e.clientY;
    const newHeight = Math.max(
      MIN_HEIGHT,
      Math.min(maxComposerHeight ?? MAX_HEIGHT_ABSOLUTE, initialHeight + deltaY),
    );
    containerHeight = newHeight;
  }

  function stopResize() {
    isResizing = false;
  }

  function handleFocusIn() {
    isComposerFocused = true;
  }

  function handleFocusOut(event: FocusEvent) {
    const nextTarget = event.relatedTarget;
    if (!(nextTarget instanceof Node) || !containerRef?.contains(nextTarget)) {
      isComposerFocused = false;
    }
  }

  // Add global mouse event listeners for resize
  $effect(() => {
    if (isResizing) {
      const handleMouseMove = (e: MouseEvent) => handleResize(e);
      const handleMouseUp = () => stopResize();

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };
    }
  });

  function openContextFlyout() {
    restoreContextTrigger = false;
    contextFlyoutOpen = true;
  }

  function closeContextFlyout() {
    restoreContextTrigger = true;
    contextFlyoutOpen = false;
  }

  $effect(() => {
    if (!contextFlyoutOpen) return;
    return pushEscapeLayer(closeContextFlyout);
  });

  // While enhancing, the editor is locked, so its own Escape handler never
  // runs; a shared layer routes Escape to this composer (#5758).
  $effect(() => {
    if (!isEnhancing) return;
    return registerEnhancingComposer(() => containerRef, handleCancelEnhance);
  });

  $effect(() => {
    // The embedded body is the direct child of the owning Popover surface.
    const content = contextFlyoutRef?.parentElement;
    const trigger = contextFlyoutTrigger;
    if (!contextFlyoutOpen || !content || !trigger) return;
    function updatePlacement() {
      const anchor = trigger!.getBoundingClientRect();
      const horizontalRoom = Math.max(anchor.left, window.innerWidth - anchor.right);
      // Bits flips horizontally but cannot shift a side flyout across its anchor.
      // When neither side fits, vertical placement preserves the shared gutters.
      contextFlyoutSide =
        horizontalRoom - OVERLAY_VIEWPORT_GUTTER - contextFlyoutGap < content!.offsetWidth
          ? 'bottom'
          : 'right';
    }
    updatePlacement();
    const observer = new ResizeObserver(updatePlacement);
    observer.observe(content);
    observer.observe(trigger);
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  });

  const promptActionGroups = $derived.by((): StackedMenuGroup[] => {
    const groups: StackedMenuGroup[] = [
      {
        id: 'context',
        items: [
          {
            id: 'add-context',
            icon: faAt,
            label: m.chat_contextPicker_addContext_ariaLabel(),
            shortcut: '@',
          },
          {
            id: 'attach-files',
            icon: faPaperclip,
            label: m.chat_richInput_attachFiles_label(),
            shortcut: '⇧⌘A',
            onSelect: handleFileSelect,
          },
        ],
      },
    ];

    if (enhanceAvailable) {
      groups.push({
        id: 'enhance',
        items: [
          isEnhancing
            ? {
                id: 'stop-enhancing',
                icon: faXmark,
                label: m.chat_richInput_stopEnhancing_label(),
                shortcut: 'Esc',
                onSelect: handleCancelEnhance,
              }
            : enhancementUndoValue !== null
              ? {
                  id: 'undo-enhance',
                  icon: faRotateLeft,
                  label: m.chat_richInput_undoEnhance_label(),
                  onSelect: handleUndoEnhance,
                }
              : {
                  id: 'enhance-prompt',
                  icon: faWandMagicSparkles,
                  label: m.chat_richInput_enhancePrompt_label(),
                  shortcut: '⌘/',
                  disabled: value.trim().length < 3,
                  onSelect: () => void handleEnhancePrompt(),
                },
        ],
      });
    }

    return groups;
  });

  const buttonMode = $derived<'send' | 'queue' | 'stop'>(
    !showStopButton ? 'send' : canSend ? 'queue' : 'stop',
  );
  const buttonLabel = $derived(
    editMode
      ? m.chat_richInput_saveAndResend_label()
      : buttonMode === 'stop'
        ? m.chat_richInput_stopStreaming_ariaLabel()
        : buttonMode === 'queue'
          ? busyLabel
          : m.chat_richInput_sendMessage_ariaLabel(),
  );
  // The disabled button passes hover to the tooltip's trigger wrapper, so the reason is reachable.
  const showSendDisabledReason = $derived(
    !!sendDisabledTooltip && buttonMode === 'send' && !editMode && !disabled && !canSend,
  );
  const buttonTooltipLabel = $derived(
    showSendDisabledReason && sendDisabledTooltip
      ? sendDisabledTooltip
      : buttonMode === 'stop'
        ? m.chat_richInput_stop_label()
        : buttonMode === 'queue'
          ? busyLabel
          : editMode
            ? m.chat_richInput_saveAndResend_label()
            : m.chat_richInput_send_label(),
  );
</script>

<svelte:window onkeydowncapture={handleMicEscape} />

<div
  bind:this={containerRef}
  class={cn(
    'relative rich-input-container flex flex-col overflow-hidden rounded-(--radius-large) border border-border bg-surface-2 shadow-none p-2 text-card-foreground transition-[box-shadow,color,min-height] duration-spring-fast ease-spring-fast motion-reduce:transition-none',
    isAutoExpand
      ? 'transition-[border-color,background-color,box-shadow,min-height]'
      : 'transition-[border-color,background-color,box-shadow]',
    edgeDocked && 'px-0',
  )}
  style={composerStyle}
  ondragenter={externalDropTarget ? undefined : handleDragEnter}
  ondragleave={externalDropTarget ? undefined : handleDragLeave}
  ondragover={externalDropTarget ? undefined : handleDragOver}
  ondrop={externalDropTarget ? undefined : handleDrop}
  onpaste={handlePaste}
  onfocusin={handleFocusIn}
  onfocusout={handleFocusOut}
  onmouseenter={() => (isComposerHovered = true)}
  onmouseleave={() => (isComposerHovered = false)}
  role="region"
  aria-label={m.chat_richInput_dropSupport_ariaLabel()}
  data-testid="message-input"
  data-ring-state={ringState}
>
  <!-- Drop zone overlay -->
  {#if isDragging}
    <div
      class="absolute inset-0 z-20 flex items-center justify-center rounded-(--radius-large) border border-dashed border-primary-ink bg-primary/5 pointer-events-none"
    >
      <div class="flex flex-col items-start gap-2 text-left text-primary-ink">
        <Fa icon={faPaperclip} class="w-6 h-6" />
        <span class="text-sm font-medium">{m.chat_richInput_dropFiles_label()}</span>
      </div>
    </div>
  {/if}

  <!-- Resize Handle - at bottom when in edit mode, top otherwise. Double-click to reset to auto-expand -->
  <Button
    variant="plain"
    class="app-resize-handle resize-handle absolute left-1/2 z-10 h-4 w-12 -translate-x-1/2 opacity-0 pointer-events-none group-[.focused]/panel:opacity-100 group-[.focused]/panel:pointer-events-auto {editMode
      ? 'bottom-[-0.5px] translate-y-1/2'
      : 'top-[-0.5px] -translate-y-1/2'}"
    data-resize-axis="y"
    data-resize-indicator="short"
    data-resizing={isResizing}
    onmousedown={startResize}
    ondblclick={handleResizeDoubleClick}
    aria-label={m.chat_richInput_resize_ariaLabel()}
    tabindex={-1}
  ></Button>

  <!-- A bounded composer scrolls draft and attachments together, keeping actions visible. -->
  <div class={maxComposerHeight !== undefined ? 'min-h-6 flex-1 overflow-y-auto' : 'contents'}>
    {#if renderAttachments}
      {@render renderAttachments(contextItems)}
    {/if}
    {#if !renderAttachments && renderCustomAttachments}
      <!-- Keep the controller/dialog mounted even when the attachment row becomes empty. -->
      <div
        class={cn(
          'min-w-0',
          contextItems.some((item) => customContextAttachmentIds.includes(item.id)) &&
            `pt-1 ${contentInsetClasses}`,
        )}
      >
        {@render renderCustomAttachments()}
      </div>
    {/if}
    <!-- Non-image context items and selections - shown above editor when present -->
    {#if !renderAttachments && nonImageItems.some((item) => !customContextAttachmentIds.includes(item.id))}
      <div
        class="flex min-w-0 items-center gap-1 overflow-x-auto pt-1 scrollbar-none {contentInsetClasses}"
        style="-ms-overflow-style: none; scrollbar-width: none;"
      >
        {#each nonImageItems.filter((item) => !customContextAttachmentIds.includes(item.id)) as item (item.id)}
          {#if item.type === 'selection' && item.content}
            <TooltipRich side="top" align="start" maxWidth="24rem" delayDuration={300}>
              {#snippet children()}
                <ContextChip
                  type="selection"
                  label={item.label}
                  maxLabelWidth="120px"
                  removable
                  onRemove={() => removeContextItem(item.id)}
                />
              {/snippet}
              {#snippet content()}
                <Header size={6}>{m.chat_richInput_selectedText_label()}</Header>
                <div class="mt-1 text-xs whitespace-pre-wrap max-w-80 overflow-auto line-clamp-6">
                  {item.content}
                </div>
              {/snippet}
            </TooltipRich>
          {:else if item.type === 'file' && (item.file || item.imageData || item.attachmentId || item.placementStatus)}
            <!-- Non-image file with chip preview (placed attachments render
               from their registry metadata — no File handle, no bytes).
               Staged/placing/failed items render their placement state. -->
            <AttachmentPreview
              id={item.id}
              name={item.label}
              type={item.file?.type || item.imageMimeType || item.attachmentMimeType || ''}
              size={item.file?.size ?? item.attachmentSize}
              file={item.file}
              imageData={item.imageData}
              imageMimeType={item.imageMimeType}
              onRemove={removeContextItem}
              placementStatus={item.placementStatus}
              placementProgress={item.placementProgress}
              placementError={item.placementError}
              onRetry={(id) => void runPlacement(id)}
              variant="chip"
            />
          {:else}
            <!-- Other context items (notes, folders, etc.) -->
            <ContextChip
              type={item.type}
              label={item.label}
              maxLabelWidth="120px"
              removable
              onRemove={() => removeContextItem(item.id)}
            />
          {/if}
        {/each}
      </div>
    {/if}

    <!-- TipTap Editor replacing textarea so mentions render as pills -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="editor-wrapper relative min-h-6 cursor-text {isAutoExpand
        ? 'flex-1 overflow-y-auto'
        : 'flex-1 overflow-hidden'} {editMode ? 'pr-5' : ''}"
      class:placeholder-hidden={!showPlaceholder}
      onclick={() => tiptap?.focus()}
    >
      <TipTapEditor
        bind:this={tiptap}
        class={isAutoExpand ? '' : 'h-full overflow-y-auto'}
        editorClassName={cn('text-sm! leading-5!', editorClassName)}
        minHeight={20}
        maxHeight={isAutoExpand ? 9999 : 9999}
        {autoFocus}
        {value}
        {placeholder}
        {reactivePlaceholder}
        disabled={disabled || isEnhancing}
        editableWhileDisabled={editableWhileDisabled && !isEnhancing}
        {inputLocked}
        {screenReferences}
        {screenInsertions}
        {screenInterim}
        {screenSpeechActive}
        {onCompositionChange}
        {onUserTextInput}
        {onScreenReferencesEdited}
        onScreenInsertionApplied={(id, text) => {
          if (disposed) return;
          value = text;
          onScreenInsertionApplied?.(id, text);
        }}
        workspace={workspace ?? undefined}
        skills={composerSkills}
        {slashCommands}
        skillsLoading={composerSkillsLoading}
        skillsError={composerSkillsError}
        slashEmptyLabel={remoteSkillsCopy.emptyLabel}
        slashNotice={remoteSkillsCopy.notice}
        unavailableSkillTitle={remoteSkillsCopy.unavailableTitle}
        onSkillsRetry={() => {
          if (!workspace?.id) return;
          if (skillsMachine && agentId) {
            appStore.dispatch(loadAgentSkillsRequested(workspace.id, agentId));
          } else {
            appStore.dispatch(loadSkillsRequested(workspace.id));
          }
        }}
        onUpdate={(text, change) => {
          handleCancelEnhance();
          if (
            enhancementUndoValue !== null &&
            enhancedPromptValue !== null &&
            text !== enhancedPromptValue
          ) {
            enhancementUndoValue = null;
            enhancedPromptValue = null;
          }
          updateValue(text, change);
          // Update inline images state for send button reactivity
          hasInlineImages = (tiptap?.getInlineImages?.() ?? []).length > 0;
        }}
        onSubmit={handleSubmit}
        onForceSubmit={handleForceSubmit}
        onEscape={isEnhancing ? handleCancelEnhance : editMode ? oncancel : undefined}
        {onHistoryPrev}
        {onHistoryNext}
        autocompleteContext={editMode ? null : autocompleteContext}
        onSelectionChange={(selectedText) => (editorSelection = selectedText)}
        onMentionSelect={(item) => {
          // Mentions are already rendered as chips in the editor
          // Don't add them to the context header - that's only for:
          // - Currently open file/note in main panel
          // - Selected text
          // Just log for debugging
          logger.debug('Mention selected:', item);
        }}
      />

      {#if isEnhancing}
        <div class="shimmer-overlay-wrapper">
          <div class="shimmer-overlay"></div>
        </div>
      {/if}
    </div>

    <!-- Image attachments - shown below editor in Slack-style thumbnail row -->
    {#if !renderAttachments && imageAttachments.length > 0}
      <div
        class="flex min-w-0 items-center gap-2 overflow-x-auto py-1 scrollbar-none {contentInsetClasses}"
        style="-ms-overflow-style: none; scrollbar-width: none;"
      >
        {#each imageAttachments as item (item.id)}
          <AttachmentPreview
            id={item.id}
            name={item.label}
            type={item.file?.type || item.imageMimeType || ''}
            size={item.file?.size}
            file={item.file}
            imageData={item.imageData}
            imageMimeType={item.imageMimeType}
            onRemove={removeContextItem}
            onEdit={editableImageType(item) && !disabled && !inputLocked
              ? (id) => void editImageAttachment(id)
              : undefined}
            variant="thumbnail"
          />
        {/each}
      </div>
    {/if}
  </div>
  <!-- Hidden file input - accepts any file type -->
  <Input bind:ref={fileInput} type="file" multiple class="hidden" onchange={handleFileChange} />
  <!-- Action Bar -->
  <div
    class="action-bar mt-1 flex shrink-0 items-center justify-between gap-2 pb-0 {actionBarEndClassName} pt-0 text-muted-foreground transition-opacity duration-spring-fast ease-spring-fast motion-reduce:transition-none {contentInsetClasses}"
    data-chat-input-action-bar
  >
    <div class="flex items-center gap-2 min-w-0" data-chat-input-primary-actions>
      <ModelPicker
        bind:this={modelPickerRef}
        {selectedModel}
        providerId={selectedProviderId}
        variant="ghost-light"
        size="xs"
        triggerClass="relative -left-2 font-medium text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-4"
        isLocked={isModelLocked}
        confirmModelChange={confirmModelSwitch}
        deferUpdate={isStreaming}
        workspaceId={workspace?.id}
        {agentId}
        portal
        updateGlobalStore
        showReasoning
        reasoningDisabled={disabled}
        onModelChange={(newModel, pick) => {
          // The picker and its guarded mutator own the session operation.
          // This callback only mirrors its local selection (including rollback).
          localProviderId = pick?.providerId ? normalizeProviderId(pick.providerId) : undefined;
          userChangedModel = true;
          lastNotifiedModel = newModel;
          selectedModel = newModel;
          onmodelChange?.(newModel);
        }}
      />

      <!-- Context picker stays mounted for its popover API; its trigger lives in the action menu. -->
      <ContextPickerButton
        bind:this={contextPickerRef}
        panels={availablePanels}
        selections={availableSelections}
        {workspace}
        {disabled}
        currentAgentId={agentId}
        onToggle={handleTogglePanel}
        onToggleSelection={handleToggleSelection}
        onInsertMention={(mention) => tiptap?.insertMention(mention)}
        renderTrigger={false}
      />
      {#if footerStatus}{@render footerStatus()}{/if}
    </div>

    <div class="flex min-w-0 shrink-0 items-center gap-1.5" data-chat-input-submit-actions>
      {#if composerActions}
        {@render composerActions()}
      {:else}
        <div class="relative inline-block">
          <Menu.Root
            bind:open={promptActionsOpen}
            onOpenChange={(open) => {
              if (open) insertingContextMention = false;
              else contextFlyoutOpen = false;
            }}
          >
            <Menu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="ghost-light"
                  size="icon-sm"
                  {disabled}
                  aria-label={m.ui_breadcrumb_more_label()}
                  data-testid="prompt-actions-trigger"
                >
                  <Fa icon={faPlus} size={16} class="size-4" />
                </Button>
              {/snippet}
            </Menu.Trigger>
            <Menu.Content
              align="end"
              side="top"
              class="w-60"
              onInteractOutside={(event) => {
                if (event.target instanceof Node && contextFlyoutRef?.contains(event.target)) {
                  event.preventDefault();
                }
              }}
              onCloseAutoFocus={(event) => {
                if (insertingContextMention) event.preventDefault();
              }}
            >
              {#each promptActionGroups as group, index (group.id)}
                {#if index > 0}<Menu.Separator />{/if}
                <Menu.Group>
                  {#each group.items as item (item.id)}
                    {#if item.id === 'add-context'}
                      <Popover.Root bind:open={contextFlyoutOpen}>
                        <Menu.Item
                          bind:ref={contextFlyoutTrigger}
                          aria-haspopup="dialog"
                          aria-expanded={contextFlyoutOpen}
                          aria-controls={contextFlyoutOpen ? contextFlyoutId : undefined}
                          onSelect={(event) => {
                            event.preventDefault();
                            openContextFlyout();
                          }}
                          onpointermove={(event) => {
                            if (event.pointerType === 'mouse' && !contextFlyoutOpen) {
                              openContextFlyout();
                            }
                          }}
                          onkeydown={(event) => {
                            if (event.key !== 'ArrowRight') return;
                            event.preventDefault();
                            openContextFlyout();
                          }}
                        >
                          {#snippet leading()}
                            <Fa icon={faAt} size={16} class="size-4 text-muted-foreground" />
                          {/snippet}
                          <span class="min-w-0 flex-1">{item.label}</span>
                          <span class="ml-5 flex h-lh shrink-0 items-center" aria-hidden="true">
                            <ShortcutChip>@</ShortcutChip>
                          </span>
                          <Menu.Indicator state="submenu" />
                        </Menu.Item>
                        <Popover.Content
                          id={contextFlyoutId}
                          customAnchor={contextFlyoutTrigger}
                          role="dialog"
                          aria-label={m.chat_contextPicker_selectPanels_ariaLabel()}
                          aria-describedby={`${contextFlyoutId}-description`}
                          side={contextFlyoutSide}
                          sideOffset={contextFlyoutGap}
                          align="start"
                          class="flex w-80 max-h-(--bits-popover-content-available-height) flex-col p-0"
                          onCloseAutoFocus={(event) => {
                            event.preventDefault();
                            if (restoreContextTrigger && promptActionsOpen) {
                              contextFlyoutTrigger?.focus();
                            }
                          }}
                          onkeydown={(event) => {
                            // Text inputs keep Left for moving the caret.
                            if (
                              event.key !== 'ArrowLeft' ||
                              event.target instanceof HTMLInputElement
                            )
                              return;
                            event.preventDefault();
                            closeContextFlyout();
                          }}
                        >
                          <ContextPickerButton
                            bind:bodyRef={contextFlyoutRef}
                            panels={availablePanels}
                            selections={availableSelections}
                            {workspace}
                            {disabled}
                            currentAgentId={agentId}
                            onToggle={handleTogglePanel}
                            onToggleSelection={handleToggleSelection}
                            onInsertMention={async (mention) => {
                              // The picker calls onPick synchronously; let both focus scopes
                              // unmount before placing the mention and caret in the editor.
                              await tick();
                              tiptap?.insertMention(mention);
                            }}
                            onPick={() => {
                              insertingContextMention = true;
                              contextFlyoutOpen = false;
                              promptActionsOpen = false;
                            }}
                            renderTrigger={false}
                            descriptionId={`${contextFlyoutId}-description`}
                            embedded
                          />
                        </Popover.Content>
                      </Popover.Root>
                    {:else}
                      <Menu.CommandItem
                        icon={item.icon}
                        label={item.label}
                        shortcut={item.shortcut}
                        disabled={item.disabled}
                        onSelect={item.onSelect}
                      />
                    {/if}
                  {/each}
                </Menu.Group>
              {/each}
            </Menu.Content>
          </Menu.Root>
        </div>

        {#if screenshotAvailable}
          <DockComposerCapturePicker
            surface="chat"
            state={{
              captureMode: screenshotMode,
              captureModes: screenshotModes,
              capturePending: !!screenshotRequest && !screenshotReview,
              captureRevision: screenshotRevision,
              captureTooltip:
                screenshotRequest && !screenshotReview
                  ? m.dock_composer_capturePending_label()
                  : undefined,
            }}
            labels={screenshotLabels}
            disabled={disabled || inputLocked || !!screenshotReview}
            onCapture={() => void takeScreenshot(screenshotMode)}
            onSelect={(mode) => void takeScreenshot(mode)}
            browserLabel={browserCapturePage ? m.dock_composer_captureBrowser_label() : undefined}
            onBrowser={() => void takeBrowserScreenshot()}
          />
        {/if}
        {#if micTranscribing}
          <TooltipShortcut
            label={m.chat_richInput_micCancelTranscribing_label()}
            side="top"
            portalTarget={tooltipPortalTarget}
          >
            <Button
              variant="ghost-light"
              size="icon-sm"
              onclick={handleMicCancelTranscription}
              onmousedown={handleMicMouseDown}
              aria-label={m.chat_richInput_micCancelTranscribing_label()}
              data-testid="composer-mic-button"
            >
              <IntentMarkLoader size={14} />
            </Button>
          </TooltipShortcut>
        {:else if micRecording}
          <TooltipShortcut
            label={m.chat_richInput_micStop_label()}
            shortcut="Escape"
            side="top"
            portalTarget={tooltipPortalTarget}
          >
            <DictationStopButton
              onclick={handleMicClick}
              onmousedown={handleMicMouseDown}
              aria-label={m.chat_richInput_micStop_label()}
              data-testid="composer-mic-button"
            />
          </TooltipShortcut>
        {:else if $effectiveVoiceEngine$ !== 'unavailable'}
          <TooltipShortcut
            label={m.chat_richInput_micStart_label()}
            side="top"
            portalTarget={tooltipPortalTarget}
          >
            <Button
              variant="ghost-light"
              size="icon-sm"
              {disabled}
              onclick={handleMicClick}
              onmousedown={handleMicMouseDown}
              aria-label={m.chat_richInput_micStart_label()}
              aria-pressed="false"
              data-testid="composer-mic-button"
            >
              <Fa icon={faMicrophone} size="sm" />
            </Button>
          </TooltipShortcut>
        {/if}
      {/if}
      {#if editMode}
        <div class="absolute right-2 top-2">
          <TooltipShortcut
            label={m.chat_richInput_cancel_label()}
            shortcut="Escape"
            side="top"
            portalTarget={tooltipPortalTarget}
          >
            <Button
              variant="ghost-light"
              size="icon-xs"
              aria-label={m.chat_richInput_cancel_label()}
              onclick={() => oncancel?.()}
            >
              <Fa icon={faXmark} size="sm" />
            </Button>
          </TooltipShortcut>
        </div>
      {/if}
      {#if beforeSendAction && !editMode}
        {@render beforeSendAction()}
      {/if}
      <TooltipShortcut
        label={buttonTooltipLabel}
        shortcut={buttonMode === 'stop' || showSendDisabledReason ? undefined : $sendShortcut$}
        secondary={buttonMode === 'queue' && onforcesubmit && $forceSendShortcut$
          ? {
              label: steerFirst
                ? m.chat_richInput_queueMessage_ariaLabel()
                : forceSendHintLabel($forceSendSteers$),
              shortcut: $forceSendShortcut$,
            }
          : undefined}
        side="top"
        portalTarget={tooltipPortalTarget}
      >
        <Button
          variant="primary"
          size="icon-sm"
          iconOnly
          onclick={buttonMode === 'stop' ? () => onstop?.() : handleSubmit}
          disabled={buttonMode === 'stop'
            ? disabled
            : disabled || inputLocked || !canSend || isEnhancing}
          aria-label={buttonLabel}
          data-mode={buttonMode}
          aria-busy={submitPending || undefined}
          data-pending={submitPending || undefined}
          data-testid="composer-submit-button"
        >
          {#key buttonMode === 'stop'}
            <span
              class="flex items-center"
              transition:safeDisclosureTransition={{ axis: 'x', tier: 'fast' }}
            >
              {#if buttonMode === 'stop'}
                <span class="size-3 rounded-[3px] bg-current" aria-hidden="true"></span>
              {:else}
                <ArrowUpIcon size={19} weight="regular" aria-hidden="true" />
              {/if}
            </span>
          {/key}
        </Button>
      </TooltipShortcut>
    </div>
  </div>
</div>

<!-- Mid-conversation model/provider switch confirmation -->
<ModelSwitchConfirmDialog
  open={modelSwitchDialog !== null}
  isProviderChange={modelSwitchDialog?.isProviderChange ?? false}
  fromModelLabel={modelSwitchDialog?.fromModelLabel ?? ''}
  toModelLabel={modelSwitchDialog?.toModelLabel ?? ''}
  fromProviderName={modelSwitchDialog?.fromProviderName ?? ''}
  toProviderName={modelSwitchDialog?.toProviderName ?? ''}
  fromProviderId={modelSwitchDialog?.fromProviderId ?? ''}
  toProviderId={modelSwitchDialog?.toProviderId ?? ''}
  onConfirm={() => settleModelSwitchDialog(true)}
  onCancel={() => settleModelSwitchDialog(false)}
/>

{#if screenshotReview}
  {#key screenshotReview.id}
    <ChatScreenshotEditor
      id={screenshotReview.id}
      workspaceId={workspace?.id ?? ''}
      agentId={agentId ?? ''}
      pixels={screenshotReview.pixels}
      maxBytes={imageMaxBytes}
      name={screenshotReview.name}
      onAttach={screenshotReview.replaceId ? replaceImageAttachment : attachScreenshot}
      onDelete={screenshotReview.replaceId ? deleteEditedImage : cancelScreenshot}
      onClose={screenshotReview.replaceId ? () => (screenshotReview = null) : undefined}
      onFocusReturn={() => void restoreComposerFocus()}
    />
  {/key}
{/if}

<style>
  .rich-input-container {
    position: relative;
  }

  .editor-wrapper :global(.tiptap-editor p.is-editor-empty:first-child::before),
  .editor-wrapper :global(.tiptap-editor p.is-empty:first-child::before) {
    transition: opacity var(--spring-slow) var(--spring-slow-ease);
  }

  .editor-wrapper.placeholder-hidden :global(.tiptap-editor p.is-editor-empty:first-child::before),
  .editor-wrapper.placeholder-hidden :global(.tiptap-editor p.is-empty:first-child::before) {
    opacity: 0;
  }

  /* Shimmer overlay for enhancement loading state */
  .shimmer-overlay-wrapper {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .shimmer-overlay {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: linear-gradient(
      90deg,
      transparent,
      color-mix(in srgb, var(--color-card) 80%, transparent),
      transparent
    );
    background-size: 200% 100%;
    animation: shimmer calc(var(--spring-slow) * 8) var(--spring-slow-ease) infinite;
    pointer-events: none;
    overflow: hidden;
    z-index: 1;
  }

  @keyframes shimmer {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(100%);
    }
  }

  @container style(--motion-reduced: 1) {
    .editor-wrapper :global(.tiptap-editor p.is-editor-empty:first-child::before),
    .editor-wrapper :global(.tiptap-editor p.is-empty:first-child::before) {
      transition: none;
    }

    .shimmer-overlay {
      animation: none;
      opacity: 0.5;
      transform: none;
    }
  }
</style>
