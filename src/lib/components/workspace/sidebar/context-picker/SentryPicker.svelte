<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  /**
   * SentryPicker - Picker component for Sentry issues
   *
   * Shows list of Sentry issues with search/filter.
   * Handles authentication flow if not authenticated.
   */
  import {
    sentryAuthClient,
    type SentryIssueResult,
  } from '$features/sentry-auth/renderer/sentry-auth.client';
  import {
    selectSentryIsAuthenticated,
    selectSentryIsConnecting,
    selectSentryAuthConsumerOperation,
  } from '$store/renderer/slices/sentry-auth/sentry-auth-selectors';
  import {
    connectSentry,
    consumeSentryAuth,
  } from '$store/renderer/slices/sentry-auth/sentry-auth-slice';

  import SentryIcon from '$lib/components/icons/SentryIcon.svelte';
  import { Input } from '$lib/components/ui/input';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { faSearch } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { onDestroy, untrack } from 'svelte';
  import { captureIntegrationContext } from '$features/integrations-request-context';
  import { onBackendReconnected } from '$lib/client/live/backend-transport';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    workspaceId: string;
    onSelect: (item: {
      type: string;
      title: string;
      url: string;
      identifier: string;
      metadata?: Record<string, unknown>;
    }) => void;
    onClose: () => void;
  }

  let { workspaceId, onSelect, onClose }: Props = $props();

  let isAuthenticated = $state(false);
  const isAuthenticated$ = selectSentryIsAuthenticated();
  const storeIsConnecting$ = selectSentryIsConnecting();

  let issues = $state<SentryIssueResult[]>([]);
  let isLoadingIssues = $state(false);
  let searchQuery = $state('');
  const consumerId = crypto.randomUUID();
  const operation$ = selectSentryAuthConsumerOperation(consumerId);
  onDestroy(() => {
    const operation = selectSentryAuthConsumerOperation.select(appStore.state, consumerId);
    if (operation) appStore.dispatch(consumeSentryAuth(operation.requestId));
  });

  // Config form for unauthenticated users
  let showConfigForm = $state(false);
  let sentryOrg = $state('');
  let sentryToken = $state('');

  const filteredIssues = $derived.by(() => {
    if (!searchQuery.trim()) return issues;
    const query = searchQuery.toLowerCase();
    return issues.filter(
      (issue: SentryIssueResult) =>
        issue.title.toLowerCase().includes(query) ||
        issue.shortId.toLowerCase().includes(query) ||
        issue.projectName?.toLowerCase().includes(query),
    );
  });

  let generation = 0;
  async function loadIssues() {
    const mine = ++generation;
    const context = captureIntegrationContext(workspaceId);
    const current = () =>
      mine === generation && context.isCurrent() && context.workspaceId === workspaceId;
    isLoadingIssues = true;
    try {
      const auth = await sentryAuthClient.getAuthState(context.workspaceId);
      if (!current()) return;
      isAuthenticated = auth.isAuthenticated;
      if (!isAuthenticated) {
        issues = [];
        return;
      }
      const result = await sentryAuthClient.fetchIssues({ workspaceId: context.workspaceId });
      if (current()) issues = result;
    } finally {
      if (current()) isLoadingIssues = false;
    }
  }

  // Only the request owned by this picker may clear its draft. Issue loading
  // below reacts to canonical auth state, not another panel's completion flag.
  $effect(() => {
    const operation = $operation$;
    if (operation && operation.status !== 'pending') {
      if (operation.status === 'succeeded') {
        showConfigForm = false;
        sentryOrg = '';
        sentryToken = '';
      }
      appStore.dispatch(consumeSentryAuth(operation.requestId));
    }
  });

  function handleConnect() {
    if (!sentryOrg || !sentryToken) return;
    appStore.dispatch(
      connectSentry(sentryOrg, sentryToken, { requestId: crypto.randomUUID(), consumerId }),
    );
  }

  function handleCancelConnect() {
    const operation = selectSentryAuthConsumerOperation.select(appStore.state, consumerId);
    if (operation) appStore.dispatch(consumeSentryAuth(operation.requestId));
    showConfigForm = false;
    sentryToken = '';
  }

  function handleSelect(issue: SentryIssueResult) {
    onSelect({
      type: 'sentry-issue',
      title: issue.title,
      url: issue.url || `https://sentry.io/issues/${issue.id}`,
      identifier: issue.shortId,
      metadata: {
        project: issue.projectSlug,
        projectName: issue.projectName,
        type: issue.type,
        value: issue.value,
        count: issue.count,
        userCount: issue.userCount,
      },
    });
    onClose();
  }

  $effect(() => {
    workspaceId;
    $isAuthenticated$;
    untrack(() => {
      issues = [];
      void loadIssues();
    });
    const stop = onBackendReconnected(() => {
      issues = [];
      void loadIssues();
    });
    return () => {
      generation += 1;
      stop();
    };
  });
