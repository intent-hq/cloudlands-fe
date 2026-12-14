<script lang="ts">
  import { tick } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { benchMarkReadRequested } from '$store/renderer/slices/connections/connections-slice';
  import Fa from 'svelte-fa';
  import {
    faArrowUpRightFromSquare,
    faBellSlash,
    faCheck,
    faCircleCheck,
    faCircleExclamation,
    faCircleQuestion,
    faClock,
    faCommentDots,
    faEnvelope,
    faRotateLeft,
    faShieldHalved,
  } from '@fortawesome/free-solid-svg-icons';
  import { notify } from '$lib/components/patterns/notify';
  import { Button } from '$lib/components/ui/button';
  import { formatCompactRelativeTime, formatTime } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import HomeWorkspaceDetail from '$features/home/HomeWorkspaceDetail.svelte';
  import { setHomePreviewAgent } from '$features/home/home-workspaces-slice';
  import { selectHomePersistenceScope } from '$features/home/home-workspaces-selectors';
  import { changeInboxTriage } from './bench-inbox-triage';
  import {
    selectBenchInbox,
    type BenchInboxEvent,
    type BenchInboxKind,
    type BenchRemoteInboxItem,
  } from './bench-inbox';
  import type { RemoteRow } from './bench-remote';
  import type { Workspace } from '$shared/types';

  type LocalInboxRow = BenchInboxEvent & { workspace: Workspace };
  type InboxFilter = 'all' | 'needs_me' | 'unread';

  let {
    later = false,
    remoteItems,
    markRemoteRead,
    onMute,
    openRemote,
    onOpenConversation,
  }: {
    later?: boolean;
    remoteItems: BenchRemoteInboxItem[];
    markRemoteRead: (connection: string, workspaceId: string) => void;
    onMute: (workspaceId: string, connection?: string) => void;
    openRemote: (row: RemoteRow) => void;
    onOpenConversation: (workspaceId: string, agentId?: string) => void;
  } = $props();

  const inbox = selectBenchInbox();
  const scope = selectHomePersistenceScope();
  let selection = $state.raw<{ id: string; unreadWorkspaceId?: string; owner: string | null } | null>(null);
  const selectedId = $derived(selection?.id);
  let filter = $state<InboxFilter>('all');
  let trigger: HTMLElement | undefined;
  let preview = $state<HTMLDivElement>();
  let listPane = $state<HTMLDivElement>();

  const marking = new SvelteSet<string>();

  async function markRead(item: LocalInboxRow | RemoteRow, key: string) {
    if (marking.has(key)) return;
    const owner = $scope;
    marking.add(key);
    try {
      const target = 'connection' in item
        ? { connection: item.connection, workspaceId: item.id }
        : { workspaceId: item.workspace.id, agentId: item.agentId, messageId: item.messageId };
      const saved = await store.dispatch(benchMarkReadRequested(target));
      if (!saved) throw new Error('Mark read failed');
      if (owner === $scope && 'connection' in item) markRemoteRead(item.connection, item.id);
    } catch {
      notify.error(m.workspace_client_updateFailed_error());
    } finally {
      marking.delete(key);
    }
  }

  function triage(id: string, until: number | null) {
    if (!$scope) return;
    if (selectedId === id) selection = null;
    const undo = changeInboxTriage($scope, id, until);
    notify.undoable(m.bench_inbox_changed(), {
      undoLabel: m.bench_section_undo(),
      onUndo: () => undo(selectHomePersistenceScope.select(store.state)),
    });
  }

  async function closePreview() {
    selection = null;
    await tick();
    trigger?.focus();
  }

  async function selectLocal(item: LocalInboxRow, source?: EventTarget | null) {
    trigger = source instanceof HTMLElement ? source : undefined;
    if (item.agentId) store.dispatch(setHomePreviewAgent(item.workspace.id, item.agentId));
    selection = {
      id: item.id,
      unreadWorkspaceId: item.kind === 'unread' ? item.workspace.id : undefined,
      owner: $scope,
    };
    await tick();
    if (!trigger?.getClientRects().length) preview?.querySelector('button')?.focus();
  }

  function isNeedsMe(kind: BenchInboxKind): boolean {
    return (
      kind === 'approval' ||
      kind === 'question' ||
      kind === 'discussion' ||
      kind === 'blocker' ||
      kind === 'failed'
    );
  }

  function kindIcon(kind: BenchInboxKind) {
    switch (kind) {
      case 'approval':
        return faShieldHalved;
      case 'failed':
      case 'blocker':
        return faCircleExclamation;
      case 'question':
        return faCircleQuestion;
      case 'discussion':
        return faCommentDots;
      case 'unread':
        return faEnvelope;
      default:
        return faCircleCheck;
    }
  }

  function kindTone(kind: BenchInboxKind): string {
    switch (kind) {
      case 'approval':
      case 'question':
      case 'discussion':
        return 'text-warning-ink';
      case 'failed':
      case 'blocker':
        return 'text-danger';
      case 'unread':
        return 'text-primary';
      default:
        return 'text-muted-foreground';
    }
  }

  function kindLabel(kind: BenchInboxKind): string {
    switch (kind) {
      case 'approval':
        return m.bench_inbox_approval();
      case 'failed':
        return m.bench_inbox_failed();
      case 'blocker':
        return m.home_filter_blocked();
      case 'question':
        return m.home_filter_attention();
      case 'discussion':
        return m.home_attention_reply();
      default:
        return m.bench_inbox_update();
    }
  }

  function rowSubject(item: LocalInboxRow): string {
    if (item.kind === 'approval') {
      return item.subject || item.reason || m.bench_inbox_approval();
    }
    if (item.kind === 'failed') {
      const detail = item.subject || item.reason;
      return detail ? `${m.bench_inbox_failed()}: ${detail}` : m.bench_inbox_failed();
    }
    if (item.kind === 'unread' && item.snippet) return item.snippet;
    if (item.subject) return item.subject;
    if (item.reason && item.reason !== item.agentName) return item.reason;
    if (item.kind === 'question') return m.home_attention_question();
    if (item.kind === 'discussion') return m.home_attention_discussion();
    if (item.kind === 'blocker') return m.home_attention_blocker();
    if (item.kind === 'unread') return m.home_filter_unread();
    return m.bench_inbox_update();
  }

  function remoteSubject(item: BenchRemoteInboxItem): string {
    if (item.kind === 'failed') return m.home_status_failed();
    if (item.kind === 'blocker') return m.home_status_blocked();
    if (item.kind === 'question') return m.home_attention_title();
    if (item.kind === 'unread') return item.row.preview || m.home_filter_unread();
    if (item.row.status.displayStatus === 'pr_ready') return m.home_status_pull_request();
    if (item.row.status.displayStatus === 'complete') return m.home_status_complete();
    return m.bench_inbox_update();
  }

  const allLocal = $derived(
    $inbox
      .flatMap<LocalInboxRow>((item) =>
        item.events.map((event) => ({ ...event, workspace: item.workspace })),
      )
      .filter((event) => event.snoozed === later)
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0)),
  );

  const visibleRemote = $derived(later ? [] : remoteItems);

  const counts = $derived({
    all: allLocal.length + visibleRemote.length,
    needs_me:
      allLocal.filter((e) => isNeedsMe(e.kind)).length +
      visibleRemote.filter((e) => isNeedsMe(e.kind)).length,
    unread:
      allLocal.filter((e) => e.kind === 'unread').length +
      visibleRemote.filter((e) => e.kind === 'unread').length,
  });

  function matchesFilter(kind: BenchInboxKind): boolean {
    if (later || filter === 'all') return true;
    if (filter === 'needs_me') return isNeedsMe(kind);
    return kind === 'unread';
  }

  const filteredLocal = $derived(allLocal.filter((event) => matchesFilter(event.kind)));
  const filteredRemote = $derived(visibleRemote.filter((item) => matchesFilter(item.kind)));

  const selected = $derived(allLocal.find((item) => item.id === selectedId));
  // Viewing a reply clears its unread event while the conversation is still open.
  const previewWorkspace = $derived(
    selection && selection.owner === $scope
      ? selected?.workspace ??
        $inbox.find((item) => item.workspace.id === selection?.unreadWorkspaceId)?.workspace
      : undefined,
  );
  $effect(() => {
    if (selection && !previewWorkspace) selection = null;
  });

  const sections = $derived.by(() => {
    if (later) {
      return [{ id: 'later', label: m.bench_later(), local: filteredLocal, remote: [] as BenchRemoteInboxItem[] }];
    }
    if (filter === 'needs_me') {
      return [
        {
          id: 'needs_me',
          label: m.bench_needsMe(),
          local: filteredLocal,
          remote: filteredRemote,
        },
      ];
    }
    if (filter === 'unread') {
      return [
        {
          id: 'unread',
          label: m.home_filter_unread(),
          local: filteredLocal,
          remote: filteredRemote,
        },
      ];
    }
    const groups = [
      {
        id: 'needs_me',
        label: m.bench_needsMe(),
        local: filteredLocal.filter((e) => isNeedsMe(e.kind)),
        remote: filteredRemote.filter((e) => isNeedsMe(e.kind)),
      },
      {
        id: 'unread',
        label: m.home_filter_unread(),
        local: filteredLocal.filter((e) => e.kind === 'unread'),
        remote: filteredRemote.filter((e) => e.kind === 'unread'),
      },
      {
        id: 'updates',
        label: m.bench_updates(),
        local: filteredLocal.filter((e) => e.kind === 'update'),
        remote: filteredRemote.filter((e) => e.kind === 'update'),
      },
    ];
    const populated = groups.filter((group) => group.local.length > 0 || group.remote.length > 0);
    return populated.length > 0 ? populated : [groups[0]];
  });

  const orderedLocal = $derived(sections.flatMap((section) => section.local));

  function handleListKeydown(event: KeyboardEvent) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    ) {
      return;
    }
    if (event.key === 'Escape' && previewWorkspace) {
      event.preventDefault();
      void closePreview();
      return;
    }
    if (!orderedLocal.length) return;
    const currentIndex = selectedId ? orderedLocal.findIndex((item) => item.id === selectedId) : -1;
    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = orderedLocal[Math.min(orderedLocal.length - 1, currentIndex + 1)];
      if (next) void selectLocal(next);
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = orderedLocal[Math.max(0, currentIndex === -1 ? 0 : currentIndex - 1)];
      if (next) void selectLocal(next);
    } else if (event.key === 'e' && selected && selected.kind !== 'approval' && !later) {
      event.preventDefault();
      triage(selected.id, 0);
    } else if (event.key === 'h' && selected) {
      event.preventDefault();
      triage(selected.id, later ? null : Date.now() + 3_600_000);
    }
  }
