<script lang="ts">
  /**
   * NewSpaceModal - Modal wrapper around CompactWorkspaceInitializer
   * Can be opened from anywhere in the app (Cmd+N, sidebar, overlay, etc.)
   * without navigating away from the current page.
   */
  import { beforeNavigate } from '$app/navigation';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import type { Snippet } from 'svelte';
  import CompactWorkspaceInitializer from '$lib/components/workspace/CompactWorkspaceInitializer.svelte';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { isBootRedirectPending } from '$lib/utils/boot-route-gate';
  import { acquireMarkerAttribute } from '$lib/utils/marker-attribute-lease';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    open?: boolean;
    static?: boolean;
    initializer?: Snippet;
    onClose?: () => void;
    /** Changing it while open re-applies the `workspace-prefill` entry. */
    prefillRequest?: number;
    /** Default to the Home repository selection instead of the last-used one. */
    defaultToHomeRepository?: boolean;
  }

  let {
    open = $bindable(false),
    static: staticPosition = false,
    initializer,
    onClose,
    prefillRequest = 0,
    defaultToHomeRepository = false,
  }: Props = $props();

  let isExpanded = $state(true);
  let initializerRef: CompactWorkspaceInitializer | null = $state(null);
  let contentRef: HTMLElement | null = $state(null);

  function close() {
    open = false;
    onClose?.();
  }

  function closeIfOpen() {
    if (open) close();
  }

  // Any page change closes the window, so links inside it need no close code.
  // Creation navigates to the new workspace and closes through `oncreate`;
  // `closeIfOpen` keeps that to one close whichever runs first.
  beforeNavigate(({ from, to, willUnload }) => {
    if (staticPosition || willUnload || !from || !to || isBootRedirectPending()) return;
    if (from.url.pathname === to.url.pathname && from.url.search === to.url.search) return;
    closeIfOpen();
  });

  // Escape layer: works even when inputs are focused, and only the topmost
  // overlay (e.g. a lightbox opened above this modal) handles Escape
  $effect(() => {
    if (!open || staticPosition) return;
    return pushEscapeLayer(close);
  });

  // Prepare the form; the dialog owns initial focus on the prompt. A new
  // prefill request re-applies the prefill while the dialog stays open.
  $effect(() => {
    void prefillRequest;
    if (!open || staticPosition) return;
    isExpanded = true;
    initializerRef?.applyPrefill();
  });

  // Mark <body> while the dialog content is mounted (including its outro) so the
  // layering rules below can key off an attribute. A `body:has(...)` anchor would
  // make every DOM/style mutation in the page a candidate `:has()` invalidation.
  // The marker is leased per instance so overlapping modals keep it until the
  // last one detaches.
  $effect(() => {
    if (!contentRef) return;
    const releaseBody = acquireMarkerAttribute(
      contentRef.ownerDocument.body,
      'data-new-space-modal-open',
    );
    const releaseMarker = acquireMarkerAttribute(contentRef, 'data-new-space-modal');
    const releaseBoundary = acquireMarkerAttribute(
      contentRef,
      'data-model-picker-collision-boundary',
    );
    return () => {
      releaseBody();
      releaseMarker();
      releaseBoundary();
    };
  });
</script>

<ContentDialog
  bind:open
  static={staticPosition}
  bind:contentRef
  initialFocus={contentRef?.querySelector<HTMLElement>('[contenteditable="true"]')}
  size="editor"
  allowOverflow
  title={m.modals_newSpace_title()}
  closeLabel={m.ui_updateToast_close_ariaLabel()}
  escapeKeydownBehavior="ignore"
  onClose={close}
