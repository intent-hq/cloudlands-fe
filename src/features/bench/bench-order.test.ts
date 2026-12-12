import { expect, it } from 'vitest';
import { compareBenchRows } from './bench-order';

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
