<script lang="ts">
  /* eslint-disable max-lines -- Correlated queue-mutation ownership keeps legacy callback consumers and Redux callers on one public component boundary. */
  import {
    projectPendingSubmissions,
    queueDisplayBlocksMutation,
    type PendingQueueDisplayRow,
  } from '$store/renderer/slices/pending-submissions/pending-submissions-projection';
  import { queuePresentationMessages, queuePresentationLabel } from './queued-message-presentation';
  import { queuedCaptureDisplay, queuedCaptureGroup } from './queued-capture-presentation';
  import { USER_MESSAGE_TEXT_CLASS } from './user-message-surface';
  import {
    findQueuedMessageForEdit,
    isQueuedMessageReadyForBatch,
    queuedMessagePermissions,
  } from '$lib/utils/queued-message-permissions';
  import { hasParsedMention, mentionTokensToText } from '$lib/services/mentions/registry';
  import {
    presentQueuedMessageText,
    stripCollaboratorSenderPreamble,
    type CollaboratorSenderAttribution,
  } from '$lib/utils/collaborator-sender-attribution';
  import Fa from 'svelte-fa';
  import { faCheck, faArrowUp } from '@fortawesome/free-solid-svg-icons';
  import ArrowUUpLeftIcon from 'phosphor-svelte/lib/ArrowUUpLeftIcon';
  import QueuedMessageActions from './QueuedMessageActions.svelte';
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import { onDestroy, tick } from 'svelte';
  import { readable, writable } from 'svelte/store';
  import { Spring } from '$lib/motion';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { beforeFollowBottomMutation } from '$lib/utils/smartScroll';
  import type { MessageAuthor, QueuedMessage } from '$shared/types';
  import * as authorship from '$lib/utils/message-authorship';
  import type {
    QueuedMessageMutation,
    QueuedMessageMutationOperation,
    QueuedMessageMutationResult,
    QueuedMessageSendOutcome,
  } from '$store/renderer/slices/agent-queue/agent-queue-types';
  import {
    queuedMessageMutationConsumed,
    queuedMessageMutationRequested,
    queuedMessageMutationsReleased,
  } from '$store/renderer/slices/agent-queue/agent-queue-slice';
  import { selectQueuedMessageMutations } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import { Button } from '$lib/components/ui/button';
  import CopyButton from '$lib/components/ui/CopyButton.svelte';
  import { Textarea } from '$lib/components/ui/textarea';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import TipTapEditor from './input/TipTapEditor.svelte';
  import QueuedMessageAttachments from './QueuedMessageAttachments.svelte';
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import PrincipalAvatar from '$lib/components/ui/PrincipalAvatar.svelte';
  import { openWorkspaceAttachment } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { observeAttachmentImageUrl } from './attachment-image-url';
  import {
    canonicalImageMimeType,
    isSupportedImageMimeType,
  } from './input/image-attachment-format';
  import { store as appStore } from '$store/renderer/store';
  import {
    selectAgentCanSteer,
    selectForceSendSteersAgent,
  } from '$features/agent-steer/agent-steer-selectors';
  import { sendQueuedMessagesNowRequested } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { getWorkspaceRouteContext } from '$lib/utils/workspace-route-context';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';
  import {
    cancelQueuedMessageRowMotion,
    captureQueuedMessageRowMotion,
    queuedMessageRowTransition,
  } from './queued-message-row-motion';

  const QUEUE_ACTION_CLUSTER_CLASS =
    'pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity duration-spring-fast ease-spring-fast group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 motion-reduce:transition-none';

  interface Props {
    messages: QueuedMessage[];
    /** Presentation only. Confirmed messages still own counts, identities and permissions. */
    displayRows?: PendingQueueDisplayRow[];
    disabled?: boolean;
    agentId?: string;
    workspaceId?: string;
    onsenddelivered?: (messageId: string) => void;
    onedit?: (
      messageId: string,
      content: string,
      editing?: boolean,
    ) => Promise<{ success: boolean; error?: string }>;
    onremove?: (messageId: string) => void;
    onsendnow?: (
      messageId: string,
      mode?: 'steer',
    ) => QueuedMessageSendOutcome | void | Promise<QueuedMessageSendOutcome | void>;
    /**
     * Show the Steer row action. Store-backed lists derive it from the agent
     * (`agentSteer: 1`, busy and `steerable`); this overrides it.
     */
    canSteer?: boolean;
    /**
     * Override whether `chat.force-send` steers queued messages (used by
     * non-store-backed previews/tests; store-backed lists read Redux state).
     */
    forceSendSteers?: boolean;
    onsendall?: (messageIds: string[]) => Promise<QueuedMessageSendOutcome | void>;
    onclearall?: (messageIds: string[]) => Promise<void>;
    ondone?: () => void;
    /**
     * Local queue attribution (multiplayer w2). `null` disables local fallback
     * in a single-member workspace. Portable author snapshots remain visible
     * independently. Otherwise a user-authored entry renders its own `author`
     * projection, or — on a daemon that stamps `fromPrincipalId` only — the
     * transcript author this map resolves it to.
     */
    authors?: ReadonlyMap<string, MessageAuthor> | null;
    /**
     * The admitted principal used for authorization; never inferred from presence.
     * Null keeps all mutations disabled until identity is verified.
     */
    ownPrincipalId?: string | null;
    /** Presence identity affects attribution display only. */
    presentationPrincipalId?: string | null;
    ownerPrincipalId?: string | null;
    /** Predicted preamble for the viewer's own sends, used before the daemon serves their author. */
    ownSender?: CollaboratorSenderAttribution | null;
    isHostOwner?: boolean;
  }

  let {
    messages = [],
    displayRows,
    disabled = false,
    agentId,
    workspaceId: queueWorkspaceId,
    onsenddelivered,
    onedit,
    onremove,
    onsendnow,
    canSteer: canSteerOverride,
    forceSendSteers: forceSendSteersOverride,
    onsendall,
    onclearall,
    ondone,
    authors = null,
    ownPrincipalId = null,
    presentationPrincipalId = ownPrincipalId,
    ownerPrincipalId = null,
    ownSender = null,
    isHostOwner = false,
  }: Props = $props();

  const routeWorkspaceId = getWorkspaceRouteContext()?.workspaceId ?? undefined;
  // The Dock has no workspace-route context; its queue already supplies the
  // authoritative workspace used by the existing attachment resolver/viewer.
  const workspaceId = $derived(queueWorkspaceId ?? routeWorkspaceId);

  const rows = $derived(displayRows ?? projectPendingSubmissions(undefined, messages).queue);
  const displayMessages = $derived(queuePresentationMessages(rows));
  const singleMessage = $derived(displayMessages.length === 1 ? displayMessages[0] : undefined);
  const batchBlocked = $derived(queueDisplayBlocksMutation(rows));
  function mutationBlocked(id: string) {
    return queueDisplayBlocksMutation(rows, id);
  }
  const storeBacked = agentId !== undefined;
  const consumerId = crypto.randomUUID();
  const agentIdStore = writable(agentId ?? '');
  const queueWorkspaceIdStore = writable(queueWorkspaceId ?? '');
  const mutations$ = storeBacked
    ? selectQueuedMessageMutations(agentIdStore, queueWorkspaceIdStore)
    : readable<QueuedMessageMutation[]>([]);
  const continuations = new Map<string, (result: QueuedMessageMutationResult) => void>();
  let disposed = false;
  let lifecycleGeneration = 0;
  onDestroy(() => {
    disposed = true;
    lifecycleGeneration += 1;
  });
  $effect(() => {
    agentIdStore.set(agentId ?? '');
  });
  $effect(() => {
    queueWorkspaceIdStore.set(queueWorkspaceId ?? '');
  });
  $effect(() => {
    void agentId;
    void queueWorkspaceId;
    if (!storeBacked) return;
    return () => {
      lifecycleGeneration += 1;
      appStore.dispatch(queuedMessageMutationsReleased(consumerId));
      for (const resolve of continuations.values()) resolve({ status: 'cancelled' });
      continuations.clear();
    };
  });
  $effect(() => {
    for (const entry of $mutations$) {
      if (entry.consumerId !== consumerId || entry.status === 'pending') continue;
      const resolve = continuations.get(entry.requestId);
      continuations.delete(entry.requestId);
      appStore.dispatch(queuedMessageMutationConsumed(consumerId, entry.requestId));
      resolve?.({
        status: entry.status,
        ...(entry.sendOutcome ? { sendOutcome: entry.sendOutcome } : {}),
        ...(entry.error !== undefined ? { error: entry.error } : {}),
      });
    }
  });
  const pendingSendIds = $derived(
    new Set(
      $mutations$
        .filter((entry) => entry.kind === 'sendNow' && entry.status === 'pending')
        .map((entry) => entry.messageId),
    ),
  );

  function dispatchMutation(
    messageId: string,
    operation: QueuedMessageMutationOperation,
  ): Promise<QueuedMessageMutationResult> {
    const targetAgentId = agentId;
    const targetWorkspaceId = queueWorkspaceId;
    if (!targetAgentId || !targetWorkspaceId) return Promise.resolve({ status: 'cancelled' });
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      continuations.set(requestId, resolve);
      appStore.dispatch(
        queuedMessageMutationRequested({
          requestId,
          consumerId,
          workspaceId: targetWorkspaceId,
          agentId: targetAgentId,
          messageId,
          operation,
        }),
      );
    });
  }

  const canMutateEdit = $derived(storeBacked || onedit !== undefined);
  const canSendNow = $derived(storeBacked || onsendnow !== undefined);
  const canSendAll = $derived(
    onsendall !== undefined || (storeBacked && !!agentId && !!queueWorkspaceId),
  );
  const agentCanSteer$ = storeBacked ? selectAgentCanSteer(agentIdStore) : readable(false);
  const canSteer = $derived(canSendNow && (canSteerOverride ?? $agentCanSteer$));

  function shouldSteerForceSend(): boolean {
    if (forceSendSteersOverride !== undefined) return canSteer && forceSendSteersOverride;
    if (!storeBacked || !agentId) return false;
    return selectForceSendSteersAgent.select(appStore.state, agentId);
  }

  async function runSendAll(ids: string[]): Promise<QueuedMessageSendOutcome | void> {
    if (onsendall) return onsendall(ids);
    if (!storeBacked || !agentId || !queueWorkspaceId) return undefined;
    const outcome = await appStore.dispatch(
      sendQueuedMessagesNowRequested(agentId, queueWorkspaceId, [...ids]),
    );
    if (outcome === 'delivered') onsenddelivered?.(ids[0]);
    return outcome;
  }

  async function runEdit(
    messageId: string,
    content: string,
    editing: boolean,
  ): Promise<{ success: boolean; error?: string }> {
    if (!storeBacked) return onedit ? onedit(messageId, content, editing) : { success: true };
    const result = await dispatchMutation(messageId, { kind: 'edit', content, editing });
    return {
      success: result.status === 'succeeded',
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
  }

  type SendNowStepResult =
    { cancelled: true } | { cancelled: false; outcome: QueuedMessageSendOutcome | void };

  async function runSendNowStep(messageId: string, mode?: 'steer'): Promise<SendNowStepResult> {
    if (!storeBacked) {
      const outcome = await (mode ? onsendnow?.(messageId, mode) : onsendnow?.(messageId));
      return { cancelled: false, outcome };
    }
    const result = await dispatchMutation(messageId, {
      kind: 'sendNow',
      ...(mode ? { mode } : {}),
    });
    if (result.status === 'cancelled') return { cancelled: true };
    if (result.status === 'failed')
      throw new Error(result.error || m.agent_chatSend_sendNowRejected_error());
    return { cancelled: false, outcome: result.sendOutcome };
  }
  function permissions(message: QueuedMessage | undefined) {
    const confirmed = message && messages.find((entry) => entry.id === message.id);
    return queuedMessagePermissions(confirmed, ownPrincipalId, ownerPrincipalId, isHostOwner);
  }

  function hasMessageActions(message: QueuedMessage): boolean {
    const perms = permissions(message);
    return (
      perms.edit ||
      perms.remove ||
      (perms.sendNow && (canSendNow || canSteer || (singleMessage !== undefined && !!onsendall)))
    );
  }

  function canStartEdit(message: QueuedMessage) {
    return (
      permissions(message).edit &&
      !mutationBlocked(message.id) &&
      !(message.editing && message.editingMessageId && message.editingMessageId !== message.id)
    );
  }

  let editingId = $state<string | null>(null);
  let conflictedDrafts = $state<
    Array<{ id: string; content: string; pendingOperationId?: number }>
  >([]);
  let editContent = $state('');
  // Raw stored content: hold release on cancel sends it back byte-identical.
  let editOriginalContent = $state('');
  // What the editor starts from: the stored content minus the daemon's
  // collaborator sender preamble, which the daemon re-applies on save.
  let editPresentedContent = $state('');
  let editStartedProgrammatically = $state(false);
  let editTextarea = $state<HTMLTextAreaElement>();
  let editRichEditor = $state<TipTapEditor>();
  let editRichContainer = $state<HTMLDivElement>();
  const editHasMembers = $derived(hasParsedMention(editPresentedContent, 'preview', 'member'));

  /** Display/edit copy of queued text; the queued entry itself is never changed. */
  function presentedQueuedText(
    message: Pick<QueuedMessage, 'messageMetadata' | 'author'>,
    text: string,
  ): string {
    const presented = presentQueuedMessageText(message, text, ownerPrincipalId);
    const author = message.author as { principalId?: string } | null | undefined;
    if (presented !== text || !ownSender || author?.principalId !== ownSender.author.principalId)
      return presented;
    return stripCollaboratorSenderPreamble(text, ownSender);
  }
  type EditOperation = { messageId: string; token: number; releasing: boolean };
  let editOperationSequence = 0;
  let activeEditOperation: EditOperation | null = null;
  let pendingFocusRestore: { messageId: string; element: HTMLElement } | null = null;
  let expanded = $state(true);
  let showAll = $state(false);
  let bodyHeight = $state(0);
  let viewportHeight = $state(0);
  let viewport = $state<HTMLDivElement>();
  let previewExpander = $state<HTMLButtonElement | null>(null);
  let disclosureButton = $state<HTMLButtonElement | null>(null);
  const previewHeight = new Spring(0, 'moderate');
  let heightInitialized = false;
  const clipped = $derived(!showAll && bodyHeight > Math.min(viewportHeight, 144) + 1);
  let sendStates = $state<Record<string, 'sending' | QueuedMessageSendOutcome | undefined>>({});
  /** Rows whose in-flight send-now is a steer, so the Steer button shows the spinner. */
  let steeringIds = $state<Record<string, true | undefined>>({});
  let bulkAction = $state<'send' | 'clear' | null>(null);
  let bulkError = $state<string | null>(null);
  const queueSending = $derived(
    bulkAction === 'send' || messages.some((message) => isSending(message.id)),
  );
  const busy = $derived(
    bulkAction !== null ||
      Object.values(sendStates).some((state) => state === 'sending' || state === 'delivered'),
  );
  let readinessTime = $state(Date.now());
  $effect(() => {
    if (!messages.some((message) => message.holdKind !== undefined)) return;
    readinessTime = Date.now();
    const timer = setInterval(() => {
      readinessTime = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });
  const readyIds = $derived(
    messages
      .filter(
        (message) =>
          permissions(message).sendNow &&
          isQueuedMessageReadyForBatch(message, readinessTime) &&
          message.id !== editingId &&
          !isSending(message.id),
      )
      .map((message) => message.id),
  );
  const removableIds = $derived(
    messages.filter((message) => permissions(message).remove).map((message) => message.id),
  );
  let previousMessageCount = $state(0);
  const contentId = $derived(`queued-messages-content-${messages[0]?.id ?? 'empty'}`);
  const headerLabel = $derived(queuePresentationLabel(messages.length, queueSending));
  const rowElements = new Map<string, HTMLElement>();
  let sendErrors = $state<Record<string, string | undefined>>({});
  const sendingIds = new Set<string>();

  $effect(() => {
    if (!bodyHeight) return;
    void previewHeight.set(showAll ? bodyHeight : Math.min(bodyHeight, 144), {
      instant: !heightInitialized,
    });
    heightInitialized = true;
  });

  function expandPreview() {
    showAll = true;
  }

  async function collapsePreview() {
    showAll = false;
    void previewHeight.set(Math.min(bodyHeight, 144), { instant: true });
    if (viewport) viewport.scrollTop = 0;
    await tick();
    // Make the replacement control available before moving focus to it.
    if (viewport) viewportHeight = viewport.clientHeight;
    await tick();
    (previewExpander ?? disclosureButton)?.focus({ preventScroll: true });
  }

  function toggleExpanded() {
    if (!expanded) {
      showAll = false;
      // The disclosure measures its target before the next resize delivery.
      // Discard the full preview's tween so reopening starts at the compact size.
      void previewHeight.set(Math.min(bodyHeight, 144), { instant: true });
    }
    expanded = !expanded;
  }

  function revealFocusedMessage(target: HTMLElement) {
    if (!clipped || !viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const targetBounds = target.getBoundingClientRect();
    const visibleBottom = Math.min(
      bounds.bottom,
      previewExpander?.getBoundingClientRect().top ?? bounds.bottom,
    );
    if (
      viewport.scrollTop === 0 &&
      targetBounds.top >= bounds.top &&
      targetBounds.bottom <= visibleBottom
    )
      return;
    showAll = true;
    void tick().then(() => {
      if (viewport && target.isConnected) {
        viewport.scrollTop += Math.max(
          0,
          target.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom,
        );
      }
    });
  }

  function readySendIds(): string[] {
    const now = Date.now();
    return messages
      .filter(
        (message) =>
          permissions(message).sendNow &&
          isQueuedMessageReadyForBatch(message, now) &&
          message.id !== editingId &&
          !mutationBlocked(message.id) &&
          !isSending(message.id),
      )
      .map((message) => message.id);
  }

  async function handleBulkAction(action: 'send' | 'clear') {
    if (disabled || busy || batchBlocked || (action === 'send' ? !canSendAll : !onclearall)) return;
    const ids = action === 'send' ? readySendIds() : [...removableIds];
    if (!ids.length) return;
    bulkAction = action;
    bulkError = null;
    if (action === 'send') for (const id of ids) sendStates[id] = 'sending';
    try {
      if (action === 'send') {
        const outcome = await runSendAll(ids);
        for (const id of ids)
          if (messages.some((entry) => entry.id === id)) sendStates[id] = outcome ?? undefined;
        if (outcome === 'queued' || outcome === 'quarantined') expanded = true;
      } else {
        await onclearall!(ids);
      }
    } catch (error) {
      for (const id of ids) if (action === 'send') delete sendStates[id];
      bulkError =
        action === 'send'
          ? m.chat_queuedMessages_sendFailed_error({
              error: error instanceof Error ? error.message : String(error),
            })
          : m.chat_queuedMessages_clearFailed_error({
              error: error instanceof Error ? error.message : String(error),
            });
    } finally {
      bulkAction = null;
    }
  }

  async function handleSteerBatch(ids: string[]) {
    if (!canSendNow || disabled || busy || batchBlocked || ids.length === 0) return;
    const generation = lifecycleGeneration;
    bulkAction = 'send';
    bulkError = null;
    for (const id of ids) {
      sendingIds.add(id);
      sendStates[id] = 'sending';
      steeringIds[id] = true;
      delete sendErrors[id];
    }
    const clearRemaining = (remaining: string[]) => {
      for (const id of remaining) {
        delete sendStates[id];
        delete steeringIds[id];
        sendingIds.delete(id);
      }
    };
    const isStale = () => disposed || lifecycleGeneration !== generation;
    try {
      for (let index = 0; index < ids.length; index++) {
        if (isStale()) {
          clearRemaining(ids.slice(index));
          break;
        }
        if (index > 0 && (disabled || batchBlocked || !shouldSteerForceSend())) {
          clearRemaining(ids.slice(index));
          break;
        }
        const id = ids[index];
        const entry = messages.find((message) => message.id === id);
        if (
          !entry ||
          !permissions(entry).sendNow ||
          !isQueuedMessageReadyForBatch(entry) ||
          entry.id === editingId ||
          mutationBlocked(id)
        ) {
          delete sendStates[id];
          delete steeringIds[id];
          sendingIds.delete(id);
          continue;
        }
        try {
          const step = await runSendNowStep(id, 'steer');
          if (isStale() || step.cancelled) {
            clearRemaining(ids.slice(index));
            break;
          }
          const { outcome } = step;
          if (outcome === 'delivered') onsenddelivered?.(id);
          if (messages.some((message) => message.id === id)) sendStates[id] = outcome ?? undefined;
          if (outcome === 'queued' || outcome === 'quarantined') {
            expanded = true;
            clearRemaining(ids.slice(index + 1));
            break;
          }
        } catch (error) {
          if (isStale()) {
            clearRemaining(ids.slice(index));
            break;
          }
          if (messages.some((message) => message.id === id)) {
            delete sendStates[id];
            sendErrors[id] = m.chat_queuedMessages_sendFailed_error({
              error: error instanceof Error ? error.message : String(error),
            });
          }
          expanded = true;
          clearRemaining(ids.slice(index + 1));
          break;
        } finally {
          sendingIds.delete(id);
          delete steeringIds[id];
        }
      }
    } finally {
      bulkAction = null;
      for (const id of ids) {
        sendingIds.delete(id);
        delete steeringIds[id];
      }
    }
  }

  function isSending(id: string) {
    return sendStates[id] === 'sending' || sendStates[id] === 'delivered' || pendingSendIds.has(id);
  }

  $effect(() => {
    const ids = new Set(messages.map((message) => message.id));
    for (const id of Object.keys(sendStates)) {
      if (!ids.has(id)) delete sendStates[id];
    }
    for (const id of Object.keys(sendErrors)) {
      if (!ids.has(id)) delete sendErrors[id];
    }
  });

  async function handleSendNow(id: string, mode?: 'steer') {
    const message = messages.find((entry) => entry.id === id);
    if (
      !canSendNow ||
      disabled ||
      bulkAction ||
      !message ||
      !permissions(message).sendNow ||
      mutationBlocked(id) ||
      message.editing ||
      editingId === id ||
      sendingIds.has(id) ||
      isSending(id)
    )
      return;
    const generation = lifecycleGeneration;
    sendingIds.add(id);
    sendStates[id] = 'sending';
    if (mode) steeringIds[id] = true;
    delete sendErrors[id];
    try {
      const step = await runSendNowStep(id, mode);
      if (disposed || lifecycleGeneration !== generation || step.cancelled) {
        delete sendStates[id];
        return;
      }
      const { outcome } = step;
      if (outcome === 'delivered') onsenddelivered?.(id);
      if (messages.some((entry) => entry.id === id)) sendStates[id] = outcome ?? undefined;
      if (outcome === 'queued' || outcome === 'quarantined') expanded = true;
    } catch (error) {
      if (disposed || lifecycleGeneration !== generation) {
        delete sendStates[id];
        return;
      }
      if (messages.some((entry) => entry.id === id)) {
        delete sendStates[id];
        sendErrors[id] = m.chat_queuedMessages_sendFailed_error({
          error: error instanceof Error ? error.message : String(error),
        });
        expanded = true;
      }
    } finally {
      sendingIds.delete(id);
      delete steeringIds[id];
    }
  }

  function registerRow(node: HTMLElement, messageId: string) {
    rowElements.set(messageId, node);
    return {
      update(nextId: string) {
        if (nextId === messageId) return;
        rowElements.delete(messageId);
        messageId = nextId;
        rowElements.set(messageId, node);
      },
      destroy() {
        if (rowElements.get(messageId) === node) rowElements.delete(messageId);
        cancelQueuedMessageRowMotion(node);
      },
    };
  }

  function beginRowMotion(messageId: string | null): () => void {
    const row = messageId ? rowElements.get(messageId) : undefined;
    return row ? captureQueuedMessageRowMotion(row) : () => {};
  }

  async function animateRowMutation(messageId: string | null, mutate: () => void) {
    const play = beginRowMotion(messageId);
    mutate();
    await tick();
    play();
  }

  function beginEditOperation(messageId: string, releasing = false) {
    const operation = { messageId, token: ++editOperationSequence, releasing };
    activeEditOperation = operation;
    return operation;
  }

  function ownsEditOperation(operation: EditOperation) {
    return activeEditOperation === operation && editingId === operation.messageId;
  }

  function finishEditOperation(operation: EditOperation) {
    if (!ownsEditOperation(operation)) return false;
    activeEditOperation = null;
    return true;
  }

  function clearEditState(operation?: EditOperation) {
    if (operation && !ownsEditOperation(operation)) return false;
    editingId = null;
    editContent = '';
    editOriginalContent = '';
    editPresentedContent = '';
    editStartedProgrammatically = false;
    activeEditOperation = null;
    pendingFocusRestore = null;
    return true;
  }

  function preserveConflictedDraft(pendingOperationId?: number) {
    if (editingId) {
      conflictedDrafts = [
        ...conflictedDrafts.filter((draft) => draft.id !== editingId),
        { id: editingId, content: editContent, pendingOperationId },
      ];
    }
    clearEditState();
  }

  // Queue events may release or drain a row before its save/cancel reply. Keep
  // that draft private until the reply settles, without blocking another editor.
  function settleDetachedEdit(operation: EditOperation, success: boolean) {
    if (!conflictedDrafts.some((draft) => draft.pendingOperationId === operation.token))
      return false;
    conflictedDrafts = conflictedDrafts.flatMap((draft) => {
      if (draft.pendingOperationId !== operation.token) return [draft];
      return success ? [] : [{ id: draft.id, content: draft.content }];
    });
    return true;
  }

  function preserveServerConflict(error: string | undefined, operation: EditOperation) {
    if (settleDetachedEdit(operation, false)) return true;
    if (!ownsEditOperation(operation) || !error?.includes('queued edit conflict:')) return false;
    preserveConflictedDraft();
    return true;
  }

  async function clearOwnedEditState(operation: EditOperation) {
    if (settleDetachedEdit(operation, true)) return false;
    if (!ownsEditOperation(operation)) return false;
    let cleared = false;
    await animateRowMutation(operation.messageId, () => {
      cleared = clearEditState(operation);
    });
    return cleared;
  }

  // A newly appearing queue starts open. Count changes in a non-empty queue
  // preserve the user's disclosure choice, including while collapsed.
  $effect(() => {
    const count = rows.length;
    if (previousMessageCount === 0 && count > 0) {
      expanded = true;
      showAll = false;
      bulkError = null;
    }
    previousMessageCount = count;
  });

  $effect(() => {
    if (editingId && !findQueuedMessageForEdit(messages, editingId)) {
      preserveConflictedDraft(
        activeEditOperation?.releasing ? activeEditOperation.token : undefined,
      );
    }
  });

  $effect.pre(() => {
    displayRows;
    messages;
    const messageId = editingId;
    const textarea = editTextarea;
    const richEditor = editRichEditor;
    const input = textarea ?? editRichContainer?.querySelector<HTMLElement>('[role="textbox"]');
    const mutationNode = input ?? rowElements.values().next().value;
    const bottomMutation = mutationNode ? beforeFollowBottomMutation(mutationNode) : null;
    const settleBottom = () => {
      bottomMutation?.request();
      bottomMutation?.settle();
    };
    if (!messageId || !input || document.activeElement !== input) {
      void tick().then(settleBottom);
      return;
    }
    const selectionStart = textarea?.selectionStart;
    const selectionEnd = textarea?.selectionEnd;
    const restore = { messageId, element: input };
    pendingFocusRestore = restore;
    void tick().then(() => {
      settleBottom();
      if (pendingFocusRestore !== restore) return;
      pendingFocusRestore = null;
      if (editingId !== messageId || !input.isConnected) return;
      if (textarea && editTextarea === textarea) {
        if (document.activeElement !== textarea) textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(selectionStart!, selectionEnd!);
      } else if (richEditor === editRichEditor && document.activeElement !== input) {
        richEditor?.focus();
      }
    });
  });

  let lightboxOpen = $state(false);
  let lightboxImageUrl = $state('');
  let lightboxImageName = $state('');
  let lightboxOpenerElement: HTMLButtonElement | null = $state(null);

  let referenceImageUrls = $state<Record<string, string | null>>({});
  let referenceImageFailures = $state<Record<string, true>>({});
  let imageWorkspaceId: string | undefined;
  const referenceImageObservers = new Map<string, ReturnType<typeof observeAttachmentImageUrl>>();
  $effect(() => {
    if (imageWorkspaceId !== workspaceId) {
      referenceImageUrls = {};
      referenceImageFailures = {};
      imageWorkspaceId = workspaceId;
    }
    if (!workspaceId) return;
    for (const message of displayMessages) {
      for (const block of [
        ...(message.imageBlocks ?? []),
        ...(message.deliveryGroups?.flatMap((group) => group.imageBlocks ?? []) ?? []),
      ]) {
        const attachmentId = block.attachmentId;
        if (
          !attachmentId ||
          (block.mimeType && !isSupportedImageMimeType(block.mimeType)) ||
          referenceImageObservers.has(attachmentId)
        )
          continue;
        referenceImageObservers.set(
          attachmentId,
          observeAttachmentImageUrl(workspaceId, attachmentId, (url) => {
            referenceImageUrls[attachmentId] = url;
            if (url) delete referenceImageFailures[attachmentId];
            else referenceImageFailures[attachmentId] = true;
          }),
        );
      }
    }
    return () => {
      for (const observer of referenceImageObservers.values()) observer.dispose();
      referenceImageObservers.clear();
    };
  });

  function queuedImageSrc(block: NonNullable<QueuedMessage['imageBlocks']>[number]): string | null {
    if (block.attachmentId) {
      return referenceImageUrls[block.attachmentId] ?? null;
    }
    if (block.data && block.mimeType)
      return `data:${canonicalImageMimeType(block.mimeType)};base64,${block.data}`;
    return null;
  }

  // Retry failed reference images when the connection returns.
  function handleReferenceImageError(
    block: NonNullable<QueuedMessage['imageBlocks']>[number],
    src: string,
  ) {
    const attachmentId = block.attachmentId;
    if (!attachmentId || referenceImageUrls[attachmentId] !== src) return;
    referenceImageFailures[attachmentId] = true;
    console.warn('Attachment thumbnail failed to load', { attachmentId, url: src });
    referenceImageObservers.get(attachmentId)?.imageFailed();
  }

  function openImageLightbox(
    block: NonNullable<QueuedMessage['imageBlocks']>[number],
    openerElement: HTMLButtonElement,
    index: number,
  ) {
    const src = queuedImageSrc(block);
    if (!src) return;
    lightboxImageUrl = src;
    lightboxImageName = m.chat_chatMessage_attachedImage_alt({ number: formatInteger(index + 1) });
    lightboxOpenerElement = openerElement;
    lightboxOpen = true;
  }

  function openQueuedFileAttachment(block: NonNullable<QueuedMessage['fileBlocks']>[number]) {
    if (!workspaceId) return;
    appStore.dispatch(openWorkspaceAttachment(workspaceId, block.attachmentId, block.fileName));
  }

  // Auto-resize textarea to fit content
  function autoResize(node: HTMLTextAreaElement) {
    const resize = () => {
      const play = beginRowMotion(editingId);
      node.style.height = 'auto';
      node.style.height = node.scrollHeight + 'px';
      play();
    };
    resize();
    node.addEventListener('input', resize);
    return {
      destroy() {
        node.removeEventListener('input', resize);
      },
    };
  }

  // Action to autofocus textarea when it appears
  function autofocusAction(node: HTMLTextAreaElement) {
    const frame = requestAnimationFrame(() => {
      // Preserve selection if the user reached the editor before this frame.
      if (document.activeElement === node) return;
      node.focus({ preventScroll: true });
      node.selectionStart = node.selectionEnd = node.value.length;
    });
    return { destroy: () => cancelAnimationFrame(frame) };
  }

  $effect(() => {
    const textarea = editTextarea;
    if (!textarea) return;
    const autofocus = autofocusAction(textarea);
    const resize = autoResize(textarea);
    return () => {
      autofocus.destroy();
      resize.destroy();
    };
  });

  $effect(() => {
    const richEditor = editRichEditor;
    if (!richEditor) return;
    const frame = requestAnimationFrame(() => richEditor.focusEnd());
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    bodyHeight;
    const input = editTextarea ?? editRichContainer?.querySelector<HTMLElement>('[role="textbox"]');
    if (!input) return;
    void tick().then(() => {
      if (input === document.activeElement) revealFocusedMessage(input);
    });
  });

  async function startEdit(message: QueuedMessage, programmatic = false) {
    if (
      !canStartEdit(message) ||
      disabled ||
      bulkAction ||
      isSending(message.id) ||
      activeEditOperation ||
      editingId === message.id
    )
      return;
    expanded = true;
    const operation = beginEditOperation(message.id);
    await animateRowMutation(message.id, () => {
      editStartedProgrammatically = programmatic;
      editingId = message.id;
      editPresentedContent = presentedQueuedText(message, message.content);
      editContent = editPresentedContent;
      editOriginalContent = message.content;
    });
    if (!ownsEditOperation(operation)) return;
    if (mutationBlocked(message.id)) {
      await clearOwnedEditState(operation);
      return;
    }

    // STAB-27: Engage hold immediately (editing:true) so the message isn't
    // dequeued mid-edit. If the message is already gone (race with drain),
    // the backend will error and we'll handle gracefully.
    if (canMutateEdit) {
      try {
        const result = await runEdit(message.id, message.content, true);
        if (!result.success) {
          if (preserveServerConflict(result.error, operation)) return;
          // Message was already dequeued - clear edit state
          // TODO STAB-27: Drop content into composer as draft instead of losing it
          console.warn('Failed to hold queued message for editing:', result.error);
          await clearOwnedEditState(operation);
          return;
        }
      } catch (error) {
        // IPC/network failure - clear edit state
        console.error('Exception while engaging hold for queued message edit:', error);
        await clearOwnedEditState(operation);
        return;
      }
    }
    finishEditOperation(operation);
  }

  async function cancelEdit() {
    if (
      activeEditOperation ||
      !editingId ||
      mutationBlocked(editingId) ||
      !permissions(findQueuedMessageForEdit(messages, editingId)).edit
    )
      return;
    const wasProgrammatic = editStartedProgrammatically;
    const operation = beginEditOperation(editingId, true);
    const originalContent = editOriginalContent;

    // STAB-27: Release hold with original content (editing:false) BEFORE clearing edit state
    // so if the release fails, we stay in edit mode and the user can retry
    if (canMutateEdit) {
      try {
        const result = await runEdit(operation.messageId, originalContent, false);
        if (!result.success) {
          if (preserveServerConflict(result.error, operation)) return;
          // Release failed - stay in edit mode
          console.error('Failed to release queued message hold on cancel:', result.error);
          finishEditOperation(operation);
          return;
        }
      } catch (error) {
        // IPC/network failure - stay in edit mode
        console.error('Exception while releasing queued message hold on cancel:', error);
        if (settleDetachedEdit(operation, false)) return;
        finishEditOperation(operation);
        return;
      }
    }

    // Only clear edit state after successful release
    const cleared = await clearOwnedEditState(operation);

    if (cleared && wasProgrammatic) ondone?.();
  }

  async function saveEdit() {
    if (
      activeEditOperation ||
      !editingId ||
      mutationBlocked(editingId) ||
      !permissions(findQueuedMessageForEdit(messages, editingId)).edit
    )
      return;
    if (editingId && editContent.trim()) {
      const wasProgrammatic = editStartedProgrammatically;
      const operation = beginEditOperation(editingId, true);
      // An unchanged body saves the stored content, so the entry keeps its
      // daemon-applied sender preamble without relying on re-annotation.
      const newContent =
        editContent.trim() === editPresentedContent.trim()
          ? editOriginalContent
          : editContent.trim();

      // STAB-27: Save with edited content and release hold (editing:false triggers self-drain)
      // Do this BEFORE clearing edit state so if it fails, we stay in edit mode
      if (canMutateEdit) {
        try {
          const result = await runEdit(operation.messageId, newContent, false);
          if (!result.success) {
            if (preserveServerConflict(result.error, operation)) return;
            // Save failed - stay in edit mode
            console.error('Failed to save queued message edit:', result.error);
            finishEditOperation(operation);
            return;
          }
        } catch (error) {
          // IPC/network failure - stay in edit mode
          console.error('Exception while saving queued message edit:', error);
          if (settleDetachedEdit(operation, false)) return;
          finishEditOperation(operation);
          return;
        }
      }

      // Only clear edit state after successful save
      const cleared = await clearOwnedEditState(operation);

      if (cleared && wasProgrammatic) ondone?.();
    } else if (editingId) {
      await cancelEdit();
    }
  }

  function handleEditBlur(event: FocusEvent) {
    const input = event.target as HTMLElement;
    if (editRichContainer?.contains(event.relatedTarget as Node | null)) return;
    const restore = pendingFocusRestore;
    const isOwnedReorderBlur =
      restore?.element === input && restore.messageId === editingId && !event.relatedTarget;
    if (isOwnedReorderBlur) return;
    if (restore?.element === input) pendingFocusRestore = null;
    void saveEdit();
  }

  function handleRemove(id: string) {
    if (
      disabled ||
      bulkAction ||
      mutationBlocked(id) ||
      !permissions(messages.find((message) => message.id === id)).remove ||
      isSending(id) ||
      sendingIds.has(id)
    )
      return;
    if (storeBacked) void dispatchMutation(id, { kind: 'remove' });
    else onremove?.(id);
  }

  function handleDisplayKeydown(event: KeyboardEvent, message: QueuedMessage) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void handleSendNow(message.id, shouldSteerForceSend() ? 'steer' : undefined);
    } else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      void startEdit(message);
    } else if (event.key === 'Delete' && !disabled) {
      event.preventDefault();
      handleRemove(message.id);
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void saveEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      void cancelEdit();
    }
  }

  /**
   * Exposed function for parent components to programmatically start editing
   * the last queued message (e.g., when user presses Up arrow in chat input).
   * Returns true if editing was started, false if no messages to edit.
   */
  export function editLastMessage(): boolean {
    const last = messages.findLast(canStartEdit);
    if (!last || disabled || activeEditOperation || editingId === last.id || isSending(last.id))
      return false;
    void startEdit(last, true);
    return true;
  }

  /**
   * Exposed function for parent composers when the user triggers `chat.force-send`
   * on a blank input. Sends ready queued messages immediately, respecting steer
   * vs. interrupt based on whether steer is supported and enabled.
   */
  export function forceSendQueued(): boolean {
    if (disabled || busy || batchBlocked) return false;
    const ids = readySendIds();
    if (ids.length === 0) return false;
    if (shouldSteerForceSend()) {
      if (!canSendNow) return false;
      if (ids.length === 1) {
        void handleSendNow(ids[0], 'steer');
        return true;
      }
      void handleSteerBatch(ids);
      return true;
    }
    if (ids.length === 1) {
      if (canSendNow) {
        void handleSendNow(ids[0]);
        return true;
      }
      if (onsendall) {
        void handleBulkAction('send');
        return true;
      }
      return false;
    }
    if (canSendAll) {
      void handleBulkAction('send');
      return true;
    }
    if (canSendNow) {
      void handleSendNow(ids[0]);
      return true;
    }
    return false;
  }
</script>

{#snippet messageActions(message: QueuedMessage)}
  <QueuedMessageActions
    permissions={permissions(message)}
    editDisabled={bulkAction !== null || isSending(message.id) || !canStartEdit(message)}
    sendDisabled={bulkAction !== null ||
      isSending(message.id) ||
      !!message.editing ||
      mutationBlocked(message.id) ||
      (!canSendNow && (busy || batchBlocked || readyIds.length === 0))}
    removeDisabled={bulkAction !== null ||
      isSending(message.id) ||
      mutationBlocked(message.id) ||
      (!storeBacked && !onremove && batchBlocked)}
    sending={sendStates[message.id] === 'sending' && !steeringIds[message.id]}
    steering={sendStates[message.id] === 'sending' && !!steeringIds[message.id]}
    sendLabel={!canSendNow ? m.chat_queuedMessages_sendAll_ariaLabel() : undefined}
    sendTooltip={!canSendNow ? m.chat_queuedMessages_sendAll_label() : undefined}
    onedit={() => {
      void startEdit(message);
    }}
    onsendnow={canSendNow
      ? () => {
          void handleSendNow(message.id);
        }
      : singleMessage && onsendall
        ? () => {
            void handleBulkAction('send');
          }
        : undefined}
    onsteer={canSteer
      ? () => {
          void handleSendNow(message.id, 'steer');
        }
      : undefined}
    onremove={() => {
      if (storeBacked || onremove) handleRemove(message.id);
      else if (singleMessage && onclearall) void handleBulkAction('clear');
    }}
  />
{/snippet}

{#snippet editActions(message: QueuedMessage)}
  <Button
    variant="ghost-light"
    size="icon-xs"
    iconOnly
    class="-my-1"
    aria-label={m.chat_queuedMessages_save_tooltip()}
    disabled={mutationBlocked(message.id)}
    onclick={saveEdit}
    onpointerdown={(event) => event.preventDefault()}
    tooltip={m.chat_queuedMessages_save_tooltip()}
  >
    <Fa icon={faCheck} class="w-3 h-3" />
  </Button>
  <Button
    variant="ghost-light"
    size="icon-xs"
    iconOnly
    class="-my-1"
    aria-label={m.chat_queuedMessages_cancel_tooltip()}
    disabled={mutationBlocked(message.id)}
    onclick={cancelEdit}
    onpointerdown={(event) => event.preventDefault()}
    tooltip={m.chat_queuedMessages_cancel_tooltip()}
  >
    <ArrowUUpLeftIcon size={16} weight="regular" aria-hidden="true" />
  </Button>
{/snippet}

{#each conflictedDrafts.filter((draft) => draft.pendingOperationId === undefined) as draft (draft.id)}
  <div
    class="border-b border-border p-3 space-y-2"
    data-testid="queued-draft-conflict"
    data-conflict-message-id={draft.id}
  >
    <p class="type-caption text-warning-ink" role="status">
      {m.chat_queuedMessages_draftConflict_description()}
    </p>
    <pre class="type-body whitespace-pre-wrap break-words select-text">{draft.content}</pre>
    <div class="flex items-center gap-2">
      <CopyButton text={draft.content} />
      <Button
        type="button"
        variant="plain"
        onclick={() => {
          conflictedDrafts = conflictedDrafts.filter((item) => item.id !== draft.id);
        }}
      >
        {m.chat_queuedMessages_discardDraft_label()}
      </Button>
    </div>
  </div>
{/each}

{#if rows.length > 0}
  <div
    class="queued-messages-surface relative z-20 mt-auto w-full min-w-0 rounded-xl bg-sidebar p-1.5"
    class:pt-0={expanded}
    data-testid="queued-messages-container"
    transition:safeDisclosureTransition|global={{ tier: 'moderate' }}
  >
    <div
      class="queued-messages-header sticky top-0 z-10 flex min-w-0 items-center bg-sidebar"
      data-testid="queued-messages-header"
    >
      <Button
        bind:ref={disclosureButton}
        type="button"
        variant="plain"
        size="compact"
        class="type-caption flex min-h-8 min-w-0 flex-1 cursor-pointer items-center rounded-lg border-0 bg-sidebar px-1.5! py-1 text-left text-muted-foreground"
        aria-expanded={expanded}
        aria-controls={contentId}
        aria-label={headerLabel}
        aria-live="polite"
        title={headerLabel}
        data-testid="queued-messages-disclosure"
        onclick={toggleExpanded}
      >
        <span class="min-w-0 flex-1 truncate" data-testid="queued-messages-label">
          {queueSending
            ? m.chat_queuedMessages_sending_label()
            : m.chat_queuedMessages_sendingWhenIdle_label()}
        </span>
      </Button>
      {#if !disabled}
        {#if singleMessage}
          {#if (!editingId || !findQueuedMessageForEdit([singleMessage], editingId)) && hasMessageActions(singleMessage)}
            <div class="flex shrink-0 items-center" data-testid="queued-message-actions">
              {@render messageActions(singleMessage)}
            </div>
          {/if}
        {:else}
          {#if onsendall && messages.some((message) => permissions(message).sendNow)}
            <Button
              variant="ghost-light"
              size="icon-xs"
              iconOnly
              aria-label={m.chat_queuedMessages_sendAll_ariaLabel()}
              tooltip={m.chat_queuedMessages_sendAll_label()}
              disabled={busy || batchBlocked || readyIds.length === 0}
              loading={bulkAction === 'send'}
              onpointerdown={(event) => event.preventDefault()}
              onclick={() => handleBulkAction('send')}
            >
              <Fa icon={faArrowUp} class="h-3 w-3" />
            </Button>
          {/if}
          {#if onclearall && removableIds.length > 0}
            <Button
              variant="ghost-light"
              size="icon-xs"
              iconOnly
              aria-label={m.chat_queuedMessages_clearAll_ariaLabel()}
              tooltip={m.chat_queuedMessages_clearAll_label()}
              disabled={busy || batchBlocked}
              loading={bulkAction === 'clear'}
              onpointerdown={(event) => event.preventDefault()}
              onclick={() => handleBulkAction('clear')}
            >
              <XIcon size={13} weight="regular" aria-hidden="true" />
            </Button>
          {/if}
        {/if}
      {/if}
    </div>
    {#if bulkError}
      <div class="type-caption px-1.5 pb-1 text-warning-ink" role="alert">{bulkError}</div>
    {/if}

    {#if expanded}
      <div
        id={contentId}
        data-testid="queued-messages-content"
        transition:safeDisclosureTransition={{ tier: 'moderate' }}
      >
        <div
          class="queued-messages-body relative flex flex-col overflow-hidden rounded-lg bg-background"
        >
          <div
            id="{contentId}-viewport"
            bind:this={viewport}
            bind:clientHeight={viewportHeight}
            class="queued-messages-viewport min-h-0 min-w-0 overscroll-contain {showAll
              ? 'overflow-y-auto'
              : 'overflow-hidden'}"
            class:queued-messages-preview={!showAll}
            style:height={bodyHeight > 0 ? `${previewHeight.current}px` : undefined}
            data-testid="queued-messages-viewport"
            onfocusin={(event) => revealFocusedMessage(event.target as HTMLElement)}
          >
            <div class="flex min-w-0 flex-col py-2" bind:clientHeight={bodyHeight}>
              {#each displayMessages as message (message.id)}
                {@const sending = sendStates[message.id] === 'sending'}
                <div
                  class="group relative type-body flex min-h-(--control-height-compact) select-none items-start gap-2 px-3 py-1 font-normal! text-secondary-foreground {message.editing
                    ? 'opacity-60'
                    : ''}"
                  data-testid="queued-message-row"
                  data-message-id={message.id}
                  aria-busy={sending || mutationBlocked(message.id) || undefined}
                  use:registerRow={message.id}
                  transition:queuedMessageRowTransition
                  title={message.editing ? m.chat_queuedMessages_heldForEditing_title() : undefined}
                >
                  {#if editingId && findQueuedMessageForEdit([message], editingId)}
                    <div
                      class="col-span-full row-span-full min-w-0 flex flex-1 gap-2"
                      data-testid="queued-message-edit-mode"
                    >
                      {#if editHasMembers}
                        <div
                          bind:this={editRichContainer}
                          class="min-w-0 flex-1 text-foreground"
                          role="group"
                          onfocusout={handleEditBlur}
                        >
                          <TipTapEditor
                            bind:this={editRichEditor}
                            value={editContent}
                            onUpdate={(content) => (editContent = content)}
                            onSubmit={saveEdit}
                            onForceSubmit={saveEdit}
                            onEscape={cancelEdit}
                            minHeight={0}
                            editorClassName="type-body! p-0! font-normal! [&_.mention-chip]:py-0! [&_.mention-chip]:leading-[inherit]!"
                          />
                        </div>
                      {:else}
                        <Textarea
                          bind:ref={editTextarea}
                          bind:value={editContent}
                          onkeydown={handleKeydown}
                          onblur={handleEditBlur}
                          rows={1}
                          noFocusStyle
                          class="type-body min-h-0 min-w-0 flex-1 resize-none overflow-hidden border-0 bg-transparent p-0 font-normal! text-foreground shadow-none hover:bg-transparent focus:outline-none focus:ring-0 focus-visible:outline-none"
                          autocorrect="off"
                          autocapitalize="off"
                          spellcheck="false"
                        />
                      {/if}
                      {@render editActions(message)}
                    </div>
                    {#each rows.find((row) => row.key === message.id)?.contributions ?? [] as contribution (contribution.id)}
                      <div class="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere" role="status">
                        {contribution.content}
                        <QueuedMessageAttachments
                          message={{ ...message, ...contribution }}
                          {queuedImageSrc}
                          {openImageLightbox}
                          {handleReferenceImageError}
                          imageFailures={referenceImageFailures}
                          {openQueuedFileAttachment}
                        />
                      </div>
                    {/each}
                  {:else}
                    {@const queuedAuthor = authorship.getQueuedMessageAuthor(
                      message,
                      authors,
                      presentationPrincipalId,
                    )}
                    {@const queuedAuthorLabel = queuedAuthor
                      ? authorship.getMessageAuthorLabel(queuedAuthor)
                      : null}
                    <div class="queued-message-display flex min-w-0 flex-1 items-start gap-2">
                      {#if queuedAuthor}
                        <Tooltip
                          class="first-line-icon"
                          content={authorship.getMessageAuthorTooltip(queuedAuthor)}
                        >
                          <span
                            role="img"
                            data-testid="queued-message-author"
                            data-principal-id={queuedAuthor.principalId}
                            aria-label={m.chat_queuedMessages_author_ariaLabel({
                              name: queuedAuthorLabel ?? m.chat_chatMessage_authorUnknown_label(),
                            })}
                          >
                            <PrincipalAvatar
                              avatarUrl={queuedAuthor.avatarUrl}
                              label={queuedAuthor.displayName?.trim() ||
                                queuedAuthor.login?.trim() ||
                                ''}
                              size={16}
                              class="font-medium leading-none text-muted-foreground"
                              referrerpolicy="no-referrer"
                              testid="queued-message-author-avatar"
                            />
                          </span>
                        </Tooltip>
                      {/if}
                      <div class="queued-message-body min-w-0 flex-1">
                        {#each message.deliveryGroups?.length ? message.deliveryGroups : [message] as group, index (index)}
                          {@const captureDisplay = queuedCaptureDisplay({
                            ...queuedCaptureGroup(message, group),
                            content: presentedQueuedText(message, group.content),
                          })}
                          {@const groupText = captureDisplay.text}
                          <div
                            class={message.deliveryGroups?.length
                              ? 'mb-2 border-b border-border pb-2 last:mb-0 last:border-b-0 last:pb-0'
                              : 'contents'}
                            data-testid={message.deliveryGroups?.length
                              ? 'queued-message-delivery-group'
                              : undefined}
                          >
                            <QueuedMessageAttachments
                              message={group}
                              captures={captureDisplay.captures}
                              {workspaceId}
                              {queuedImageSrc}
                              {openImageLightbox}
                              {handleReferenceImageError}
                              imageFailures={referenceImageFailures}
                              {openQueuedFileAttachment}
                            />
                            {#if groupText.trim()}
                              <Button
                                variant="plain"
                                size="compact"
                                class="type-body h-auto min-h-0 w-full min-w-0 cursor-default justify-start whitespace-normal p-0 text-left font-normal!"
                                truncateLabel={false}
                                labelClass="block!"
                                data-testid="queued-message-content"
                                data-mode="display"
                                aria-label={mentionTokensToText(groupText)}
                                ondblclick={() => startEdit(message)}
                                onkeydown={(event) => handleDisplayKeydown(event, message)}
                              >
                                <span
                                  class="block whitespace-pre-wrap wrap-anywhere {USER_MESSAGE_TEXT_CLASS}"
                                  data-testid="queued-message-text"
                                >
                                  {mentionTokensToText(groupText)}
                                </span>
                              </Button>
                            {/if}
                          </div>
                        {/each}
                      </div>
                      {#if !disabled && !singleMessage && hasMessageActions(message)}
                        <div
                          class="queued-message-actions {QUEUE_ACTION_CLUSTER_CLASS}"
                          data-testid="queued-message-actions"
                        >
                          {@render messageActions(message)}
                        </div>
                      {/if}
                    </div>
                  {/if}
                </div>
                {#if sendErrors[message.id] || sendStates[message.id] === 'queued' || sendStates[message.id] === 'quarantined'}
                  <div
                    class="type-caption px-3 pb-1 text-warning-ink"
                    role={sendErrors[message.id] ? 'alert' : 'status'}
                  >
                    {sendErrors[message.id] ??
                      (sendStates[message.id] === 'quarantined'
                        ? m.chat_queuedMessages_quarantined_description()
                        : m.chat_queuedMessages_stillQueued_description())}
                  </div>
                {/if}
              {/each}
            </div>
          </div>
          {#if clipped}
            <Button
              bind:ref={previewExpander}
              variant="plain"
              size="icon-compact"
              iconOnly
              class="absolute inset-x-0 bottom-0 h-10 w-full cursor-pointer items-end justify-center rounded-none border-0 bg-linear-to-b from-transparent to-background to-85% pb-1 text-muted-foreground"
              aria-label={m.chat_queuedMessages_expand_ariaLabel()}
              aria-expanded={false}
              aria-controls="{contentId}-viewport"
              onclick={expandPreview}
            />
          {:else if showAll && (!singleMessage || bodyHeight > 144)}
            <Button
              variant="ghost-light"
              size="compact"
              class="type-caption w-full rounded-none"
              aria-expanded={true}
              aria-controls="{contentId}-viewport"
              data-testid="queued-messages-show-less"
              onclick={collapsePreview}
            >
              {m.chat_queuedMessages_showLess_label()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
{/if}

<ImageLightbox
  bind:open={lightboxOpen}
  imageUrl={lightboxImageUrl}
  imageName={lightboxImageName}
  openerElement={lightboxOpenerElement}
/>

<style>
  .queued-messages-surface {
    container: queued-messages / inline-size;
  }

  .queued-messages-body {
    --queued-messages-viewport-limit: max(
      48px,
      calc(var(--queued-messages-max-height, 50vh) - 38px)
    );
    max-height: var(--queued-messages-viewport-limit);
  }

  .queued-messages-viewport {
    max-height: var(--queued-messages-viewport-limit);
  }

  .queued-messages-preview {
    max-height: min(144px, var(--queued-messages-viewport-limit));
  }

  @container queued-messages (max-width: 280px) {
    .queued-message-actions {
      position: absolute;
      top: 0.25rem;
      right: 0.375rem;
      border-radius: var(--radius-medium);
      background: hsl(var(--background));
    }
  }
</style>
