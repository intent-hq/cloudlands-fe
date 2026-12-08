<script lang="ts">
  import Portal from '$lib/components/ui/Portal.svelte';
  import HoverCard from '$lib/components/ui/HoverCard.svelte';
  import MediaLightbox from '$lib/components/ui/MediaLightbox.svelte';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import { Button } from '$lib/components/ui/button';

  interface Props {
    scenario: 'composer-sidebar-vs-modal' | 'modal-hosted-hovercard' | 'hud-and-lightbox-stack';
  }

  let { scenario }: Props = $props();
  let modalOpen = $state(true);
  let lightboxOpen = $state(true);
  let anchorEl = $state<HTMLDivElement | null>(null);
  let cancelClicks = $state(0);
</script>

<div class="p-6">
  <div bind:this={anchorEl} style:anchor-name="--stacking-test-anchor" class="h-8 w-40">Anchor</div>
  <output data-testid="cancel-clicks">{cancelClicks}</output>
</div>

{#if scenario === 'composer-sidebar-vs-modal'}
  <Portal target="body" layer="popover">
    <div
      data-testid="composer-popover"
      class="fixed inset-0 bg-popover/90"
      aria-label="Composer popover"
    >
      Composer popover
    </div>
  </Portal>

  <Portal target="body" layer="popover-submenu">
    <div
      data-testid="sidebar-submenu"
      class="fixed inset-0 bg-popover/90"
      aria-label="Sidebar submenu"
    >
      Sidebar submenu
    </div>
  </Portal>

  <ContentDialog
    bind:open={modalOpen}
    title="Confirm action"
    closeLabel="Close"
    dismissOnInteractOutside={false}
  >
    <p>Confirm dialog body</p>
    {#snippet footer()}
      <Button variant="outline" onclick={() => (cancelClicks += 1)}>Cancel</Button>
    {/snippet}
  </ContentDialog>
{:else if scenario === 'modal-hosted-hovercard'}
  <ContentDialog
    bind:open={modalOpen}
    title="Bulk action"
    closeLabel="Close"
    dismissOnInteractOutside={false}
  >
    <p>Modal content</p>
    {#if anchorEl}
      <HoverCard
        anchor="--stacking-test-anchor"
        anchorElement={anchorEl}
        position="right"
        layer="tooltip"
      >
        <div data-testid="modal-hovercard-body" class="p-3">Modal hover card</div>
      </HoverCard>
    {/if}
  </ContentDialog>

  {#if anchorEl}
    <HoverCard anchor="--stacking-test-anchor" anchorElement={anchorEl} position="right">
      <div data-testid="sidebar-hovercard-body" class="p-3">Sidebar hover card</div>
    </HoverCard>
  {/if}
{:else if scenario === 'hud-and-lightbox-stack'}
  <Portal target="body" layer="connection-overlay">
    <div data-testid="hud-connection-overlay" class="fixed inset-0 bg-background/80">
      Connection overlay
    </div>
  </Portal>

  <Portal target="body" layer="modal">
    <div data-testid="hud-modal-portal" class="fixed inset-0 bg-background/80">HUD modal</div>
  </Portal>

  <MediaLightbox bind:open={lightboxOpen} ariaLabel="Lightbox preview" closeLabel="Close lightbox">
    <div data-media-lightbox-content data-testid="lightbox-body" class="p-4 text-white">
      Lightbox content
    </div>
  </MediaLightbox>

  <Portal target="body" layer="tooltip">
    <div data-testid="tooltip-overlay" class="fixed left-4 top-4 bg-popover p-2">Tooltip</div>
  </Portal>

  <Portal target="body" layer="drag-overlay">
    <div data-testid="drag-overlay" class="fixed left-4 top-16 bg-popover p-2">Drag overlay</div>
  </Portal>
{/if}
