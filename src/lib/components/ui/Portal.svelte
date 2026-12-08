<!-- @catalog-exempt: DOM transport wrapper that teleports children to another target; no standalone catalog fixtures -->

<script lang="ts">
  import { onMount } from 'svelte';
  import { resolvePortalLayerZIndex, type PortalProps } from '$lib/components/ui/portal-layers';

  let { target = 'body', layer = 'popover', children }: PortalProps = $props();

  let portalElement: HTMLDivElement | null = null;
  let mounted = $state(false);

  $effect(() => {
    const zIndex = resolvePortalLayerZIndex(layer);
    if (!mounted || !portalElement) return;
    portalElement.dataset.portalLayer = layer;
    portalElement.style.zIndex = zIndex;
  });

  onMount(() => {
    // Find the target element
    let targetElement: HTMLElement | null;
    if (typeof target === 'string') {
      targetElement = document.querySelector(target);
    } else {
      targetElement = target;
    }

    // Fallback to body if target not found
    if (!targetElement) {
      targetElement = document.body;
    }

    // Create portal container
    portalElement = document.createElement('div');
    portalElement.className = 'portal-container';
    portalElement.dataset.portalLayer = layer;
    portalElement.style.zIndex = resolvePortalLayerZIndex(layer);
    portalElement.style.position = 'relative';

    // Append to target
    targetElement.appendChild(portalElement);
    mounted = true;

    // Cleanup function
    return () => {
      if (portalElement && portalElement.parentNode) {
        portalElement.parentNode.removeChild(portalElement);
      }
      portalElement = null;
    };
  });

  function portal(node: HTMLElement) {
    if (portalElement) {
      portalElement.appendChild(node);
    }

    return {
      destroy() {
        if (node && node.parentNode) {
          node.parentNode.removeChild(node);
        }
      },
    };
  }
</script>

<!-- Render content into the portal element using a custom action -->
{#if mounted}
  <div use:portal>
    {@render children()}
  </div>
{/if}
