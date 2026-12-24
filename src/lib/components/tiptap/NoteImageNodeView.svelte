<script lang="ts">
  import type { NodeViewProps } from '@tiptap/core';
  import { NodeViewWrapper } from '$lib/utils/tiptap/svelte-node-view';
  import ImageActionsMenu from '$lib/components/ui/ImageActionsMenu.svelte';
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import { MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import { parseWorkspaceFileImageUrl, supportsImageActions } from '$lib/utils/image-actions';
  import { parseIntentFileTarget } from '$lib/utils/workspace-file-image';
  import { m } from '$shared/paraglide/messages.js';

  let { node, selected, editor, extension, getPos }: NodeViewProps = $props();

  let imageUrl = $derived<string>(node.attrs.src ?? '');
  let imageName = $derived<string>(
    node.attrs.alt || node.attrs.title || m.ui_imageLightbox_image_alt(),
  );
  let lightboxOpen = $state(false);
  let imageActionsOpen = $state(false);
  let openerElement: HTMLElement | null = $state(null);
  let galleryOpener: HTMLElement | null = $state(null);
  let failedImageUrl = $state<string | null>(null);
  let configuredWorkspaceId = $derived<string | undefined>(extension.options.workspaceId);
  let workspaceFile = $derived(parseWorkspaceFileImageUrl(imageUrl));
  let intentFile = $derived(parseIntentFileTarget(imageUrl, configuredWorkspaceId));
  let unavailableReason = $derived<'missing' | 'unsupported' | 'load-failed' | null>(
    node.attrs.mediaUnsupported
      ? 'unsupported'
      : failedImageUrl === imageUrl
        ? 'load-failed'
        : null,
  );
  let unavailablePath = $derived(workspaceFile?.path ?? intentFile?.path);
  let unavailableWorkspaceId = $derived(
    workspaceFile?.workspaceId ?? intentFile?.workspaceId ?? configuredWorkspaceId,
  );

  function openLightbox(event: MouseEvent | KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    galleryOpener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    // Editable notes refocus through ProseMirror on close; a DOM focus would drop the selection.
    openerElement = editor.isEditable ? null : galleryOpener;
    lightboxOpen = true;
  }

  function handleImageClick(event: MouseEvent) {
    const modified = event.shiftKey || event.metaKey || event.ctrlKey || event.altKey;
    // Modifier clicks extend or change the editor selection instead.
    if (editor.isEditable && modified) return;
    openLightbox(event);
  }

  // Leave the image selected in an editable note so Delete or a drag acts on it.
  function reselectImage({ handoff }: { handoff: boolean }) {
    // An arrow key moved to another image; its lightbox keeps focus.
    if (handoff || !editor.isEditable) return;
    const pos = getPos();
    if (typeof pos === 'number') editor.chain().setNodeSelection(pos).focus().run();
  }

  function handleImageKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    openLightbox(event);
  }

  function handleContextMenu(event: MouseEvent) {
    if (!supportsImageActions(imageUrl)) return;
    event.preventDefault();
    event.stopPropagation();
    imageActionsOpen = true;
  }
</script>

<NodeViewWrapper
  class={`note-image-node${selected ? ' selected' : ''}${editor.isEditable ? ' editable' : ''}`}
>
  <div class="group relative inline-block max-w-full">
    {#if unavailableReason}
      <MediaUnavailable
        name={imageName}
        reason={unavailableReason}
        path={unavailablePath}
        workspaceId={unavailableWorkspaceId}
      />
    {:else}
      <!-- ProseMirror still selects the image on mousedown; the click opens the preview. -->
      <span
        role="button"
        tabindex="0"
        data-lightbox-opener
        onclick={handleImageClick}
        onkeydown={handleImageKeydown}
        oncontextmenu={handleContextMenu}
      >
        <img
          src={imageUrl}
          alt={imageName}
          title={node.attrs.title ?? undefined}
          class="note-image max-w-full rounded-md"
          onerror={() => (failedImageUrl = imageUrl)}
          draggable="true"
        />
      </span>
      <div contenteditable="false">
        <ImageActionsMenu
          {imageUrl}
          {imageName}
          bind:open={imageActionsOpen}
          triggerClass={MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS}
        />
      </div>
    {/if}
  </div>
</NodeViewWrapper>

<ImageLightbox
  bind:open={lightboxOpen}
  {imageUrl}
  {imageName}
  {openerElement}
  {galleryOpener}
  onClose={reselectImage}
  showActionsMenu
/>

<style>
  :global(.note-image-node) {
    display: block;
  }

  :global(.note-image-node.selected) img {
    outline: 1px solid hsl(var(--ring));
    outline-offset: 2px;
  }

  :global(.note-image-node) img {
    cursor: zoom-in;
  }
</style>
