import { describe, expect, it } from 'vitest';
import type { AgentContextUsage } from '$shared/types/agent-session';
import { computeContextUsageMetrics, contextActionAvailability } from './context-usage-metrics';

const NOW = Date.parse('2026-12-07T12:00:00Z');

const usage = (overrides: Partial<AgentContextUsage> = {}): AgentContextUsage => ({
  used: 318_000,
  size: 1_000_000,
  updatedAt: new Date(NOW - 10 * 60_000).toISOString(),
  cacheExpiresAt: new Date(NOW + 50 * 60_000).toISOString(),
  ...overrides,
});

describe('computeContextUsageMetrics', () => {
  it('computes ratio, remaining tokens, warm cache duration, and neutral tone', () => {
    const result = computeContextUsageMetrics(usage(), {
      thresholdTokens: 200_000,
      cacheStateSupported: true,
      now: NOW,
    });
    expect(result).toEqual({
      used: 318_000,
      size: 1_000_000,
      remaining: 682_000,
      ratio: 0.318,
      cacheExpired: false,
      expiredAboveThreshold: false,
      cacheRemainingMs: 50 * 60_000,
      tone: 'neutral',
    });
  });

  it('switches to warning when cache expires at or above threshold, but stays neutral below threshold', () => {
    const expiredAt = new Date(NOW - 60_000).toISOString();
    const above = computeContextUsageMetrics(usage({ used: 200_000, cacheExpiresAt: expiredAt }), {
      thresholdTokens: 200_000,
      cacheStateSupported: true,
      now: NOW,
    });
    expect(above.cacheExpired).toBe(true);
    expect(above.expiredAboveThreshold).toBe(true);
    expect(above.cacheRemainingMs).toBe(0);
    expect(above.tone).toBe('warning');

    const below = computeContextUsageMetrics(usage({ used: 120_000, cacheExpiresAt: expiredAt }), {
      thresholdTokens: 200_000,
      cacheStateSupported: true,
      now: NOW,
    });
    expect(below.cacheExpired).toBe(true);
    expect(below.expiredAboveThreshold).toBe(false);
    expect(below.tone).toBe('neutral');
  });

  it('applies 75% warning and 90% danger thresholds and clamps overflow', () => {
    expect(
      computeContextUsageMetrics(usage({ used: 750_000 }), {
        thresholdTokens: 200_000,
        cacheStateSupported: true,
        now: NOW,
      }).tone,
    ).toBe('warning');

    const critical = computeContextUsageMetrics(usage({ used: 1_100_000, size: 1_000_000 }), {
      thresholdTokens: 200_000,
      cacheStateSupported: true,
      now: NOW,
    });
    expect(critical.ratio).toBe(1);
    expect(critical.remaining).toBe(0);
    expect(critical.tone).toBe('danger');
  });

  it('omits cache state when unsupported by daemon or absent', () => {
    const unsupported = computeContextUsageMetrics(
      usage({ cacheExpiresAt: new Date(NOW - 60_000).toISOString() }),
      {
        thresholdTokens: 200_000,
        cacheStateSupported: false,
        now: NOW,
      },
    );
    expect(unsupported.cacheExpired).toBe(false);
    expect(unsupported.expiredAboveThreshold).toBe(false);
    expect(unsupported.cacheRemainingMs).toBeNull();
    expect(unsupported.tone).toBe('neutral');
  });
});

describe('contextActionAvailability', () => {
  const base = () => ({
    session: { compactable: true },
    compactSupported: true,
    handOffSupported: true,
    hidesAgentCreation: false,
    isResponding: false,
  });

  it('enables both Compact and Hand off for an idle compactable top-level agent', () => {
    expect(contextActionAvailability(base())).toEqual({
      canCompact: true,
      compactDisabled: false,
      canHandOff: true,
    });
  });

  it('disables Compact while a turn is in flight or responding without hiding it', () => {
    expect(contextActionAvailability({ ...base(), isResponding: true })).toEqual({
      canCompact: true,
      compactDisabled: true,
      canHandOff: true,
    });
    expect(
      contextActionAvailability({
        ...base(),
        session: { compactable: true, turnInFlight: true },
      }),
    ).toEqual({
      canCompact: true,
      compactDisabled: true,
      canHandOff: true,
    });
  });

  it('hides Hand off for delegated agents or when creation is hidden', () => {
    expect(
      contextActionAvailability({
        ...base(),
        session: { compactable: true, parentAgentId: 'parent-1' },
      }),
    ).toEqual({
      canCompact: true,
      compactDisabled: false,
      canHandOff: false,
    });
    expect(contextActionAvailability({ ...base(), hidesAgentCreation: true })).toEqual({
      canCompact: true,
      compactDisabled: false,
      canHandOff: false,
    });
  });

  it('hides all actions for retired or missing sessions', () => {
    expect(
      contextActionAvailability({
        ...base(),
        session: { compactable: true, retiredAt: '2026-12-07T00:00:00Z' },
      }),
    ).toEqual({
      canCompact: false,
      compactDisabled: false,
      canHandOff: false,
    });
    expect(contextActionAvailability({ ...base(), session: null })).toEqual({
      canCompact: false,
      compactDisabled: false,
      canHandOff: false,
    });
  });
});
