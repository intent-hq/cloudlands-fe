<script lang="ts">
  import type { Snippet } from 'svelte';
  import { canLoadMediaUrl } from '$lib/utils/media-provenance';
  import type { VideoSource } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoLightbox from '$lib/components/ui/VideoLightbox.svelte';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import { Button } from '$lib/components/ui/button';
  import { parseWorkspaceFileImageUrl } from '$lib/utils/image-actions';
  import { isInCondensedTranscript } from '$lib/utils/condensed-transcript';
  import { isElectronPlatform } from '$lib/utils/platform-capabilities';
  import { getResponseActivityContext } from './response-activity-context';
  import { workspaceAssetImageSource } from '$lib/utils/workspace-file-image';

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
  let frameReady = $state(false);
  let frameUnavailable = $state(false);
  let triggerRef: HTMLButtonElement | null = $state(null);
  let root = $state<HTMLDivElement>();
  const condensed = $derived(root ? isInCondensedTranscript(root) : false);

  const videoUrl = $derived(
    source.kind === 'inline' ? `data:${source.mimeType};base64,${source.data}` : source.url,
  );
  function canUseMedia(url: string) {
    return canLoadMediaUrl(url, allowFileMedia && canOpenFile?.() !== false);
  }
  const blocked = $derived(!canUseMedia(videoUrl));
  // Condensed view: a web renderer has no handler for workspace video schemes, so it
  // shows the unavailable row at once instead of a load that can only fail.
  const responseActivity = getResponseActivityContext();
  const webUnloadable = $derived(
    !!responseActivity?.enabled &&
      !isElectronPlatform() &&
      /^workspace-(?:file|asset):/i.test(videoUrl),
  );
  const unavailable = $derived(frameUnavailable || webUnloadable);
  const workspaceFile = $derived(parseWorkspaceFileImageUrl(videoUrl));
  const safePoster = $derived.by(() => {
    if (!poster || !canUseMedia(poster)) return undefined;
    if (/^data:image\/(?:gif|jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(poster)) return poster;
    if (poster.startsWith('workspace-asset://')) {
      return workspaceAssetImageSource(poster, workspaceId) ?? undefined;
    }
    if (poster.startsWith('workspace-file://')) {
      const target = parseWorkspaceFileImageUrl(poster);
      if (!target) return undefined;
      if (workspaceId && target.workspaceId !== workspaceId) return undefined;
      return poster;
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
</script>

{#snippet videoMenu(inlineTrigger = false)}
  <VideoActionsMenu
    {videoUrl}
    videoName={name}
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
      <VideoActionsMenu
        {videoUrl}
        videoName={name}
        sourceKind={source.kind}
        mimeType={source.mimeType}
      />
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
          if (canUseMedia(videoUrl)) lightboxOpen = true;
        }}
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
            preload="metadata"
            muted
            playsinline
            tabindex="-1"
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 size-full object-contain transition-opacity motion-reduce:transition-none {safePoster ||
            (frameReady && !frameUnavailable)
              ? 'opacity-100'
              : 'opacity-0'}"
            onloadeddata={markFrameReady}
            onerror={() => (frameUnavailable = true)}
          ></video>
          <span
            class="absolute inset-0 flex items-center justify-center bg-black/10 transition-colors group-hover:bg-black/20 motion-reduce:transition-none forced-colors:bg-transparent"
            aria-hidden="true"
          >
            <span
              class="flex {compact
                ? 'size-6'
                : 'size-11'} shrink-0 aspect-square items-center justify-center rounded-full border border-white/70 bg-black/60 text-white shadow-(--elevation-raised) forced-colors:border forced-colors:bg-[Canvas] forced-colors:text-[CanvasText]"
            >
              <svg
                viewBox="0 0 20 20"
                class="ml-0.5 {compact ? 'size-3' : 'size-5'}"
                fill="currentColor"
              >
                <path d="m7 5 7 5-7 5V5Z" />
              </svg>
            </span>
          </span>
        {/if}
      </Button>
      {#if !compactPreview}
        <VideoActionsMenu
          {videoUrl}
          videoName={name}
          sourceKind={source.kind}
          mimeType={source.mimeType}
          triggerClass="absolute right-1.5 top-1.5 opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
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
