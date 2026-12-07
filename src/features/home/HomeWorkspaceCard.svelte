<!--
  A Home workspace card (Board and Lineage views): title, status, summary, repository, pull
  request and time. Click selects (Cmd/Ctrl toggles, Shift extends), a double click or
  Cmd/Ctrl+Enter opens, a middle click or Cmd/Ctrl-click on the title opens a background
  tab, and the context menu opens the workspace menu.
-->
<script lang="ts">
  import WorkspaceMicroKeySlot from '$features/hardware-console/components/WorkspaceMicroKeySlot.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { Button } from '$lib/components/ui/button';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { faThumbtack } from '$lib/icons/phosphor-icons';
  import HomeWorkspaceStatus from './HomeWorkspaceStatus.svelte';
  import HomeWorkspacePullBadge from './HomeWorkspacePullBadge.svelte';
  import WorkspaceHomeMarker from '$features/workspace-home/components/WorkspaceHomeMarker.svelte';
  import { workspaceHomeView } from '$features/workspace-home/workspace-home';
  import HomeActivityTime from './HomeActivityTime.svelte';
  import GitHubAvatar from '$lib/components/ui/GitHubAvatar.svelte';
  import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import {
    openHomeWorkspaceFromEvent,
    openHomeWorkspaceInBackgroundFromEvent,
    type HomeDoubleClickOpener,
  } from './home-workspace-opening';
  import { store } from '$store/renderer/store';
  import { restoreWorkspaceTab } from '$store/renderer/slices/tab-state/tab-state-slice';
  import { isHomeRangeClick, isHomeSelectionToggle } from './home-multi-select';

  let {
    workspace,
    pinned = false,
    selected,
    showRepository = true,
    showRepositoryOwner = true,
    onselect,
    ontoggleselect,
    onrangeselect,
    onopen,
    doubleClick,
    oncontextmenu,
    draggable = false,
    ondragstart,
    ondragend,
    suppressClick,
    class: className = '',
  }: {
    workspace: Workspace;
    pinned?: boolean;
    selected: boolean;
    showRepository?: boolean;
    showRepositoryOwner?: boolean;
    onselect: (id: string) => void;
    ontoggleselect: (id: string) => void;
    onrangeselect: (id: string) => void;
    onopen: (id: string) => void;
    /** Home's double-click opener; card clicks arm it. */
    doubleClick: HomeDoubleClickOpener;
    oncontextmenu?: (event: MouseEvent | KeyboardEvent, workspace: Workspace) => void;
    draggable?: boolean;
    ondragstart?: (event: DragEvent) => void;
    ondragend?: () => void;
    /** A click that ends a Board drag or a Lineage pan is swallowed; pointer down and Enter re-arm it. */
    suppressClick?: { active: boolean };
    class?: string;
  } = $props();

  const openInBackground = (id: string) => store.dispatch(restoreWorkspaceTab(id));
  const displayTitle = $derived(
    workspace.title.trim() ? workspace.title : m.workspace_links_untitled_label(),
  );
  const repositoryLabel = $derived(
    [showRepositoryOwner ? workspace.repositoryOwner : undefined, workspace.repositoryName]
      .filter(Boolean)
      .join('/') || workspace.repositoryPath,
  );
  const lifecycleFooter = $derived<'purged' | 'archived' | null>(
    workspace.status === WorkspaceStatusEnum.Retired
      ? 'purged'
      : workspace.status === WorkspaceStatusEnum.Archived
        ? 'archived'
        : null,
  );
  const hasStateBadge = $derived(workspaceHomeView(workspace)?.marker != null);
  // eslint-disable-next-line intent/no-uppercase -- tucked archived/purged card footer uses small uppercase lettering
  const lifecycleFooterClass = 'home-card-lifecycle-footer uppercase';
  const ariaDescribedBy = $derived(
    [
      pinned ? `home-board-pinned-${workspace.id}` : null,
      lifecycleFooter ? `home-card-lifecycle-${workspace.id}` : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined,
  );
  const compactBadgeClass =
    'min-w-0 max-w-full shrink-[2] [&>span:not([data-slot])]:min-w-0 [&>span:not([data-slot])]:truncate [&>span:not([data-slot])]:[text-box:normal]';
</script>

{#snippet cardBody()}
  <span class="flex shrink-0 items-start justify-between gap-3">
    <WorkspaceMicroKeySlot workspaceId={workspace.id} />
    <Tooltip.Provider
      ><Tooltip.Root
        ><Tooltip.Trigger
          >{#snippet child({ props: homeTooltipProps })}<span
              {...homeTooltipProps}
              class="min-w-0 flex-1 line-clamp-2 [overflow-wrap:anywhere] font-medium"
            >
              <span data-home-workspace-title>{displayTitle}</span>
            </span>{/snippet}</Tooltip.Trigger
        ><Tooltip.Content>{displayTitle}</Tooltip.Content></Tooltip.Root
      ></Tooltip.Provider
    >
    <span class="mt-0.5 flex shrink-0 items-center gap-2">
      {#if pinned}
        <span
          class="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
          data-home-workspace-pin
          aria-hidden="true"
        >
          <Fa icon={faThumbtack} class="size-3" />
        </span>
        <span id="home-board-pinned-{workspace.id}" class="sr-only">
          {m.layout_activeCard_pinned_header()}
        </span>
      {/if}
      <HomeWorkspaceStatus {workspace} />
    </span>
  </span>
  {#if workspace.statusMessage}
    <span
      class="home-workspace-summary mt-2 shrink-0 line-clamp-2 [overflow-wrap:anywhere] type-caption text-muted-foreground"
    >
      {workspace.statusMessage}
    </span>
  {/if}
  <span
    class="mt-3 flex min-w-0 shrink-0 flex-nowrap items-center gap-2 @max-[12rem]:gap-1.5 whitespace-nowrap type-caption text-muted-foreground {hasStateBadge
      ? '@max-[15rem]:flex-wrap @max-[15rem]:gap-y-1.5'
      : ''}"
    data-home-card-footer
  >
    {#if showRepository && repositoryLabel}
      <Tooltip.Provider
        ><Tooltip.Root
          ><Tooltip.Trigger
            >{#snippet child({ props: homeTooltipProps })}<span
                {...homeTooltipProps}
                class="flex min-w-4 flex-1 max-w-max items-center gap-1.5 overflow-hidden"
                data-home-card-repo
              >
                {#if workspace.repositoryOwner}
                  <GitHubAvatar identity={workspace.repositoryOwner} class="shrink-0 rounded-sm" />
                {/if}
                <span class="truncate" data-home-workspace-repository>{repositoryLabel}</span>
              </span>{/snippet}</Tooltip.Trigger
          ><Tooltip.Content>{repositoryLabel}</Tooltip.Content></Tooltip.Root
        ></Tooltip.Provider
      >
    {/if}
    {#if workspace.pullRequests?.length || workspace.activePullRequest}
      <HomeWorkspacePullBadge
        {workspace}
        class={showRepository && repositoryLabel ? 'shrink max-w-[max(52%,4.5rem)]' : 'shrink'}
      />
    {/if}
    <span class="ml-auto flex min-w-0 shrink items-center gap-2">
      <WorkspaceHomeMarker {workspace} class={compactBadgeClass} />
      <span class="shrink-0" data-home-card-time>
        <HomeActivityTime {workspace} />
      </span>
    </span>
  </span>
{/snippet}

<Button
  data-home-workspace={workspace.id}
  variant="solid"
  active={selected}
  aria-pressed={selected}
  wrapContent={false}
  class="h-auto min-w-0 w-full shrink-0 flex-col items-stretch justify-start whitespace-normal rounded-xl gap-0 text-left shadow-xs {lifecycleFooter
    ? 'home-card-with-footer overflow-hidden p-0'
    : '@container p-3'} {className}"
  {draggable}
  {ondragstart}
  {ondragend}
  onpointerdown={() => {
    if (suppressClick) suppressClick.active = false;
  }}
  onmousedown={(event) => {
    if (isHomeRangeClick(event) || event.button === 1) event.preventDefault();
  }}
  onauxclick={(event) =>
    openHomeWorkspaceInBackgroundFromEvent(event, workspace.id, openInBackground)}
  onclick={(event) => {
    if (suppressClick?.active) {
      event.preventDefault();
      return;
    }
    if (openHomeWorkspaceInBackgroundFromEvent(event, workspace.id, openInBackground)) return;
    doubleClick.arm(event, workspace.id);
    if (isHomeSelectionToggle(event)) ontoggleselect(workspace.id);
    else if (isHomeRangeClick(event)) onrangeselect(workspace.id);
    else onselect(workspace.id);
  }}
  oncontextmenu={(event) => oncontextmenu?.(event, workspace)}
  onkeydown={(event) => {
    if (suppressClick && (event.key === 'Enter' || event.key === ' ')) suppressClick.active = false;
    oncontextmenu?.(event, workspace);
    if (!event.defaultPrevented) openHomeWorkspaceFromEvent(event, workspace.id, onopen);
  }}
  aria-label={displayTitle}
  aria-describedby={ariaDescribedBy}
>
  {#if lifecycleFooter}
    <span class="home-card-face @container flex min-w-0 w-full flex-col p-3" data-home-card-face>
      {@render cardBody()}
    </span>
    <Tooltip.Provider
      ><Tooltip.Root
        ><Tooltip.Trigger
          >{#snippet child({ props: homeTooltipProps })}<span
              {...homeTooltipProps}
              class={lifecycleFooterClass}
              data-home-card-lifecycle-footer={lifecycleFooter}
              data-home-workspace-purged={lifecycleFooter === 'purged' ? '' : undefined}
              data-home-workspace-archived={lifecycleFooter === 'archived' ? '' : undefined}
              ><span id="home-card-lifecycle-{workspace.id}"
                >{lifecycleFooter === 'purged'
                  ? m.home_card_archivedPurged_label()
                  : m.home_card_archived_label()}</span
              ></span
            >{/snippet}</Tooltip.Trigger
        ><Tooltip.Content
          >{lifecycleFooter === 'purged'
            ? m.workspace_purged_badge_tooltip()
            : m.workspace_archivedBanner_description()}</Tooltip.Content
        ></Tooltip.Root
      ></Tooltip.Provider
    >
  {:else}
    {@render cardBody()}
  {/if}
</Button>
