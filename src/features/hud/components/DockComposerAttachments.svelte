<script lang="ts">
  import { tick } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { Button } from '$lib/components/ui/button';
  import VideoPlayer from '$lib/components/ui/VideoPlayer.svelte';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { faFile, faArrowRotateRight } from '$lib/icons/phosphor-icons';
  import DockComposerIcon from './DockComposerIcon.svelte';
  import AttachmentPreview from '$lib/components/chat/AttachmentPreview.svelte';
  import { editableImageMimeType } from '$lib/components/chat/input/image-attachment-format';
  import { springIn, crispOut } from '$lib/motion';
  import { isMacPlatform } from '$lib/utils/shortcuts';
  import type {
    DockComposerAttachment,
    DockComposerAttachmentsProps,
  } from './dock-composer-media-presentation';

  let {
    items,
    labels,
    disabled = false,
    onMarkUp,
    onEdit,
    onRemove,
    onRetry,
    onCopy,
    onMenu,
  }: DockComposerAttachmentsProps = $props();
  // Screenshots, then the clip, then attached files (pasted or dropped images included).
  const rank = (item: DockComposerAttachment) =>
    item.owner === 'attachment' ? 2 : { image: 0, clip: 1, file: 2 }[item.kind];
  const ordered = $derived([...items].sort((a, b) => rank(a) - rank(b)));
  let row = $state<HTMLDivElement | null>(null);
  let open = $state(false);
  let selectedId = $state<string | null>(null);
  let opener: HTMLElement | null = null;
  const selected = $derived(items.find((item) => item.id === selectedId));
  $effect(() => {
    if (!selected || (selected.kind === 'image' && !imageReady(selected))) open = false;
  });

  function imageReady(item: DockComposerAttachment): boolean {
    return (
      item.kind === 'image' &&
      item.status !== 'placing' &&
      item.status !== 'failed' &&
      item.url.trim().length > 0
    );
  }

  function label(item: DockComposerAttachment): string {
    if (item.kind === 'image') return labels.image(item.markCount);
    if (item.kind === 'clip')
      return item.summary
        ? `${labels.clip(item.duration)} ${item.summary}`
        : labels.clip(item.duration);
    return item.name;
  }
  function show(item: DockComposerAttachment, source: HTMLElement): void {
    if (
      disabled ||
      item.kind === 'file' ||
      (item.kind === 'image' && !imageReady(item)) ||
      (item.kind === 'clip' && (!item.url || item.recording))
    )
      return;
    // In the capture editor preview, a screenshot or recording pill opens the editor.
    if ((item.kind === 'clip' || item.kind === 'image') && onEdit) {
      onEdit(item.id);
      return;
    }
    opener = source;
    selectedId = item.id;
    open = true;
  }
  async function remove(id: string): Promise<void> {
    if (disabled) return;
    if (selectedId === id) open = false;
    onRemove(id);
    await tick();
    if (!document.activeElement || document.activeElement === document.body) {
      row?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }
  }
  function markup(id: string): void {
    const item = items.find((candidate) => candidate.id === id);
    if (disabled || !item || !imageReady(item)) return;
    open = false;
    // In the capture editor preview, editing an existing screenshot is the bounded
    // editor, never the full-screen live annotate overlay.
    if (onEdit) onEdit(id);
    else onMarkUp(id);
  }
  function deleteKey(event: KeyboardEvent, id: string): void {
    if (event.key !== 'Delete' || disabled) return;
    event.preventDefault();
    event.stopPropagation();
    void remove(id);
  }
  /** A finished screenshot, recording or pasted image (never a live or placing one). */
  function copyable(item: DockComposerAttachment): boolean {
    if (item.status === 'placing' || item.status === 'failed') return false;
    if (item.kind === 'image') return !!item.file || imageReady(item);
    return item.kind === 'clip' && !item.recording && !!item.url;
  }
  /**
   * On a focused tile only (never in the text field): Cmd/Ctrl+C copies it and
   * Cmd/Ctrl+X cuts it (removed only once it is on the clipboard); Delete removes it.
   */
  function tileKey(event: KeyboardEvent, item: DockComposerAttachment): void {
    const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && !event.shiftKey && !event.altKey && (key === 'c' || key === 'x')) {
      if (!onCopy || !copyable(item)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'x' && disabled) return;
      onCopy(item.id, key === 'x');
      return;
    }
    deleteKey(event, item.id);
  }
  function tileMenu(event: MouseEvent, item: DockComposerAttachment): void {
    if (!onMenu || !copyable(item)) return;
    event.preventDefault();
    onMenu(item.id);
  }
