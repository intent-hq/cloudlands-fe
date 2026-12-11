import { describe, expect, it } from 'vitest';
import { uniqueByKey } from './unique-by-key';

type Row = { id: string; label: string };
const row = (id: string, label = id): Row => ({ id, label });

describe('uniqueByKey', () => {
  it('keeps the first item for each key and preserves order', () => {
    const out = uniqueByKey(
      [row('a', 'first a'), row('b'), row('a', 'second a'), row('c'), row('b', 'second b')],
      (r) => r.id,
    );
    expect(out).toEqual([row('a', 'first a'), row('b'), row('c')]);
  });

  it('returns the same array when every key is unique', () => {
    const items = [row('a'), row('b'), row('c')];
    expect(uniqueByKey(items, (r) => r.id)).toBe(items);
  });

  it('passes the index to the key function', () => {
    const out = uniqueByKey(['x', 'y', 'z'], (_, index) => index % 2);
    expect(out).toEqual(['x', 'y']);
  });

  it('treats numeric and string keys as distinct', () => {
    const out = uniqueByKey([1, '1'], (value) => value);
    expect(out).toEqual([1, '1']);
  });

  it('returns an empty array unchanged', () => {
    const items: Row[] = [];
    expect(uniqueByKey(items, (r) => r.id)).toBe(items);
  });
});
