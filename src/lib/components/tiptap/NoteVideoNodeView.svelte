<script lang="ts">
  import type { NodeViewProps } from '@tiptap/core';
  import { NodeViewWrapper } from '$lib/utils/tiptap/svelte-node-view';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoLightbox from '$lib/components/ui/VideoLightbox.svelte';
  import VideoPlayBadge from '$lib/components/ui/VideoPlayBadge.svelte';
  import { MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';
  import { parseWorkspaceFileImageUrl } from '$lib/utils/image-actions';
  import {
    parseIntentFileTarget,
    videoPreload,
    workspaceAssetVideoSource,
  } from '$lib/utils/workspace-file-image';
  import { m } from '$shared/paraglide/messages.js';

  let { node, selected, editor, extension, getPos }: NodeViewProps = $props();

  let videoUrl = $derived<string>(node.attrs.src ?? '');
  let videoName = $derived<string>(node.attrs.name || m.chat_videoBlock_fromAgent_label());
  let lightboxOpen = $state(false);
  let videoActionsOpen = $state(false);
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

  function handleContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    videoActionsOpen = true;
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
        <VideoActionsMenu {videoUrl} {videoName} {mimeType} sourceKind="workspace" inlineTrigger />
      </div>
    {:else}
      <!-- ProseMirror still selects the video on mousedown; the click opens the player. -->
      <span
        role="button"
        tabindex="0"
        draggable="true"
        data-drag-handle
        class="relative block cursor-pointer overflow-hidden rounded-lg border border-border bg-muted/40 shadow-(--elevation-raised)"
        aria-label={m.chat_videoBlock_play_ariaLabel({ name: videoName })}
        onclick={handleVideoClick}
        onkeydown={handleVideoKeydown}
        oncontextmenu={handleContextMenu}
      >
        <!-- svelte-ignore a11y_media_has_caption (a muted still preview; the lightbox plays it) -->
        <video
          src={videoUrl}
          preload={videoPreload(videoUrl)}
          muted
          playsinline
          tabindex="-1"
          aria-hidden="true"
          class="markdown-video pointer-events-none block max-w-full"
          onerror={() => (failedVideoUrl = videoUrl)}
        ></video>
        <VideoPlayBadge />
      </span>
      <div contenteditable="false">
        <VideoActionsMenu
          {videoUrl}
          {videoName}
          {mimeType}
          sourceKind="workspace"
          bind:open={videoActionsOpen}
          triggerClass={MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS}
        />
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
