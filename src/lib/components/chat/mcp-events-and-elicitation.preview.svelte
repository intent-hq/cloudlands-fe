<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Mode = 'subscriptions' | 'elicitation-form' | 'elicitation-url' | 'combined';
  type Props = { mode?: Mode };

  export const preview = definePreview<Props>({
    id: 'mcp-events-and-elicitation',
    title: 'MCP events and elicitation',
    defaultState: 'combined',
    states: {
      combined: { props: { mode: 'combined' } },
      subscriptions: { props: { mode: 'subscriptions' } },
      'elicitation-form': { props: { mode: 'elicitation-form' } },
      'elicitation-url': { props: { mode: 'elicitation-url' } },
    },
    captureReadiness: { selector: '[data-testid="mcp-events-preview-root"]' },
  });
</script>

<script lang="ts">
  import { store } from '$store/renderer/store';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { mcpEventsUpdated } from '$store/renderer/slices/mcp-events/mcp-events-slice';
  import type {
    McpElicitationRequest,
    McpEventSubscription,
  } from '$features/mcp-events/mcp-events-service';
  import McpEventSubscriptionsRow from './McpEventSubscriptionsRow.svelte';
  import McpElicitationPrompt from './McpElicitationPrompt.svelte';

  let { mode = 'combined' }: Props = $props();

  const workspaceId = $derived(`mcp-events-preview-${mode}`);
  const agentId = 'mcp-events-preview-agent';
  const nowIso = new Date(catalogNow()).toISOString();
  const inTwoHours = new Date(catalogNow() + 2 * 60 * 60 * 1000).toISOString();
  const inFourMinutes = new Date(catalogNow() + 4 * 60 * 1000).toISOString();

  const sampleSubscriptions: McpEventSubscription[] = $derived([
    {
      subscriptionId: 'sub-stream-1',
      workspaceId,
      agentId,
      serverId: 'github-mcp',
      eventName: 'pull_request.review_submitted',
      deliveryMode: 'push',
      state: 'active',
      expiresAt: inTwoHours,
      eventCount: 7,
      wakeCount: 3,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastEventAt: nowIso,
    },
    {
      subscriptionId: 'sub-poll-2',
      workspaceId,
      agentId,
      serverId: 'linear-mcp',
      eventName: 'issue.status_changed',
      deliveryMode: 'poll',
      state: 'active',
      expiresAt: inTwoHours,
      eventCount: 1,
      wakeCount: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastError: 'Server returned HTTP 503; retrying with backoff.',
    },
  ]);

  const formElicitation: McpElicitationRequest = $derived({
    requestId: 'elicit-form-1',
    workspaceId,
    agentId,
    serverId: 'deploy-mcp',
    serverName: 'Deploy MCP',
    mode: 'form',
    message: 'Choose the target environment and confirm the deployment window.',
    requestedSchema: {
      type: 'object',
      required: ['environment'],
      properties: {
        environment: {
          type: 'string',
          title: 'Environment',
          enum: ['staging', 'canary', 'production'],
          default: 'staging',
        },
        changeTicket: {
          type: 'string',
          title: 'Change ticket',
          description: 'Optional ticket reference for the audit log.',
        },
        dryRun: {
          type: 'boolean',
          title: 'Dry run only',
          default: true,
        },
      },
    },
    createdAt: nowIso,
    expiresAt: inFourMinutes,
  });

  const urlElicitation: McpElicitationRequest = $derived({
    requestId: 'elicit-url-1',
    workspaceId,
    agentId,
    serverId: 'billing-mcp',
    serverName: 'Billing MCP',
    mode: 'url',
    message: 'Complete verification in your browser, then choose Continue to resume the tool call.',
    url: 'https://auth.example.com/verify/session-9f2a',
    createdAt: nowIso,
    expiresAt: inFourMinutes,
  });

  $effect(() => {
    store.dispatch(mcpEventsUpdated(workspaceId, sampleSubscriptions, []));
  });
</script>

<div class="mx-auto max-w-2xl space-y-4 p-4" data-testid="mcp-events-preview-root">
  {#if mode === 'subscriptions' || mode === 'combined'}
    <McpEventSubscriptionsRow {workspaceId} {agentId} isActive={false} />
  {/if}
  {#if mode === 'elicitation-form' || mode === 'combined'}
    <McpElicitationPrompt
      {workspaceId}
      {agentId}
      previewElicitation={formElicitation}
      onPreviewRespond={() => {}}
    />
  {/if}
  {#if mode === 'elicitation-url'}
    <McpElicitationPrompt
      {workspaceId}
      {agentId}
      previewElicitation={urlElicitation}
      onPreviewRespond={() => {}}
    />
  {/if}
</div>
