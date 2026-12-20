import { describe, expect, it } from 'vitest';
import { linearRpcErrorCode } from './linear-error';

describe('linearRpcErrorCode', () => {
  it.each([
    [{ data: { code: 'not-configured' } }, 'not-configured'],
    [{ data: { code: 'rate-limited' } }, 'rate-limited'],
    [{ data: { code: 'unauthorized' } }, 'unauthorized'],
    [{ data: { code: 'not-found' } }, 'not-found'],
    [{ code: 'not-configured', message: 'arbitrary wording' }, 'not-configured'],
    [{ code: 'rate-limited', message: 'arbitrary wording' }, 'rate-limited'],
    [
      Object.assign(new Error('linear auth error: 401'), {
        code: 'rate-limited',
        data: { code: 'rate-limited' },
      }),
      'rate-limited',
    ],
  ])('prefers structured error.data.code for %j', (error, expected) => {
    expect(linearRpcErrorCode(error)).toBe(expected);
  });

  it.each([
    [new Error('Linear is not configured.'), 'not-configured'],
    [
      Object.assign(new Error('Internal error'), {
        data: 'linear not configured: linear: no API key found (set linear.token or LINEAR_API_KEY)',
      }),
      'not-configured',
    ],
    [
      Object.assign(new Error('Internal error'), {
        data: {
          code: 'INTERNAL_ERROR',
          detail:
            'linear not configured: linear: no API key found (set linear.token or LINEAR_API_KEY)',
        },
      }),
      'not-configured',
    ],
    [new Error('linear rate limited: linear returned 429 Too Many Requests'), 'rate-limited'],
    [
      Object.assign(new Error('Internal error'), {
        data: {
          code: 'INTERNAL_ERROR',
          detail: 'linear rate limited: linear returned 429 Too Many Requests',
        },
      }),
      'rate-limited',
    ],
    [
      Object.assign(new Error('Internal error'), {
        data: { code: 'INTERNAL_ERROR', detail: 'linear auth error: linear returned 401' },
      }),
      'unauthorized',
    ],
    [new Error('not found: issue ENG-10 not found'), 'not-found'],
  ])('falls back to legacy daemon prose for %j', (error, expected) => {
    expect(linearRpcErrorCode(error)).toBe(expected);
  });

  it.each([
    Object.assign(new Error('Internal error'), {
      data: 'linear api error: service temporarily unavailable',
    }),
    { data: { code: 'INTERNAL_ERROR', detail: 'linear api error: 502 Bad Gateway' } },
    { data: 'rate-limited' },
    new Error('something else'),
    null,
    undefined,
  ])('returns null for unclassified errors: %j', (error) => {
    expect(linearRpcErrorCode(error)).toBeNull();
  });
});
