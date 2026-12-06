import { describe, expect, it } from 'vitest';
import { parseContextUsage } from './context-usage';

describe('parseContextUsage', () => {
  it('keeps a full report', () => {
    const raw = {
      used: 10,
      size: 100,
      updatedAt: '2026-12-06T10:00:00Z',
      cacheExpiresAt: '2026-12-06T11:00:00Z',
      cacheLifetimeMs: 3_600_000,
    };
    expect(parseContextUsage(raw)).toEqual(raw);
  });

  it('drops malformed optional fields but keeps the report', () => {
    expect(
      parseContextUsage({
        used: 10,
        size: 100,
        updatedAt: '2026-12-06T10:00:00Z',
        cacheExpiresAt: 'soon',
        cacheLifetimeMs: -1,
      }),
    ).toEqual({ used: 10, size: 100, updatedAt: '2026-12-06T10:00:00Z' });
  });

  it.each([
    undefined,
    null,
    [],
    'x',
    { used: 1, size: 2 },
    { used: -1, size: 2, updatedAt: '2026-12-06T10:00:00Z' },
    { used: 1, size: '2', updatedAt: '2026-12-06T10:00:00Z' },
  ])('reads %j as absent', (raw) => {
    expect(parseContextUsage(raw)).toBeUndefined();
  });
});
