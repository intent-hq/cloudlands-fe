import { describe, expect, it } from 'vitest';
import type { AgentSession } from '$shared/types';
import type { RemoteMachine } from '$shared/types/remote-machines';
import {
  effectiveScriptSortPriority,
  isAgentEndingRefusal,
  isLostRun,
  isScriptLive,
  machineRunFailure,
  machineRunFailureMessage,
  machineRunStatus,
  machineRunLocation,
  scriptLostReason,
  scriptMachineRuns,
} from './script-location';

const machine = (extra: Partial<RemoteMachine> = {}): RemoteMachine => ({
  id: 'node-mac',
  name: 'Mac Studio',
  platform: { os: 'macos', arch: 'aarch64' },
  hosts: [],
  port: 7443,
  fingerprint: 'fp',
  state: 'connected',
  runningAgents: 1,
  addedAt: '2026-11-01T00:00:00Z',
  ...extra,
});

const agent = (extra: Partial<AgentSession> = {}): AgentSession =>
  ({
    id: 'agent-1',
    nodeId: 'node-mac',
    nodeName: 'Mac Studio (agent)',
    placement: { target: 'remote', checkout: 'isolated', os: 'macos', arch: 'aarch64' },
    ...extra,
  }) as unknown as AgentSession;

const run = {
  remoteAgentId: 'agent-1',
  nodeId: 'node-mac',
  runtime: { status: 'running' as const, restartCount: 0 },
};

describe('scriptMachineRuns', () => {
  it('reads well-formed machineRuns entries in order', () => {
    const other = { ...run, remoteAgentId: 'agent-2' };
    expect(scriptMachineRuns({ machineRuns: [run, other] })).toEqual([run, other]);
  });

  it('is empty for backend-only scripts and drops malformed entries', () => {
    expect(scriptMachineRuns({})).toEqual([]);
    expect(scriptMachineRuns({ machineRuns: null })).toEqual([]);
    expect(scriptMachineRuns({ machineRuns: 'x' })).toEqual([]);
    expect(
      scriptMachineRuns({
        machineRuns: [
          null,
          { ...run, remoteAgentId: '' },
          { ...run, nodeId: undefined },
          { ...run, runtime: null },
          { ...run, runtime: { restartCount: 0 } },
          run,
        ],
      }),
    ).toEqual([run]);
  });
});

describe('isScriptLive and effectiveScriptSortPriority', () => {
  const idleBackend = { runtime: { status: 'idle' as const } };
  const exitedRun = {
    ...run,
    runtime: { status: 'exited' as const, exitCode: 0, restartCount: 0 },
  };

  it('treats a live machine run as live only when remoteScripts is supported', () => {
    const remoteRunning = { ...idleBackend, machineRuns: [run] };
    expect(isScriptLive(remoteRunning, true)).toBe(true);
    expect(isScriptLive(remoteRunning, false)).toBe(false);
    expect(isScriptLive({ ...idleBackend, machineRuns: [exitedRun] }, true)).toBe(false);
  });

  it('promotes live and exited remote machine runs above idle backend runs', () => {
    expect(effectiveScriptSortPriority({ ...idleBackend, machineRuns: [run] }, true)).toBe(0);
    expect(effectiveScriptSortPriority({ ...idleBackend, machineRuns: [run] }, false)).toBe(2);
    expect(effectiveScriptSortPriority({ ...idleBackend, machineRuns: [exitedRun] }, true)).toBe(1);
    expect(effectiveScriptSortPriority(idleBackend, true)).toBe(2);
  });
});

describe('machineRunLocation', () => {
  it('prefers the listed machine name and platform', () => {
    expect(machineRunLocation(run, agent(), machine())).toEqual({
      nodeId: 'node-mac',
      name: 'Mac Studio',
      platform: 'macOS arm64',
      state: 'ready',
    });
  });

  it("falls back to the agent's machine name and platform without a listed row", () => {
    expect(machineRunLocation(run, agent(), null)).toMatchObject({
      name: 'Mac Studio (agent)',
      platform: 'macOS arm64',
      state: 'ready',
    });
  });

  it("names the host for a run on the backend's own local runner", () => {
    const runner = machine({ name: 'This computer (isolated)', localRunner: true });
    const onRunner = agent({ nodeName: 'This computer (isolated)' });
    expect(machineRunLocation(run, onRunner, runner, 'devbox')).toMatchObject({
      name: 'devbox',
      host: true,
    });
  });

  it('ignores an agent placed on a different machine', () => {
    expect(
      machineRunLocation(run, agent({ nodeId: 'node-other', nodeName: 'Other' }), null),
    ).toMatchObject({ name: 'Another machine', platform: null });
  });

  it('names the machine state', () => {
    expect(machineRunLocation(run, null, machine({ state: 'unreachable' })).state).toBe(
      'unreachable',
    );
    expect(machineRunLocation(run, null, machine({ state: 'revoked' })).state).toBe('revoked');
  });
});

