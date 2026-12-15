<!--
  Product adapter for AskUserQuestions. The primitive owns the reference Q&A
  presentation and interactions; this component preserves the daemon Question
  shape, QuestionAnswer output, local draft, dismissal, and host-owned collapse.
-->
<script lang="ts" module>
  import type { Question } from '$shared/types/question-resource';
  import type { QuestionAnswer } from './answer-message';

  export type { QuestionAnswer };
</script>

<script lang="ts">
  import { AskUserQuestions } from '$lib/components/ui/ask-user-questions';
  import type { AskUserAnswer, AskUserQuestion } from '$lib/components/ui/ask-user-questions';
  import { Button } from '$lib/components/ui/button';
  import { onDestroy } from 'svelte';
  import AttachmentPreview from '../AttachmentPreview.svelte';
  import CollapsedCardChip from '../CollapsedCardChip.svelte';
  import type { ContextItem } from '../input/context-api';
  import {
    imageFilesToContextItems,
    admitImageItems,
    INLINE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGE_MAX_BYTES,
  } from '../input/image-context-items';
  import { crispOut, springIn } from '$lib/motion';
  import { m } from '$shared/paraglide/messages.js';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import type {
    QuestionWizardDraft,
    QuestionWizardDraftAnswer,
  } from '$store/renderer/slices/question-ui/question-ui-types';
  import DismissQuestionsConfirmDialog from './DismissQuestionsConfirmDialog.svelte';

  interface Props {
    questions: Question[];
    workspaceId?: string;
    draft?: QuestionWizardDraft;
    onDraftChange?: (draft: QuestionWizardDraft) => void;
    onResolved?: () => void;
    collapsed?: boolean;
    onToggleCollapsed?: (collapsed: boolean) => void;
    /** Return false to decline admission; legacy notification callbacks remain valid. */
    onComplete?: ((answers: QuestionAnswer[]) => boolean) | ((answers: QuestionAnswer[]) => void);
    onDismiss?: () => Promise<void> | void;
  }

  let {
    questions,
    workspaceId,
    draft = undefined,
    onDraftChange,
    onResolved,
    collapsed = false,
    onToggleCollapsed,
    onComplete,
    onDismiss,
  }: Props = $props();

  let localDraft = $state<QuestionWizardDraft>({
    idx: 0,
    answers: questions.map(() => ({ sel: [], text: '', skipped: false })),
  });
  const activeDraft = $derived(draft ?? localDraft);
  const idx = $derived(activeDraft.idx);
  const answers = $derived(activeDraft.answers);
  let completed = $state(false);
  let confirmingDismiss = $state(false);
  // Images never enter the host-owned, persisted wizard draft.
  let answerImages = $state<Record<string, ContextItem[]>>({});
  let readingImages = $state(false);
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  const multiStep = $derived(questions.length > 1);
  const primitiveQuestions = $derived<AskUserQuestion[]>(
    questions.map((question) => ({
      id: question.attachmentId,
      title: question.question,
      description: question.explanation,
      layout: 'stacked',
      options: question.options.map((option, optionIndex) => ({
        id: String(optionIndex),
        title: option.label,
        description: option.description,
      })),
      multiSelect: question.multiSelect,
      allowOther: true,
      otherPlaceholder: m.chat_questionWizard_ownAnswer_placeholder(),
      otherAriaLabel: m.chat_questionWizard_ownAnswer_ariaLabel(),
      otherAutoGrowMaxLines: 6,
      otherEnterSubmits: true,
      skippable: true,
      nextLabel: m.chat_questionWizard_next_label(),
    })),
  );
  const primitiveAnswers = $derived.by(() =>
    Object.fromEntries(
      questions.map((question, questionIndex) => {
        const answer = answers[questionIndex];
        return [
          question.attachmentId,
          {
            questionId: question.attachmentId,
            selectedIds: answer.sel.map(String),
            modifierMultiSelect: answer.modifierMultiSelect,
            otherText: answer.text || undefined,
            hasAttachments: (answerImages[question.attachmentId]?.length ?? 0) > 0,
            skipped: answer.skipped,
          } satisfies AskUserAnswer,
        ];
      }),
    ),
  );

  let draftResolved = false;

  function resolveDraft() {
    if (draftResolved) return;
    draftResolved = true;
    onResolved?.();
  }

  function updateDraft(next: QuestionWizardDraft) {
    if (draftResolved) return;
    if (onDraftChange) onDraftChange(next);
    else localDraft = next;
  }

  function toDraftAnswers(next: Record<string, AskUserAnswer>): QuestionWizardDraftAnswer[] {
    return questions.map((question) => {
      const answer = next[question.attachmentId];
      if (!answer || answer.skipped)
        return { sel: [], text: '', skipped: Boolean(answer?.skipped) };
      const text = answer.otherText ?? '';
      const sel = answer.selectedIds
        .map(Number)
        .filter(
          (optionIndex) =>
            Number.isInteger(optionIndex) &&
            optionIndex >= 0 &&
            optionIndex < question.options.length,
        );
      return {
        sel: !question.multiSelect && (text.length > 0 || answer.hasAttachments) ? [] : sel,
        ...(answer.modifierMultiSelect && { modifierMultiSelect: true }),
        text,
        skipped: false,
      };
    });
  }

  function buildAnswers(source: QuestionWizardDraftAnswer[]): QuestionAnswer[] {
    return questions.map((question, questionIndex) => {
      const answer = source[questionIndex];
      return {
        question,
        selectedLabels: answer.sel.map((optionIndex) => question.options[optionIndex].label),
        freeText: answer.text.trim(),
        skipped: answer.skipped,
        ...(!answer.skipped && answerImages[question.attachmentId]?.length
          ? {
              imageBlocks: answerImages[question.attachmentId].map((image) => ({
                type: 'image' as const,
                data: image.imageData!,
                mimeType: image.imageMimeType!,
                ...(image.placementFileName ? { placementFileName: image.placementFileName } : {}),
              })),
            }
          : {}),
      };
    });
  }

  function handleAnswersChange(next: Record<string, AskUserAnswer>) {
    if (completed) return;
    for (const question of questions) {
      if (next[question.attachmentId]?.skipped) answerImages[question.attachmentId] = [];
    }
    updateDraft({ idx, answers: toDraftAnswers(next) });
  }

  async function handleOtherPaste(event: ClipboardEvent, questionId: string) {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (files.length === 0) return;
    event.preventDefault();
    if (readingImages || completed || draftResolved) return;
    readingImages = true;
    try {
      const maxBytes =
        workspaceId === CHIEF_WORKSPACE_ID ? INLINE_IMAGE_MAX_BYTES : REFERENCE_IMAGE_MAX_BYTES;
      const read = await imageFilesToContextItems(files, { maxBytes });
      if (destroyed || completed || draftResolved) return;
      const images = admitImageItems(Object.values(answerImages).flat(), read, maxBytes);
      if (images.length === 0) return;
      answerImages[questionId] = [...(answerImages[questionId] ?? []), ...images];
      updateDraft({
        idx,
        answers: answers.map((answer, index) =>
          questions[index].attachmentId === questionId
            ? { ...answer, sel: questions[index].multiSelect ? answer.sel : [], skipped: false }
            : answer,
        ),
      });
    } finally {
      readingImages = false;
    }
  }

  function handleComplete(next: Record<string, AskUserAnswer>) {
    if (completed) return;
    const completedAnswers = toDraftAnswers(next);
    // The tray can jump directly to the last question.
    const unanswered = completedAnswers.findIndex(
      (answer, index) =>
        !answer.skipped &&
        !answer.sel.length &&
        !answer.text.trim() &&
        !answerImages[questions[index].attachmentId]?.length,
    );
    if (unanswered !== -1) {
      updateDraft({ idx: unanswered, answers: completedAnswers });
      return;
    }
    updateDraft({ idx, answers: completedAnswers });
    if (onComplete?.(buildAnswers(completedAnswers)) === false) return;
    completed = true;
    resolveDraft();
  }

  function handleBack(currentIndex: number) {
    if (!completed) updateDraft({ idx: Math.max(0, currentIndex - 1), answers });
  }

  let root = $state<HTMLDivElement>();
  let expandedElement = $state<HTMLDivElement>();
  let collapsedElement = $state<HTMLDivElement>();
  let previousBounds: DOMRect | undefined;

  $effect.pre(() => {
    // Keep the outgoing surface at its last screen position while the host reflows.
    previousBounds = (collapsed ? expandedElement : collapsedElement)?.getBoundingClientRect();
  });

  /** Focus never selects an answer or changes the saved draft. */
  export function focusQuestion(): boolean {
    if (collapsed || completed || confirmingDismiss) return false;
    const control = expandedElement?.querySelector<HTMLElement>(
      '[role="radio"]:not([aria-disabled="true"]), [role="checkbox"]:not([aria-disabled="true"]), textarea:not(:disabled), button:not(:disabled)',
    );
    if (!control) return false;
    control.focus({ preventScroll: true });
    return document.activeElement === control;
  }

  function enterState(node: HTMLElement, expanded: boolean) {
    // Svelte can reuse an outgoing branch when a disclosure is toggled rapidly.
    node.inert = false;
    node.removeAttribute('aria-hidden');
    for (const property of ['position', 'width', 'left', 'top'])
      node.style.removeProperty(property);
    return springIn(node, {
      tier: 'moderate',
      y: expanded ? 8 : 4,
      scale: expanded ? 0.96 : 0.98,
    });
  }

  function exitState(node: HTMLElement) {
    const bounds = previousBounds ?? node.getBoundingClientRect();
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    node.style.position = 'absolute';
    node.style.width = `${bounds.width}px`;
    const origin = root?.getBoundingClientRect();
    node.style.left = `${bounds.left - (origin?.left ?? bounds.left)}px`;
    node.style.top = `${bounds.top - (origin?.top ?? bounds.top)}px`;
    return crispOut(node, { tier: 'moderate', y: 8, scale: 0.98 });
  }
