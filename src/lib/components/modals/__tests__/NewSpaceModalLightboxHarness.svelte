<script lang="ts">
  import AttachmentPreview from '$lib/components/chat/AttachmentPreview.svelte';
  import NewSpaceModal from '../NewSpaceModal.svelte';

  // Valid 1x1 solid PNG so Chromium decodes and paints the thumbnail and lightbox image.
  const SAMPLE_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  let open = $state(true);
  let modalCloses = $state(0);
</script>

<NewSpaceModal bind:open onClose={() => (modalCloses += 1)}>
  {#snippet initializer()}
    <div class="flex flex-col gap-4 py-4" data-testid="new-workspace-attachments">
      <p class="text-sm text-muted-foreground">Attached image preview</p>
      <div class="flex items-center gap-2">
        <AttachmentPreview
          id="attached-image-1"
          name="mockup.png"
          type="image/png"
          imageData={SAMPLE_PNG_BASE64}
          imageMimeType="image/png"
          variant="thumbnail"
        />
      </div>
    </div>
  {/snippet}
</NewSpaceModal>

<output data-testid="modal-close-count">{modalCloses}</output>
