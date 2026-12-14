<script lang="ts">
  import { navigateToSettings } from '$features/desktop-views/sdk/navigation';
  import { Button } from '$features/desktop-views/sdk/ui';
  import { m } from '$shared/paraglide/messages.js';
</script>

<section class="flex h-full flex-col items-start gap-4 p-6">
  <h1 class="text-lg font-semibold">{m.lib_commandPalette_quickActions_ariaLabel()}</h1>
  <Button onclick={() => void navigateToSettings()}>
    {m.layout_sidebarNav_settings_label()}
  </Button>
</section>
