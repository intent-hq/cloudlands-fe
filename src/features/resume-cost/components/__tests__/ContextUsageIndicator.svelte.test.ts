/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import type { AgentContextUsage } from '$shared/types/agent-session';
import { store } from '$store/renderer/store';
import { warmImport } from '../../../../test/warm-import';

warmImport(() => import('../ContextUsageIndicator.svelte'));

const NOW = Date.parse('2026-12-07T12:00:00Z');

const usage = (overrides: Partial<AgentContextUsage> = {}): AgentContextUsage => ({
  used: 318_000,
  size: 1_000_000,
  updatedAt: new Date(NOW - 10 * 60_000).toISOString(),
  cacheExpiresAt: new Date(NOW + 50 * 60_000).toISOString(),
  ...overrides,
});

async function renderIndicator(
  overrides: Partial<{
    usage: AgentContextUsage | null | undefined;
    thresholdTokens: number;
    cacheStateSupported: boolean;
    canCompact: boolean;
    compactDisabled: boolean;
    canHandOff: boolean;
    onCompact: () => void | Promise<unknown>;
    onHandOff: () => void;
    open: boolean;
  }> = {},
) {
  const ContextUsageIndicator = (await import('../ContextUsageIndicator.svelte')).default;
  const onCompact = overrides.onCompact ?? vi.fn();
  const onHandOff = overrides.onHandOff ?? vi.fn();
  render(ContextUsageIndicator, {
    props: {
      usage: 'usage' in overrides ? overrides.usage : usage(),
      thresholdTokens: overrides.thresholdTokens ?? 200_000,
      cacheStateSupported: overrides.cacheStateSupported ?? true,
      canCompact: overrides.canCompact ?? true,
      compactDisabled: overrides.compactDisabled ?? false,
      canHandOff: overrides.canHandOff ?? true,
      onCompact,
      onHandOff,
      open: overrides.open ?? false,
      portal: false,
      now: () => NOW,
    },
  });
  return { onCompact, onHandOff };
}

describe('ContextUsageIndicator', () => {
  beforeEach(() => {
    store.init();
  });

  it('renders nothing until contextUsage is reported', async () => {
    await renderIndicator({ usage: null });
    expect(screen.queryByTestId('context-usage-indicator')).toBeNull();
  });

  it('renders a quiet ring at normal usage without expired text', async () => {
    await renderIndicator();
    const trigger = screen.getByTestId('context-usage-indicator');
    expect(trigger.getAttribute('data-tone')).toBe('neutral');
    expect(trigger.hasAttribute('data-cache-expired')).toBe(false);
    expect(trigger.textContent?.trim()).toBe('');
  });

  it('styles the expired ring with warning state without adding Expired label text', async () => {
    await renderIndicator({
      usage: usage({
        used: 352_000,
        cacheExpiresAt: new Date(NOW - 60_000).toISOString(),
      }),
    });
    const trigger = screen.getByTestId('context-usage-indicator');
    expect(trigger.getAttribute('data-tone')).toBe('warning');
    expect(trigger.getAttribute('data-cache-expired')).toBe('true');
    expect(trigger.textContent?.trim()).toBe('');
  });

  it('omits prompt cache status, time left, and expired state when cacheExpiresAt is absent', async () => {
    await renderIndicator({
      usage: usage({
        used: 383_200,
        cacheExpiresAt: undefined,
      }),
      open: true,
    });
    const trigger = screen.getByTestId('context-usage-indicator');
    expect(trigger.getAttribute('data-tone')).toBe('neutral');
    expect(trigger.hasAttribute('data-cache-expired')).toBe(false);
    const popover = await screen.findByTestId('context-usage-popover');
    expect(popover.textContent).not.toContain(m.resumeCost_context_cache_label());
    expect(popover.textContent).not.toContain(m.resumeCost_context_cacheExpired_label());
    expect(screen.queryByTestId('context-usage-notice')).toBeNull();
  });

  it('opens the popover with breakdown, cache status, and triggers Compact / Hand off', async () => {
    const { onCompact, onHandOff } = await renderIndicator({
      usage: usage({
        used: 352_000,
        cacheExpiresAt: new Date(NOW - 60_000).toISOString(),
      }),
    });

    await fireEvent.click(screen.getByTestId('context-usage-indicator'));
    const popover = await screen.findByTestId('context-usage-popover');
    expect(popover.textContent).toContain('35%');
    expect(popover.textContent).toContain('352K / 1M');
    expect(popover.textContent).toContain('648K');
    expect(screen.getByTestId('context-usage-notice')).toBeTruthy();

    await fireEvent.click(screen.getByTestId('context-usage-compact'));
    expect(onCompact).toHaveBeenCalledOnce();

    await fireEvent.click(screen.getByTestId('context-usage-indicator'));
    await screen.findByTestId('context-usage-popover');
    await fireEvent.click(screen.getByTestId('context-usage-handoff'));
    expect(onHandOff).toHaveBeenCalledOnce();
  });

  it('disables Compact while busy and hides unavailable actions', async () => {
    await renderIndicator({ compactDisabled: true, canHandOff: false, open: true });
    const compactBtn = (await screen.findByTestId('context-usage-compact')) as HTMLButtonElement;
    expect(compactBtn.disabled).toBe(true);
    expect(screen.queryByTestId('context-usage-handoff')).toBeNull();
  });
});
