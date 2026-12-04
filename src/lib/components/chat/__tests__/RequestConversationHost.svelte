<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import { faArrowUp, faArrowDown } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { m } from '$shared/paraglide/messages.js';
  import { followBottom } from '$lib/utils/smartScroll';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { store } from '$store/renderer/store';
  import { setCollapseIntermediateOutput } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { provideOperationalPanel } from '../operational-panel.svelte';
  import RequestConversation from '../RequestConversation.svelte';
  import RequestWatchingTray from '../RequestWatchingTray.svelte';
  import type {
    RequestChoiceSelection,
    RequestConversationPresentation,
  } from '../request-conversation';

  let {
    presentation,
    width = 720,
    height = 840,
    theme = 'light',
    initializeStore = true,
    expandedGroups = [],
    onChoice,
  }: {
    presentation: RequestConversationPresentation;
    width?: number;
    height?: number;
    theme?: 'light' | 'dark';
    initializeStore?: boolean;
    expandedGroups?: string[];
    onChoice?: (selection: RequestChoiceSelection) => void | Promise<void>;
  } = $props();
  const dispose = untrack(() => initializeStore)
    ? startRootStoreLifecycle(store, { startSagas: () => [] })
    : () => {};
  onDestroy(dispose);
  store.dispatch(setCollapseIntermediateOutput(true));
  let viewport: HTMLDivElement | undefined = $state();
  let conversation: RequestConversation | undefined = $state();
  let importantBelow = $state(false);
  let following = $state(true);
  const panel = provideOperationalPanel(() => viewport);
  for (const id of untrack(() => expandedGroups))
    panel.state<{ expanded?: boolean }>(`request-background:${id}`, () => ({})).expanded = true;
  let selectedChoice = $state('');

  async function choose(selection: RequestChoiceSelection) {
    if (onChoice) await onChoice(selection);
    selectedChoice = selection.choiceId;
  }
</script>

<section
  class:dark={theme === 'dark'}
  class="type-body flex max-w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground"
  style:width={`${width}px`}
  style:height={`${height}px`}
  data-testid="request-conversation-preview"
>
  <header class="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
    <!-- i18n-ignore (example agent identity from the supplied design reference) -->
    <span class="font-medium">Main lead</span>
    <!-- i18n-ignore (example provider model identifier) -->
    <span class="type-caption text-muted-foreground">Opus 5.5</span>
  </header>
  <div class="relative min-h-0 flex-1">
    <div
      bind:this={viewport}
      use:followBottom={{
        follow: following,
        onFollowChange: (value) => (following = value),
        layoutNeutralBottomAnchor: true,
      }}
      class="h-full min-w-0 overflow-y-auto overscroll-contain px-5 pb-4"
      data-testid="request-preview-scroll"
    >
      <RequestConversation
        bind:this={conversation}
        {presentation}
        scrollRoot={viewport}
        onChoice={choose}
        onReadRequest={() => (following = false)}
        onImportantBelowChange={(visible) => (importantBelow = visible)}
      />
    </div>
    {#if importantBelow}
      <div class="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        <Button
          variant="outline"
          size="sm"
          class="pointer-events-auto rounded-full bg-background shadow-sm"
          onclick={() => conversation?.jumpToLatestImportant()}
          data-testid="request-new-below"
        >
          <Fa icon={faArrowDown} size={14} />{m.chat_request_newBelow_label()}
        </Button>
      </div>
    {/if}
  </div>
  <footer class="shrink-0 px-5 pb-4">
    <RequestWatchingTray {presentation} onJump={(id) => void conversation?.jumpToRequest(id)} />
    <div class="relative">
      <Textarea
        aria-label={m.chat_richInput_askAnything_placeholder()}
        placeholder={m.chat_richInput_askAnything_placeholder()}
        class="min-h-16 resize-none rounded-xl border-border bg-background py-3 pr-12"
      />
      <Button
        variant="secondary"
        size="icon-sm"
        class="absolute right-3 top-3"
        disabled
        aria-label={m.chat_richInput_sendMessage_ariaLabel()}
        ><Fa icon={faArrowUp} size={16} /></Button
      >
    </div>
    <output class="sr-only" data-testid="request-preview-choice">{selectedChoice}</output>
  </footer>
</section>
