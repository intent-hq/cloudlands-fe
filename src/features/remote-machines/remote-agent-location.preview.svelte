<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scene =
    | 'long-machine-name'
    | 'local'
    | 'remote-running'
    | 'remote-starting'
    | 'remote-preparing-checkout'
    | 'remote-running-setup'
    | 'remote-starting-provider'
    | 'remote-setup-failed'
    | 'remote-setup-retry'
    | 'remote-setup-retrying'
    | 'remote-setup-retry-refused'
    | 'remote-update-required'
    | 'remote-failed'
    | 'remote-start-timeout'
    | 'machine-unreachable'
    | 'machine-revoked'
    | 'local-runner'
    | 'local-runner-unreachable'
    | 'picker'
    | 'picker-stale'
    | 'picker-missing'
    | 'picker-older-backend'
    | 'picker-machine-without-models'
    | 'picker-hidden'
    | 'e2b-starting'
    | 'e2b-running'
    | 'e2b-paused'
    | 'e2b-picker-paused'
    | 'e2b-picker-no-sandbox'
    | 'e2b-quota'
    | 'e2b-profile-required'
    | 'e2b-unavailable'
    | 'e2b-bootstrap-failed'
    | 'e2b-bootstrap-not-queued'
    | 'e2b-sandbox-lost'
    | 'e2b-template-missing'
    | 'e2b-key-rejected'
    | 'e2b-relay-unreachable'
    | 'agent37-no-capacity'
    | 'agent37-wallet'
    | 'vercel-project-missing'
    | 'e2b-starting-turn'
    | 'e2b-setup-turn'
    | 'e2b-started-turn'
    | 'e2b-waking-turn'
    | 'remote-starting-turn';

  interface Props {
    scene?: Scene;
  }

  const sceneState = (scene: Scene) => ({ props: { scene } });
  export const preview = definePreview<Props>({
    id: 'remote-agent-location',
    title: 'Where a remote agent runs',
    defaultState: 'remote-running',
    states: {
      local: sceneState('local'),
      'long-machine-name': sceneState('long-machine-name'),
      'remote-running': sceneState('remote-running'),
      'remote-starting': sceneState('remote-starting'),
      'remote-preparing-checkout': sceneState('remote-preparing-checkout'),
      'remote-running-setup': sceneState('remote-running-setup'),
      'remote-starting-provider': sceneState('remote-starting-provider'),
      'remote-setup-failed': sceneState('remote-setup-failed'),
      // Retry setup (`remoteSetupRetry: 1`): idle, the retried run, and a refused retry.
      'remote-setup-retry': sceneState('remote-setup-retry'),
      'remote-setup-retrying': sceneState('remote-setup-retrying'),
      'remote-setup-retry-refused': sceneState('remote-setup-retry-refused'),
      'remote-update-required': sceneState('remote-update-required'),
      'remote-failed': sceneState('remote-failed'),
      'remote-start-timeout': sceneState('remote-start-timeout'),
      'machine-unreachable': sceneState('machine-unreachable'),
      'machine-revoked': sceneState('machine-revoked'),
      // An agent on the host's own local runner reads as on the host: no badge or chip
      // while the runner is reachable, the host's name when it is not.
      'local-runner': sceneState('local-runner'),
      'local-runner-unreachable': sceneState('local-runner-unreachable'),
      picker: sceneState('picker'),
      'picker-stale': sceneState('picker-stale'),
      'picker-missing': sceneState('picker-missing'),
      'picker-older-backend': sceneState('picker-older-backend'),
      'picker-machine-without-models': sceneState('picker-machine-without-models'),
      // Hidden: an unmarked profile, and an unmarked Default on a machine not signed in to it.
      'picker-hidden': sceneState('picker-hidden'),
      'e2b-starting': sceneState('e2b-starting'),
      'e2b-running': sceneState('e2b-running'),
      'e2b-paused': sceneState('e2b-paused'),
      // The model picker, open, for a cloud agent whose sandbox is paused or was deleted.
      'e2b-picker-paused': sceneState('e2b-picker-paused'),
      'e2b-picker-no-sandbox': sceneState('e2b-picker-no-sandbox'),
      'e2b-quota': sceneState('e2b-quota'),
      'e2b-profile-required': sceneState('e2b-profile-required'),
      'e2b-unavailable': sceneState('e2b-unavailable'),
      'e2b-bootstrap-failed': sceneState('e2b-bootstrap-failed'),
      'e2b-bootstrap-not-queued': sceneState('e2b-bootstrap-not-queued'),
      'e2b-sandbox-lost': sceneState('e2b-sandbox-lost'),
      'e2b-template-missing': sceneState('e2b-template-missing'),
      'e2b-key-rejected': sceneState('e2b-key-rejected'),
      // The self-hosted relay in server.tunnel.derpUrl did not answer: Settings and Retry.
      'e2b-relay-unreachable': sceneState('e2b-relay-unreachable'),
      // An agent on an Agent37 entry: no room in its region, then an empty wallet.
      'agent37-no-capacity': sceneState('agent37-no-capacity'),
      'agent37-wallet': sceneState('agent37-wallet'),
      // An agent on a Vercel entry whose project is gone: Settings and the Vercel dashboard.
      'vercel-project-missing': sceneState('vercel-project-missing'),
      'e2b-starting-turn': sceneState('e2b-starting-turn'),
      'e2b-setup-turn': sceneState('e2b-setup-turn'),
      'e2b-started-turn': sceneState('e2b-started-turn'),
      'e2b-waking-turn': sceneState('e2b-waking-turn'),
      'remote-starting-turn': sceneState('remote-starting-turn'),
    },
    captureReadiness: { selector: '[data-remote-agent-location-scene][data-ready]' },
  });
