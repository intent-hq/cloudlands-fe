<script lang="ts">
  import { selectShortcutOverrides } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { untrack } from 'svelte';
  import DockConversationQuestions from './DockConversationQuestions.svelte';
  import { pendingQuestionRecoveryRequested } from '$store/renderer/slices/chat-state/chat-state-slice';
  import DockConversationPanel from './DockConversationPanel.svelte';
  import DockConversationComposer, {
    type DockConversationComposerSubmission,
  } from './DockConversationComposer.svelte';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import { isAutomatedChatMessage } from '$lib/utils/previous-user-message';
  import type { ContextItem } from '$lib/components/chat/input/context-api';
  import { agentSessionStopChatRequested } from '$store/renderer/slices/agent-session/agent-session-slice';
  import { store as appStore } from '$store/renderer/store';
  import {
    selectDockConversationView,
    selectDockConversationComposer,
    selectDockConversationScope,
    selectDockConversationDraftRevision,
    selectDockComposerEvidence,
    selectCurrentDockComposerEvidence,
  } from '$store/renderer/slices/dock-conversation/dock-conversation-selectors';
  import { hasDockEvidence } from '$shared/dock-evidence';
  import { selectComposerContextItems } from '$store/renderer/slices/transient-ui/transient-ui-selectors';
  import {
    createDockComposerController,
    type DockComposerController,
    type DockComposerLocalState,
    type DockComposerScope,
  } from '$features/hud/composer/dock-composer-controller';
  import { buildDockComposerMedia } from '$features/hud/composer/dock-composer-presentation';
  import { dockAnnotationBarMedia } from '$features/hud/composer/dock-annotation-bar-media';
  import {
    createDockComposerFilePolicy,
    createDockComposerLabels,
  } from '$features/hud/composer/dock-composer-labels';
  import { m } from '$shared/paraglide/messages.js';
  import { markAgentSeenAtBoundary } from '$features/agent/mark-agent-seen';
  import { getDockConversationNoticeHost } from './DockConversationNotifications.svelte';
  import { ConfirmHost } from '$lib/components/patterns/confirm';
  import ResumeCostPrompt from '$features/resume-cost/components/ResumeCostPrompt.svelte';
  import HandOffAgentModal from '$features/resume-cost/components/HandOffAgentModal.svelte';
  import { selectDockResumePrompt } from '$features/resume-cost/resume-cost-selectors';
  import type { HandOffCarry, HandOffPrepareOutcome } from '$features/resume-cost/utils/hand-off';
  import { handOffCarryFrom } from '$features/resume-cost/utils/hand-off-carry';
  import {
    selectCheckedPanels,
    selectCheckedSelections,
  } from '$store/renderer/slices/multi-panel-context/multi-panel-context-selectors';
  import {
    dockResumePromptClosed,
    dockResumePromptResolved,
  } from '$features/resume-cost/resume-cost-slice';
  import type { ResumeChoice } from '$features/resume-cost/resume-cost-types';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import type { AgentSession } from '$shared/types';
  import type { DockHandOffClearSnapshot } from '$store/renderer/slices/dock-conversation/dock-conversation-types';
  import {
    closeDockConversationRequested,
    selectDockConversationAgentRequested,
    dockConversationDraftChanged,
    dockConversationContextItemsChanged,
    sendDockConversationRequested,
    retryDockConversationSendRequested,
    reloadDockConversationRequested,
    dockEvidenceBarMediaChanged,
    prepareDockHandOffCarryRequested,
    clearDockHandOffDraftRequested,
  } from '$store/renderer/slices/dock-conversation/dock-conversation-slice';

  let {
    onOpenWorkspace,
  }: { onOpenWorkspace: (workspaceId: string, agentId: string | null) => void } = $props();
  const view$ = selectDockConversationView();
  let questionCollapsed = $state(false);
  const composer$ = selectDockConversationComposer();
  const scope$ = selectDockConversationScope();
  const currentEvidence$ = selectCurrentDockComposerEvidence();
  const shortcutOverrides$ = selectShortcutOverrides();
  const labels = createDockComposerLabels(() => $shortcutOverrides$);

  // One UI-only composer controller per open pair and authority; retired with it.
  // The native session and speech belong to the root native-session saga.
  let controller = $state.raw<DockComposerController | null>(null);
  let mediaLocal = $state.raw<DockComposerLocalState | null>(null);
  let composerInstance = $state<DockConversationComposer>();
  let panelInstance = $state<DockConversationPanel>();
  $effect(() => {
    const key = $scope$;
    if (!key) return;
    const scope = JSON.parse(key) as DockComposerScope;
    const next = createDockComposerController(scope);
    controller = next;
    const stopLocal = next.local.subscribe((state) => (mediaLocal = state));
    return () => {
      stopLocal();
      next.dispose();
      if (controller === next) controller = null;
      mediaLocal = null;
    };
  });
  /** The open pair's evidence, only while it belongs to the live controller. */
  const evidence = $derived.by(() => {
    const current = $currentEvidence$;
    const owner = controller;
    return current &&
      owner &&
      current.workspaceId === owner.scope.workspaceId &&
      current.agentId === owner.scope.agentId
      ? current.view
      : null;
  });
  $effect(() => {
    const view = evidence;
    const owner = controller;
    if (!view || !owner) return;
    untrack(() => {
      owner.syncTicker(view);
      void owner.refreshPreviews(
        view,
        selectComposerContextItems.select(
          appStore.state,
          owner.scope.workspaceId,
          owner.scope.agentId,
        ),
      );
    });
  });
  /** Media binding only for the composer of the controller's own pair. */
  function mediaFor(workspaceId: string, agentId: string) {
    const owner = controller;
    if (
      !owner ||
      !evidence ||
      !mediaLocal ||
      owner.scope.workspaceId !== workspaceId ||
      owner.scope.agentId !== agentId
    )
      return null;
    return {
      media: buildDockComposerMedia({
        workspaceId,
        view: evidence,
        items: $composer$.contextItems,
        local: mediaLocal,
        labels,
        actions: owner.actions,
        copy: {
          idle: m.dock_composer_idle_placeholder({
            agent: $view$.agents.find((row) => row.id === agentId)?.name ?? '',
          }),
          captured: m.dock_composer_captured_placeholder(),
          annotating: m.dock_composer_annotating_placeholder(),
          permission: m.dock_composer_screenPermission_tooltip(),
          openSettings: m.annotation_startPermission_openSettings_label(),
          speechPermission: m.dock_composer_speechPermission_error(),
          accessibilityPermission: m.dock_composer_accessibilityPermission_tooltip(),
          annotationUnavailable: m.dock_composer_annotationUnavailable_error(),
        },
        beforeSubmit: () =>
          owner.beforeSubmit(() => composerInstance?.flushScreenEvidence() ?? false),
      }),
      references: owner.references(evidence, labels),
      insertions: evidence.insertions,
      interim: evidence.dictation?.interim ?? [],
      // Evidence screenshots and the clip never consume ordinary file slots.
      filePolicy: createDockComposerFilePolicy(
        evidence.fileAttachmentsEnabled,
        evidence.evidenceOwnedItemIds,
      ),
      owner,
    };
  }
  // The annotate tool bar mirrors the composer's Screenshot and Record buttons:
  // send their state whenever it changes (the timer ticks in the bar itself).
  let sentBarMedia = '';
  $effect(() => {
    const workspaceId = $composer$.workspace?.id;
    const agentId = $composer$.agentId;
    const view = evidence;
    const bound = workspaceId && agentId ? mediaFor(workspaceId, agentId) : null;
    if (!workspaceId || !agentId || !view || !bound) return;
    const recording = view.clips.find((clip) => clip.status === 'recording');
    const media = dockAnnotationBarMedia(
      bound.media.state,
      labels,
      recording ?? null,
      $view$.sending,
    );
    const key = JSON.stringify([workspaceId, agentId, media]);
    if (key === sentBarMedia) return;
    sentBarMedia = key;
    untrack(() => appStore.dispatch(dockEvidenceBarMediaChanged(workspaceId, agentId, media)));
  });
  $effect(() => {
    const view = $view$;
    if (view.agentId && !view.loading && view.questionRecovery?.shouldRequest) {
      appStore.dispatch(
        pendingQuestionRecoveryRequested(view.agentId, view.questionRecovery.messageId),
      );
    }
  });
  // Seeing the conversation in the dock reads it, as viewing does in the app: the
  // workspace's unread clears on open and stays clear while new replies arrive.
  const surfaceHost = getDockConversationNoticeHost();
  $effect(() => {
    const view = $view$;
    const latest = view.messages.at(-1)?.id;
    if (!surfaceHost?.active || !view.agentId || view.loading || !latest) return;
    markAgentSeenAtBoundary([view.agentId]);
  });
  const historyNavigation = new Map<
    string,
    { index: number; draft: string; applied: string | null }
  >();

  function samePair(workspaceId: string, agentId: string): boolean {
    const current = selectDockConversationView.select(appStore.state);
    return current.workspaceId === workspaceId && current.agentId === agentId;
  }
  function changeComposerText(workspaceId: string, agentId: string, text: string): void {
    if (!samePair(workspaceId, agentId)) return;
    const key = JSON.stringify([workspaceId, agentId]);
    const navigation = historyNavigation.get(key);
    if (navigation?.applied === text) navigation.applied = null;
    else historyNavigation.delete(key);
    appStore.dispatch(dockConversationDraftChanged(workspaceId, agentId, text));
  }
  function changeContext(workspaceId: string, agentId: string, items: ContextItem[]): void {
    if (!samePair(workspaceId, agentId)) return;
    appStore.dispatch(
      dockConversationContextItemsChanged(
        workspaceId,
        agentId,
        items.map(({ file: _file, ...item }) => item),
      ),
    );
  }
  function submit(
    workspaceId: string,
    agentId: string,
    snapshot: DockConversationComposerSubmission,
  ): void {
    if (!samePair(workspaceId, agentId)) return;
    historyNavigation.delete(JSON.stringify([workspaceId, agentId]));
    appStore.dispatch(sendDockConversationRequested({ workspaceId, agentId, ...snapshot }));
  }
  function stop(workspaceId: string, agentId: string): void {
    if (
      !samePair(workspaceId, agentId) ||
      selectDockConversationView.select(appStore.state).draftDisabled
    )
      return;
    appStore.dispatch(agentSessionStopChatRequested(agentId));
  }
  function navigateHistory(workspaceId: string, agentId: string, direction: -1 | 1): string | null {
    if (!samePair(workspaceId, agentId)) return null;
    const view = selectDockConversationView.select(appStore.state);
    const history = view.messages
      .filter((row) => row.role === 'user' && !isAutomatedChatMessage(row))
      .map((row) => getPresentedUserMessageText(row, view.workspace?.ownerPrincipalId).trim())
      .filter(Boolean);
    if (!history.length) return null;
    const key = JSON.stringify([workspaceId, agentId]);
    const previous = historyNavigation.get(key);
    if (!previous && direction === 1) return null;
    const nav: { index: number; draft: string; applied: string | null } = previous ?? {
      index: history.length,
      draft: view.draft,
      applied: null,
    };
    nav.index = Math.max(0, Math.min(history.length, nav.index + direction));
    const text = nav.index === history.length ? nav.draft : history[nav.index];
    nav.applied = text;
    historyNavigation.set(key, nav);
    return text;
  }

  // Resume cost: the dock saga holds a send for the resume prompt; an answer
  // resends it (Send anyway / Compact first) or keeps the draft (Cancel).
  const resumePrompt$ = selectDockResumePrompt();
  let handOff = $state.raw<{
    workspaceId: string;
    agent: AgentSession;
    text: string;
    carry: HandOffCarry;
    clearRef: { snapshot: DockHandOffClearSnapshot | null };
    prepareCarry?: () => Promise<HandOffPrepareOutcome>;
  } | null>(null);
  function answerResumePrompt(choice: ResumeChoice): void {
    const held = selectDockResumePrompt.select(appStore.state);
    if (choice !== 'handOff') {
      appStore.dispatch(dockResumePromptResolved(choice));
      return;
    }
    appStore.dispatch(dockResumePromptClosed());
    const agent = held && selectAgentSession.select(appStore.state, held.prompt.agentId);
    if (!held || !agent) return;
    const { workspaceId, agentId } = held.prompt;
    // The held chips and this workspace's checked panels ride along, as on
    // an ordinary dock send. Screen evidence is prepared on Send via the dock saga.
    const scoped = appStore.state.multiPanelContext.workspaceId === workspaceId;
    const checkedPanels = scoped ? selectCheckedPanels.select(appStore.state) : [];
    const checkedSelections = scoped ? selectCheckedSelections.select(appStore.state) : [];
    const promptItems = held.prompt.contextItems as ContextItem[];
    const initialCarry = handOffCarryFrom(promptItems, checkedPanels, checkedSelections);
    const pairEvidence = selectDockComposerEvidence.select(
      appStore.state,
      workspaceId,
      agentId,
    ).evidence;
    const hasEvidence =
      held.prompt.evidenceFingerprint !== undefined || hasDockEvidence(pairEvidence ?? undefined);
    const liveView = selectDockConversationView.select(appStore.state);
    const fallbackRevision =
      liveView.agentId === agentId && liveView.draft === held.prompt.text
        ? selectDockConversationDraftRevision.select(appStore.state, workspaceId, agentId)
        : null;
    const clearRevision = held.prompt.draftRevision ?? fallbackRevision;
    const pairItems = selectComposerContextItems.select(appStore.state, workspaceId, agentId);
    const clearRef: { snapshot: DockHandOffClearSnapshot | null } = {
      snapshot:
        !hasEvidence && clearRevision !== null
          ? {
              workspaceId,
              agentId,
              revision: clearRevision,
              contextFingerprint: held.prompt.contextFingerprint ?? JSON.stringify(pairItems),
              composerSubmissionId: held.prompt.submissionId ?? null,
            }
          : null,
    };
    handOff = {
      workspaceId,
      agent,
      text: held.prompt.text,
      carry: hasEvidence
        ? initialCarry.contextText
          ? { contextText: initialCarry.contextText }
          : {}
        : initialCarry,
      clearRef,
      ...(hasEvidence
        ? {
            prepareCarry: async () => {
              const result = await appStore.dispatch(prepareDockHandOffCarryRequested(held.prompt));
              if (!result.ok) return result;
              clearRef.snapshot = result.clear;
              return { ok: true, carry: result.carry };
            },
          }
        : {}),
    };
  }
  // The successor got the draft, chips and screen evidence (the saga opens it as
  // an agent tab; the dock stays on the retired agent): clear them from the old
  // agent's composer unless the user edited the draft or evidence since.
  function handOffDone(): void {
    const held = handOff;
    handOff = null;
    if (!held) return;
    if (held.clearRef.snapshot) {
      appStore.dispatch(clearDockHandOffDraftRequested(held.clearRef.snapshot));
      return;
    }
    const draft = selectDockConversationView.select(appStore.state);
    if (draft.agentId !== held.agent.id || draft.draft.trim() !== held.text.trim()) return;
    appStore.dispatch(dockConversationDraftChanged(held.workspaceId, held.agent.id, ''));
    appStore.dispatch(dockConversationContextItemsChanged(held.workspaceId, held.agent.id, []));
  }

  function changeDraft(text: string): void {
    const view = selectDockConversationView.select(appStore.state);
    if (view.workspaceId && view.agentId)
      appStore.dispatch(dockConversationDraftChanged(view.workspaceId, view.agentId, text));
  }
  function openWorkspace(): void {
    const view = selectDockConversationView.select(appStore.state);
    if (view.workspaceId) onOpenWorkspace(view.workspaceId, view.agentId);
  }
