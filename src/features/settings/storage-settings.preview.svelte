<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    scenario?: 'default' | 'narrow';
    selection?: { ids?: string[]; category?: string; search?: string };
  }

  const ALL_ITEM_IDS = [
    'st-os-temp',
    'st-repo-cache',
    'st-script-output',
    'st-agent-logs',
    'st-plain-tool-outputs',
    'st-build-target',
    'st-orphan-node-modules',
    'st-archived-ws-long',
    'st-archived-plain',
  ];

  export const preview = definePreview<Props>({
    id: 'storage-settings',
    title: 'Storage settings',
    defaultState: 'default',
    states: {
      default: { props: { scenario: 'default' } },
      narrow: { props: { scenario: 'narrow' } },
      'some-selected': {
        props: { selection: { ids: ['st-repo-cache', 'st-build-target'] } },
      },
      'all-selected': { props: { selection: { ids: ALL_ITEM_IDS } } },
      // Search shows two rows; the hidden selected row is left out of the count.
      filtered: {
        props: {
          selection: {
            search: 'Fix OAuth',
            ids: ['st-agent-logs', 'st-build-target', 'st-os-temp'],
          },
        },
      },
      'category-filtered': {
        props: {
          selection: {
            category: 'archived_workspace',
            ids: ['st-archived-plain', 'st-repo-cache'],
          },
        },
      },
      'narrow-some-selected': {
        props: { scenario: 'narrow', selection: { ids: ['st-repo-cache', 'st-build-target'] } },
      },
    },
  });
</script>

