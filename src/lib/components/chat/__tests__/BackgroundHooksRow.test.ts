/**
 * @vitest-environment jsdom
 *
 * BackgroundHooksRow rendering: hook status after the hourglass icon,
 * pointer-cursor chips, inline-detail timing durations (next-run-in,
 * expires-in — monorepo#1756), and the "View script" affordances (hover-card
 * link + dropdown item) that open the canonical hook-script panel.
 */
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tick } from 'svelte';
import type { BackgroundHook } from '$features/hooks/background-hooks-service';
import {
  cancelBackgroundHookRequested,
  runBackgroundHookRequested,
} from '$store/renderer/slices/background-hooks/background-hooks-slice';

const { dispatchMock, hooksState, snapshotState, openHookTabMock, authority } = vi.hoisted(() => ({
  dispatchMock: vi.fn(),
  authority: { managementDenied: false },
  hooksState: { hooks: [] as unknown[] },
  snapshotState: { status: 'ready' as 'loading' | 'ready' | 'failed' },
  openHookTabMock: vi.fn(),
}));

vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: () => ({
    getPanelIds: () => ['agent-panel'],
    getPanel: () => ({
      id: 'agent-panel',
      activeTabId: 'agent-tab',
      tabs: [{ id: 'agent-tab', type: 'agent', agentId: 'agent-1' }],
    }),
    openTabInAdjacentOrSplit: openHookTabMock,
  }),
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({ theme: { name: 'dark' } }),
    dispatch: dispatchMock,
  });
});

vi.mock(
  '$store/renderer/slices/background-hooks/background-hooks-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/background-hooks/background-hooks-selectors')
    >()),
    selectBackgroundHooks: () => ({
      subscribe: (run: (value: unknown[]) => void) => {
        run(hooksState.hooks);
        return () => {};
      },
    }),
    selectBackgroundHooksSnapshotStatus: () => ({
      subscribe: (run: (value: 'loading' | 'ready' | 'failed') => void) => {
        run(snapshotState.status);
        return () => {};
      },
    }),
  }),
);

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceManagementDenied: () => ({
    subscribe: (run: (value: boolean) => void) => {
      run(authority.managementDenied);
      return () => {};
    },
  }),
}));

import BackgroundHooksRow from '../BackgroundHooksRow.svelte';

function makeHook(overrides: Partial<BackgroundHook> = {}): BackgroundHook {
  return {
    hookId: 'hook-1',
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    name: 'ci-watch',
    code: 'const status = await ws.ci.status();',
    delayMs: 60000,
    state: 'scheduled',
    createdAt: '2026-07-31T10:00:00Z',
    nextRunAt: '2026-07-31T10:06:00Z',
    runCount: 6,
    ...overrides,
  };
}

