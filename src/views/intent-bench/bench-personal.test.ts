import { beforeEach, expect, it, vi } from 'vitest';
import { benchMembershipKey, toggleBenchPreference } from '$features/desktop-views/sdk/preferences';
import { readPersonal, savePersonal } from './bench-personal';

const data = vi.hoisted(() => new Map<string, unknown>());
vi.mock('$features/desktop-views/sdk/platform', () => ({
  safeLocalStorage: {
    getJSON: (key: string) => structuredClone(data.get(key)),
    setJSON: (key: string, value: unknown) => data.set(key, structuredClone(value)),
    keysWithPrefix: (prefix: string) => [...data.keys()].filter((key) => key.startsWith(prefix)),
  },
}));

const a = 'bench.sections:a';
const b = 'bench.sections:b';
const first = benchMembershipKey('local', 'same');
const second = benchMembershipKey('remote', 'same');
const empty = { sections: [], memberships: {} };
beforeEach(() => data.clear());

it('waits for identity and restores mutes from both machines without sharing follows', () => {
  expect(readPersonal(null)).toBeNull();
  expect(data.size).toBe(0);
  data.set(a, { ...empty, muted: { [first]: true }, following: { [first]: true } });
  data.set(b, { ...empty, muted: { [second]: true } });
  expect(readPersonal(b)?.muted).toEqual({ [first]: true, [second]: true });
  expect(readPersonal(b)?.following).toBeUndefined();
  expect(readPersonal(a)?.following).toEqual({ [first]: true });
});

it('keeps an explicit unmute across switches even when older copies still contain it', () => {
  data.set(a, { ...empty, muted: { [first]: true } });
  const state = readPersonal(b)!;
  savePersonal(b, state, toggleBenchPreference(state, 'muted', [first]));
  expect(readPersonal(a)?.muted).toEqual({});
});

it('preserves unrelated mutes when two renderers save from the same snapshot', () => {
  const state = readPersonal(a)!;
  savePersonal(a, state, toggleBenchPreference(state, 'muted', [first]));
  savePersonal(b, state, toggleBenchPreference(state, 'muted', [second]));
  expect(readPersonal(a)?.muted).toEqual({ [first]: true, [second]: true });
});
