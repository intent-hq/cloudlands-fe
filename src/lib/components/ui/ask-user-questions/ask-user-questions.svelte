<script module lang="ts">
  import type { AskUserAnswer, AskUserOption, AskUserQuestionsProps } from './types';
  import { isTextEntryTarget } from '$lib/utils/text-entry';

  const mountedInstances: HTMLElement[] = [];
  const DEFAULT_FREE_TEXT_PLACEHOLDER = 'Type your answer…'; // i18n-ignore (public primitive API default from reference)
  const DEFAULT_OTHER_PLACEHOLDER = 'Describe in your own words…'; // i18n-ignore (public primitive API default from reference)
  const DEFAULT_OTHER_ARIA_LABEL = 'Describe in your own words'; // i18n-ignore (public primitive API default from reference)
  const DEFAULT_BACK_LABEL = 'Back'; // i18n-ignore (optional primitive navigation default)
</script>

<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { ProximityHighlight } from '$lib/components/ui/proximity-highlight';
  import SizeProvider from '$lib/components/ui/SizeProvider.svelte';
  import {
    clampSurface,
    surfaceClasses,
    SURFACE_VALUE,
    useSurface,
  } from '$lib/components/ui/surface-context';
  import { Textarea } from '$lib/components/ui/textarea';
  import { createProximityHover, type ProximityHover } from '$lib/interaction';
  import { animatedHeight, crispOut, scale, springIn } from '$lib/motion';
  import { cn } from '$lib/utils';
  import { onMount, tick, untrack } from 'svelte';
  import type { Action } from 'svelte/action';
  import { useSize } from '$lib/components/ui/size-context';

  let {
    questions,
    currentIndex,
    defaultCurrentIndex = 0,
    onCurrentIndexChange,
    answers: controlledAnswers,
    defaultAnswers = {},
    onAnswersChange,
    onComplete,
    onSkip,
    skipLabel = 'Skip', // i18n-ignore (public primitive API default from reference)
    onBack,
    showBack = false,
    backLabel = DEFAULT_BACK_LABEL,
    headerActions,
    footerActions,
    onOtherPaste,
    otherAttachments,
    centered = false,
    showCounter = true,
    alwaysShowSkip = false,
    showOtherSubmit = false,
    exclusiveOther = false,
    allowModifierMultiSelect = false,
    clearOnSkip = false,
    globalKeyboardShortcuts = false,
    restoreFocusOnNavigate = false,
    disabled = false,
    size,
    class: className,
    onkeydown,
    ...restProps
  }: AskUserQuestionsProps = $props();

  const uid = $props.id();
  const contextSize = useSize();
  const surface = useSurface();
  let internalIndex = $state(untrack(() => defaultCurrentIndex));
  let internalAnswers = $state<Record<string, AskUserAnswer>>(
    untrack(() => ({ ...defaultAnswers })),
  );
  let latestAnswers = $state<Record<string, AskUserAnswer>>(
    untrack(() => controlledAnswers ?? internalAnswers),
  );
  let rootElement = $state<HTMLElement | null>(null);
  let rowsElement = $state<HTMLElement | null>(null);
  let otherInput = $state<HTMLTextAreaElement | null>(null);
  let hover = $state.raw<ProximityHover>();
  let freeTextError = $state<string | null>(null);
  const pendingRows = new Map<number, HTMLElement>();

  const resolvedSize = $derived(size ?? contextSize);
  const compact = $derived(resolvedSize === 'compact');
  const index = $derived(currentIndex ?? internalIndex);
  const safeIndex = $derived(Math.max(0, Math.min(index, Math.max(0, questions.length - 1))));
  const question = $derived(questions[safeIndex]);
  const questionId = $derived(question ? (question.id ?? `q-${safeIndex}`) : '');
  const titleId = $derived(`${uid}-${questionId}-title`);
  const errorId = $derived(`${uid}-${questionId}-error`);
  const currentAnswers = $derived(controlledAnswers ?? internalAnswers);
  const currentAnswer = $derived(currentAnswers[questionId]);
  const selectedIds = $derived(currentAnswer?.selectedIds ?? []);
  const otherText = $derived(currentAnswer?.otherText ?? '');
  const hasOtherAnswer = $derived(otherText.trim().length > 0 || currentAnswer?.hasAttachments);
  const options = $derived(question?.options ?? []);
  let multiQuestionId = $state<string>();
  const isMulti = $derived(
    Boolean(question?.multiSelect) ||
      (allowModifierMultiSelect && (multiQuestionId === questionId || selectedIds.length > 1)),
  );
  const isFreeText = $derived(Boolean(question?.freeText));
  const multiline = $derived(question?.freeTextMultiline !== false);
  const allowOther = $derived(!isFreeText && Boolean(question?.allowOther));
  const otherIndex = $derived(allowOther ? options.length : -1);
  const rowCount = $derived(options.length + (allowOther ? 1 : 0));
  const firstSelectedIndex = $derived(
    options.findIndex((option, optionIndex) =>
      selectedIds.includes(option.id ?? `o-${optionIndex}`),
    ),
  );
  const selectedIndexes = $derived.by(() => {
    const indexes = new Set<number>();
    options.forEach((option, optionIndex) => {
      if (selectedIds.includes(option.id ?? `o-${optionIndex}`)) indexes.add(optionIndex);
    });
    return indexes;
  });
  const canSubmit = $derived(
    !disabled &&
      (isFreeText ? otherText.trim().length > 0 : selectedIds.length > 0 || hasOtherAnswer),
  );
  const optionsLocked = $derived(
    disabled ||
      (exclusiveOther &&
        !question?.multiSelect &&
        (otherText.length > 0 || currentAnswer?.hasAttachments)),
  );
  const showSkip = $derived(
    (alwaysShowSkip || questions.length > 1) && question?.skippable !== false,
  );
  const showSubmit = $derived(
    isMulti || isFreeText || (showOtherSubmit && allowOther && hasOtherAnswer),
  );
  const showBackAction = $derived(showBack && safeIndex > 0);
  const showFooter = $derived(
    Boolean(footerActions) || showBackAction || showSkip || showSubmit || Boolean(freeTextError),
  );

  $effect(() => {
    if (controlledAnswers !== undefined) latestAnswers = controlledAnswers;
  });

  $effect(() => {
    questionId;
    freeTextError = null;
    hover?.setActiveIndex(null);
    if (isFreeText) {
      void tick().then(() => otherInput?.focus({ preventScroll: true }));
    }
  });

  let fittedHeight = 0;
  let manuallyResized = false;

  function fitOtherInput() {
    const el = otherInput;
    if (!el || manuallyResized) return;
    el.style.height = 'auto';
    if (el.scrollHeight === 0) return;
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
    const maxLines = question?.otherAutoGrowMaxLines;
    const cap = maxLines && Number.isFinite(lineHeight) ? lineHeight * maxLines : Infinity;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    fittedHeight = el.offsetHeight;
    hover?.measure();
  }

  $effect(() => {
    const el = otherInput;
    const maxLines = question?.otherAutoGrowMaxLines;
    if (!el) return;
    manuallyResized = false;
    untrack(fitOtherInput);
    if (!maxLines || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (Math.abs(el.offsetHeight - fittedHeight) > 1) {
        manuallyResized = true;
        return;
      }
      if (el.offsetWidth !== lastWidth) {
        lastWidth = el.offsetWidth;
        fitOtherInput();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  $effect(() => {
    otherText;
    questionId;
    void tick().then(fitOtherInput);
  });

  const connectRows: Action<HTMLElement> = (node) => {
    rowsElement = node;
    const rowHover = createProximityHover(node);
    hover = rowHover;
    pendingRows.forEach((element, rowIndex) => hover?.registerItem(rowIndex, element));
    return {
      destroy() {
        rowHover.destroy();
        // Keep the outgoing store available until its highlight subtree unmounts.
        // An instant transition can flush child effects during action teardown.
        if (rowsElement === node) rowsElement = null;
      },
    };
  };

  const registerRow: Action<HTMLElement, number> = (node, rowIndex) => {
    let registeredIndex = rowIndex;
    pendingRows.set(registeredIndex, node);
    hover?.registerItem(registeredIndex, node);
    return {
      update(nextIndex) {
        if (nextIndex === registeredIndex) return;
        pendingRows.delete(registeredIndex);
        hover?.registerItem(registeredIndex, null);
        registeredIndex = nextIndex;
        pendingRows.set(registeredIndex, node);
        hover?.registerItem(registeredIndex, node);
      },
      destroy() {
        pendingRows.delete(registeredIndex);
        hover?.registerItem(registeredIndex, null);
      },
    };
  };

  onMount(() => {
    if (rootElement) mountedInstances.push(rootElement);
    document.addEventListener('keydown', handleDocumentKeydown);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeydown);
      const mountedIndex = rootElement ? mountedInstances.indexOf(rootElement) : -1;
      if (mountedIndex >= 0) mountedInstances.splice(mountedIndex, 1);
    };
  });

  function optionId(option: AskUserOption, optionIndex: number) {
    return option.id ?? `o-${optionIndex}`;
  }

  function writeAnswers(
    update: (previous: Record<string, AskUserAnswer>) => Record<string, AskUserAnswer>,
  ) {
    const next = update(latestAnswers);
    latestAnswers = next;
    if (controlledAnswers === undefined) internalAnswers = next;
    onAnswersChange?.(next);
    return next;
  }

  function setIndex(next: number, snapshot = latestAnswers) {
    const shouldRestoreFocus =
      restoreFocusOnNavigate && rootElement?.contains(document.activeElement);
    if (currentIndex === undefined) internalIndex = next;
    onCurrentIndexChange?.(next, snapshot);
    if (shouldRestoreFocus) restoreFirstRow();
  }

  function restoreFirstRow() {
    void tick().then(() => {
      const firstRow = pendingRows.get(0);
      if (firstRow?.getAttribute('aria-disabled') !== 'true') firstRow?.focus();
    });
  }

  function goNext(snapshot: Record<string, AskUserAnswer>) {
    if (safeIndex >= questions.length - 1) onComplete?.(snapshot);
    else setIndex(safeIndex + 1, snapshot);
  }

  function selectSingle(id: string) {
    if (!question || optionsLocked) return;
    const snapshot = writeAnswers((previous) => ({
      ...previous,
      [questionId]: {
        questionId,
        selectedIds: [id],
        otherText: previous[questionId]?.otherText || undefined,
        hasAttachments: previous[questionId]?.hasAttachments,
        skipped: false,
      },
    }));
    goNext(snapshot);
  }

  function toggleMulti(id: string) {
    if (!question || disabled) return;
    writeAnswers((previous) => {
      const existing = previous[questionId];
      const nextSelected = new Set(existing?.selectedIds ?? []);
      if (nextSelected.has(id)) nextSelected.delete(id);
      else nextSelected.add(id);
      return {
        ...previous,
        [questionId]: {
          questionId,
          selectedIds: [...nextSelected],
          otherText: existing?.otherText,
          hasAttachments: existing?.hasAttachments,
          skipped: false,
        },
      };
    });
  }

  function updateOther(text: string) {
    if (disabled) return;
    freeTextError = null;
    writeAnswers((previous) => ({
      ...previous,
      [questionId]: {
        questionId,
        selectedIds:
          exclusiveOther && !question?.multiSelect && text.length > 0
            ? []
            : (previous[questionId]?.selectedIds ?? []),
        otherText: text,
        hasAttachments: previous[questionId]?.hasAttachments,
        skipped: false,
      },
    }));
  }

  function submitOther() {
    if (!question || disabled) return;
    const text = (latestAnswers[questionId]?.otherText ?? '').trim();
    if (!text && (isFreeText || !latestAnswers[questionId]?.hasAttachments)) return;
    if (isFreeText && question.freeTextValidate) {
      const validationMessage = question.freeTextValidate(text);
      if (validationMessage) {
        freeTextError = validationMessage;
        return;
      }
    }
    freeTextError = null;
    const snapshot = writeAnswers((previous) => ({
      ...previous,
      [questionId]: {
        questionId,
        selectedIds: previous[questionId]?.selectedIds ?? [],
        otherText: text,
        hasAttachments: previous[questionId]?.hasAttachments,
        skipped: false,
      },
    }));
    goNext(snapshot);
  }

  function skip() {
    if (!question || disabled) return;
    const snapshot = writeAnswers((previous) => ({
      ...previous,
      [questionId]: {
        questionId,
        selectedIds: clearOnSkip ? [] : (previous[questionId]?.selectedIds ?? []),
        otherText: clearOnSkip ? undefined : previous[questionId]?.otherText,
        hasAttachments: clearOnSkip ? undefined : previous[questionId]?.hasAttachments,
        skipped: true,
      },
    }));
    onSkip?.(questionId, safeIndex);
    goNext(snapshot);
  }

  function back() {
    if (disabled) return;
    const shouldRestoreFocus =
      restoreFocusOnNavigate && rootElement?.contains(document.activeElement);
    onBack?.(safeIndex);
    if (!onBack && safeIndex > 0) setIndex(safeIndex - 1);
    else if (shouldRestoreFocus) restoreFirstRow();
  }

  function finishMulti() {
    if (!canSubmit) return;
    if (!isMulti && allowOther) submitOther();
    else goNext(latestAnswers);
  }

  function handleDocumentKeydown(event: KeyboardEvent) {
    if (!question || disabled || !rootElement || event.isComposing || event.defaultPrevented)
      return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const modal = target?.closest<HTMLElement>('[aria-modal="true"]');
    if (modal && !modal.contains(rootElement)) return;
    const activeInstance = mountedInstances.find((element) =>
      element.contains(document.activeElement),
    );
    if (activeInstance ? activeInstance !== rootElement : mountedInstances.at(-1) !== rootElement)
      return;
    if (
      target &&
      mountedInstances.some((element) => element !== rootElement && element.contains(target))
    )
      return;
    if (
      globalKeyboardShortcuts &&
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      canSubmit
    ) {
      event.preventDefault();
      if (isFreeText) submitOther();
      else finishMulti();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTextEntryTarget(target)) return;
    if (event.key < '1' || event.key > '9') return;
    const optionIndex = Number.parseInt(event.key, 10) - 1;
    if (optionIndex < options.length) {
      event.preventDefault();
      const id = optionId(options[optionIndex], optionIndex);
      if (isMulti) toggleMulti(id);
      else if (!optionsLocked) selectSingle(id);
    } else if (allowOther && optionIndex === options.length) {
      event.preventDefault();
      otherInput?.focus();
    }
  }

  function focusRow(rowIndex: number) {
    if (allowOther && rowIndex === otherIndex) otherInput?.focus();
    else rowsElement?.querySelector<HTMLElement>(`[data-proximity-index="${rowIndex}"]`)?.focus();
    hover?.setActiveIndex(rowIndex);
  }

  function handleRowsKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    // eslint-disable-next-line intent/no-hand-written-typing-check -- arrow keys leave the Other textarea only at its first/last caret position, which needs a native textarea's selectionStart/selectionEnd.
    const isTextInput = target.tagName === 'TEXTAREA';
    if (isTextInput && !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    if (
      isTextInput &&
      event.key === 'ArrowUp' &&
      (target as HTMLTextAreaElement).selectionStart > 0
    )
      return;
    if (
      isTextInput &&
      event.key === 'ArrowDown' &&
      (target as HTMLTextAreaElement).selectionEnd < (target as HTMLTextAreaElement).value.length
    )
      return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'ArrowLeft' && showBackAction) back();
      else if (event.key === 'ArrowRight' && showSkip) skip();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || rowCount === 0) return;
    event.preventDefault();
    event.stopPropagation();
    let next = 0;
    if (event.key === 'End') next = rowCount - 1;
    else if (event.key !== 'Home') {
      const base = isTextInput ? otherIndex : (hover?.activeIndex ?? -1);
      next = (base + (event.key === 'ArrowDown' ? 1 : -1) + rowCount) % rowCount;
    }
    focusRow(next);
  }

  function handleRootKeydown(event: KeyboardEvent) {
    onkeydown?.(event);
    if (
      event.isComposing ||
      event.defaultPrevented ||
      event.key !== 'Enter' ||
      (!event.metaKey && !event.ctrlKey)
    )
      return;
    if (!isMulti && !isFreeText) return;
    event.preventDefault();
    if (isFreeText) submitOther();
    else finishMulti();
  }

  function handleRowMousedown(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea, [contenteditable]')) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).focus();
  }

  function handleRowsFocus(event: FocusEvent) {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-proximity-index]');
    if (!row) return;
    const rowIndex = Number(row.dataset.proximityIndex);
    hover?.setActiveIndex(rowIndex);
  }

  function handleRowsBlur(event: FocusEvent) {
    if (rowsElement?.contains(event.relatedTarget as Node)) return;
    hover?.setActiveIndex(null);
  }

  function stepOut(node: HTMLElement) {
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    return crispOut(node, { tier: 'fast', y: -2 });
  }

  function stepIn(node: HTMLElement) {
    node.inert = false;
    node.removeAttribute('aria-hidden');
    return springIn(node, { tier: 'slow', y: 4, scale: 1 });
  }
