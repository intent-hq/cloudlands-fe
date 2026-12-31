import { definePreview } from '$lib/component-catalog/preview-definition';
import { PREVIEW_FIXTURE_TIMESTAMPS } from '$lib/component-catalog/preview-fixtures';
import { store } from '$store/renderer/store';
import {
  agentMemoryBreakdownClosed,
  agentMemoryUsageRequested,
  agentMemoryUsageSucceeded,
  connectionStatusChanged,
  heartbeatFailed,
  systemStatusFailure,
  systemStatusSuccess,
  unslothStatusFailure,
  unslothStatusSuccess,
} from '$store/renderer/slices/daemon-health/daemon-health-slice';
import { selectDaemonConnectionGeneration } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
import type {
  AgentMemoryUsageWirePayload,
  BackendTransportInfo,
  DaemonLoadAverage,
  DaemonStatusCheckFailureKind,
  SystemStatusWirePayload,
  UnslothStatusWirePayload,
} from '$store/renderer/slices/daemon-health/daemon-health-types';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { selectConnections } from '$store/renderer/slices/connections/connections-selectors';
import type { ConnectionRecord } from '$shared/types/connections';
import {
  removeWorkspaceEntity,
  setWorkspaceEntity,
} from '$store/renderer/slices/workspace/workspace-slice';
import { WorkspaceStatus } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { cloudMachinesLoaded } from '$features/cloud-machines/cloud-machines-slice';
import { E2B_SANDBOXES } from '../../../test/cloud-machines-preview';
import DaemonStatusIndicator from './DaemonStatusIndicator.svelte';
import { catalogNow } from '$lib/component-catalog/catalog-clock';

// Every scene connects to its own daemon: a distinct `target` makes the
// reducer treat the connect as a genuine daemon switch, which drops the
// previous scene's stats and freshness instead of keeping them as a
// same-daemon reconnect would. `sidecar-uds` never renders the target.
let daemonSerial = 0;
const nextTransport = () => ({
  mode: 'sidecar-uds' as const,
  target: `/tmp/preview-daemon-${(daemonSerial += 1)}.sock`,
  pinnedVersion: '0.9.1',
});

const statusPayload: SystemStatusWirePayload = {
  running: true,
  listenMode: 'uds',
  transports: ['uds'],
  port: null,
  clients: 2,
  agents: 1,
  maxAgents: 8,
  version: '0.9.1',
  uptimeSeconds: 5400,
  cpuPercent: 3.2,
  memoryBytes: 157286400,
  fingerprint: null,
  protocolVersion: '2.5',
  host: { os: 'macos', arch: 'aarch64', hasDisplay: true, locality: 'local' },
};

const unslothServer = (phase: string): UnslothStatusWirePayload => ({
  running: true,
  repoId: 'unsloth/Qwen3.8-27B-GGUF',
  port: 8888,
  pid: 51200,
  uptimeSecs: 17,
  phase,
  cpuPercent: 4,
  memoryBytes: 650_330_112,
  attachedAgentCount: 2,
});

// A daemon running two models: the most recently used one at the top level
// and every server in `servers`, each with its own agent count.
const unslothTwoServers: UnslothStatusWirePayload = {
  ...unslothServer('ready'),
  servers: [
    {
      repoId: 'unsloth/Qwen3.8-27B-GGUF',
      port: 8888,
      pid: 51200,
      uptimeSecs: 940,
      phase: 'ready',
      cpuPercent: 4,
      memoryBytes: 41_000_000_000,
      attachedAgentCount: 2,
    },
    {
      repoId: 'unsloth/Qwen3.5-9B-GGUF',
      port: 18889,
      pid: 51344,
      uptimeSecs: 21,
      phase: 'minting',
      cpuPercent: 12,
      memoryBytes: 2_100_000_000,
      attachedAgentCount: 0,
    },
  ],
};