</script>

{#snippet muteButton(workspaceId: string, connection?: string)}
  <Button
    variant="ghost"
    size="icon-compact"
    class="shrink-0 self-center text-muted-foreground"
    disabled={!$scope}
    aria-label={m.bench_mute()}
    title={m.bench_mute()}
    onclick={() => onMute(workspaceId, connection)}
  >
    <Fa icon={faBellSlash} size="xs" />
  </Button>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  class="flex h-full min-h-0 min-w-0 flex-1 bg-background"
  aria-label={later ? m.bench_later() : m.bench_inbox()}
  data-bench-inbox
  onkeydown={handleListKeydown}
>
  <div
    bind:this={listPane}
    class="flex min-h-0 min-w-0 flex-col border-border {previewWorkspace
      ? 'w-96 shrink-0 border-r'
      : 'flex-1'}"
    class:previewing={!!previewWorkspace}
  >
    <header class="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2.5">
      <div class="flex items-center gap-2">
        <h1 class="type-body font-semibold text-foreground">
          {later ? m.bench_later() : m.bench_inbox()}
        </h1>
        {#if counts.all > 0}
          <span class="type-caption rounded-full bg-muted px-2 py-0.5 tabular-nums text-muted-foreground">
            {counts.all}
          </span>
        {/if}
      </div>
      {#if !later}
        <div class="flex items-center gap-1" role="tablist" aria-label={m.bench_inbox()}>
          {#each [
            { id: 'all' as const, label: m.home_integrations_all(), count: counts.all },
            { id: 'needs_me' as const, label: m.bench_needsMe(), count: counts.needs_me },
            { id: 'unread' as const, label: m.home_filter_unread(), count: counts.unread },
          ] as tab (tab.id)}
            <Button
              variant={filter === tab.id ? 'secondary' : 'ghost'}
              size="sm"
              role="tab"
              aria-selected={filter === tab.id}
              class="h-7 gap-1.5 px-2.5 text-xs"
              onclick={() => (filter = tab.id)}
            >
              <span>{tab.label}</span>
              {#if tab.count > 0}
                <span class="tabular-nums text-muted-foreground">{tab.count}</span>
              {/if}
            </Button>
          {/each}
        </div>
      {/if}
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto">
      {#each sections as section (section.id)}
        <div class="border-b border-border/60 last:border-b-0">
          <div class="sticky top-0 z-10 flex items-center justify-between bg-background/95 px-4 py-1.5 backdrop-blur-xs">
            <h2 class="type-caption font-medium tracking-wide text-muted-foreground uppercase">
              {section.label}
            </h2>
            {#if section.local.length + section.remote.length > 0}
              <span class="type-caption tabular-nums text-muted-foreground">
                {section.local.length + section.remote.length}
              </span>
            {/if}
          </div>

          <div class="divide-y divide-border/50">
            {#each section.remote as item (JSON.stringify([item.row.connection, item.row.id]))}
              {@const key = JSON.stringify([item.row.connection, item.row.id])}
              <div class="group relative flex items-stretch hover:bg-muted/40">
                <Button
                  variant="ghost"
                  class="h-auto min-w-0 flex-1 items-start justify-start gap-3 rounded-none px-4 py-3 text-left font-normal hover:bg-transparent"
                  onclick={() => openRemote(item.row)}
                >
                  <span class="mt-1 shrink-0 {kindTone(item.kind)}">
                    <Fa icon={kindIcon(item.kind)} size="xs" />
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="flex min-w-0 items-baseline gap-2">
                      <span class="truncate text-foreground" class:font-semibold={item.row.waiting}>
                        {item.row.title}
                      </span>
                      <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {item.row.host}
                      </span>
                      {#if item.timestamp}
                        <span class="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                          {formatCompactRelativeTime(item.timestamp)}
                        </span>
                      {/if}
                    </span>
                    <span class="line-clamp-2 whitespace-normal break-words text-sm text-foreground/90">
                      {remoteSubject(item)}
                    </span>
                    {#if item.row.repository || item.row.label}
                      <span class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        {#if item.row.label}
                          <span class="truncate">{item.row.label}</span>
                        {/if}
                        {#if item.row.repository}
                          <span class="truncate">{item.row.repository}</span>
                        {/if}
                      </span>
                    {/if}
                  </span>
                </Button>
                {#if item.kind === 'unread'}
                  {@render muteButton(item.row.id, item.row.connection)}
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    class="mr-2 shrink-0 self-center text-muted-foreground"
                    aria-label={m.bench_mark_workspace_read()}
                    title={m.bench_mark_workspace_read()}
                    disabled={marking.has(key)}
                    onclick={() => void markRead(item.row, key)}
                  >
                    <Fa icon={faCheck} size="xs" />
                  </Button>
                {/if}
              </div>
            {/each}

            {#each section.local as item (item.id)}
              {@const isSelected = selectedId === item.id}
              <div
                class="group relative flex items-stretch transition-colors {isSelected
                  ? 'bg-accent/70'
                  : 'hover:bg-muted/40'}"
                data-bench-inbox-row={item.id}
              >
                <Button
                  variant="ghost"
                  class="h-auto min-w-0 flex-1 items-start justify-start gap-3 rounded-none px-4 py-3 text-left font-normal hover:bg-transparent"
                  aria-current={isSelected ? 'true' : undefined}
                  onclick={(event) => void selectLocal(item, event.currentTarget)}
                >
                  <span class="mt-1 shrink-0 {kindTone(item.kind)}">
                    <Fa icon={kindIcon(item.kind)} size="xs" />
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="flex min-w-0 items-baseline gap-1.5">
                      <span class="truncate text-foreground" class:font-semibold={item.unread && !isSelected}>
                        {item.workspace.title}
                      </span>
                      {#if item.agentName}
                        <span class="truncate text-xs text-muted-foreground">
                          · {item.agentName}
                        </span>
                      {/if}
                      {#if item.timestamp}
                        <span
                          class="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground group-hover:opacity-0 group-focus-within:opacity-0"
                        >
                          {later && item.snoozedUntil
                            ? formatTime(item.snoozedUntil)
                            : formatCompactRelativeTime(item.timestamp)}
                        </span>
                      {/if}
                    </span>
                    <span class="flex min-w-0 items-baseline gap-1.5 text-sm">
                      {#if item.kind !== 'unread'}
                        <span class="shrink-0 text-xs font-medium {kindTone(item.kind)}">
                          {kindLabel(item.kind)}
                        </span>
                      {/if}
                      <span class="line-clamp-2 min-w-0 whitespace-normal break-words text-foreground/90">{rowSubject(item)}</span>
                    </span>
                    {#if item.snippet && item.snippet !== rowSubject(item)}
                      <span class="line-clamp-1 text-xs text-muted-foreground">
                        {item.snippet}
                      </span>
                    {/if}
                    {#if item.label || item.repository}
                      <span class="mt-0.5 flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                        {#if item.label}
                          <span class="truncate rounded bg-muted/80 px-1.5 py-0.5">{item.label}</span>
                        {/if}
                        {#if item.repository}
                          <span class="truncate">{item.repository}</span>
                        {/if}
                      </span>
                    {/if}
                  </span>
                </Button>

                <div
                  class="flex shrink-0 items-center gap-0.5 pr-2 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                  class:opacity-0={item.kind !== 'unread'}
                >
                  {#if item.kind === 'unread'}
                    {@const label = item.messageId ? m.workspace_card_markAsRead_label() : m.bench_mark_workspace_read()}
                    {@render muteButton(item.workspace.id)}
                    <Button
                      variant="ghost"
                      size="icon-compact"
                      disabled={marking.has(item.id)}
                      aria-label={label}
                      title={label}
                      onclick={() => void markRead(item, item.id)}
                    >
                      <Fa icon={faCheck} size="xs" />
                    </Button>
                  {:else if item.kind !== 'approval' && !later}
                    <Button
                      variant="ghost"
                      size="icon-compact"
                      disabled={!$scope}
                      aria-label={m.bench_inbox_done()}
                      title={m.bench_inbox_done()}
                      onclick={() => triage(item.id, 0)}
                    >
                      <Fa icon={faCheck} size="xs" />
                    </Button>
                  {/if}
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    disabled={!$scope}
                    aria-label={later ? m.bench_inbox_resume() : m.bench_inbox_snooze()}
                    title={later ? m.bench_inbox_resume() : m.bench_inbox_snooze()}
                    onclick={() => triage(item.id, later ? null : Date.now() + 3_600_000)}
                  >
                    <Fa icon={later ? faRotateLeft : faClock} size="xs" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={m.bench_inbox_open()}
                    title={m.bench_inbox_open()}
                    onclick={() => onOpenConversation(item.workspace.id, item.agentId)}
                  >
                    <Fa icon={faArrowUpRightFromSquare} size="xs" />
                  </Button>
                </div>
              </div>
            {:else}
              {#if !section.remote.length}
                <p class="type-body px-4 py-6 text-muted-foreground">
                  {m.bench_inbox_empty()}
                </p>
              {/if}
            {/each}
          </div>
        </div>
      {/each}
    </div>
  </div>

  {#if previewWorkspace}
    <div bind:this={preview} class="min-w-0 flex-1 bg-background">
      {#key previewWorkspace.id}
        <HomeWorkspaceDetail
          {onOpenConversation}
          workspace={previewWorkspace}
          onclose={closePreview}
        />
      {/key}
    </div>
  {/if}
</section>

<style>
  [data-bench-inbox] {
    container-type: inline-size;
  }
  @container (max-width: 760px) {
    .previewing {
      display: none;
    }
  }
</style>
