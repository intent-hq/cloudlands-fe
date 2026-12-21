<script lang="ts">
  import Fa from 'svelte-fa';
  import {
    SettingsForm,
    defineSettings,
    defineSettingsCustomControls,
  } from '$lib/components/patterns/settings';
  import * as ToggleGroup from '$lib/components/ui/toggle-group';
  import {
    HIDEABLE_TAB_IDS,
    TAB_DEFINITIONS,
  } from '$lib/components/workspace/multi-select-sidebar-tabs';
  import { selectHiddenSidebarTabIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { setSidebarTabHidden } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';

  const hidden$ = selectHiddenSidebarTabIds();
  const tabs = TAB_DEFINITIONS.filter(({ id }) => HIDEABLE_TAB_IDS.has(id));
  const shown = $derived(tabs.filter(({ id }) => !$hidden$.includes(id)).map(({ id }) => id));

  function handleChange(next: string | string[]) {
    const nextShown = new Set(Array.isArray(next) ? next : [next]);
    for (const { id } of tabs) {
      const hidden = !nextShown.has(id);
      if (hidden !== $hidden$.includes(id)) appStore.dispatch(setSidebarTabHidden(id, hidden));
    }
  }

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'sidebar-icons',
          title: m.settings_sidebarIcons_label(),
          entries: [
            {
              kind: 'custom',
              id: 'workspace-navigation',
              label: m.settings_sidebarIcons_label(),
            },
          ],
        },
      ],
    }),
  );
</script>

{#snippet iconToggles()}
  <ToggleGroup.Root
    variant="outline"
    type="multiple"
    bind:value={() => shown, handleChange}
    size="sm"
    aria-label={m.settings_sidebarIcons_label()}
    class="ml-4 shrink-0"
  >
    {#each tabs as tab (tab.id)}
      <ToggleGroup.Item
        value={tab.id}
        tooltip={tab.label}
        aria-label={tab.label}
        class="text-ghost data-[state=on]:text-primary-ink"
      >
        <Fa icon={tab.icon} class="size-3.5" />
      </ToggleGroup.Item>
    {/each}
  </ToggleGroup.Root>
{/snippet}

<SettingsForm
  {schema}
  embedded
  compact={false}
  custom={defineSettingsCustomControls({ 'workspace-navigation': iconToggles })}
/>
