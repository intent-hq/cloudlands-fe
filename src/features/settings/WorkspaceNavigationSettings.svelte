<script lang="ts">
  import Fa from 'svelte-fa';
  import { Toggle } from '$lib/components/ui/toggle';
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
</script>

<div class="@container/workspace-nav">
  <div
    role="group"
    aria-label={m.settings_sidebarIcons_label()}
    class="grid grid-cols-3 gap-2 @lg/workspace-nav:grid-cols-6"
  >
    {#each tabs as tab (tab.id)}
      <Toggle
        pressed={!$hidden$.includes(tab.id)}
        onChange={(shown) => appStore.dispatch(setSidebarTabHidden(tab.id, !shown))}
        class="h-auto w-full min-w-0 flex-col gap-1.5 border-transparent px-2 py-3 data-[state=off]:bg-transparent data-[state=off]:hover:bg-hover"
      >
        <Fa icon={tab.icon} class="size-4" />
        <span class="max-w-full truncate">{tab.label}</span>
      </Toggle>
    {/each}
  </div>
</div>