</script>

{#snippet composer()}
  {#if $composer$.workspace && $composer$.agentId}
    {@const workspaceId = $composer$.workspace.id}
    {@const agentId = $composer$.agentId}
    {@const bound = mediaFor(workspaceId, agentId)}
    <!-- The editor registers its chip node and interim speech only when created with
         references; the media binding arrives later, so always pass a list. -->
    {#key JSON.stringify([workspaceId, agentId])}
      <DockConversationComposer
        bind:this={composerInstance}
        {...$composer$}
        workspace={$composer$.workspace}
        {agentId}
        pending={$view$.sending}
        media={bound?.media}
        screenReferences={bound?.references ?? []}
        screenInsertions={bound?.insertions}
        screenInterim={bound?.interim}
        fileAttachmentPolicy={bound?.filePolicy}
        onScreenInsertionApplied={(id, committedText) =>
          bound?.owner.insertionApplied(id, committedText)}
        onUserTextInput={() => bound?.owner.userTyped()}
        onScreenReferencesEdited={(edit) => bound?.owner.referencesEdited(edit)}
        onValueChange={(text) => changeComposerText(workspaceId, agentId, text)}
        onContextItemsChange={(items) => changeContext(workspaceId, agentId, items)}
        onSubmit={(snapshot) => submit(workspaceId, agentId, snapshot)}
        onForceSubmitQueued={() => {
          if (samePair(workspaceId, agentId)) panelInstance?.forceSendQueued();
        }}
        onStop={() => stop(workspaceId, agentId)}
        onHistoryPrev={() => navigateHistory(workspaceId, agentId, -1)}
        onHistoryNext={() => navigateHistory(workspaceId, agentId, 1)}
      />
    {/key}
  {/if}
{/snippet}

{#snippet questions()}
  {#if $view$.questionContext}
    {@const context = $view$.questionContext}
    {#key JSON.stringify( [context.workspaceId, context.agentId, context.authority, context.generation, context.pending.messageId] )}
      <DockConversationQuestions {...context} bind:collapsed={questionCollapsed} />
    {/key}
  {/if}
{/snippet}

<DockConversationPanel
  bind:this={panelInstance}
  questions={$view$.questionContext ? questions : undefined}
  questionsExpanded={!questionCollapsed}
  mediaStatus={$view$.workspaceId && $view$.agentId
    ? mediaFor($view$.workspaceId, $view$.agentId)?.media.mediaStatus
    : undefined}
  composer={$composer$.workspace && $composer$.agentId ? composer : undefined}
  {...$view$}
  conversationKey={JSON.stringify([$view$.workspaceId, $view$.agentId])}
  onDraftChange={changeDraft}
  onSend={() => appStore.dispatch(sendDockConversationRequested())}
  onRetrySend={() => appStore.dispatch(retryDockConversationSendRequested())}
  onSelectAgent={(id) => appStore.dispatch(selectDockConversationAgentRequested(id))}
  onBack={() => appStore.dispatch(closeDockConversationRequested())}
  onOpenWorkspace={openWorkspace}
  onRetryLoad={() => appStore.dispatch(reloadDockConversationRequested())}
/>

{#if $resumePrompt$ && $resumePrompt$.prompt.agentId === $view$.agentId}
  <ResumeCostPrompt
    open
    agentName={selectAgentSession.select(appStore.state, $resumePrompt$.prompt.agentId)?.name ?? ''}
    info={$resumePrompt$.info}
    onChoice={answerResumePrompt}
  />
{/if}
{#if handOff}
  <HandOffAgentModal
    open
    workspaceId={handOff.workspaceId}
    agent={handOff.agent}
    draft={handOff.text}
    carry={handOff.carry}
    prepareCarry={handOff.prepareCarry}
    onDone={handOffDone}
    onCancel={() => (handOff = null)}
  />
{/if}

<!-- Dock-level composer shortcuts. Capture phase so a live capture's Escape is
     consumed before the shell collapses the conversation; the controller skips
     IME, repeats, menus/lists/dialogs and editing keys while the field is focused. -->
<svelte:window onkeydowncapture={(event) => controller?.handleKey(event)} />

<!-- The dock renderer has no app-level host. Mounted inside the conversation's owned
     popup context, confirmations portal into the dock layer and get native hit regions. -->
<ConfirmHost />
