import { describe, expect, it } from 'vitest';
import type { RemoteMachine } from '$shared/types/remote-machines';
import {
  initialAgentPlacement,
  machineModelFallback,
  resolveStartOn,
  startOnOptions,
  startOnVisible,
  START_ON_BACKEND,
  START_ON_HOST,
  startOnSubmitted,
  withStartOnAuto,
} from './start-on';

const machine = (id: string, extra: Partial<RemoteMachine> = {}): RemoteMachine => ({
  id,
  name: id,
  hosts: [],
  port: 7443,
  fingerprint: `fp-${id}`,
  state: 'connected',
  runningAgents: 0,
  addedAt: '2026-11-01T00:00:00Z',
  ...extra,
});

/** A Start On id the user picked, as sent. */
const picked = (id: string) => startOnSubmitted(id, id);

describe('startOnOptions', () => {
  it('lists the backend first, then each machine, disabling unusable ones with a reason', () => {
    const options = startOnOptions({
      backendLabel: 'intent1',
      machines: [
        machine('mac', { name: 'Mac mini', platform: { os: 'macos', arch: 'aarch64' } }),
        machine('idle', { name: 'Idle box', state: 'standby' }),
        machine('gone', { name: 'Gone', state: 'unreachable' }),
        machine('rev', { name: 'Revoked', state: 'revoked' }),
        machine('old', { name: 'Old', state: 'update-required' }),
      ],
    });
    expect(options).toEqual([
      { id: START_ON_HOST, label: 'intent1', platform: null, disabled: false },
      { id: 'mac', label: 'Mac mini', platform: 'macOS arm64', disabled: false },
      { id: 'idle', label: 'Idle box', platform: null, disabled: false },
      { id: 'gone', label: 'Gone', platform: null, disabled: true, reason: 'Unreachable' },
      { id: 'rev', label: 'Revoked', platform: null, disabled: true, reason: 'Access revoked' },
      { id: 'old', label: 'Old', platform: null, disabled: true, reason: 'Update required' },
    ]);
  });
});

describe('startOnOptions backend platform', () => {
  it("subtitles the backend's own row with its platform, formatted like the machines'", () => {
    const [backend, mac] = startOnOptions({
      backendLabel: 'intent1',
      backendPlatform: { os: 'linux', arch: 'x86_64' },
      machines: [machine('mac', { name: 'Mac', platform: { os: 'macos', arch: 'aarch64' } })],
    });
    expect(backend).toMatchObject({ id: START_ON_HOST, platform: 'Linux x64' });
    expect(mac).toMatchObject({ platform: 'macOS arm64' });
  });

  it('leaves the backend row without a subtitle when its platform is unknown', () => {
    const [backend] = startOnOptions({ backendLabel: 'intent1', machines: [machine('mac')] });
    expect(backend.platform).toBeNull();
    const [partial] = startOnOptions({
      backendLabel: 'intent1',
      backendPlatform: {},
      machines: [machine('mac')],
    });
    expect(partial.platform).toBeNull();
  });
});

describe('startOnVisible', () => {
  const usable = [machine('mac')];
  it('shows with the remote surfaces on, support for the placement and a usable machine', () => {
    expect(startOnVisible({ remoteMachinesVisible: true, supported: true, machines: usable })).toBe(
      true,
    );
  });
  it('hides without remote machines or on an older backend', () => {
    expect(
      startOnVisible({ remoteMachinesVisible: false, supported: true, machines: usable }),
    ).toBe(false);
    expect(
      startOnVisible({ remoteMachinesVisible: true, supported: false, machines: usable }),
    ).toBe(false);
  });
  it('hides when no other machine is usable', () => {
    expect(startOnVisible({ remoteMachinesVisible: true, supported: true, machines: [] })).toBe(
      false,
    );
    expect(
      startOnVisible({
        remoteMachinesVisible: true,
        supported: true,
        machines: [machine('gone', { state: 'unreachable' }), machine('r', { state: 'revoked' })],
      }),
    ).toBe(false);
  });
});