describe('isLostRun', () => {
  it('is lost when the run exited with -1', () => {
    expect(isLostRun({ status: 'exited', exitCode: -1 })).toBe(true);
  });

  it('is not lost for other exits or live states', () => {
    expect(isLostRun({ status: 'exited', exitCode: 1 })).toBe(false);
    expect(isLostRun({ status: 'exited' })).toBe(false);
    expect(isLostRun({ status: 'running' })).toBe(false);
  });
});

describe('scriptLostReason', () => {
  it('returns the runtime error, trimmed', () => {
    expect(scriptLostReason({ error: ' gone ' })).toBe('gone');
  });

  it('names the two documented lost reasons in the app language', () => {
    expect(scriptLostReason({ error: 'remote-script-lost: the machine disconnected' })).toBe(
      'The machine disconnected',
    );
    expect(scriptLostReason({ error: 'remote-script-lost: the machine was removed' })).toBe(
      'The machine was removed',
    );
  });

  it("names the backend's agent-ending lost reasons in the app language", () => {
    expect(scriptLostReason({ error: 'remote-script-lost: the agent was deleted' })).toBe(
      'The agent was deleted',
    );
    expect(scriptLostReason({ error: 'remote-script-lost: the agent was stopped for good' })).toBe(
      'The agent was stopped for good',
    );
  });

  it('shows any other reported reason without the code prefix', () => {
    expect(scriptLostReason({ error: 'remote-script-lost: link reset by peer' })).toBe(
      'link reset by peer',
    );
    expect(scriptLostReason({ error: 'remote-script-lost:' })).toBe(
      'Lost contact with the machine',
    );
  });

  it('falls back to a generic reason', () => {
    expect(scriptLostReason({})).toBe('Lost contact with the machine');
  });
});

describe('machineRunStatus', () => {
  it('names a lost run with its reason', () => {
    expect(
      machineRunStatus({
        status: 'exited',
        exitCode: -1,
        restartCount: 0,
        error: 'remote-script-lost: the machine was removed',
      }),
    ).toEqual({ kind: 'lost', label: 'Lost: The machine was removed' });
  });

  it('uses the regular script statuses otherwise', () => {
    expect(machineRunStatus({ status: 'running', restartCount: 0 }).kind).toBe('running');
    expect(machineRunStatus({ status: 'exited', exitCode: 0, restartCount: 0 }).kind).toBe(
      'succeeded',
    );
    expect(machineRunStatus({ status: 'exited', exitCode: 2, restartCount: 0 })).toEqual({
      kind: 'failed',
      label: 'Error (2)',
    });
  });
});

describe('machineRunFailure', () => {
  const rpcError = (code: string, data: Record<string, unknown>) =>
    Object.assign(new Error(`${code}: refused`), { rpcCode: -32602, data: { code, ...data } });

  it('reads a machine-update-required refusal with its versions', () => {
    expect(
      machineRunFailure(
        rpcError('machine-update-required', {
          update: 'machine',
          machineVersion: '0.9.0',
          backendVersion: '1.2.0',
        }),
      ),
    ).toEqual({
      success: false,
      code: 'machine-update-required',
      update: 'machine',
      machineVersion: '0.9.0',
      backendVersion: '1.2.0',
      message: 'machine-update-required: refused',
    });
  });

  it('reads machine-unreachable with its well-formed attempts', () => {
    expect(
      machineRunFailure(
        rpcError('machine-unreachable', {
          attempts: [{ route: 'lan', error: 'node-link-unauthorized' }, { route: 1 }],
        }),
      ),
    ).toMatchObject({
      code: 'machine-unreachable',
      attempts: [{ route: 'lan', error: 'node-link-unauthorized' }],
    });
  });

  it('leaves other errors to the plain message', () => {
    expect(machineRunFailure(rpcError('remote-script-not-owned', {}))).toBeNull();
    expect(machineRunFailure(new Error('boom'))).toBeNull();
    expect(machineRunFailure(null)).toBeNull();
  });
});

describe('isAgentEndingRefusal', () => {
  it('recognises the remote-script-agent-ending refusal, also inside a wrapped message', () => {
    const wire =
      'remote-script-agent-ending: agent agent-remote is being stopped for good; its scripts cannot start';
    expect(isAgentEndingRefusal(wire)).toBe(true);
    expect(isAgentEndingRefusal(`Invalid params: ${wire}`)).toBe(true);
  });

  it('ignores other refusals', () => {
    expect(isAgentEndingRefusal('remote-script-not-owned: not yours')).toBe(false);
    expect(isAgentEndingRefusal('')).toBe(false);
    expect(isAgentEndingRefusal(undefined)).toBe(false);
  });
});

describe('machineRunFailureMessage', () => {
  const unreachable = {
    success: false as const,
    code: 'machine-unreachable' as const,
    attempts: [],
  };

  it("names the host once when its own local runner can't be reached", () => {
    const text = machineRunFailureMessage(unreachable, { name: 'devbox', host: true }, 'devbox');
    expect(text.split('devbox')).toHaveLength(2);
  });

  it('names the backend and the machine for another machine', () => {
    const text = machineRunFailureMessage(unreachable, { name: 'Mac Studio' }, 'devbox');
    expect(text).toContain('devbox');
    expect(text).toContain('Mac Studio');
  });
});
