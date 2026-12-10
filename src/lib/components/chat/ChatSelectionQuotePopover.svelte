<script lang="ts">
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faArrowDown, faQuoteLeft } from '@fortawesome/free-solid-svg-icons';
  import Portal from '$lib/components/ui/Portal.svelte';
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { m } from '$shared/paraglide/messages.js';
  import {
    computeQuotePopoverPosition,
    type QuotePopoverBounds,
    type SelectionAnchorRect,
  } from './chat-selection-quote';

  interface Props {
    quotedText: string;
    copyText: string;
    value: string;
    anchorRect: SelectionAnchorRect;
    bounds: QuotePopoverBounds;
    onValueChange: (value: string) => void;
    onCommit: (comment: string) => void;
    onCancel: () => void;
  }

  let {
    quotedText,
    copyText,
    value,
    anchorRect,
    bounds,
    onValueChange,
    onCommit,
    onCancel,
  }: Props = $props();

  let popoverRef: HTMLDivElement | null = $state(null);
  let textareaRef: HTMLTextAreaElement | null = $state(null);
  let popoverHeight = $state(92);
  let hasAutoFocused = false;
  let hasTakenFocus = false;

  const position = $derived(computeQuotePopoverPosition(anchorRect, bounds, popoverHeight));

  export function isAwaitingInitialFocus(): boolean {
    return !hasAutoFocused;
  }

  function handleFocusIn() {
    hasTakenFocus = true;
  }

  function handleFocusOut(event: FocusEvent) {
    if (!hasTakenFocus || !popoverRef) return;
    const next = event.relatedTarget;
    if (next instanceof Node && popoverRef.contains(next)) return;
    onCancel();
  }

  function handlePopoverPointerDown(event: PointerEvent) {
    const target = event.target;
    const clickedButton = target instanceof Element && !!target.closest('button');
    const clickedTextarea = target instanceof Node && !!textareaRef?.contains(target);
    if (!clickedButton && !clickedTextarea) {
      // Prevent mousedown from shifting focus onto the tabindex="-1" dialog container.
      event.preventDefault();
      focusAtEnd();
    }
  }

  function focusAtEnd() {
    if (!textareaRef) return;
    textareaRef.focus({ preventScroll: true });
    const end = textareaRef.value.length;
    textareaRef.setSelectionRange(end, end);
    hasTakenFocus = true;
  }

  $effect(() => {
    if (!textareaRef || hasAutoFocused) return;
    hasAutoFocused = true;
    focusAtEnd();
  });

  function handleInput(event: Event) {
    const target = event.currentTarget as HTMLTextAreaElement;
    onValueChange(target.value);
  }

  function handleSubmit() {
    onCommit(value);
  }

  function handleContainerKeyDown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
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
      handleSubmit();
    }
  }

  onMount(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && popoverRef?.contains(target)) return;
      onCancel();
    };

    const handleCopy = (event: ClipboardEvent) => {
      const textarea = textareaRef;
      if (
        textarea &&
        document.activeElement === textarea &&
        textarea.selectionStart !== textarea.selectionEnd
      ) {
        return;
      }
      const nativeSelection = window.getSelection();
      if (nativeSelection && !nativeSelection.isCollapsed) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', copyText);
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('copy', handleCopy);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('copy', handleCopy);
    };
  });
</script>

<Portal layer="popover">
  <div
    bind:this={popoverRef}
    bind:clientHeight={popoverHeight}
    role="dialog"
    tabindex="-1"
    aria-label={m.chat_selectionQuote_dialog_ariaLabel()}
    onpointerdown={handlePopoverPointerDown}
    onkeydown={handleContainerKeyDown}
    onfocusin={handleFocusIn}
    onfocusout={handleFocusOut}
    data-testid="chat-selection-quote-popover"
    data-placement={position.placement}
    class="overlay-surface fixed flex flex-col gap-1.5 bg-popover p-2 text-foreground"
    style="left: {position.left}px; top: {position.top}px; width: {position.width}px;"
  >
    <div
      class="flex items-start gap-1.5 rounded-md bg-muted/50 px-2 py-1 type-caption text-muted-foreground"
      data-testid="chat-selection-quote-preview"
    >
      <Fa icon={faQuoteLeft} size="xs" class="mt-1 shrink-0 opacity-60" />
      <span class="min-w-0 flex-1 line-clamp-2 break-words whitespace-pre-wrap">{quotedText}</span>
    </div>
    <div class="flex items-end gap-1.5 pl-2 pr-0.5">
      <Textarea
        bind:ref={textareaRef}
        {value}
        oninput={handleInput}
        onkeydown={handleKeyDown}
        variant="inline"
        autoResize
        minHeight={24}
        maxHeight={120}
        noFocusStyle
        rows={1}
        placeholder={m.chat_selectionQuote_input_placeholder()}
        aria-label={m.chat_selectionQuote_input_ariaLabel()}
        data-testid="chat-selection-quote-input"
        class="min-w-0 flex-1 py-1 type-caption leading-5 placeholder:text-muted-foreground!"
      />
      <Button
        type="button"
        variant="primary"
        size="icon-sm"
        iconOnly
        onclick={handleSubmit}
        aria-label={m.chat_selectionQuote_insert_ariaLabel()}
        data-testid="chat-selection-quote-submit"
        class="shrink-0"
      >
        <Fa icon={faArrowDown} size="xs" />
      </Button>
    </div>
  </div>
</Portal>