>
  {#if isExpanded}
    <div class="workspace-sidebar-surface" aria-hidden="true"></div>
  {/if}
  <div class="workspace-form min-w-0">
    {#if initializer}
      {@render initializer()}
    {:else}
      <CompactWorkspaceInitializer
        bind:this={initializerRef}
        bind:isExpanded
        autoFocus={false}
        defaultToSidebarRepository={defaultToHomeRepository}
        oncreate={closeIfOpen}
      />
    {/if}
  </div>
</ContentDialog>

<style>
  :global([data-new-space-modal] > .dialog-layout > [data-slot='dialog-header']) {
    padding-top: 1.5rem;
  }

  :global(body[data-new-space-modal-open] [data-slot='dialog-content']) {
    max-width: min(60rem, calc(100vw - 2rem));
  }

  :global(
    [data-new-space-modal] > .dialog-layout > [data-slot='dialog-header'] [data-slot='dialog-title']
  ) {
    font-size: var(--text-body-size);
    line-height: 1.5rem;
    font-weight: var(--text-body-strong-weight);
  }

  :global([data-new-space-modal] > .dialog-layout > [data-slot='dialog-body']) {
    padding-top: 0.25rem;
    padding-bottom: 1rem;
  }

  :global([data-new-space-modal] > .dialog-close-button) {
    top: calc(anchor(--dialog-title top, 1.5rem) + 1.5rem / 2);
  }

  .workspace-form :global(.prompt-pane) {
    padding-block: 0 0.5rem;
  }

  .workspace-form :global(.settings-pane) {
    padding: 0.125rem 0 0.5rem 2.5rem;
  }

  .workspace-form :global(.settings-footer) {
    margin-inline: -1rem 0;
  }

  .workspace-form :global(.initializer-layout.expanded) {
    grid-template-areas: 'prompt settings';
    grid-template-columns: minmax(0, 1fr) 18rem;
    min-height: 0;
  }

  .workspace-sidebar-surface {
    display: none;
    position: absolute;
    inset-block: 0;
    inset-inline-end: 0;
    width: calc(18rem + 1.5rem);
    pointer-events: none;
    z-index: -1;
    background: var(--color-sidebar);
    border-start-end-radius: var(--radius-medium);
    border-end-end-radius: var(--radius-medium);
  }

  :global(.dark) .workspace-sidebar-surface {
    background: var(--color-background);
  }

  @container (min-width: 51rem) {
    .workspace-sidebar-surface {
      display: block;
    }
  }

  @container (width < 48rem) {
    .workspace-form :global(.prompt-pane) {
      padding-block: 0;
    }

    .workspace-form :global(.initializer-layout.expanded) {
      grid-template-areas: 'prompt' 'settings';
      grid-template-columns: minmax(0, 1fr);
      row-gap: 1rem;
    }

    .workspace-form :global(.settings-pane) {
      margin-inline: -1.5rem;
      margin-bottom: -1rem;
      padding: 1rem 1.5rem 1.5rem 2.5rem;
      border-end-start-radius: var(--radius-medium);
      border-end-end-radius: var(--radius-medium);
    }
  }

  :global(body[data-new-space-modal-open] [data-slot='select-content']),
  :global(body[data-new-space-modal-open] [data-slot='menu-content']) {
    z-index: var(--layer-tooltip);
  }

  :global(body[data-new-space-modal-open] [data-slot='dialog-overlay']) {
    z-index: calc(var(--layer-tooltip) - 1);
  }

  :global(body[data-new-space-modal-open] [data-slot='dialog-content']) {
    z-index: var(--layer-tooltip);
  }

  :global(
    body[data-new-space-modal-open] [data-slot='dialog-content']:not([data-new-space-modal])
  ) {
    z-index: calc(var(--layer-tooltip) + 2);
  }

  :global(
    body[data-new-space-modal-open]
      [data-slot='dialog-overlay']:has(+ [data-slot='dialog-content']:not([data-new-space-modal]))
  ) {
    z-index: calc(var(--layer-tooltip) + 1);
  }

  /* MediaLightbox resolves calc(var(--layer-modal) + 1/+2) inside its portal; rebinding
     --layer-modal lifts the portal container and lightbox above this modal and nested dialogs. */
  :global(body[data-new-space-modal-open] [data-portal-layer='lightbox']),
  :global(body[data-new-space-modal-open] [data-media-lightbox-root]) {
    --layer-modal: calc(var(--layer-tooltip) + 2);
  }
</style>
