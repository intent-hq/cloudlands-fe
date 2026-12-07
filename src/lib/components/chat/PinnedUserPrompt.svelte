<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import type { Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { USER_MESSAGE_SURFACE_CLASS, USER_MESSAGE_TEXT_CLASS } from './user-message-surface';
  import { SUBSCRIPTION_CARD_SURFACE_CLASS } from './subscription-disclosure';
  import { Button } from '$lib/components/ui/button';
  import Fa from 'svelte-fa';
  import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
  import {
    browserReadsWorkspaceImage,
    browserWorkspaceImage,
  } from '$lib/actions/browser-workspace-image';

  interface Props {
    text: string;
    surface?: 'user' | 'subscription';
    icon?: IconDefinition;
    workspace?: Workspace | null;
    /** Thumbnails shown in place of the text, for an image-only request. */
    images?: readonly string[];
    onActivate: () => void;
  }

  let {
    text,
    icon,
    surface = 'user',
    workspace: _workspace = null,
    images = [],
    onActivate,
  }: Props = $props();
  const descriptionId = $props.id();
  let failedImages = $state<Record<number, true>>({});
  const visibleImages = $derived(images.filter((_, index) => !failedImages[index]));
  const imageFailed = (index: number) => (failedImages = { ...failedImages, [index]: true });
</script>

<Button
  variant="plain"
  type="button"
  data-testid="pinned-user-prompt"
  data-surface-role="pinned-user-prompt-bubble"
  class="pointer-events-auto block h-auto min-h-9 w-full min-w-0 shrink whitespace-normal border-0 px-3! py-2! text-left font-normal {surface ===
  'subscription'
    ? SUBSCRIPTION_CARD_SURFACE_CLASS
    : USER_MESSAGE_SURFACE_CLASS} focus-visible:ring-2"
  style="transition: none"
  onclick={onActivate}
  onkeydown={(event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onActivate();
  }}
  aria-label={m.chat_stickyMessageHeader_scrollToPrevious_title()}
  aria-describedby={descriptionId}
>
  <span class="flex min-w-0 items-center gap-2">
    {#if icon}
      <span class="shrink-0 text-muted-foreground" aria-hidden="true">
        <Fa {icon} size={16} />
      </span>
    {/if}
    {#if visibleImages.length}
      <span class="flex min-w-0 items-center gap-1.5" data-testid="pinned-user-prompt-images">
        {#each images as source, index (index)}
          {#if !failedImages[index]}
            <img
              src={source}
              alt=""
              class="size-5 shrink-0 rounded-sm border border-border object-cover"
              use:browserWorkspaceImage={{ source, onError: () => imageFailed(index) }}
              onerror={() => !browserReadsWorkspaceImage(source) && imageFailed(index)}
            />
          {/if}
        {/each}
      </span>
    {:else}
      <span
        use:truncatedTitle={text}
        data-testid="pinned-user-prompt-text"
        class="block min-w-0 truncate whitespace-nowrap {USER_MESSAGE_TEXT_CLASS}"
      >
        {text}
      </span>
    {/if}
  </span>
  <span id={descriptionId} class="sr-only">{text}</span>
</Button>
