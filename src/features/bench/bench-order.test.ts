import { expect, it } from 'vitest';
import {
  moveBenchGroup,
  orderedBenchGroups,
  compareBenchRows,
  createBenchListGuard,
  createBenchOrder,
  createUnreadOrder,
} from './bench-order';

it('keeps pinned first, retains offline groups and adds new groups after saved ones', () => {
  const keys = ['pinned', 'a', 'b', 'c'];
  const moved = moveBenchGroup(['a', 'offline', 'b'], keys, 'c', 'a', false);
  expect(moved).toEqual(['c', 'a', 'offline', 'b']);
  expect(orderedBenchGroups(moved, keys)).toEqual(['pinned', 'c', 'a', 'b']);
  expect(moveBenchGroup(moved, keys, 'c', 'b', true)).toEqual(['a', 'offline', 'b', 'c']);
  expect(moveBenchGroup(moved, keys, 'pinned', 'b', true)).toBe(moved);
  expect(moveBenchGroup(moved, keys, 'b', 'pinned', false)).toBe(moved);
});

it('appends unread arrivals until reopening and forgets rows that leave the list', () => {
  const order = createUnreadOrder();
  const a = { connection: 'a', id: 'one', sent: 3, waiting: true };
  const b = { ...a, connection: 'b', sent: 1 };
  const c = { ...a, id: 'two', sent: 6 };
  expect(order([b, a], 'a')).toEqual([a, b]);
  const updated = { ...b, sent: 5 };
  expect(order([updated, c, a], 'a')).toEqual([a, updated, c]);
  expect(order([c, a], 'a')).toEqual([a, c]);
  expect(order([c, updated, a], 'a')).toEqual([a, c, updated]);
  expect(order([a, updated, c], null)).toEqual([]);
  expect(order([a, updated, c], 'a')).toEqual([c, updated, a]);
  expect(order([a, b], 'b')).toEqual([a, b]);
});

it('keeps live changes in place until navigation, including identical ids on different hosts', () => {
  const order = createBenchOrder();
  const a = { connection: 'a', id: 'one', sent: 3, waiting: false };
  const b = { ...a, connection: 'b', sent: 1 };
  expect(order([b, a], 'one')).toEqual([a, b]);
  const unread = { ...b, waiting: true, sent: 4 };
  expect(order([unread, a], 'one')).toEqual([a, unread]);
  expect(order([a, unread], 'two')).toEqual([unread, a]);
  expect(order([a, b], 'two')).toEqual([b, a]);
  expect(order([a, b], 'three')).toEqual([a, b]);
});

it('breaks unknown timestamps by newest creation without outranking a known send', () => {
  const order = createBenchOrder();
  const a = { connection: '', id: 'old', sent: 0, waiting: false, created: 1 };
  const b = { ...a, id: 'new', created: 3 };
  const c = { ...a, id: 'known', sent: 2 };
  expect(order([a, b, c], '')).toEqual([c, b, a]);
});

it('orders initially unknown times when the message index arrives', () => {
  const order = createBenchOrder();
  const a = { connection: '', id: 'one', sent: 0, waiting: false };
  const b = { ...a, id: 'two', sent: 1 };
  order([a, b], '');
  expect(order([{ ...a, sent: 3 }, b], '')[0].id).toBe('one');
});

it('sorts unread first, then by human send time across hosts, with unknown times last', () => {
  const rows = [
    { waiting: false, sent: 0, host: 'a' },
    { waiting: true, sent: 1, host: 'a' },
    { waiting: false, sent: 4, host: 'b' },
    { waiting: true, sent: 2, host: 'b' },
    { waiting: false, sent: 3, host: 'a' },
  ];
  expect(rows.sort(compareBenchRows).map((row) => row.sent)).toEqual([2, 1, 4, 3, 0]);
});

it('keeps manual positions within frozen unread groups and restores recency on reset', () => {
  const order = createBenchOrder();
  const a = { connection: 'a', id: 'same', sent: 1, waiting: false, manualPosition: 0 };
  const b = { ...a, connection: 'b', sent: 5, manualPosition: 1 };
  const c = { connection: 'b', id: 'new', sent: 10, waiting: false };
  expect(order([b, c, a], 'one')).toEqual([a, b, c]);
  const incoming = { ...b, waiting: true };
  expect(order([incoming, c, a], 'one')).toEqual([a, incoming, c]);
  expect(order([incoming, c, a], 'two')).toEqual([incoming, a, c]);
  expect(order([a, b, c], 'three')).toEqual([a, b, c]);
  const reset = [a, b, c].map((row) => ({ ...row, manualPosition: undefined }));
  expect(order(reset, 'three')).toEqual([reset[2], reset[1], reset[0]]);
});

it('holds targets during interaction while updating badges and dropping removed workspaces', () => {
  const guard = createBenchListGuard();
  const a = { connection: '', id: 'one', waiting: false };
  const b = { ...a, id: 'two' };
  const remote = { ...a, connection: 'remote', waiting: true };
  const updated = { ...b, waiting: true };
  guard([a, b], false);
  expect(guard([remote, updated, a], true)).toEqual([a, updated]);
  expect(guard([remote, updated], true)).toEqual([updated]);
  expect(guard([remote, updated], false)).toEqual([remote, updated]);
  expect(guard([remote, updated], true)).toEqual([remote, updated]);
});
