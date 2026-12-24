<script lang="ts" module>
  import { Button } from '$lib/components/ui/button';
  let chiefMountCount = 0;
  import { SvelteSet } from 'svelte/reactivity';
  import { safeLocalStorage } from '$lib/utils/safe-storage';
</script>

<script lang="ts">
  import { useDesktopView } from '$features/desktop-views/context';
  import { onDestroy, type Snippet } from 'svelte';
  const readView = useDesktopView();
  const benchWindow = $derived(readView().shell === 'bench');
  import {
    faChevronDown,
    faPlus,
    faRotateLeft,
    faTrash,
    faXmark,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { m } from '$shared/paraglide/messages.js';
  import ChatPanel from '$lib/components/chat/ChatPanel.svelte';
  import ContextUsageMenuButton from '$features/resume-cost/components/ContextUsageMenuButton.svelte';
  import AgentViewSettingsDropdown from '$features/layout/tab-types/AgentViewSettingsDropdown.svelte';
  import AssistantThreadTitle from '$lib/components/chat/AssistantThreadTitle.svelte';
  import { createAssistantThreadRename } from '$lib/components/chat/assistant-thread-rename.svelte';
  import { Select } from '$lib/components/ui/select';
  import { store as appStore } from '$store/renderer/store';
  import { setChiefActiveAgentId } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import {
    selectAllChiefThreads,
    selectChiefActiveAgentId,
    selectCurrentChiefThread,
    selectChiefThreads,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    workspaceMounted,
    workspaceUnmounted,
  } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
  import {
    deleteAgentWithUndoRequested,
    setActiveAgentId,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import {
    selectAgentCreationOutcome,
    selectAgentsLoaded,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { selectHasResolvableProvider } from '$store/renderer/slices/model/model-selectors';
  import { selectHidesAgentLifecycleActions } from '$store/renderer/slices/workspace/workspace-selectors';
  import { selectAgentMutationUi } from '$store/renderer/slices/agent-mutation-ui/agent-mutation-ui-selectors';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { CHIEF_SPECIALIST_ID } from '$shared/chief-agent-config';
  import { selectSpecialists } from '$store/renderer/slices/specialists/specialists-selectors';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import {
    CHIEF_THREAD_RESOURCE_ID,
    createChiefThreadStarter,
  } from './chief-thread-starter.svelte';
  import { resolveChiefThreadOnExpansion } from './chief-thread-selection';

  const chiefThreads$ = selectChiefThreads();
  // Archived chats stay openable read-only, so selection resolves against them too.
  const allChiefThreads$ = selectAllChiefThreads();
  const currentChiefThread$ = selectCurrentChiefThread();
  const chiefActiveAgentId$ = selectChiefActiveAgentId();
  const chiefAgentsLoaded$ = selectAgentsLoaded(CHIEF_WORKSPACE_ID);
  const threadConsumerId = crypto.randomUUID();
  const threadStarter = createChiefThreadStarter(
    threadConsumerId,
    selectAgentCreationOutcome(threadConsumerId, CHIEF_WORKSPACE_ID, CHIEF_THREAD_RESOURCE_ID),
  );
  const hasResolvableProvider$ = selectHasResolvableProvider();
  const specialists$ = selectSpecialists();
  // True while the Chief entry is a placeholder from before the daemon catalog loads.
  const chiefPromptPending = $derived(
    !!$specialists$.find((specialist) => specialist.id === CHIEF_SPECIALIST_ID)?.promptUnavailable,
  );
  // Chief threads are agents: creating / deleting one is refused (-32003) for
  // a collaborator connection, so the affordances (and the auto-start) are
  // withheld in a guest window.
  const hidesAgentLifecycleActions$ = selectHidesAgentLifecycleActions(CHIEF_WORKSPACE_ID);

  let { isActive = true, threadPicker = true }: { isActive?: boolean; threadPicker?: boolean } =
    $props();

  const CHIEF_WORKSPACE_TIMESTAMP = '2026-01-01T00:00:00.000Z';
  const chiefWorkspace: Workspace = {
    id: CHIEF_WORKSPACE_ID,
    title: m.layout_chiefCard_title(),
    branch: '',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    status: WorkspaceStatus.Active,
    createdAt: CHIEF_WORKSPACE_TIMESTAMP,
    updatedAt: CHIEF_WORKSPACE_TIMESTAMP,
    lastActivity: CHIEF_WORKSPACE_TIMESTAMP,
  };

  let selectedAgentId = $state<string | null>(null);
  const renameConsumerId = crypto.randomUUID();
  const renameOutcome$ = selectAgentMutationUi(CHIEF_WORKSPACE_ID, renameConsumerId);
  const rename = createAssistantThreadRename(
    renameConsumerId,
    renameOutcome$,
    hidesAgentLifecycleActions$,
  );
  const isCreatingThread = $derived(threadStarter.pending);
  let hasAutoStartedRef = $state(false);
  let isWorkspaceRegistered = $state(false);
  let hasActivatedChat = $state(false);
  let hadThreads = false;

  $effect(() => {
    const hasThreads = $chiefThreads$.length > 0;
    // Removing the last live thread (deleting or archiving it) returns Assistant to
    // its first-start flow, so a blank chat is ready again. Reset only on that
    // transition so a failed creation cannot retry forever.
    if (hadThreads && !hasThreads) hasAutoStartedRef = false;
    hadThreads = hasThreads;
  });

  const activeChiefThread = $derived(
    $chiefActiveAgentId$
      ? $allChiefThreads$.find((thread) => thread.agentId === $chiefActiveAgentId$)
      : null,
  );
  const defaultThread = $derived(
    activeChiefThread ??
      $chiefThreads$.find((thread) => thread.isActive) ??
      $chiefThreads$.find((thread) => thread.messageCount > 0) ??
      $chiefThreads$[0] ??
      null,
  );
  const activeThread = $derived(
    activeChiefThread ??
      $allChiefThreads$.find((thread) => thread.agentId === selectedAgentId) ??
      defaultThread,
  );
  // ChatPanel prop/key expressions re-evaluate lazily, so they must never
  // dereference a possibly-null activeThread (it can empty while mounted).
  const activeAgentId = $derived(activeThread?.agentId ?? null);
  const benchTabs = $derived(benchWindow && threadPicker);
  const owner = appStore.createSelector((state) =>
    JSON.stringify([state.connections.windowBackendId, state.principal.snapshot?.principal.id]),
  )();
  const closedKey = $derived(`bench:closed-assistant-tabs:${$owner}`);
  const closedTabs = $derived.by(() => {
    const saved = safeLocalStorage.getJSON<unknown>(closedKey);
    return new SvelteSet<string>(
      Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [],
    );
  });

  function reopenTab(id: string) {
    if (benchTabs && closedTabs.delete(id)) safeLocalStorage.setJSON(closedKey, [...closedTabs]);
  }
  const lastClosed = $derived(
    Array.from(closedTabs).findLast((id) => $chiefThreads$.some((thread) => thread.agentId === id)),
  );
  const openThreads = $derived($chiefThreads$.filter((thread) => !closedTabs.has(thread.agentId)));
  const tabClosed = $derived(benchTabs && !!activeAgentId && closedTabs.has(activeAgentId));

  function closeTab(id: string) {
    const index = openThreads.findIndex((thread) => thread.agentId === id);
    const next = openThreads[index + 1] ?? openThreads[index - 1];
    closedTabs.add(id);
    safeLocalStorage.setJSON(closedKey, [...closedTabs]);
    if (id === activeAgentId && next) handleThreadChange(next.agentId);
  }
  let contextUsageMenu = $state<Snippet>();
  const canRename = $derived(
    !!activeThread && !activeThread.retired && !$hidesAgentLifecycleActions$,
  );
  function ensureChiefWorkspaceRegistered() {
    if (isWorkspaceRegistered) return;
    appStore.dispatch(setWorkspaceEntity(chiefWorkspace));
    if (chiefMountCount === 0) {
      appStore.dispatch(workspaceMounted(CHIEF_WORKSPACE_ID));
    }
    chiefMountCount++;
    isWorkspaceRegistered = true;
  }

  $effect.pre(() => {
    ensureChiefWorkspaceRegistered();
  });

  $effect.pre(() => {
    // ChatPanel initializes its transcript on mount, even when inactive.
    // Defer that first mount until selection, then keep the draft alive on tab changes.
    if (isActive && activeAgentId) hasActivatedChat = true;
  });

  $effect(() => {
    if (activeChiefThread && selectedAgentId !== activeChiefThread.agentId) {
      selectedAgentId = activeChiefThread.agentId;
      return;
    }
    if (selectedAgentId && $allChiefThreads$.some((thread) => thread.agentId === selectedAgentId))
      return;
    selectedAgentId = defaultThread?.agentId ?? null;
    if ($chiefActiveAgentId$ && selectedAgentId !== $chiefActiveAgentId$) {
      appStore.dispatch(setChiefActiveAgentId(selectedAgentId));
      appStore.dispatch(setActiveAgentId(CHIEF_WORKSPACE_ID, selectedAgentId));
    }
  });

  $effect(() => {
    if (
      !isActive ||
      !isWorkspaceRegistered ||
      !$chiefAgentsLoaded$ ||
      isCreatingThread ||
      hasAutoStartedRef
    ) {
      return;
    }
    // Preserve an exact-message deep-link selection, including an older Chief
    // thread. Otherwise migrate to the latest current-identity thread.
    const preferred = resolveChiefThreadOnExpansion(
      $chiefThreads$,
      $chiefActiveAgentId$,
      $currentChiefThread$,
    );
    if (benchTabs && $chiefThreads$.length && !openThreads.length) {
      hasAutoStartedRef = true;
      return;
    }
    const threadToSelect =
      benchTabs && preferred && closedTabs.has(preferred.agentId) ? openThreads[0] : preferred;
    if (threadToSelect) {
      hasAutoStartedRef = true;
      const agentId = threadToSelect.agentId;
      selectedAgentId = agentId;
      appStore.dispatch(setChiefActiveAgentId(agentId));
      appStore.dispatch(setActiveAgentId(CHIEF_WORKSPACE_ID, agentId));
      return;
    }
    // No resolvable provider/model (fresh backend, providers.active unset):
    // agent.create would be rejected by the daemon, so skip silently and let
    // this effect retry once a provider is configured. Likewise for a
    // collaborator connection, whose agent.create is refused (-32003), and
    // until the daemon catalog supplies the Chief prompt.
    if (!$hasResolvableProvider$ || $hidesAgentLifecycleActions$ || chiefPromptPending) return;
    hasAutoStartedRef = true;
    void createNewThread();
  });

  onDestroy(() => {
    if (!isWorkspaceRegistered) return;
    chiefMountCount = Math.max(0, chiefMountCount - 1);
    if (chiefMountCount === 0) {
      appStore.dispatch(workspaceUnmounted(CHIEF_WORKSPACE_ID));
    }
  });

  function activateBenchThread(event: MouseEvent, id: string) {
    const button = event.currentTarget;
    const keyboard =
      event.detail === 0 && button instanceof HTMLElement && button === document.activeElement;
    const row = keyboard ? button.closest('[data-bench-threads]') : null;
    handleThreadChange(id);
    if (!row) return;
    requestAnimationFrame(() => {
      if (activeAgentId === id && row.isConnected && document.activeElement === document.body) {
        row
          .querySelector<HTMLButtonElement>('[aria-current="page"] button')
          ?.focus({ preventScroll: true });
      }
    });
  }

  function navigateThreads(node: HTMLElement) {
    $effect(() => {
      if (!activeAgentId || !isActive) return;
      const selected = node.querySelector<HTMLElement>('[aria-current="page"]');
      if (node.scrollWidth > node.clientWidth) {
        selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });

    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof HTMLButtonElement)
      )
        return;
      const buttons = Array.from(
        node.querySelectorAll<HTMLButtonElement>('button:enabled:not(.tab-close)'),
      );
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      let target: HTMLButtonElement;
      switch (event.key) {
        case 'Home':
          target = buttons[0];
          break;
        case 'End':
          target = buttons[buttons.length - 1];
          break;
        case 'ArrowLeft':
          target = buttons[(index + buttons.length - 1) % buttons.length];
          break;
        case 'ArrowRight':
          target = buttons[(index + 1) % buttons.length];
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      target.focus();
    }
    node.addEventListener('keydown', keydown);
    return { destroy: () => node.removeEventListener('keydown', keydown) };
  }

  function handleThreadChange(value: string | string[]) {
    if (typeof value === 'string') {
      reopenTab(value);
      selectedAgentId = value;
      appStore.dispatch(setChiefActiveAgentId(value));
      appStore.dispatch(setActiveAgentId(CHIEF_WORKSPACE_ID, value));
    }
  }

  function handleNewThreadClick() {
    if ($hidesAgentLifecycleActions$) return;
    void createNewThread();
  }

  function handleDeleteThread(event: MouseEvent, agentId: string, threadTitle: string) {
    event.preventDefault();
    event.stopPropagation();
    if ($hidesAgentLifecycleActions$) return;
    appStore.dispatch(deleteAgentWithUndoRequested(CHIEF_WORKSPACE_ID, agentId, threadTitle));
  }

  function createNewThread() {
    if (isCreatingThread) return;
    ensureChiefWorkspaceRegistered();
    const reusedAgentId = threadStarter.start();
    if (reusedAgentId) {
      reopenTab(reusedAgentId);
      selectedAgentId = reusedAgentId;
    }
  }
</script>

<div
  class="flex h-full min-h-0 flex-col"
  style:--chief-aurora-left="-1.5rem"
  style:--chief-aurora-right="-1.5rem"
  style:--chief-aurora-bottom="-1.25rem"
  style:--chief-aurora-radius="calc(var(--radius-large) * 1.5)"
>
  <div
    class="home-assistant-header flex shrink-0 items-center justify-between gap-1 border-b border-border px-6"
    data-chief-header-row
  >
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      {#if activeThread && canRename && !benchTabs}
        <h2
          class="min-w-0 truncate type-body font-medium"
          class:flex-1={rename.agentId === activeThread.agentId}
          title={activeThread.title}
        >
          <AssistantThreadTitle thread={activeThread} {rename} class="type-body font-medium" />
        </h2>
      {/if}
      {#if benchTabs}
        <nav
          class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none"
          aria-label={m.layout_chiefCard_threadPicker_ariaLabel()}
          use:navigateThreads
          data-bench-threads
        >
          {#each openThreads as thread (thread.agentId)}
            {@const current = thread.agentId === activeAgentId}
            <div
              class="panel-tab group relative flex max-w-56 shrink-0 items-center px-2 py-1 {current
                ? 'text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ring'
                : 'text-muted-foreground'}"
              aria-current={current ? 'page' : undefined}
            >
              {#if current && canRename}
                <AssistantThreadTitle
                  {thread}
                  {rename}
                  class="type-body min-w-0 shrink truncate font-medium"
                />
              {:else}
                <Button
                  variant="ghost"
                  size="compact"
                  class="h-auto! min-w-0 shrink cursor-pointer gap-1.5 px-0 py-0 type-body text-inherit hover:text-foreground"
                  title={thread.title}
                  onclick={(event) => activateBenchThread(event, thread.agentId)}
                >
                  {#if thread.isActive}<span class="size-1.5 shrink-0 rounded-full bg-primary"
                    ></span>{/if}
                  <span class="truncate">{thread.title}</span>
                </Button>
              {/if}
              <Button
                variant="ghost-light"
                size="icon-compact"
                iconOnly
                class="tab-close ml-1 cursor-pointer transition-opacity {current
                  ? 'opacity-60 hover:opacity-100 focus-visible:opacity-100'
                  : 'opacity-0 group-hover:opacity-60 group-focus-within:opacity-60'}"
                aria-label={m.layout_panelTabBar_closeTab_ariaLabel() + ' — ' + thread.title}
                onclick={() => closeTab(thread.agentId)}
              >
                <Fa icon={faXmark} size="xs" />
              </Button>
            </div>
          {:else}
            {#if !tabClosed}<span class="truncate">{m.layout_chiefCard_startThread_label()}</span
              >{/if}
          {/each}
        </nav>
      {/if}
      {#if benchTabs && lastClosed}
        {@const restoreId = lastClosed}
        <Button
          variant="ghost"
          size="compact"
          class="shrink-0 text-muted-foreground"
          aria-label={m.layout_panelEmptyState_reopenClosed_label()}
          title={m.layout_panelEmptyState_reopenClosed_label()}
          onclick={() => handleThreadChange(restoreId)}
        >
          <Fa icon={faRotateLeft} size="xs" />
          {#if tabClosed}{m.layout_panelEmptyState_reopenClosed_label()}{/if}
        </Button>
      {:else if threadPicker && !benchTabs}
        <Select.Root value={activeAgentId ?? ''} onchange={handleThreadChange}>
          <Select.Trigger
            variant="ghost"
            aria-label={m.layout_chiefCard_threadPicker_ariaLabel()}
            class="h-7! max-w-full min-w-0 justify-start gap-1.5 px-1.5! text-foreground hover:bg-muted/50"
          >
            {#if !canRename}
              <span class="type-body min-w-0 flex-1 truncate text-left font-medium">
                {activeThread?.title ?? m.layout_chiefCard_startThread_label()}
              </span>
            {/if}
            <Fa icon={faChevronDown} class="shrink-0 text-muted-foreground" />
          </Select.Trigger>
          <Select.Content portal class="min-w-48 max-w-[calc(100vw-32px)] sm:max-w-80">
            {#each $chiefThreads$ as thread (thread.agentId)}
              <Select.Item value={thread.agentId} label={thread.title}>
                <span class="flex min-w-0 items-center gap-1.5">
                  {#if thread.isActive}
                    <span
                      class="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                      aria-label={m.layout_chiefCard_activeThread_ariaLabel()}
                    ></span>
                  {/if}
                  <span class="truncate">{thread.title}</span>
                </span>
              </Select.Item>
            {:else}
              <div role="status" class="type-caption px-3 py-4 text-center text-subtle">
                {m.layout_chiefCard_noThreads_label()}
              </div>
            {/each}
          </Select.Content>
        </Select.Root>
      {:else if !threadPicker && !canRename}
        <h2 class="min-w-0 truncate type-body font-medium" title={activeThread?.title}>
          {activeThread?.title ?? m.layout_chiefCard_startThread_label()}
        </h2>
      {/if}
    </div>
    {#if contextUsageMenu && !tabClosed}
      <ContextUsageMenuButton content={contextUsageMenu} />
    {/if}
    {#if activeAgentId && !tabClosed && !activeThread?.retired && !$hidesAgentLifecycleActions$}
      <AgentViewSettingsDropdown
        workspaceId={CHIEF_WORKSPACE_ID}
        agentId={activeAgentId}
        hideWhenEmpty
      />
    {/if}
    {#if !benchTabs && activeThread && !$hidesAgentLifecycleActions$}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.layout_chiefCard_deleteThread_ariaLabel({ title: activeThread.title })}
        title={m.layout_chiefCard_deleteThread_tooltip()}
        onclick={(event) => {
          if (activeThread) handleDeleteThread(event, activeThread.agentId, activeThread.title);
        }}
      >
        <Fa icon={faTrash} size="xs" />
      </Button>
    {/if}
    {#if threadPicker && !$hidesAgentLifecycleActions$}
      <div class="flex w-6 shrink-0 items-center">
        <Button
          variant="ghost"
          size="icon-compact"
          class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          onclick={handleNewThreadClick}
          disabled={isCreatingThread}
          aria-label={m.layout_chiefCard_newThread_tooltip()}
          title={m.layout_chiefCard_newThread_tooltip()}
        >
          {#if isCreatingThread}
            <IntentMarkLoader size={12} />
          {:else}
            <Fa icon={faPlus} size="xs" />
          {/if}
        </Button>
      </div>
    {/if}
  </div>

  {#if rename.error && rename.agentId === activeThread?.agentId}
    <p role="alert" class="type-caption shrink-0 px-6 py-2 text-danger">{rename.error}</p>
  {/if}

  <div class="min-h-0 flex-1 overflow-clip px-6 pt-4 pb-5 [overflow-clip-margin:0.5rem]">
    <section class="flex h-full min-h-0 flex-col">
      {#if hasActivatedChat && activeAgentId && !tabClosed}
        {#key activeAgentId}
          <div class="min-h-0 flex-1">
            <ChatPanel
              workspace={chiefWorkspace}
              agentId={activeAgentId}
              agentName={m.layout_chiefCard_title()}
              {isActive}
              autoFocus={false}
              onContextUsageMenuChange={(menu) => (contextUsageMenu = menu)}
            />
          </div>
        {/key}
      {/if}
    </section>
  </div>
</div>
