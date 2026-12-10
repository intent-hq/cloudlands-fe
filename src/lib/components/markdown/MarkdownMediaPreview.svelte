<script lang="ts">
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import VideoLightbox from '$lib/components/ui/VideoLightbox.svelte';
  import { browserWorkspaceImage } from '$lib/actions/browser-workspace-image';
  import { readImageBlob } from '$features/file/services/read-image';
  import {
    workspaceAssetImageSource,
    workspaceAssetVideoSource,
  } from '$lib/utils/workspace-file-image';
  import { resolveWorkspaceVideoLinkSource } from '$lib/utils/workspace-file-video';

  interface Props {
    workspaceId?: string;
    relativeMediaBase?: string;
    canUseMedia: (url: string) => boolean;
  }
  interface Selection {
    url: string;
    name?: string;
    opener: HTMLElement;
    mimeType?: string;
    assetLink?: boolean;
    href?: string;
    workspaceId?: string;
  }
  let { workspaceId, relativeMediaBase, canUseMedia }: Props = $props();
  let image = $state<Selection | null>(null);
  let video = $state<Selection | null>(null);
  let imageOpen = $state(false);
  let videoOpen = $state(false);

  function linkVideoSource(href: string) {
    return (
      workspaceAssetVideoSource(href, workspaceId) ??
      resolveWorkspaceVideoLinkSource(href, workspaceId, relativeMediaBase)
    );
  }

  // A short-form link resolves in any workspace, so also require the same resolved URL.
  function isCurrentVideo(selection: Selection) {
    return linkVideoSource(selection.href ?? '')?.url === selection.url;
  }

  export function openImage(element: HTMLImageElement) {
    image = {
      url: element.getAttribute('src') || '',
      name: element.getAttribute('alt') || undefined,
      opener: element,
      workspaceId,
    };
    imageOpen = true;
  }

  export function openAsset(
    anchor: HTMLAnchorElement,
    options: { modified?: boolean } = {},
  ): boolean {
    const rawHref = anchor.getAttribute('href') || '';
    const source = workspaceAssetImageSource(rawHref, workspaceId);
    if (source && canUseMedia(source)) {
      image = {
        url: source,
        name: anchor.textContent?.trim() || undefined,
        opener: anchor,
        assetLink: true,
        workspaceId,
      };
      imageOpen = true;
      return true;
    }
    return openVideo(anchor, options);
  }

  function openVideo(anchor: HTMLAnchorElement, options: { modified?: boolean } = {}): boolean {
    // Validate the raw href: URL normalization must not hide invalid paths/hints.
    const href = anchor.getAttribute('href') || '';
    const assetSource = workspaceAssetVideoSource(href, workspaceId);
    if (assetSource && canUseMedia(assetSource.url)) {
      video = {
        href,
        url: assetSource.url,
        mimeType: assetSource.mimeType,
        name: anchor.textContent?.trim() || undefined,
        opener: anchor,
        assetLink: true,
        workspaceId,
      };
      videoOpen = true;
      return true;
    }
    // Cmd+click on a workspace file link still opens it in an adjacent file tab.
    if (options.modified) return false;
    const fileSource = resolveWorkspaceVideoLinkSource(href, workspaceId, relativeMediaBase);
    if (!fileSource || !canUseMedia(fileSource.url)) return false;
    video = {
      href,
      url: fileSource.url,
      mimeType: fileSource.mimeType,
      name: anchor.textContent?.trim() || undefined,
      opener: anchor,
      assetLink: false,
      workspaceId,
    };
    videoOpen = true;
    return true;
  }

  $effect(() => {
    // A reused Markdown view must not retain another workspace's preview.
    if (video && !isCurrentVideo(video)) {
      videoOpen = false;
      video = null;
    }
    if (
      image &&
      (image.workspaceId !== workspaceId ||
        (image.assetLink && !workspaceAssetImageSource(image.url, workspaceId)))
    ) {
      imageOpen = false;
      image = null;
    }
  });
</script>

{#if image && canUseMedia(image.url)}
  <ImageLightbox
    bind:open={imageOpen}
    imageUrl={image.url}
    imageName={image.name}
    openerElement={image.opener}
    showActionsMenu
    imageLoader={browserWorkspaceImage}
    readImage={readImageBlob}
  />
{/if}

{#if video && isCurrentVideo(video) && canUseMedia(video.url)}
  <VideoLightbox
    bind:open={videoOpen}
    videoUrl={video.url}
    videoName={video.name}
    mimeType={video.mimeType}
    sourceKind="workspace"
    openerElement={video.opener}
  />
{/if}
