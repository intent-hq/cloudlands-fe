<script lang="ts">
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import { crispOut, springIn } from '$lib/motion';
  import { cn } from '$lib/utils.js';
  import { registerWindowScrim } from '$lib/utils/window-scrim';
  import { overlayMotion, useOverlayOpen } from './overlay-motion.svelte';

  let {
    ref = $bindable(null),
    class: className,
    forceMount = false,
    contained = false,
    staticPosition = false,
    ...restProps
  }: DialogPrimitive.OverlayProps & { contained?: boolean; staticPosition?: boolean } = $props();

  const rootOpen = useOverlayOpen();
  let scrim = $state<HTMLElement | null>(null);

  // Released when the dialog starts closing, so whatever follows the scrim
  // fades out with it.
  $effect(() => {
    if (!scrim || contained || staticPosition || !(forceMount || rootOpen())) return;
    return registerWindowScrim(scrim);
  });
</script>

<DialogPrimitive.Overlay bind:ref forceMount {...restProps}>
  {#snippet child({ props })}
    {#if forceMount || rootOpen()}
      <div
        {...props}
        bind:this={scrim}
        data-slot="dialog-overlay"
        data-static-position={staticPosition || undefined}
        class={cn(
          contained || staticPosition ? 'absolute' : 'fixed',
          'inset-0 z-[var(--layer-modal)] bg-black/40 dark:bg-black/80 motion-reduce:animate-none motion-reduce:transition-none',
          className,
        )}
        in:springIn={overlayMotion.backdrop.enter}
        out:crispOut={overlayMotion.backdrop.exit}
      ></div>
    {/if}
  {/snippet}
</DialogPrimitive.Overlay>
