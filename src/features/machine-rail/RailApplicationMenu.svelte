<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import IntentNavigationIcon from '$lib/icons/IntentNavigationIcon.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { TITLEBAR_NAVIGATION_CONTROL_CLASS } from '$lib/components/layout/titlebar-navigation';
  let { open }: { open: () => void } = $props();
</script>

<div class="flex h-full items-center justify-center pt-[2px]">
  <Button
    variant="ghost"
    size="icon"
    iconOnly
    class={TITLEBAR_NAVIGATION_CONTROL_CLASS}
    aria-label={m.ui_dropdownMenu_ariaLabel()}
    aria-haspopup="menu"
    data-titlebar-menu
    style="-webkit-app-region: no-drag"
    onpointerdown={(event) => {
      event.stopPropagation();
      if (event.button === 0) {
        event.preventDefault();
        open();
      }
    }}
    onclick={(event) => {
      if (event.detail === 0) open();
    }}
  >
    <IntentNavigationIcon name="menu" size={16} class="pointer-events-none size-4!" />
  </Button>
</div>
