<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scenario =
    'known' | 'unknown-workspace' | 'long-names' | 'no-capability' | 'stored-before-fix';

  export const preview = definePreview<{ scenario: Scenario }>({
    id: 'lineage-message-pill',
    title: 'Message from another workspace’s agent',
    defaultState: 'known',
    states: {
      known: { props: { scenario: 'known' } },
      'unknown-workspace': { props: { scenario: 'unknown-workspace' } },
      'long-names': { props: { scenario: 'long-names' } },
      'no-capability': { props: { scenario: 'no-capability' } },
      'stored-before-fix': { props: { scenario: 'stored-before-fix' } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { store as appStore } from '$store/renderer/store';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    WorkspaceStatus,
    createWorkspaceId,
    type AgentMessage,
    type Workspace,
  } from '$shared/types';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import ChatMessage from './ChatMessage.svelte';

  let { scenario = 'known' }: { scenario?: Scenario } = $props();

  const timestamp = '2026-12-03T12:00:00.000Z';
  const senderAgentId = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';

  const fixtures: Record<
    Scenario,
    {
      agentName: string;
      workspaceId: string;
      stampedTitle: string;
      liveTitle?: string;
      /** Rows stored before the daemon marked verified senders lack `senderVerified`. */
      unmarked?: boolean;
    }
  > = {
    // The workspace was renamed after the message was sent: the pill shows the live title.
    known: {
      agentName: 'Builder',
      workspaceId: 'amber-falcon',
      stampedTitle: 'Fix login',
      liveTitle: 'Fix login redirect loop',
    },
    'unknown-workspace': {
      agentName: 'Reviewer',
      workspaceId: 'quiet-otter',
      stampedTitle: 'Release notes draft',
    },
    'long-names': {
      agentName: 'Onboarding provider cards and workspace configuration',
      workspaceId: 'brisk-heron',
      stampedTitle: 'Provider registry snapshot',
      liveTitle: 'Provider registry snapshot tests and remote machine placement follow-ups',
    },
    // A daemon without `lineageSenderVerified`: the same message renders as a plain agent row.
    'no-capability': {
      agentName: 'Builder',
      workspaceId: 'amber-falcon',
      stampedTitle: 'Fix login',
      liveTitle: 'Fix login redirect loop',
    },
    // A row stored before the daemon stamped `senderVerified: true`: rendered as a plain agent row.
    'stored-before-fix': {
      agentName: 'Builder',
      workspaceId: 'amber-falcon',
      stampedTitle: 'Fix login',
      liveTitle: 'Fix login redirect loop',
      unmarked: true,
    },
  };

  const fixture = $derived(fixtures[scenario]);

  function workspace(id: string, title: string): Workspace {
    return {
      id: createWorkspaceId(id),
      title,
      branch: 'main',
      status: WorkspaceStatus.Active,
      changesets: [],
      timeline: [],
      conversationInfo: [],
      repositoryOwner: 'intent-hq',
      repositoryName: 'intent',
      createdAt: timestamp,
      updatedAt: timestamp,
      lastActivity: timestamp,
    } as Workspace;
  }

  const message: AgentMessage = $derived.by(() => {
    const fromAgentName = `${fixture.agentName}, workspace ${fixture.workspaceId} "${fixture.stampedTitle}"`;
    return {
      id: `lineage-message-${scenario}`,
      role: 'user',
      timestamp,
      contentBlocks: [
        {
          type: 'text',
          text: `[MESSAGE FROM AGENT ${fromAgentName} (${senderAgentId})]\n\nThe API change is merged. Please rebase your branch and rerun the checks.`,
        },
      ],
      metadata: {
        type: 'lineage_message',
        fromAgentId: senderAgentId,
        fromAgentName,
        fromWorkspaceId: fixture.workspaceId,
        ...(fixture.unmarked ? {} : { senderVerified: true }),
      },
    };
  });

  // The recipient's workspace: lineage shows only when it differs from the sender's.
  const viewingWorkspace = workspace('calm-meadow', 'Recipient workspace');

  let ready = $state(false);

  onMount(() => {
    admitLegacyPrincipal('owner', scenario === 'no-capability' ? {} : { lineageSenderVerified: 1 });
    for (const entry of Object.values(fixtures)) {
      if (entry.liveTitle) {
        appStore.dispatch(setWorkspaceEntity(workspace(entry.workspaceId, entry.liveTitle)));
      }
    }
    ready = true;
  });
</script>

<section
  class="w-full min-w-0 bg-background p-4 text-foreground"
  data-testid="lineage-message-pill-preview"
>
  {#if ready}
    <ChatMessage {message} workspace={viewingWorkspace} />
  {/if}
</section>
