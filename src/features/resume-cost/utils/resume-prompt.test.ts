import { describe, expect, it } from 'vitest';
import {
  isCacheExpired,
  isExpiredAboveThreshold,
  resumePromptFor,
  type ResumePromptInputs,
} from './resume-prompt';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const usage = {
  used: 250_000,
  size: 1_000_000,
  updatedAt: '2026-12-06T10:00:00Z',
  cacheExpiresAt: '2026-12-06T11:00:00Z',
};

function inputs(overrides: Partial<ResumePromptInputs> = {}): ResumePromptInputs {
  return {
    session: { id: 'agent-1', contextUsage: usage, compactable: true },
    compactSupported: true,
    handOffSupported: true,
    enabled: true,
    thresholdTokens: 200_000,
    responding: false,
    now: NOW,
    ...overrides,
  };
}

describe('isCacheExpired', () => {
  it('is true at and after cacheExpiresAt only', () => {
    expect(isCacheExpired(usage, Date.parse(usage.cacheExpiresAt))).toBe(true);
    expect(isCacheExpired(usage, Date.parse(usage.cacheExpiresAt) - 1)).toBe(false);
  });

  it('is false without an expiry', () => {
    expect(isCacheExpired({ ...usage, cacheExpiresAt: undefined }, NOW)).toBe(false);
    expect(isCacheExpired(undefined, NOW)).toBe(false);
  });
});

describe('isExpiredAboveThreshold', () => {
  it('needs both an expired cache and a context at or above the threshold', () => {
    expect(isExpiredAboveThreshold(usage, 250_000, NOW)).toBe(true);
    expect(isExpiredAboveThreshold(usage, 250_001, NOW)).toBe(false);
    expect(isExpiredAboveThreshold(usage, 200_000, Date.parse(usage.cacheExpiresAt) - 1)).toBe(
      false,
    );
    expect(isExpiredAboveThreshold(undefined, 0, NOW)).toBe(false);
  });
});

describe('resumePromptFor', () => {
  it('asks with every choice for a large, cold, idle, compactable top-level agent', () => {
    expect(resumePromptFor(inputs())).toEqual({
      agentId: 'agent-1',
      usedTokens: 250_000,
      sizeTokens: 1_000_000,
      idleMs: 2 * 60 * 60 * 1000,
      canCompact: true,
      canHandOff: true,
    });
  });

  it.each<[string, Partial<ResumePromptInputs>]>([
    ['the daemon lacks agentCompact', { compactSupported: false }],
    ['the setting is off', { enabled: false }],
    ['the agent is running', { responding: true }],
    ['usage is below the threshold', { thresholdTokens: 300_000 }],
    ['the cache is still warm', { now: Date.parse(usage.cacheExpiresAt) - 1 }],
    ['there is no usage report', { session: { id: 'agent-1' } }],
    ['there is no session', { session: null }],
    ['the agent is retired', { session: { id: 'agent-1', contextUsage: usage, retiredAt: 'x' } }],
    [
      'a turn is in flight',
      { session: { id: 'agent-1', contextUsage: usage, turnInFlight: true } },
    ],
  ])('does not ask when %s', (_label, overrides) => {
    expect(resumePromptFor(inputs(overrides))).toBeNull();
  });

  it('asks exactly at the threshold', () => {
    expect(resumePromptFor(inputs({ thresholdTokens: 250_000 }))).not.toBeNull();
  });

  it('omits Compact first when the agent is not compactable', () => {
    const info = resumePromptFor(inputs({ session: { id: 'agent-1', contextUsage: usage } }));
    expect(info?.canCompact).toBe(false);
  });

  it('omits Hand off for delegated agents and without agentHandOff', () => {
    expect(
      resumePromptFor(
        inputs({ session: { id: 'agent-1', contextUsage: usage, parentAgentId: 'parent' } }),
      )?.canHandOff,
    ).toBe(false);
    expect(resumePromptFor(inputs({ handOffSupported: false }))?.canHandOff).toBe(false);
  });
});
