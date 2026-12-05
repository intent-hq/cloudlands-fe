<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import SidebarIcon from '$lib/components/icons/SidebarIcon.svelte';
  import SidebarSectionTabs from './SidebarSectionTabs.svelte';
  import WorkspaceActionsDropdown from './WorkspaceActionsDropdown.svelte';
  import IntentAppLauncherButton from '$features/intent-apps/launcher/IntentAppLauncherButton.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { RAIL_SEPARATOR_CLASS } from '$lib/components/layout/rail-grid';

  let {
    workspaceId,
    side = 'left',
    onExpand,
    tooltipDisabled = false,
  }: {
    workspaceId?: string;
    side?: 'left' | 'right';
    onExpand: () => void;
    tooltipDisabled?: boolean;
  } = $props();
</script>

<!-- pt-[9px] plus the frame's 1px border puts the first row on the machine rail's first row. -->
<div
  class="flex h-full w-12 min-h-0 flex-col items-center gap-2 pt-[9px]"
  data-workspace-sidebar-rail
>
  <div class="flex shrink-0 flex-col items-center gap-2" data-sidebar-rail-header>
    <Button
      variant="ghost"
      size="icon"
      iconOnly
      aria-label={m.layout_titleBar_toggleSidebar_ariaLabel()}
      tooltip={m.layout_titleBar_toggleSidebar_ariaLabel()}
      {tooltipDisabled}
      data-sidebar-rail-expand
      onclick={onExpand}
    >
      <SidebarIcon size={18} {side} />
    </Button>
    {#if workspaceId}
      <WorkspaceActionsDropdown {workspaceId} placement="rail" {tooltipDisabled} />
    {/if}
  </div>
  {#if workspaceId}
    <div class={RAIL_SEPARATOR_CLASS} role="separator"></div>
    <div
      class="flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto pb-3"
      data-sidebar-rail-scroll
    >
      <SidebarSectionTabs {workspaceId} orientation="vertical" />
    </div>
  {/if}
  <div class="mt-auto shrink-0 pb-3 empty:hidden" data-sidebar-rail-footer>
    <IntentAppLauncherButton
      placement={side === 'left' ? 'rail-left' : 'rail-right'}
      {tooltipDisabled}
    />
  </div>
</div>
