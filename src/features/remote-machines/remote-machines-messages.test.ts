import { describe, expect, it } from 'vitest';
import type { RemoteMachine, RemoteMachineFailure } from '$shared/types/remote-machines';
import {
  remoteMachineFailureMessage,
  remoteMachineFailureRetry,
  runnerConnectionStatus,
} from './remote-machines-messages';

const labels = { machine: 'Studio Mac', backend: 'Build box' };
const failure = (extra: Partial<RemoteMachineFailure>): RemoteMachineFailure => ({
  success: false,
  code: 'failed',
  ...extra,
});

describe('remote machine failure messages', () => {
  it('says unconfirmed stops removed nothing, with the agent count', () => {
    const many = remoteMachineFailureMessage(
      failure({ code: 'machine-unreachable', attempts: [], unconfirmedStops: ['a-1', 'a-2'] }),
      labels,
    );
    expect(many).toContain('Studio Mac');
    expect(many).toContain('2');
    expect(many).toContain('Build box can still run agents on it');
    const one = remoteMachineFailureMessage(
      failure({ code: 'machine-unreachable', unconfirmedStops: ['a-1'] }),
      labels,
    );
    expect(one).toContain('1 agent ');
    expect(one).not.toEqual(many);
  });

  it('keeps the expose wording for a plain unreachable failure', () => {
    expect(remoteMachineFailureMessage(failure({ code: 'machine-unreachable' }), labels)).toBe(
      "Build box couldn't reach Studio Mac, so nothing was saved.",
    );
  });

  it('names the version gap for machine-update-required', () => {
    expect(
      remoteMachineFailureMessage(
        failure({
          code: 'machine-update-required',
          update: 'machine',
          machineVersion: '0.9.0',
          backendVersion: '0.10.0',
        }),
        labels,
      ),
    ).toContain('it runs 0.9.0; this host needs 0.10.0 or newer');
  });

  it('says an orchestrator never runs agents for other hosts', () => {
    expect(remoteMachineFailureMessage(failure({ code: 'machine-orchestrator' }), labels)).toBe(
      "Studio Mac is an orchestrator, so it can't run agents for Build box. To use it, switch to it as a host.",
    );
  });
});

describe('remote machine failure retry', () => {
  it('retries removal with stopAgents for unconfirmed stops and machine-in-use', () => {
    expect(
      remoteMachineFailureRetry(failure({ code: 'machine-unreachable', unconfirmedStops: ['a'] })),
    ).toBe('retry-stop-agents');
    expect(remoteMachineFailureRetry(failure({ code: 'machine-in-use', runningAgents: 1 }))).toBe(
      'stop-agents',
    );
  });

  it('offers no removal retry for an expose-time unreachable failure', () => {
    expect(remoteMachineFailureRetry(failure({ code: 'machine-unreachable' }))).toBeNull();
    expect(
      remoteMachineFailureRetry(failure({ code: 'machine-unreachable', unconfirmedStops: [] })),
    ).toBeNull();
  });
});

describe('runnerConnectionStatus', () => {
  const machine = (state: RemoteMachine['state']): RemoteMachine => ({
    id: 'm-1',
    name: 'Studio Mac',
    hosts: [],
    port: 5179,
    fingerprint: 'AA:BB',
    state,
    runningAgents: 0,
    addedAt: '2026-11-01T00:00:00Z',
  });

  it('labels connected runners Connected and standby runners Standby', () => {
    expect(runnerConnectionStatus(machine('connected'), labels)).toEqual({ label: 'Connected' });
    expect(runnerConnectionStatus(machine('standby'), labels)).toEqual({ label: 'Standby' });
  });
});
