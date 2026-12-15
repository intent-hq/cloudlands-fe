import { describe, expect, it } from 'vitest';
import {
  fingerprintKey,
  parseRemoteMachine,
  type RemoteMachine,
} from '$shared/types/remote-machines';
import {
  canOfferExpose,
  connectionForMachine,
  machineForConnection,
  machineNeedsUpdateForScripts,
} from './remote-machines-utils';

const machine = (id: string, fingerprint: string, state: RemoteMachine['state'] = 'connected') =>
  ({
    id,
    name: id,
    hosts: [],
    port: 1,
    fingerprint,
    state,
    runningAgents: 0,
    addedAt: 't',
  }) as RemoteMachine;

describe('remote machine matching', () => {
  const machines = [machine('mac', 'aa:bb'), machine('box', 'CC:DD')];
  const connections = [
    { id: 'local', isLocal: true, fingerprint: null },
    { id: 'box-conn', isLocal: false, fingerprint: ' cc:dd ' },
  ];

  it('matches a saved remote by its pinned fingerprint, case-insensitively', () => {
    expect(machineForConnection(machines, connections[1], null)?.id).toBe('box');
    expect(connectionForMachine(machines[1], connections, null)).toBe('box-conn');
  });

  it('matches this computer by its own daemon fingerprint only', () => {
    expect(machineForConnection(machines, connections[0], null)).toBeNull();
    expect(machineForConnection(machines, connections[0], 'AA:BB')?.id).toBe('mac');
    expect(connectionForMachine(machines[0], connections, 'AA:BB')).toBe('local');
    expect(connectionForMachine(machines[0], connections, null)).toBeNull();
  });

  it('offers expose for unexposed or revoked machines only', () => {
    expect(canOfferExpose(null)).toBe(true);
    expect(canOfferExpose(machine('m', 'x', 'revoked'))).toBe(true);
    for (const state of ['connected', 'standby', 'unreachable', 'update-required'] as const)
      expect(canOfferExpose(machine('m', 'x', state))).toBe(false);
  });
});

describe('fingerprintKey', () => {
  it('treats a non-string value as no fingerprint', () => {
    expect(fingerprintKey({ success: false } as unknown as string)).toBeNull();
    expect(fingerprintKey(' aa:bb ')).toBe('AA:BB');
  });
});

describe('machineNeedsUpdateForScripts', () => {
  it('flags a machine bound below link version 8 when the backend runs remote scripts', () => {
    const old = { ...machine('d-old', 'AA'), nodeProtocol: 7 };
    expect(machineNeedsUpdateForScripts(old, true)).toBe(true);
    expect(machineNeedsUpdateForScripts(old, false)).toBe(false);
  });

  it('is quiet for current machines and machines with no reported version', () => {
    expect(machineNeedsUpdateForScripts({ ...machine('d-new', 'AA'), nodeProtocol: 8 }, true)).toBe(
      false,
    );
    expect(machineNeedsUpdateForScripts(machine('d-unbound', 'AA'), true)).toBe(false);
  });
});

