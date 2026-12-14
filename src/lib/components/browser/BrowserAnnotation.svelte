<script lang="ts">
  import { createEditTransaction } from '$features/hud/media-editor/edit-transaction.svelte';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { base64ToBlob } from '$lib/utils/image-actions';
  import DockScreenshotEditor from '$features/hud/media-editor/screenshot/DockScreenshotEditor.svelte';
  import { renderDockMediaImage } from '$features/hud/composer/dock-media-render';
  import {
    defaultDockMediaEdit,
    DOCK_MEDIA_OUTPUT_VERSION,
    type DockMediaSource,
  } from '$shared/dock-media-edit';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';

  let {
    image,
    onCancel,
    onSend,
  }: {
    image: HTMLImageElement;
    onCancel: () => void;
    onSend: (image: { data: string; mimeType: string }) => void;
  } = $props();
  const id = crypto.randomUUID();
  const base64 = untrack(() => image.src.split(',')[1]);
  const sourceUrl = URL.createObjectURL(base64ToBlob(base64, 'image/png'));
  onDestroy(() => URL.revokeObjectURL(sourceUrl));
  const source: DockMediaSource = untrack(() => ({
    id,
    revision: 0,
    kind: 'screenshot',
    attachmentId: id,
    path: `.intent/attachments/${id}.png`,
    durationMs: 0,
    width: image.naturalWidth,
    height: image.naturalHeight,
    audio: 'none',
    visuals: 'clean',
    batches: [],
    capturedMarks: [],
  }));
  const edits = createEditTransaction(defaultDockMediaEdit(source, [], null));
  let root = $state<HTMLElement | null>(null);
  let pending = $state(false);
  let sending = $state(false);
  let failed = $state(false);
  onMount(() => root?.focus());

  async function send() {
    if (pending || sending) return;
    sending = true;
    failed = false;
    try {
      const result = await renderDockMediaImage(source, edits.draft, {
        base64,
        mimeType: 'image/png',
      });
      if (root?.isConnected) onSend({ data: result.data, mimeType: result.mimeType });
    } catch {
      failed = true;
    } finally {
      sending = false;
    }
  }
</script>

<div
  bind:this={root}
  role="dialog"
  aria-label={m.browser_embedded_annotate_label()}
  tabindex="-1"
  class="absolute inset-0 z-20 flex flex-col bg-background outline-none"
  onkeydown={(event) => {
    if (event.defaultPrevented || pending || sending || isTextEntryTarget(event.target)) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) edits.redo();
      else edits.undo();
    }
  }}
>
  <div class="flex items-center justify-end gap-2 px-2 h-12 shrink-0">
    {#if failed}<span role="alert">{m.browser_embedded_screenshotFailed_error()}</span>{/if}
    <Button variant="ghost" size="compact" disabled={sending} onclick={onCancel}
      >{m.dock_captureEditor_cancel_label()}</Button
    >
    <Button size="compact" disabled={sending || pending} onclick={send}
      >{m.browser_embedded_sendToChat_label()}</Button
    >
  </div>
  <DockScreenshotEditor
    {source}
    {sourceUrl}
    draft={edits.draft}
    shortcutDialog={root}
    disabled={sending}
    admittedOutputVersion={DOCK_MEDIA_OUTPUT_VERSION}
    onInteractionPending={(value) => (pending = value)}
    onChange={edits.apply}
  >
    {#snippet children(main)}
      {@render main()}
    {/snippet}
  </DockScreenshotEditor>
</div>