</script>

{#if !isAuthenticated}
  <div class="flex flex-col items-start gap-4 p-6 text-left">
    <SentryIcon size={48} class="text-subtle" />
    <p class="text-left text-sm text-subtle">{m.workspace_sentryPicker_connectPrompt_label()}</p>

    {#if showConfigForm}
      <div class="w-full space-y-3">
        <Input
          bind:value={sentryOrg}
          placeholder={m.workspace_sentryPicker_orgSlug_placeholder()}
          class="h-9"
        />
        <Input
          bind:value={sentryToken}
          placeholder={m.workspace_sentryPicker_authToken_placeholder()}
          type="password"
          class="h-9"
        />
        <div class="flex gap-2">
          <Button variant="outline" onclick={handleCancelConnect} class="flex-1">
            {m.workspace_prCreator_cancel_label()}
          </Button>
          <Button
            onclick={handleConnect}
            disabled={$storeIsConnecting$ || !sentryOrg || !sentryToken}
            class="flex-1"
          >
            {#if $storeIsConnecting$}
              <IntentMarkLoader size={16} class="mr-2" />
            {/if}
            {m.workspace_sentryPicker_connect_label()}
          </Button>
        </div>
      </div>
    {:else}
      <Button onclick={() => (showConfigForm = true)}>
        {m.workspace_sentryPicker_configure_label()}
      </Button>
    {/if}
  </div>
{:else if isLoadingIssues}
  <div class="p-8 flex justify-center">
    <IntentMarkLoader size={20} class="text-subtle" />
  </div>
{:else}
  <!-- Search -->
  <div class="p-3 border-b border-border">
    <div class="relative">
      <Fa icon={faSearch} class="absolute left-3 top-1/2 -translate-y-1/2 text-ghost" size="sm" />
      <Input
        bind:value={searchQuery}
        placeholder={m.workspace_contextPicker_searchIssues_placeholder()}
        class="pl-9 h-9"
        autofocus
      />
    </div>
  </div>

  <!-- Issues list continues in next chunk due to line limit -->
  <div class="max-h-80 overflow-y-auto">
    {#if filteredIssues.length === 0}
      <div class="p-8 text-left text-sm text-subtle">
        {searchQuery ? 'No matching issues found' : 'No issues found'}
      </div>
    {:else}
      {#each uniqueByKey('SentryPicker.filteredIssues', filteredIssues, (issue) => issue.id) as issue (issue.id)}
        <Button
          variant="ghost"
          type="button"
          class="w-full text-left px-4 py-2.5 hover:bg-muted/50 transition-colors cursor-pointer flex items-start gap-3 border-b border-border last:border-0"
          onclick={() => handleSelect(issue)}
        >
          <div class="shrink-0 mt-0.5">
            <SentryIcon size={14} class="text-ghost" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-xs font-mono text-subtle">{issue.shortId}</span>
              {#if issue.projectName}
                <span class="text-xs text-subtle">• {issue.projectName}</span>
              {/if}
            </div>
            <p class="text-sm truncate mt-0.5">{issue.title}</p>
          </div>
        </Button>
      {/each}
    {/if}
  </div>
{/if}