// A daemon that has sampled its process tree: the agent memory row appears
// and opens the per-agent breakdown.
const agentMemoryStatusPayload: SystemStatusWirePayload = {
  ...statusPayload,
  agents: 2,
  childProcesses: 9,
  childMemoryBytes: 3_650_000_000,
  childMemoryPeakBytes: 6_970_000_000,
  agentMemoryBytes: 3_221_225_472,
  agentProcessCount: 2,
};

// Wire order is memory-descending, as the daemon guarantees.
const agentMemoryUsage: AgentMemoryUsageWirePayload = {
  sampledAt: PREVIEW_FIXTURE_TIMESTAMPS.updatedAt,
  totalBytes: 3_221_225_472,
  agents: [
    {
      agentId: 'agent-2f1c',
      agentName: 'Implement dark mode',
      workspaceId: 'ws-dark-mode',
      provider: 'claude',
      model: 'claude-sonnet-4',
      rootPid: 48213,
      processCount: 3,
      memoryBytes: 2_147_483_648,
      processes: [
        {
          pid: 48213,
          parentPid: 4120,
          name: 'claude-code-acp',
          cmdline:
            '/usr/local/lib/node_modules/@zed-industries/claude-code-acp/dist/index.js --stdio',
          memoryBytes: 1_288_490_189,
        },
        {
          pid: 48250,
          parentPid: 48213,
          name: 'node',
          cmdline:
            'node /home/dev/.cache/intent/mcp/workspace-mcp/server.js --workspace ws-dark-mode',
          memoryBytes: 536_870_912,
        },
        {
          pid: 48311,
          parentPid: 48250,
          name: 'esbuild',
          cmdline:
            '/home/dev/repo/node_modules/@esbuild/linux-x64/bin/esbuild --service=0.25.0 --ping',
          memoryBytes: 322_122_547,
        },
      ],
    },
    {
      agentId: 'agent-9b07',
      agentName: 'Fix flaky CT spec',
      workspaceId: 'ws-flaky-ct',
      provider: 'codex',
      rootPid: 48902,
      processCount: 1,
      memoryBytes: 1_073_741_824,
      processes: [
        {
          pid: 48902,
          parentPid: 4120,
          name: 'codex',
          cmdline: '/usr/local/bin/codex --acp --model gpt-5-codex',
          memoryBytes: 1_073_741_824,
        },
      ],
    },
  ],
};

// Agents this machine runs for other daemons (§5.5 `remoteOwner`): built
// from the executor launch, so they carry no agent name.
const remoteAgentMemoryUsage = {
  ...agentMemoryUsage,
  totalBytes: 4_026_531_840,
  agents: [
    agentMemoryUsage.agents[0],
    {
      agentId: '7d4e91b2-0c3a-4f5e-8a61-2b9c0d7e3f41',
      workspaceId: 'ws-remote-docs',
      provider: 'claude-code',
      model: 'claude-sonnet-4',
      remoteOwner: { backendId: 'backend-3f9a1c', backendName: 'Studio MacBook Pro' },
      rootPid: 49120,
      processCount: 1,
      memoryBytes: 536_870_912,
      processes: [
        {
          pid: 49120,
          parentPid: 4120,
          name: 'claude-code-acp',
          cmdline: '/usr/local/bin/claude-code-acp --stdio',
          memoryBytes: 536_870_912,
        },
      ],
    },
    agentMemoryUsage.agents[1],
    {
      agentId: 'c81f0a6d-55e2-4b8a-9d73-61e0f2a4b9c5',
      workspaceId: 'ws-remote-ci',
      provider: 'codex',
      remoteOwner: { backendId: 'a92e04d7-1b6c-4f3a-8e5d-0c7b9a2f6e18', backendName: '' },
      rootPid: 49388,
      processCount: 1,
      memoryBytes: 268_435_456,
      processes: [
        {
          pid: 49388,
          parentPid: 4120,
          name: 'codex',
          cmdline: '/usr/local/bin/codex --acp',
          memoryBytes: 268_435_456,
        },
      ],
    },
  ],
} satisfies AgentMemoryUsageWirePayload;

