<script lang="ts">
  import type { ContentBlock, ToolUseBlock } from '$shared/types';
  import Fa from 'svelte-fa';
  import { faTerminal } from '@fortawesome/free-solid-svg-icons';
  import { faEye, faHand } from '$lib/icons/phosphor-icons';
  import ToolDetails from './ToolDetails.svelte';
  import { parseToolResult } from './tool-result-parser';
  import { isHydrationPending, truncatedToolBlockIds } from './block-hydration';
  import { messageBlockHydrationRequested } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { selectHydratedBlocks } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { classifyTool, isContextEngineTool } from '$lib/utils/tool-classifier';
  import { selectCollapseIntermediateOutput } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import ContextEngineToolCall from './ContextEngineToolCall.svelte';
  import { noteUrl } from '$shared/constants/intent-links';
  import { handleIntentLink } from '$lib/utils/workspaces-link-handler';
  import { getPanelIdFromEvent } from '$lib/components/layout/panel-system/panel-context';
  import { openWorkspaceFile } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { canOpenAgentPath } from './agent-path-actions';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { hasNodeOwnedAgentPath } from '$shared/utils/agent-node';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { formatBytesBinary } from '$lib/i18n/format';
  import {
    CHAT_OPERATIONAL_ICON_CLASS,
    COMPACT_TOOL_TRAILING_CLASS,
    OPERATIONAL_INLINE_DETAILS_CLASS,
  } from './operational-disclosure-row';
  import { buildToolDisplayModel } from './tool-display-model';
  import ToolStatusIcon from './ToolStatusIcon.svelte';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import { resolveToolLeadingIcon } from './tool-leading-icon';
  import { resolveBrowserScreenshotSource } from './browser-screenshot-source';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import { toStore } from 'svelte/store';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { createWorkspaceFileVersion } from '$lib/utils/workspace-file-image';
  import { resolveLocalToolImageSource } from './local-tool-image-source';
  import ChatImageBlock from './ChatImageBlock.svelte';
  import BrowserActivityBadge from '$features/browser/BrowserActivityBadge.svelte';

  interface Props {
    saved?: { expanded?: boolean; showImageTechnicalDetails?: boolean };
    toolUse: ToolUseBlock;
    toolState?: 'running' | 'completed' | 'error';
    result?: any;
    /** The paired tool_result BLOCK (not payload) — carries §5.5 slim flags. */
    resultBlock?: ContentBlock | null;
    workspaceId?: string;
    adjacentOperationalRow?: boolean;
    /** Agent session id; with `messageId`, enables lazy block hydration (§5.5). */
    agentId?: string;
    /** Persisted message id owning these blocks (hydration fetch key). */
    messageId?: string;
  }

  let {
    saved,
    toolUse,
    toolState = 'completed',
    result = null,
    resultBlock = null,
    workspaceId,
    adjacentOperationalRow = false,
    agentId,
    messageId,
  }: Props = $props();

  const toolWorkspace = selectWorkspaceById(toStore(() => workspaceId ?? ''));
  const imageAgent = selectAgentSession(toStore(() => agentId));
  const imageVersion = createWorkspaceFileVersion();
  const localImageSource = $derived.by(() => {
    if (
      toolState !== 'completed' ||
      toolDisplay.category !== 'file-read' ||
      !workspaceId ||
      !toolDisplay.filePath ||
      !/\.(?:png|jpe?g|gif|webp)$/i.test(toolDisplay.filePath)
    ) {
      return null;
    }
    if (agentId && (!$imageAgent || hasNodeOwnedAgentPath($imageAgent))) return null;
    const source = resolveLocalToolImageSource(
      toolDisplay.filePath,
      workspaceId,
      $toolWorkspace?.worktreePath || $toolWorkspace?.repositoryPath,
    );
    return source ? `${source}?v=${imageVersion}` : null;
  });

  // Lazy full-block hydration (§5.5 slim projection →
  // agent.getMessageBlock): rows served slim carry `inputTruncated` /
  // `outputTruncated`; expanding such a row dispatches a single-flight fetch
  // for each truncated block (reducer + saga dedupe re-dispatches). Once the
  // parent merges the hydrated full blocks back in, the flags disappear and
  // the ids list goes empty. The hydrated-map subscription is init-time
  // (agentId is stable per instance); under-budget rows have no truncated
  // ids and never fetch.
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; keyed component identity is fixed.
  const hydratedBlocks$ = selectHydratedBlocks(agentId ?? '');
  const truncatedBlockIds = $derived(truncatedToolBlockIds(toolUse, resultBlock));
  const hydrationPending = $derived(
    isHydrationPending($hydratedBlocks$, messageId, truncatedBlockIds),
  );

  // A capped full-block read (§5.5, `messageBlockPages: 1`) that could not
  // serve the row's body whole: the merged block carries `servedTruncation`.
  const servedTruncation = $derived(
    resultBlock?.servedTruncation ?? toolUse.servedTruncation ?? null,
  );
  const servedTruncationLabel = $derived.by(() => {
    if (!servedTruncation) return null;
    const { shownBytes, totalBytes } = servedTruncation;
    return shownBytes !== null && totalBytes !== null
      ? m.chat_toolCall_outputTruncated_label({
          shown: formatBytesBinary(shownBytes),
          total: formatBytesBinary(totalBytes),
        })
      : m.chat_toolCall_outputTooLarge_label();
  });

  function requestHydration() {
    if (!agentId || !messageId) return;
    for (const blockId of truncatedBlockIds) {
      appStore.dispatch(messageBlockHydrationRequested(agentId, messageId, blockId));
    }
  }

  // Check if this is a context engine tool (special Augment branding)
  const isContextEngine = $derived(isContextEngineTool(toolUse.name));

  // PERF: Parse result for rich preview - memoized with $derived
  const parsedResult = $derived(
    result ? parseToolResult(toolUse.name, toolUse.input || {}, result) : null,
  );
  const browserScreenshotSource = $derived(
    parsedResult?.type === 'browser' ? resolveBrowserScreenshotSource(parsedResult) : null,
  );
  let failedBrowserScreenshotSource = $state<string | null>(null);

  // PERF: Classify tool - memoized with $derived
  // Pass result to extract metadata (e.g., note title) for better display
  // The condensed view summarizes wrapped shell commands and marks every terminal row.
  const condensed$ = selectCollapseIntermediateOutput();
  const baseToolDisplay = $derived(
    classifyTool(toolUse.name, toolUse.input || {}, result, { peelShell: $condensed$ }),
  );

  // Enhance tool display with parsed result data for task updates and delegate-task
  // This gives us better header text like "Mark spec done" instead of "Update task"
  const toolDisplay = $derived.by(() => {
    if (parsedResult?.type === 'task-update') {
      if (parsedResult.taskTitle && parsedResult.taskStatus) {
        return {
          ...baseToolDisplay,
          verb: m.chat_toolCall_mark_label(),
          subject: `${parsedResult.taskTitle} ${parsedResult.taskStatus}`,
        };
      } else if (parsedResult.taskStatus) {
        // We have status but no title - show generic message
        return {
          ...baseToolDisplay,
          verb: m.chat_toolCall_markTask_label(),
          subject: parsedResult.taskStatus,
        };
      }
    }
    // For delegate-task, prefer the task name from the result (more accurate)
    if (parsedResult?.type === 'delegate-task' && parsedResult.delegatedTaskName) {
      return {
        ...baseToolDisplay,
        verb: 'Delegate',
        subject: parsedResult.delegatedTaskName,
      };
    }
    return baseToolDisplay;
  });

  const displayModel = $derived(
    buildToolDisplayModel({
      toolName: toolUse.name,
      display: toolDisplay,
      input: toolUse.input || {},
      result,
      parsedResult,
      toolState,
    }),
  );
  const leadingIcon = $derived.by(() => {
    if ($condensed$ && toolDisplay.category === 'terminal') return faTerminal;
    const action = toolUse.input?.action ?? toolUse.input?.method;
    const actions = Array.isArray(toolUse.input?.actions)
      ? toolUse.input.actions
          .map((item) =>
            typeof item === 'object' && item ? (item as { action?: unknown }).action : null,
          )
          .filter((item): item is string => typeof item === 'string')
      : undefined;
    const kind = resolveToolLeadingIcon({
      toolName: toolUse.name,
      category: toolDisplay.category,
      action: actions?.length ? actions : typeof action === 'string' ? action : undefined,
      toolKind: toolUse.metadata?.toolKind,
    });
    return kind === 'eye' ? faEye : faHand;
  });

  // Check if tool event is truly empty: completed successfully with no meaningful
  // content (whitespace-only, empty array/object, null/undefined) and no input params
  const isEmptyEvent = $derived.by(() => {
    if (toolState === 'error' || toolState === 'running') return false;
    if (toolDisplay.hidden) return false; // Already handled by hidden flag
    if (displayModel.isOkOnlyWorkspaceResult) return false; // ok-only mutations are intentionally content-free

    // Check if result is empty
    const resultIsEmpty =
      result === null ||
      result === undefined ||
      (typeof result === 'string' && result.trim() === '') ||
      (Array.isArray(result) && result.length === 0) ||
      (typeof result === 'object' && !Array.isArray(result) && Object.keys(result).length === 0);

    // Check if input has any non-internal params
    const inputIsEmpty = !Object.keys(toolUse.input || {}).some((key) => !key.startsWith('_'));

    return resultIsEmpty && inputIsEmpty && !displayModel.sentence;
  });

  // Should render: not hidden, not empty
  const shouldRender = $derived(!toolDisplay.hidden && !isEmptyEvent);

  // svelte-ignore state_referenced_locally -- retained state seeds this disposable row.
  let expanded = $state(saved?.expanded ?? false);
  // svelte-ignore state_referenced_locally -- retained state seeds this disposable row.
  let showImageTechnicalDetails = $state(saved?.showImageTechnicalDetails ?? false);
  const isExpandable = $derived(displayModel.hasDetails || Boolean(localImageSource));
  const hasTrailing = $derived(
    displayModel.status === 'success' ||
      displayModel.status === 'error' ||
      Boolean(toolDisplay.noteId),
  );
  const detailsId = $derived(`tool-details-${toolUse.id}`);

  function toggleExpanded() {
    if (!isExpandable) return;
    expanded = !expanded;
    if (saved) saved.expanded = expanded;
    if (!expanded) {
      showImageTechnicalDetails = false;
      if (saved) saved.showImageTechnicalDetails = false;
    }
    // Expanding a slim-truncated row triggers the on-demand full-block fetch
    // (no-op for under-budget rows: truncatedBlockIds is empty).
    if (expanded) requestHydration();
  }

  function handleDisclosureKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggleExpanded();
  }

  function openFile(event: MouseEvent | KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!workspaceId || !toolDisplay.filePath || !canOpenAgentPath(appStore.state, agentId)) return;
    appStore.dispatch(
      openWorkspaceFile(workspaceId, toolDisplay.filePath, {
        line: toolDisplay.fileLine ?? undefined,
        openInAdjacentPanel: event.metaKey || event.ctrlKey,
        sourcePanelId: getPanelIdFromEvent(event),
        preferDiffIfChanged: true,
      }),
    );
  }
