import { describe, expect, it } from 'vitest';
import {
  benchMembershipKey,
  moveBenchSection,
  removeBenchSection,
  type BenchSectionsState,
} from './bench-sections-slice';

describe('personal Bench sections', () => {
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