// Hosted rows from a backend whose launch carries the agent name and its
// workspace title; the second hosted row keeps the older shape. Local rows
// carry no title: the scene stores one local workspace for the client to
// resolve, and leaves the other unresolved.
const labeledAgentMemoryUsage = {
  ...remoteAgentMemoryUsage,
  agents: remoteAgentMemoryUsage.agents.map((agent) => {
    if (agent.workspaceId === 'ws-remote-docs') {
      return { ...agent, agentName: 'Write release notes', workspaceTitle: 'Docs refresh' };
    }
    return agent;
  }),
} satisfies AgentMemoryUsageWirePayload;

const generation = () => selectDaemonConnectionGeneration.select(store.state);

// Live uptime is base uptime plus time elapsed since the last successful
// check, so anchor that check near "now" rather than at a fixed past date.
const LAST_SUCCESS_AGE_MS = 90_000;
const lastSuccessAt = () => new Date(catalogNow() - LAST_SUCCESS_AGE_MS).toISOString();

interface Scenario {
  stats?: boolean;
  transport?: BackendTransportInfo;
  /** Report agent-attributed memory and seed the breakdown the row opens. */
  agentMemory?: boolean;
  /** Seed the breakdown with agents run for other backends (needs `agentMemory`). */
  remoteAgents?: boolean | 'labeled';
  /** `system.status.remoteLinks`; omitted models an older daemon. */
  remoteLinks?: { backends: number; machines: number };
  /** `system.status.hostCpuPercent`; omitted models an older daemon or pre-delta sample. */
  hostCpuPercent?: number;
  /** `system.status.loadAverage`; omitted models Windows or an older daemon. */
  loadAverage?: DaemonLoadAverage;
  /** Seed saved machines so the menu shows its Machines list. */
  machines?: boolean;
  /** Paused E2B sandboxes seeded into the cloud-machine rows. */
  pausedSandboxes?: number;
  /** Phase of a running managed Unsloth server; omitted means none runs. */
  unslothPhase?: string;
  /** Report two running Unsloth servers: `per-model` stops one, `stop-all` only all. */
  unslothServers?: 'per-model' | 'stop-all';
  failures?:
    | { kind: DaemonStatusCheckFailureKind; count: number }
    | DaemonStatusCheckFailureKind[]
    | 'heartbeat';
}

function failureKinds(
  failures: Exclude<NonNullable<Scenario['failures']>, 'heartbeat'>,
): DaemonStatusCheckFailureKind[] {
  return Array.isArray(failures)
    ? failures
    : Array.from({ length: failures.count }, () => failures.kind);
}

const savedMachines: ConnectionRecord[] = [
  {
    id: 'local',
    label: 'This machine',
    host: null,
    port: null,
    fingerprint: null,
    isLocal: true,
    status: 'connected',
  },
  {
    id: 'studio-mac',
    label: 'Studio Mac',
    host: '192.0.2.4',
    port: 5179,
    fingerprint: 'AA:BB',
    isLocal: false,
    status: 'connected',
  },
  {
    id: 'build-box',
    label: 'Build box',
    host: '192.0.2.10',
    port: 5179,
    fingerprint: 'BB:01',
    isLocal: false,
    status: 'disconnected',
  },
];

// The store is shared, so two live scenes would render the same merged
// state. Refuse the overlap (`state=all`) rather than show a misleading grid.
let liveScenes = 0;

