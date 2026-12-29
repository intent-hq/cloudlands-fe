<script lang="ts">
  /** Opens a copy of an image in the screenshot editor and attaches the result to chat. */
  import { notify } from '$lib/components/patterns/notify';
  import { createLogger } from '$lib/utils/client-logger';
  import { imageDownloadFileName, parseWorkspaceFileImageUrl } from '$lib/utils/image-actions';
  import type { ChatScreenshotPixels } from '$shared/dock-evidence';
  import { m } from '$shared/paraglide/messages.js';
  import {
    annotationMaxBytes,
    attachAnnotatedImage,
    imageAnnotationTarget,
    readAnnotationPixels,
    type ImageAnnotationTarget,
  } from './image-annotation';

  const logger = createLogger('image-annotator');

  let {
    imageUrl,
    imageName,
    readImage,
    onOpen,
    onCancel,
  }: {
    imageUrl: string;
    imageName?: string;
    readImage?: (source: string) => Promise<Blob>;
    /** The editor is about to cover the page. */
    onOpen?: () => void;
    /** The editor closed without attaching; return focus to the image. */
    onCancel?: () => void;
  } = $props();

  let loading = false;
  let session = $state.raw<{
    id: string;
    name: string;
    pixels: ChatScreenshotPixels;
    target: ImageAnnotationTarget;
    Editor: typeof import('./input/ChatScreenshotEditor.svelte').default;
  } | null>(null);
  let attached = false;

  export async function start(opener: HTMLElement | null) {
    if (loading || session) return;
    const target = imageAnnotationTarget(opener);
    if (!target) return void notify.error(m.browser_embedded_noTargetAgent_error());
    const source = imageUrl;
    loading = true;
    try {
      const [pixels, { default: Editor }] = await Promise.all([
        readAnnotationPixels(source, readImage),
        import('./input/ChatScreenshotEditor.svelte'),
      ]);
      if (source !== imageUrl) return;
      const name = imageDownloadFileName({
        workspacePath: parseWorkspaceFileImageUrl(source)?.path,
        imageName,
        mimeType: pixels.mimeType,
      });
      attached = false;
      onOpen?.();
      session = { id: crypto.randomUUID(), name, pixels, target, Editor };
    } catch (error) {
      logger.warn('Could not open image for annotation', { error });
      notify.error(m.ui_imageAnnotator_openFailed_error());
    } finally {
      loading = false;
    }
  }

  async function attach(file: File): Promise<boolean> {
    const current = session;
    if (!current) return false;
    await attachAnnotatedImage(current.target, file);
    attached = true;
    session = null;
    return true;
  }
</script>

{#if session}
  {@const { id, name, pixels, target, Editor } = session}
  <Editor
    {id}
    workspaceId={target.workspaceId}
    agentId={target.agentId}
    {pixels}
    maxBytes={annotationMaxBytes(target)}
    {name}
    attachLabel={m.browser_embedded_sendToChat_label()}
    onAttach={attach}
    onCancel={() => (session = null)}
    onFocusReturn={() => {
      if (!attached) onCancel?.();
    }}
  />
{/if}
