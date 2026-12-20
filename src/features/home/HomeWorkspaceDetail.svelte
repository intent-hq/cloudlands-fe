<script lang="ts">
  import { classifyAgentScope } from '$shared/utils/agent-scope';
  import * as Tabs from '$lib/components/ui/tabs';
  import { observeOverflow } from '$lib/actions/observe-overflow';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { onMount, untrack, type Snippet } from 'svelte';
  import HomeWorkspaceChat from './HomeWorkspaceChat.svelte';
  import ContextUsageMenuButton from '$features/resume-cost/components/ContextUsageMenuButton.svelte';
  import GitHubAvatar from '$lib/components/ui/GitHubAvatar.svelte';
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { selectWorkspaceDetailHydrated } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectAllWorkspaceAgents,
    selectAgentsReadRevision,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { setActiveAgentId } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { selectHomePreviewAgentId } from './home-workspaces-selectors';
  import { setHomePreviewAgent } from './home-workspaces-slice';
  import {
    createHomePreviewDefault,
    homePreviewEligibleAgents,
    resolveHomePreviewAgent,
  } from './home-preview-agent';
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { Button } from '$lib/components/ui/button';
  import { Select } from '$lib/components/ui/select';
  import Fa from 'svelte-fa';
  import {
    faXmark,
    faChevronDown,
    faFolder,
    faArrowRight,
  } from '@fortawesome/free-solid-svg-icons';
  import { store } from '$store/renderer/store';
  import { ensureWorkspaceDetail } from '$features/workspace/workspace-detail-hydration';
  import { m } from '$shared/paraglide/messages.js';
  import type { Workspace } from '$shared/types';

  let {
    workspace,
    onclose,
    onOpenConversation,
    preview = false,
    showBackToList = true,
  }: {
    workspace: Workspace;
    onclose: () => void;
    onOpenConversation?: (workspaceId: string, agentId?: string) => void;
    preview?: boolean;
    showBackToList?: boolean;
  } = $props();
  const displayTitle = $derived(
    workspace.title.trim() ? workspace.title : m.workspace_links_untitled_label(),
  );
  let titleOverflow = $state(false);
  let titleTooltipOpen = $state(false);
  function updateTitleOverflow(value: boolean) {
    titleOverflow = value;
    if (!value) titleTooltipOpen = false;
  }
  // Home keys this panel by workspace ID, matching the chat's subscription lifetime.
  const workspaceId = untrack(() => workspace.id);
  const agents$ = selectAllWorkspaceAgents(workspaceId);
  const readRevision$ = selectAgentsReadRevision(workspaceId);
  // The chat refreshes the agent list on mount; a read that lands after opening proves
  // the activity data is current.
  const openedAtRevision = untrack(() => $readRevision$);
  const pickedId$ = selectHomePreviewAgentId(workspaceId);
  const agents = $derived(homePreviewEligibleAgents($agents$));
  const directAgents = $derived(agents.filter((agent) => classifyAgentScope(agent) === 'topLevel'));
  // The preview opens on the most recently active top-level agent and keeps it while
  // open; an agent the user picks here wins.
  const resolveDefaultAgent = createHomePreviewDefault();
  const defaultAgent = $derived(resolveDefaultAgent(agents, $readRevision$ > openedAtRevision));
  const activeAgent = $derived(resolveHomePreviewAgent(agents, $pickedId$, defaultAgent));
  let contextUsageMenu = $state<Snippet>();
  function pickAgent(agentId: string) {
    store.dispatch(setHomePreviewAgent(workspaceId, agentId));
    store.dispatch(setActiveAgentId(workspaceId, agentId));
  }
  const repositoryLabel = $derived(
    [workspace.repositoryOwner, workspace.repositoryName].filter(Boolean).join('/') ||
      workspace.repositoryPath,
  );
  let detailFailed = $state(false);
  async function loadDetail() {
    detailFailed = false;
    try {
      await ensureWorkspaceDetail(workspace.id);
      detailFailed = !selectWorkspaceDetailHydrated.select(store.state, workspace.id);
    } catch {
      detailFailed = true;
    }
  }
  onMount(() => {
    if (!preview) void loadDetail();
  });
  function openWorkspace() {
    if (onOpenConversation) return onOpenConversation(workspace.id, activeAgent?.id);
    void openAndShowWorkspace(workspace.id);
  }
</script>

<section
  class="flex h-full min-h-0 min-w-0 flex-col"
  aria-label={m.home_workspace_details()}
  data-home-detail
