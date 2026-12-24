<script lang="ts">
  import { createEditTransaction } from '$features/hud/media-editor/edit-transaction.svelte';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { onMount, untrack } from 'svelte';
  import { retakeScreenshotEdit } from '$features/hud/media-editor/screenshot/screenshot-edit-geometry';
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
    bar,
    width,
    height,
    capture,
    onCancel,
  }: {
    bar: HTMLElement;
    width: number;
    height: number;
    capture: () => Promise<{
      image: HTMLImageElement;
      send: (result: { data: string; mimeType: string }) => void;
    }>;
    onCancel: () => void;
  } = $props();
  function showBar(node: HTMLElement) {
    bar.append(node);
    return { destroy: () => node.remove() };
  }
  const id = crypto.randomUUID();
  const source: DockMediaSource = untrack(() => ({
    id,
    revision: 0,
    kind: 'screenshot',
    attachmentId: id,
    path: `.intent/attachments/${id}.png`,
    durationMs: 0,
    width,
    height,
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
      const { image, send: attach } = await capture();
      const target = { ...source, width: image.naturalWidth, height: image.naturalHeight };
      const edit = retakeScreenshotEdit(edits.draft, target, {
        scaleX: target.width / source.width,
        scaleY: target.height / source.height,
        offsetX: 0,
        offsetY: 0,
      });
      if (edit.marks.length !== edits.draft.marks.length)
        throw new Error('Annotation outside capture');
      const result = await renderDockMediaImage(target, edit, {
        base64: image.src.split(',')[1],
        mimeType: 'image/png',
      });
      if (root?.isConnected) attach({ data: result.data, mimeType: result.mimeType });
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
  class="absolute inset-0 z-10 flex flex-col outline-none"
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
  <div
    use:showBar
    class="flex items-center justify-end gap-2 px-2 h-12 border-b border-border bg-background"
  >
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
    sourceUrl=""
    live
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