</script>

{#snippet otherAttachments(questionId: string)}
  {#if answerImages[questionId]?.length}
    <div class="flex min-w-0 items-center gap-2 overflow-x-auto py-1">
      {#each answerImages[questionId] as image (image.id)}
        <AttachmentPreview
          id={image.id}
          name={image.label}
          type={image.imageMimeType}
          imageData={image.imageData}
          imageMimeType={image.imageMimeType}
          variant="thumbnail"
          onRemove={completed || confirmingDismiss || readingImages
            ? undefined
            : (id) => {
                answerImages[questionId] = answerImages[questionId].filter(
                  (item) => item.id !== id,
                );
              }}
        />
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet dismissAction()}
  {#if onDismiss}
    <Button
      variant="ghost"
      size="xs"
      class="text-danger"
      title={m.chat_questionWizard_dismiss_tooltip()}
      onclick={() => (confirmingDismiss = true)}>{m.chat_questionWizard_dismiss_label()}</Button
    >
  {/if}
{/snippet}

{#snippet footerActions()}
  <Button
    variant="ghost-light"
    size="xs"
    title={m.chat_questionWizard_hide_tooltip()}
    onclick={() => onToggleCollapsed?.(true)}>{m.chat_questionWizard_hide_label()}</Button
  >
  {@render dismissAction()}
{/snippet}

<div
  bind:this={root}
  class={collapsed
    ? 'relative w-full min-w-0 text-left'
    : 'relative w-full max-w-160 min-w-0 text-left'}
  style:--focus-ring="var(--muted-foreground)"
  data-question-wizard
  role="group"
  aria-label={m.chat_questionWizard_title()}
>
  {#if collapsed}
    <div
      bind:this={collapsedElement}
      data-question-state="collapsed"
      class="w-full min-w-0"
      in:enterState={false}
      out:exitState
    >
      <CollapsedCardChip
        heading={m.chat_questionWizard_title()}
        count={questions.length}
        hint={m.chat_questionWizard_clickToExpand_label()}
        onExpand={() => onToggleCollapsed?.(false)}
        dismiss={onDismiss
          ? {
              label: m.chat_questionWizard_dismiss_label(),
              tooltip: m.chat_questionWizard_dismiss_tooltip(),
              onDismiss: () => (confirmingDismiss = true),
            }
          : undefined}
      />
    </div>
  {:else}
    <div
      bind:this={expandedElement}
      data-question-state="expanded"
      class="w-full origin-bottom"
      in:enterState={true}
      out:exitState
    >
      <AskUserQuestions
        questions={primitiveQuestions}
        currentIndex={idx}
        answers={primitiveAnswers}
        onCurrentIndexChange={(nextIndex, nextAnswers) => {
          if (!completed) updateDraft({ idx: nextIndex, answers: toDraftAnswers(nextAnswers) });
        }}
        onAnswersChange={handleAnswersChange}
        onOtherPaste={handleOtherPaste}
        {otherAttachments}
        onComplete={handleComplete}
        showBack={multiStep}
        onBack={handleBack}
        backLabel={m.chat_questionWizard_back_label()}
        showCounter={multiStep}
        alwaysShowSkip
        showOtherSubmit
        exclusiveOther
        allowModifierMultiSelect
        clearOnSkip
        globalKeyboardShortcuts
        restoreFocusOnNavigate
        disabled={completed || confirmingDismiss || collapsed || readingImages}
        {footerActions}
        class="max-w-none max-h-[var(--question-max-height,60dvh)] overflow-y-auto bg-popover [box-shadow:none]!"
        skipLabel={m.chat_questionWizard_skip_label()}
        size="compact"
        data-testid="question-wizard-card"
      />
    </div>
  {/if}
</div>

<DismissQuestionsConfirmDialog
  open={confirmingDismiss}
  onConfirm={async () => {
    confirmingDismiss = false;
    try {
      await onDismiss?.();
      resolveDraft();
    } catch {
      // The host surfaces the failure; preserve the draft for a retry.
    }
  }}
  onCancel={() => (confirmingDismiss = false)}
/>
