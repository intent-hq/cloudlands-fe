<script lang="ts">
  /**
   * AddContextSection - Expandable panel for adding context items
   *
   * Provides a sleek UI for adding various context types:
   * - Notes
   * - Integrations (Linear, GitHub, Sentry - shows inline picker)
   * - Browser (opens browser panel)
   */
  import { onMount, onDestroy } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import Fa from 'svelte-fa';
  import { faPlus, faGlobe } from '@fortawesome/free-solid-svg-icons';
  import { scale } from '$lib/motion';
  import ProviderIcon from '$features/context/components/ContextProviderIcon.svelte';
  import IssueSuggestions, {
    type IssueSelectionData,
  } from '$lib/components/workspace/initializer/IssueSuggestions.svelte';
  import Portal from '$lib/components/ui/Portal.svelte';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { m } from '$shared/paraglide/messages.js';
  import SidebarHeaderAction from './SidebarHeaderAction.svelte';

  interface Props {
    onAddNote?: () => void;
    onSelectIntegration?: (text: string, metadata?: IssueSelectionData) => void;
    onOpenBrowser?: () => void;
    compact?: boolean;
  }

  let { onAddNote, onSelectIntegration, onOpenBrowser, compact = false }: Props = $props();

  let isExpanded = $state(false);
  let showIntegrations = $state(false);
  let triggerRef: HTMLButtonElement | null = $state(null);
  let contentRef: HTMLDivElement | null = $state(null);
  let integrationsRef: HTMLDivElement | null = $state(null);
  let integrationsAnchor: HTMLButtonElement | null = $state<HTMLButtonElement | null>(null);
  let portalStyle = $state('');

  function handleNoteClick() {
    onAddNote?.();
    isExpanded = false;
  }

  function handleBrowserClick() {
    onOpenBrowser?.();
    isExpanded = false;
  }

  function handleIntegrationSelect(text: string, metadata?: IssueSelectionData) {
    onSelectIntegration?.(text, metadata);
    showIntegrations = false;
    isExpanded = false;
  }

  function handleClickOutside(event: MouseEvent) {
    if (!isExpanded) return;
    const target = event.target as Node;

    // Check if click is inside trigger
    if (triggerRef?.contains(target)) return;

    // Check if click is inside the main dropdown content
    if (contentRef?.contains(target)) return;

    // Check if click is inside the integrations picker
    if (integrationsRef?.contains(target)) return;

    // Close both dropdowns
    isExpanded = false;
    showIntegrations = false;
  }

  // Escape layer: registered only while expanded so stacked overlays dismiss
  // one at a time in LIFO order. Two-step dismiss preserved: the integrations
  // picker closes first, then the dropdown on the next Escape.
  $effect(() => {
    if (!isExpanded) return;
    return pushEscapeLayer(() => {
      if (showIntegrations) {
        showIntegrations = false;
      } else {
        isExpanded = false;
      }
    });
  });

  function updatePortalPosition() {
    if (!isExpanded || !triggerRef) return;
    const rect = triggerRef.getBoundingClientRect();
    const dropdownWidth = 250;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // Position below the trigger, aligned to the left
    let top = rect.bottom + 4;
    let left = rect.left;

    // Constrain to viewport
    const margin = 8;
    left = Math.max(margin, Math.min(viewportWidth - dropdownWidth - margin, left));

    // If dropdown would go below viewport, position above trigger
    const estimatedHeight = 200;
    if (top + estimatedHeight > viewportHeight && rect.top > estimatedHeight) {
      top = rect.top - estimatedHeight - 4;
    }

    portalStyle = `left:${left}px;top:${top}px;width:${dropdownWidth}px;`;
  }

  onMount(() => {
    document.addEventListener('click', handleClickOutside);
    window.addEventListener('resize', updatePortalPosition);
    window.addEventListener('scroll', updatePortalPosition, true);
  });

  onDestroy(() => {
    document.removeEventListener('click', handleClickOutside);
    window.removeEventListener('resize', updatePortalPosition);
    window.removeEventListener('scroll', updatePortalPosition, true);
  });

  $effect(() => {
    if (isExpanded) {
      requestAnimationFrame(() => updatePortalPosition());
    } else {
      // Close integrations when main dropdown closes
      showIntegrations = false;
    }
  });
