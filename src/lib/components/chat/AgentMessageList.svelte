<script lang="ts">
  import { extractAllContent, type AgentMessage, type Workspace } from '$shared/types';
  import ChatMessage from './ChatMessage.svelte';
  import StreamingMessageContent from './StreamingMessageContent.svelte';
  import InterruptionNotice from './InterruptionNotice.svelte';
  import ModelChangeNotice from './ModelChangeNotice.svelte';
  import EffortChangeNotice from './EffortChangeNotice.svelte';
  import DiscussionRequestNotice from './DiscussionRequestNotice.svelte';
  import BlockerReportNotice from './BlockerReportNotice.svelte';
  import TurnFailureNotice from './TurnFailureNotice.svelte';
  import QuestionsDismissedNotice from './QuestionsDismissedNotice.svelte';
  import SecretRequestNotice from './secrets/SecretRequestNotice.svelte';
  import { getSecretRequestNotice } from './secrets/secret-request-notice';
  import AutoUnarchivedNotice from './AutoUnarchivedNotice.svelte';
  import ProviderRehomedNotice from './ProviderRehomedNotice.svelte';
  import { getModelChangeNotice } from './model-change-notice';
  import { getEffortChangeNotice } from './effort-change-notice';
  import { getAttentionNotice } from './attention-notice';
  import { getQuestionsDismissedNotice } from './questions-dismissed-notice';
  import { getAutoUnarchivedNotice } from './auto-unarchived-notice';
  import { getProviderRehomedNotice } from './rehome-notice';
  import ProviderFailoverNotice from './ProviderFailoverNotice.svelte';
  import { getProviderSwitchNotice } from './provider-failover-notice';
  import { crispOut, spring, springIn } from '$lib/motion';
  import { m } from '$shared/paraglide/messages.js';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import { extractSearchableContent } from './chat-search';
  import { replyCopyText } from './reply-copy-text';

  interface Props {
    messages?: AgentMessage[];
    isStreaming?: boolean;
    streamingContent?: any;
    searchQuery?: string;
    currentSearchIndex?: number;
    searchResults?: string[];
    showInitStatus?: boolean;
    initializationStatus?: string | null;
    enableTransitions?: boolean;
    animationDuration?: number;
    onCopy?: (content: string) => void;
    workspaceId?: string;
    /** Owning workspace; its `ownerPrincipalId` gates the collaborator preamble strip. */
    workspace?: Workspace | null;
  }

  let {
    messages = [],
    isStreaming = false,
    streamingContent = null,
    searchQuery = '',
    currentSearchIndex = 0,
    searchResults = [],
    showInitStatus = false,
    initializationStatus = null,
    enableTransitions = true,
    animationDuration = spring.slow.settleMs,
    onCopy,
    workspaceId,
    workspace = null,
  }: Props = $props();

  // Transcript notices label profiles from the owning workspace's catalog.
  const owningWorkspaceId = $derived(
    workspaceId ?? (workspace?.id ? String(workspace.id) : undefined),
  );

  // PERF: Cache for filtered messages to avoid re-filtering on unrelated updates
  // Keyed by message count + search query + owner principal (it changes which
  // preamble text is searchable) to invalidate when relevant data changes
  let lastFilterKey = '';
  let cachedFilteredMessages: AgentMessage[] = [];

  // Computed - with memoization for performance
  const filteredMessages = $derived.by(() => {
    // Early return if no search query - avoid filtering entirely
    if (!searchQuery) {
      return messages;
    }

    // Create a cache key based on message count, search query and owner principal
    const ownerPrincipalId = workspace?.ownerPrincipalId ?? null;
    const filterKey = `${messages.length}:${ownerPrincipalId ?? ''}:${searchQuery}`;
    if (filterKey === lastFilterKey) {
      return cachedFilteredMessages;
    }

    const lowerQuery = searchQuery.toLowerCase();
    const result = messages.filter((msg) => {
      const content = extractSearchableContent(msg, ownerPrincipalId);
      return content.toLowerCase().includes(lowerQuery);
    });

    lastFilterKey = filterKey;
    cachedFilteredMessages = result;
    return result;
  });

  const highlightedMessageId = $derived(
    searchResults.length > 0 ? searchResults[currentSearchIndex] : null,
  );

  // Methods - exposed for parent components
  export function scrollToMessage(messageId: string) {
    const element = document.getElementById(`message-${messageId}`);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Flash highlight effect
      element.classList.add('highlight-flash');
      setTimeout(() => {
        element.classList.remove('highlight-flash');
      }, 1000);
    }
  }

  function handleCopy(content: string) {
    navigator.clipboard.writeText(content);
    onCopy?.(content);
  }

  function messageIn(node: Element) {
    if (!enableTransitions) return { duration: 0 };
    return { ...springIn(node, { tier: 'slow', y: 0, scale: 1 }), duration: animationDuration };
  }
