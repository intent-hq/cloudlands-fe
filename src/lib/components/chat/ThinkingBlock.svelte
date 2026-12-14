<!--
  ThinkingBlock.svelte

  Tool-call-style display for AI reasoning/thinking content.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { faBrain } from '@fortawesome/free-solid-svg-icons';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { extractReasoningHeading, extractStandaloneReasoningTitles } from './reasoning-heading';
  import {
    CHAT_OPERATIONAL_ICON_CLASS,
    OPERATIONAL_EXPANDED_CONTENT_CLASS,
  } from './operational-disclosure-row';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import { thinkingDisclosureId } from './chat-search-disclosure';
  import { getResponseActivityContext } from './response-activity-context';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import ShimmerOverlay from '$lib/components/ui/ShimmerOverlay.svelte';

  interface Props {
    saved?: { expanded?: boolean; userToggled?: boolean; searchOwnsExpansion?: boolean };
    searchPath?: string;
    content: string;
    isStreaming?: boolean;
    /** Auto-expand while streaming */
    autoExpandWhileStreaming?: boolean;
    workspaceId?: string;
    canOpenFile?: () => boolean;
    allowFileMedia?: boolean;
    class?: string;
    adjacentOperationalRow?: boolean;
    forceExpanded?: boolean;
  }

  let {
    saved,
    searchPath,
    content,
    isStreaming = false,
    autoExpandWhileStreaming = true,
    workspaceId,
    canOpenFile,
    allowFileMedia = true,
    class: className = '',
    adjacentOperationalRow = false,
    forceExpanded = false,
  }: Props = $props();
  // Condensed responses read reasoning at body size; elsewhere it keeps captions, as on main.
  // The shared response context marks condensed replies without reaching for the store.
  const responseActivity = getResponseActivityContext();
  const condensed = $derived(!!responseActivity?.enabled);

  // Auto-expand while streaming, collapse when done
  // svelte-ignore state_referenced_locally -- retained state seeds this disposable row.
  let isExpanded = $state(
    saved?.userToggled ? (saved.expanded ?? false) : forceExpanded || (saved?.expanded ?? false),
  );

  // Track if user has manually toggled
  // svelte-ignore state_referenced_locally -- retained state seeds this disposable row.
  let userToggled = $state(saved?.userToggled ?? false);

  // svelte-ignore state_referenced_locally -- retained search ownership survives row eviction.
  let searchOwnsExpansion = $state(saved?.searchOwnsExpansion ?? false);

  // svelte-ignore state_referenced_locally -- mounting under a policy is not a mode change.
  let previousForceExpanded = forceExpanded;

  $effect(() => {
    const requestedExpansion = forceExpanded && !previousForceExpanded;
    previousForceExpanded = forceExpanded;
    if (requestedExpansion) {
      userToggled = false;
      searchOwnsExpansion = false;
      if (saved) {
        saved.userToggled = false;
        saved.searchOwnsExpansion = false;
        saved.expanded = true;
      }
    }
    if (forceExpanded && !userToggled && !searchOwnsExpansion) {
      isExpanded = true;
      return;
    }
    if (!userToggled && !searchOwnsExpansion) {
      isExpanded = autoExpandWhileStreaming && isStreaming;
    }
  });

  function toggle() {
    searchOwnsExpansion = false;
    userToggled = true;
    isExpanded = !isExpanded;
    if (saved) {
      saved.expanded = isExpanded;
      saved.userToggled = true;
      saved.searchOwnsExpansion = false;
    }
  }

  function expandForSearch() {
    if (isExpanded) return;
    searchOwnsExpansion = true;
    isExpanded = true;
    if (saved) {
      saved.expanded = true;
      saved.searchOwnsExpansion = true;
    }
  }

  function restoreSearchExpansion() {
    if (!searchOwnsExpansion) return;
    searchOwnsExpansion = false;
    isExpanded = !userToggled && autoExpandWhileStreaming && isStreaming;
    if (saved) {
      saved.expanded = isExpanded;
      saved.searchOwnsExpansion = false;
    }
  }

  function handleDisclosureKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggle();
  }

  const reasoningContent = $derived(extractReasoningHeading(content, { preserveInlineText: true }));
  const standaloneTitles = $derived(extractStandaloneReasoningTitles(content));
  const instanceId = $props.id();
  const detailsId = `reasoning-details-${instanceId}`;
  const toggleLabel = $derived(
    reasoningContent.heading ??
      (isStreaming
        ? m.chat_thinkingBlock_thinking_label()
        : m.chat_thinkingBlock_reasoning_label()),
  );
