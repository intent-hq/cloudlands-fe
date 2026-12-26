<!-- @catalog-exempt: composition over the catalogued Menu; no catalog fixtures yet -->

<script lang="ts">
  import { onDestroy } from 'svelte';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import { notify } from '$lib/components/patterns/notify';
  import type { VideoSource } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import * as Menu from '$lib/components/ui/menu';
  import { Button } from '$lib/components/ui/button';
  import { formatBytesBinary, formatCompactDuration, formatInteger } from '$lib/i18n/format';
  import { cn } from '$lib/utils.js';
  import { writeTextToClipboard } from '$lib/utils/clipboard';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import {
    base64ByteSize,
    parseBase64DataUrl,
    parseWorkspaceFileImageUrl,
  } from '$lib/utils/image-actions';
  import { MEDIA_ACTIONS_OVERLAY_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';

  interface Props {
    videoUrl: string;
    videoName?: string;
    /** Explicit workspace-relative path when the rendered URL is a non-file preview URL. */
    workspacePath?: string;
    sourceKind?: VideoSource['kind'];
    mimeType?: string;
    open?: boolean;
    triggerClass?: string;
    contentClass?: string;
    /** A ghost icon trigger for inline rows and toolbars, instead of the overlay chip on a frame. */
    inlineTrigger?: boolean;
    allowDownload?: boolean;
    downloading?: boolean;
    onDownload?: () => void;
  }

  let {
    videoUrl,
    videoName,
    workspacePath,
    sourceKind,
    mimeType,
    open = $bindable(false),
    triggerClass,
    contentClass,
    inlineTrigger = false,
    allowDownload = true,
    downloading = false,
    onDownload,
  }: Props = $props();

  const dataUrl = $derived(parseBase64DataUrl(videoUrl));
  const workspaceFile = $derived(parseWorkspaceFileImageUrl(videoUrl));
  const resolvedWorkspacePath = $derived(workspaceFile?.path ?? workspacePath);
  const resolvedKind = $derived(
    sourceKind ?? (dataUrl ? 'inline' : resolvedWorkspacePath ? 'workspace' : 'remote'),
  );
  const hasActions = $derived(
    allowDownload ||
      (resolvedKind === 'workspace' && Boolean(resolvedWorkspacePath)) ||
      resolvedKind === 'remote',
  );

  let durationSeconds = $state<number | null>(null);
  let dimensions = $state<{ width: number; height: number } | null>(null);
  let byteSize = $state<number | null>(null);
  let infoLoadedFor: string | null = null;
  let disposeInfoProbe: (() => void) | undefined;
  onDestroy(() => disposeInfoProbe?.());

  function loadInfo() {
    if (!videoUrl || infoLoadedFor === videoUrl) return;
    disposeInfoProbe?.();
    const loadedFor = (infoLoadedFor = videoUrl);
    durationSeconds = null;
    dimensions = null;
    byteSize = dataUrl ? base64ByteSize(dataUrl.base64) : null;

    const controller = new AbortController();
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      if (controller.signal.aborted || infoLoadedFor !== loadedFor) return;
      if (Number.isFinite(probe.duration) && probe.duration > 0) durationSeconds = probe.duration;
      if (probe.videoWidth > 0 && probe.videoHeight > 0) {
        dimensions = { width: probe.videoWidth, height: probe.videoHeight };
      }
    };
    probe.src = videoUrl;
    disposeInfoProbe = () => {
      controller.abort();
      probe.onloadedmetadata = null;
      probe.removeAttribute('src');
      probe.load();
    };

    if (!dataUrl) {
      const supportsHeadSize =
        videoUrl.startsWith('workspace-asset://') ||
        videoUrl.startsWith('workspace-file://') ||
        videoUrl.startsWith('/intentd/media/');
      // eslint-disable-next-line intent/no-component-async-data-fetch -- reads media size for its info row
      void fetch(videoUrl, {
        signal: controller.signal,
        method: supportsHeadSize ? 'HEAD' : 'GET',
      })
        .then(async (response) => {
          if (!response.ok) return;
          const size = supportsHeadSize
            ? Number(response.headers.get('content-length') ?? NaN)
            : (await response.blob()).size;
          if (
            Number.isSafeInteger(size) &&
            !controller.signal.aborted &&
            infoLoadedFor === loadedFor
          ) {
            byteSize = size;
          }
        })
        .catch(() => {});
    }
  }

  function downloadFileName(): string {
    const workspaceName = resolvedWorkspacePath?.split('/').pop();
    if (workspaceName) return workspaceName;
    const base = (videoName || 'video').replace(/[/\\]/g, '_'); // i18n-ignore (file name fallback)
    if (/\.[A-Za-z0-9]+$/.test(base)) return base;
    const extension = (mimeType ?? dataUrl?.mimeType) === 'video/webm' ? 'webm' : 'mp4';
    return `${base}.${extension}`;
  }

  async function download() {
    if (!allowDownload || downloading) return;
    if (onDownload) {
      onDownload();
      return;
    }
    let objectUrl: string | null = null;
    try {
      let href = videoUrl;
      if (!dataUrl) {
        // eslint-disable-next-line intent/no-component-async-data-fetch -- reads rendered media bytes for a browser download
        const response = await fetch(videoUrl);
        if (!response.ok) throw new Error(`Video fetch failed: ${response.status}`);
        objectUrl = URL.createObjectURL(await response.blob());
        href = objectUrl;
      }
      const link = document.createElement('a');
      link.href = href;
      link.download = downloadFileName();
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    } catch {
      notify.error(m.ui_videoActionsMenu_downloadFailed_error());
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  async function copy(value: string, successMessage: string) {
    try {
      await writeTextToClipboard(value);
      notify.success(successMessage);
    } catch {
      notify.error(m.ui_videoActionsMenu_copyFailed_error());
    }
  }

  $effect(() => {
    if (open) loadInfo();
  });

  $effect(() => {
    if (!open) return;
    return pushEscapeLayer(() => {
      open = false;
    });
  });
</script>

<!-- i18n-ignore (snippet parameter type annotation, not UI text) -->
{#snippet overlayTriggerButton({ props }: { props: Record<string, unknown> })}
  <Button
    {...props}
    variant="plain"
    size="icon-sm"
    wrapContent={false}
    active={open}
    aria-label={m.ui_videoActionsMenu_trigger_ariaLabel()}
  >
    <KebabIcon class="size-3.5" />
  </Button>
{/snippet}

<!-- i18n-ignore (snippet parameter type annotation, not UI text) -->
{#snippet inlineTriggerButton({ props }: { props: Record<string, unknown> })}
  <Button
    {...props}
    variant="ghost"
    size="icon-compact"
    active={open}
    aria-label={m.ui_videoActionsMenu_trigger_ariaLabel()}
  >
    <KebabIcon class="size-3.5" />
  </Button>
{/snippet}

<Menu.Root bind:open>
  <Menu.Trigger
    child={inlineTrigger ? inlineTriggerButton : overlayTriggerButton}
    class={inlineTrigger ? triggerClass : cn(MEDIA_ACTIONS_OVERLAY_TRIGGER_CLASS, triggerClass)}
    aria-label={m.ui_videoActionsMenu_trigger_ariaLabel()}
    onclick={(event: MouseEvent) => event.stopPropagation()}
  />
  <Menu.Content class={contentClass} align="end">
    {#if allowDownload}
      <Menu.Item disabled={downloading} onSelect={() => void download()}>
        {m.ui_videoActionsMenu_download_label()}
      </Menu.Item>
    {/if}
    {#if resolvedKind === 'workspace' && resolvedWorkspacePath}
      <Menu.Item
        onSelect={() => void copy(resolvedWorkspacePath, m.ui_videoActionsMenu_pathCopied_label())}
      >
        {m.ui_videoActionsMenu_copyPath_label()}
      </Menu.Item>
    {:else if resolvedKind === 'remote'}
      <Menu.Item onSelect={() => void copy(videoUrl, m.ui_videoActionsMenu_linkCopied_label())}>
        {m.ui_videoActionsMenu_copyLink_label()}
      </Menu.Item>
    {/if}
    {#if durationSeconds !== null || dimensions || byteSize !== null}
      {#if hasActions}
        <Menu.Separator />
      {/if}
      {#if dimensions}
        <div
          class="type-caption px-2 py-1 text-muted-foreground"
          data-testid="video-info-dimensions"
        >
          {m.ui_videoActionsMenu_dimensions_label({
            width: formatInteger(dimensions.width),
            height: formatInteger(dimensions.height),
          })}
        </div>
      {/if}
      {#if durationSeconds !== null || byteSize !== null}
        <div
          class="type-caption px-2 py-1 tabular-nums text-muted-foreground"
          data-testid="video-info-summary"
        >
          {#if durationSeconds !== null}<span data-testid="video-info-duration"
              >{formatCompactDuration(durationSeconds * 1000)}</span
            >{#if byteSize !== null},&nbsp;{/if}{/if}{#if byteSize !== null}<span
              data-testid="video-info-size">{formatBytesBinary(byteSize)}</span
            >{/if}
        </div>
      {/if}
    {/if}
  </Menu.Content>
</Menu.Root>