</script>

{#snippet leading()}
  <Fa icon={leadingIcon} size={16} class={CHAT_OPERATIONAL_ICON_CLASS} />
{/snippet}

{#snippet summary()}
  {#each displayModel.sentenceSegments as segment}
    {#if segment.kind === 'file'}
      {#if workspaceId && isExpandable}
        <span
          role="button"
          tabindex="0"
          data-testid="tool-call-file-link"
          class="min-w-0 cursor-pointer truncate whitespace-pre font-normal underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          data-tool-secondary
          aria-label={displayModel.accessibleSentence}
          onclick={(event) => {
            event.stopPropagation();
            openFile(event);
          }}
          onkeydown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              openFile(event);
            }
          }}>{segment.text}</span
        >
      {:else if workspaceId}
        <Button
          type="button"
          variant="plain"
          truncateLabel={false}
          data-testid="tool-call-file-link"
          class="type-body min-w-0 truncate whitespace-pre border-0 bg-transparent p-0 text-left font-normal underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          data-tool-secondary
          aria-label={displayModel.accessibleSentence}
          onclick={openFile}>{segment.text}</Button
        >
      {:else}
        <span
          data-testid="tool-call-file-name"
          class="min-w-0 truncate whitespace-pre font-normal"
          data-tool-secondary>{segment.text}</span
        >
      {/if}
    {:else}
      <span
        class="shrink-0 whitespace-pre font-normal"
        data-tool-primary={segment.kind === 'primary' ? '' : undefined}
        data-tool-secondary={segment.kind === 'secondary' ? '' : undefined}>{segment.text}</span
      >
    {/if}
  {/each}
{/snippet}

{#snippet trailing()}
  {#if displayModel.status === 'success'}
    <ToolStatusIcon status="completed" />
  {:else if displayModel.status === 'error'}
    <ToolStatusIcon status="error" />
  {:else if toolDisplay.noteId}
    <a
      href={noteUrl(toolDisplay.noteId)}
      data-testid="tool-call-note-link"
      class={cn(COMPACT_TOOL_TRAILING_CLASS, 'type-body hover:underline')}
      aria-label={displayModel.accessibleSentence}
      onclick={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const openInAdjacentPanel = event.metaKey || event.ctrlKey;
        await handleIntentLink(noteUrl(toolDisplay.noteId!), {
          workspaceId,
          sourcePanelId: getPanelIdFromEvent(event),
          openInAdjacentPanel,
        });
      }}
    >
      {m.chat_toolClassifier_open_label()}
    </a>
  {/if}
{/snippet}

{#snippet details()}
  <!-- While the full block is being hydrated (§5.5), the slim preview
       renders below with a fetching notice; the merged full body replaces
       it reactively when the fetch settles. -->
  {#if hydrationPending}
    <div
      class="type-caption flex items-center gap-2 px-2 py-1 text-subtle"
      data-testid="tool-call-hydration-loading"
    >
      <Fa icon={toolDisplay.icon} size={12} class="animate-pulse" />
      <span>{m.chat_toolCall_loadingFullOutput_label()}</span>
    </div>
  {/if}
  {#if servedTruncationLabel}
    <div
      class="type-caption px-2 py-1 text-subtle"
      role="note"
      data-testid="tool-call-served-truncation"
    >
      {servedTruncationLabel}
    </div>
  {/if}
  {#if localImageSource}
    <div class="flex min-w-0 flex-col gap-3" data-testid="image-read-details">
      <dl class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 type-caption">
        <dt class="text-muted-foreground">{m.chat_shared_file_fallback()}</dt>
        <dd class="min-w-0 break-words">{toolDisplay.filePath?.split('/').pop()}</dd>
        <dt class="text-muted-foreground">{m.onboarding_dirPicker_path_ariaLabel()}</dt>
        <dd class="min-w-0 break-all text-muted-foreground" data-testid="image-read-path">
          {toolDisplay.filePath}
        </dd>
      </dl>
      {#key localImageSource}
        <ChatImageBlock
          variant="file"
          src={localImageSource}
          mimeType={`image/${toolDisplay.filePath?.split('.').pop()?.toLowerCase().replace('jpg', 'jpeg')}`}
          alt={toolDisplay.filePath?.split('/').pop()}
        />
      {/key}
      <Button
        variant="plain"
        class="h-auto self-start p-0 type-caption text-muted-foreground"
        aria-expanded={showImageTechnicalDetails}
        aria-controls={`${detailsId}-technical`}
        onclick={() => {
          showImageTechnicalDetails = !showImageTechnicalDetails;
          if (saved) saved.showImageTechnicalDetails = showImageTechnicalDetails;
        }}
      >
        {m.chat_toolCall_technicalDetails_label()}
      </Button>
      {#if showImageTechnicalDetails}
        <div id={`${detailsId}-technical`}>
          <ToolDetails {agentId} input={toolUse.input} {result} {workspaceId} />
        </div>
      {/if}
    </div>
  {:else}
    <ToolDetails
      {agentId}
      input={toolUse.input}
      {result}
      {parsedResult}
      isError={toolState === 'error'}
      pending={toolState === 'running'}
      isTerminal={toolDisplay.category === 'terminal'}
      {workspaceId}
      suppressOkOnlyResult={displayModel.isOkOnlyWorkspaceResult}
    />
  {/if}
{/snippet}

<!-- Special rendering for Augment Context Engine tools -->
{#if isContextEngine}
  <ContextEngineToolCall
    {saved}
    {toolUse}
    {toolState}
    {result}
    {adjacentOperationalRow}
    onExpand={requestHydration}
  />
{:else if shouldRender}
  <ChatOperationalRow
    {leading}
    {summary}
    trailing={hasTrailing ? trailing : undefined}
    showChevron={false}
    {details}
    animateDetailsHeight
    interactive={isExpandable}
    {expanded}
    controls={detailsId}
    ariaLabel={displayModel.accessibleSentence}
    title={isExpandable
      ? m.chat_toolCall_technicalDetails_label()
      : displayModel.accessibleSentence}
    summaryTitle={displayModel.accessibleSentence}
    onclick={toggleExpanded}
    onkeydown={handleDisclosureKeydown}
    {detailsId}
    detailsClass={OPERATIONAL_INLINE_DETAILS_CLASS}
    {adjacentOperationalRow}
    streaming={toolState === 'running'}
    toolIcon
    disclosureTestId="tool-call-disclosure"
    summaryTestId="tool-call-summary"
    toolUseId={toolUse.id}
    toolCallId={toolUse.toolCallId || undefined}
    conversationLayer="tool-activity"
  />

  {#if workspaceId && parsedResult?.browserOpenedTabs?.length}
    <div class="flex min-w-0 flex-wrap gap-1.5 px-2 py-1" data-testid="browser-activity-badges">
      {#each parsedResult.browserOpenedTabs as tab (tab.tabId)}
        <BrowserActivityBadge {workspaceId} tabId={tab.tabId} url={tab.url} />
      {/each}
    </div>
  {/if}

  <!-- Inline image preview for Figma screenshots (always visible, not just when expanded) -->
  {#if !expanded && parsedResult?.type === 'figma' && parsedResult.figmaScreenshot && toolState === 'completed'}
    <Button
      type="button"
      variant="plain"
      class="block w-full px-2 pb-1 cursor-pointer bg-transparent border-0 p-0 text-left"
      onclick={toggleExpanded}
    >
      <div class="overflow-hidden rounded border border-border">
        <img
          src={`data:${parsedResult.figmaScreenshotMimeType || 'image/png'};base64,${parsedResult.figmaScreenshot}`}
          alt={m.chat_toolCall_figmaDesign_alt()}
          class="w-full h-auto object-contain bg-white"
          style="max-height: 200px; max-width: 400px"
        />
      </div>
    </Button>
  {/if}

  <!-- Browser screenshots use the same always-visible collapsed preview as Figma results. -->
  {#if !expanded && toolState === 'completed' && browserScreenshotSource && browserScreenshotSource !== failedBrowserScreenshotSource}
    <Button
      type="button"
      variant="plain"
      class="block h-auto w-full cursor-pointer border-0 bg-transparent p-0 px-2 pb-1 text-left"
      onclick={toggleExpanded}
    >
      <div class="overflow-hidden rounded border border-border">
        <img
          src={browserScreenshotSource}
          alt={m.chat_toolDetails_browserScreenshot_alt()}
          class="h-auto w-full bg-white object-contain"
          style="max-height: 200px; max-width: 400px"
          onerror={() => {
            failedBrowserScreenshotSource = browserScreenshotSource;
          }}
        />
      </div>
    </Button>
  {/if}
{/if}
