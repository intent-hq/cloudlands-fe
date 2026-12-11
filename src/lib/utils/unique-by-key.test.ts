import { beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('./client-logger', () => ({ createLogger: () => ({ warn }) }));

const { uniqueByKey } = await import('./unique-by-key');

type Row = { id: string; label: string };
const row = (id: string, label = id): Row => ({ id, label });

beforeEach(() => warn.mockClear());

describe('uniqueByKey', () => {
  it('keeps the first item for each key and preserves order', () => {
    const out = uniqueByKey(
      'test order',
      [row('a', 'first a'), row('b'), row('a', 'second a'), row('c'), row('b', 'second b')],
      (r) => r.id,
    );
    expect(out).toEqual([row('a', 'first a'), row('b'), row('c')]);
  });

  it('returns the same array and logs nothing when every key is unique', () => {
    const items = [row('a'), row('b'), row('c')];
    expect(uniqueByKey('test unique', items, (r) => r.id)).toBe(items);
    expect(warn).not.toHaveBeenCalled();
  });

  it('passes the index to the key function', () => {
    const out = uniqueByKey('test index', ['x', 'y', 'z'], (_, index) => index % 2);
    expect(out).toEqual(['x', 'y']);
  });

  it('treats numeric and string keys as distinct', () => {
    const out = uniqueByKey('test types', [1, '1'], (value) => value);
    expect(out).toEqual([1, '1']);
  });

  it('logs each dropped key once with the list label', () => {
    const items = [row('a'), row('a'), row('b'), row('b')];
    uniqueByKey('NotesPanel.sortedNotes', items, (r) => r.id);
    uniqueByKey('NotesPanel.sortedNotes', items, (r) => r.id);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map(([message, context]) => [message, context.key])).toEqual([
      [expect.stringContaining('NotesPanel.sortedNotes'), 'a'],
      [expect.stringContaining('NotesPanel.sortedNotes'), 'b'],
    ]);
  });
});
