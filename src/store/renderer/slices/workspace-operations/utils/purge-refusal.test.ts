import { describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import { purgeRefusalReason } from './purge-refusal';

describe('purgeRefusalReason', () => {
  it('names the work a local-work refusal found', () => {
    const cases = [
      ['uncommitted', m.workspace_ops_purgeRefusedUncommitted_description()],
      ['unpushed', m.workspace_ops_purgeRefusedUnpushed_description()],
      ['stash', m.workspace_ops_purgeRefusedStash_description()],
      ['external-worktree', m.workspace_ops_purgeRefusedExternalWorktree_description()],
      ['unknown', m.workspace_ops_purgeRefusedUnknown_description()],
    ] as const;
    for (const [work, expected] of cases) {
      expect(
        purgeRefusalReason('retire-refused', {
          code: 'retire-refused',
          reason: 'local-work',
          work,
        }),
      ).toBe(expected);
    }
  });

  it('names each machine of a remote-agents refusal, and asks to retry once it is online', () => {
    expect(
      purgeRefusalReason('retire-refused', {
        code: 'retire-refused',
        reason: 'remote-agents',
        machines: [
          { machineId: 'm-1', name: 'Mac Studio', online: false, agents: 2 },
          { machineId: 'm-2', name: 'Build host', online: true, agents: 1 },
        ],
      }),
    ).toBe(
      [
        m.workspace_ops_purgeRefusedMachineOffline_many({ count: 2, name: 'Mac Studio' }),
        m.workspace_ops_purgeRefusedMachine_one({ count: 1, name: 'Build host' }),
        m.workspace_ops_purgeRefusedRetryOffline_description(),
      ].join(' '),
    );
    expect(
      purgeRefusalReason('retire-refused', {
        code: 'retire-refused',
        reason: 'remote-agents',
        machines: [{ machineId: 'm-2', name: 'Build host', online: true, agents: 3 }],
      }),
    ).toBe(
      [
        m.workspace_ops_purgeRefusedMachine_many({ count: 3, name: 'Build host' }),
        m.workspace_ops_purgeRefusedRetry_description(),
      ].join(' '),
    );
  });

  it('returns null for other errors and for data outside the contract', () => {
    expect(purgeRefusalReason(undefined, undefined)).toBeNull();
    expect(purgeRefusalReason('retire-unsupported', { code: 'retire-unsupported' })).toBeNull();
    expect(purgeRefusalReason('invalid-params', { code: 'invalid-params' })).toBeNull();
    expect(
      purgeRefusalReason('retire-refused', { code: 'retire-refused', reason: 'local-work' }),
    ).toBeNull();
    expect(
      purgeRefusalReason('retire-refused', {
        code: 'retire-refused',
        reason: 'remote-agents',
        machines: [],
      }),
    ).toBeNull();
    expect(
      purgeRefusalReason('retire-refused', {
        code: 'retire-refused',
        reason: 'remote-agents',
        machines: [{ name: 'Mac Studio', online: 'no', agents: 1 }],
      }),
    ).toBeNull();
  });
});
