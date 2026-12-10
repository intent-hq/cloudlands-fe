<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faPaperPlane } from '@fortawesome/free-solid-svg-icons';
  import Portal from '$lib/components/ui/Portal.svelte';
  import type { Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    x: number;
    y: number;
    workspace: Workspace;
    noteId?: string;
    initialMessage?: string;
    onSubmit?: (event: CustomEvent<{ userMessage: string }>) => void;
    onClose?: () => void;
  }

  // workspace and noteId are passed through but not used in this component
  // They're part of the Props interface for consistency with parent expectations
  let {
    x = 0,
    y = 0,

    workspace: _workspace,

    noteId: _noteId,
    initialMessage = '',
    onSubmit,
    onClose,
  }: Props = $props();

  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  let userMessage = $state(initialMessage);
  let textareaRef: HTMLTextAreaElement | null = $state(null);

  // Update userMessage when initialMessage prop changes
  $effect(() => {
    userMessage = initialMessage;
  });

  function handleSubmit() {
    // Allow submission even with empty message
    onSubmit?.(
      new CustomEvent('submit', {
        detail: { userMessage: userMessage.trim() },
      }),
    );
  }

  function handleClose() {
    onClose?.();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      handleClose();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  onMount(() => {
    // Focus the textarea when dialog opens - use setTimeout to ensure DOM is ready after portal renders
    setTimeout(() => {
      textareaRef?.focus();
    }, 0);
  });

  // Calculate adjusted position to keep dialog in viewport
  let adjustedX = $derived.by(() => {
    const dialogWidth = 280;
    const padding = 12;
    // Center the dialog horizontally on x, clamped to viewport
    const centered = x - dialogWidth / 2;
    const maxX = (typeof window !== 'undefined' ? window.innerWidth : 1000) - dialogWidth - padding;
    return Math.max(padding, Math.min(centered, maxX));
  });
</script>

<!-- Render through portal to avoid clipping -->
<Portal layer="popover-submenu">
  <!-- Backdrop - click outside to close -->
  <Button
    variant="ghost"
    class="fixed inset-0 z-50 bg-transparent"
    onclick={handleClose}
    aria-label={m.tiptap_launchDialog_close_ariaLabel()}
    type="button"
  ></Button>

  <!-- Compact floating popover - positioned below the bubble menu -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="launch-dialog fixed z-60"
    style="left: {adjustedX}px; top: {y}px;"
    onmousedown={(e) => e.stopPropagation()}
  >
    <div class="flex items-end gap-1.5">
      <Textarea
        bind:ref={textareaRef}
        bind:value={userMessage}
        placeholder={m.tiptap_launchDialog_message_placeholder()}
        onkeydown={handleKeyDown}
        class="launch-textarea"
        rows={1}
      ></Textarea>
      <Button
        size="icon"
        iconOnly
        onclick={handleSubmit}
        class="launch-submit-btn"
        aria-label={m.tiptap_launchDialog_send_ariaLabel()}
      >
        <Fa icon={faPaperPlane} size="xs" />
      </Button>
    </div>
    <div class="launch-hint">
      {m.tiptap_launchDialog_hint_before()} <kbd>{m.tiptap_launchDialog_enterKey_label()}</kbd>
      {m.tiptap_launchDialog_hint_middle()} <kbd>{m.tiptap_launchDialog_escKey_label()}</kbd>
      {m.tiptap_launchDialog_hint_after()}
    </div>
  </div>
</Portal>

<style>
  .launch-dialog {
    background-color: hsl(var(--popover));
    border: 1px solid hsl(var(--border));
    border-radius: 8px;
    box-shadow: var(--elevation-overlay);
    padding: 8px;
    width: 280px;
    animation: launchDialogIn 0.15s ease-out;
  }

  :global(.launch-textarea) {
    flex: 1;
    min-height: 32px;
    max-height: 120px;
    padding: 6px 10px;
    font-size: 13px;
    line-height: 1.4;
    color: hsl(var(--foreground));
    background-color: hsl(var(--muted) / 0.3);
    border: 1px solid transparent;
    border-radius: 6px;
    resize: none;
    outline: none;
    transition: all 0.15s ease;
    field-sizing: content;
  }

  :global(.launch-textarea::placeholder) {
    color: hsl(var(--muted-foreground) / 0.6);
  }

  :global(.launch-textarea:focus) {
    background-color: hsl(var(--background));
    border-color: hsl(var(--border));
  }

  /* Sizing comes from the Button `icon` size (square, zero padding). */
  :global(.launch-submit-btn) {
    flex-shrink: 0;
    border: none;
    background-color: hsl(var(--primary));
    color: hsl(var(--primary-foreground));
    border-radius: 6px;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  :global(.launch-submit-btn:hover) {
    background-color: hsl(var(--primary) / 0.9);
    transform: scale(1.02);
  }

  :global(.launch-submit-btn:active) {
    transform: scale(0.98);
  }

  .launch-hint {
    margin-top: 6px;
    font-size: 11px;
    color: hsl(var(--muted-foreground) / 0.5);
    text-align: center;
  }

  .launch-hint kbd {
    display: inline-block;
    padding: 1px 4px;
    font-size: 11px;
    font-family: inherit;
    background-color: hsl(var(--muted) / 0.5);
    border-radius: 3px;
  }

  @keyframes launchDialogIn {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }
</style>
