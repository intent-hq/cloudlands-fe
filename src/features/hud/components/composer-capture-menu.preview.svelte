<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { DockCaptureMode } from '$shared/dock-evidence';

  interface PreviewProps {
    modes: readonly DockCaptureMode[];
    browser: boolean;
  }

  export const preview = definePreview<PreviewProps>({
    id: 'composer-capture-menu',
    title: 'Chat composer screenshot menu',
    defaultState: 'browser',
    states: {
      browser: { props: { modes: ['fullscreen', 'window', 'region'], browser: true } },
      'browser-fullscreen-only': { props: { modes: ['fullscreen'], browser: true } },
      'windows-linux': { props: { modes: ['fullscreen', 'region'], browser: true } },
      'no-browser': { props: { modes: ['fullscreen', 'window', 'region'], browser: false } },
    },
  });
</script>

<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import DockCaptureModeMenu from './DockCaptureModeMenu.svelte';
  import DockComposerIcon from './DockComposerIcon.svelte';

  let { modes, browser }: PreviewProps = $props();
  let anchor = $state<HTMLButtonElement | null>(null);
  let open = $state(true);
  const labels = $derived({
    fullscreen: m.dock_composer_captureFullscreen_label(),
    window: m.dock_composer_captureWindow_label(),
    region: m.dock_composer_captureRegion_label(),
  });
</script>

<div class="flex h-64 w-96 items-end justify-center rounded-lg border border-border bg-card p-3">
  <Button
    bind:ref={anchor}
    variant="ghost-light"
    size="icon-sm"
    class="relative"
    aria-label={m.dock_composer_screenshotAction_label()}
  >
    <DockComposerIcon glyph="viewfinder" />
  </Button>
  {#if anchor}
    <DockCaptureModeMenu
      bind:open
      {anchor}
      mode="fullscreen"
      {modes}
      {labels}
      label={m.dock_composer_captureModes_ariaLabel()}
      heading={m.dock_composer_screenshotAction_label()}
      surface="chat"
      browserLabel={browser ? m.dock_composer_captureBrowser_label() : undefined}
      onSelect={() => {}}
      onBrowser={() => {}}
    />
  {/if}
</div>
