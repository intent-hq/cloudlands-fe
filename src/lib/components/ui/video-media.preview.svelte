<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scene = 'overview' | 'menu-open' | 'player' | 'file-tab' | 'unavailable';

  interface Props {
    scene?: Scene;
  }

  export const preview = definePreview<Props>({
    id: 'video-media',
    title: 'Unified video display and actions',
    defaultState: 'overview',
    states: {
      overview: { props: { scene: 'overview' } },
      'menu-open': { props: { scene: 'menu-open' } },
      player: { props: { scene: 'player' } },
      'file-tab': { props: { scene: 'file-tab' } },
      unavailable: { props: { scene: 'unavailable' } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import ChatImageBlock from '$lib/components/chat/ChatImageBlock.svelte';
  import ChatVideoBlock from '$lib/components/chat/ChatVideoBlock.svelte';
  import FileVideoPreview from '$lib/components/editor/FileVideoPreview.svelte';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoPlayBadge from '$lib/components/ui/VideoPlayBadge.svelte';
  import VideoPlayer from '$lib/components/ui/VideoPlayer.svelte';
  import ImageActionsMenu from '$lib/components/ui/ImageActionsMenu.svelte';
  import { createImageSharingRaster } from '$lib/components/markdown/image-sharing.preview-fixtures';

  let { scene = 'overview' }: Props = $props();

  // Minimal valid H.264 MP4 clip for instant, offline browser metadata & playback preview.
  const DEMO_MP4_BASE64 =
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAANcbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAHgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAod0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAHgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAB4AAAEAAABAAAAAAH/bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAABgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABqm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAWpzdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADAMg8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAL7iAAAAAAAAABhzdHRzAAAAAAAAAAEAAAADAAACAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAKGN0dHMAAAAAAAAAAwAAAAEAAAQAAAAAAQAABgAAAAABAAACAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAwAAAAEAAAAgc3RzegAAAAAAAAAAAAAAAwAAAsUAAAAMAAAADAAAABRzdGNvAAAAAAAAAAEAAAOMAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMAAAAAhmcmVlAAAC5W1kYXQAAAKuBgX//6rcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MjUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAPZYiEADP//vbsvgU2FMjBAAAACEGaImxCv/7AAAAACAGeQXkK/8SB';
  const fallbackVideoUrl = `data:video/mp4;base64,${DEMO_MP4_BASE64}`;

  let poster = $state('');
  let imageData = $state('');
  let videoUrl = $state(fallbackVideoUrl);
  let videoMenuOpen = $state(false);
  let imageMenuOpen = $state(false);

  onMount(() => {
    const raster = createImageSharingRaster();
    poster = raster;
    imageData = raster.split(',')[1] ?? '';
    if (scene === 'menu-open') {
      videoMenuOpen = true;
    }
  });
</script>

<!-- i18n-ignore (development-only preview copy) -->
<section
  class="w-full bg-background p-6 text-foreground"
  data-testid="video-media-preview"
  data-preview-ready={poster ? 'true' : undefined}
  data-scene={scene}
>
  {#if poster}
    {#if scene === 'overview'}
      <div class="grid gap-6 sm:grid-cols-2">
        <article class="min-w-0 space-y-3 rounded-xl border border-border bg-card p-5">
          <h2 class="type-title">Chat video card</h2>
          <ChatVideoBlock
            source={{ kind: 'inline', data: DEMO_MP4_BASE64, mimeType: 'video/mp4' }}
            name="walkthrough-demo.mp4"
            {poster}
            fluid
          />
          <p class="type-caption text-muted-foreground">
            Overlay menu chip and play badge match image cards and note videos.
          </p>
        </article>

        <article class="min-w-0 space-y-3 rounded-xl border border-border bg-card p-5">
          <h2 class="type-title">Chat image card (parity reference)</h2>
          <ChatImageBlock
            data={imageData}
            mimeType="image/png"
            alt="harbor-study.png"
            width={960}
            height={600}
          />
          <p class="type-caption text-muted-foreground">
            Same overlay chip sizing, contrast, and placement.
          </p>
        </article>
      </div>
    {:else if scene === 'menu-open'}
      <div class="grid min-h-80 gap-8 sm:grid-cols-2">
        <article class="min-w-0 space-y-3 rounded-xl border border-border bg-card p-5">
          <h2 class="type-title">Video overlay trigger + menu</h2>
          <div
            class="group relative aspect-video w-full max-w-sm overflow-hidden rounded-lg border border-border bg-muted/40 shadow-(--elevation-raised)"
          >
            <img src={poster} alt="Video still frame" class="size-full object-cover" />
            <VideoPlayBadge />
            <VideoActionsMenu
              {videoUrl}
              videoName="walkthrough-demo.mp4"
              workspacePath="recordings/walkthrough-demo.mp4"
              sourceKind="workspace"
              mimeType="video/mp4"
              bind:open={videoMenuOpen}
              triggerClass="absolute right-1.5 top-1.5"
            />
          </div>
        </article>

        <article class="min-w-0 space-y-3 rounded-xl border border-border bg-card p-5">
          <h2 class="type-title">Image overlay trigger (visible at rest)</h2>
          <div
            class="group relative aspect-video w-full max-w-sm overflow-hidden rounded-lg border border-border bg-muted/40 shadow-(--elevation-raised)"
          >
            <img src={poster} alt="Harbor study" class="size-full object-cover" />
            <ImageActionsMenu
              imageUrl={poster}
              imageName="harbor-study.png"
              bind:open={imageMenuOpen}
              triggerClass="absolute right-1.5 top-1.5"
            />
          </div>
        </article>
      </div>
    {:else if scene === 'player'}
      <div class="mx-auto max-w-2xl space-y-4">
        <h2 class="type-title">Unified Intent video player</h2>
        <VideoPlayer
          src={videoUrl}
          {poster}
          name="walkthrough-demo.mp4"
          enableCodecRecovery={false}
          videoClass="max-h-96 w-full"
        />
      </div>
    {:else if scene === 'file-tab'}
      <div
        class="mx-auto flex h-110 max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <FileVideoPreview
          sourceUrl={videoUrl}
          {poster}
          fileName="walkthrough-demo-with-a-realistic-long-filename.mp4"
          filePath="recordings/walkthrough-demo-with-a-realistic-long-filename.mp4"
          allowDownload
          downloading={false}
          onDownload={() => {}}
        />
      </div>
    {:else if scene === 'unavailable'}
      <div class="max-w-lg space-y-4 rounded-xl border border-border bg-card p-5">
        <h2 class="type-title">Unavailable video row</h2>
        <div class="flex items-center gap-2">
          <MediaUnavailable
            name="missing-recording.mp4"
            reason="load-failed"
            path="recordings/missing-recording.mp4"
            workspaceId="preview-ws"
          />
          <VideoActionsMenu
            {videoUrl}
            videoName="missing-recording.mp4"
            workspacePath="recordings/missing-recording.mp4"
            sourceKind="workspace"
            inlineTrigger
          />
        </div>
      </div>
    {/if}
  {/if}
</section>