describe('BackgroundHooksRow', () => {
  beforeEach(() => {
    // Freeze only Date so hover-card durations are deterministic; real
    // timers keep waitFor/bits-ui polling functional.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-31T10:03:00Z'));
    snapshotState.status = 'ready';
    hooksState.hooks = [];
    authority.managementDenied = false;
  });

  afterEach(() => {
    cleanup();
    dispatchMock.mockClear();
    openHookTabMock.mockClear();
    vi.useRealTimers();
  });

  it('labels the hook card with its title', () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    const row = screen.getByTestId('background-hooks-row');
    expect(row).toBeTruthy();
    const summary = screen.getByTestId('background-hook-summary');
    const card = screen.getByTestId('background-hook-card');
    expect(summary.textContent).toContain('ci-watch');
    expect(card.getAttribute('aria-labelledby')).toBe('background-hook-title-hook-1');
  });

  it('renders scheduled state and countdown as one sentence fragment', () => {
    hooksState.hooks = [makeHook({ nextRunAt: '2026-07-31T10:12:56Z' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    const fragment = screen.getByTestId('background-hook-state');
    expect(fragment.textContent).toBe('scheduled in 9m');
    expect(screen.queryByTestId('background-hook-next-run')).toBeNull();
  });

  it('renders running alone because the wire does not expose a current-run start time', () => {
    hooksState.hooks = [makeHook({ state: 'running', lastRunAt: '2026-07-31T09:00:00Z' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    expect(screen.getByTestId('background-hook-state').textContent).toBe('running');
  });

  it('renders nothing when the agent has no active hooks', () => {
    hooksState.hooks = [makeHook({ state: 'dispatched' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    expect(screen.queryByTestId('background-hooks-row')).toBeNull();
  });

  it('renders nothing while the initial list is still loading', () => {
    snapshotState.status = 'loading';
    hooksState.hooks = [];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    expect(screen.queryByTestId('background-hooks-snapshot-status')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('renders its own failed state when the initial list could not be read', () => {
    snapshotState.status = 'failed';
    hooksState.hooks = [];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    const row = screen.getByRole('alert');
    expect(row.getAttribute('data-testid')).toBe('background-hooks-snapshot-status');
    expect(row.getAttribute('data-snapshot-status')).toBe('failed');
  });

  it('inline details show a "View script" link instead of a raw code preview', async () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));

    const link = await waitFor(() => screen.getByTestId('background-hook-view-script-link'));
    expect(link.textContent).toContain('View script');
    // Raw code preview is gone from the hover card
    const details = screen.getByTestId('background-hook-details');
    expect(details.classList.contains('hidden')).toBe(false);
    expect(details.querySelector('pre')).toBeNull();
    expect(details.textContent).not.toContain('const status');
  });

  it('inline details show Next run, Interval, Expires, and Runs metrics', async () => {
    hooksState.hooks = [makeHook({ expiresAt: '2026-07-31T11:00:00Z' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const details = screen.getByTestId('background-hook-details');
    expect(details.querySelectorAll('.background-hook-metric')).toHaveLength(4);
    expect(details.textContent).toContain('Next run');
    expect(details.textContent).toContain('3m');
    expect(details.textContent).toContain('Interval');
    expect(details.textContent).toContain('1m');
    expect(details.textContent).toContain('Expires');
    expect(details.textContent).toContain('57m');
    expect(details.textContent).toContain('Runs');
    expect(details.textContent).toContain('6');
  });

  it('cron hooks show the cron expression under a Schedule label', async () => {
    hooksState.hooks = [makeHook({ delayMs: 0, cron: '0 9 * * *' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const details = screen.getByTestId('background-hook-details');
    expect(details.textContent).toContain('Schedule');
    expect(details.textContent).toContain('0 9 * * *');
    expect(details.textContent).not.toContain('Interval');
    expect(details.textContent).not.toContain('NaN');
    expect(details.textContent).not.toContain('undefined');
  });

  it('runAt hooks show a "once at" schedule instead of an interval', async () => {
    hooksState.hooks = [
      makeHook({
        delayMs: 0,
        runAt: '2026-07-31T12:00:00Z',
        nextRunAt: '2026-07-31T12:00:00Z',
      }),
    ];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const details = screen.getByTestId('background-hook-details');
    expect(details.textContent).toContain('Schedule');
    expect(details.textContent).toContain('once at');
    expect(details.textContent).not.toContain('Interval');
    expect(details.textContent).not.toContain('NaN');
    expect(details.textContent).not.toContain('undefined');
  });

  it('falls back to an em dash when delayMs is absent on an unknown schedule kind', async () => {
    hooksState.hooks = [makeHook({ delayMs: undefined })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const details = screen.getByTestId('background-hook-details');
    expect(details.textContent).toContain('Interval —');
    expect(details.textContent).not.toContain('NaN');
  });

  it('shows the singular run-count copy', async () => {
    hooksState.hooks = [makeHook({ runCount: 1 })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    expect(screen.getByTestId('background-hook-details').textContent).toContain('Runs 1');
  });

  it.each([
    ['scheduled', false],
    ['scheduled', true],
    ['running', false],
    ['running', true],
  ] as const)('shows %s state when embedded is %s', (state, embedded) => {
    hooksState.hooks = [makeHook({ state })];
    render(BackgroundHooksRow, {
      props: { workspaceId: 'ws-1', agentId: 'agent-1', embedded },
    });

    expect(screen.getByTestId('background-hook-summary').textContent).toContain(
      state === 'running' ? 'running' : 'scheduled in 3m',
    );
  });

  it('disables Run now while a hook is running', async () => {
    hooksState.hooks = [makeHook({ state: 'running' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    expect(screen.getByTestId('background-hook-run-now-action').hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('shows the last-run failure in the expanded row', async () => {
    hooksState.hooks = [makeHook({ lastError: 'Deployment failed' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const error = screen.getByTestId('background-hook-last-error');
    expect(error.textContent).toContain('Deployment failed');
  });

  it('preserves Run now and Cancel actions in the expanded footer', async () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });
    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    dispatchMock.mockClear();

    await fireEvent.click(screen.getByTestId('background-hook-run-now-action'));
    await fireEvent.click(screen.getByTestId('background-hook-cancel-action'));

    expect(dispatchMock).toHaveBeenCalledWith(runBackgroundHookRequested('ws-1', 'hook-1'));
    expect(dispatchMock).toHaveBeenCalledWith(cancelBackgroundHookRequested('ws-1', 'hook-1'));
  });

  it('withholds the manager-only Run now and Cancel actions from a guest', async () => {
    authority.managementDenied = true;
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    expect(screen.queryByTestId('background-hook-run-now-action')).toBeNull();
    expect(screen.queryByTestId('background-hook-cancel-action')).toBeNull();

    await fireEvent.click(screen.getByTestId('background-hook-chip'));
    const viewScript = await waitFor(() => screen.getByTestId('background-hook-view-script-item'));
    expect(screen.queryByRole('menuitem', { name: /Run now/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Cancel/ })).toBeNull();

    dispatchMock.mockClear();
    await fireEvent.click(viewScript);
    expect(openHookTabMock).toHaveBeenCalledOnce();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('hover card shows the TTL as an expires-in duration when expiresAt is set', async () => {
    hooksState.hooks = [makeHook({ expiresAt: '2026-07-31T11:00:00Z' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const hoverCard = screen.getByTestId('background-hook-details');
    // now 10:03:00Z → expiresAt 11:00:00Z = 57m remaining
    expect(hoverCard.textContent).toContain('Expires 57m');
    expect(hoverCard.textContent).not.toContain('04:00:00 AM');
  });

  it('inline details show only the largest salient expires-in unit', async () => {
    hooksState.hooks = [makeHook({ expiresAt: '2026-07-31T10:12:30Z' })];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const hoverCard = screen.getByTestId('background-hook-details');
    expect(hoverCard.textContent).toContain('Expires 9m');
  });

  it('omits the TTL line when expiresAt is missing (legacy hook)', async () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const hoverCard = screen.getByTestId('background-hook-details');
    expect(hoverCard.textContent).toContain('Expires —');
  });

  it('inline details link opens the hook panel from the owning agent panel', async () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-summary'));
    const link = await waitFor(() => screen.getByTestId('background-hook-view-script-link'));
    await fireEvent.click(link);

    expect(screen.queryByTestId('hook-script-modal')).toBeNull();
    expect(openHookTabMock).toHaveBeenCalledOnce();
    expect(openHookTabMock).toHaveBeenCalledWith(
      {
        type: 'hook-script',
        title: 'Hook: ci-watch',
        workspaceId: 'ws-1',
        hookId: 'hook-1',
        closable: true,
      },
      'agent-panel',
    );
  });

  describe('live countdown ticking', () => {
    /** Also fake interval timers so `vi.advanceTimersByTime` drives the 1s tick. */
    function useTickingFakeTimers(nowIso = '2026-07-31T10:03:00Z') {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date(nowIso));
    }

    it('ticks sub-minute summary, Next run, and TTL countdowns every second', async () => {
      useTickingFakeTimers();
      hooksState.hooks = [
        makeHook({
          nextRunAt: '2026-07-31T10:03:12Z',
          expiresAt: '2026-07-31T10:03:30Z',
        }),
      ];
      render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

      const summary = screen.getByTestId('background-hook-summary');
      expect(summary.textContent).toContain('scheduled in 12s');
      await fireEvent.click(summary);
      const details = screen.getByTestId('background-hook-details');
      expect(details.textContent).toContain('Next run 12s');
      expect(details.textContent).toContain('Expires 30s');

      vi.advanceTimersByTime(1000);
      await tick();
      expect(summary.textContent).toContain('scheduled in 11s');
      expect(details.textContent).toContain('Next run 11s');
      expect(details.textContent).toContain('Expires 29s');

      vi.advanceTimersByTime(1000);
      await tick();
      expect(summary.textContent).toContain('scheduled in 10s');
      expect(details.textContent).toContain('Next run 10s');
      expect(details.textContent).toContain('Expires 28s');
    });

    it('clamps the countdown at 0s once the target time passes', async () => {
      useTickingFakeTimers();
      hooksState.hooks = [
        makeHook({
          nextRunAt: '2026-07-31T10:03:01Z',
          expiresAt: '2026-07-31T10:03:02Z',
        }),
      ];
      render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

      await fireEvent.click(screen.getByTestId('background-hook-summary'));
      const details = screen.getByTestId('background-hook-details');

      vi.advanceTimersByTime(5000);
      await tick();
      expect(screen.getByTestId('background-hook-summary').textContent).toContain('0s');
      expect(details.textContent).toContain('Next run 0s');
      expect(details.textContent).toContain('Expires 0s');
    });

    it('cleans up the ticking interval on unmount', () => {
      useTickingFakeTimers();
      hooksState.hooks = [makeHook()];
      const { unmount } = render(BackgroundHooksRow, {
        props: { workspaceId: 'ws-1', agentId: 'agent-1' },
      });

      const timersWhileMounted = vi.getTimerCount();
      expect(timersWhileMounted).toBeGreaterThanOrEqual(1);
      unmount();
      expect(vi.getTimerCount()).toBe(timersWhileMounted - 1);
    });
  });

  it('chip dropdown offers "View script" alongside Run now / Cancel and opens the panel', async () => {
    hooksState.hooks = [makeHook()];
    render(BackgroundHooksRow, { props: { workspaceId: 'ws-1', agentId: 'agent-1' } });

    await fireEvent.click(screen.getByTestId('background-hook-chip'));

    const item = await waitFor(() => screen.getByTestId('background-hook-view-script-item'));
    expect(item.textContent).toContain('View script');
    expect(screen.getByText('Run now')).toBeTruthy();
    expect(screen.getByText('Cancel')).toBeTruthy();

    await fireEvent.click(item);
    expect(openHookTabMock).toHaveBeenCalledOnce();
    expect(openHookTabMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'hook-script', workspaceId: 'ws-1', hookId: 'hook-1' }),
      'agent-panel',
    );
  });
});
