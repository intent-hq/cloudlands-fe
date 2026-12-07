<script lang="ts">
  import { noteUrl } from '$shared/constants/intent-links';
  import { m } from '$shared/paraglide/messages.js';
  import { ListView } from '$lib/components/patterns/collection';
  import { handleIntentLink } from '$lib/utils/workspaces-link-handler';
  import { findSourcePanelId } from '$lib/utils/workspace-navigation';
  import { formatDateTime, formatInteger } from '$lib/i18n/format';
  import type { TaskEventPresentation } from './event-wake-summary';

  let {
    taskEvent,
    workspaceId,
    datetime,
    actorName,
  }: {
    taskEvent: TaskEventPresentation;
    workspaceId?: string;
    datetime?: string;
    actorName?: string;
  } = $props();
</script>

<div class="min-w-0 space-y-1.5" data-testid="task-event-detail">
  {#if taskEvent.tasks.length}
    <ListView interaction="passive" items={taskEvent.tasks} class="min-w-0 space-y-2">
      {#snippet row({ item: task })}
        <div class="min-w-0 space-y-0.5">
          {#if task.noteId && (taskEvent.workspaceId || workspaceId)}
            {@const href = noteUrl(task.noteId, taskEvent.workspaceId || workspaceId)}
            <a
              {href}
              class="type-body block w-fit max-w-full break-words font-normal text-foreground underline-offset-2 hover:underline focus-visible:underline [overflow-wrap:anywhere]"
              onclick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                void handleIntentLink(href, {
                  sourcePanelId: findSourcePanelId(event.target),
                  openInAdjacentPanel: event.metaKey || event.ctrlKey,
                });
              }}>{task.title}</a
            >
          {:else}
            <p class="type-body break-words text-foreground [overflow-wrap:anywhere]">
              {task.title}
            </p>
          {/if}
          {#if task.status}
            <p class="type-caption text-muted-foreground" data-testid="task-event-status">
              {task.previousStatus && task.previousStatus !== task.status
                ? m.chat_taskEvent_transition_label({ from: task.previousStatus, to: task.status })
                : task.status}
            </p>
          {/if}
        </div>
      {/snippet}
    </ListView>
  {/if}
  {#if taskEvent.removedCount}
    <p class="type-caption text-muted-foreground">
      {taskEvent.removedCount === 1
        ? m.chat_taskEvent_removed_one()
        : m.chat_taskEvent_removed_many({ count: formatInteger(taskEvent.removedCount) })}
    </p>
  {/if}
  <div class="type-caption flex min-w-0 flex-wrap items-baseline gap-x-2 text-subtle">
    {#if actorName}
      <span class="break-words [overflow-wrap:anywhere]"
        >{m.chat_taskEvent_byActor_label({ name: actorName })}</span
      >
    {/if}
    {#if datetime}
      <time class="tabular-nums" {datetime} data-testid="event-wakeup-timestamp"
        >{formatDateTime(datetime)}</time
      >
    {/if}
  </div>
</div>
