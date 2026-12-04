<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import { faCheck, faChevronUp } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import { formatInteger, formatTime } from '$lib/i18n/format';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import { m } from '$shared/paraglide/messages.js';
  import RequestStatus from './RequestStatus.svelte';
  import RequestReply from './RequestReply.svelte';
  import RequestBackgroundGroup from './RequestBackgroundGroup.svelte';
  import { useOperationalPanel } from './operational-panel.svelte';
  import {
    REQUEST_USER_MESSAGE_SURFACE_CLASS,
    USER_MESSAGE_TEXT_CLASS,
  } from './user-message-surface';
  import { searchDisclosureEvents } from './chat-search-disclosure';
  import {
    projectRequestConversation,
    type RequestConversationPresentation,
    type RequestChoiceSelection,
    type PresentedRequest,
  } from './request-conversation';

  let {
    presentation,
    scrollRoot,
    agentId,
    workspaceId,
    reasoningAsText = false,
    onChoice,
    onReadRequest,
    onImportantBelowChange,
  }: {
    presentation: RequestConversationPresentation;
    scrollRoot?: HTMLElement;
    agentId?: string;
    workspaceId?: string;
    reasoningAsText?: boolean;
    onChoice?: (selection: RequestChoiceSelection) => void | Promise<void>;
    onReadRequest?: (requestId: string) => void;
    onImportantBelowChange?: (visible: boolean) => void;
  } = $props();

  const panel = useOperationalPanel();
  const projected = $derived(projectRequestConversation(presentation));
  let root: HTMLDivElement;
  let expandedRequests = $state.raw(new Set<string>());
  let pendingChoices = $state.raw(new Set<string>());
  let choiceErrors = $state<Record<string, boolean>>({});
  let readingAbove = false;
  let previousImportantIds: Set<string> | undefined;
  let previousActiveRequestId: string | undefined;

  function savedRequest(requestId: string) {
    return panel.state<{ expanded?: boolean; searchOwnsExpansion?: boolean }>(
      `request:${requestId}`,
      () => ({}),
    );
  }

  function isExpanded(request: PresentedRequest) {
    return (
      request.id === presentation.activeRequestId ||
      expandedRequests.has(request.id) ||
      savedRequest(request.id).expanded === true
    );
  }

  function setExpanded(requestId: string, expanded: boolean, searchOwned = false) {
    const next = new Set(expandedRequests);
    if (expanded) next.add(requestId);
    else next.delete(requestId);
    expandedRequests = next;
    const saved = savedRequest(requestId);
    saved.expanded = expanded;
    saved.searchOwnsExpansion = searchOwned;
    if (expanded && !searchOwned) onReadRequest?.(requestId);
  }

  function toggleRequest(request: PresentedRequest) {
    setExpanded(request.id, !isExpanded(request));
  }

  export async function jumpToRequest(requestId: string) {
    setExpanded(requestId, true);
    await tick();
    const turn = root?.querySelector<HTMLElement>(`[data-request-turn="${CSS.escape(requestId)}"]`);
    const decision = turn?.querySelector<HTMLElement>('[data-testid="request-needs-input"]');
    (decision ?? turn)?.scrollIntoView({
      block: decision ? 'center' : 'start',
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
    });
    const target =
      turn?.querySelector<HTMLElement>('[data-request-choice]') ??
      turn?.querySelector<HTMLElement>('[data-request-prompt]');
    target?.focus();
  }

  export function jumpToLatestImportant() {
    const latest = presentation.items.findLast(
      (item) =>
        item.requestId === presentation.activeRequestId &&
        item.kind === 'wake' &&
        (item.state === 'needs-input' || item.state === 'resolves'),
    );
    if (latest)
      root
        ?.querySelector<HTMLElement>(`[data-request-wake="${CSS.escape(latest.id)}"]`)
        ?.scrollIntoView({
          block: 'center',
          behavior: prefersReducedMotion() ? 'instant' : 'smooth',
        });
    onImportantBelowChange?.(false);
  }

  async function choose(requestId: string, wakeId: string, choiceId: string) {
    if (!onChoice || pendingChoices.has(wakeId)) return;
    pendingChoices = new Set([...pendingChoices, wakeId]);
    choiceErrors[wakeId] = false;
    try {
      await onChoice({ requestId, wakeId, choiceId });
    } catch {
      choiceErrors[wakeId] = true;
    } finally {
      const next = new Set(pendingChoices);
      next.delete(wakeId);
      pendingChoices = next;
    }
  }

  $effect(() => {
    const viewport = scrollRoot;
    if (!viewport) return;
    const update = () => {
      readingAbove = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 32;
      if (!readingAbove) onImportantBelowChange?.(false);
    };
    update();
    viewport.addEventListener('scroll', update, { passive: true });
    return () => viewport.removeEventListener('scroll', update);
  });

  $effect(() => {
    const activeId = presentation.activeRequestId;
    const ids = new Set(
      presentation.items
        .filter(
          (item) =>
            item.requestId === activeId &&
            item.kind === 'wake' &&
            (item.state === 'needs-input' || item.state === 'resolves'),
        )
        .map((item) => item.id),
    );
    if (previousActiveRequestId !== activeId) {
      if (previousActiveRequestId) {
        const previous = projected.turns.find((request) => request.id === previousActiveRequestId);
        if (previous?.status === 'done') untrack(() => setExpanded(previous.id, false));
      }
      previousActiveRequestId = activeId;
      previousImportantIds = ids;
      untrack(() => onImportantBelowChange?.(false));
    } else {
      if (
        previousImportantIds &&
        [...ids].some((id) => !previousImportantIds!.has(id)) &&
        readingAbove
      )
        untrack(() => onImportantBelowChange?.(true));
      previousImportantIds = ids;
    }
  });