describe('resolveStartOn', () => {
  const machines = [machine('mac'), machine('gone', { state: 'unreachable' })];
  it('defaults to the backend', () => {
    expect(resolveStartOn(undefined, machines)).toBe(START_ON_BACKEND);
    expect(resolveStartOn('', machines)).toBe(START_ON_BACKEND);
  });
  it('keeps a remembered machine that is still usable', () => {
    expect(resolveStartOn('mac', machines)).toBe('mac');
  });
  it('falls back to the backend for a missing or unusable machine', () => {
    expect(resolveStartOn('removed', machines)).toBe(START_ON_BACKEND);
    expect(resolveStartOn('gone', machines)).toBe(START_ON_BACKEND);
  });
});

describe('initialAgentPlacement', () => {
  it('is the closed remote placement for a machine and absent for the backend', () => {
    expect(initialAgentPlacement(picked('mac'))).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'mac',
    });
    expect(initialAgentPlacement(picked(START_ON_BACKEND))).toBeUndefined();
    // The host chosen explicitly is sent, so the backend doesn't walk its order.
    expect(initialAgentPlacement(picked(START_ON_HOST))).toEqual({ target: 'local' });
    // A default that lands on the host stays no placement; only a picked host is sent.
    expect(startOnSubmitted(undefined, START_ON_HOST)).toBe(START_ON_BACKEND);
    expect(startOnSubmitted('', START_ON_HOST)).toBe(START_ON_BACKEND);
    expect(startOnSubmitted(START_ON_HOST, START_ON_HOST)).toBe(START_ON_HOST);
    expect(startOnSubmitted('', 'd-mac')).toBe('d-mac');
    expect(initialAgentPlacement(undefined)).toBeUndefined();
  });
});

describe('machineModelFallback', () => {
  const groups = [
    {
      key: 'claude-code',
      label: 'Claude',
      options: [
        { value: 'opus', label: 'Opus' },
        { value: 'sonnet', label: 'Sonnet' },
      ],
    },
    {
      key: 'claude-code@p-work',
      label: 'Claude · Work',
      options: [{ value: 'opus', label: 'Opus', disabled: true }],
    },
    { key: 'codex', label: 'Codex', options: [{ value: 'gpt-6', label: 'GPT-6' }] },
  ];
  it('keeps a model the machine can run, or a default whose provider it runs', () => {
    expect(machineModelFallback({ groups, providerRef: 'claude-code', model: 'sonnet' })).toBe(
      null,
    );
    expect(machineModelFallback({ groups, providerRef: 'codex', model: undefined })).toBe(null);
  });
  it('falls back within the provider when the machine lacks the model', () => {
    expect(machineModelFallback({ groups, providerRef: 'claude-code', model: 'haiku' })).toEqual({
      providerId: 'claude-code',
      modelId: 'opus',
    });
  });
  it('moves off a greyed-out account-folder profile or a provider the machine lacks', () => {
    expect(
      machineModelFallback({ groups, providerRef: 'claude-code@p-work', model: 'opus' }),
    ).toEqual({ providerId: 'claude-code', modelId: 'opus' });
    expect(machineModelFallback({ groups, providerRef: 'gemini', model: undefined })).toEqual({
      providerId: 'claude-code',
      modelId: 'opus',
    });
  });
  it('leaves the choice alone when the machine offers nothing', () => {
    expect(machineModelFallback({ groups: [], providerRef: 'gemini', model: 'x' })).toBe(null);
  });
});

describe('withStartOnAuto', () => {
  const rows = startOnOptions({ backendLabel: 'intent1', machines: [machine('mac')] });

  it('prepends a usable Auto row with the backend id under Least busy', () => {
    const options = withStartOnAuto(rows, true);
    expect(options.map((option) => option.id)).toEqual([START_ON_BACKEND, START_ON_HOST, 'mac']);
    expect(options[0]).toMatchObject({ label: 'Auto', disabled: false });
  });

  it('leaves the rows alone otherwise, or when there is nothing to rank', () => {
    expect(withStartOnAuto(rows, false)).toEqual(rows);
    expect(withStartOnAuto([], true)).toEqual([]);
  });
});