</script>

<div class="message-list">
  {#each filteredMessages as message, index (message.id)}
    {@const modelChangeNotice = getModelChangeNotice(message)}
    {@const effortChangeNotice = getEffortChangeNotice(message)}
    {@const questionsDismissedNotice = getQuestionsDismissedNotice(message)}
    {@const secretRequestNotice = getSecretRequestNotice(message)}
    {@const autoUnarchivedNotice = getAutoUnarchivedNotice(message)}
    {@const providerRehomedNotice = getProviderRehomedNotice(message)}
    {@const providerFailoverNotice = getProviderSwitchNotice(message)}
    <div
      id="message-{message.id}"
      class="message-wrapper group/message"
      class:highlighted={message.id === highlightedMessageId}
      class:user-message={message.role === 'user'}
      class:assistant-message={message.role === 'assistant'}
      class:system-message={message.role === 'system'}
      in:messageIn
      out:crispOut={{ tier: 'slow' }}
    >
      <!-- Fallback path: AgentMessageList does not receive `agentId` via props/context,
           so we can't use ChatMessage's Redux-backed subscription here. Pass the
           message object directly. -->
      {#if modelChangeNotice}
        <!-- Daemon-persisted model-change notice - centered inline divider.
             Discriminated on metadata.type before role branching so it renders
             regardless of the exact role the daemon persists. -->
        <ModelChangeNotice
          workspaceId={owningWorkspaceId}
          notice={modelChangeNotice}
          fallbackText={extractAllContent(message) || undefined}
        />
      {:else if effortChangeNotice}
        <EffortChangeNotice
          notice={effortChangeNotice}
          fallbackText={extractAllContent(message) || undefined}
        />
      {:else if questionsDismissedNotice}
        <!-- Daemon-delivered dismissal notification - compact centered chip.
             Discriminated on metadata type before role branching so it renders
             regardless of the exact role the daemon persists. -->
        <QuestionsDismissedNotice title={extractAllContent(message) || undefined} />
      {:else if secretRequestNotice}
        <!-- Daemon-delivered secret-request notice (§5.56) - compact chip. -->
        <SecretRequestNotice notice={secretRequestNotice} />
      {:else if autoUnarchivedNotice}
        <!-- Daemon-persisted auto-unarchive notice - centered inline divider.
             Discriminated on metadata type before role branching so it renders
             regardless of the exact role the daemon persists. -->
        <AutoUnarchivedNotice title={extractAllContent(message) || undefined} />
      {:else if providerRehomedNotice}
        <!-- Daemon-persisted provider re-home notice - centered inline divider. -->
        <ProviderRehomedNotice
          workspaceId={owningWorkspaceId}
          notice={providerRehomedNotice}
          fallbackText={extractAllContent(message) || undefined}
        />
      {:else if providerFailoverNotice}
        <!-- Daemon-persisted quota failover notice - centered inline divider. -->
        <ProviderFailoverNotice
          workspaceId={owningWorkspaceId}
          notice={providerFailoverNotice}
          fallbackText={extractAllContent(message) || undefined}
        />
      {:else if message.role === 'user'}
        <ChatMessage
          {message}
          {workspace}
          onCopy={() =>
            handleCopy(getPresentedUserMessageText(message, workspace?.ownerPrincipalId))}
        />
      {:else if message.role === 'assistant'}
        <div class="assistant-message-container">
          {#if isStreaming && index === messages.length - 1}
            <!-- Streaming message -->
            <StreamingMessageContent
              content={streamingContent || message.contentBlocks || []}
              isStreaming={true}
              {workspaceId}
            />
          {:else}
            <!-- Completed message -->
            <!-- ChatMessage writes the reply text to the clipboard; only report it here. -->
            <ChatMessage
              {message}
              onCopy={() =>
                onCopy?.(replyCopyText(message.contentBlocks ?? []) ?? extractAllContent(message))}
            />
          {/if}
        </div>
      {:else if message.role === 'system'}
        {@const attentionNotice = getAttentionNotice(message)}
        <!-- System message - attention-request notice or interruption banner -->
        {#if attentionNotice?.kind === 'discussion-request'}
          <DiscussionRequestNotice reason={attentionNotice.reason} />
        {:else if attentionNotice?.kind === 'blocker-report'}
          <BlockerReportNotice reason={attentionNotice.reason} />
        {:else if attentionNotice?.kind === 'turn-failure'}
          <TurnFailureNotice reason={attentionNotice.reason} />
        {:else}
          <InterruptionNotice message={extractAllContent(message)} />
        {/if}
      {/if}
    </div>
  {/each}

  {#if showInitStatus && initializationStatus}
    <div
      class="initialization-status"
      in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
      out:crispOut={{ tier: 'moderate' }}
    >
      <div class="status-content">
        <div class="status-spinner"></div>
        <span>{initializationStatus}</span>
      </div>
    </div>
  {/if}

  {#if messages.length === 0 && !isStreaming}
    <div class="empty-state">
      <p>{m.chat_agentMessageList_empty_label()}</p>
    </div>
  {/if}
</div>

<style>
  .message-list {
    flex: 1;
    overflow-y: auto;
    padding: 1rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .message-wrapper {
    display: flex;
    flex-direction: column;
    animation: slideIn var(--spring-slow) var(--spring-slow-ease);
  }

  .message-wrapper.highlighted {
    background-color: hsl(var(--warning) / 0.2);
    border-radius: 0.5rem;
    padding: 0.5rem;
    transition: background-color var(--spring-slow) var(--spring-slow-ease);
  }

  .message-wrapper.user-message {
    align-items: flex-end;
  }

  .message-wrapper.assistant-message {
    align-items: flex-start;
  }

  .message-wrapper.system-message {
    align-items: stretch;
  }

  .assistant-message-container {
    max-width: 80%;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .initialization-status {
    display: flex;
    justify-content: center;
    padding: 1rem;
    background: hsl(var(--muted));
    border-radius: 0.5rem;
    margin: 1rem 0;
  }

  .status-content {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    color: hsl(var(--muted-foreground));
    font-size: 0.875rem;
  }

  .status-spinner {
    width: 1rem;
    height: 1rem;
    border: 2px solid hsl(var(--border));
    border-top-color: hsl(var(--primary-ink));
    border-radius: 50%;
    animation: spin calc(var(--spring-slow) * 4) linear infinite;
  }

  .empty-state {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 100%;
    color: hsl(var(--muted-foreground));
    font-style: italic;
  }

  @keyframes slideIn {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  :global(.highlight-flash) {
    animation: flash calc(var(--spring-slow) * 4) var(--spring-exit-ease);
  }

  @keyframes flash {
    0%,
    100% {
      background-color: transparent;
    }
    50% {
      background-color: hsl(var(--warning) / 0.2);
    }
  }

  @container style(--motion-reduced: 1) {
    .message-wrapper,
    .status-spinner,
    :global(.highlight-flash) {
      animation: none;
    }

    .message-wrapper.highlighted {
      transition: none;
    }
  }
</style>
