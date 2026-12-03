import { describe, expect, it } from 'vitest';
import { purgeRefusalReason } from './purge-refusal';

describe('purgeRefusalReason', () => {
  it('reads the reason from the wire message, with or without the router prefix', () => {
    const reason =
      'its folder is its own repository and still holds work no remote has (a stash); push or discard it first';
    const expected =
      'Its folder is its own repository and still holds work no remote has (a stash); push or discard it first.';
    expect(purgeRefusalReason(`invalid input: workspace ws-1 cannot be retired: ${reason}`)).toBe(
      expected,
    );
    expect(purgeRefusalReason(`workspace ws-1 cannot be retired: ${reason}`)).toBe(expected);
    expect(
      purgeRefusalReason(
        'invalid input: workspace ws-1 cannot be retired yet: 1 remote agent on Mac Studio (offline) has not confirmed saving its work into this folder. Retry once the machine is online, or remove the machine.',
      ),
    ).toBe(
      '1 remote agent on Mac Studio (offline) has not confirmed saving its work into this folder. Retry once the machine is online, or remove the machine.',
    );
  });

  it('returns null for other failures', () => {
    expect(purgeRefusalReason(undefined)).toBeNull();
    expect(purgeRefusalReason('Internal error: disk')).toBeNull();
    expect(
      purgeRefusalReason(
        'invalid params: workspace ws-1 has a pending delete; cancel it before retiring',
      ),
    ).toBeNull();
  });
});