>
  <header class="shrink-0 border-b border-border px-4 py-2">
    <div class="flex min-w-0 items-center gap-3">
      <h2 class="-ml-2 min-w-0 flex-1">
        <Tooltip.Provider>
          <Tooltip.Root
            disabled={!titleOverflow}
            bind:open={
              () => titleTooltipOpen, (value) => (titleTooltipOpen = value && titleOverflow)
            }
          >
            <Tooltip.Trigger>
              {#snippet child({ props: titleTooltipProps })}
                <Button
                  {...titleTooltipProps}
                  variant="ghost"
                  class="type-title h-auto min-w-0 max-w-full shrink gap-2 justify-start whitespace-normal px-2 py-1 text-left font-medium leading-snug"
                  wrapContent={false}
                  aria-label={m.home_open_workspace()}
                  onclick={openWorkspace}
                >
                  <span
                    class="min-w-0 line-clamp-2 [overflow-wrap:anywhere]"
                    use:observeOverflow={updateTitleOverflow}>{displayTitle}</span
                  >
                  <Fa icon={faArrowRight} class="shrink-0 text-muted-foreground" size="sm" />
                </Button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content>{displayTitle}</Tooltip.Content>
          </Tooltip.Root>
        </Tooltip.Provider>
      </h2>
      {#if showBackToList}
        <div class="shrink-0">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.home_close_preview()}
            tooltip={m.home_close_preview()}
            onclick={onclose}><Fa icon={faXmark} /></Button
          >
        </div>
      {/if}
    </div>
    {#if repositoryLabel}
      <Tooltip.Provider
        ><Tooltip.Root
          ><Tooltip.Trigger
            >{#snippet child({ props: homeTooltipProps })}<div
                {...homeTooltipProps}
                class="mb-1 flex min-w-0 max-w-[min(100%,16rem)] items-center gap-1.5 type-caption text-muted-foreground"
                data-home-detail-repository
                aria-label={repositoryLabel}
              >
                {#if workspace.repositoryOwner}
                  <GitHubAvatar
                    identity={workspace.repositoryOwner}
                    size={16}
                    class="shrink-0 rounded-sm"
                  />
                {:else}
                  <Fa icon={faFolder} />
                {/if}
                <span class="home-detail-repository-name truncate">{repositoryLabel}</span>
              </div>{/snippet}</Tooltip.Trigger
          ><Tooltip.Content>{repositoryLabel}</Tooltip.Content></Tooltip.Root
        ></Tooltip.Provider
      >
    {/if}
    {#if workspace.statusMessage}
      <Tooltip.Provider
        ><Tooltip.Root
          ><Tooltip.Trigger
            >{#snippet child({ props: homeTooltipProps })}<p
                {...homeTooltipProps}
                class="type-caption line-clamp-2 break-words leading-snug text-muted-foreground"
              >
                {workspace.statusMessage}
              </p>{/snippet}</Tooltip.Trigger
          ><Tooltip.Content>{workspace.statusMessage}</Tooltip.Content></Tooltip.Root
        ></Tooltip.Provider
      >
    {/if}
  </header>
  {#if agents.length}
    <div
      class="flex min-w-0 shrink-0 items-center justify-between gap-2 px-1 py-2"
      data-home-agent-switcher
    >
      {#if onOpenConversation}
        {#if activeAgent && classifyAgentScope(activeAgent) !== 'topLevel'}
          <span class="min-w-0 truncate" title={activeAgent.name}>{activeAgent.name}</span>
        {/if}
        {#if directAgents.length}
          <Tabs.Root
            class="min-w-0 overflow-x-auto"
            variant="subtle"
            activationMode="manual"
            value={activeAgent?.id ?? ''}
            onValueChange={pickAgent}
          >
            <Tabs.List aria-label={m.home_agents()} class="w-max">
              {#each directAgents as agent (agent.id)}
                <Tabs.Trigger value={agent.id}>
                  <span
                    class="max-w-48 truncate"
                    class:font-semibold={agent.hasUnread}
                    title={agent.name}>{agent.name}</span
                  >
                </Tabs.Trigger>
              {/each}
            </Tabs.List>
          </Tabs.Root>
        {/if}
      {:else}
        <Select.Root
          value={activeAgent?.id ?? ''}
          onchange={(value) => {
            const agent = agents.find((candidate) => candidate.id === value);
            if (agent) pickAgent(agent.id);
          }}
        >
          <Select.Trigger
            variant="ghost"
            class="h-8 w-fit min-w-0 max-w-full shrink justify-start"
            aria-label={m.home_agents()}
          >
            {#if activeAgent}
              <AgentAvatar
                agentId={activeAgent.id}
                specialist={activeAgent.metadata?.specialist ??
                  activeAgent.agentMetadata?.specialist}
                variant="emphasized"
              />
            {/if}
            <span class="min-w-0 truncate text-left">{activeAgent?.name}</span>
            <Fa icon={faChevronDown} class="shrink-0 text-muted-foreground" />
          </Select.Trigger>
          <Select.Content portal>
            {#each agents as agent (agent.id)}
              <Select.Item value={agent.id} label={agent.name}>
                <span class="flex min-w-0 items-center gap-2">
                  <AgentAvatar
                    agentId={agent.id}
                    specialist={agent.metadata?.specialist ?? agent.agentMetadata?.specialist}
                    variant="emphasized"
                  />
                  <span class="truncate">{agent.name}</span>
                </span>
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {/if}
      {#if contextUsageMenu}
        <ContextUsageMenuButton content={contextUsageMenu} />
      {/if}
    </div>
  {/if}
  {#if detailFailed}
    <div class="flex items-center gap-2 px-4 py-2 type-caption text-muted-foreground" role="status">
      <p>{m.home_detail_unavailable()}</p>
      <Button variant="outline" size="sm" onclick={loadDetail}>{m.home_retry()}</Button>
    </div>
  {/if}
  <div class="min-h-0 min-w-0 flex-1">
    {#key workspace.id}
      <HomeWorkspaceChat
        {workspace}
        {preview}
        agent={activeAgent}
        onContextUsageMenuChange={(menu) => (contextUsageMenu = menu)}
      />
    {/key}
  </div>
</section>