// The trigger is a dot; open it and the "Status - …" submenu to see the
// details panel this preview is about.
function setup({
  stats = true,
  transport,
  agentMemory = false,
  remoteAgents = false,
  remoteLinks,
  hostCpuPercent,
  loadAverage,
  failures,
  machines = false,
  pausedSandboxes = 0,
  unslothPhase,
  unslothServers,
}: Scenario) {
  return () => {
    if (liveScenes > 0) {
      throw new Error(
        'The daemon status indicator preview drives the shared daemon-health store and can only show one state at a time; open a single state instead of "all".',
      );
    }
    liveScenes += 1;
    store.dispatch(connectionStatusChanged('connected', transport ?? nextTransport()));
    const before = store.state.connections;
    const previousConnections = selectConnections.select(store.state);
    if (machines) {
      store.dispatch(
        connectionsListReceived({
          connections: savedMachines,
          activeId: 'local',
          windowBackendId: 'local',
        }),
      );
    }
    if (stats) {
      store.dispatch(
        systemStatusSuccess(
          {
            ...(agentMemory ? agentMemoryStatusPayload : statusPayload),
            ...(remoteLinks ? { remoteLinks } : {}),
            ...(hostCpuPercent !== undefined ? { hostCpuPercent } : {}),
            ...(loadAverage ? { loadAverage } : {}),
          },
          lastSuccessAt(),
          generation(),
        ),
      );
    }
    if (unslothPhase) store.dispatch(unslothStatusSuccess(unslothServer(unslothPhase)));
    if (unslothServers) {
      store.dispatch(
        unslothStatusSuccess({ ...unslothTwoServers, stopByModel: unslothServers === 'per-model' }),
      );
    }
    if (pausedSandboxes > 0) {
      store.dispatch(
        cloudMachinesLoaded({
          supported: true,
          providers: [],
          machines: Array.from({ length: pausedSandboxes }, (_, i) => ({
            ...E2B_SANDBOXES[2],
            id: `paused-${i}`,
          })),
          readAt: 0,
        }),
      );
    }
    if (remoteAgents === 'labeled') {
      store.dispatch(
        setWorkspaceEntity({
          id: WorkspaceId('ws-dark-mode'),
          title: 'Dark mode toggle',
          repositoryName: 'intent',
          branch: 'feat/dark-mode',
          status: WorkspaceStatus.Active,
          changesets: [],
          timeline: [],
          conversationInfo: [],
          ...PREVIEW_FIXTURE_TIMESTAMPS,
        }),
      );
    }
    if (agentMemory) {
      // No saga runs in the preview, so the breakdown's first open shows this
      // seeded sample instead of waiting on agent.memoryUsage.
      store.dispatch(agentMemoryUsageRequested());
      store.dispatch(
        agentMemoryUsageSucceeded(
          remoteAgents === 'labeled'
            ? labeledAgentMemoryUsage
            : remoteAgents
              ? remoteAgentMemoryUsage
              : agentMemoryUsage,
        ),
      );
    }
    if (failures === 'heartbeat') {
      store.dispatch(heartbeatFailed());
    } else if (failures) {
      for (const kind of failureKinds(failures)) {
        store.dispatch(
          systemStatusFailure(
            { kind, failedAt: PREVIEW_FIXTURE_TIMESTAMPS.updatedAt },
            generation(),
          ),
        );
      }
    }
    return () => {
      liveScenes -= 1;
      if (unslothPhase || unslothServers) store.dispatch(unslothStatusFailure());
      if (pausedSandboxes > 0) {
        store.dispatch(
          cloudMachinesLoaded({ supported: false, providers: [], machines: [], readAt: 0 }),
        );
      }
      if (agentMemory) store.dispatch(agentMemoryBreakdownClosed());
      if (remoteAgents === 'labeled') store.dispatch(removeWorkspaceEntity('ws-dark-mode'));
      store.dispatch(connectionStatusChanged('disconnected'));
      if (machines) {
        store.dispatch(
          connectionsListReceived({
            connections: previousConnections,
            activeId: before.activeId,
            windowBackendId: before.windowBackendId,
          }),
        );
      }
    };
  };
}

