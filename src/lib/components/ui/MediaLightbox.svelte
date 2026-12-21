<!-- @catalog-exempt: portal-mounted full-screen dialog covered by __tests__/MediaLightbox.test.ts; no catalog fixtures yet -->

<script module lang="ts">
  // A lightbox that asked another opener to take over, closed once that
  // lightbox opens so the two swap in one frame.
  let pendingHandoff: { source: symbol; close: () => void } | null = null;
</script>

<script lang="ts">
  import {
    getOwnedPopupContext,
    createOwnedPopupRegistration,
  } from '$lib/components/ui/owned-popup-context';
  import type { Snippet } from 'svelte';
  import { fade, type MotionTransitionConfig } from '$lib/motion';
  import { faXmark } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import Portal from './Portal.svelte';
  import Button from './button/button.svelte';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { registerWindowScrim } from '$lib/utils/window-scrim';

  interface Props {
    open?: boolean;
    ariaLabel: string;
    closeLabel: string;
    /** `handoff` is true when another opener's lightbox replaces this one. */
    onClose?: (details: { handoff: boolean }) => void;
    openerElement?: HTMLElement | null;
    children: Snippet;
    actions?: Snippet;
    caption?: string;
    onKeydown?: (event: KeyboardEvent) => void;
    onCopy?: (event: ClipboardEvent) => void;
  }

  let {
    open = $bindable(false),
    ariaLabel,
    closeLabel,
    onClose,
    openerElement = null,
    children,
    actions,
    caption,
    onKeydown,
    onCopy,
  }: Props = $props();

  const popupOwner = getOwnedPopupContext();
  const registerOwnedPopup = createOwnedPopupRegistration(() => close());
  let dialogElement: HTMLDivElement | null = $state(null);
  let closeButtonElement: HTMLButtonElement | null = $state(null);
  const instanceId = Symbol('media-lightbox');
  let skipFade = false;

  function close({ handoff = false } = {}) {
    if (!open) return;
    skipFade = handoff;
    if (pendingHandoff?.source === instanceId) pendingHandoff = null;
    open = false;
    onClose?.({ handoff });
    if (!handoff && openerElement?.isConnected) openerElement.focus({ preventScroll: true });
  }

  /**
   * Open the media behind another opener. A different lightbox that opens in
   * response replaces this one without a fade; a host that reuses this
   * lightbox just swaps its content.
   */
  export function handOffTo(opener: HTMLElement) {
    pendingHandoff = { source: instanceId, close: () => close({ handoff: true }) };
    opener.scrollIntoView({ block: 'nearest' });
    opener.click();
  }

  function lightboxFade(
    node: Element,
    _params: unknown,
    options: { direction?: 'in' | 'out' | 'both' },
  ): MotionTransitionConfig {
    if (skipFade) return { duration: 0 };
    return fade(node, { tier: 'moderate' }, options);
  }

  $effect.pre(() => {
    if (!open) return;
    const handoff = pendingHandoff;
    skipFade = handoff !== null && handoff.source !== instanceId;
    if (skipFade && handoff) {
      pendingHandoff = null;
      handoff.close();
    }
  });

  function handleBackdropClick(event: MouseEvent) {
    // The second click of the double-click that opened the lightbox.
    if (event.detail > 1) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-media-lightbox-content], [role="toolbar"], button, input')) return;
    close();
  }

  function handleKeydown(event: KeyboardEvent) {
    onKeydown?.(event);
    if (event.defaultPrevented || event.key !== 'Tab' || !dialogElement) return;

    const focusable = Array.from(
      dialogElement.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  $effect(() => {
    if (!open) return;
    return pushEscapeLayer(() => {
      // Escape that ends element full screen (e.g. a video's Full screen
      // button) only leaves full screen; the lightbox stays open.
      if (document.fullscreenElement) return;
      close();
    });
  });

  // Released as soon as the lightbox closes, not once it has left the page.
  $effect(() => {
    if (!open || !dialogElement) return;
    return registerWindowScrim(dialogElement);
  });

  $effect(() => {
    if (!open || !closeButtonElement) return;
    requestAnimationFrame(() => closeButtonElement?.focus());
  });
</script>

{#if open}
  <Portal target={popupOwner?.target() ?? 'body'} layer="lightbox">
    <div
      bind:this={dialogElement}
      data-media-lightbox-root
      data-image-lightbox-root
      class="fixed inset-0 z-[calc(var(--layer-modal)+1)] flex cursor-zoom-out flex-col items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      style="pointer-events: auto;"
      onclick={handleBackdropClick}
      onkeydown={handleKeydown}
      oncopy={onCopy}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      tabindex="-1"
      transition:lightboxFade
    >
      <div
        use:registerOwnedPopup
        class="absolute right-4 top-4 z-[calc(var(--layer-modal)+2)] flex items-center gap-1"
      >
        {#if actions}
          {@render actions()}
        {/if}
        <Button
          variant="ghost"
          size="icon"
          class="text-white hover:bg-white/20 hover:text-white"
          onclick={() => close()}
          aria-label={closeLabel}
          bind:ref={closeButtonElement}
        >
          <Fa icon={faXmark} size="lg" />
        </Button>
      </div>

      <div use:registerOwnedPopup class="flex min-h-0 w-full flex-1 items-center justify-center">
        {@render children()}
      </div>
      {#if caption}
        <p
          class="mt-2 max-w-[90vw] rounded-md bg-black/60 px-3 py-1.5 text-center text-sm text-white"
        >
          {caption}
        </p>
      {/if}
    </div>
  </Portal>
{/if}