</script>

{#snippet arrowLeft()}
  <svg class="hidden size-3.5 sm:block" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="m9.5 3.5-4.5 4.5 4.5 4.5M5 8h8"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
{/snippet}

{#snippet arrowRight()}
  <svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="m6.5 3.5 4.5 4.5-4.5 4.5M3 8h8"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
{/snippet}

{#snippet skipArrow()}
  <svg class="size-3.5 text-muted-foreground" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3 5v3a3 3 0 0 0 3 3h6m-3-3 3 3-3 3"
      stroke="currentColor"
      stroke-width="1.25"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
{/snippet}

{#snippet shortcut()}
  <kbd
    aria-hidden="true"
    class="hidden h-[18px] min-w-[18px] items-center justify-center rounded-(--radius-small) bg-primary-ink/15 px-1 font-sans text-xs leading-none tracking-wide text-primary-ink sm:inline-flex"
  >
    {typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : '⌃'}↵
  </kbd>
{/snippet}

{#snippet component()}
  <div
    bind:this={rootElement}
    data-slot="ask-user-questions"
    class={cn(
      'relative w-full max-w-[520px] overflow-hidden rounded-(--radius-large) border border-border wrap-anywhere',
      surfaceClasses(clampSurface(surface + 1)),
      className,
    )}
    onkeydown={handleRootKeydown}
    {...restProps}
  >
    {#if !question}
      <!-- i18n-ignore (reference primitive empty-state default) -->
      <p class="p-5 text-[13px] text-muted-foreground">No questions.</p>
    {:else}
      {#if showCounter}
        <div
          data-slot="ask-user-questions-metadata"
          class={cn(
            'flex items-center text-muted-foreground type-caption',
            centered && 'justify-center text-center',
            compact ? 'px-5 pt-2.5 pb-1.5' : 'px-5 pt-3.5 pb-2 sm:pt-4',
          )}
        >
          <!-- i18n-ignore (reference primitive progress label) -->
          <span class="shrink-0 tabular-nums">Question {safeIndex + 1} of {questions.length}</span>
        </div>
      {/if}

      <div use:animatedHeight={true}>
        <!-- With the root's wrap-anywhere, a shrinkable column keeps unbreakable tokens
             (e.g. snake_case names) from widening the step past the clipped card. -->
        <div class="grid grid-cols-1">
          {#key questionId}
            <div
              data-animated-height-target
              class={cn(
                'col-start-1 row-start-1 flex min-w-0 flex-col gap-2 px-5',
                !showCounter && (compact ? 'pt-2.5' : 'pt-3.5'),
                showFooter ? 'pb-1' : compact ? 'pb-2 sm:pb-2.5' : 'pb-2.5 sm:pb-3',
              )}
              in:stepIn
              out:stepOut
            >
              <div
                class={cn(
                  'flex min-w-0 gap-x-2 gap-y-1',
                  centered ? 'flex-col items-center text-center' : 'flex-wrap items-start',
                )}
                data-slot="ask-user-questions-header"
              >
                {#if question.header}
                  <p
                    class={cn(
                      'min-w-0 type-caption text-muted-foreground',
                      centered ? 'w-full' : 'grow basis-48',
                    )}
                  >
                    {question.header}
                  </p>
                {:else}
                  <h3
                    id={titleId}
                    class={cn(
                      'min-w-0 text-[16px] font-semibold leading-snug text-foreground',
                      centered ? 'w-full' : 'grow basis-48',
                    )}
                  >
                    {question.title}
                  </h3>
                {/if}
                {#if headerActions}
                  <span
                    class={cn(
                      'flex max-w-full shrink-0 flex-wrap items-center gap-1',
                      centered ? 'justify-center' : 'ml-auto justify-end',
                    )}
                  >
                    {@render headerActions()}
                  </span>
                {/if}
              </div>
              {#if question.header}
                <h3
                  id={titleId}
                  class={cn(
                    'text-[16px] font-semibold leading-snug text-foreground',
                    centered && 'text-center',
                  )}
                >
                  {question.title}
                </h3>
              {/if}
              {#if question.description}
                <p
                  class={cn(
                    'text-xs leading-snug text-muted-foreground',
                    centered && 'text-center',
                  )}
                >
                  {question.description}
                </p>
              {/if}

              {#if isFreeText}
                <div
                  role="group"
                  style:--color-card={`hsl(${SURFACE_VALUE[clampSurface(surface + 1)]})`}
                  aria-labelledby={titleId}
                  class={cn(
                    'relative mt-1 cursor-text rounded-(--radius-small) hover:bg-hover focus-within:bg-card! focus-within:ring-1 focus-within:ring-inset focus-within:ring-border transition-colors duration-spring-fast ease-spring-fast motion-reduce:transition-none',
                    compact ? '-mx-2.5 px-2.5 py-2' : '-mx-3 px-3 py-2.5',
                    multiline ? 'min-h-[76px]' : compact ? 'min-h-8' : 'min-h-10',
                  )}
                  onpointerdown={(event) => {
                    if (!disabled && event.target !== otherInput) otherInput?.focus();
                  }}
                >
                  <Textarea
                    bind:ref={otherInput}
                    rows={1}
                    value={otherText}
                    placeholder={question.freeTextPlaceholder ?? DEFAULT_FREE_TEXT_PLACEHOLDER}
                    aria-labelledby={titleId}
                    aria-describedby={freeTextError ? errorId : undefined}
                    aria-invalid={freeTextError ? 'true' : undefined}
                    {disabled}
                    oninput={(event) => updateOther(event.currentTarget.value)}
                    onkeydown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !event.isComposing &&
                        !event.shiftKey &&
                        !event.metaKey &&
                        !event.ctrlKey &&
                        !multiline
                      ) {
                        event.preventDefault();
                        submitOther();
                      }
                    }}
                    class={cn(
                      'block min-h-0! w-full resize-none overflow-hidden rounded-none border-0 bg-transparent hover:bg-transparent p-0 text-foreground shadow-none placeholder:text-muted-foreground',
                      compact ? 'text-xs' : 'type-caption',
                    )}
                  />
                </div>
              {:else}
                <div
                  bind:this={rowsElement}
                  use:connectRows
                  role={isMulti ? 'group' : 'radiogroup'}
                  aria-labelledby={titleId}
                  class={cn('relative flex flex-col gap-0.5', compact ? '-mx-2.5' : '-mx-3')}
                  onfocusin={handleRowsFocus}
                  onfocusout={handleRowsBlur}
                  onkeydown={handleRowsKeydown}
                >
                  {#if hover}
                    {@const rowHover = hover}
                    <ProximityHighlight
                      store={rowHover}
                      {selectedIndexes}
                      selectedClass="bg-selected"
                      hoverClass={rowHover.activeIndex === otherIndex
                        ? 'bg-transparent'
                        : 'bg-hover'}
                    />
                  {/if}

                  {#each options as option, optionIndex (optionId(option, optionIndex))}
                    {@const id = optionId(option, optionIndex)}
                    {@const selected = selectedIds.includes(id)}
                    {@const chipPosition = question.chipPosition ?? 'right'}
                    {@const hasStackedDescription =
                      question.layout === 'stacked' && Boolean(option.description?.trim())}
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (the runtime role is radio or checkbox) -->
                    <div
                      use:registerRow={optionIndex}
                      data-proximity-index={optionIndex}
                      data-chip-position={chipPosition}
                      data-layout={question.layout ?? 'inline'}
                      data-state={selected ? 'checked' : 'unchecked'}
                      role={isMulti ? 'checkbox' : 'radio'}
                      aria-checked={selected}
                      aria-disabled={optionsLocked || undefined}
                      tabindex={!optionsLocked &&
                      (optionIndex === firstSelectedIndex ||
                        (firstSelectedIndex < 0 && optionIndex === 0))
                        ? 0
                        : -1}
                      class={cn(
                        'group/question-row relative z-10 flex cursor-pointer select-none',
                        compact ? 'px-2.5' : 'px-3',
                        chipPosition === 'left' ? 'gap-2' : 'gap-3',
                        hasStackedDescription ? 'items-start' : 'items-center',
                        hasStackedDescription
                          ? compact
                            ? 'min-h-12 py-1'
                            : 'min-h-14 py-2'
                          : compact
                            ? 'min-h-8 py-1'
                            : 'min-h-10 py-1.5',
                        'rounded-(--radius-small)',
                      )}
                      onmousedown={handleRowMousedown}
                      onclick={(event) => {
                        if (optionsLocked) return;
                        if (allowModifierMultiSelect && event.metaKey) {
                          multiQuestionId = questionId;
                          toggleMulti(id);
                        } else if (isMulti) toggleMulti(id);
                        else selectSingle(id);
                      }}
                      onkeydown={(event) => {
                        if (
                          (event.key === ' ' || event.key === 'Enter') &&
                          !event.metaKey &&
                          !event.ctrlKey
                        ) {
                          event.preventDefault();
                          // A key still held from the control that moved focus here must not answer.
                          if (event.repeat) return;
                          if (isMulti) toggleMulti(id);
                          else selectSingle(id);
                        }
                      }}
                    >
                      {#snippet chip()}
                        <span
                          class={cn(
                            'relative inline-flex shrink-0 items-center justify-center',
                            compact ? 'size-6' : 'size-7',
                            hasStackedDescription && '-mt-px',
                          )}
                        >
                          <span
                            aria-hidden="true"
                            class={cn(
                              'absolute inline-flex items-center justify-center text-xs transition-[opacity,font-weight] duration-spring-fast ease-spring-fast motion-reduce:transition-none',
                              compact ? 'size-[18px]' : 'size-5',
                              isMulti && 'rounded-(--radius-small) border',
                              isMulti && selected
                                ? 'border-primary bg-primary font-semibold text-primary-foreground'
                                : isMulti
                                  ? 'border-border text-muted-foreground'
                                  : selected
                                    ? 'font-semibold text-foreground'
                                    : 'text-muted-foreground',
                              chipPosition === 'right' &&
                                !isMulti &&
                                'group-hover/question-row:opacity-0 group-focus/question-row:opacity-0',
                            )}>{optionIndex + 1}</span
                          >
                          {#if chipPosition === 'right' && !isMulti}
                            <span
                              aria-hidden="true"
                              class="absolute inset-0 inline-flex scale-75 items-center justify-center rounded-(--radius-small) bg-primary text-primary-foreground opacity-0 transition-[opacity,transform] duration-spring-fast ease-spring-fast group-hover/question-row:scale-100 group-hover/question-row:opacity-100 group-focus/question-row:scale-100 group-focus/question-row:opacity-100 motion-reduce:transition-none"
                            >
                              {@render arrowRight()}
                            </span>
                          {/if}
                        </span>
                      {/snippet}

                      {#if chipPosition === 'left'}{@render chip()}{/if}
                      <span
                        class={cn(
                          'min-w-0 flex-1 leading-snug',
                          compact ? 'text-xs' : 'type-caption',
                          question.layout === 'stacked'
                            ? 'flex flex-col gap-0.5'
                            : 'inline-flex items-center',
                        )}
                      >
                        <span class="font-normal text-foreground">{option.title}</span>
                        {#if option.description}
                          {#if question.layout !== 'stacked'}<span aria-hidden="true">&nbsp;</span
                            >{/if}
                          <span
                            class={cn(
                              'text-muted-foreground',
                              question.layout === 'stacked' && 'text-xs',
                            )}>{option.description}</span
                          >
                        {/if}
                      </span>
                      {#if chipPosition === 'right'}
                        {@render chip()}
                      {:else if !isMulti}
                        <span
                          class="relative inline-flex size-7 shrink-0 items-center justify-center"
                        >
                          <span
                            aria-hidden="true"
                            class="absolute inset-0 inline-flex scale-75 items-center justify-center rounded-(--radius-small) bg-primary text-primary-foreground opacity-0 transition-[opacity,transform] duration-spring-fast ease-spring-fast group-hover/question-row:scale-100 group-hover/question-row:opacity-100 group-focus/question-row:scale-100 group-focus/question-row:opacity-100 motion-reduce:transition-none"
                          >
                            {@render arrowRight()}
                          </span>
                        </span>
                      {/if}
                    </div>
                  {/each}

                  {#if allowOther}
                    <div
                      role="presentation"
                      use:registerRow={otherIndex}
                      data-proximity-index={otherIndex}
                      data-chip-position={question.chipPosition ?? 'right'}
                      data-state={otherText.length > 0 || currentAnswer?.hasAttachments
                        ? 'checked'
                        : 'unchecked'}
                      class={cn(
                        'relative z-10 flex cursor-text rounded-(--radius-small)',
                        question.otherAutoGrowMaxLines ? 'items-start' : 'items-center',
                        compact ? 'px-2.5' : 'px-3',
                        question.chipPosition === 'left' ? 'gap-2' : 'gap-3',
                        compact ? 'min-h-8 py-1' : 'min-h-10 py-1.5',
                      )}
                      onpointerdown={(event) => {
                        if (event.target !== otherInput) otherInput?.focus();
                      }}
                    >
                      {#if question.chipPosition === 'left'}
                        <span
                          aria-hidden="true"
                          class={cn(
                            'inline-flex shrink-0 items-center justify-center text-xs',
                            compact ? 'size-6' : 'size-7',
                          )}>{otherIndex + 1}</span
                        >
                      {/if}
                      <Textarea
                        bind:ref={otherInput}
                        noFocusStyle
                        rows={1}
                        value={otherText}
                        placeholder={question.otherPlaceholder ?? DEFAULT_OTHER_PLACEHOLDER}
                        aria-label={question.otherAriaLabel ??
                          question.otherPlaceholder ??
                          DEFAULT_OTHER_ARIA_LABEL}
                        {disabled}
                        onpaste={(event) => {
                          if (!disabled) onOtherPaste?.(event, questionId);
                        }}
                        oninput={(event) => updateOther(event.currentTarget.value)}
                        onkeydown={(event) => {
                          if (
                            event.key === 'Enter' &&
                            !event.shiftKey &&
                            !event.isComposing &&
                            (!isMulti || question.otherEnterSubmits)
                          ) {
                            event.preventDefault();
                            if (isMulti && otherText.trim().length === 0) finishMulti();
                            else submitOther();
                          }
                        }}
                        onclick={(event) => event.stopPropagation()}
                        class={cn(
                          'min-h-0! min-w-0 flex-1 rounded-none border-0 bg-transparent hover:bg-transparent p-0 leading-snug text-foreground shadow-none placeholder:text-muted-foreground',
                          compact ? 'text-xs' : 'type-caption',
                          question.otherAutoGrowMaxLines
                            ? 'min-h-[1lh]! resize-y overflow-y-auto'
                            : 'resize-none overflow-hidden',
                        )}
                      />
                      {#if question.chipPosition !== 'left'}
                        <span
                          aria-hidden="true"
                          class={cn(
                            'inline-flex shrink-0 items-center justify-center text-xs',
                            compact ? 'size-6' : 'size-7',
                          )}>{otherIndex + 1}</span
                        >
                      {/if}
                    </div>
                  {/if}
                </div>
              {/if}
              {#if allowOther}
                {@render otherAttachments?.(questionId)}
              {/if}
              {#if showFooter}
                <div class={cn('pt-1', compact ? 'pb-1.5' : 'pb-2')}>
                  <div
                    data-slot="ask-user-questions-footer"
                    class={cn(
                      '-mx-2 flex flex-wrap items-center gap-2 sm:-mx-3',
                      centered ? 'justify-center' : 'justify-between',
                    )}
                  >
                    <div
                      class={cn(
                        'relative flex min-w-0 max-w-full flex-wrap items-center gap-1',
                        centered
                          ? !footerActions && !showBackAction && !freeTextError && 'hidden'
                          : 'flex-1',
                      )}
                    >
                      {@render footerActions?.()}
                      {#if showBackAction}
                        <span
                          in:scale={{ tier: 'fast' }}
                          out:crispOut={{ tier: 'fast', scale: 0.85 }}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            leadingIcon={arrowLeft}
                            class="pl-3 sm:pl-1.5"
                            {disabled}
                            onclick={back}>{backLabel}</Button
                          >
                        </span>
                      {/if}
                      {#if freeTextError}
                        <p
                          id={errorId}
                          role="alert"
                          class="min-w-0 px-2 text-left text-xs leading-snug text-danger sm:px-3"
                          in:springIn={{ tier: 'fast', y: -2 }}
                        >
                          {freeTextError}
                        </p>
                      {/if}
                    </div>
                    <div
                      class={cn(
                        'relative flex min-w-0 max-w-full flex-wrap items-center gap-2',
                        centered && 'justify-center',
                      )}
                    >
                      {#if showSkip}
                        <span
                          in:scale={{ tier: 'fast' }}
                          out:crispOut={{ tier: 'fast', scale: 0.85 }}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            trailingIcon={skipArrow}
                            class="pr-3 sm:pr-[6px]"
                            {disabled}
                            onclick={skip}>{skipLabel}</Button
                          >
                        </span>
                      {/if}
                      {#if showSubmit}
                        <span
                          in:scale={{ tier: 'fast' }}
                          out:crispOut={{ tier: 'fast', scale: 0.85 }}
                        >
                          <Button
                            variant="primary"
                            size="sm"
                            trailingIcon={shortcut}
                            class="pr-3 sm:pr-[6px]"
                            disabled={!canSubmit}
                            onclick={isFreeText ? submitOther : finishMulti}
                          >
                            <!-- i18n-ignore (reference primitive action defaults) -->
                            {question.nextLabel ??
                              (safeIndex >= questions.length - 1 ? 'Finish' : 'Continue')}
                          </Button>
                        </span>
                      {/if}
                    </div>
                  </div>
                </div>
              {/if}
            </div>
          {/key}
        </div>
      </div>
    {/if}
  </div>
{/snippet}

{#if size}
  <SizeProvider {size}>{@render component()}</SizeProvider>
{:else}
  {@render component()}
{/if}
