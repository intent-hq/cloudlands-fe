<script lang="ts">
  /**
   * The Apps button at the bottom of the workspace sidebar (the collapsed rail
   * and the expanded sidebar). It opens the Apps launcher in a popover beside
   * the sidebar. Shown only in the desktop app, with Intent apps on in Labs
   * and a daemon that has apps; the Intent OS top bar opens the same launcher
   * on the first shown button (see `IntentAppLauncherHost`).
   */
  import SquaresFourIcon from 'phosphor-svelte/lib/SquaresFourIcon';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { isElectronPlatform } from '$lib/utils/platform-capabilities';
  import { m } from '$shared/paraglide/messages.js';
  import { selectIntentAppsLibraryShown } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import { registerLauncherAnchor } from './intent-app-launcher-anchors';
  import IntentAppLauncherContent from './IntentAppLauncherContent.svelte';

  let {
    placement = 'footer',
    tooltipDisabled = false,
  }: {
    /**
     * `rail-left` / `rail-right`: the collapsed rail on that side of the
     * window, opening toward the content; `footer`: the expanded sidebar's
     * bottom row, opening upward.
     */
    placement?: 'rail-left' | 'rail-right' | 'footer';
    tooltipDisabled?: boolean;
  } = $props();

  const popoverSide = $derived(
    placement === 'footer' ? 'top' : placement === 'rail-left' ? 'right' : 'left',
  );
  const tooltipSide = $derived(
    placement === 'rail-right' ? 'left' : placement === 'rail-left' ? 'right' : 'top',
  );

  const libraryShown$ = selectIntentAppsLibraryShown();
  const shown = $derived(isElectronPlatform() && $libraryShown$);
  let open = $state(false);
  let trigger: HTMLElement | null = $state(null);

  $effect(() => {
    if (!shown) return;
    return registerLauncherAnchor({ element: () => trigger, open: () => (open = true) });
  });
</script>

{#if shown}
  <Popover.Root bind:open>
    <Popover.Trigger bind:ref={trigger}>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          size="icon"
          iconOnly
          active={open}
          aria-label={m.intentApps_launcher_button_label()}
          tooltip={m.intentApps_launcher_button_label()}
          {tooltipSide}
          tooltipDisabled={tooltipDisabled || open}
          data-intent-app-launcher-button
        >
          <SquaresFourIcon size={16} weight="regular" aria-hidden="true" />
        </Button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content
      side={popoverSide}
      align={placement === 'footer' ? 'start' : 'end'}
      sideOffset={placement === 'footer' ? 4 : 8}
      class="w-80 max-w-(--bits-floating-available-width) p-0"
    >
      <IntentAppLauncherContent onDone={() => (open = false)} />
    </Popover.Content>
  </Popover.Root>
{/if}
