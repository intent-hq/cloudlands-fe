<!-- @catalog-exempt: full-screen overlay composed from MediaLightbox and VideoPlayer; previewed in video-media.preview.svelte -->

<script lang="ts">
  import type { VideoSource } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import MediaLightbox from '$lib/components/ui/MediaLightbox.svelte';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoPlayer from '$lib/components/ui/VideoPlayer.svelte';
  import { MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';

  interface Props {
    open?: boolean;
    videoUrl: string;
    videoName?: string;
    poster?: string;
    sourceKind?: VideoSource['kind'];
    mimeType?: string;
    openerElement?: HTMLElement | null;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    videoUrl,
    videoName = m.chat_videoBlock_fromAgent_label(),
    poster,
    sourceKind,
    mimeType,
    openerElement = null,
    onClose,
  }: Props = $props();

  let videoActionsOpen = $state(false);
  let videoPlayer: VideoPlayer | undefined = $state();

  $effect(() => {
    if (!open) videoActionsOpen = false;
  });

  function handleKeydown(event: KeyboardEvent) {
    if (videoActionsOpen) return;
    videoPlayer?.handleKeydown(event);
  }

  function handleContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    videoActionsOpen = true;
  }
</script>

{#snippet actions()}
  <VideoActionsMenu
    {videoUrl}
    {videoName}
    {sourceKind}
    {mimeType}
    bind:open={videoActionsOpen}
    triggerClass={MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS}
    contentClass="z-[calc(var(--layer-modal)+2)]"
  />
{/snippet}

<MediaLightbox
  bind:open
  ariaLabel={m.chat_videoBlock_dialog_title({ name: videoName })}
  closeLabel={m.chat_videoBlock_close_ariaLabel()}
  {openerElement}
  {onClose}
  {actions}
  onKeydown={handleKeydown}
>
  <div
    data-media-lightbox-content
    data-video-lightbox-root
    class="flex max-h-[90vh] max-w-[90vw] cursor-default flex-col items-center justify-center"
  >
    <VideoPlayer
      bind:this={videoPlayer}
      src={videoUrl}
      {poster}
      name={videoName}
      videoTestId="chat-video-player"
      errorMode="inline"
      menuContentClass="z-[calc(var(--layer-modal)+2)]"
      containerClass="shadow-(--elevation-overlay)"
      videoClass="max-h-[85vh] max-w-[90vw]"
      onContextMenu={handleContextMenu}
    />
  </div>
</MediaLightbox>
