import { describe, expect, it } from 'vitest';
import { describeDictationError, sanitizeDictationErrorDetail } from './dictation-diagnostics';

// Fabricated credentials in the shapes providers use; none are real.
const FAL_KEY = '3f2a9c1e-77b4-4d1a-9e0b-5c6d7e8f9a0b:0123456789abcdef0123456789abcdef';
const OPENAI_KEY = 'sk-proj-AbCdEf0123456789GhIjKl';
const BEARER = 'Bearer onlylettersbearercredentialvalue';

describe('sanitizeDictationErrorDetail', () => {
  it.each([
    ['an unprefixed provider key', `upstream rejected ${FAL_KEY}`, FAL_KEY],
    ['a prefixed key', `invalid api key ${OPENAI_KEY}`, OPENAI_KEY],
    ['an alphabetic bearer token', `header was ${BEARER}`, 'onlylettersbearercredentialvalue'],
    ['a signed URL', 'fetch https://cdn.example.test/a.wav?sig=Zm9vYmFy failed', 'sig=Zm9vYmFy'],
  ])('removes %s', (_label, detail, secret) => {
    expect(sanitizeDictationErrorDetail(detail)).not.toContain(secret);
  });

  it('keeps the diagnostic wording', () => {
    const detail = 'voice auth error: fal.ai returned 401 Unauthorized';
    expect(sanitizeDictationErrorDetail(detail)).toBe(detail);
  });

  it('bounds the logged length', () => {
    expect(sanitizeDictationErrorDetail('word '.repeat(200)).length).toBeLessThanOrEqual(201);
  });
});

describe('describeDictationError', () => {
  it('prefers the daemon error code and sanitizes its detail', () => {
    expect(
      describeDictationError({
        data: { code: 'voice-no-api-key', detail: `no key ${OPENAI_KEY}` },
      }),
    ).toEqual({ code: 'voice-no-api-key', detail: 'no key <redacted>' });
  });
});