</script>

{#snippet removeControl(id: string, name: string)}
  <span class="tile-remove-slot"
    ><Button
      variant="secondary"
      size="icon-sm"
      class="tile-action tile-remove"
      {disabled}
      aria-label={name}
      tooltipContentClass="dock-chrome-tooltip"
      tooltip={name}
      onclick={() => remove(id)}><DockComposerIcon glyph="x" /></Button
    ></span
  >
{/snippet}

{#if ordered.length}
  <div
    bind:this={row}
    class="attachment-row"
    role="group"
    aria-label={labels.attachments}
    data-dock-media-attachments
  >
    {#each ordered as item (item.id)}
      {#if item.kind === 'image' && item.file}
        <!-- svelte-ignore a11y_no_static_element_interactions (keys and the menu act on the focused preview inside) -->
        <div
          class="file-image tile"
          data-kind="file"
          data-attachment-id={item.id}
          onkeydown={(event) => tileKey(event, item)}
          oncontextmenu={(event) => tileMenu(event, item)}
          in:springIn={{ tier: 'fast', y: 3, scale: 0.98 }}
          out:crispOut={{ tier: 'fast' }}
        >
          <AttachmentPreview
            id={item.id}
            name={item.file.name}
            type={item.file.imageMimeType}
            imageData={item.file.imageData}
            imageMimeType={item.file.imageMimeType}
            variant="thumbnail"
            thumbnailClass="size-full"
            class="size-full"
            disabled={disabled || item.status === 'placing'}
            placementStatus={item.status}
            placementError={item.error}
          />
          {#if item.status}
            <span
              class="attachment-status"
              data-failed={item.status === 'failed' || undefined}
              role={item.status === 'failed' ? 'alert' : 'status'}
              title={item.error}
            >
              {item.status === 'failed'
                ? (item.error ?? labels.attachmentFailed)
                : labels.attachmentPending}
            </span>
          {/if}
          <div class="tile-actions">
            {#if item.status === 'failed' && onRetry}
              <Button
                variant="primary"
                size="icon-sm"
                class="tile-action"
                {disabled}
                aria-label={labels.retry}
                tooltipContentClass="dock-chrome-tooltip"
                tooltip={labels.retry}
                onclick={() => onRetry?.(item.id)}
                ><Fa icon={faArrowRotateRight} size={16} /></Button
              >
            {:else if onEdit && !item.status && editableImageMimeType(item.file.imageMimeType)}
              <Button
                variant="primary"
                size="icon-sm"
                class="tile-action"
                {disabled}
                aria-label={m.chat_attachmentPreview_edit_ariaLabel({ name: item.file.name })}
                tooltipContentClass="dock-chrome-tooltip"
                tooltip={labels.edit}
                data-testid="attachment-edit"
                onclick={(event: MouseEvent) => {
                  event.stopPropagation();
                  onEdit(item.id);
                }}
              >
                <DockComposerIcon glyph="pencil" />
              </Button>
            {/if}
            {@render removeControl(
              item.id,
              m.chat_attachmentPreview_remove_ariaLabel({ name: item.file.name }),
            )}
          </div>
        </div>
      {:else}
        {@const previewPending =
          item.kind === 'image' && !imageReady(item) && item.status !== 'failed'}
        <!-- svelte-ignore a11y_no_static_element_interactions (the menu acts on the tile's button) -->
        <div
          class="tile"
          data-kind={item.kind}
          data-attachment-id={item.id}
          oncontextmenu={(event) => tileMenu(event, item)}
          aria-busy={previewPending || undefined}
          in:springIn={{ tier: 'fast', y: 3, scale: 0.98 }}
          out:crispOut={{ tier: 'fast' }}
        >
          {#if item.kind === 'file'}
            <!-- A focusable tile so Delete removes it; files have no preview to open. -->
            <Button
              type="button"
              variant="ghost"
              wrapContent={false}
              class="open-tile file"
              aria-label={item.name}
              {disabled}
              onkeydown={(event) => deleteKey(event, item.id)}
            >
              <Fa icon={faFile} size={20} /><span>{item.name}</span>
            </Button>
          {:else if item.kind !== 'image' || imageReady(item)}
            <Button
              type="button"
              variant="ghost"
              wrapContent={false}
              class="open-tile"
              aria-label={label(item)}
              disabled={disabled || (item.kind === 'clip' && (item.recording || !item.url))}
              onkeydown={(event) => tileKey(event, item)}
              onclick={(event) => {
                if (event.currentTarget instanceof HTMLElement) show(item, event.currentTarget);
              }}
            >
              {#if item.kind === 'image'}<img src={item.url} alt="" draggable="false" />
              {:else}<span class="clip"
                  ><span class="record-dot" aria-hidden="true"></span><span class="duration"
                    >{item.duration}</span
                  >{#if item.summary}<span class="summary" data-clip-summary>{item.summary}</span
                    >{/if}</span
                >{/if}
            </Button>
          {/if}
          {#if item.status || previewPending}
            <span
              class="attachment-status"
              data-failed={item.status === 'failed' || undefined}
              role={item.status === 'failed' ? 'alert' : 'status'}
              title={item.error}
            >
              {item.status === 'failed'
                ? (item.error ?? labels.attachmentFailed)
                : labels.attachmentPending}
            </span>
          {/if}
          <div class="tile-actions">
            {#if item.status === 'failed' && onRetry}
              <Button
                variant="primary"
                size="icon-sm"
                class="tile-action"
                {disabled}
                aria-label={labels.retry}
                tooltipContentClass="dock-chrome-tooltip"
                tooltip={labels.retry}
                onclick={() => onRetry?.(item.id)}
              >
                <Fa icon={faArrowRotateRight} size={16} />
              </Button>
            {:else if imageReady(item)}
              <Button
                variant="primary"
                size="icon-sm"
                class="tile-action"
                {disabled}
                aria-label={onEdit ? labels.edit : labels.markUp}
                tooltipContentClass="dock-chrome-tooltip"
                tooltip={onEdit ? labels.edit : labels.markUp}
                onclick={() => markup(item.id)}
              >
                <DockComposerIcon glyph="pencil" />
              </Button>
            {:else if item.kind === 'clip' && !item.recording && item.url}
              <Button
                variant="primary"
                size="icon-sm"
                class="tile-action"
                {disabled}
                aria-label={onEdit ? labels.edit : labels.play}
                tooltipContentClass="dock-chrome-tooltip"
                tooltip={onEdit ? labels.edit : labels.play}
                onclick={(event) => {
                  if (event.currentTarget instanceof HTMLElement) show(item, event.currentTarget);
                }}
              >
                <DockComposerIcon glyph={onEdit ? 'pencil' : 'play'} />
              </Button>
            {/if}
            {@render removeControl(item.id, labels.remove)}
          </div>
        </div>
      {/if}
    {/each}
  </div>
{/if}

<ContentDialog
  bind:open
  title={selected ? label(selected) : labels.attachments}
  size="wide"
  showCloseButton={false}
  onCloseAutoFocus={(event) => {
    event.preventDefault();
    if (opener?.isConnected) opener.focus();
    else row?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }}
>
  {#if selected && selected.kind !== 'file'}
    <div class="media-viewer">
      {#if selected.kind === 'image' && imageReady(selected)}
        <img src={selected.url} alt={label(selected)} draggable="false" />
      {:else if selected.kind === 'clip' && selected.url}
        <VideoPlayer
          src={selected.url}
          name={label(selected)}
          enableCodecRecovery={false}
          videoClass="max-h-[60vh] max-w-full"
        />
      {/if}
    </div>
  {/if}
  {#snippet footer()}
    {#if selected && selected.kind !== 'file'}
      {#if imageReady(selected)}
        <Button variant="primary" {disabled} onclick={() => selected && markup(selected.id)}
          >{labels.markUp}</Button
        >
      {/if}
      <Button variant="secondary" {disabled} onclick={() => selected && remove(selected.id)}
        >{labels.remove}</Button
      >
      <Button
        variant="ghost-light"
        onclick={() => {
          open = false;
        }}>{labels.done}</Button
      >
    {/if}
  {/snippet}
</ContentDialog>

<style>
  /* The saved send choice under the duration (Highlights · Transcript). */
  .summary {
    display: block;
    flex-basis: 100%;
    overflow: hidden;
    font-size: var(--text-caption-size);
    color: hsl(var(--muted-foreground));
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .attachment-row {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    /* No inline padding: the first tile starts on the editor text edge. */
    padding: 2px 0 8px;
    scrollbar-width: thin;
  }
  .file-image {
    flex: 0 0 auto;
  }
  .tile {
    position: relative;
    flex: 0 0 96px;
    height: 62px;
    overflow: hidden;
    border-radius: 8px;
    border: 1px solid hsl(var(--border));
    background: hsl(var(--secondary));
  }
  .tile :global(.open-tile) {
    display: block;
    width: 100%;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: 0;
    cursor: pointer;
  }
  .tile :global(.open-tile:disabled) {
    cursor: default;
  }
  .tile :global(.open-tile img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .tile-actions {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: repeat(2, 28px);
    align-content: center;
    align-items: center;
    justify-content: center;
    gap: 6px;
    /* Spec: hover dims the tile to 55% black; the design-system ink (#080808) token. */
    background: hsl(var(--capture-active-foreground) / 0.55);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--spring-fast) var(--spring-fast-ease);
  }
  .attachment-status {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    padding: 2px 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-caption-size);
    background: hsl(var(--background));
    color: hsl(var(--muted-foreground));
    pointer-events: none;
  }
  .attachment-status[data-failed] {
    color: hsl(var(--danger));
  }
  .tile:hover .tile-actions,
  .tile:focus-within .tile-actions {
    opacity: 1;
  }
  /* The uncovered tile still opens the full-size view. Only actions intercept clicks. */
  .tile:hover .tile-actions :global(button),
  .tile:focus-within .tile-actions :global(button) {
    pointer-events: auto;
  }
  .tile-remove-slot {
    grid-column: 2;
    width: 28px;
    height: 28px;
    display: flex;
  }
  .tile-actions :global(.tile-action) {
    width: 28px;
    min-width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 8px;
  }
  .tile :global(.file),
  .clip {
    display: flex;
    flex-wrap: wrap;
    align-content: center;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    gap: 2px 6px;
    padding: 0 4px;
    text-align: center;
  }
  .tile :global(.file) {
    flex-direction: column;
    padding: 6px;
    color: hsl(var(--muted-foreground));
  }
  .tile :global(.file span) {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-caption-size);
  }
  .record-dot {
    width: 6px;
    height: 6px;
    flex: none;
    border-radius: 50%;
    background: hsl(var(--capture-active));
  }
  .duration {
    font-size: var(--text-caption-size);
    font-variant-numeric: tabular-nums;
  }
  .media-viewer {
    min-width: 0;
    overflow: auto;
    max-height: 70dvh;
  }
  .media-viewer img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 65dvh;
    object-fit: contain;
  }
  .tile :global(.open-tile:focus-visible) {
    outline: 2px solid hsl(var(--ring));
    outline-offset: -2px;
  }
  @media (hover: none) {
    .tile-actions {
      opacity: 1;
    }
    .tile-actions :global(button) {
      pointer-events: auto;
    }
  }
  @container style(--motion-reduced: 1) {
    .tile-actions {
      transition: none;
    }
  }
</style>