</script>

{#if compact}
  <SidebarHeaderAction
    icon="plus"
    label={m.workspace_addContext_addContext_label()}
    onclick={() => onAddNote?.()}
  />
{:else}
  <div class="w-full">
    <!-- Toggle Button -->
    <Button
      bind:ref={triggerRef}
      variant="ghost"
      size="sm"
      class="h-8 w-full justify-start px-2 gap-2 font-normal type-caption text-muted-foreground hover:text-foreground"
      onclick={() => (isExpanded = !isExpanded)}
    >
      <Fa icon={faPlus} size="xs" class="text-muted-foreground" />
      {m.workspace_addContext_addContext_label()}
    </Button>
  </div>
{/if}

<!-- Portal dropdown -->
{#if isExpanded}
  <Portal layer="popover">
    <div
      bind:this={contentRef}
      class="fixed z-(--layer-popover) rounded-md bg-popover border border-border shadow-lg overflow-hidden p-1"
      style={portalStyle}
      transition:scale={{ distance: 0.05, tier: 'moderate' }}
    >
      <div class="">
        <!-- Note -->
        <Button
          variant="ghost"
          class="w-full px-3 py-2 flex items-center gap-2.5 transition-colors text-left hover:bg-muted/50 cursor-pointer"
          onclick={handleNoteClick}
        >
          <div class="w-5 h-5 rounded-md bg-muted/60 flex items-center justify-center shrink-0">
            <ProviderIcon provider="internal" size={12} class="opacity-70" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-sm font-normal">{m.workspace_addContext_note_label()}</div>
            <div class="text-xs text-subtle">{m.workspace_addContext_note_description()}</div>
          </div>
        </Button>

        <!-- Integrations -->
        <!-- TODO: these aren't hooked up rn -->
        <!-- <Button
          bind:this={integrationsAnchor}
          class="w-full px-3 py-2 flex items-center gap-2.5 transition-colors text-left hover:bg-muted/50 cursor-pointer
                 {showIntegrations ? 'bg-muted/50' : ''}"
          onclick={handleIntegrationsClick}
        >
          <div class="w-5 h-5 rounded-md bg-muted/60 flex items-center justify-center shrink-0">
            <Fa icon={faPuzzlePiece} size="xs" class="opacity-70" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-sm font-normal">Integrations</div>
            <div class="text-xs text-subtle">Linear, GitHub, Sentry</div>
          </div>
        </Button> -->

        <!-- Browser -->
        <Button
          variant="ghost"
          class="w-full px-3 py-2 flex items-center gap-2.5 transition-colors text-left hover:bg-muted/50 cursor-pointer"
          onclick={handleBrowserClick}
        >
          <div class="w-5 h-5 rounded-md bg-muted/60 flex items-center justify-center shrink-0">
            <Fa icon={faGlobe} size="xs" class="opacity-70" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-sm font-normal">{m.workspace_multiSelectSidebar_browser_label()}</div>
            <div class="text-xs text-subtle">{m.workspace_addContext_browser_description()}</div>
          </div>
        </Button>
      </div>
    </div>
  </Portal>
{/if}

<!-- Integrations picker shown as portal to the right of the integrations button -->
{#if showIntegrations && integrationsAnchor}
  {@const rect = integrationsAnchor.getBoundingClientRect()}
  {@const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1000}
  {@const pickerWidth = 480}
  {@const spaceOnRight = viewportWidth - rect.right - 16}
  {@const positionRight = spaceOnRight >= pickerWidth}
  <Portal layer="popover-submenu">
    <div
      bind:this={integrationsRef}
      class="fixed z-[calc(var(--layer-popover)+1)] bg-popover border border-border shadow-lg overflow-hidden"
      style="top: {rect.top}px; {positionRight
        ? `left: ${rect.right + 8}px`
        : `right: ${viewportWidth - rect.left + 8}px`}; width: {Math.min(
        pickerWidth,
        viewportWidth - 32,
      )}px;"
      transition:scale={{ distance: 0.05, tier: 'moderate' }}
    >
      <IssueSuggestions
        onSelect={handleIntegrationSelect}
        initiallyExpanded={true}
        hideToggle={true}
      />
    </div>
  </Portal>
{/if}
