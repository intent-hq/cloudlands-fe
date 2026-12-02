<script lang="ts">
  import type { NodeViewProps } from '@tiptap/core';
  import { NodeViewWrapper } from '$lib/utils/tiptap/svelte-node-view';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoLightbox from '$lib/components/ui/VideoLightbox.svelte';
  import { parseWorkspaceFileImageUrl } from '$lib/utils/image-actions';
  import {
    parseIntentFileTarget,
    workspaceAssetVideoSource,
  } from '$lib/utils/workspace-file-image';
  import { m } from '$shared/paraglide/messages.js';

  let { node, selected, editor, extension, getPos }: NodeViewProps = $props();

  let videoUrl = $derived<string>(node.attrs.src ?? '');
  let videoName = $derived<string>(node.attrs.name || m.chat_videoBlock_fromAgent_label());
  let lightboxOpen = $state(false);
  let openerElement: HTMLElement | null = $state(null);
  let failedVideoUrl = $state<string | null>(null);
  let configuredWorkspaceId = $derived<string | undefined>(extension.options.workspaceId);
  let mimeType = $derived(workspaceAssetVideoSource(videoUrl, configuredWorkspaceId)?.mimeType);
  let workspaceFile = $derived(parseWorkspaceFileImageUrl(videoUrl));
  let intentFile = $derived(parseIntentFileTarget(videoUrl, configuredWorkspaceId));
  let unavailablePath = $derived(workspaceFile?.path ?? intentFile?.path);
  let unavailableWorkspaceId = $derived(
    workspaceFile?.workspaceId ?? intentFile?.workspaceId ?? configuredWorkspaceId,
  );

  function openLightbox(event: MouseEvent | KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    // Editable notes refocus through ProseMirror on close; a DOM focus would drop the selection.
    openerElement =
      !editor.isEditable && event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    lightboxOpen = true;
  }

  function handleVideoClick(event: MouseEvent) {
    const modified = event.shiftKey || event.metaKey || event.ctrlKey || event.altKey;
    // Modifier clicks extend or change the editor selection instead.
    if (editor.isEditable && modified) return;
    openLightbox(event);
  }

  function handleVideoKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    openLightbox(event);
  }

  // Leave the video selected in an editable note so Delete acts on it.
  function reselectVideo() {
    if (!editor.isEditable) return;
    const pos = getPos();
    if (typeof pos === 'number') editor.chain().setNodeSelection(pos).focus().run();
  }
</script>

<NodeViewWrapper class={`note-video-node${selected ? ' selected' : ''}`}>
  <div class="group relative inline-block max-w-full">
    {#if failedVideoUrl === videoUrl}
      <div class="flex items-center gap-2" contenteditable="false">
        <MediaUnavailable
          name={videoName}
          reason="load-failed"
          path={unavailablePath}
          workspaceId={unavailableWorkspaceId}
        />
        <VideoActionsMenu {videoUrl} {videoName} {mimeType} sourceKind="workspace" />
      </div>
    {:else}
      <!-- ProseMirror still selects the video on mousedown; the click opens the player. -->
      <span
        role="button"
        tabindex="0"
        draggable="true"
        data-drag-handle
        class="relative block cursor-pointer"
        aria-label={m.chat_videoBlock_play_ariaLabel({ name: videoName })}
        onclick={handleVideoClick}
        onkeydown={handleVideoKeydown}
      >
        <!-- svelte-ignore a11y_media_has_caption (a muted still preview; the lightbox plays it) -->
        <video
          src={videoUrl}
          preload="metadata"
          muted
          playsinline
          tabindex="-1"
          aria-hidden="true"
          class="markdown-video pointer-events-none block max-w-full rounded-md"
          onerror={() => (failedVideoUrl = videoUrl)}
        ></video>
        <span class="absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <span
            class="flex size-11 shrink-0 items-center justify-center rounded-full bg-black/60 text-white shadow-(--elevation-raised) transition-colors group-hover:bg-black/75 motion-reduce:transition-none forced-colors:border"
          >
            <svg viewBox="0 0 20 20" class="ml-0.5 size-5" fill="currentColor">
              <path d="m7 5 7 5-7 5V5Z" />
            </svg>
          </span>
        </span>
      </span>
      <div
        class="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        contenteditable="false"
      >
        <VideoActionsMenu {videoUrl} {videoName} {mimeType} sourceKind="workspace" />
      </div>
    {/if}
  </div>
</NodeViewWrapper>

<VideoLightbox
  bind:open={lightboxOpen}
  {videoUrl}
  {videoName}
  {mimeType}
  sourceKind="workspace"
  {openerElement}
  onClose={reselectVideo}
/>

<style>
  :global(.note-video-node) {
    display: block;
  }

  :global(.note-video-node.selected video) {
    outline: 1px solid hsl(var(--ring));
    outline-offset: 2px;
  }
</style>
