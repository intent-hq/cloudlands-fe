<script lang="ts">
  import type { Snippet } from 'svelte';
  import { canLoadMediaUrl } from '$lib/utils/media-provenance';
  import type { VideoSource } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoLightbox from '$lib/components/ui/VideoLightbox.svelte';
  import VideoPlayBadge from '$lib/components/ui/VideoPlayBadge.svelte';
  import { MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import { Button } from '$lib/components/ui/button';
  import { parseWorkspaceFileImageUrl } from '$lib/utils/image-actions';
  import {
    resolveWorkspaceMediaUrl,
    videoPreload,
    workspaceAssetImageSource,
  } from '$lib/utils/workspace-file-image';
  import { isInCondensedTranscript } from '$lib/utils/condensed-transcript';
  import { isElectronPlatform } from '$lib/utils/platform-capabilities';
  import { getResponseActivityContext } from './response-activity-context';

  interface Props {
    source: VideoSource;
    name?: string;
    poster?: string;
    workspaceId?: string;
    allowFileMedia?: boolean;
    canOpenFile?: () => boolean;
    fluid?: boolean;
    compact?: boolean;
    compactPreview?: Snippet;
  }

  let {
    source,
    name = m.chat_videoBlock_fromAgent_label(),
    poster,
    workspaceId,
    allowFileMedia = true,
    canOpenFile,
    fluid = false,
    compact = false,
    compactPreview,
  }: Props = $props();
  let lightboxOpen = $state(false);
  let videoActionsOpen = $state(false);
  let frameReady = $state(false);
  let frameUnavailable = $state(false);
  let triggerRef: HTMLButtonElement | null = $state(null);
  let root = $state<HTMLDivElement>();
  const condensed = $derived(root ? isInCondensedTranscript(root) : false);

  const rawVideoUrl = $derived(
    source.kind === 'inline' ? `data:${source.mimeType};base64,${source.data}` : source.url,
  );
  const videoUrl = $derived(resolveWorkspaceMediaUrl(rawVideoUrl, isElectronPlatform()));
  function canUseMedia(url: string) {
    return canLoadMediaUrl(url, allowFileMedia && canOpenFile?.() !== false);
  }
  const blocked = $derived(!canUseMedia(rawVideoUrl));
  // Condensed view: a web renderer without a media bridge has no handler for
  // workspace video schemes, so it shows the unavailable row immediately.
  const responseActivity = getResponseActivityContext();
  const webUnloadable = $derived(
    !!responseActivity?.enabled &&
      !isElectronPlatform() &&
      /^workspace-(?:file|asset):/i.test(videoUrl),
  );
  const unavailable = $derived(frameUnavailable || webUnloadable);
  const workspaceFile = $derived(parseWorkspaceFileImageUrl(rawVideoUrl));
  const safePoster = $derived.by(() => {
    if (!poster || !canUseMedia(poster)) return undefined;
    if (/^data:image\/(?:gif|jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(poster)) return poster;
    if (poster.startsWith('workspace-asset://')) {
      const asset = workspaceAssetImageSource(poster, workspaceId);
      return asset ? resolveWorkspaceMediaUrl(asset, isElectronPlatform()) : undefined;
    }
    if (poster.startsWith('workspace-file://')) {
      const target = parseWorkspaceFileImageUrl(poster);
      if (!target) return undefined;
      if (workspaceId && target.workspaceId !== workspaceId) return undefined;
      return resolveWorkspaceMediaUrl(poster, isElectronPlatform());
    }
    try {
      const url = new URL(poster);
      return url.protocol === 'https:' && !url.username && !url.password ? poster : undefined;
    } catch {
      return undefined;
    }
  });

  function markFrameReady() {
    frameReady = true;
    frameUnavailable = false;
  }

  function handleContextMenu(event: MouseEvent) {
    if (compactPreview || blocked || unavailable) return;
    event.preventDefault();
    event.stopPropagation();
    videoActionsOpen = true;
  }
</script>

{#snippet videoMenu(inlineTrigger = false)}
  <VideoActionsMenu
    {videoUrl}
    videoName={name}
    workspacePath={workspaceFile?.path}
    sourceKind={source.kind}
    mimeType={source.mimeType}
    {inlineTrigger}
  />
{/snippet}

<div
  bind:this={root}
  class="my-2 min-w-0 max-w-2xl"
  style:height={compactPreview ? '100%' : undefined}
  data-chat-video
>
  {#if blocked}
    <MediaUnavailable {name} reason="load-failed" />
  {:else if unavailable && condensed}
    <!-- The menu joins the row's own actions, styled like them. -->
    <MediaUnavailable
      {name}
      reason="load-failed"
      path={workspaceFile?.path}
      workspaceId={workspaceFile?.workspaceId}
    >
      {#snippet trailing()}
        {@render videoMenu(true)}
      {/snippet}
    </MediaUnavailable>
  {:else if unavailable}
    <div class="flex items-center gap-2">
      <MediaUnavailable
        {name}
        reason="load-failed"
        path={workspaceFile?.path}
        workspaceId={workspaceFile?.workspaceId}
      />
      {@render videoMenu(true)}
    </div>
  {:else}
    <div
      class="group relative aspect-video w-full max-w-2xl {fluid ? 'max-h-72' : 'max-h-40'}"
      style:height={compactPreview ? '100%' : undefined}
      style:width={fluid ? 'min(100%, calc(18rem * 16 / 9))' : 'min(100%, calc(10rem * 16 / 9))'}
    >
      <Button
        bind:ref={triggerRef}
        wrapContent={false}
        type="button"
        variant="ghost"
        size="default"
        class="relative block size-full cursor-pointer overflow-hidden rounded-lg border border-border bg-muted/40 p-0 shadow-(--elevation-raised) focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 forced-colors:border"
        aria-label={m.chat_videoBlock_play_ariaLabel({ name })}
        data-testid="chat-video-snapshot"
        onclick={() => {
          if (canUseMedia(rawVideoUrl)) lightboxOpen = true;
        }}
        oncontextmenu={handleContextMenu}
      >
        {#if compactPreview}{@render compactPreview()}{:else}
          <div
            class="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            {#if !fluid}<svg viewBox="0 0 24 24" class="size-10" fill="none">
                <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" />
                <path d="m10 9 5 3-5 3V9Z" fill="currentColor" />
              </svg>{/if}
          </div>
          <video
            src={videoUrl}
            poster={safePoster}
            preload={videoPreload(videoUrl)}
            muted
            playsinline
            tabindex="-1"
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 size-full object-contain transition-opacity duration-spring-fast ease-spring-fast motion-reduce:transition-none {safePoster ||
            (frameReady && !frameUnavailable)
              ? 'opacity-100'
              : 'opacity-0'}"
            onloadeddata={markFrameReady}
            onerror={() => (frameUnavailable = true)}
          ></video>
          <VideoPlayBadge {compact} />
        {/if}
      </Button>
      {#if !compactPreview}
        <VideoActionsMenu
          {videoUrl}
          videoName={name}
          workspacePath={workspaceFile?.path}
          sourceKind={source.kind}
          mimeType={source.mimeType}
          bind:open={videoActionsOpen}
          triggerClass={MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS}
        />
      {/if}
    </div>
  {/if}
</div>

{#if !unavailable && !blocked}
  <VideoLightbox
    bind:open={lightboxOpen}
    {videoUrl}
    videoName={name}
    poster={safePoster}
    sourceKind={source.kind}
    mimeType={source.mimeType}
    openerElement={triggerRef}
  />
{/if}
