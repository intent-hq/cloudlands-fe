<!-- @catalog-exempt: shared frame for the daemon connection recovery owners -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Portal from '$lib/components/ui/Portal.svelte';
  import { getCounterScaledTitlebarHeight } from '$lib/components/layout/titlebar-geometry';
  import { selectMachineRailShown } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { selectZoomFactor } from '$store/renderer/slices/user-preferences/user-preferences-selectors';

  let {
    titleId,
    descriptionId,
    testId,
    keepTitlebar = false,
    posture,
    children,
  }: {
    titleId: string;
    descriptionId: string;
    testId: string;
    keepTitlebar?: boolean;
    posture?: string;
    children: Snippet;
  } = $props();

  const railShown$ = selectMachineRailShown();
  const zoomFactor$ = selectZoomFactor();
  const keepsNavigation = $derived($railShown$ || keepTitlebar);
  const top = $derived(keepsNavigation ? getCounterScaledTitlebarHeight($zoomFactor$) : 0);
</script>

<Portal target="body" zIndex="var(--layer-connection-overlay)">
  <div
    class="fixed right-0 bottom-0 flex items-center justify-center overflow-hidden bg-background/90 p-6 backdrop-blur-xl"
    style:top="{top}px"
    style:left="var(--machine-rail-inset, 0px)"
    style:z-index="var(--layer-connection-overlay)"
    role="alertdialog"
    aria-modal={keepsNavigation ? undefined : 'true'}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    tabindex="-1"
    data-testid={testId}
    data-posture={posture}
  >
    <div
      class="max-h-full min-w-0 w-full max-w-sm overflow-y-auto overscroll-contain px-2 py-1 text-foreground [overflow-wrap:anywhere]"
    >
      {@render children()}
    </div>
  </div>
</Portal>
