<script lang="ts">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { highlightTarget } from '$lib/components/ui/highlight/highlight-target';
  import { Switch } from '$lib/components/ui/switch';
  import { selectShareUpdateStatistics } from '$store/renderer/slices/auto-update/auto-update-selectors';
  import { setShareUpdateStatistics } from '$store/renderer/slices/auto-update/auto-update-slice';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';

  const shareUpdateStatistics$ = selectShareUpdateStatistics();
</script>

<div id="share-update-statistics" data-highlight-id="share-update-statistics" use:highlightTarget>
  <h2 class="type-title mb-3 text-foreground">{m.settings_section_privacy()}</h2>
  <div class="flex flex-col bg-card rounded-xl divide-y divide-border">
    <section data-slot="settings-section-body" class="px-6 py-4">
      <SettingsFieldRow
        id="settings-shareUpdateStatistics-label-field"
        label={m.settings_shareUpdateStatistics_label()}
        description={m.settings_shareUpdateStatistics_description()}
      >
        <Switch
          id="share-update-statistics-switch"
          size="sm"
          class="mb-auto"
          checked={$shareUpdateStatistics$}
          onCheckedChange={(enabled) => appStore.dispatch(setShareUpdateStatistics(enabled))}
          ariaLabel={m.settings_shareUpdateStatistics_label()}
        />
      </SettingsFieldRow>
    </section>
  </div>
</div>
