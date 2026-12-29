<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import ImageActionsMenu from '$lib/components/ui/ImageActionsMenu.svelte';
  import { MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS } from '$lib/components/ui/media-action-trigger';
  import MediaUnavailable from '$lib/components/ui/MediaUnavailable.svelte';
  import MediaLoadingPlaceholder from '$lib/components/ui/MediaLoadingPlaceholder.svelte';
  import { Button } from '$lib/components/ui/button';
  import Fa from 'svelte-fa';
  import { faImage } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { supportsImageActions } from '$lib/utils/image-actions';
  import { formatInteger } from '$lib/i18n/format';

  interface Props {
    /** Tool image reads show the whole image with a compact file caption. */
    variant?: 'default' | 'file';
    /** Resolved workspace media URL for a local image read. */
    src?: string;
    /** Base64 image data — the §5.5 slim thumbnail or nothing when truncated. */
    data?: string;
    mimeType: string;
    alt?: string;
    /**
     * Intrinsic pixel dimensions of the original image (§7.1 image dimension
     * sidecar). When both are present the block reserves its final box —
     * natural aspect ratio, capped at the container width — with a
     * placeholder until the bytes decode; absent, the legacy square renders.
     */
    width?: number;
    height?: number;
    /** §5.5 slim projection: original `data` was over budget. */
    dataTruncated?: boolean;
    /** §5.5 slim projection: `data` carries the write-time thumbnail. */
    dataIsThumbnail?: boolean;
    /** True while the original image is being hydrated. */
    hydrationLoading?: boolean;
    /** Fetch the original via agent.getMessageBlock; absent → no hydration. */
    onHydrate?: () => void;
    /**
     * The original is over the capped `agent.getMessageBlock` read (§5.5,
     * `messageBlockPages: 1`): keep the thumbnail, show a notice, and stop
     * offering to load the full image.
     */
    tooLarge?: boolean;
  }

  let {
    variant = 'default',
    src,
    data,
    mimeType,
    alt = m.chat_imageBlock_fromAgent_alt(),
    width,
    height,
    dataTruncated = false,
    dataIsThumbnail = false,
    hydrationLoading = false,
    onHydrate,
    tooLarge = false,
  }: Props = $props();
  let lightboxOpen = $state(false);
  let imageActionsOpen = $state(false);
  let imageActionsMenu: ImageActionsMenu | undefined = $state();
  let openerElement: HTMLButtonElement | null = $state(null);
  let failedImageUrl = $state<string | null>(null);

  const imageUrl = $derived(src || (data ? `data:${mimeType};base64,${data}` : null));
  const imageUnavailable = $derived(imageUrl !== null && failedImageUrl === imageUrl);
  // A truncated block renders its thumbnail (or placeholder); clicking asks
  // for the original first — the lightbox opens once hydration swaps the
  // full block in (dataTruncated then disappears from the merged block).
  const hasOriginal = $derived(!dataTruncated && !dataIsThumbnail);
  const needsHydration = $derived(!hasOriginal && onHydrate !== undefined && !tooLarge);
  // Same validation as the Markdown sidecar transform: intrinsic pixel
  // dimensions are positive integers, anything else renders the legacy tile.
  const isPositiveInteger = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0;
  const sized = $derived(isPositiveInteger(width) && isPositiveInteger(height));
  // Once any bytes have decoded the frame stays revealed: a hydration swap
  // (thumbnail → original, same intrinsic aspect) must not flash the
  // placeholder over the thumbnail already on screen.
  let hasLoaded = $state(false);
  let decodedDimensions = $state<{ width: number; height: number } | null>(null);
  const fileCard = $derived(variant === 'file');
  const showPlaceholder = $derived(sized && !hasLoaded);

  function handleClick() {
    if (needsHydration) {
      onHydrate?.();
      return;
    }
    if (imageUrl) lightboxOpen = true;
  }

  function handleContextMenu(event: MouseEvent) {
    if (!hasOriginal || !imageUrl || !supportsImageActions(imageUrl)) return;
    event.preventDefault();
    event.stopPropagation();
    imageActionsOpen = true;
  }

  function handleCopy(event: KeyboardEvent | ClipboardEvent) {
    if (hasOriginal && !imageUnavailable) imageActionsMenu?.handleCopy(event);
  }
</script>

