<!-- @catalog-exempt: full-screen overlay composed from MediaLightbox and ZoomPanViewport; no catalog fixtures yet -->

<script lang="ts">
  /**
   * ImageLightbox - Full-screen image preview lightbox
   *
   * Opens images in a full-screen overlay with dark backdrop.
   * Closes on Escape, backdrop click, or X button.
   * Keyboard accessible with focus trap and focus return.
   * Left/Right arrows open the previous/next image of the opener's gallery.
   */
  import MediaLightbox from './MediaLightbox.svelte';
  import ImageActionsMenu from '$lib/components/ui/ImageActionsMenu.svelte';
  import ZoomPanViewport from '$lib/components/ui/ZoomPanViewport.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { supportsImageActions } from '$lib/utils/image-actions';
  import type { Action } from 'svelte/action';
  import { adjacentLightboxOpener } from './lightbox-gallery';
  import {
    MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS,
    MEDIA_ACTIONS_OVERLAY_TRIGGER_CLASS,
  } from '$lib/components/ui/media-action-trigger';
  import { cn } from '$lib/utils.js';
  import { Button } from '$lib/components/ui/button';
  import ImageAnnotator from '$lib/components/chat/ImageAnnotator.svelte';
  import { imageAnnotationHost } from '$lib/components/chat/image-annotation';
  import PencilSimpleIcon from 'phosphor-svelte/lib/PencilSimpleIcon';

  interface Props {
    open?: boolean;
    imageUrl: string;
    imageName?: string;
    onClose?: (details: { handoff: boolean }) => void;
    /** Element that opened the lightbox, to return focus on close */
    openerElement?: HTMLElement | null;
    /** Gallery position for arrow keys when focus returns elsewhere; defaults to `openerElement`. */
    galleryOpener?: HTMLElement | null;
    /** Show the image actions (download / copy / info) ellipsis menu. */
    showActionsMenu?: boolean;
    imageLoader?: Action<HTMLImageElement, string>;
    readImage?: (source: string, signal?: AbortSignal) => Promise<Blob>;
    /** Replaces annotating a copy for chat; `null` when only a thumbnail is loaded. */
    onAnnotate?: (() => void) | null;
  }

  let {
    open = $bindable(false),
    imageUrl,
    imageName = m.ui_imageLightbox_image_alt(),
    onClose,
    openerElement = null,
    galleryOpener = null,
    showActionsMenu = false,
    imageLoader,
    readImage,
    onAnnotate,
  }: Props = $props();

  let mediaLightbox: MediaLightbox | undefined = $state();
  let zoomPanViewport: ZoomPanViewport | undefined = $state();
  let pannable = $state(false);
  let imageActionsMenu: ImageActionsMenu | undefined = $state();
  let imageActionsOpen = $state(false);
  let annotator: ImageAnnotator | undefined = $state();
  const annotatable = $derived(
    open &&
      onAnnotate !== null &&
      supportsImageActions(imageUrl) &&
      (!!onAnnotate || !!imageAnnotationHost(galleryOpener ?? openerElement)),
  );

  function annotate() {
    if (!onAnnotate) return void annotator?.start(galleryOpener ?? openerElement);
    open = false;
    onAnnotate();
  }

  function restoreFocus() {
    onClose?.({ handoff: false });
    if (openerElement?.isConnected) openerElement.focus({ preventScroll: true });
  }

  $effect(() => {
    if (!open) imageActionsOpen = false;
  });

  function handleKeydown(e: KeyboardEvent) {
    handleCopy(e);
    if (e.defaultPrevented) return;
    if (!zoomPanViewport?.handleKeydown(e)) handleArrowKey(e);
  }

  function handleArrowKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || imageActionsOpen) return;
    if (e.target instanceof HTMLInputElement) return;
    const direction = e.key === 'ArrowLeft' ? -1 : 1;
    const next = adjacentLightboxOpener(galleryOpener ?? openerElement, direction);
    if (!next) return;
    e.preventDefault();
    mediaLightbox?.handOffTo(next);
  }

  function handleCopy(event: KeyboardEvent | ClipboardEvent) {
    if (open && showActionsMenu) imageActionsMenu?.handleCopy(event);
  }

  function handleContextMenu(event: MouseEvent) {
    if (!showActionsMenu || !supportsImageActions(imageUrl)) return;
    event.preventDefault();
    event.stopPropagation();
    imageActionsOpen = true;
  }

  function attachImage(node: HTMLImageElement, source: string) {
    return imageLoader?.(node, source);
  }
</script>

{#snippet actions()}
  {#if annotatable}
    <Button
      variant="plain"
      size="icon-sm"
      wrapContent={false}
      class={cn(MEDIA_ACTIONS_OVERLAY_TRIGGER_CLASS, MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS)}
      aria-label={m.browser_embedded_annotate_label()}
      tooltip={m.browser_embedded_annotate_label()}
      tooltipContentClass="z-[calc(var(--layer-modal)+2)]"
      data-image-annotate
      onclick={annotate}
    >
      <PencilSimpleIcon size={18} />
    </Button>
  {/if}
  {#if showActionsMenu}
    <ImageActionsMenu
      bind:this={imageActionsMenu}
      {imageUrl}
      {imageName}
      {readImage}
      bind:open={imageActionsOpen}
      triggerClass={MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS}
      contentClass="z-[calc(var(--layer-modal)+2)]"
    />
  {/if}
{/snippet}

<MediaLightbox
  bind:this={mediaLightbox}
  bind:open
  ariaLabel={m.ui_imageLightbox_preview_ariaLabel()}
  closeLabel={m.ui_imageLightbox_close_ariaLabel()}
  {onClose}
  {openerElement}
  {actions}
  onKeydown={handleKeydown}
  onCopy={handleCopy}
>
  {#key imageUrl}
    <ZoomPanViewport bind:this={zoomPanViewport} bind:pannable>
      <img
        src={imageUrl}
        use:attachImage={imageUrl}
        alt={imageName}
        class="max-h-[90vh] max-w-[90vw] rounded-lg object-contain {pannable
          ? ''
          : 'cursor-default'}"
        draggable={!pannable}
        data-media-lightbox-content
        oncontextmenu={handleContextMenu}
      />
    </ZoomPanViewport>
  {/key}
</MediaLightbox>

<ImageAnnotator
  bind:this={annotator}
  {imageUrl}
  {imageName}
  {readImage}
  onOpen={() => (open = false)}
  onCancel={restoreFocus}
/>
