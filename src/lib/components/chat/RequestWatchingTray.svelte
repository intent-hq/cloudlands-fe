<script lang="ts">
  import Fa from 'svelte-fa';
  import {
    faClock,
    faCodeBranch,
    faBolt,
    faArrowUpRightFromSquare,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import {
    projectRequestConversation,
    type RequestConversationPresentation,
  } from './request-conversation';

  let {
    presentation,
    onJump,
    onWatch,
  }: {
    presentation: RequestConversationPresentation;
    onJump: (requestId: string) => void;
    onWatch?: (watchId: string) => void;
  } = $props();
  const projected = $derived(projectRequestConversation(presentation));
</script>

{#if projected.jumpRequests.length || projected.watching.length}
  <div class="type-caption flex min-w-0 flex-col gap-2 py-2" data-testid="request-watching-tray">
    {#if projected.jumpRequests.length}
      <div class="flex min-w-0 flex-wrap gap-2">
        {#each projected.jumpRequests as request (request.id)}
          <Button
            variant="outline"
            size="sm"
            class="max-w-full border-warning/50 bg-warning/5"
            labelClass="type-caption min-w-0"
            aria-label={m.chat_request_jumpToDecision_label({
              request: getPresentedUserMessageText(request.prompt),
            })}
            onclick={() => onJump(request.id)}
            data-testid="request-jump-chip"
          >
            <span class="shrink-0">{m.chat_request_waitingOnYou_label()}</span>
            <span class="min-w-0 truncate">{getPresentedUserMessageText(request.prompt)}</span>
            <Fa icon={faArrowUpRightFromSquare} size={12} class="shrink-0" />
          </Button>
        {/each}
      </div>
    {/if}
    {#if projected.watching.length}
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
        <span class="font-medium text-muted-foreground">{m.chat_request_watching_label()}</span>
        {#each projected.watching as watch (watch.id)}
          {#if onWatch}<Button
              variant="plain"
              size="sm"
              class="h-auto max-w-full py-1 text-muted-foreground"
              labelClass="type-caption min-w-0"
              onclick={() => onWatch?.(watch.id)}
              data-request-watch={watch.id}
            >
              <Fa
                icon={watch.kind === 'timer'
                  ? faClock
                  : watch.kind === 'subscription'
                    ? faCodeBranch
                    : faBolt}
                size={14}
                class="shrink-0"
              />
              <span class="min-w-0 truncate"
                >{watch.label}{#if watch.detail}<span>{' · '}{watch.detail}</span>{/if}</span
              >
            </Button>
          {:else}
            <span
              class="inline-flex max-w-full min-w-0 items-center gap-1.5 py-1 text-muted-foreground"
              data-request-watch={watch.id}
            >
              <Fa
                icon={watch.kind === 'timer'
                  ? faClock
                  : watch.kind === 'subscription'
                    ? faCodeBranch
                    : faBolt}
                size={14}
                class="shrink-0"
              />
              <span class="min-w-0 truncate"
                >{watch.label}{#if watch.detail}<span>{' · '}{watch.detail}</span>{/if}</span
              >
            </span>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{/if}
