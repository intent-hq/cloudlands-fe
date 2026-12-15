<script lang="ts">
  import { responseWorkMark } from './response-work-mark';
  import OperationalWindow from './OperationalWindow.svelte';
  import { useOperationalPanel } from './operational-panel.svelte';
  import {
    createWindowItemProjector,
    projectGroupHeaders,
    type WindowItem,
  } from './operational-window-items';
  import type { ReasoningHistoryItem } from './reasoning-heading';
  import type { ContentBlock, ToolUseBlock, MessageRole, MessageMetadata } from '$shared/types';
  import type { TextBlockMedia } from '$shared/types/content-block';
  import {
    classifyToolResults,
    findToolResult,
    getStandaloneToolResultPresentation,
    getToolResultPayload,
    resolveToolState,
    isStandaloneToolResult,
  } from './tool-result-pairing';
  import { isHydrationPending, mergeHydratedContent } from './block-hydration';
  import { messageBlockHydrationRequested } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { selectHydratedBlocks } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import {
    selectCollapseToolRuns,
    selectCondensedConversation,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { groupMessageBlocks } from './operational-run-collapse';
  import { deriveTurnFold, turnFoldStateKey } from './turn-fold';
  import TurnFoldRow from './TurnFoldRow.svelte';
  import {
    prepareMessageBlocks,
    renderedBlockText,
    rendersReasoningAsText,
  } from './prepare-message-blocks';
  import { getResponseActivityContext } from './response-activity-context';
  import { MESSAGE_PROSE_INSET_CLASS, type AssistantProseInset } from './user-message-surface';
  import { getResponseVisibleLeaves, isVisibleResponseBlock } from './response-activity';
  import { getProposalFromBlock } from '$shared/types/proposal-resource';
  import { getContentBlockText } from '$shared/utils/content-block-helpers';
  import type { DiagramPrimitive } from '$shared/types/notes-primitives';
  import ToolCall from './ToolCall.svelte';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import ProviderErrorReply from './ProviderErrorReply.svelte';
  import { parseProviderErrorText, parseQuotaReset } from './failure-text';
  import QuotaReset from './QuotaReset.svelte';
  import CodeBlock from '$lib/components/editor/CodeBlock.svelte';
  import InlineHtmlBlock from '$features/inline-html/InlineHtmlBlock.svelte';
  import AugmentCodeSnippet from '$lib/components/editor/AugmentCodeSnippet.svelte';
  import DigestCard from './DigestCard.svelte';
  import DetectedScriptsCard from './DetectedScriptsCard.svelte';
  import ChatDiffViewer from './ChatDiffViewer.svelte';
  import ChatWorkspaceCard from './ChatWorkspaceCard.svelte';
  import ChatImageBlock from './ChatImageBlock.svelte';
  import ChatVideoBlock from './ChatVideoBlock.svelte';
  import ChatReferenceBlock from './ChatReferenceBlock.svelte';
  import { PatchBlockContent } from '$features/file-tracking/components/diff';
  import StreamingDiagramRenderer from '$lib/components/diagrams/StreamingDiagramRenderer.svelte';
  import DiagramPresentation from '$lib/components/diagrams/DiagramPresentation.svelte';
  import MermaidRenderer from '$lib/components/markdown/MermaidRenderer.svelte';
  import ChatCliBlock from './ChatCliBlock.svelte';
  import ChatAgentActionBlock from './ChatAgentActionBlock.svelte';
  import InlineProposal from './proposals/InlineProposal.svelte';
  import SetupScriptCard from './SetupScriptCard.svelte';
  import ThinkingBlock from './ThinkingBlock.svelte';
  import ReasoningHistoryBlock from './ReasoningHistoryBlock.svelte';
  import ExecutionPlanCard from './ExecutionPlanCard.svelte';
  import NavLink from './NavLink.svelte';
  import {
    parseAgentMessage,
    parseSuggestedPrompts,
    groupParsedBlocks,
    filterWorkspaceCardsCoveredByIds,
    type RenderBlock,
    type ParsedContent,
    type ContentBlockGroup,
    type RenderContentBlock,
  } from '$lib/utils/messageParser';
  import ResponseGroup from './ResponseGroup.svelte';
  import { safeDisclosureTransition } from './disclosure-motion';
  import {
    getOperationalClusterSpacingClass,
    isAdjacentOperationalClusterRow,
    isOperationalClusterBlock,
    NESTED_REASONING_SECTION_SEAM_CLASS,
    OPERATIONAL_ASSISTANT_PROSE_INSET_CLASS,
    REQUEST_OPERATIONAL_GUTTER_CLASS,
    OPERATIONAL_GROUP_CHILD_CONTENT_CLASS,
    OPERATIONAL_GROUP_CHILD_ROW_CLASS,
  } from './operational-disclosure-row';
  import {
    dedupeKeys,
    getResponseGroupChildBoundary,
    isNestedReasoningSectionBoundary,
    isNestedReasoningSectionStart,
  } from './response-group-blocks';
  import { chatSearchBlockPath } from './chat-search';
  import {
    collectBulkProposalWorkspaceIds,
    getBlockKey,
    isNavLinkBlock,
  } from './message-block-keys';
  import { AuggieTextParser } from '$lib/utils/auggie-text-parser';
  import { createLogger } from '$lib/utils/client-logger';
  import { m } from '$shared/paraglide/messages.js';
  import { onDestroy } from 'svelte';
  import {
    createContentEntranceAction,
    createToolEntranceReservations,
  } from './operational-tool-entrance.svelte';
  import { areAnimationsEnabled } from '$lib/utils/animations';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import flatstr from 'flatstr';

  import {
    openWorkspaceFile,
    openWorkspaceNote,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { canOpenAgentPath } from './agent-path-actions';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { hasNodeOwnedAgentPath } from '$shared/utils/agent-node';
  import { store as appStore } from '$store/renderer/store';

  const logger = createLogger('StreamingMessageContent');

  interface Props {
    content: ContentBlock[];
    isStreaming?: boolean;
    proseInset?: AssistantProseInset;
    hideToolCalls?: boolean;
    hideSetupScripts?: boolean;
    workspaceId?: string;
    role?: MessageRole;
    /** Agent session id; with `messageId`, enables lazy block hydration (§5.5). */
    agentId?: string;
    /** Persisted message id owning `content` (hydration fetch/merge key). */
    messageId?: string;
    /** True when this message is the conversation's final assistant message. */
    isLastConversationMessage?: boolean;
    /** Row metadata: the turn window and stop state drive the "Worked for" fold. */
    metadata?: MessageMetadata;
    messageTimestamp?: string | number | Date;
    /** False in the condensed transcript, whose Worked row already summarizes the work. */
    foldTurn?: boolean;
    onSetupScriptGenerated?: (script: {
      name: string;
      description: string;
      content: string;
    }) => void;
  }

  let {
    content,
    isStreaming = false,
    proseInset = true,
    hideToolCalls = false,
    hideSetupScripts = false,
    workspaceId,
    role = 'assistant',
    agentId,
    messageId,
    messageTimestamp,
    isLastConversationMessage = false,
    metadata,
    foldTurn = true,
    onSetupScriptGenerated,
  }: Props = $props();
  const responseActivity = getResponseActivityContext();
  const proseInsetClass = $derived(
    responseActivity?.flushProse
      ? 'min-w-0 max-w-full'
      : proseInset === 'message'
        ? MESSAGE_PROSE_INSET_CLASS
        : OPERATIONAL_ASSISTANT_PROSE_INSET_CLASS,
  );
  const mediaAgent$ = $derived(selectAgentSession(agentId ?? ''));
  const allowFileMedia = $derived(
    !agentId || (!!$mediaAgent$ && !hasNodeOwnedAgentPath($mediaAgent$)),
  );

  const operationalPanel = useOperationalPanel();
  const rendererId = $props.id();
  const rowScope = $derived(messageId ?? rendererId);
  const projectCanonicalItems = $derived(
    operationalPanel.state(`projection:${rowScope}`, () => ({
      project: createWindowItemProjector(),
    })).project,
  );

  // Lazy full-block hydration (§5.5 slim projection →
  // agent.getMessageBlock): substitute cached full blocks for slim-truncated
  // ones before any downstream derivation. Init-time subscription (agentId is
  // stable per component instance); under-budget content passes through with
  // referential identity intact — live-streamed blocks are never truncated,
  // so the merge is a no-op mid-turn.
  // svelte-ignore state_referenced_locally -- intentional initial snapshot; keyed component identity is fixed.
  const hydratedBlocks$ = selectHydratedBlocks(agentId ?? '');
  const hydratedContent = $derived(
    mergeHydratedContent(content || [], messageId, $hydratedBlocks$),
  );

  function hydrateImageBlock(blockId: string | undefined) {
    if (!agentId || !messageId || !blockId) return;
    appStore.dispatch(messageBlockHydrationRequested(agentId, messageId, blockId));
  }

  function imageHydrationLoading(blockId: string | undefined): boolean {
    return blockId ? isHydrationPending($hydratedBlocks$, messageId, [blockId]) : false;
  }

  // Stable keys prevent entrance motion replay during reactive updates.
  const animatedKeys = new Set<string>();

  // Existing rows must not replay their entrance when a live transcript mounts.
  // svelte-ignore state_referenced_locally -- initial tool identities are an intentional snapshot.
  const enteredToolKeys = new Set(
    content.filter((block) => block.type === 'tool_use').map((block) => block.id),
  );

  function enterToolRow(node: Element, key: string) {
    if (!isStreaming || enteredToolKeys.has(key)) return { duration: 0 };
    enteredToolKeys.add(key);
    return safeDisclosureTransition(node, { tier: 'moderate', y: 0 }, { direction: 'in' });
  }

  const animateIn = createContentEntranceAction(animatedKeys);

  const reasoningAsText = $derived(
    responseActivity?.enabled
      ? (responseActivity.reasoningAsText ?? false)
      : rendersReasoningAsText($mediaAgent$),
  );

  // One shared preparation step (also used by chat search) so search block
  // paths always address the rendered rows.
  let blocks = $derived(
    prepareMessageBlocks(hydratedContent, {
      role,
      workspaceId,
      isStreaming,
      hideToolCalls,
      reasoningAsText,
    }),
  );

  // Group content blocks by <group:Name> tags at the ContentBlock level.
  // The classic transcript (Condensed conversation off) groups tool runs on its own.
  const collapseToolRuns$ = selectCollapseToolRuns();
  const condensed$ = selectCondensedConversation();
  const sharedResponse = $derived(role === 'assistant' && responseActivity?.enabled);
  let groupedBlocks = $derived(
    groupMessageBlocks(
      blocks,
      isStreaming,
      !sharedResponse && ($condensed$ ? role === 'assistant' : $collapseToolRuns$),
    ),
  );
  const answerLeaves = $derived(
    sharedResponse
      ? getResponseVisibleLeaves(
          groupedBlocks,
          messageId === responseActivity?.answerMessageId,
          false,
        )
      : undefined,
  );
  const workMark = (block: RenderContentBlock, textOnly = false) =>
    responseWorkMark(block, sharedResponse, answerLeaves, textOnly);
  const responseLeaves = $derived(
    sharedResponse && !(responseActivity?.isExpanded?.(messageId) ?? responseActivity?.expanded)
      ? getResponseVisibleLeaves(
          groupedBlocks,
          messageId === responseActivity?.answerMessageId,
          messageId === responseActivity?.latestToolMessageId,
        )
      : undefined,
  );

  const isVisibleInResponse = (block: RenderContentBlock) =>
    isVisibleResponseBlock(block, responseLeaves);
  const completedReply = $derived(role === 'assistant' && !isStreaming);
  const receivedAt = $derived(metadata?.turnEndedAt ?? messageTimestamp);

  const turnFold = $derived(
    deriveTurnFold(groupedBlocks, {
      // A condensed response already summarizes its work, so it never folds a message again.
      enabled: $condensed$ && foldTurn && role === 'assistant' && !responseActivity?.enabled,
      isStreaming,
      metadata,
    }),
  );
  // svelte-ignore state_referenced_locally -- a message renderer keeps one row scope.
  const turnFoldSaved = operationalPanel.state<{
    expanded?: boolean;
    searchOwnsExpansion?: boolean;
  }>(turnFoldStateKey(rowScope), () => ({}));
  let turnFoldExpanded = $state(turnFoldSaved.expanded ?? false);
  // A message seen streaming in this mount folds with motion when it finishes.
  // svelte-ignore state_referenced_locally -- seeded once, then latched by the effect.
  let sawStreaming = $state(isStreaming);
  $effect(() => {
    if (isStreaming) sawStreaming = true;
  });

  let toolStates = $state<Map<string, 'running' | 'completed' | 'error'>>(new Map());

  let toolResultClassification = $derived.by(() => classifyToolResults(groupedBlocks));
  let toolResultsMap = $derived(toolResultClassification.resultsMap);

  $effect(() => {
    const newToolStates = new Map<string, 'running' | 'completed' | 'error'>();

    for (const block of blocks) {
      if (block.type === 'tool_use') {
        const toolBlock = block as ToolUseBlock;
        const result = findToolResult(toolResultsMap, toolBlock);
        newToolStates.set(toolBlock.id, resolveToolState(toolBlock, result, isStreaming));
      }
    }

    toolStates = newToolStates;
  });

  function handleOpenFile(detail: {
    path: string;
    line?: number;
    openInAdjacentPanel?: boolean;
    sourcePanelId?: string;
  }) {
    logger.info('Opening file from code snippet', detail);
    if (!workspaceId || !canOpenAgentPath(appStore.state, agentId)) return;
    appStore.dispatch(
      openWorkspaceFile(workspaceId, detail.path, {
        line: detail.line,
        openInAdjacentPanel: detail.openInAdjacentPanel ?? false,
        sourcePanelId: detail.sourcePanelId,
        preferDiffIfChanged: true,
      }),
    );
  }

  function handleDiagramBindingClick(e: MouseEvent, binding: { type: string; target: string }) {
    logger.info('Diagram binding clicked', binding);
    const openInAdjacentPanel = e.metaKey || e.ctrlKey;
    const panelElement = (e.target as HTMLElement)?.closest('[data-panel-id]');
    const sourcePanelId = panelElement?.getAttribute('data-panel-id') ?? undefined;
    if (binding.type === 'file') {
      handleOpenFile({ path: binding.target, openInAdjacentPanel, sourcePanelId });
    } else if (binding.type === 'note') {
      if (!workspaceId) return;
      appStore.dispatch(
        openWorkspaceNote(workspaceId, binding.target, { openInAdjacentPanel, sourcePanelId }),
      );
    }
  }

  // Collect from the source content so a bulk-op proposal's covered workspace
  // cards stay suppressed and do not duplicate the inline proposal's list.
  let bulkProposalWorkspaceIds = $derived.by(() =>
    collectBulkProposalWorkspaceIds(hydratedContent),
  );
  // Parse text blocks to extract augment_code_snippet blocks, digests, and setup scripts
  // PERFORMANCE: Memoize results to avoid re-parsing on every render
  type ParsedTextResult = {
    blocks: RenderBlock[];
    setupScript: { name: string; description: string; content: string } | null;
  };

  // Cache for parsed text blocks - parsing also resolves workspace-relative media.
  let parsedTextCache = new Map<string, ParsedTextResult>();
  const MAX_CACHE_SIZE = 100;

  function parseTextBlock(text: string): ParsedTextResult {
    const cacheKey = JSON.stringify([workspaceId ?? null, isStreaming, flatstr(text)]);
    const cached = parsedTextCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const setupScript = AuggieTextParser.extractSetupScript(text);
    // Strip suggested prompts (they're rendered separately in ChatPanel)
    const { cleanedContent: contentWithoutSuggestions } = parseSuggestedPrompts(text);
    // Parse the content - this handles digests inline as 'digest' type blocks
    const parsed = parseAgentMessage(contentWithoutSuggestions, workspaceId, { isStreaming });
    // Group parsed blocks to wrap group_start/group_end markers into GroupedBlock objects
    const grouped = groupParsedBlocks(parsed);
    const result = { blocks: grouped, setupScript };

    // Cache the result (flatten accumulated streaming text so the Map retains flat strings)
    parsedTextCache.set(cacheKey, result);

    // Limit cache size (LRU-style: remove oldest entries)
    if (parsedTextCache.size > MAX_CACHE_SIZE) {
      const firstKey = parsedTextCache.keys().next().value;
      if (firstKey !== undefined) {
        parsedTextCache.delete(firstKey);
      }
    }

    return result;
  }

  // Pre-compute parsed results for all text blocks to avoid parsing in template
  // This runs once when blocks change, not on every render
  // Keys are "blockIndex" for top-level text blocks and "blockIndex-childIndex" for children inside groups
  let parsedTextBlocks = $derived.by(() => {
    const results = new Map<string, ParsedTextResult>();
    groupedBlocks.forEach((block, index) => {
      if (block.type === 'text') {
        const textContent = renderedBlockText(block as ContentBlock);
        if (textContent) {
          const parsed = parseTextBlock(textContent);
          results.set(String(index), {
            ...parsed,
            blocks: filterWorkspaceCardsCoveredByIds(parsed.blocks, bulkProposalWorkspaceIds),
          });
        }
      } else if (block.type === 'content_group') {
        const group = block as ContentBlockGroup;
        group.children.forEach((child, childIndex) => {
          if (child.type === 'text') {
            const textContent = child.text || (child as any).content || '';
            if (textContent) {
              const parsed = parseTextBlock(textContent);
              results.set(`${index}-${childIndex}`, {
                ...parsed,
                blocks: filterWorkspaceCardsCoveredByIds(parsed.blocks, bulkProposalWorkspaceIds),
              });
            }
          }
        });
      }
    });
    return results;
  });

  // Clear animatedKeys when streaming ends to prevent unbounded growth
  // during long conversations (keys are only needed while streaming)
  let prevIsStreaming = false;
  $effect(() => {
    if (prevIsStreaming && !isStreaming) {
      animatedKeys.clear();
    }
    prevIsStreaming = isStreaming;
  });

  // Clear cache when component is destroyed
  onDestroy(() => {
    parsedTextCache.clear();
    animatedKeys.clear();
  });

  // Pre-compute block keys for stable iteration, ensuring uniqueness
  let blockKeys = $derived(
    dedupeKeys(groupedBlocks.map((block, index) => getBlockKey(block, index))),
  );

  function isVisibleTopLevelBlock(block: RenderContentBlock): boolean {
    if (!isVisibleInResponse(block)) return false;
    if (block.type === 'content_group') return true;
    const contentBlock = block as ContentBlock;
    if (isNavLinkBlock(contentBlock)) return true;
    if (contentBlock.type === 'text') {
      const text = renderedBlockText(contentBlock);
      return parseSuggestedPrompts(text).cleanedContent.trim().length > 0;
    }
    if (contentBlock.type === 'image') {
      return Boolean((contentBlock.data || contentBlock.dataTruncated) && contentBlock.mimeType);
    }
    if (contentBlock.type === 'video') return Boolean(contentBlock.source);
    if (getProposalFromBlock(contentBlock)) return true;
    if (contentBlock.type === 'tool_result') {
      return isStandaloneToolResult(toolResultClassification, contentBlock);
    }
    return (
      contentBlock.type === 'tool_use' ||
      contentBlock.type === 'thinking' ||
      contentBlock.type === 'plan'
    );
  }

  function isVisibleGroupChild(block: ContentBlock): boolean {
    return (
      isVisibleInResponse(block) &&
      (block.type !== 'tool_result' || isStandaloneToolResult(toolResultClassification, block))
    );
  }

  const streamingCursor = $derived(isStreaming && groupedBlocks.length === 0);
  let lastVisibleTopLevelBlockIndex = $derived.by(() => {
    for (let i = groupedBlocks.length - 1; i >= 0; i--) {
      if (isVisibleTopLevelBlock(groupedBlocks[i])) return i;
    }
    return -1;
  });

  /**
   * Index of the last group child that actually renders. tool_result children
   * are skipped by the group render loop, and text children that are empty
   * after stripping suggested prompts render nothing — a hidden trailing
   * child must not steal the "last block" streaming flag from the final
   * visible one.
   */
  function lastRenderableChildIndex(children: ContentBlock[]): number {
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (!isVisibleGroupChild(child)) continue;
      if (child.type === 'text') {
        const text = child.text || (child as any).content || '';
        if (!parseSuggestedPrompts(text).cleanedContent.trim()) continue;
      }
      return i;
    }
    return -1;
  }
  const reserveToolEntrance = createToolEntranceReservations(operationalPanel, enteredToolKeys);
  function projectWindowItems(...args: Parameters<ReturnType<typeof createWindowItemProjector>>) {
    const animate = isStreaming && areAnimationsEnabled() && !prefersReducedMotion();
    return projectGroupHeaders(
      projectCanonicalItems(...args),
      !sharedResponse || !!responseActivity?.expanded,
    ).map((item) => reserveToolEntrance(item, animate));
  }
  const windowItems = $derived(
    projectWindowItems(groupedBlocks, rowScope, (block, grouped) =>
      grouped ? isVisibleGroupChild(block as ContentBlock) : isVisibleTopLevelBlock(block),
    ),
  );
  // Folded blocks render inside the fold row's details; the rest stay in the main list.
  const foldedWindowItems = $derived.by(() => {
    const fold = turnFold;
    return fold ? windowItems.filter((item) => fold.hidden.has(item.blockIndex)) : [];
  });
  const shownWindowItems = $derived.by(() => {
    const fold = turnFold;
    return fold ? windowItems.filter((item) => !fold.hidden.has(item.blockIndex)) : windowItems;
  });
  // The first folded block has no row above it inside the details to space from.
  const turnFoldDetailsClass = $derived.by(() => {
    const first = groupedBlocks.find(isVisibleTopLevelBlock);
    return first && !isOperationalClusterBlock(first) ? 'pt-4' : '';
  });
  const videoPoster = (block: { metadata?: { poster?: unknown } }) =>
    typeof block.metadata?.poster === 'string' ? block.metadata.poster : undefined;
</script>

{#snippet renderParsedContentBlock(
  parsedBlock: ParsedContent,
  isLastBlock: boolean,
  insetProse = false,
  media: TextBlockMedia | undefined = undefined,
  contentBlockKey = '',
)}
  {#if insetProse && proseInset}
    <div class={proseInsetClass}>
      {@render renderParsedContentBlockBody(
        parsedBlock,
        isLastBlock,
        insetProse,
        media,
        contentBlockKey,
      )}
    </div>
  {:else}
    {@render renderParsedContentBlockBody(
      parsedBlock,
      isLastBlock,
      insetProse,
      media,
      contentBlockKey,
    )}
  {/if}
{/snippet}

{#snippet renderParsedContentBlockBody(
  parsedBlock: ParsedContent,
  isLastBlock: boolean,
  insetProse: boolean,
  media: TextBlockMedia | undefined,
  contentBlockKey: string,
)}
  {#if parsedBlock.type === 'augment_code_snippet'}
    <AugmentCodeSnippet
      code={parsedBlock.content}
      language={parsedBlock.metadata?.language}
      path={parsedBlock.metadata?.path}
      mode={parsedBlock.metadata?.mode}
      onOpenFile={handleOpenFile}
    />
  {:else if parsedBlock.type === 'digest'}
    <DigestCard digest={parsedBlock.content || ''} />
  {:else if parsedBlock.type === 'diff'}
    <ChatDiffViewer diff={parsedBlock.content} filePath={parsedBlock.metadata?.path} />
  {:else if parsedBlock.type === 'commit_message'}
    <div class="commit-message-block p-3 my-2 rounded-md bg-background border border-border">
      <div class="type-caption mb-1.5 font-medium text-subtle" data-chat-commentable="false">
        {m.chat_messageContent_generatedCommitMessage_label()}
      </div>
      <div class="type-code whitespace-pre-wrap text-foreground">
        {parsedBlock.content}
      </div>
    </div>
  {:else if parsedBlock.type === 'diagram'}
    <DiagramPresentation kind="custom">
      <StreamingDiagramRenderer
        diagram={(parsedBlock.metadata?.diagramData as DiagramPrimitive | null) ?? null}
        isStreaming={parsedBlock.metadata?.isStreaming ?? false}
        source={parsedBlock.metadata?.rawSource ?? parsedBlock.content}
        sourceError={parsedBlock.metadata?.diagramError}
        viewResetKey={String(parsedBlock.metadata?.fenceStart ?? '')}
        onBindingClick={handleDiagramBindingClick}
      />
    </DiagramPresentation>
  {:else if parsedBlock.type === 'mermaid'}
    <DiagramPresentation kind="mermaid" rendererOwnsActions>
      <MermaidRenderer
        code={parsedBlock.metadata?.rawSource ?? parsedBlock.content ?? ''}
        isStreaming={parsedBlock.metadata?.isStreaming ?? false}
        showExportButton
      />
    </DiagramPresentation>
  {:else if parsedBlock.type === 'patch' && parsedBlock.metadata?.patchData}
    {@const patchData = parsedBlock.metadata.patchData}
    <PatchBlockContent
      patches={[{ filePath: patchData.filePath, diff: patchData.diff }]}
      label={patchData.description || patchData.filePath}
    />
  {:else if parsedBlock.type === 'detected_scripts' && parsedBlock.metadata?.detectedScriptsData}
    <DetectedScriptsCard scripts={parsedBlock.metadata.detectedScriptsData} />
  {:else if parsedBlock.type === 'workspace_card' && parsedBlock.metadata?.workspaceCardData}
    <ChatWorkspaceCard
      {workspaceId}
      workspaceIds={parsedBlock.metadata.workspaceCardData.workspaceIds}
      refs={parsedBlock.metadata.workspaceCardData.refs}
    />
  {:else if parsedBlock.type === 'nav_link' && parsedBlock.metadata?.navLinkData}
    <NavLink
      canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
      target={parsedBlock.metadata.navLinkData.target}
      label={parsedBlock.metadata.navLinkData.label}
      {workspaceId}
    />
  {:else if parsedBlock.type === 'video' && parsedBlock.metadata?.videoData}
    {@const video = parsedBlock.metadata.videoData}
    <ChatVideoBlock
      {workspaceId}
      {allowFileMedia}
      canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
      source={video.source}
      name={video.name}
      poster={video.poster}
    />
  {:else if parsedBlock.type === 'reference' && parsedBlock.metadata?.referenceData}
    <ChatReferenceBlock
      reference={parsedBlock.metadata.referenceData}
      onOpenFile={handleOpenFile}
    />
  {:else if parsedBlock.type === 'cli' && parsedBlock.metadata?.cliData}
    {@const cliData = parsedBlock.metadata.cliData}
    <ChatCliBlock command={cliData.command} />
  {:else if parsedBlock.type === 'agent_action' && parsedBlock.metadata?.agentActionData}
    <ChatAgentActionBlock goal={parsedBlock.metadata.agentActionData.goal} />
  {:else if parsedBlock.type === 'html'}
    <InlineHtmlBlock
      block={parsedBlock}
      {role}
      {workspaceId}
      {agentId}
      {messageId}
      {contentBlockKey}
    />
  {:else if parsedBlock.type === 'code'}
    <CodeBlock
      code={parsedBlock.content || ''}
      language={parsedBlock.metadata?.language || 'plaintext'}
    />
  {:else if parsedBlock.type === 'text'}
    <div data-assistant-prose={insetProse ? 'streaming-markdown' : undefined}>
      <MarkdownViewer
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={parsedBlock.content || ''}
        isStreaming={isStreaming && isLastBlock}
        {workspaceId}
        taskBlockRenderMode="content"
        chatImageThumbnails
        {media}
        onFileClick={(path, options) => handleOpenFile({ path, ...options })}
      />
    </div>
  {:else}
    <div data-assistant-prose={insetProse ? 'streaming-fallback' : undefined}>
      <MarkdownViewer
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={parsedBlock.content || ''}
        isStreaming={isStreaming && isLastBlock}
        {workspaceId}
        taskBlockRenderMode="content"
        chatImageThumbnails
        {media}
        onFileClick={(path, options) => handleOpenFile({ path, ...options })}
      />
    </div>
  {/if}
{/snippet}

{#snippet renderContentBlock(
  block: ContentBlock,
  parsedKey: string,
  isLastBlock: boolean,
  nested = false,
  adjacentOperationalRow = false,
  reasoningHistory = false,
  searchPath: string | undefined = undefined,
  rowKey: string = parsedKey,
  historyItem: ReasoningHistoryItem | undefined = undefined,
)}
  {@const proposal = getProposalFromBlock(block)}
  {#if proposal !== null}
    {#if proposal && agentId && workspaceId && messageId}
      <InlineProposal {agentId} {workspaceId} {messageId} {proposal} />
    {/if}
  {:else if isNavLinkBlock(block)}
    <div class="w-full" data-chat-commentable="assistant">
      <NavLink
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        target={block.target}
        label={block.label}
        {workspaceId}
      />
    </div>
  {:else if block.type === 'text' && renderedBlockText(block)}
    {@const textContent = renderedBlockText(block)}
    {@const parsedResult = parsedTextBlocks.get(parsedKey) || {
      blocks: [],
      setupScript: null,
    }}
    {@const providerError = completedReply && parseProviderErrorText(textContent)}
    {@const quota = completedReply && parseQuotaReset(textContent, receivedAt)}
    {#if quota}
      <QuotaReset {...quota} inset={nested || !proseInset ? '' : proseInsetClass} />
    {:else if providerError}
      <ProviderErrorReply
        error={providerError}
        {workspaceId}
        class={nested || !proseInset ? '' : proseInsetClass}
      />
    {:else}
      <div class="w-full" data-chat-commentable="assistant">
        <!-- Show setup script card if present (unless hidden) -->
        {#if parsedResult.setupScript && !hideSetupScripts}
          <SetupScriptCard
            name={parsedResult.setupScript.name}
            description={parsedResult.setupScript.description}
            content={parsedResult.setupScript.content}
            onUseScript={onSetupScriptGenerated}
          />
        {/if}
        {#if parsedResult.blocks.length > 0}
          {#each parsedResult.blocks as renderBlock, parsedBlockIndex (`${parsedKey}-parsed-${parsedBlockIndex}`)}
            {@render renderParsedContentBlock(
              renderBlock as ParsedContent,
              isLastBlock && parsedBlockIndex === parsedResult.blocks.length - 1,
              !nested,
              block.media,
              block.id ?? parsedKey,
            )}
          {/each}
        {:else}
          <!-- Only render fallback if text has content after stripping suggested prompts -->
          <!-- (suggested prompts are rendered separately; empty blocks should be hidden) -->
          {@const cleanedText = parseSuggestedPrompts(textContent).cleanedContent}
          {#if cleanedText.trim()}
            <div
              class={nested || !proseInset ? undefined : proseInsetClass}
              data-assistant-prose={nested ? undefined : 'streaming-plain'}
            >
              <MarkdownViewer
                {allowFileMedia}
                canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
                content={cleanedText}
                isStreaming={isStreaming && isLastBlock}
                {workspaceId}
                taskBlockRenderMode="content"
                chatImageThumbnails
                media={block.media}
                onFileClick={(path, options) => handleOpenFile({ path, ...options })}
              />
            </div>
          {/if}
        {/if}
      </div>
    {/if}
  {:else if block.type === 'tool_use'}
    {@const toolBlock = block as ToolUseBlock}
    {@const toolResultBlock = findToolResult(toolResultsMap, toolBlock)}
    {@const resultContent = getToolResultPayload(toolResultBlock)}
    <div class="relative w-full min-w-0" in:enterToolRow|global={toolBlock.id} data-tool-entry>
      <ToolCall
        saved={operationalPanel.state(rowKey, () => ({}))}
        toolUse={toolBlock}
        toolState={toolStates.get(toolBlock.id) || 'running'}
        result={resultContent}
        resultBlock={toolResultBlock}
        {workspaceId}
        {adjacentOperationalRow}
        {agentId}
        {messageId}
      />
      {#if Array.isArray(resultContent)}
        {#each resultContent as nestedBlock, nestedIndex (`${toolBlock.id}-image-${nestedIndex}`)}
          {#if nestedBlock?.type === 'image' && typeof nestedBlock.data === 'string' && typeof nestedBlock.mimeType === 'string'}
            <ChatImageBlock
              data={nestedBlock.data}
              mimeType={nestedBlock.mimeType}
              alt={m.chat_chatMessage_attachedImage_alt({ number: String(nestedIndex + 1) })}
            />
          {:else if nestedBlock?.type === 'video' && nestedBlock.source}
            <ChatVideoBlock
              {workspaceId}
              {allowFileMedia}
              canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
              source={nestedBlock.source}
              name={nestedBlock.fileName}
              poster={videoPoster(nestedBlock)}
            />
          {/if}
        {/each}
      {/if}
    </div>
  {:else if block.type === 'tool_result' && isStandaloneToolResult(toolResultClassification, block)}
    {@const resultPresentation = getStandaloneToolResultPresentation(block)}
    <div class="border border-border rounded-md" data-chat-commentable="assistant">
      <div class="px-3 py-2 bg-muted/50 border-b border-border" data-chat-commentable="false">
        <span class="type-caption text-subtle">{m.chat_messageContent_toolResult_label()}</span>
      </div>
      <div class="p-3" data-tool-result-payload data-chat-search-block-path={searchPath}>
        {#if typeof resultPresentation.payload === 'string'}
          <CodeBlock code={resultPresentation.payload} />
        {:else if Array.isArray(resultPresentation.payload)}
          <OperationalWindow
            scope={`${rowScope}:result:${rowKey}`}
            items={projectWindowItems(
              resultPresentation.payload as ContentBlock[],
              `${rowScope}:result:${rowKey}`,
              () => true,
            )}
          >
            {#snippet row(nestedItem)}
              {@const nestedBlock = nestedItem.block as ContentBlock}
              {#if nestedBlock.type === 'text' && nestedBlock.text}
                <div class="w-full">
                  <MarkdownViewer
                    {allowFileMedia}
                    canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
                    content={nestedBlock.text}
                    {workspaceId}
                    taskBlockRenderMode="content"
                    chatImageThumbnails
                    onFileClick={(path, options) => handleOpenFile({ path, ...options })}
                  />
                </div>
              {:else if nestedBlock.type === 'image' && nestedBlock.data && nestedBlock.mimeType}
                <ChatImageBlock
                  data={nestedBlock.data}
                  mimeType={nestedBlock.mimeType}
                  alt={m.chat_messageContent_toolResultImage_alt()}
                />
              {:else if nestedBlock.type === 'video' && nestedBlock.source}
                <ChatVideoBlock
                  {workspaceId}
                  {allowFileMedia}
                  canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
                  source={nestedBlock.source}
                  name={nestedBlock.fileName}
                  poster={videoPoster(nestedBlock)}
                />
              {:else if nestedBlock.type === 'tool_use'}
                {@const nestedToolBlock = nestedBlock as ToolUseBlock}
                {@const nestedToolResult = findToolResult(toolResultsMap, nestedToolBlock)}
                {@const nestedToolState = toolStates.get(nestedToolBlock.id) || 'completed'}
                {@const nestedResultContent = getToolResultPayload(nestedToolResult)}
                <ToolCall
                  {agentId}
                  saved={operationalPanel.state(nestedItem.key, () => ({}))}
                  toolUse={nestedToolBlock}
                  toolState={nestedToolState}
                  result={nestedResultContent}
                  {workspaceId}
                />
              {/if}
            {/snippet}
          </OperationalWindow>
        {/if}
      </div>
    </div>
  {:else if block.type === 'plan' && block.entries}
    <ExecutionPlanCard entries={block.entries} />
  {:else if block.type === 'thinking'}
    <!-- Daemon-emitted thinking blocks carry `text` (PROTOCOL §7.1); the legacy
         <think>-tag parser path in messageParser emits `content`. -->
    {#if reasoningHistory}
      <ReasoningHistoryBlock
        item={historyItem}
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={getContentBlockText(block) || m.chat_shared_processing_fallback()}
        isStreaming={isStreaming && isLastBlock}
        {workspaceId}
        {adjacentOperationalRow}
      />
    {:else}
      <ThinkingBlock
        forceExpanded={!!sharedResponse}
        {searchPath}
        saved={operationalPanel.state(rowKey, () => ({}))}
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={getContentBlockText(block) || m.chat_shared_processing_fallback()}
        isStreaming={isStreaming && isLastBlock}
        {workspaceId}
        {adjacentOperationalRow}
      />
    {/if}
  {:else if block.type === 'image' && (block.data || block.dataTruncated) && block.mimeType}
    <ChatImageBlock
      data={block.data}
      mimeType={block.mimeType}
      width={block.width}
      height={block.height}
      dataTruncated={block.dataTruncated === true}
      dataIsThumbnail={block.dataIsThumbnail === true}
      hydrationLoading={imageHydrationLoading(block.id)}
      onHydrate={agentId && messageId && block.id ? () => hydrateImageBlock(block.id) : undefined}
    />
  {:else if block.type === 'video' && block.source}
    <ChatVideoBlock
      {workspaceId}
      {allowFileMedia}
      canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
      source={block.source}
      name={block.fileName}
      poster={videoPoster(block)}
    />
  {/if}
{/snippet}

{#snippet renderResponseGroupChild(
  group: ContentBlockGroup,
  groupIndex: number,
  childBlock: ContentBlock,
  childIndex: number,
  nested: boolean = true,
  item: WindowItem,
)}
  {@const boundary = getResponseGroupChildBoundary(
    groupedBlocks,
    groupIndex,
    childIndex,
    isVisibleTopLevelBlock,
    isVisibleGroupChild,
  )}
  {@const reasoningSectionStart = isNestedReasoningSectionStart(group, childIndex)}
  {@const reasoningSectionBoundary = isNestedReasoningSectionBoundary(
    group,
    childIndex,
    isVisibleGroupChild,
  )}
  <div
    class="content-block content-block--{childBlock.type} {item.fragment > 0
      ? ''
      : reasoningSectionBoundary
        ? NESTED_REASONING_SECTION_SEAM_CLASS
        : getOperationalClusterSpacingClass(
            boundary,
            boundary.length - 1,
            undefined,
            group.isReasoningPhase,
          )} {nested
      ? isOperationalClusterBlock(childBlock)
        ? OPERATIONAL_GROUP_CHILD_ROW_CLASS
        : OPERATIONAL_GROUP_CHILD_CONTENT_CLASS
      : ''}"
    style:padding-left={nested && !isOperationalClusterBlock(childBlock)
      ? 'calc(var(--operational-row-inline-padding) + var(--operational-leading-slot-size) + var(--operational-leading-gap))'
      : undefined}
    data-message-content-block={childBlock.type}
    data-chat-search-block-path={childBlock.type === 'tool_result'
      ? undefined
      : chatSearchBlockPath(groupIndex, childIndex)}
    data-response-work={workMark(childBlock, true)}
    data-response-work-row={workMark(childBlock)}
    data-response-group-child
    data-reasoning-section-start={reasoningSectionStart || undefined}
    data-reasoning-section-boundary={reasoningSectionBoundary || undefined}
  >
    {@render renderContentBlock(
      childBlock,
      `${groupIndex}-${childIndex}`,
      group.isStreaming &&
        groupIndex === groupedBlocks.length - 1 &&
        childIndex === lastRenderableChildIndex(group.children),
      nested,
      item.fragment > 0 ||
        isAdjacentOperationalClusterRow(group.children, childIndex, isVisibleGroupChild),
      group.isReasoningPhase,
      chatSearchBlockPath(groupIndex, childIndex),
      item.key,
      item.historyItem,
    )}
  </div>
{/snippet}

{#snippet renderWindowItem(item: WindowItem, admitted: boolean)}
  {@const block = item.block}
  {@const blockIndex = item.blockIndex}
  {#if block.type === 'content_group' && sharedResponse && !responseActivity?.expanded}
    <OperationalWindow
      scope={`${rowScope}:group:${item.key}`}
      items={projectWindowItems(
        block.children,
        rowScope,
        (child) =>
          child.type === 'content_group' ? isVisibleInResponse(child) : isVisibleGroupChild(child),
        block,
        blockIndex,
        false,
      )}
      row={renderWindowItem}
    />
  {:else if block.type === 'content_group'}
    {@const group = block}
    <div
      class="content-block content-block--group {getOperationalClusterSpacingClass(
        groupedBlocks,
        blockIndex,
        isVisibleTopLevelBlock,
      )}"
      data-message-content-block="content_group"
      use:animateIn={{ animate: isStreaming, key: blockKeys[blockIndex] }}
    >
      <ResponseGroup
        headerAdmitted={admitted}
        headerHeight={operationalPanel.summaryHeight(item.key)}
        saved={operationalPanel.state(item.key, () => ({}))}
        name={group.name}
        isStreaming={group.isStreaming}
        isTerminal={blockIndex === lastVisibleTopLevelBlockIndex}
        {isLastConversationMessage}
        blocks={group.children.filter(isVisibleGroupChild)}
        searchPath={chatSearchBlockPath(blockIndex)}
        reasoningPhase={group.isReasoningPhase}
        collapsedRun={group.collapsedRun}
        forceExpanded={!!sharedResponse}
        adjacentOperationalRow={isAdjacentOperationalClusterRow(
          groupedBlocks,
          blockIndex,
          isVisibleTopLevelBlock,
        )}
      >
        {#snippet children()}
          <OperationalWindow
            scope={`${rowScope}:group:${item.key}`}
            items={projectWindowItems(
              group.children,
              rowScope,
              (block) => block.type === 'content_group' || isVisibleGroupChild(block),
              group,
              blockIndex,
            )}
            row={renderWindowItem}
          />
        {/snippet}
      </ResponseGroup>
    </div>
  {:else if item.group && item.childIndex !== undefined}
    {@render renderResponseGroupChild(
      item.group,
      blockIndex,
      block as ContentBlock,
      item.childIndex,
      item.nested,
      item,
    )}
  {:else}
    <div
      class="content-block content-block--{isNavLinkBlock(block as ContentBlock)
        ? 'nav-link'
        : block.type} {item.fragment > 0
        ? ''
        : getOperationalClusterSpacingClass(groupedBlocks, blockIndex, isVisibleTopLevelBlock)}"
      data-operational-cluster-row={isOperationalClusterBlock(block) ? block.type : undefined}
      data-response-work={workMark(block, true)}
      data-response-work-row={workMark(block)}
      data-message-content-block={block.type}
      data-chat-search-block-path={block.type === 'text' || block.type === 'thinking'
        ? chatSearchBlockPath(blockIndex)
        : undefined}
      use:animateIn={{
        animate: isStreaming && block.type !== 'tool_use',
        key: blockKeys[blockIndex],
      }}
    >
      {@render renderContentBlock(
        block as ContentBlock,
        String(blockIndex),
        blockIndex === groupedBlocks.length - 1,
        false,
        item.fragment > 0 ||
          isAdjacentOperationalClusterRow(groupedBlocks, blockIndex, isVisibleTopLevelBlock),
        false,
        chatSearchBlockPath(blockIndex),
        item.key,
        item.historyItem,
      )}
    </div>
  {/if}
{/snippet}

<div
  class="relative flex flex-col gap-0 {sharedResponse && proseInset === 'message'
    ? REQUEST_OPERATIONAL_GUTTER_CLASS
    : ''}"
  class:streaming={isStreaming}
  style="contain: layout style paint;"
  data-tool-executing={[...toolStates.values()].some((s) => s === 'running')}
  data-operational-stack
  data-operational-stack-empty={windowItems.length || streamingCursor ? undefined : ''}
>
  {#if turnFold}
    <TurnFoldRow
      durationMs={turnFold.durationMs}
      saved={turnFoldSaved}
      bind:expanded={turnFoldExpanded}
      detailsClass={turnFoldDetailsClass}
      settle={sawStreaming}
    >
      {#snippet details()}
        <OperationalWindow
          scope={`${rowScope}:turn-fold`}
          items={foldedWindowItems}
          row={renderWindowItem}
        />
      {/snippet}
    </TurnFoldRow>
  {/if}
  <OperationalWindow items={shownWindowItems} scope={rowScope} row={renderWindowItem} />

  <!-- Show streaming cursor if streaming but no content yet -->
  {#if streamingCursor}
    <div class="w-full {proseInset ? proseInsetClass : ''}" data-assistant-prose="streaming-empty">
      <MarkdownViewer
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content=""
        isStreaming={true}
        {workspaceId}
        taskBlockRenderMode="content"
      />
    </div>
  {/if}
</div>

<style>
  [data-response-work] :global(.markdown-viewer),
  [data-response-work] :global(.markdown-content) {
    color: hsl(var(--muted-foreground));
  }

  /* PERF: Content blocks use containment for rendering isolation */
  .content-block {
    contain: layout style;
  }

  /* PERF: Tool use blocks are heavier - use stricter containment */
  .content-block--tool_use {
    contain: layout style paint;
  }

  @keyframes slideUpIn {
    from {
      transform: translateY(24px);
    }
    to {
      transform: translateY(0);
    }
  }

  .content-block--animate-in {
    animation: slideUpIn var(--spring-slow) var(--spring-slow-ease) both;
  }

  @container style(--motion-reduced: 1) {
    .content-block--animate-in {
      animation: none;
    }
  }
</style>