</script>

<!--
  A sidebar Agents list, the agent panel header and the conversation + composer,
  built from the real components with one local agent and agents on two
  machines: Mac mini (macOS arm64) and Build box (Linux x64).
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { store } from '$store/renderer/store';
  import { startPreviewStore } from '$store/renderer/preview-store-lifecycle';
  import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    clearPanelLayout,
    initializeLayout,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import {
    bulkUpsertSessions,
    removeSession,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import { AgentStatus, WorkspaceStatus, type AgentSession } from '$shared/types';
  import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
  import type { RemoteMachine, RemoteMachineState } from '$shared/types/remote-machines';
  import WorkspaceAgentsList from '$lib/components/workspace/WorkspaceAgentsList.svelte';
  import PanelTabBar from '$lib/components/layout/panel-system/PanelTabBar.svelte';
  import SimpleRichInput from '$lib/components/chat/input/SimpleRichInput.svelte';
  import AgentPlacementNotice from './AgentPlacementNotice.svelte';
  import StreamingStatus from '$lib/components/chat/StreamingStatus.svelte';
  import AgentStatusBar from './AgentStatusBar.svelte';
  import { agentCloudWaking } from './agent-location';
  import QueuedMessageList from '$lib/components/chat/QueuedMessageList.svelte';
  import { remoteMachinesLoaded } from './remote-machines-slice';
  import { cloudMachinesLoaded } from '$features/cloud-machines/cloud-machines-slice';
  import { VERCEL_ENTRY } from '../../test/cloud-machines-preview';
  import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
  import { setProviderEnabled } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import { providerModelsLoaded } from '$store/renderer/slices/provider-models/provider-models-slice';
  import type { ProviderCatalogResult } from '$shared/provider-catalog';
  import { selectProviderCatalogEntries } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { MOCK_PROVIDER_CATALOG } from '../../test/fixtures/provider-catalog.fixture';
  import { notifySetupRetryRefused } from './setup-retry';

  let { scene = 'remote-running' }: Props = $props();

  const WS = 'remote-agent-location-preview';
  const T = '2026-11-02T08:00:00.000Z';
  const MAC = 'node-mac-mini';
  const BOX = 'node-build-box';
  const RUNNER = 'node-local-runner';
  const isLocalRunnerScene = (s: Scene) => s.startsWith('local-runner');

  const machine = (
    id: string,
    name: string,
    os: string,
    arch: string,
    state: RemoteMachineState,
  ): RemoteMachine => ({
    id,
    name,
    platform: { os, arch },
    hosts: ['192.0.2.4'],
    port: 5179,
    fingerprint: `fp-${id}`,
    state,
    runningAgents: 1,
    addedAt: T,
  });

  // Model picker scenes: what Mac mini reported, and this backend's profiles.
  const isPickerScene = (s: Scene) => s.startsWith('picker') || s.startsWith('e2b-picker');
  const OPEN_PICKER_SCENES: Scene[] = [
    'picker-missing',
    'e2b-picker-paused',
    'e2b-picker-no-sandbox',
  ];
  const MAC_REPORT = {
    intentdVersion: '0.240.0',
    providers: [
      { id: 'claude-code', status: 'ready', models: ['opus', 'sonnet', 'haiku'] },
      { id: 'codex', status: 'signed-out', models: ['gpt-6', 'gpt-6-mini'] },
      // Nothing to pick: no tab.
      { id: 'droid', status: 'unknown', models: [] },
    ],
  };
  // A machine with no sign-in of its own (an E2B sandbox) lists no models;
  // profiles that bring their own credentials show this backend's models.
  const NO_MODELS_REPORT = {
    intentdVersion: '0.240.0',
    providers: [{ id: 'claude-code', status: 'unknown', models: [] }],
  };
  const PERSONAL_PROFILE = {
    id: 'p-personal',
    providerRef: 'claude-code@p-personal',
    baseProviderId: 'claude-code',
    name: 'Personal',
    remoteCompatible: true,
  };
  const pickerCatalog = (s: Scene): ProviderCatalogResult => ({
    ...MOCK_PROVIDER_CATALOG,
    profiles:
      s === 'picker-older-backend'
        ? [
            {
              id: 'p-work',
              providerRef: 'claude-code@p-work',
              baseProviderId: 'claude-code',
              name: 'Work',
            },
          ]
        : [
            {
              id: 'p-work',
              providerRef: 'claude-code@p-work',
              baseProviderId: 'claude-code',
              name: 'Work',
              remoteCompatible: false,
              remoteIncompatibility: { reason: 'account-folder', keys: ['CLAUDE_CONFIG_DIR'] },
            },
            {
              id: 'p-key',
              providerRef: 'codex@p-key',
              baseProviderId: 'codex',
              name: 'API key',
              remoteCompatible: true,
            },
            ...(s === 'picker-machine-without-models' ? [PERSONAL_PROFILE] : []),
            ...(s === 'picker-hidden'
              ? [
                  {
                    ...PERSONAL_PROFILE,
                    remoteCompatible: false,
                    remoteIncompatibility: { reason: 'not-marked', keys: [] },
                  },
                ]
              : []),
          ],
    ...(s === 'picker-hidden'
      ? { defaultRemoteLaunch: { 'claude-code': 'machine-sign-in', codex: 'machine-sign-in' } }
      : {}),
  });
  const reportedAt = (s: Scene) =>
    new Date(catalogNow() - (s === 'picker-stale' ? 3 * 24 * 60 : 2) * 60 * 1000).toISOString();

  const remote = (nodeId: string, nodeName: string, os: 'macos' | 'linux', arch: string) => ({
    nodeId,
    nodeName,
    leaseId: `lease-${nodeId}`,
    placement: {
      target: 'remote' as const,
      checkout: 'isolated' as const,
      os,
      arch: arch as 'aarch64' | 'x86_64',
      nodeId,
    },
  });

  const agent = (id: string, name: string, extra: Partial<AgentSession> = {}): AgentSession =>
    ({
      id: AgentId(id),
      workspaceId: WorkspaceId(WS),
      backendSessionId: null,
      name,
      nameExplicitlySet: true,
      status: AgentStatus.Idle,
      messages: [],
      createdAt: T,
      updatedAt: T,
      provider: 'claude-code',
      model: 'opus',
      ...extra,
    }) as AgentSession;

  // A turn in progress: the working row under the sent message.
  const isTurnScene = (s: Scene) => s.endsWith('-turn');
  const SENT_PROMPT = [
    { phase: 'prompt', message: 'Sent prompt…', level: 'info' as const, timestamp: Date.parse(T) },
  ];

  const STARTING_SCENES: Scene[] = [
    'remote-starting-turn',
    'remote-starting',
    'remote-preparing-checkout',
    'remote-running-setup',
    'remote-starting-provider',
  ];
  const SETUP_OUTPUT = [
    'Fetching the workspace from the backend…',
    'Fetching packages/intentd…',
    'Fetching packages/cloudlands-fe…',
    'Checkout ready.',
    '$ make bootstrap',
    '\u001b[32m✓\u001b[0m rustup toolchain 1.92.0 installed',
    'pnpm install --frozen-lockfile',
    'Lockfile is up to date, resolution step is skipped',
    'Packages: +1843',
    'Progress: resolved 1843, reused 1790, downloaded 53, added 1843, done',
    '',
  ].join('\n');
  const FAILED_SETUP: AgentSession['setup'] = {
    state: 'failed',
    exitCode: 2,
    startedAt: '2026-11-02T08:24:10.000Z',
    finishedAt: '2026-11-02T08:25:02.000Z',
    output: `${SETUP_OUTPUT}$ cargo build --locked\nerror: failed to download \`serde v1.0.228\`\nmake: *** [bootstrap] Error 2\nSetup script failed in 52s (exit code 2)\n`,
    outputTruncated: true,
  };
  const SETUP: Partial<Record<Scene, AgentSession['setup']>> = {
    'remote-preparing-checkout': {
      state: 'pending',
      output: SETUP_OUTPUT.split('\n').slice(0, 2).join('\n'),
    },
    'remote-running-setup': {
      state: 'running',
      startedAt: '2026-11-02T08:24:10.000Z',
      output: SETUP_OUTPUT,
    },
    'remote-starting-provider': {
      state: 'completed',
      exitCode: 0,
      startedAt: '2026-11-02T08:24:10.000Z',
      finishedAt: '2026-11-02T08:24:11.000Z',
      output: `${SETUP_OUTPUT}Setup script completed in 1s (exit code 0)\n`,
    },
    'remote-setup-failed': FAILED_SETUP,
    'remote-setup-retry': FAILED_SETUP,
    'remote-setup-retry-refused': FAILED_SETUP,
    'remote-setup-retrying': {
      state: 'running',
      startedAt: '2026-11-02T08:31:40.000Z',
      output:
        '$ make bootstrap\n\u001b[32m✓\u001b[0m rustup toolchain 1.92.0 installed\npnpm install --frozen-lockfile\n',
    },
  };
  const isSetupRetryScene = (s: Scene) => s.startsWith('remote-setup-retr');
  // The refused scene's daemon answer: the agent is not running on the machine.
  const REFUSED_RETRY = {
    ok: false as const,
    code: 'agent-not-running' as const,
    message: 'The agent is not running on Mac mini. Send it a message to start it, then retry.', // i18n-ignore (sample daemon message supplied as fixture content)
  };

  // Agents on E2B: a sandbox row while it runs or is paused; start fields and errors otherwise.
  const E2B_NODE = 'd-e2b-sandbox-1';
  const isE2bScene = (s: Scene) => s.startsWith('e2b-') || isAgent37Scene(s) || isVercelScene(s);
  const isAgent37Scene = (s: Scene) => s.startsWith('agent37-');
  const isVercelScene = (s: Scene) => s.startsWith('vercel-');
  const E2B_BOOTSTRAP_DETAIL =
    [
      "the sandbox's intentd did not mint a credential (exit 3): intentd or its tunnel did not start in the sandbox.",
      'Sandbox isx1k2v9 (intent/intent-node-4x8:0.240.0). The sandbox was deleted; no machine was added.',
      'Last intentd lines:',
      '02:21:04 INFO intentd 0.240.0 starting (node mode)',
      '02:21:34 ERROR tailcat: relay handshake timed out after 30s',
      '02:21:34 ERROR node: tunnel not ready; exiting with code 3',
    ].join('\n') +
    ' {"code":"cloud-machine-unavailable","provider":"e2b","reason":"bootstrap-failed","retryable":true}';
  const E2B_FAILED_AT = new Date(catalogNow() - 60_000).toISOString();
  const E2B_QUEUE = [
    {
      id: 'ral-q1',
      content: 'Sweep the docs folder for broken links and fix the ones you can.',
      messageMetadata: { fromPrincipalId: 'preview-author' },
      queuedAt: '2026-11-08T02:20:00.000Z',
      position: 0,
    },
  ];
  const E2B_ERRORS: Partial<Record<Scene, { code: string; detail: string }>> = {
    'e2b-quota': {
      code: 'cloud-quota',
      detail:
        'E2B refused a new sandbox: concurrency limit reached. {"code":"cloud-quota","provider":"e2b","limit":"concurrency","retryable":true}',
    },
    'e2b-profile-required': {
      code: 'cloud-profile-required',
      detail:
        'Work uses this backend\'s Claude sign-in, which E2B can\'t use. {"code":"cloud-profile-required","provider":"e2b","providerRef":"claude-code"}',
    },
    'e2b-unavailable': {
      code: 'cloud-machine-unavailable',
      detail:
        'E2B failed (503). No sandbox was left behind. {"code":"cloud-machine-unavailable","provider":"e2b","reason":"api-error","retryable":true,"status":503}',
    },
    'e2b-bootstrap-failed': { code: 'remote-launch-failed', detail: E2B_BOOTSTRAP_DETAIL },
    'e2b-bootstrap-not-queued': { code: 'remote-launch-failed', detail: E2B_BOOTSTRAP_DETAIL },
    'e2b-sandbox-lost': {
      code: 'remote-launch-failed',
      detail:
        'sandbox isx1k2v9 not found (404) while resuming. {"code":"cloud-machine-unavailable","provider":"e2b","reason":"sandbox-lost","retryable":true,"status":404}',
    },
    'e2b-template-missing': {
      code: 'remote-launch-failed',
      detail:
        'template intent/intent-node-4x8:0.240.0 not found in project intent. {"code":"cloud-machine-unavailable","provider":"e2b","reason":"template-missing","retryable":false}',
    },
    'e2b-relay-unreachable': {
      code: 'remote-launch-failed',
      detail:
        'the sandbox could not reach the relay in https://relay.example.com/derpmap.json; it was deleted. {"code":"cloud-machine-unavailable","provider":"e2b","reason":"relay-unreachable","retryable":true,"relayUrl":"https://relay.example.com/derpmap.json"}',
    },
    'agent37-no-capacity': {
      code: 'remote-launch-failed',
      detail:
        'Agent37 has no capacity for a vm 4x16 instance in ap-south (503). {"code":"cloud-machine-unavailable","provider":"agent37","reason":"no-capacity","retryable":true,"status":503}',
    },
    'agent37-wallet': {
      code: 'cloud-quota',
      detail:
        'Agent37 refused a new instance: insufficient_balance (402). Top up the Agent37 wallet. {"code":"cloud-quota","provider":"agent37","limit":"plan","retryable":false}',
    },
    'vercel-project-missing': {
      code: 'remote-launch-failed',
      detail:
        'Vercel answered 404 for project prj_preview000000000000000000. {"code":"cloud-machine-unavailable","provider":"vercel","reason":"project-missing","retryable":false,"status":404}',
    },
    'e2b-key-rejected': {
      code: 'remote-launch-failed',
      detail:
        'E2B answered 401 Unauthorized for GET /sandboxes. {"code":"cloud-machine-unavailable","provider":"e2b","reason":"key-rejected","retryable":false,"status":401}',
    },
  };
  const e2bAgent = (s: Scene): AgentSession =>
    agent('ral-e2b', 'Docs sweeper', {
      ...(isVercelScene(s)
        ? {
            nodeName: 'Vercel',
            placement: {
              target: 'cloud' as const,
              checkout: 'isolated' as const,
              cloudMachineId: VERCEL_ENTRY.id,
            },
          }
        : isAgent37Scene(s)
          ? {
              nodeName: 'Agent37',
              placement: {
                target: 'cloud' as const,
                checkout: 'isolated' as const,
                cloudMachineId: 'agent37-4b8d2e6f1a90',
              },
            }
          : {
              nodeName: 'E2B',
              placement: { target: 'e2b' as const, checkout: 'isolated' as const },
            }),
      ...(s === 'e2b-running' ||
      s === 'e2b-paused' ||
      s === 'e2b-picker-paused' ||
      s === 'e2b-started-turn' ||
      s === 'e2b-waking-turn'
        ? { nodeId: E2B_NODE, leaseId: 'lease-e2b', effectiveIsolation: 'isolated' as const }
        : {
            effectiveIsolation:
              s === 'e2b-picker-no-sandbox' ? ('isolated' as const) : ('pending' as const),
          }),
      ...(s === 'e2b-starting' || s === 'e2b-starting-turn'
        ? { cloudStart: { step: 'starting-daemon' } }
        : {}),
      ...(s === 'e2b-setup-turn'
        ? {
            setup: {
              state: 'running' as const,
              startedAt: '2026-11-02T08:24:10.000Z',
              output: SETUP_OUTPUT,
            },
          }
        : {}),
      ...(isTurnScene(s) ? { status: AgentStatus.Processing } : {}),
      ...(E2B_ERRORS[s] ? { status: AgentStatus.Error, placementError: E2B_ERRORS[s] } : {}),
      updatedAt: '2026-11-02T08:20:00.000Z',
    });
  const e2bSandbox = (s: Scene): RemoteMachine => ({
    ...machine(E2B_NODE, 'E2B · Docs sweeper', 'linux', 'x86_64', 'connected'),
    hosts: [],
    cloud: {
      provider: 'e2b',
      cloudMachineId: 'e2b',
      sandboxId: 'isx1k2v9',
      state:
        s === 'e2b-paused' || s === 'e2b-picker-paused'
          ? 'paused'
          : s === 'e2b-waking-turn'
            ? 'resuming'
            : 'running',
      template: 'intent/intent-node-4x8:0.240.0',
      size: '4x8',
      startedBy: { principalId: 'p-sam', displayName: 'Sam' },
      agentId: 'ral-e2b',
      workspaceId: WS,
      startedAt: T,
      runningSeconds: 2520,
    },
  });

  const agentsFor = (s: Scene): AgentSession[] => [
    ...(isE2bScene(s) ? [e2bAgent(s)] : []),
    agent('ral-local', 'Spec writer', { updatedAt: '2026-11-02T08:30:00.000Z' }),
    agent('ral-mac', 'iOS build fixer', {
      ...remote(
        MAC,
        s === 'long-machine-name' ? "Clement's Mac Studio in the upstairs office" : 'Mac mini',
        'macos',
        'aarch64',
      ),
      effectiveIsolation: STARTING_SCENES.includes(s) ? 'pending' : 'isolated',
      ...(s === 'remote-starting-provider' ? { status: AgentStatus.Active } : {}),
      ...(SETUP[s] ? { setup: SETUP[s] } : {}),
      ...(s === 'remote-update-required'
        ? {
            status: AgentStatus.Error,
            placementError: {
              code: 'remote-launch-failed',
              detail: `Update Intent on Mac mini to run agents for this workspace: it has submodules or a setup script. {"code":"machine-update-required","machineVersion":"0.11.120","backendVersion":"0.11.134","update":"machine","reason":"prepared-checkout"}`,
            },
          }
        : {}),
      ...(s === 'remote-failed'
        ? {
            status: AgentStatus.Error,
            placementError: {
              code: 'remote-launch-failed',
              detail: "node-provider-unavailable: Claude Code isn't signed in on Mac mini.",
            },
          }
        : {}),
      ...(s === 'remote-start-timeout'
        ? {
            status: AgentStatus.Error,
            placementError: {
              code: 'node-agent-start-failed',
              detail: 'request `initialize` timed out',
            },
          }
        : {}),
      updatedAt: '2026-11-02T08:24:00.000Z',
    }),
    agent('ral-mac-2', 'Xcode test runner', {
      ...remote(
        MAC,
        s === 'long-machine-name' ? "Clement's Mac Studio in the upstairs office" : 'Mac mini',
        'macos',
        'aarch64',
      ),
      effectiveIsolation: 'isolated',
      updatedAt: '2026-11-02T07:58:00.000Z',
    }),
    agent('ral-box', 'Linux perf check', {
      ...remote(BOX, 'Build box', 'linux', 'x86_64'),
      effectiveIsolation: 'isolated',
      nodeState: 'offline',
      updatedAt: '2026-11-02T06:10:00.000Z',
    }),
    ...(isLocalRunnerScene(s)
      ? [
          agent('ral-runner', 'Schema migrator', {
            ...remote(RUNNER, 'This computer (isolated)', 'linux', 'x86_64'),
            effectiveIsolation: 'isolated',
            ...(s === 'local-runner-unreachable' ? { nodeState: 'offline' as const } : {}),
            updatedAt: '2026-11-02T08:28:00.000Z',
          }),
        ]
      : []),
  ];

  const selectedAgentId = $derived(
    isE2bScene(scene)
      ? 'ral-e2b'
      : scene === 'local'
        ? 'ral-local'
        : scene === 'machine-unreachable'
          ? 'ral-box'
          : isLocalRunnerScene(scene)
            ? 'ral-runner'
            : 'ral-mac',
  );
  const agents = $derived(agentsFor(scene));
  const e2bQueued = $derived(!!E2B_ERRORS[scene] && scene !== 'e2b-bootstrap-not-queued');
  const selected = $derived(agents.find((a) => a.id === selectedAgentId) ?? agents[0]!);
  const turnWakeLine = $derived(
    scene === 'e2b-waking-turn' && agentCloudWaking(selected, e2bSandbox(scene)),
  );
  const tab = $derived<PanelTab>({
    id: 'ral-tab',
    type: 'agent',
    title: selected.name ?? '',
    agentId: selectedAgentId,
    closable: true,
  });

  let ready = $state(false);
  let pickerOpened = $state(false);
  let retryRefused = $state(false);

  // The refusal toast a refused retry shows (previews run no sagas).
  $effect(() => {
    if (!ready || scene !== 'remote-setup-retry-refused') return;
    notifySetupRetryRefused('Mac mini', REFUSED_RETRY);
    const timer = setInterval(() => {
      if (!document.querySelector('[data-sonner-toast]')) return;
      clearInterval(timer);
      retryRefused = true;
    }, 100);
    return () => clearInterval(timer);
  });

  // Open the composer's model picker so its empty state shows in the capture.
  $effect(() => {
    if (!ready || !OPEN_PICKER_SCENES.includes(scene)) return;
    const timer = setInterval(() => {
      const trigger = document
        .querySelector('#ral-composer [data-remote-model-machine]')
        ?.closest('button');
      if (!trigger || trigger.disabled || trigger.hasAttribute('data-remote-model-lock')) return;
      clearInterval(timer);
      trigger.click();
      pickerOpened = true;
    }, 100);
    return () => clearInterval(timer);
  });
  let draft = $state('');

  onMount(() => {
    const dispose = startPreviewStore(store);
    const previousProviders = selectProviderCatalogEntries.select(store.state);
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(WS),
        branch: 'ios-build-fix',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        title: 'Fix the iOS build',
        path: '/tmp/remote-agent-location-preview',
        status: WorkspaceStatus.Active,
        createdAt: T,
        updatedAt: T,
        myRole: 'owner',
        canManage: true,
      }),
    );
    store.dispatch(
      initializeLayout(WS, {
        root: { type: 'panel', panelId: 'ral-panel' },
        panels: { 'ral-panel': { id: 'ral-panel', tabs: [tab], activeTabId: tab.id } },
        focusedPanelId: 'ral-panel',
        columnCount: 1,
      }),
    );
    ready = true;
    return () => {
      for (const a of agentsFor(scene)) store.dispatch(removeSession(a.id));
      store.dispatch(providerCatalogLoaded({ providers: previousProviders }));
      store.dispatch(clearPanelLayout(WS));
      store.dispatch(removeWorkspaceEntity(WS));
      dispose();
    };
  });

  $effect(() => {
    const s = scene;
    admitLegacyPrincipal('owner', isSetupRetryScene(s) ? { remoteSetupRetry: 1 } : {});
    if (isPickerScene(s)) {
      store.dispatch(providerCatalogLoaded(pickerCatalog(s)));
      for (const providerId of ['claude-code', 'codex', 'droid'])
        store.dispatch(setProviderEnabled({ providerId, enabled: true }));
      // This backend's labels for the machine's model ids.
      store.dispatch(
        providerModelsLoaded(
          'claude-code',
          {
            models: [
              { value: 'opus', label: 'Opus 5.5', description: 'Most capable' },
              { value: 'sonnet', label: 'Sonnet 5', description: 'Fast and capable' },
              { value: 'haiku', label: 'Haiku 5', description: 'Quick everyday tasks' },
            ],
          },
          0,
        ),
      );
      if (s === 'picker-machine-without-models')
        store.dispatch(
          providerModelsLoaded(
            PERSONAL_PROFILE.providerRef,
            {
              models: [
                { value: 'opus', label: 'Opus 5.5', description: 'Most capable' },
                { value: 'sonnet', label: 'Sonnet 5', description: 'Fast and capable' },
              ],
            },
            0,
          ),
        );
    } else {
      store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
    }
    const mac = machine(
      MAC,
      'Mac mini',
      'macos',
      'aarch64',
      s === 'machine-revoked' ? 'revoked' : 'connected',
    );
    store.dispatch(
      remoteMachinesLoaded({
        supported: true,
        machines: [
          isPickerScene(s) && s !== 'picker-missing'
            ? {
                ...mac,
                capabilities: s === 'picker-machine-without-models' ? NO_MODELS_REPORT : MAC_REPORT,
                observedAt: reportedAt(s),
              }
            : mac,
          machine(BOX, 'Build box', 'linux', 'x86_64', 'unreachable'),
          ...(isLocalRunnerScene(s)
            ? [
                {
                  ...machine(
                    RUNNER,
                    'This computer (isolated)',
                    'linux',
                    'x86_64',
                    s === 'local-runner-unreachable' ? 'unreachable' : 'connected',
                  ),
                  localRunner: true as const,
                },
              ]
            : []),
        ],
        localFingerprint: null,
        executorBackends: null,
      }),
    );
    store.dispatch(
      cloudMachinesLoaded({
        supported: true,
        providers: isVercelScene(s) ? [VERCEL_ENTRY] : [],
        machines:
          s === 'e2b-running' ||
          s === 'e2b-paused' ||
          s === 'e2b-picker-paused' ||
          s === 'e2b-waking-turn'
            ? [e2bSandbox(s)]
            : [],
        readAt: 0,
      }),
    );
    store.dispatch(bulkUpsertSessions(agentsFor(s)));
  });