export const preview = definePreview<Record<string, never>>({
  id: 'daemon-status-indicator',
  title: 'Daemon status indicator',
  defaultState: 'degraded-timeout',
  states: {
    healthy: {
      props: {},
      setup: setup({
        hostCpuPercent: 24.6,
        loadAverage: { one: 1.42, five: 1.18, fifteen: 0.95 },
      }),
    },
    'high-load-average': {
      props: {},
      setup: setup({
        agentMemory: true,
        hostCpuPercent: 100,
        loadAverage: { one: 14.85, five: 12.4, fifteen: 10.05 },
      }),
    },
    'saved-machines': { props: {}, setup: setup({ machines: true }) },
    'remote-route': {
      props: {},
      setup: setup({
        transport: {
          mode: 'external-ws',
          target: 'wss:172.16.10.97:5181',
          connectedVia: 'tunnel',
        },
      }),
    },
    'long-endpoint': {
      props: {},
      setup: setup({
        transport: { mode: 'external-ws', target: `wss:${'a'.repeat(160)}:5181` },
      }),
    },
    'agent-memory': { props: {}, setup: setup({ agentMemory: true }) },
    'remote-agents': {
      props: {},
      setup: setup({
        agentMemory: true,
        remoteAgents: true,
        remoteLinks: { backends: 2, machines: 1 },
      }),
    },
    'remote-agents-labeled': {
      props: {},
      setup: setup({
        agentMemory: true,
        remoteAgents: 'labeled',
        remoteLinks: { backends: 2, machines: 1 },
      }),
    },
    'remote-agents-no-links': {
      props: {},
      setup: setup({
        agentMemory: true,
        remoteAgents: true,
        remoteLinks: { backends: 0, machines: 0 },
      }),
    },
    'connected-daemons': {
      props: {},
      setup: setup({ agentMemory: true, remoteLinks: { backends: 0, machines: 1 } }),
    },
    'links-backends-only': {
      props: {},
      setup: setup({ agentMemory: true, remoteLinks: { backends: 1, machines: 0 } }),
    },
    'links-both': {
      props: {},
      setup: setup({ agentMemory: true, remoteLinks: { backends: 2, machines: 3 } }),
    },
    'links-paused-only': {
      props: {},
      setup: setup({
        agentMemory: true,
        remoteLinks: { backends: 0, machines: 0 },
        pausedSandboxes: 1,
      }),
    },
    'links-live-and-paused': {
      props: {},
      setup: setup({
        agentMemory: true,
        remoteLinks: { backends: 2, machines: 2 },
        pausedSandboxes: 1,
      }),
    },
    'unsloth-minting': { props: {}, setup: setup({ unslothPhase: 'minting' }) },
    'unsloth-ready': { props: {}, setup: setup({ unslothPhase: 'ready' }) },
    'unsloth-two-servers': { props: {}, setup: setup({ unslothServers: 'per-model' }) },
    'unsloth-two-servers-stop-all': { props: {}, setup: setup({ unslothServers: 'stop-all' }) },
    'degraded-timeout': {
      props: {},
      setup: setup({ failures: { kind: 'timeout', count: 1 } }),
    },
    'degraded-timeouts': {
      props: {},
      setup: setup({ failures: { kind: 'timeout', count: 3 } }),
    },
    'degraded-check-failed': {
      props: {},
      setup: setup({ failures: { kind: 'status-check-failed', count: 1 } }),
    },
    'degraded-mixed-failures': {
      props: {},
      setup: setup({ failures: ['status-check-failed', 'status-check-failed', 'timeout'] }),
    },
    'degraded-no-context': { props: {}, setup: setup({ failures: 'heartbeat' }) },
    'degraded-no-stats': {
      props: {},
      setup: setup({ stats: false, failures: { kind: 'timeout', count: 1 } }),
    },
  },
});

export default DaemonStatusIndicator;