</script>

{#snippet updateBadge(request: PresentedRequest)}
  {#if request.unreadUpdates && request.id !== presentation.activeRequestId}
    <span
      class="type-caption shrink-0 rounded-full bg-info/15 px-2 py-0.5 text-foreground"
      data-testid="request-update-badge"
    >
      {request.unreadUpdates === 1
        ? m.chat_request_updates_one({ count: formatInteger(request.unreadUpdates) })
        : m.chat_request_updates_many({ count: formatInteger(request.unreadUpdates) })}
    </span>
  {/if}
{/snippet}

<div bind:this={root} class="min-w-0 space-y-4" data-request-conversation>
  {#each projected.turns as request (request.id)}
    {@const expanded = isExpanded(request)}
    {@const active = request.id === presentation.activeRequestId}
    <section
      class="relative min-w-0 scroll-mt-4"
      data-request-turn={request.id}
      data-request-state={request.status}
      data-chat-search-disclosure-id={`group:request:${request.id}`}
      data-chat-search-expanded={expanded}
      use:searchDisclosureEvents={{
        onExpand: () => {
          if (!isExpanded(request)) setExpanded(request.id, true, true);
        },
        onRestore: () => {
          if (savedRequest(request.id).searchOwnsExpansion) setExpanded(request.id, false);
        },
      }}
    >
      <div
        class="sticky top-0 z-30 bg-background py-2"
        data-message-id={request.prompt.id}
        data-message-role="user"
      >
        {#if !active && !expanded}
          <Button
            variant="plain"
            class="h-auto min-h-10 w-full justify-start rounded-lg px-2 py-2 text-left text-muted-foreground"
            labelClass="type-body flex min-w-0 w-full items-center gap-2.5"
            truncateLabel={false}
            aria-expanded={false}
            aria-controls={`request-body-${request.id}`}
            onclick={() => toggleRequest(request)}
            data-testid="request-turn-toggle"
          >
            {#if request.status === 'done'}<Fa
                icon={faCheck}
                size={14}
                class="shrink-0 text-info"
              />{:else}<span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"
              ></span>{/if}
            <span class="min-w-0 flex-1 truncate"
              >{getPresentedUserMessageText(request.prompt)}</span
            >
            {@render updateBadge(request)}
          </Button>
        {:else}
          <div class={REQUEST_USER_MESSAGE_SURFACE_CLASS} data-request-prompt tabindex="-1">
            <div class="{USER_MESSAGE_TEXT_CLASS} {active ? '' : 'pr-8'}">
              <MarkdownViewer content={getPresentedUserMessageText(request.prompt)} />
            </div>
            <div class="mt-2 flex min-w-0 items-center justify-between gap-2 text-muted-foreground">
              <RequestStatus status={request.status} detail={request.statusDetail} />
              {@render updateBadge(request)}
            </div>
            {#if !active}
              <Button
                variant="plain"
                size="icon-sm"
                class="absolute right-2 top-2"
                aria-label={m.workspace_activityPreview_showLess_label()}
                aria-expanded={true}
                aria-controls={`request-body-${request.id}`}
                onclick={() => toggleRequest(request)}
                data-testid="request-turn-toggle"
              >
                <Fa icon={faChevronUp} size={14} />
              </Button>
            {/if}
          </div>
        {/if}
      </div>
      <div id={`request-body-${request.id}`}>
        {#if expanded}
          <div class="min-w-0 space-y-5 pt-1 pb-2">
            {#each request.rows as row (row.id)}
              {#if row.kind === 'reply'}
                <RequestReply
                  {reasoningAsText}
                  replyId={row.id}
                  messages={row.messages}
                  input={request.prompt}
                  absorbedWakes={request.workWakesByReply.get(row.id)}
                  isStreaming={row.isStreaming}
                  {workspaceId}
                  {agentId}
                />
              {:else if row.kind === 'background'}
                <RequestBackgroundGroup group={row} />
              {:else}
                {@const wake = row.wake}
                <div data-request-wake={wake.id} class="min-w-0 scroll-mt-4">
                  {#if wake.state === 'needs-input'}
                    <div
                      class="min-w-0 rounded-lg border border-warning/50 bg-warning/5 p-3"
                      data-testid="request-needs-input"
                    >
                      <div
                        class="type-caption mb-2 flex min-w-0 flex-wrap items-baseline gap-x-1.5 font-medium"
                        data-message-id={wake.message.id}
                        data-message-role="event"
                      >
                        <span
                          class="size-1.5 shrink-0 self-center rounded-full bg-warning"
                          aria-hidden="true"
                        ></span>
                        <span>{wake.source}</span><span aria-hidden="true">·</span>
                        <time datetime={wake.timestamp}>{formatTime(wake.timestamp)}</time><span
                          aria-hidden="true">·</span
                        >
                        <span>{m.chat_request_needsDecision_label()}</span>
                      </div>
                      <RequestReply
                        {reasoningAsText}
                        replyId={wake.id}
                        messages={wake.replyMessages}
                        input={wake.message}
                        {workspaceId}
                        {agentId}
                      />
                      <div class="mt-3 flex flex-wrap gap-2">
                        {#each wake.choices as choice (choice.id)}
                          <Button
                            variant="outline"
                            size="sm"
                            class="h-auto min-h-8 max-w-full whitespace-normal bg-background/50"
                            labelClass="type-caption whitespace-normal break-words text-left"
                            truncateLabel={false}
                            disabled={!onChoice || pendingChoices.has(wake.id)}
                            onclick={() => void choose(request.id, wake.id, choice.id)}
                            data-request-choice={choice.id}
                          >
                            {choice.label}
                          </Button>
                        {/each}
                      </div>
                      {#if choiceErrors[wake.id]}<p
                          role="alert"
                          class="type-caption mt-2 text-danger"
                        >
                          {m.chat_request_choiceFailed_error()}
                        </p>{/if}
                    </div>
                  {:else}
                    <div
                      class="type-caption mb-3 flex min-w-0 items-center gap-3 text-muted-foreground"
                      data-message-id={wake.message.id}
                      data-message-role="event"
                    >
                      <span class="h-px min-w-3 flex-1 bg-border" aria-hidden="true"></span>
                      <span class="min-w-0 text-center"
                        >{wake.source} ·
                        <time datetime={wake.timestamp}>{formatTime(wake.timestamp)}</time></span
                      >
                      <span class="h-px min-w-3 flex-1 bg-border" aria-hidden="true"></span>
                    </div>
                    <RequestReply
                      {reasoningAsText}
                      replyId={wake.id}
                      messages={wake.replyMessages}
                      input={wake.message}
                      {workspaceId}
                      {agentId}
                    />
                  {/if}
                </div>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
    </section>
  {/each}
  {#if projected.unassignedItems.length}
    <aside class="min-w-0 space-y-4" aria-label={m.chat_request_otherUpdates_label()}>
      <p class="type-caption text-muted-foreground">{m.chat_request_otherUpdates_label()}</p>
      {#each projected.unassignedItems as item (item.id)}
        {#if item.kind === 'reply'}
          {#if item.messages[0]}<RequestReply
              {reasoningAsText}
              replyId={item.id}
              messages={item.messages}
              input={null}
              {workspaceId}
              {agentId}
            />{/if}
        {:else if item.state === 'status'}
          <RequestBackgroundGroup
            group={{ id: item.id, wakes: [item], latestStatus: item.summary }}
          />
        {:else if item.state === 'absorbed'}
          <RequestReply
            {reasoningAsText}
            replyId={item.replyId}
            messages={[]}
            input={item.message}
            absorbedWakes={[item]}
            {workspaceId}
            {agentId}
          />
        {:else}
          <div
            class="min-w-0 rounded-lg p-3 {item.state === 'needs-input'
              ? 'border border-warning/50 bg-warning/5'
              : 'bg-muted/30'}"
            data-request-wake={item.id}
            data-testid={item.state === 'needs-input' ? 'request-needs-input' : undefined}
          >
            <div
              class="type-caption mb-2 text-muted-foreground"
              data-message-id={item.message.id}
              data-message-role="event"
            >
              {item.source} · {formatTime(item.timestamp)}
            </div>
            <RequestReply
              {reasoningAsText}
              replyId={item.id}
              messages={item.replyMessages}
              input={item.message}
              {workspaceId}
              {agentId}
            />
            {#if item.state === 'needs-input'}
              <div class="mt-3 flex flex-wrap gap-2">
                {#each item.choices as choice (choice.id)}
                  <Button
                    variant="outline"
                    size="sm"
                    class="h-auto min-h-8 max-w-full whitespace-normal"
                    labelClass="type-caption whitespace-normal break-words text-left"
                    truncateLabel={false}
                    disabled={!onChoice || pendingChoices.has(item.id)}
                    onclick={() => void choose(item.requestId, item.id, choice.id)}
                    data-request-choice={choice.id}>{choice.label}</Button
                  >
                {/each}
              </div>
              {#if choiceErrors[item.id]}<p role="alert" class="type-caption mt-2 text-danger">
                  {m.chat_request_choiceFailed_error()}
                </p>{/if}
            {/if}
          </div>
        {/if}
      {/each}
    </aside>
  {/if}
</div>
