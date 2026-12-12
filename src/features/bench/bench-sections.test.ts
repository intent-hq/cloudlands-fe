import { describe, expect, it } from 'vitest';
import {
  toggleBenchPreference,
  toggleWorkspaceSnooze,
  expireWorkspaceSnoozes,
} from './bench-preferences';
import {
  benchActivity,
  resolveBenchSection,
  benchMembershipKey,
  moveBenchSection,
  removeBenchSection,
  type BenchSectionsState,
} from './bench-sections-slice';

describe('personal Bench sections', () => {
  it('resumes only expired workspaces and preserves manual mute and follow', () => {
    const a = benchMembershipKey('local', 'same');
    const b = benchMembershipKey('remote', 'same');
    const before = {
      sections: [],
      memberships: {},
      following: { [a]: true },
      muted: { [b]: true },
    };
    const one = toggleWorkspaceSnooze(before, a, 100);
    const both = toggleWorkspaceSnooze(one, b, 200);
    expect(benchActivity(both, a, true)).toEqual({ waiting: false, updates: false, muted: false });
    expect(expireWorkspaceSnoozes(both, 3600099)).toBe(both);
    const resumed = expireWorkspaceSnoozes(both, 3600100);
    expect(benchActivity(resumed, a, true)).toEqual({ waiting: true, updates: true, muted: false });
    expect(resumed.snoozedUntil).toEqual({ [b]: 3600200 });
    expect(benchActivity(toggleWorkspaceSnooze(resumed, b, 3600110), b, true).waiting).toBe(false);
    expect(toggleWorkspaceSnooze(one, a, 500).snoozedUntil).toEqual({});
  });
  it('applies a mixed section preference in one step without changing other hosts or follows', () => {
    const a = benchMembershipKey('remote', 'same');
    const b = benchMembershipKey('remote', 'another');
    const outside = benchMembershipKey('local', 'same');
    const previous = { ...state, muted: { [a]: true, [outside]: true }, following: { [b]: true } };
    const all = toggleBenchPreference(previous, 'muted', [a, b]);
    expect(all.muted).toEqual({ [a]: true, [b]: true, [outside]: true });
    expect(all.following).toBe(previous.following);
    expect(previous.muted).toEqual({ [a]: true, [outside]: true });
    expect(toggleBenchPreference(all, 'muted', [a, b]).muted).toEqual({ [outside]: true });
    expect(toggleBenchPreference(all, 'following', [])).toBe(all);
  });
  it('temporarily suppresses unread and followed updates only on the muted host', () => {
    const key = benchMembershipKey('remote', 'same');
    const other = benchMembershipKey('local', 'same');
    const prefs = { following: { [key]: true, [other]: true }, muted: { [key]: true } };
    expect(benchActivity(prefs, key, true)).toEqual({
      muted: true,
      waiting: false,
      updates: false,
    });
    expect(benchActivity(prefs, other, true)).toEqual({
      muted: false,
      waiting: true,
      updates: true,
    });
    expect(benchActivity({ following: prefs.following }, key, true).updates).toBe(true);
    expect(benchActivity({}, key, false)).toEqual({ muted: false, waiting: false, updates: false });
  });
  const state: BenchSectionsState = {
    sections: [
      { id: 'a', name: 'Focus' },
      { id: 'b', name: 'Later' },
    ],
    memberships: {
      [benchMembershipKey('', 'same')]: 'a',
      [benchMembershipKey('remote', 'same')]: 'b',
    },
  };
  it('matches titles in section order while preserving pins and manual choices', () => {
    const rules = {
      ...state,
      sections: [
        { id: 'a', name: 'Focus', match: 'Port' },
        { id: 'b', name: 'Later', match: 'report' },
      ],
    };
    const row = { title: 'REPORT', pinned: false };
    expect(resolveBenchSection(rules, 'new', row)).toBe('a');
    expect(resolveBenchSection(moveBenchSection(rules, 'a', 1), 'new', row)).toBe('b');
    expect(resolveBenchSection(rules, 'new', { ...row, pinned: true })).toBeUndefined();
    expect(resolveBenchSection(rules, benchMembershipKey('remote', 'same'), row)).toBe('b');
    expect(resolveBenchSection(rules, 'new', { ...row, title: 'Other' })).toBeUndefined();
  });
  it('keeps matching workspace IDs on different hosts separate', () => {
    expect(Object.keys(state.memberships)).toHaveLength(2);
    expect(benchMembershipKey('a,b', 'c')).not.toBe(benchMembershipKey('a', 'b,c'));
  });
  it('deleting a section returns only its members to default grouping', () => {
    const next = removeBenchSection(state, 'a');
    expect(next.sections).toEqual([{ id: 'b', name: 'Later' }]);
    expect(next.memberships).toEqual({ [benchMembershipKey('remote', 'same')]: 'b' });
    expect(state.sections).toHaveLength(2);
    expect(Object.keys(state.memberships)).toHaveLength(2);
  });
  it('reorders sections without changing membership and respects list bounds', () => {
    expect(moveBenchSection(state, 'a', 1).sections.map((section) => section.id)).toEqual([
      'b',
      'a',
    ]);
    expect(moveBenchSection(state, 'a', 1).memberships).toBe(state.memberships);
    expect(moveBenchSection(state, 'a', -1)).toBe(state);
    expect(moveBenchSection(state, 'missing', 1)).toBe(state);
  });
});
