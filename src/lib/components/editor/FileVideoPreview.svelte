<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import VideoActionsMenu from '$lib/components/ui/VideoActionsMenu.svelte';
  import VideoPlayer from '$lib/components/ui/VideoPlayer.svelte';

  let {
    sourceUrl,
    poster,
    fileName,
    filePath,
    allowDownload,
    downloading,
    onDownload,
  }: {
    sourceUrl: string;
    poster?: string;
    fileName: string;
    filePath?: string;
    allowDownload: boolean;
    downloading: boolean;
    onDownload: () => void;
  } = $props();

  let menuOpen = $state(false);
</script>

<div class="flex min-h-0 flex-1 flex-col bg-background">
  <div
    class="flex items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5"
  >
    <span class="min-w-0 truncate type-caption text-subtle" use:truncatedTitle={fileName}>
      {fileName}
    </span>
    <VideoActionsMenu
      videoUrl={sourceUrl}
      videoName={fileName}
      workspacePath={filePath}
      sourceKind="workspace"
      inlineTrigger
      bind:open={menuOpen}
      {allowDownload}
      {downloading}
      {onDownload}
    />
  </div>
  <div class="flex min-h-0 flex-1 items-center justify-center p-4">
    <VideoPlayer
      src={sourceUrl}
      {poster}
      name={fileName}
      videoTestId="file-video"
      errorMode="replace"
      {allowDownload}
      {downloading}
      {onDownload}
      wrapperClass="size-full"
      containerClass="size-full"
      videoClass="max-h-full max-w-full"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        menuOpen = true;
      }}
    />
  </div>
</div>