</script>

{#snippet cloudWakeLine()}
  <AgentPlacementNotice agentId={selectedAgentId} phaseLine />
{/snippet}

<div
  class="flex h-[720px] w-full min-w-0 bg-background text-foreground"
  data-remote-agent-location-scene={scene}
  data-ready={ready &&
  (pickerOpened || !OPEN_PICKER_SCENES.includes(scene)) &&
  (retryRefused || scene !== 'remote-setup-retry-refused')
    ? ''
    : undefined}
>
  <aside class="flex w-[300px] shrink-0 flex-col border-r border-border bg-sidebar">
    <h6 class="px-4 pb-1 pt-4 text-ui font-semibold text-foreground">Agents</h6>
    <section class="px-2 pb-4">
      {#if ready}
        <WorkspaceAgentsList {agents} {selectedAgentId} onSelect={() => {}} />
      {/if}
    </section>
  </aside>

  <main class="flex min-w-0 flex-1 flex-col" data-panel-id="ral-panel">
    {#if ready}
      {#key selectedAgentId}
        <AgentStatusBar agentId={selectedAgentId} />
      {/key}
      <div class="bg-card text-card-foreground">
        <PanelTabBar
          tabs={[tab]}
          activeTabId={tab.id}
          panelId="ral-panel"
          workspaceId={WS}
          isFocused
        />
      </div>
    {/if}
    <div class="flex min-h-0 flex-1 flex-col items-center">
      <div class="flex w-full max-w-[760px] flex-1 flex-col justify-end px-6 pb-4">
        {#if ready && isTurnScene(scene)}
          <div class="mb-8 ml-auto max-w-md rounded-lg bg-muted px-3 py-2 type-body">
            Sweep the docs folder for broken links and fix the ones you can.
          </div>
          <StreamingStatus
            isProcessing
            statusEvents={SENT_PROMPT}
            startLine={turnWakeLine ? cloudWakeLine : null}
          />
        {/if}
        {#if ready}
          {#key selectedAgentId}
            <AgentPlacementNotice
              agentId={selectedAgentId}
              failedAt={E2B_ERRORS[scene] ? E2B_FAILED_AT : null}
              queued={e2bQueued}
              onRetry={() => {}}
            />
          {/key}
        {/if}
      </div>
      <div class="w-full max-w-[760px] px-6 pb-6" id="ral-composer">
        {#if e2bQueued}
          <div class="pb-2">
            <QueuedMessageList ownPrincipalId="preview-author" messages={E2B_QUEUE} />
          </div>
        {/if}
        {#if ready}
          {#key selectedAgentId}
            <SimpleRichInput
              bind:value={draft}
              workspace={null}
              agentId={selectedAgentId}
              placeholder="Message {selected.name}"
              tooltipPortalTarget="#ral-composer"
              onsubmit={() => {}}
            />
          {/key}
        {/if}
      </div>
    </div>
  </main>
</div>