describe('parseRemoteMachine', () => {
  it('keeps only non-blank string modelLabels and omits an empty or non-record map', () => {
    const row = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'connected',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
    };
    const labels = (modelLabels: unknown) =>
      parseRemoteMachine({
        ...row,
        capabilities: {
          providers: [{ id: 'claude-code', status: 'ready', models: ['opus'], modelLabels }],
        },
      })?.capabilities?.providers[0].modelLabels;
    expect(labels({ opus: 'Opus 5.5', bad: 3 })).toEqual({ opus: 'Opus 5.5' });
    expect(labels({ opus: '', sonnet: '   ', haiku: ' Haiku ' })).toEqual({ haiku: 'Haiku' });
    expect(labels({})).toBeUndefined();
    expect(labels('x')).toBeUndefined();
    expect(labels(undefined)).toBeUndefined();
  });

  it('keeps trimmed unique string modelEffortLevels and omits empty or malformed maps', () => {
    const row = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'connected',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
    };
    const levels = (modelEffortLevels: unknown) =>
      parseRemoteMachine({
        ...row,
        capabilities: {
          providers: [
            {
              id: 'antigravity',
              status: 'signed-in',
              models: ['gemini-4-neon'],
              modelEffortLevels,
            },
          ],
        },
      })?.capabilities?.providers[0].modelEffortLevels;
    expect(
      levels({
        'gemini-4-neon': ['low', ' medium ', 'high', 'low', '', '  ', 3],
        empty: [],
        blanks: ['', ' '],
        bad: 'high',
      }),
    ).toEqual({ 'gemini-4-neon': ['low', 'medium', 'high'] });
    expect(levels({})).toBeUndefined();
    expect(levels('x')).toBeUndefined();
    expect(levels(undefined)).toBeUndefined();
  });

  it("keeps the host's CPU and memory, and drops malformed values", () => {
    const row = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'connected',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
    };
    const parse = (resources: unknown) =>
      parseRemoteMachine({ ...row, capabilities: { providers: [], resources } })?.capabilities
        ?.resources;
    expect(parse({ cpuPercent: 35, memoryUsedBytes: 12, memoryTotalBytes: 32 })).toEqual({
      cpuPercent: 35,
      memoryUsedBytes: 12,
      memoryTotalBytes: 32,
    });
    expect(parse({ cpuPercent: 140, memoryUsedBytes: 40, memoryTotalBytes: 32 })).toEqual({
      memoryUsedBytes: 32,
      memoryTotalBytes: 32,
    });
    expect(parse({ memoryUsedBytes: 1, memoryTotalBytes: 0 })).toBeUndefined();
    expect(parse('busy')).toBeUndefined();
  });

  it("keeps the report's machine-wide capacity, and drops a malformed one", () => {
    const row = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'connected',
      runningAgents: 1,
      addedAt: '2026-11-01T00:00:00Z',
    };
    const capacity = { runningAgents: 3, agentCap: 8, chargedMemoryBytes: 0 };
    expect(
      parseRemoteMachine({ ...row, capabilities: { providers: [], capacity } })?.capabilities
        ?.capacity,
    ).toEqual({ runningAgents: 3, agentCap: 8 });
    for (const bad of [{ runningAgents: -1, agentCap: 8 }, { runningAgents: 3 }, 'full']) {
      expect(
        parseRemoteMachine({ ...row, capabilities: { providers: [], capacity: bad } })
          ?.capabilities,
      ).not.toHaveProperty('capacity');
    }
  });

  it('accepts standby, normalizes legacy disconnected to standby, and rejects unknown states', () => {
    const base = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
    };
    expect(parseRemoteMachine({ ...base, state: 'standby' })?.state).toBe('standby');
    expect(parseRemoteMachine({ ...base, state: 'disconnected' })?.state).toBe('standby');
    expect(parseRemoteMachine({ ...base, state: 'unknown-state' })).toBeNull();
  });

  it('keeps the link version negotiated at the last bind (nodeProtocol)', () => {
    const row = {
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'standby',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
    };
    expect(parseRemoteMachine({ ...row, nodeProtocol: 7 })?.nodeProtocol).toBe(7);
    expect(parseRemoteMachine(row)).not.toHaveProperty('nodeProtocol');
    expect(parseRemoteMachine({ ...row, nodeProtocol: '7' })).not.toHaveProperty('nodeProtocol');
    expect(parseRemoteMachine({ ...row, nodeProtocol: -1 })).not.toHaveProperty('nodeProtocol');
  });

  it("keeps a provider's visible: false gate from the report", () => {
    const providers = parseRemoteMachine({
      id: 'd-mac',
      name: 'Mac',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'standby',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
      capabilities: {
        providers: [
          { id: 'cortex', visible: false, status: 'signed-in', models: [] },
          { id: 'claude-code', visible: true, status: 'signed-in', models: [] },
        ],
      },
    })?.capabilities?.providers;
    expect(providers?.[0]).toMatchObject({ id: 'cortex', visible: false });
    expect(providers?.[1]).not.toHaveProperty('visible');
  });

  it("keeps a provider's modelsStale flag only when it is set", () => {
    const providers = parseRemoteMachine({
      id: 'd-intent1',
      name: 'intent1',
      hosts: [],
      port: 5179,
      fingerprint: 'AA:BB',
      state: 'connected',
      runningAgents: 0,
      addedAt: '2026-11-01T00:00:00Z',
      capabilities: {
        providers: [
          { id: 'claude-code', status: 'unknown', models: [], modelsStale: true },
          { id: 'codex', status: 'signed-in', models: ['gpt-6'], modelsStale: false },
          { id: 'droid', status: 'unknown', models: [], modelsStale: 'yes' },
        ],
      },
    })?.capabilities?.providers;
    expect(providers?.[0]).toMatchObject({ id: 'claude-code', modelsStale: true });
    expect(providers?.[1]).not.toHaveProperty('modelsStale');
    expect(providers?.[2]).not.toHaveProperty('modelsStale');
  });

  it('keeps a tailcat-only machine (no LAN hosts)', () => {
    expect(
      parseRemoteMachine({
        id: 'd-mac',
        name: 'Mac',
        hosts: [],
        tcAddress: 'tc-mac',
        port: 5179,
        fingerprint: 'AA:BB',
        state: 'connected',
        runningAgents: 0,
        addedAt: '2026-11-01T00:00:00Z',
      }),
    ).toMatchObject({ hosts: [], tcAddress: 'tc-mac', state: 'connected' });
  });
});
