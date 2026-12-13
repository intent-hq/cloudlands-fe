import { describe, expect, it } from 'vitest';
import { mergeReorderedProviderIds, orderProviderIds, parseProviderOrder } from './provider-order';

describe('parseProviderOrder', () => {
  it('returns valid unique trimmed base provider ids in order', () => {
    expect(parseProviderOrder(['codex', 'claude-code', 'opencode'])).toEqual([
      'codex',
      'claude-code',
      'opencode',
    ]);
  });

  it('drops invalid entries, profile refs, and duplicates', () => {
    expect(
      parseProviderOrder([
        'codex',
        '',
        '   ',
        ' codex',
        'codex@work',
        123,
        null,
        'claude-code',
        'codex',
      ]),
    ).toEqual(['codex', 'claude-code']);
  });

  it('returns an empty array for non-arrays', () => {
    expect(parseProviderOrder(null)).toEqual([]);
    expect(parseProviderOrder(undefined)).toEqual([]);
    expect(parseProviderOrder({})).toEqual([]);
    expect(parseProviderOrder('codex')).toEqual([]);
  });
});

describe('orderProviderIds', () => {
  it('returns a copy in original order when providerOrder is empty', () => {
    const input = ['auggie', 'claude-code', 'codex'];
    const result = orderProviderIds(input, []);
    expect(result).toEqual(['auggie', 'claude-code', 'codex']);
    expect(result).not.toBe(input);
  });

  it('places ordered providers first and preserves relative order for unlisted providers', () => {
    expect(
      orderProviderIds(
        ['auggie', 'claude-code', 'codex', 'opencode', 'grok'],
        ['codex', 'opencode'],
      ),
    ).toEqual(['codex', 'opencode', 'auggie', 'claude-code', 'grok']);
  });

  it('ignores unknown or disabled ids in providerOrder and handles duplicates safely', () => {
    expect(
      orderProviderIds(
        ['claude-code', 'codex'],
        ['disabled-provider', 'codex', 'codex', 'missing', 'claude-code'],
      ),
    ).toEqual(['codex', 'claude-code']);
  });

  it('does not mutate inputs', () => {
    const ids = ['a', 'b', 'c'];
    const order = ['c', 'a'];
    orderProviderIds(ids, order);
    expect(ids).toEqual(['a', 'b', 'c']);
    expect(order).toEqual(['c', 'a']);
  });
});

describe('mergeReorderedProviderIds', () => {
  it('preserves disabled and unknown provider slots when reordering enabled providers', () => {
    expect(
      mergeReorderedProviderIds(
        ['opencode', 'codex', 'future-provider', 'claude-code'],
        ['claude-code', 'codex'],
      ),
    ).toEqual(['opencode', 'claude-code', 'future-provider', 'codex']);
  });

  it('appends newly ordered enabled providers that were previously unlisted', () => {
    expect(
      mergeReorderedProviderIds(['future-provider', 'codex'], ['claude-code', 'codex', 'opencode']),
    ).toEqual(['future-provider', 'claude-code', 'codex', 'opencode']);
  });

  it('returns the reordered list directly when no prior order exists', () => {
    expect(mergeReorderedProviderIds([], ['codex', 'claude-code'])).toEqual([
      'codex',
      'claude-code',
    ]);
  });
});
