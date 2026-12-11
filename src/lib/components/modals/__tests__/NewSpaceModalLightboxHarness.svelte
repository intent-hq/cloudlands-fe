<script lang="ts">
  import AttachmentPreview from '$lib/components/chat/AttachmentPreview.svelte';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import { Button } from '$lib/components/ui/button';
  import { Select } from '$lib/components/ui/select';
  import NewSpaceModal from '../NewSpaceModal.svelte';

  // Valid 1x1 solid PNG so Chromium decodes and paints the thumbnail and lightbox image.
  const SAMPLE_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  let open = $state(true);
  let nestedOpen = $state(false);
  let modalCloses = $state(0);
  let dialogScopedChoice = $state('alpha');
  let bodyPortalledChoice = $state('team-a');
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

      <div class="flex flex-wrap items-center gap-3">
        <Select.Root bind:value={dialogScopedChoice}>
          <Select.Trigger aria-label="Dialog-scoped picker" class="w-44">
            <Select.Value />
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="alpha" label="Alpha">Alpha</Select.Item>
            <Select.Item value="beta" label="Beta">Beta</Select.Item>
          </Select.Content>
        </Select.Root>

        <Select.Root bind:value={bodyPortalledChoice}>
          <Select.Trigger aria-label="Modal-band picker" class="w-44">
            <Select.Value />
          </Select.Trigger>
          <Select.Content portal class="z-(--layer-modal)">
            <Select.Item value="team-a" label="Team A">Team A</Select.Item>
            <Select.Item value="team-b" label="Team B">Team B</Select.Item>
          </Select.Content>
        </Select.Root>

        <Button variant="outline" onclick={() => (nestedOpen = true)}>Open nested dialog</Button>
      </div>
    </div>
  {/snippet}
</NewSpaceModal>

<ContentDialog
  bind:open={nestedOpen}
  title="Nested setup dialog"
  closeLabel="Close nested dialog"
  onClose={() => (nestedOpen = false)}
>
  <p>Nested modal body</p>
  {#snippet footer()}
    <Button variant="primary" onclick={() => (nestedOpen = false)}>Confirm nested</Button>
  {/snippet}
</ContentDialog>

<output data-testid="modal-close-count">{modalCloses}</output>
<output data-testid="dialog-scoped-choice">{dialogScopedChoice}</output>
<output data-testid="body-portalled-choice">{bodyPortalledChoice}</output>