</script>

{#snippet leading()}
  {#if isStreaming}
    <IntentMarkLoader size={14} class="shrink-0" />
  {:else}
    <Fa icon={faBrain} size={16} class={CHAT_OPERATIONAL_ICON_CLASS} />
  {/if}
{/snippet}

{#snippet summaryText(label: string, commentable = false)}
  <span
    class="min-w-0 truncate whitespace-nowrap font-normal"
    data-chat-commentable={commentable ? 'assistant' : undefined}
  >
    {#if isStreaming}
      <ShimmerOverlay duration={1.92}>{label}</ShimmerOverlay>
    {:else}
      {label}
    {/if}
  </span>
{/snippet}

{#snippet details()}
  <div
    class="reasoning-expanded-body"
    data-reasoning-expanded-body
    data-chat-commentable="assistant"
  >
    <MarkdownViewer
      {canOpenFile}
      {allowFileMedia}
      content={reasoningContent.body}
      {isStreaming}
      {workspaceId}
      taskBlockRenderMode="content"
    />
  </div>
{/snippet}

{#if standaloneTitles}
  {#each standaloneTitles as title, index (index)}
    {#snippet summary()}
      {@render summaryText(title, true)}
    {/snippet}
    <ChatOperationalRow
      {leading}
      {summary}
      ariaLabel={title}
      summaryTitle={title}
      adjacentOperationalRow={adjacentOperationalRow || index > 0}
      streaming={isStreaming}
      testId="reasoning-tool-call"
      summaryTestId="reasoning-summary"
      class={className}
    />
  {/each}
{:else}
  {#snippet summary()}
    {@render summaryText(toggleLabel)}
  {/snippet}
  <ChatOperationalRow
    {leading}
    {summary}
    showChevron={false}
    {details}
    animateDetailsHeight
    interactive
    searchDisclosureId={searchPath ? thinkingDisclosureId(searchPath) : undefined}
    onSearchExpand={expandForSearch}
    onSearchRestore={restoreSearchExpansion}
    expanded={isExpanded}
    controls={detailsId}
    {detailsId}
    ariaLabel={toggleLabel}
    summaryTitle={toggleLabel}
    onclick={toggle}
    onkeydown={handleDisclosureKeydown}
    detailsClass="{OPERATIONAL_EXPANDED_CONTENT_CLASS} pb-2 {condensed
      ? 'type-body [&_.markdown-content]:[font-size:inherit]'
      : 'type-caption [&_.markdown-content]:text-sm'} text-muted-foreground [&_.markdown-content]:leading-relaxed [&_.markdown-content]:text-muted-foreground"
    {adjacentOperationalRow}
    streaming={isStreaming}
    testId="reasoning-tool-call"
    disclosureTestId="reasoning-disclosure"
    summaryTestId="reasoning-summary"
    class={className}
  />
{/if}

<style>
  .reasoning-expanded-body :global(.markdown-viewer),
  .reasoning-expanded-body :global(.markdown-content) {
    display: flex;
    flex-direction: column;
    row-gap: 0.5rem;
  }

  .reasoning-expanded-body :global(.markdown-viewer > *),
  .reasoning-expanded-body :global(.markdown-content > *) {
    margin-block: 0 !important;
  }

  .reasoning-expanded-body :global(.markdown-viewer :is(h1, h2, h3, h4, h5, h6):not(:first-child)) {
    margin-block-start: 1.5rem !important;
  }

  .reasoning-expanded-body :global(.markdown-viewer :is(br + strong, p > strong:only-child)) {
    display: block;
    margin-block-start: 1.5rem;
  }
</style>
