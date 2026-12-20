/**
 * @vitest-environment jsdom
 *
 * Where a remote agent runs: the agent-row machine badge, the status bar at the
 * top of its chat (starting, setup) and the conversation notices (errors).
 * Badges describe existing work, so they show without the machine list; the
 * list (`remoteMachines: 1`) adds "access revoked" and the "Check again" action.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { AgentStatus, type AgentSession } from '$shared/types';
import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
import type { RemoteMachine } from '$shared/types/remote-machines';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import { MOCK_PROVIDER_CATALOG } from '../../test/fixtures/provider-catalog.fixture';
import AgentLocationBadge from './AgentLocationBadge.svelte';
import AgentPlacementNotice from './AgentPlacementNotice.svelte';
import AgentStatusBar from './AgentStatusBar.svelte';
import { remoteMachinesLoaded } from './remote-machines-slice';

const navigation = vi.hoisted(() => ({ navigateToSettings: vi.fn(async () => {}) }));
vi.mock('$lib/utils/workspace-navigation', () => navigation);

// A fresh id per test: node provenance fields deliberately survive
// placement-stripped upserts of the same agent.
let AGENT = 'agent-remote-0';
let agentSeq = 0;
const session = (extra: Partial<AgentSession> = {}): AgentSession =>
  ({
    id: AgentId(AGENT),
    backendSessionId: null,
    workspaceId: WorkspaceId('ws-1'),
    name: 'iOS build fixer',
    status: AgentStatus.Idle,
    messages: [],
    createdAt: '2026-11-02T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
    nodeId: 'node-mac',
    nodeName: 'Mac mini',
    leaseId: 'lease-1',
    placement: { target: 'remote', checkout: 'isolated', os: 'macos', arch: 'aarch64' },
    effectiveIsolation: 'isolated',
    ...extra,
  }) as AgentSession;

const machine = (state: RemoteMachine['state']): RemoteMachine => ({
  id: 'node-mac',
  name: 'Mac mini',
  hosts: [],
  port: 7443,
  fingerprint: 'fp',
  state,
  runningAgents: 1,
  addedAt: '2026-11-01T00:00:00Z',
});

function seed(agent: AgentSession, opts: { machine?: RemoteMachine; supported?: boolean } = {}) {
  store.dispatch(
    remoteMachinesLoaded({
      supported: opts.supported ?? true,
      machines: opts.machine ? [opts.machine] : [],
      localFingerprint: null,
      executorBackends: null,
    }),
  );
  store.dispatch(bulkUpsertSessions([agent], { preserveExplicitRuntimeFlags: true }));
}

const notice = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-agent-placement-notice]');

beforeEach(() => {
  AGENT = `agent-remote-${++agentSeq}`;
  store.init();
  store.dispatch(backendReconnected());
  navigation.navigateToSettings.mockClear();
});
afterEach(() => cleanup());

describe('agent row machine badge', () => {
  it('names the machine for a remote agent without the machine list', () => {
    seed(session(), { supported: false });
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    const badge = container.querySelector('[data-agent-machine-badge="icon"]');
    expect(badge?.getAttribute('aria-label')).toBe('Runs on Mac mini · macOS arm64');
  });

  it('adds no nested control inside the row button', () => {
    seed(session());
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    expect(container.querySelector('[role="button"], [tabindex], button')).toBeNull();
  });

  it('renders nothing for a local agent', () => {
    seed(session({ placement: undefined, nodeId: undefined, nodeName: undefined }));
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    expect(container.querySelector('[data-agent-machine-badge]')).toBeNull();
  });

  it('marks access revoked from the machine list', () => {
    seed(session(), { machine: machine('revoked') });
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    const badge = container.querySelector('[data-agent-machine-badge]');
    expect(badge?.getAttribute('data-agent-machine-state')).toBe('revoked');
    expect(badge?.getAttribute('aria-label')).toContain('Access revoked');
  });
});

describe("agent row machine badge on the backend's own local runner", () => {
  const runner = (state: RemoteMachine['state']): RemoteMachine => ({
    ...machine(state),
    name: 'This computer (isolated)',
    localRunner: true,
  });
  const onRunner = () => session({ nodeName: 'This computer (isolated)' });
  const connect = () =>
    store.dispatch(
      connectionsListReceived({
        connections: [
          {
            id: 'hub',
            label: 'Hub server',
            host: '192.0.2.1',
            port: 5179,
            fingerprint: 'AA:01',
            isLocal: false,
            status: 'connected',
          },
        ],
        activeId: 'hub',
        windowBackendId: 'hub',
      }),
    );

  it('renders nothing while the runner is connected, as for a local agent', () => {
    connect();
    seed(onRunner(), { machine: runner('connected') });
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    expect(container.querySelector('[data-agent-machine-badge]')).toBeNull();
  });

  it('names the host when the runner cannot be reached', () => {
    connect();
    seed(onRunner(), { machine: runner('unreachable') });
    const { container } = render(AgentLocationBadge, { agentId: AGENT });
    const label = container.querySelector('[data-agent-machine-badge]')?.getAttribute('aria-label');
    expect(label).toContain('Hub server');
    expect(label).not.toContain('isolated');
  });

  it('names the host in the conversation notice', () => {
    connect();
    seed(onRunner(), { machine: runner('unreachable') });
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain('Hub server');
    expect(text).not.toContain('(isolated)');
    // The host cannot fail to reach itself: the notice names its separate process.
    expect(text).not.toContain('Hub server could not reach Hub server');
  });

  it('offers no machine settings for a host process that refused access', () => {
    connect();
    seed(onRunner(), { machine: runner('revoked') });
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('revoked');
    expect(notice(container)?.textContent).not.toContain('Hub server revoked');
    expect(notice(container)?.querySelector('button')).toBeNull();
  });
});

describe('agent placement notice and status bar', () => {
  it('shows nothing for a recorded agent that has not launched (transferred, idle)', () => {
    seed(session({ effectiveIsolation: 'pending', status: AgentStatus.Completed }));
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    expect(notice(container)).toBeNull();
  });

  it('shows nothing while a remote agent runs normally', () => {
    seed(session());
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    expect(notice(container)).toBeNull();
  });

  it('leaves starting and setup to the status bar, out of the conversation', async () => {
    seed(session({ effectiveIsolation: 'pending', status: AgentStatus.Active }));
    const inline = render(AgentPlacementNotice, { agentId: AGENT }).container;
    const bar = render(AgentStatusBar, { agentId: AGENT }).container;
    const states = () => [bar, inline].map((c) => notice(c)?.dataset.agentPlacementNotice ?? null);
    expect(states()).toEqual(['starting', null]);
    seed(session({ setup: { state: 'running', startedAt: '2026-11-02T08:00:05Z' } }));
    await waitFor(() => expect(states()).toEqual(['setup-running', null]));
    seed(session({ setup: { state: 'failed', exitCode: 1 } }));
    await waitFor(() => expect(states()).toEqual(['setup-failed', null]));
  });

  it('shows nothing in the status bar for errors the conversation shows', () => {
    seed(session(), { machine: machine('unreachable') });
    const { container } = render(AgentStatusBar, { agentId: AGENT });
    expect(notice(container)).toBeNull();
  });

  it('hides a failed setup once dismissed, and shows a later failure again', async () => {
    const failed = (finishedAt: string) =>
      session({ setup: { state: 'failed', exitCode: 1, startedAt: finishedAt, finishedAt } });
    seed(failed('2026-11-02T08:00:09Z'));
    const { container, getByRole } = render(AgentStatusBar, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('setup-failed');
    await fireEvent.click(getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(notice(container)).toBeNull());
    seed(failed('2026-11-02T09:00:00Z'));
    await waitFor(() =>
      expect(notice(container)?.dataset.agentPlacementNotice).toBe('setup-failed'),
    );
  });

  it('shows a later failure after dismissing one that has no end time', async () => {
    const failed = (startedAt: string) =>
      session({ setup: { state: 'failed', exitCode: 1, startedAt } });
    seed(failed('2026-11-02T08:00:05Z'));
    const { container, getByRole } = render(AgentStatusBar, { agentId: AGENT });
    await fireEvent.click(getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(notice(container)).toBeNull());
    seed(failed('2026-11-02T09:00:00Z'));
    await waitFor(() =>
      expect(notice(container)?.dataset.agentPlacementNotice).toBe('setup-failed'),
    );
  });

  it('says the agent is starting on its machine', () => {
    seed(session({ effectiveIsolation: 'pending', status: AgentStatus.Active }));
    const { container } = render(AgentStatusBar, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('starting');
    expect(notice(container)?.textContent).toContain('Starting on Mac mini…');
  });

  it('leaves the start to the home banner while the home opens on the same machine', () => {
    seed(session({ effectiveIsolation: 'pending', status: AgentStatus.Active }));
    const { container } = render(AgentStatusBar, {
      agentId: AGENT,
      homeOpeningNodeId: 'node-mac',
    });
    expect(notice(container)).toBeNull();
  });

  it('still says the agent is starting while the home opens on another machine', () => {
    seed(session({ effectiveIsolation: 'pending', status: AgentStatus.Active }));
    const { container } = render(AgentStatusBar, {
      agentId: AGENT,
      homeOpeningNodeId: 'node-other',
    });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('starting');
  });

  it('says it is preparing the checkout, then running setup, with the output on request', async () => {
    seed(session({ effectiveIsolation: 'pending', setup: { state: 'pending' } }));
    const { container, getByRole, queryByRole } = render(AgentStatusBar, {
      agentId: AGENT,
    });
    expect(notice(container)?.textContent).toContain('Starting on Mac mini…');
    expect(notice(container)?.textContent).toContain('Preparing checkout');
    expect(queryByRole('button', { name: 'Show output' })).toBeNull();

    seed(
      session({
        effectiveIsolation: 'pending',
        setup: {
          state: 'running',
          startedAt: '2026-11-02T08:00:05Z',
          output: 'Fetching packages/intentd\u2026\n\u001b[32mnpm ci\u001b[0m\n',
          outputTruncated: true,
        },
      }),
    );
    await waitFor(() => expect(notice(container)?.textContent).toContain('Running setup'));
    expect(queryByRole('log')).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Show output' }));
    const log = getByRole('log', { name: 'Setup output on Mac mini' });
    expect(log.textContent).toContain('Fetching packages/intentd…');
    expect(log.textContent).toContain('npm ci');
    expect(log.textContent).not.toContain('\u001b');
    expect(notice(container)?.textContent).toContain('Earlier output was dropped.');
    await fireEvent.click(getByRole('button', { name: 'Hide output' }));
    expect(queryByRole('log')).toBeNull();
  });

  it('switches to Starting <provider> once setup finishes while waiting for the provider', async () => {
    store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
    seed(
      session({
        effectiveIsolation: 'pending',
        status: AgentStatus.Active,
        provider: 'claude-code',
        setup: {
          state: 'completed',
          exitCode: 0,
          startedAt: '2026-11-02T08:00:05Z',
          finishedAt: '2026-11-02T08:00:06Z',
          output: 'Setup script completed in 1s (exit code 0)\n',
        },
      }),
    );
    const { container, getByRole } = render(AgentStatusBar, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('starting');
    expect(text).toContain('Starting on Mac mini…');
    expect(text).toContain('Starting Claude Code');
    expect(text).toContain('Waiting for Claude Code to start there.');
    expect(text).not.toContain('Preparing an isolated copy');
    expect(getByRole('button', { name: 'Show output' })).toBeTruthy();

    // Skipped and failed setups also move to the provider-start state while pending.
    seed(
      session({
        effectiveIsolation: 'pending',
        status: AgentStatus.Active,
        provider: 'claude-code@work',
        setup: { state: 'skipped' },
      }),
    );
    await waitFor(() => {
      const updated = notice(container)?.textContent ?? '';
      expect(updated).toContain('Starting Claude Code');
      expect(updated).not.toContain('Preparing an isolated copy');
    });

    seed(
      session({
        effectiveIsolation: 'pending',
        status: AgentStatus.Active,
        provider: 'claude-code',
        setup: { state: 'failed', exitCode: 1, output: 'setup failed\n' },
      }),
    );
    await waitFor(() => {
      expect(notice(container)?.dataset.agentPlacementNotice).toBe('starting');
      const updated = notice(container)?.textContent ?? '';
      expect(updated).toContain('Starting Claude Code');
      expect(updated).toContain('Waiting for Claude Code to start there.');
    });

    // Once isolated, a failed setup switches to the setup-failed notice.
    seed(
      session({
        effectiveIsolation: 'isolated',
        status: AgentStatus.Active,
        provider: 'claude-code',
        setup: { state: 'failed', exitCode: 1, output: 'setup failed\n' },
      }),
    );
    await waitFor(() => {
      expect(notice(container)?.dataset.agentPlacementNotice).toBe('setup-failed');
    });

    // A cloud start step takes precedence over stale setup state in both step and description.
    seed(
      session({
        effectiveIsolation: 'pending',
        status: AgentStatus.Active,
        provider: 'claude-code',
        setup: { state: 'completed', exitCode: 0 },
        cloudStart: { step: 'creating-sandbox' },
      }),
    );
    await waitFor(() => {
      const updated = notice(container)?.textContent ?? '';
      expect(updated).not.toContain('Starting Claude Code');
      expect(updated).not.toContain('Waiting for Claude Code to start there.');
    });
  });

  it('falls back cleanly when the provider name is not in the catalog', () => {
    seed(
      session({
        effectiveIsolation: 'pending',
        status: AgentStatus.Active,
        setup: { state: 'completed', exitCode: 0 },
      }),
    );
    const { container } = render(AgentStatusBar, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain('Starting provider');
    expect(text).toContain('Waiting for the provider to start there.');
    expect(text).not.toContain('Preparing an isolated copy');
  });

  it('names the provider start when node-agent-start-failed arrives', () => {
    store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
    seed(
      session({
        status: AgentStatus.Error,
        provider: 'claude-code',
        placementError: {
          code: 'node-agent-start-failed',
          detail: 'request `initialize` timed out',
        },
      }),
    );
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain("Couldn't start on Mac mini");
    expect(text).toContain('Claude Code did not start (request `initialize` timed out)');
    expect(text).not.toContain('Preparing an isolated copy');
  });

  it('clears the start-failure notice when a later placed snapshot omits placementError', async () => {
    store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
    seed(
      session({
        status: AgentStatus.Error,
        effectiveIsolation: 'pending',
        provider: 'claude-code',
        placementError: {
          code: 'node-agent-start-failed',
          detail: 'request `initialize` timed out',
        },
      }),
    );
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('failed');

    seed(
      session({
        status: AgentStatus.Idle,
        effectiveIsolation: 'isolated',
        provider: 'claude-code',
      }),
    );
    await waitFor(() => expect(notice(container)).toBeNull());
  });

  it('shows output that arrives while the log is open, outside the live region', async () => {
    const running = (output?: string) =>
      session({
        effectiveIsolation: 'pending',
        setup: {
          state: 'running',
          startedAt: '2026-11-02T08:00:05Z',
          ...(output !== undefined ? { output } : {}),
        },
      });
    seed(running());
    const { getByRole } = render(AgentStatusBar, { agentId: AGENT });
    await fireEvent.click(getByRole('button', { name: 'Show output' }));
    const log = getByRole('log', { name: 'Setup output on Mac mini' });
    expect(log.textContent).toContain('No output yet.');
    // A detail read after `agent:updated` brings the output.
    seed(running('pnpm install --frozen-lockfile\n'));
    await waitFor(() => expect(log.textContent).toContain('pnpm install --frozen-lockfile'));
    const live = getByRole('status');
    expect(live.textContent).toContain('Running setup');
    expect(live.contains(log)).toBe(false);
    expect(live.querySelector('button')).toBeNull();
  });

  it('shows a failed setup after the agent started, with its exit code and output', async () => {
    seed(
      session({
        setup: {
          state: 'failed',
          exitCode: 2,
          startedAt: '2026-11-02T08:00:05Z',
          finishedAt: '2026-11-02T08:00:09Z',
          output: 'npm ERR! missing script: bootstrap\n',
        },
      }),
    );
    const { container, getByRole } = render(AgentStatusBar, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('setup-failed');
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain('Setup script failed on Mac mini');
    expect(text).toContain('Exited with code 2. The agent started anyway.');
    await fireEvent.click(getByRole('button', { name: 'Show output' }));
    expect(getByRole('log').textContent).toContain('missing script: bootstrap');
  });

  it('names a setup timeout', () => {
    seed(session({ setup: { state: 'failed', error: 'node-setup-timeout: 1800 s' } }));
    const { container } = render(AgentStatusBar, { agentId: AGENT });
    expect(notice(container)?.textContent).toContain(
      'The setup script timed out. The agent started anyway.',
    );
  });

  it('says to update Intent on the machine when it cannot prepare the checkout', () => {
    seed(
      session({
        status: AgentStatus.Error,
        placementError: {
          code: 'remote-launch-failed',
          detail:
            'Update Intent on mac-mini to run agents for this workspace: it has submodules or a setup script. {"code":"machine-update-required","machineVersion":"0.11.120","backendVersion":"0.11.134","update":"machine","reason":"prepared-checkout"}',
        },
      }),
    );
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain("Couldn't start on Mac mini");
    expect(text).toContain(
      'Mac mini needs a newer version of Intent to run agents for this workspace, because the workspace has submodules or a setup script.',
    );
    expect(text).toContain('Update Intent on Mac mini, then send a message to try again.');
    expect(text).not.toContain('{');
    expect(text).not.toContain('Start a new agent to try again.');
  });

  it('says to update Intent on the backend when the machine is newer', () => {
    seed(
      session({
        status: AgentStatus.Error,
        placementError: {
          code: 'machine-update-required',
          detail:
            'Update Intent on this backend (it runs 0.11.120; mac-mini needs 0.11.134 or newer). {"code":"machine-update-required","machineVersion":"0.11.134","backendVersion":"0.11.120","update":"backend"}',
        },
      }),
    );
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain('Update Intent on this backend');
    expect(text).toContain(', then send a message to try again.');
    expect(text).not.toContain('Update Intent on Mac mini');
  });

  it('shows the placement error and says to start a new agent (no retry offered)', async () => {
    seed(
      session({
        placementError: {
          code: 'remote-launch-failed',
          detail: 'node-provider-unavailable: Claude Code is signed out',
        },
      }),
    );
    const { container, getByRole, queryByRole } = render(AgentPlacementNotice, {
      agentId: AGENT,
    });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain("Couldn't start on Mac mini");
    expect(text).toContain('Claude Code is signed out');
    expect(text).toContain('Start a new agent to try again.');
    expect(queryByRole('button', { name: /try again/i })).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Open Machines settings' }));
    expect(navigation.navigateToSettings).toHaveBeenCalledWith({
      tab: 'devices',
      hash: 'devices',
    });
  });

  it('says a message sent while the machine is unreachable fails after a wait', () => {
    seed(session({ nodeState: 'offline' }), { supported: false });
    const { container, queryByRole } = render(AgentPlacementNotice, { agentId: AGENT });
    const text = notice(container)?.textContent ?? '';
    expect(text).toContain("Mac mini can't be reached");
    expect(text).toContain('waits about a minute for Mac mini, then fails');
    // "Check again" refreshes the machine list, which needs `remoteMachines: 1`.
    expect(queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  it('offers Check again and refreshes the machine list', async () => {
    seed(session(), { machine: machine('unreachable') });
    const dispatch = vi.spyOn(store, 'dispatch');
    const { getByRole } = render(AgentPlacementNotice, { agentId: AGENT });
    await fireEvent.click(getByRole('button', { name: 'Check again' }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'remoteMachines/refreshRequested' }),
    );
    dispatch.mockRestore();
  });

  it('says the machine revoked access', () => {
    seed(session(), { machine: machine('revoked') });
    const { container } = render(AgentPlacementNotice, { agentId: AGENT });
    expect(notice(container)?.dataset.agentPlacementNotice).toBe('revoked');
    expect(notice(container)?.textContent).toContain('Mac mini revoked access');
  });
});
