<script lang="ts">
  import { onDestroy } from 'svelte';
  import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon';
  import FileCodeIcon from 'phosphor-svelte/lib/FileCodeIcon';
  import FileMinusIcon from 'phosphor-svelte/lib/FileMinusIcon';
  import FilePlusIcon from 'phosphor-svelte/lib/FilePlusIcon';
  import GitDiffIcon from 'phosphor-svelte/lib/GitDiffIcon';
  import PauseIcon from 'phosphor-svelte/lib/PauseIcon';
  import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
  import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
  import WaveformIcon from 'phosphor-svelte/lib/WaveformIcon';
  import ArrowUpIcon from 'phosphor-svelte/lib/ArrowUpIcon';
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { DiffViewer, TrackedChangeDiffViewer } from '$features/file-tracking/components/diff';
  import LiveCodeTyper from './LiveCodeTyper.svelte';
  import type { TrackedChange } from '$features/file-tracking/types';
  import { scrollFade } from '$lib/actions/scroll-fade';
  import { EmptyState } from '$lib/components/patterns/screen';
  import LineChangesBadge from '$lib/components/shared/LineChangesBadge.svelte';
  import AnimatedNumber from '$lib/components/ui/AnimatedNumber.svelte';
  import { Button } from '$lib/components/ui/button';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import { formatInteger } from '$lib/i18n/format';
  import { fade, springIn } from '$lib/motion';
  import { cn } from '$lib/utils';
  import { m } from '$shared/paraglide/messages.js';
  import {
    computeLiveEditAge,
    computeLiveStreamMetrics,
    extractLiveEditActors,
    filterLiveEditItems,
    isRecentlyHot,
    toTrackedChangeForItem,
    type LiveEditDisplayItem,
  } from '../utils/live-edit-stream';

  interface Props {
    workspaceId: string;
    items: LiveEditDisplayItem[];
    latestSequence: number;
    active?: boolean;
    viewMode?: 'unified' | 'split';
    foldUnchanged?: boolean;
    lineWrapping?: boolean;
    /** Optional fixed clock for deterministic catalog previews. */
    nowMsOverride?: number;
    initialPaused?: boolean;
    initialSelectedId?: string | null;
    initialUnreadCount?: number;
    /** Default stage display mode: live typing animation or static diff. */
    initialStageMode?: 'live' | 'diff';
    /** Optional deterministic typing frame for catalog previews. */
    previewTypingPhase?: 'finding' | 'deleting' | 'typing' | 'done';
    onClear?: () => void;
    onOpenFile?: (filePath: string, event?: MouseEvent) => void;
    onOpenDiff?: (change: TrackedChange, event?: MouseEvent) => void;
    onOpenAgent?: (agentId: string, event?: MouseEvent) => void;
  }

  let {
    workspaceId,
    items,
    latestSequence,
    active = true,
    viewMode = 'unified',
    foldUnchanged = true,
    lineWrapping = false,
    nowMsOverride = undefined,
    initialPaused = false,
    initialSelectedId = null,
    initialUnreadCount = 0,
    initialStageMode = 'live',
    previewTypingPhase = undefined,
    onClear,
    onOpenFile,
    onOpenDiff,
    onOpenAgent,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  let isFollowing = $state(!initialPaused);
  // svelte-ignore state_referenced_locally
  let selectedId = $state<string | null>(initialSelectedId);
  // svelte-ignore state_referenced_locally
  let unreadCount = $state(initialUnreadCount);
  let actorFilter = $state<string>('all');
  // svelte-ignore state_referenced_locally
  let lastObservedSequence = $state(latestSequence);
  let stageSweepKey = $state(0);
  // svelte-ignore state_referenced_locally
  let stageMode = $state<'live' | 'diff'>(initialStageMode);
  let replayTick = $state(0);
  let feedContainer = $state<HTMLDivElement | null>(null);

  // Live 1-second ticker for relative ages, hot highlights, and rolling waveform.
  let liveNowMs = $state(Date.now());
  $effect(() => {
    if (nowMsOverride !== undefined) {
      liveNowMs = nowMsOverride;
      return;
    }
    if (!active) return;
    liveNowMs = Date.now();
    const timer = setInterval(() => {
      liveNowMs = Date.now();
    }, 1_000);
    return () => clearInterval(timer);
  });

  const effectiveNowMs = $derived(nowMsOverride ?? liveNowMs);

  const actorSummary = $derived(extractLiveEditActors(items));
  const showActorFilters = $derived(
    actorSummary.agents.length > 1 ||
      (actorSummary.agents.length === 1 && actorSummary.externalCount > 0),
  );

  // Reset actor filter if the filtered actor no longer appears in the feed.
  $effect(() => {
    if (actorFilter === 'all') return;
    if (actorFilter === 'external' && actorSummary.externalCount === 0) {
      actorFilter = 'all';
      return;
    }
    if (
      actorFilter !== 'external' &&
      !actorSummary.agents.some((agent) => agent.id === actorFilter)
    ) {
      actorFilter = 'all';
    }
  });

  const filteredItems = $derived(filterLiveEditItems(items, actorFilter));
  const metrics = $derived(computeLiveStreamMetrics(filteredItems, effectiveNowMs));

  const isStreamingHot = $derived(
    filteredItems.some((item) => !item.isSeeded && isRecentlyHot(item.timestampMs, effectiveNowMs)),
  );

  // React to incoming live edits: auto-follow latest or accumulate unread count while paused.
  $effect(() => {
    const seq = latestSequence;
    if (seq === lastObservedSequence) return;
    const delta = Math.max(1, seq - lastObservedSequence);
    lastObservedSequence = seq;

    if (isFollowing) {
      const newest = filteredItems[0];
      if (newest) {
        selectedId = newest.id;
        stageSweepKey += 1;
        feedContainer?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      unreadCount += delta;
    }
  });

  // Ensure a valid item stays selected when items exist.
  const selectedItem = $derived.by<LiveEditDisplayItem | null>(() => {
    if (filteredItems.length === 0) return null;
    if (isFollowing) return filteredItems[0] ?? null;
    const matched = selectedId ? filteredItems.find((item) => item.id === selectedId) : undefined;
    return matched ?? filteredItems[0] ?? null;
  });

  const selectedTrackedChange = $derived(
    selectedItem ? toTrackedChangeForItem(selectedItem) : null,
  );

  const selectedHasInlineDiff = $derived(
    selectedItem !== null &&
      (selectedItem.oldContent !== undefined ||
        selectedItem.newContent !== undefined ||
        selectedItem.diff !== undefined),
  );

  function selectItem(item: LiveEditDisplayItem, index: number) {
    selectedId = item.id;
    stageSweepKey += 1;
    if (index === 0 && unreadCount === 0) {
      isFollowing = true;
    } else {
      isFollowing = false;
    }
  }

  function resumeFollowing() {
    isFollowing = true;
    unreadCount = 0;
    const newest = filteredItems[0];
    if (newest) {
      selectedId = newest.id;
      stageSweepKey += 1;
    }
    feedContainer?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function toggleFollowing() {
    if (isFollowing) {
      isFollowing = false;
      if (selectedItem) selectedId = selectedItem.id;
    } else {
      resumeFollowing();
    }
  }

  function handleClear() {
    selectedId = null;
    unreadCount = 0;
    isFollowing = true;
    onClear?.();
  }

  function handleFeedKeydown(event: KeyboardEvent) {
    if (filteredItems.length === 0) return;
    const currentIndex = selectedItem
      ? filteredItems.findIndex((item) => item.id === selectedItem.id)
      : 0;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIdx = Math.min(filteredItems.length - 1, currentIndex + 1);
      const next = filteredItems[nextIdx];
      if (next) selectItem(next, nextIdx);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevIdx = Math.max(0, currentIndex - 1);
      const prev = filteredItems[prevIdx];
      if (prev) selectItem(prev, prevIdx);
    } else if (event.key === 'Home') {
      event.preventDefault();
      resumeFollowing();
    }
  }

  function formatAgeLabel(timestampMs: number): string {
    const age = computeLiveEditAge(timestampMs, effectiveNowMs);
    switch (age.kind) {
      case 'now':
        return m.liveEdits_age_justNow_label();
      case 'seconds':
        return m.liveEdits_age_seconds_label({ count: formatInteger(age.value) });
      case 'minutes':
        return m.liveEdits_age_minutes_label({ count: formatInteger(age.value) });
      case 'hours':
        return m.liveEdits_age_hours_label({ count: formatInteger(age.value) });
      default:
        return '';
    }
  }

  function actionLabel(action: LiveEditDisplayItem['action']): string {
    switch (action) {
      case 'create':
        return m.liveEdits_action_created_label();
      case 'delete':
        return m.liveEdits_action_deleted_label();
      case 'rename':
        return m.liveEdits_action_renamed_label();
      default:
        return m.liveEdits_action_modified_label();
    }
  }

  function actionToneClass(action: LiveEditDisplayItem['action']): string {
    switch (action) {
      case 'create':
        return 'text-success';
      case 'delete':
        return 'text-danger';
      case 'rename':
        return 'text-warning';
      default:
        return 'text-info';
    }
  }

  function formatEditsCount(count: number): string {
    return count === 1
      ? m.liveEdits_metrics_edits_one({ count: formatInteger(count) })
      : m.liveEdits_metrics_edits_many({ count: formatInteger(count) });
  }

  function formatFilesCount(count: number): string {
    return count === 1
      ? m.liveEdits_metrics_files_one({ count: formatInteger(count) })
      : m.liveEdits_metrics_files_many({ count: formatInteger(count) });
  }

  onDestroy(() => {
    feedContainer = null;
  });
</script>

<div
  class="live-edits-root flex h-full w-full flex-col overflow-hidden bg-background text-foreground"
  data-live-edits-view
  data-following={isFollowing ? 'true' : 'false'}
  data-streaming={isStreamingHot ? 'true' : 'false'}
>
  <!-- Compact live telemetry header -->
  <header
    class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background px-4 py-2.5"
    data-live-edits-header
  >
    <!-- Live beacon + waveform -->
    <div class="flex min-w-0 items-center gap-2.5">
      <div class="flex items-center gap-2">
        <span
          class={cn(
            'live-beacon relative inline-flex size-2 shrink-0 rounded-full',
            !isFollowing
              ? 'bg-warning'
              : isStreamingHot
                ? 'bg-success live-beacon--hot'
                : 'bg-success/75 live-beacon--listening',
          )}
          aria-hidden="true"
        ></span>
        <span class="type-caption font-medium text-foreground">
          {#if !isFollowing}
            {m.liveEdits_status_paused_label()}
          {:else if isStreamingHot}
            {m.liveEdits_status_streaming_label()}
          {:else}
            {m.liveEdits_status_following_label()}
          {/if}
        </span>
      </div>

      <!-- 16-bar animated activity waveform -->
      <div
        class="live-waveform flex h-5 items-end gap-0.5 px-1"
        role="img"
        aria-label={m.liveEdits_waveform_ariaLabel({
          count: formatInteger(metrics.liveEditsInWindow),
        })}
        data-live-waveform
      >
        {#each metrics.waveform as bar (bar.index)}
          <span
            class={cn(
              'live-waveform-bar rounded-full transition-[height,background-color,opacity] duration-spring-moderate ease-spring-moderate',
              bar.active ? 'bg-success' : 'bg-muted-foreground/25',
            )}
            style:height={`${Math.round(bar.height * 100)}%`}
          ></span>
        {/each}
      </div>
    </div>

    <!-- Animated counters -->
    {#if filteredItems.length > 0}
      <div class="flex items-center gap-2 text-muted-foreground type-caption tabular-nums">
        <span class="flex items-center gap-1">
          <AnimatedNumber
            value={metrics.totalEdits}
            tier="moderate"
            format={formatEditsCount}
            class="text-foreground"
          />
        </span>
        <span aria-hidden="true">·</span>
        <span>
          <AnimatedNumber value={metrics.uniqueFiles} tier="moderate" format={formatFilesCount} />
        </span>
        {#if metrics.totalAdditions > 0 || metrics.totalDeletions > 0}
          <span aria-hidden="true">·</span>
          <LineChangesBadge
            additions={metrics.totalAdditions}
            deletions={metrics.totalDeletions}
            animated
            size="xs"
          />
        {/if}
      </div>
    {/if}

    <!-- Controls -->
    <div class="ml-auto flex items-center gap-1.5">
      {#if !isFollowing && unreadCount > 0}
        <Button
          variant="primary"
          size="sm"
          onclick={resumeFollowing}
          class="gap-1.5"
          data-live-resume-pill
        >
          <ArrowUpIcon size={14} weight="bold" aria-hidden="true" />
          <span>
            {unreadCount === 1
              ? m.liveEdits_resumeUnread_one({ count: formatInteger(unreadCount) })
              : m.liveEdits_resumeUnread_many({ count: formatInteger(unreadCount) })}
          </span>
        </Button>
      {/if}

      <Button
        variant={isFollowing ? 'secondary' : 'outline'}
        size="sm"
        onclick={toggleFollowing}
        aria-pressed={isFollowing}
        class="gap-1.5"
        data-live-follow-toggle
      >
        {#if isFollowing}
          <PauseIcon size={14} weight="regular" aria-hidden="true" />
          <span>{m.liveEdits_pause_label()}</span>
        {:else}
          <PlayIcon size={14} weight="regular" aria-hidden="true" />
          <span>{m.liveEdits_follow_label()}</span>
        {/if}
      </Button>

      {#if onClear}
        <Tooltip content={m.liveEdits_clear_tooltip()}>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={items.length === 0}
            onclick={handleClear}
            aria-label={m.liveEdits_clear_tooltip()}
            data-live-clear
          >
            <TrashIcon size={15} weight="regular" aria-hidden="true" />
          </Button>
        </Tooltip>
      {/if}
    </div>
  </header>

  <!-- Optional actor filter strip (shown only when multiple actors exist) -->
  {#if showActorFilters}
    <div
      class="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-background px-4 py-1.5"
      role="group"
      aria-label={m.liveEdits_filter_ariaLabel()}
      data-live-actor-filters
    >
      <Button
        variant={actorFilter === 'all' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={actorFilter === 'all'}
        onclick={() => (actorFilter = 'all')}
        class="h-7 shrink-0 px-2.5 type-caption"
      >
        {m.liveEdits_filter_all_label({ count: formatInteger(items.length) })}
      </Button>
      {#each actorSummary.agents as agent (agent.id)}
        <Button
          variant={actorFilter === agent.id ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={actorFilter === agent.id}
          onclick={() => (actorFilter = agent.id)}
          class="h-7 shrink-0 gap-1.5 px-2.5 type-caption"
        >
          <AgentAvatar agentId={agent.id} variant="compact" />
          <span class="max-w-36 truncate">{agent.name}</span>
          <span class="text-muted-foreground tabular-nums">{formatInteger(agent.count)}</span>
        </Button>
      {/each}
      {#if actorSummary.externalCount > 0}
        <Button
          variant={actorFilter === 'external' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={actorFilter === 'external'}
          onclick={() => (actorFilter = 'external')}
          class="h-7 shrink-0 gap-1.5 px-2.5 type-caption"
        >
          <span>{m.liveEdits_actor_external_label()}</span>
          <span class="text-muted-foreground tabular-nums">
            {formatInteger(actorSummary.externalCount)}
          </span>
        </Button>
      {/if}
    </div>
  {/if}

  <!-- Body: empty state or responsive split feed + diff stage -->
  {#if filteredItems.length === 0}
    <div class="flex min-h-0 flex-1 items-center justify-center p-6" data-live-empty-state>
      <EmptyState>
        {#snippet icon()}
          <div
            class="live-empty-radar relative flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <span class="live-empty-ring" aria-hidden="true"></span>
            <WaveformIcon size={22} weight="regular" aria-hidden="true" />
          </div>
        {/snippet}
        {#snippet title()}
          <span class="type-title font-medium text-foreground">
            {m.liveEdits_empty_title()}
          </span>
        {/snippet}
        {#snippet description()}
          <span class="type-body text-muted-foreground">
            {m.liveEdits_empty_description()}
          </span>
        {/snippet}
      </EmptyState>
    </div>
  {:else}
    <div class="live-edits-split flex min-h-0 flex-1 overflow-hidden">
      <!-- Live feed list -->
      <aside
        class="live-edits-feed flex shrink-0 flex-col overflow-hidden border-border bg-card/40"
        aria-label={m.liveEdits_feed_ariaLabel()}
      >
        <div
          bind:this={feedContainer}
          class="min-h-0 flex-1 overflow-y-auto p-2 outline-none"
          role="list"
          aria-label={m.liveEdits_feed_ariaLabel()}
          use:scrollFade={{ enabled: active }}
          data-live-feed-list
        >
          <div class="flex flex-col gap-1">
            {#each filteredItems as item, index (item.id)}
              {@const isSelected = selectedItem?.id === item.id}
              {@const isHot = !item.isSeeded && isRecentlyHot(item.timestampMs, effectiveNowMs)}
              {@const ageLabel = formatAgeLabel(item.timestampMs)}
              <div role="listitem" in:springIn={{ tier: 'moderate' }}>
                <div
                  role="button"
                  tabindex={isSelected ? 0 : -1}
                  aria-current={isSelected ? 'true' : undefined}
                  onclick={() => selectItem(item, index)}
                  onkeydown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      selectItem(item, index);
                      return;
                    }
                    handleFeedKeydown(event);
                  }}
                  class={cn(
                    'live-feed-row group relative flex w-full cursor-pointer flex-col gap-1 rounded-(--radius-medium) px-2.5 py-2 text-left transition-colors duration-spring-fast ease-spring-fast outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isSelected ? 'bg-selected text-foreground' : 'hover:bg-hover text-foreground',
                  )}
                  data-live-feed-row={item.filePath}
                  data-action={item.action}
                  data-hot={isHot ? 'true' : undefined}
                >
                  <!-- Arrival flash wash re-triggered on each pulseSequence -->
                  {#if !item.isSeeded}
                    {#key item.pulseSequence}
                      <span
                        class={cn(
                          'live-row-flash pointer-events-none absolute inset-0 rounded-(--radius-medium)',
                          item.action === 'create'
                            ? 'live-row-flash--create'
                            : item.action === 'delete'
                              ? 'live-row-flash--delete'
                              : 'live-row-flash--modify',
                        )}
                        aria-hidden="true"
                      ></span>
                    {/key}
                  {/if}

                  <!-- Top row: icon + file name + burst/edit count + relative age -->
                  <div class="relative flex min-w-0 items-center gap-1.5">
                    <span class={cn('shrink-0', actionToneClass(item.action))} aria-hidden="true">
                      {#if item.action === 'create'}
                        <FilePlusIcon size={14} weight="regular" />
                      {:else if item.action === 'delete'}
                        <FileMinusIcon size={14} weight="regular" />
                      {:else}
                        <FileCodeIcon size={14} weight="regular" />
                      {/if}
                    </span>

                    <span class="min-w-0 flex-1 truncate type-caption font-medium text-foreground">
                      {item.fileName}
                    </span>

                    {#if item.burstCount && item.burstCount > 1}
                      <span
                        class="shrink-0 rounded-full bg-muted px-1.5 type-caption font-medium text-muted-foreground tabular-nums"
                      >
                        {m.liveEdits_burstCount_label({ count: formatInteger(item.burstCount) })}
                      </span>
                    {:else if item.editCount > 1}
                      <span
                        class="shrink-0 rounded-full bg-muted px-1.5 type-caption font-medium text-muted-foreground tabular-nums"
                      >
                        {m.liveEdits_editCount_label({ count: formatInteger(item.editCount) })}
                      </span>
                    {/if}

                    {#if ageLabel}
                      <span
                        class="flex shrink-0 items-center gap-1 type-caption text-muted-foreground tabular-nums"
                      >
                        {#if isHot}
                          <span class="size-1.5 rounded-full bg-success" aria-hidden="true"></span>
                        {/if}
                        <span>{ageLabel}</span>
                      </span>
                    {/if}
                  </div>

                  <!-- Directory path (only when nested) -->
                  {#if item.directoryPath}
                    <div class="relative truncate pl-5 type-caption text-muted-foreground">
                      {item.directoryPath}
                    </div>
                  {/if}

                  <!-- Bottom row: actor + line stats -->
                  <div class="relative flex min-w-0 items-center gap-1.5 pl-5">
                    {#if item.agentId}
                      <AgentAvatar agentId={item.agentId} variant="compact" class="shrink-0" />
                      <span class="min-w-0 truncate type-caption text-muted-foreground">
                        {item.agentName || item.agentId}
                      </span>
                    {:else}
                      <span class="min-w-0 truncate type-caption text-muted-foreground">
                        {m.liveEdits_actor_external_label()}
                      </span>
                    {/if}

                    {#if item.hasLineStats && (item.additions > 0 || item.deletions > 0)}
                      <span class="ml-auto shrink-0">
                        <LineChangesBadge
                          additions={item.additions}
                          deletions={item.deletions}
                          size="xxs"
                        />
                      </span>
                    {/if}
                  </div>
                </div>
              </div>
            {/each}
          </div>
        </div>
      </aside>

      <!-- Follow-latest diff stage -->
      <section
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
        aria-label={m.liveEdits_stage_ariaLabel()}
        data-live-diff-stage
      >
        {#if selectedItem && selectedTrackedChange}
          {@const stageHot =
            !selectedItem.isSeeded && isRecentlyHot(selectedItem.timestampMs, effectiveNowMs)}
          <div
            class="relative flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-background px-4 py-2.5"
            data-live-stage-header
          >
            <!-- File identity -->
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <span class={cn('shrink-0', actionToneClass(selectedItem.action))} aria-hidden="true">
                {#if selectedItem.action === 'create'}
                  <FilePlusIcon size={16} weight="regular" />
                {:else if selectedItem.action === 'delete'}
                  <FileMinusIcon size={16} weight="regular" />
                {:else}
                  <FileCodeIcon size={16} weight="regular" />
                {/if}
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex min-w-0 items-baseline gap-1.5">
                  <span class="max-w-full shrink-0 truncate type-code font-medium text-foreground">
                    {selectedItem.fileName}
                  </span>
                  {#if selectedItem.directoryPath}
                    <span
                      class="live-stage-dir min-w-0 truncate type-caption text-muted-foreground"
                    >
                      {selectedItem.directoryPath}
                    </span>
                  {/if}
                </div>
              </div>
            </div>

            <!-- Metadata & quick actions -->
            <div class="flex shrink-0 items-center gap-2">
              <span class={cn('type-caption font-medium', actionToneClass(selectedItem.action))}>
                {actionLabel(selectedItem.action)}
              </span>

              {#if selectedItem.agentId}
                {#if onOpenAgent}
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={(event) =>
                      selectedItem.agentId && onOpenAgent?.(selectedItem.agentId, event)}
                    class="h-7 gap-1.5 px-2 type-caption text-muted-foreground hover:text-foreground"
                  >
                    <AgentAvatar agentId={selectedItem.agentId} variant="compact" />
                    <span class="max-w-32 truncate">
                      {selectedItem.agentName || selectedItem.agentId}
                    </span>
                  </Button>
                {:else}
                  <span class="flex items-center gap-1.5 type-caption text-muted-foreground">
                    <AgentAvatar agentId={selectedItem.agentId} variant="compact" />
                    <span class="max-w-32 truncate">
                      {selectedItem.agentName || selectedItem.agentId}
                    </span>
                  </span>
                {/if}
              {/if}

              {#if selectedItem.hasLineStats && (selectedItem.additions > 0 || selectedItem.deletions > 0)}
                <LineChangesBadge
                  additions={selectedItem.additions}
                  deletions={selectedItem.deletions}
                  animated
                  size="xs"
                />
              {/if}

              {#if stageMode === 'live'}
                <Tooltip content={m.liveEdits_replay_tooltip()}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onclick={() => {
                      replayTick += 1;
                      stageSweepKey += 1;
                    }}
                    aria-label={m.liveEdits_replay_tooltip()}
                    data-live-replay
                  >
                    <ArrowClockwiseIcon size={15} weight="regular" aria-hidden="true" />
                  </Button>
                </Tooltip>
              {/if}

              <Button
                variant="ghost"
                size="sm"
                onclick={() => (stageMode = stageMode === 'live' ? 'diff' : 'live')}
                class="h-7 px-2 type-caption text-muted-foreground hover:text-foreground"
                data-live-stage-mode-toggle
              >
                {stageMode === 'live'
                  ? m.liveEdits_stageMode_showDiff_label()
                  : m.liveEdits_stageMode_showLive_label()}
              </Button>

              {#if onOpenFile}
                <Tooltip content={m.layout_diffHeader_goToFile_tooltip()}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onclick={(event) => onOpenFile?.(selectedItem.filePath, event)}
                    aria-label={m.layout_diffHeader_goToFile_tooltip()}
                  >
                    <FileCodeIcon size={15} weight="regular" aria-hidden="true" />
                  </Button>
                </Tooltip>
              {/if}

              {#if onOpenDiff}
                <Tooltip content={m.liveEdits_openDiffTab_tooltip()}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onclick={(event) => onOpenDiff?.(selectedTrackedChange, event)}
                    aria-label={m.liveEdits_openDiffTab_tooltip()}
                  >
                    <GitDiffIcon size={15} weight="regular" aria-hidden="true" />
                  </Button>
                </Tooltip>
              {/if}
            </div>

            <!-- Kinetic sweep hairline on every edit arrival or file switch -->
            {#key `${selectedItem.id}-${selectedItem.pulseSequence}-${stageSweepKey}`}
              <span
                class={cn(
                  'live-stage-sweep pointer-events-none absolute inset-x-0 bottom-0 h-0.5',
                  stageHot ? 'opacity-100' : 'opacity-65',
                  selectedItem.action === 'create'
                    ? 'live-stage-sweep--create'
                    : selectedItem.action === 'delete'
                      ? 'live-stage-sweep--delete'
                      : 'live-stage-sweep--modify',
                )}
                aria-hidden="true"
              ></span>
            {/key}
          </div>

          <!-- Diff / Live Typing content -->
          <div class="relative min-h-0 flex-1 overflow-hidden">
            {#if stageMode === 'live'}
              {#key selectedItem.filePath}
                <div class="h-full w-full" in:fade={{ tier: 'fast' }}>
                  <LiveCodeTyper
                    {workspaceId}
                    filePath={selectedItem.filePath}
                    animationKey={`${selectedItem.id}-${selectedItem.pulseSequence}-${replayTick}`}
                    {active}
                    {lineWrapping}
                    agentId={selectedItem.agentId}
                    agentName={selectedItem.agentName}
                    oldContent={selectedItem.oldContent}
                    newContent={selectedItem.newContent}
                    oldSnippet={selectedItem.oldSnippet}
                    newSnippet={selectedItem.newSnippet}
                    isPending={selectedItem.toolStatus === 'pending'}
                    speedMultiplier={metrics.liveEditsInWindow >= 8 ? 1.8 : 1}
                    previewPhase={previewTypingPhase}
                  />
                </div>
              {/key}
            {:else}
              {#key selectedItem.filePath}
                <div class="h-full w-full" in:fade={{ tier: 'fast' }}>
                  {#if selectedHasInlineDiff}
                    <DiffViewer
                      fileName={selectedItem.filePath}
                      oldContent={selectedItem.oldContent}
                      newContent={selectedItem.newContent}
                      patch={selectedItem.diff}
                      {viewMode}
                      expandUnchanged={!foldUnchanged}
                      showHeader={false}
                      class="h-full"
                    />
                  {:else}
                    <TrackedChangeDiffViewer
                      {active}
                      change={selectedTrackedChange}
                      {workspaceId}
                      {viewMode}
                      {foldUnchanged}
                      {lineWrapping}
                      refreshKey={selectedItem.pulseSequence}
                    />
                  {/if}
                </div>
              {/key}
            {/if}
          </div>
        {/if}
      </section>
    </div>
  {/if}
</div>

<style>
  .live-edits-root {
    container-type: inline-size;
  }

  .live-edits-split {
    flex-direction: row;
  }

  .live-edits-feed {
    width: 17.5rem;
    border-right-width: 1px;
  }

  .live-waveform-bar {
    width: 3px;
  }

  @container (max-width: 680px) {
    .live-edits-split {
      flex-direction: column;
    }

    .live-edits-feed {
      width: 100%;
      max-height: 13.5rem;
      border-right-width: 0;
      border-bottom-width: 1px;
    }

    .live-stage-dir {
      display: none;
    }
  }

  .live-beacon--hot::after {
    content: '';
    position: absolute;
    inset: -3px;
    border-radius: 9999px;
    background: hsl(var(--success) / 0.35);
    animation: live-beacon-ripple 1.2s var(--spring-moderate-ease) infinite;
  }

  .live-beacon--listening::after {
    content: '';
    position: absolute;
    inset: -2px;
    border-radius: 9999px;
    background: hsl(var(--success) / 0.22);
    animation: live-beacon-ripple 2.8s var(--spring-slow-ease) infinite;
  }

  .live-empty-ring {
    position: absolute;
    inset: -4px;
    border-radius: 9999px;
    border: 1px solid hsl(var(--muted-foreground) / 0.25);
    animation: live-empty-pulse 2.6s var(--spring-slow-ease) infinite;
  }

  .live-row-flash {
    opacity: 0;
    animation: live-row-flash-fade 900ms var(--spring-slow-ease) forwards;
  }

  .live-row-flash--create {
    background: hsl(var(--success) / 0.16);
  }

  .live-row-flash--modify {
    background: hsl(var(--info) / 0.14);
  }

  .live-row-flash--delete {
    background: hsl(var(--danger) / 0.14);
  }

  .live-stage-sweep {
    transform-origin: left center;
    transform: scaleX(0);
    animation: live-stage-sweep-run 520ms var(--spring-moderate-ease) forwards;
  }

  .live-stage-sweep--create {
    background: linear-gradient(90deg, transparent, hsl(var(--success)), transparent);
  }

  .live-stage-sweep--modify {
    background: linear-gradient(90deg, transparent, hsl(var(--info)), transparent);
  }

  .live-stage-sweep--delete {
    background: linear-gradient(90deg, transparent, hsl(var(--danger)), transparent);
  }

  @keyframes live-beacon-ripple {
    0% {
      transform: scale(0.8);
      opacity: 0.75;
    }
    70% {
      transform: scale(2.1);
      opacity: 0;
    }
    100% {
      transform: scale(2.1);
      opacity: 0;
    }
  }

  @keyframes live-empty-pulse {
    0% {
      transform: scale(0.92);
      opacity: 0.6;
    }
    70% {
      transform: scale(1.28);
      opacity: 0;
    }
    100% {
      transform: scale(1.28);
      opacity: 0;
    }
  }

  @keyframes live-row-flash-fade {
    0% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }

  @keyframes live-stage-sweep-run {
    0% {
      transform: scaleX(0);
      opacity: 0.95;
    }
    55% {
      transform: scaleX(1);
      opacity: 0.9;
    }
    100% {
      transform: scaleX(1);
      opacity: 0;
    }
  }

  @container style(--motion-reduced: 1) {
    .live-beacon--hot::after,
    .live-beacon--listening::after,
    .live-empty-ring,
    .live-row-flash,
    .live-stage-sweep {
      animation: none;
    }
  }

  :global([data-reduce-motion]) .live-beacon--hot::after,
  :global([data-reduce-motion]) .live-beacon--listening::after,
  :global([data-reduce-motion]) .live-empty-ring,
  :global([data-reduce-motion]) .live-row-flash,
  :global([data-reduce-motion]) .live-stage-sweep,
  :global([data-window-blurred]) .live-beacon--hot::after,
  :global([data-window-blurred]) .live-beacon--listening::after,
  :global([data-window-blurred]) .live-empty-ring {
    animation: none;
  }
</style>
