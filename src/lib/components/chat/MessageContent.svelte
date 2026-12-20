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
  import type { ContentBlock, ToolUseBlock, MessageRole } from '$shared/types';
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
  import { prepareMessageBlocks, renderedBlockText } from './prepare-message-blocks';
  import { getResponseActivityContext } from './response-activity-context';
  import { MESSAGE_PROSE_INSET_CLASS, type AssistantProseInset } from './user-message-surface';
  import { getResponseVisibleLeaves, isVisibleResponseBlock } from './response-activity';
  import { getProposalFromBlock } from '$shared/types/proposal-resource';
  import { getContentBlockText } from '$shared/utils/content-block-helpers';
  import type { DiagramPrimitive } from '$shared/types/notes-primitives';
  import ToolCall from './ToolCall.svelte';
  import ThinkingBlock from './ThinkingBlock.svelte';
  import ReasoningHistoryBlock from './ReasoningHistoryBlock.svelte';
  import ExecutionPlanCard from './ExecutionPlanCard.svelte';
  import CodeBlock from '$lib/components/editor/CodeBlock.svelte';
  import InlineHtmlBlock from '$features/inline-html/InlineHtmlBlock.svelte';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import ProviderErrorReply from './ProviderErrorReply.svelte';
  import { parseProviderErrorText } from './failure-text';
  import AugmentCodeSnippet from '$lib/components/editor/AugmentCodeSnippet.svelte';
  import ChatDiffViewer from './ChatDiffViewer.svelte';
  import { PatchBlockContent } from '$features/file-tracking/components/diff';
  import DigestCard from './DigestCard.svelte';
  import DetectedScriptsCard from './DetectedScriptsCard.svelte';
  import ChatWorkspaceCard from './ChatWorkspaceCard.svelte';
  import ChatImageBlock from './ChatImageBlock.svelte';
  import ChatVideoBlock from './ChatVideoBlock.svelte';
  import ChatReferenceBlock from './ChatReferenceBlock.svelte';
  import StreamingDiagramRenderer from '$lib/components/diagrams/StreamingDiagramRenderer.svelte';
  import DiagramPresentation from '$lib/components/diagrams/DiagramPresentation.svelte';
  import MermaidRenderer from '$lib/components/markdown/MermaidRenderer.svelte';
  import ChatCliBlock from './ChatCliBlock.svelte';
  import ChatAgentActionBlock from './ChatAgentActionBlock.svelte';
  import InlineProposal from './proposals/InlineProposal.svelte';
  import {
    parseAgentMessage,
    parseSuggestedPrompts,
    groupParsedBlocks,
    filterWorkspaceCardsCoveredByIds,
    type ParsedContent,
    type RenderBlock,
    type ContentBlockGroup,
    type RenderContentBlock,
  } from '$lib/utils/messageParser';
  import ResponseGroup from './ResponseGroup.svelte';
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
    getResponseGroupChildBoundary,
    isNestedReasoningSectionBoundary,
    isNestedReasoningSectionStart,
  } from './response-group-blocks';
  import { chatSearchBlockPath } from './chat-search';
  import NavLink from './NavLink.svelte';

  import { createLogger } from '$lib/utils/client-logger';
  import { fly } from '$lib/motion';
  import { m } from '$shared/paraglide/messages.js';

  import {
    openWorkspaceFile,
    openWorkspaceNote,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { canOpenAgentPath } from './agent-path-actions';
  import {
    selectAgentAllowFileMedia,
    selectAgentRendersReasoningAsText,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { store as appStore } from '$store/renderer/store';

  const logger = createLogger('MessageContent');

  interface Props {
    content: ContentBlock[];
    /** Align reply prose with the request column while retaining tool-row columns. */
    proseInset?: AssistantProseInset;
    isStreaming?: boolean;
    workspaceId?: string;
    role?: MessageRole;
    /** Agent session id; with `messageId`, enables lazy block hydration (§5.5). */
    agentId?: string;
    /** Persisted message id owning `content` (hydration fetch/merge key). */
    messageId?: string;
    /** True when this message is the conversation's final assistant message. */
    isLastConversationMessage?: boolean;
  }

  let {
    content,
    proseInset = true,
    isStreaming = false,
    workspaceId,
    role = 'assistant',
    agentId,
    messageId,
    isLastConversationMessage = false,
  }: Props = $props();
  const responseActivity = getResponseActivityContext();
  const proseInsetClass = $derived(
    responseActivity?.flushProse
      ? 'min-w-0 max-w-full'
      : proseInset === 'message'
        ? MESSAGE_PROSE_INSET_CLASS
        : OPERATIONAL_ASSISTANT_PROSE_INSET_CLASS,
  );
  const allowFileMedia$ = $derived(selectAgentAllowFileMedia(agentId ?? ''));
  const allowFileMedia = $derived(!agentId || $allowFileMedia$);
  const reasoningAsText$ = $derived(selectAgentRendersReasoningAsText(agentId ?? ''));

  const operationalPanel = useOperationalPanel();
  const rendererId = $props.id();
  const rowScope = $derived(messageId ?? rendererId);
  const projectCanonicalItems = $derived(
    operationalPanel.state(`projection:${rowScope}`, () => ({
      project: createWindowItemProjector(),
    })).project,
  );
  function projectWindowItems(...args: Parameters<ReturnType<typeof createWindowItemProjector>>) {
    return projectGroupHeaders(
      projectCanonicalItems(...args),
      !sharedResponse || !!responseActivity?.expanded,
    );
  }

  // Lazy full-block hydration (§5.5 slim projection →
  // agent.getMessageBlock): substitute cached full blocks for slim-truncated
  // ones before any downstream derivation. Init-time subscription (agentId is
  // stable per component instance); under-budget content passes through with
  // referential identity intact.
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

  const reasoningAsText = $derived(
    responseActivity?.enabled ? (responseActivity.reasoningAsText ?? false) : $reasoningAsText$,
  );

  // One shared preparation step (also used by chat search) so search block
  // paths always address the rendered rows.
  const blocks = $derived(
    prepareMessageBlocks(hydratedContent, {
      role,
      workspaceId,
      isStreaming,
      reasoningAsText,
    }),
  );

  // Group content blocks by <group:Name> tags at the ContentBlock level.
  // The classic transcript (Condensed conversation off) groups tool runs on its own.
  const collapseToolRuns$ = selectCollapseToolRuns();
  const condensed$ = selectCondensedConversation();
  const sharedResponse = $derived(role === 'assistant' && responseActivity?.enabled);
  const groupedBlocks = $derived(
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
          responseActivity?.isAnswerMessage?.(messageId) ??
            messageId === responseActivity?.answerMessageId,
          messageId === responseActivity?.latestToolMessageId,
        )
      : undefined,
  );

  const isVisibleInResponse = (block: RenderContentBlock) =>
    isVisibleResponseBlock(block, responseLeaves);

  function isVisibleGroupChild(block: RenderContentBlock): boolean {
    return (
      isVisibleInResponse(block) &&
      (block.type !== 'tool_result' ||
        isStandaloneToolResult(toolResultClassification, block as ContentBlock))
    );
  }

  const toolResultClassification = $derived.by(() => classifyToolResults(groupedBlocks));
  const toolResultsMap = $derived(toolResultClassification.resultsMap);

  // Compute tool states based on results
  const toolStates = $derived.by(() => {
    const states = new Map<string, 'running' | 'completed' | 'error'>();
    for (const block of blocks) {
      if (block.type === 'tool_use') {
        const toolBlock = block as ToolUseBlock;
        const result = findToolResult(toolResultsMap, toolBlock);
        states.set(toolBlock.id, resolveToolState(toolBlock, result, isStreaming));
      }
    }
    return states;
  });

  // Collect from the source content so a bulk-op proposal's covered workspace
  // cards stay suppressed and do not duplicate the inline proposal's list.
  const bulkProposalWorkspaceIds = $derived.by(() =>
    collectBulkProposalWorkspaceIds(hydratedContent),
  );

  // Pre-compute parsed content for all text blocks - memoized via $derived
  // This avoids calling parseAgentMessage in the template loop on every render
  // Keys are "blockIndex" for top-level text blocks and "blockIndex-childIndex" for children inside groups
  const parsedContentMap = $derived.by(() => {
    if (isStreaming) return new Map<string, RenderBlock[]>();

    const map = new Map<string, RenderBlock[]>();
    groupedBlocks.forEach((block, index) => {
      if (block.type === 'text') {
        const text = renderedBlockText(block as ContentBlock);
        if (text) {
          const { cleanedContent } = parseSuggestedPrompts(text);
          const parsed = parseAgentMessage(cleanedContent, workspaceId, { isStreaming });
          map.set(
            String(index),
            filterWorkspaceCardsCoveredByIds(groupParsedBlocks(parsed), bulkProposalWorkspaceIds),
          );
        }
      } else if (block.type === 'content_group') {
        const group = block as ContentBlockGroup;
        group.children.forEach((child, childIndex) => {
          const childText = child.type === 'text' ? renderedBlockText(child) : '';
          if (childText) {
            const { cleanedContent } = parseSuggestedPrompts(childText);
            const parsed = parseAgentMessage(cleanedContent, workspaceId, { isStreaming });
            map.set(
              `${index}-${childIndex}`,
              filterWorkspaceCardsCoveredByIds(groupParsedBlocks(parsed), bulkProposalWorkspaceIds),
            );
          }
        });
      }
    });
    return map;
  });

  // Handle file opening
  function handleOpenFile(detail: {
    path: string;
    line?: number;
    openInAdjacentPanel?: boolean;
    sourcePanelId?: string;
  }) {
    logger.info('Opening file from message content', detail);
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

  // Handle diagram binding clicks (file, note, etc.)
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

  type NavLinkBlock = ContentBlock & {
    kind?: 'nav-link';
    target: string;
    label?: string;
  };

  function isNavLinkBlock(block: ContentBlock): block is NavLinkBlock {
    const candidate = block as NavLinkBlock;
    return (
      (candidate.kind === 'nav-link' || candidate.type === 'nav-link') &&
      typeof candidate.target === 'string'
    );
  }

  function addBulkProposalWorkspaceIds(block: ContentBlock, ids: Set<string>) {
    const proposal = getProposalFromBlock(block);
    if (proposal?.kind !== 'bulk-op') return;
    if (
      proposal.payload.operation !== 'workspace.bulkArchive' &&
      proposal.payload.operation !== 'workspace.bulkDelete'
    ) {
      return;
    }

    proposal.payload.ids.forEach((id: string) => ids.add(id));
  }

  function collectBulkProposalWorkspaceIds(blocks: RenderContentBlock[]): Set<string> {
    const ids = new Set<string>();
    blocks.forEach((block) => {
      if (block.type === 'content_group') {
        (block as ContentBlockGroup).children.forEach((child) =>
          addBulkProposalWorkspaceIds(child, ids),
        );
      } else {
        addBulkProposalWorkspaceIds(block as ContentBlock, ids);
      }
    });
    return ids;
  }

  function isVisibleTopLevelBlock(block: RenderContentBlock): boolean {
    if (!isVisibleInResponse(block)) return false;
    if (block.type === 'content_group') return true;
    const contentBlock = block as ContentBlock;
    if (isNavLinkBlock(contentBlock)) {
      return true;
    }
    if (contentBlock.type === 'text') {
      const text = contentBlock.text || (contentBlock as any).content || '';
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
    return contentBlock.type === 'tool_use' || contentBlock.type === 'thinking';
  }

  const lastVisibleTopLevelBlockIndex = $derived.by(() => {
    for (let i = groupedBlocks.length - 1; i >= 0; i--) {
      if (isVisibleTopLevelBlock(groupedBlocks[i])) return i;
    }
    return -1;
  });
  const windowItems = $derived(projectWindowItems(groupedBlocks, rowScope, isVisibleGroupChild));
</script>

{#snippet renderParsedContentBlock(
  parsedBlock: ParsedContent,
  insetProse = false,
  media: TextBlockMedia | undefined = undefined,
  contentBlockKey = '',
)}
  {#if insetProse && proseInset}
    <div class={proseInsetClass}>
      {@render renderParsedContentBlockBody(parsedBlock, insetProse, media, contentBlockKey)}
    </div>
  {:else}
    {@render renderParsedContentBlockBody(parsedBlock, insetProse, media, contentBlockKey)}
  {/if}
{/snippet}

{#snippet renderParsedContentBlockBody(
  parsedBlock: ParsedContent,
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
  {:else if parsedBlock.type === 'patch' && parsedBlock.metadata?.patchData}
    {@const patchData = parsedBlock.metadata.patchData}
    <PatchBlockContent
      patches={[{ filePath: patchData.filePath, diff: patchData.diff }]}
      label={patchData.description || patchData.filePath}
    />
  {:else if parsedBlock.type === 'reference' && parsedBlock.metadata?.referenceData}
    <ChatReferenceBlock
      reference={parsedBlock.metadata.referenceData}
      onOpenFile={handleOpenFile}
    />
  {:else if parsedBlock.type === 'cli' && parsedBlock.metadata?.cliData}
    <ChatCliBlock command={parsedBlock.metadata.cliData.command} />
  {:else if parsedBlock.type === 'agent_action' && parsedBlock.metadata?.agentActionData}
    <ChatAgentActionBlock goal={parsedBlock.metadata.agentActionData.goal} />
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
  {:else if parsedBlock.type === 'digest'}
    <DigestCard digest={parsedBlock.content || ''} />
  {:else if parsedBlock.type === 'mermaid'}
    <DiagramPresentation kind="mermaid" rendererOwnsActions>
      <MermaidRenderer
        code={parsedBlock.metadata?.rawSource ?? parsedBlock.content ?? ''}
        isStreaming={parsedBlock.metadata?.isStreaming ?? false}
        showExportButton
      />
    </DiagramPresentation>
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
  {:else}
    <div data-assistant-prose={insetProse ? 'static-markdown' : undefined}>
      <MarkdownViewer
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={parsedBlock.content || ''}
        {isStreaming}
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
  blockIndex: number,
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
    <div
      class="w-full"
      data-chat-commentable="assistant"
      in:fly={{ axis: 'y', distance: 10, tier: 'moderate' }}
    >
      <NavLink
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        target={block.target}
        label={block.label}
        {workspaceId}
      />
    </div>
  {:else if block.type === 'text' && renderedBlockText(block)}
    {@const blockText = renderedBlockText(block)}
    {@const parsedContent = parsedContentMap.get(parsedKey) || []}
    {@const providerError =
      role === 'assistant' && !isStreaming ? parseProviderErrorText(blockText) : null}
    <div
      class="w-full"
      data-chat-commentable={providerError ? undefined : 'assistant'}
      in:fly={{ axis: 'y', distance: 10, tier: 'moderate' }}
    >
      {#if providerError}
        <ProviderErrorReply
          error={providerError}
          {workspaceId}
          class={nested || !proseInset ? '' : proseInsetClass}
        />
      {:else if isStreaming}
        <!-- During streaming, use simple text display to avoid expensive markdown processing -->
        <div
          class="streaming-text whitespace-pre-wrap {nested || !proseInset ? '' : proseInsetClass}"
          data-assistant-prose={nested ? undefined : 'static-streaming'}
        >
          {blockText}
        </div>
      {:else if parsedContent.length > 0}
        <!-- Render parsed content blocks -->
        {#each parsedContent as renderBlock, parsedBlockIndex (`${parsedKey}-parsed-${parsedBlockIndex}`)}
          {@render renderParsedContentBlock(
            renderBlock as ParsedContent,
            !nested,
            block.media,
            block.id ?? parsedKey,
          )}
        {/each}
      {:else}
        <!-- Only render fallback if text has content after stripping suggested prompts -->
        {@const cleanedText = parseSuggestedPrompts(blockText).cleanedContent}
        {#if cleanedText.trim()}
          <div
            class={nested || !proseInset ? undefined : proseInsetClass}
            data-assistant-prose={nested ? undefined : 'static-fallback'}
          >
            <MarkdownViewer
              {allowFileMedia}
              canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
              content={cleanedText}
              {isStreaming}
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
  {:else if block.type === 'image' && (block.data || block.dataTruncated) && block.mimeType}
    <div class="w-full" in:fly={{ axis: 'y', distance: 10, tier: 'moderate' }}>
      <ChatImageBlock
        data={block.data}
        mimeType={block.mimeType}
        width={block.width}
        height={block.height}
        dataTruncated={block.dataTruncated === true}
        dataIsThumbnail={block.dataIsThumbnail === true}
        hydrationLoading={imageHydrationLoading(block.id)}
        onHydrate={agentId && messageId && block.id ? () => hydrateImageBlock(block.id) : undefined}
        tooLarge={block.servedTruncation !== undefined}
      />
    </div>
  {:else if block.type === 'video' && block.source}
    <ChatVideoBlock
      {workspaceId}
      {allowFileMedia}
      canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
      source={block.source}
      name={block.fileName}
      poster={typeof block.metadata?.poster === 'string' ? block.metadata.poster : undefined}
    />
  {:else if block.type === 'tool_use'}
    {@const toolBlock = block as ToolUseBlock}
    {@const toolResult = findToolResult(toolResultsMap, toolBlock)}
    {@const toolState = toolStates.get(toolBlock.id) || 'completed'}
    {@const resultContent = getToolResultPayload(toolResult)}
    <div class="w-full" in:fly={{ axis: 'y', distance: 10, tier: 'moderate' }}>
      <ToolCall
        saved={operationalPanel.state(rowKey, () => ({}))}
        toolUse={toolBlock}
        {toolState}
        result={resultContent}
        resultBlock={toolResult}
        {workspaceId}
        {adjacentOperationalRow}
        {agentId}
        {messageId}
      />
    </div>
  {:else if block.type === 'tool_result' && isStandaloneToolResult(toolResultClassification, block)}
    {@const resultPresentation = getStandaloneToolResultPresentation(block)}
    <div
      class="border border-border rounded-md"
      data-chat-commentable="assistant"
      in:fly={{ axis: 'y', distance: 10, tier: 'moderate' }}
    >
      <div class="px-3 py-2 bg-muted/50 border-b border-border" data-chat-commentable="false">
        <span class="type-caption text-subtle">{m.chat_messageContent_toolResult_label()}</span>
      </div>
      <div class="p-3" data-tool-result-payload data-chat-search-block-path={searchPath}>
        {#if typeof resultPresentation.payload === 'string'}
          <CodeBlock code={resultPresentation.payload} />
        {:else if Array.isArray(resultPresentation.payload)}
          <!-- Recursively render nested content blocks -->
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
                  poster={typeof nestedBlock.metadata?.poster === 'string'
                    ? nestedBlock.metadata.poster
                    : undefined}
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
    {#if reasoningHistory}
      <ReasoningHistoryBlock
        item={historyItem}
        {allowFileMedia}
        canOpenFile={() => canOpenAgentPath(appStore.state, agentId)}
        content={getContentBlockText(block) || m.chat_shared_processing_fallback()}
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
        isStreaming={isStreaming && !nested && blockIndex === groupedBlocks.length - 1}
        {workspaceId}
        {adjacentOperationalRow}
      />
    {/if}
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
    class={`${
      item.fragment > 0
        ? ''
        : reasoningSectionBoundary
          ? NESTED_REASONING_SECTION_SEAM_CLASS
          : getOperationalClusterSpacingClass(
              boundary,
              boundary.length - 1,
              undefined,
              group.isReasoningPhase,
            )
    } ${
      nested
        ? isOperationalClusterBlock(childBlock)
          ? OPERATIONAL_GROUP_CHILD_ROW_CLASS
          : proseInset === true
            ? OPERATIONAL_GROUP_CHILD_CONTENT_CLASS
            : 'min-w-0 max-w-full'
        : ''
    }`}
    style:padding-left={proseInset === true && nested && !isOperationalClusterBlock(childBlock)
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
      groupIndex,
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
        isVisibleGroupChild,
        block,
        blockIndex,
        false,
      )}
      row={renderWindowItem}
    />
  {:else if block.type === 'content_group'}
    {@const group = block}
    <div
      class={getOperationalClusterSpacingClass(groupedBlocks, blockIndex, isVisibleTopLevelBlock)}
      data-operational-cluster-row={block.type}
      data-message-content-block={block.type}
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
      class={item.fragment > 0
        ? ''
        : getOperationalClusterSpacingClass(groupedBlocks, blockIndex, isVisibleTopLevelBlock)}
      data-operational-cluster-row={isOperationalClusterBlock(block) ? block.type : undefined}
      data-response-work={workMark(block, true)}
      data-response-work-row={workMark(block)}
      data-message-content-block={block.type}
      data-chat-search-block-path={block.type === 'text' || block.type === 'thinking'
        ? chatSearchBlockPath(blockIndex)
        : undefined}
    >
      {@render renderContentBlock(
        block as ContentBlock,
        String(blockIndex),
        blockIndex,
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
  class="flex flex-col gap-0 {sharedResponse && proseInset === 'message'
    ? REQUEST_OPERATIONAL_GUTTER_CLASS
    : ''}"
  style="contain: layout style paint;"
  data-operational-stack
>
  <OperationalWindow items={windowItems} scope={rowScope} row={renderWindowItem} />
</div>

<style>
  [data-response-work] :global(.markdown-viewer),
  [data-response-work] :global(.markdown-content) {
    color: hsl(var(--muted-foreground));
  }
</style>