<script lang="ts">
  import type { StorageStatusResponse } from '$lib/client/app-client';
  import { ConfirmHost } from '$lib/components/patterns/confirm';
  import StorageSettings from './StorageSettings.svelte';

  let { scenario = 'default', selection }: Props = $props();

  const GIB = 1024 * 1024 * 1024;
  const MIB = 1024 * 1024;

  const sampleStatus: StorageStatusResponse = {
    volume: {
      mountPoint: '/',
      availableBytes: 42 * GIB,
      totalBytes: 256 * GIB,
      usedBytes: 214 * GIB,
      sampledAt: '2026-12-06T20:00:00Z',
    },
    rate: {
      consumptionBytesPerSec: (512 * MIB) / 3600,
      windowHours: 6,
      sampleCount: 12,
      predictedTimeToFullSecs: 82 * 3600,
    },
    history: [
      {
        sampledAt: '2026-12-06T14:00:00Z',
        availableBytes: 45 * GIB,
        totalBytes: 256 * GIB,
        consumptionBytesPerSec: null,
      },
      {
        sampledAt: '2026-12-06T17:00:00Z',
        availableBytes: 43.5 * GIB,
        totalBytes: 256 * GIB,
        consumptionBytesPerSec: (512 * MIB) / 3600,
      },
      {
        sampledAt: '2026-12-06T20:00:00Z',
        availableBytes: 42 * GIB,
        totalBytes: 256 * GIB,
        consumptionBytesPerSec: (512 * MIB) / 3600,
      },
    ],
    inventory: {
      scannedAt: '2026-12-06T20:00:00Z',
      scanDurationMs: 412,
      scanning: false,
      totalReclaimableBytes: 7.42 * GIB,
      activeWorkspacesBytes: 18.6 * GIB,
      protectedDirtyCount: 2,
      protectedTrackedCount: 1,
      byCategory: [
        { category: 'build_artifact', bytes: 4.5 * GIB, count: 2 },
        { category: 'archived_workspace', bytes: 1.9 * GIB, count: 2 },
        { category: 'repo_cache', bytes: 780 * MIB, count: 1 },
        { category: 'daemon_script_output', bytes: 112 * MIB, count: 1 },
        { category: 'daemon_agent_logs', bytes: 64 * MIB, count: 1 },
        { category: 'tool_outputs', bytes: 42 * MIB, count: 1 },
        { category: 'os_temp', bytes: 24 * MIB, count: 1 },
      ],
      items: [
        {
          id: 'st-os-temp',
          tier: 1,
          category: 'os_temp',
          label: 'Temp · intentd-codex-home-stale1',
          path: '/tmp/intentd-codex-home-stale1',
          bytes: 24 * MIB,
          fileCount: 41,
          idleDays: 0.5,
          workspaceId: null,
          workspaceTitle: null,
          repository: null,
          artifactType: null,
          autoEligible: true,
          reason: 'Stale Intent temporary artifact in OS temp directory',
        },
        {
          id: 'st-repo-cache',
          tier: 2,
          category: 'repo_cache',
          label: 'Repo cache · intent-hq/intent',
          path: '/Users/dev/intent/workspaces/.repo-cache/intent-hq/intent',
          bytes: 780 * MIB,
          fileCount: 1480,
          idleDays: 6.2,
          workspaceId: null,
          workspaceTitle: null,
          repository: 'intent-hq/intent',
          artifactType: null,
          autoEligible: true,
          reason: 'Warm repository cache (automatically rebuilt on next checkout)',
        },
        {
          id: 'st-script-output',
          tier: 2,
          category: 'daemon_script_output',
          label: 'Script logs · Retired Demo',
          path: '/Users/dev/.local/share/intentd/script-output/retired-demo-ws',
          bytes: 112 * MIB,
          fileCount: 18,
          idleDays: 9.0,
          workspaceId: 'retired-demo-ws',
          workspaceTitle: 'Retired Demo',
          repository: 'acme/retired-svc',
          artifactType: null,
          autoEligible: true,
          reason: 'Saved script output logs for inactive workspace',
        },
        {
          id: 'st-agent-logs',
          tier: 2,
          category: 'daemon_agent_logs',
          label: 'Agent logs · Fix OAuth callback',
          path: '/Users/dev/.local/share/intentd/agent-logs/agt-9c441e0b',
          bytes: 64 * MIB,
          fileCount: 6,
          idleDays: 4.3,
          workspaceId: 'fix-oauth-callback',
          workspaceTitle: 'Fix OAuth callback',
          repository: 'intent-hq/intent',
          artifactType: null,
          autoEligible: true,
          reason: 'Agent stderr logs older than 24 hours',
        },
        {
          id: 'st-plain-tool-outputs',
          tier: 2,
          category: 'tool_outputs',
          label: 'Scratch notes · tool-outputs',
          path: '/Users/dev/intent/workspaces/scratch-notes/tool-outputs',
          bytes: 42 * MIB,
          fileCount: 12,
          idleDays: 3.1,
          workspaceId: 'scratch-notes',
          workspaceTitle: 'Scratch notes',
          repository: null,
          artifactType: 'tool-outputs',
          autoEligible: true,
          reason: 'Spilled tool outputs in archived workspace',
        },
        {
          id: 'st-build-target',
          tier: 3,
          category: 'build_artifact',
          label: 'Fix OAuth callback · target',
          path: '/Users/dev/intent/workspaces/fix-oauth-callback/intent/target',
          bytes: 3.1 * GIB,
          fileCount: 9240,
          idleDays: 5.5,
          workspaceId: 'fix-oauth-callback',
          workspaceTitle: 'Fix OAuth callback',
          repository: 'intent-hq/intent',
          artifactType: 'target',
          autoEligible: true,
          reason: 'Untracked target in archived workspace (source kept)',
        },
        {
          id: 'st-orphan-node-modules',
          tier: 3,
          category: 'build_artifact',
          label: 'orphan-disk-ws · node_modules',
          path: '/Users/dev/intent/workspaces/orphan-disk-ws/orphan-app/node_modules',
          bytes: 1.4 * GIB,
          fileCount: 28410,
          idleDays: 14.0,
          workspaceId: null,
          workspaceTitle: null,
          repository: 'acme/orphan-app',
          artifactType: 'node_modules',
          autoEligible: true,
          reason: 'Untracked node_modules in orphaned workspace (source kept)',
        },
        {
          id: 'st-archived-ws-long',
          tier: 5,
          category: 'archived_workspace',
          label: 'Refactor multi-region invoice settlement worker pipeline',
          path: '/Users/dev/intent/workspaces/refactor-invoice-worker',
          bytes: 1.3 * GIB,
          fileCount: 4120,
          idleDays: 18.4,
          workspaceId: 'refactor-invoice-worker',
          workspaceTitle: 'Refactor multi-region invoice settlement worker pipeline',
          repository: 'organization-platform/engineering/customer-billing-service',
          artifactType: null,
          autoEligible: false,
          reason: 'Clean archived workspace (all changes pushed; DB history preserved)',
        },
        {
          id: 'st-archived-plain',
          tier: 5,
          category: 'archived_workspace',
          label: 'Q4 architecture notes',
          path: '/Users/dev/intent/workspaces/q4-architecture-notes',
          bytes: 600 * MIB,
          fileCount: 84,
          idleDays: 21.0,
          workspaceId: 'q4-architecture-notes',
          workspaceTitle: 'Q4 architecture notes',
          repository: null,
          artifactType: null,
          autoEligible: false,
          reason: 'Clean archived workspace (all changes pushed; DB history preserved)',
        },
      ],
    },
    recentCleanups: [],
  };
</script>

<div
  class={scenario === 'narrow'
    ? 'mx-auto w-full max-w-md bg-background p-4 text-foreground'
    : 'mx-auto w-full max-w-4xl bg-background p-6 text-foreground'}
  data-testid="storage-settings-preview"
>
  <StorageSettings previewStatus={sampleStatus} previewSelection={selection} />
  <ConfirmHost />
</div>