<div class="my-2 min-w-0 {fileCard ? 'max-w-sm' : 'max-w-2xl'}" data-chat-image>
  {#if imageUrl && !imageUnavailable}
    <div
      class="group relative {fileCard
        ? 'overflow-hidden rounded-lg border border-border bg-muted/30'
        : sized
          ? 'max-w-full'
          : 'size-[min(10rem,50vh)]'}"
      style:aspect-ratio={sized ? `${width} / ${height}` : undefined}
      style:width={sized ? `min(${width}px, 100%)` : undefined}
      style:max-width={sized ? `min(100%, calc(50vh * ${width} / ${height}))` : undefined}
      data-image-sized={sized || undefined}
      data-loaded={sized ? String(hasLoaded) : undefined}
    >
      <!-- Both frame types opt out of Button's inline-flex content wrapper
           so the image fills the reserved frame or legacy square tile. -->
      <Button
        variant="plain"
        wrapContent={false}
        bind:ref={openerElement}
        type="button"
        class="block {fileCard
          ? 'h-auto w-full rounded-none border-0 bg-transparent'
          : `${sized ? 'absolute inset-0' : ''} size-full rounded-lg border border-border bg-muted/30 shadow-(--elevation-raised)`} cursor-zoom-in overflow-hidden p-0 transition-opacity hover:opacity-90 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 {showPlaceholder
          ? 'border-dashed'
          : ''} {hydrationLoading ? 'animate-pulse' : ''}"
        onclick={handleClick}
        oncontextmenu={handleContextMenu}
        onkeydown={handleCopy}
        oncopy={handleCopy}
        aria-label={needsHydration
          ? m.chat_imageBlock_loadFullImage_ariaLabel({ alt })
          : m.chat_imageBlock_viewFullSize_ariaLabel({ alt })}
        title={needsHydration && dataIsThumbnail
          ? m.chat_imageBlock_thumbnail_tooltip()
          : undefined}
        data-image-thumbnail={dataIsThumbnail || undefined}
        data-lightbox-opener
      >
        <img
          src={imageUrl}
          {alt}
          loading="lazy"
          decoding="async"
          class="block {fileCard
            ? 'h-auto max-h-[min(20rem,50vh)] w-full object-contain'
            : `size-full ${sized ? 'object-contain' : 'object-cover'}`} {showPlaceholder
            ? 'opacity-0'
            : ''}"
          onload={(event) => {
            hasLoaded = true;
            const image = event.currentTarget;
            if (image instanceof HTMLImageElement) {
              decodedDimensions = { width: image.naturalWidth, height: image.naturalHeight };
            }
          }}
          onerror={() => (failedImageUrl = imageUrl)}
        />
      </Button>
      {#if fileCard}
        <div
          class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2 type-caption"
          data-testid="image-file-metadata"
        >
          <span class="min-w-0 flex-1 truncate text-foreground" use:truncatedTitle={alt}>{alt}</span
          >
          <span class="flex shrink-0 items-center gap-2 text-muted-foreground">
            {#if decodedDimensions}
              <span
                >{m.ui_imageActionsMenu_dimensions_label({
                  width: formatInteger(decodedDimensions.width),
                  height: formatInteger(decodedDimensions.height),
                })}</span
              >
            {/if}
            <span class="font-medium">{mimeType.split('/')[1]?.toUpperCase()}</span>
          </span>
        </div>
      {/if}
      {#if showPlaceholder}
        <span class="pointer-events-none absolute inset-0 flex items-center justify-center p-2">
          <MediaLoadingPlaceholder name={alt} />
        </span>
      {/if}
      {#if hasOriginal}
        <!-- Truncated blocks only carry the low-res write-time thumbnail, so
             the menu would download/copy/inspect the wrong bytes; clicking
             hydrates the original, after which the menu (and the lightbox's)
             acts on the real image. -->
        <ImageActionsMenu
          bind:this={imageActionsMenu}
          {imageUrl}
          imageName={alt}
          bind:open={imageActionsOpen}
          triggerClass={MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS}
        />
      {/if}
    </div>
    {#if tooLarge}
      <p class="mt-1 type-caption text-subtle" role="note" data-testid="chat-image-too-large">
        {m.chat_imageBlock_tooLarge_label()}
      </p>
    {/if}
  {:else if imageUnavailable}
    <MediaUnavailable name={alt} reason="load-failed" />
  {:else if dataTruncated && tooLarge}
    <p class="type-caption text-subtle" role="note" data-testid="chat-image-too-large">
      {m.chat_imageBlock_tooLarge_label()}
    </p>
  {:else if dataTruncated}
    <!-- Legacy slim row with no persisted thumbnail: placeholder chip with
         the same on-demand fetch. -->
    <Button
      variant="outline"
      class="h-auto gap-2 rounded-lg bg-muted/30 px-3 py-2 text-subtle hover:text-foreground {hydrationLoading
        ? 'animate-pulse'
        : ''}"
      onclick={handleClick}
      disabled={!onHydrate}
      aria-label={m.chat_imageBlock_loadFullImage_ariaLabel({ alt })}
      data-testid="chat-image-placeholder"
    >
      <Fa icon={faImage} size={14} />
      <span class="type-caption">
        {hydrationLoading
          ? m.chat_imageBlock_loadingImage_label()
          : m.chat_imageBlock_loadImage_label()}
      </span>
    </Button>
  {/if}
</div>

{#if imageUrl && !imageUnavailable}
  <ImageLightbox
    bind:open={lightboxOpen}
    {imageUrl}
    imageName={alt}
    {openerElement}
    showActionsMenu={hasOriginal}
    onAnnotate={hasOriginal ? undefined : null}
  />
{/if}
