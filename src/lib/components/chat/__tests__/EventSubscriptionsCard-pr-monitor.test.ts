import producer from '../../../../test/fixtures/qualified-monitor-producer.json';
/** Chief footer regression: real card, selectors, saga and service; fake wire only for PRs. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    capturePrMonitorSession: vi.fn(),
    onMonitorReconnected: vi.fn(() => () => {}),
    prMonitorBackendId: vi.fn(() => undefined),
    backendRequest: vi.fn(),
    backendSubscribe: vi.fn(),
    backendUnsubscribe: vi.fn().mockResolvedValue(undefined),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
  }),
);
vi.mock('../AgentSubscriptions.svelte', async () => ({
  default: (await import('./mocks/MockAgentEventSection.svelte')).default,
}));
vi.mock('../BackgroundHooksRow.svelte', async () => ({
  default: (await import('./mocks/MockHookEventSection.svelte')).default,
}));

import {
  capturePrMonitorSession,
  backendRequest,
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
} from '$lib/client/live/backend-transport';
import { store as appStore } from '$store/renderer/store';
import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
import { prMonitorSaga } from '$store/renderer/slices/pr-monitor/sagas/pr-monitor-saga';
import { removeWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import {
  closeWorkspaceTab,
  openWorkspaceTab,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import type { PrMonitorRow } from '$features/pr-monitor/pr-monitor-service';
import type { PrMonitorSession } from '$shared/types/pr-monitor';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { resetAgentSubscriptionsViewStateForTests } from '../agent-subscriptions-view-state';
import EventSubscriptionsCard from '../EventSubscriptionsCard.svelte';

const OTHER_WORKSPACE = 'workspace-other';
const AGENT = 'chief-thread-one';
let stopSaga: (() => void) | undefined;

function monitor(agentId = AGENT, workspaceId: string = CHIEF_WORKSPACE_ID): PrMonitorRow {
  return {
    monitorId: `monitor-${agentId}`,
    workspaceId,
    agentId,
    repo: 'acme/widgets',
    prNumber: 42,
    state: 'active',
    pendingChanges: [],
    hasPendingChanges: false,
    createdAt: '2026-09-10T10:00:00Z',
    updatedAt: '2026-09-10T10:00:00Z',
    title: agentId,
  };
}

beforeAll(() => appStore.init());
beforeEach(() => {
  vi.clearAllMocks();
  // The stubbed agent section does not fetch its snapshot; settle that independent lane.
  for (const workspaceId of [CHIEF_WORKSPACE_ID, OTHER_WORKSPACE]) {
    for (const agentId of [AGENT, 'chief-thread-two']) {
      appStore.dispatch(
        setSubscriptionSnapshot(workspaceId, agentId, {
          subscriptions: [],
          delegationGroups: [],
          agentStatuses: {},
          waitingState: 'idle',
        }),
      );
    }
  }
  vi.mocked(backendRequest).mockResolvedValue({ monitors: [] });
  vi.mocked(backendSubscribe).mockImplementation(async ({ workspaceId }) => ({
    subscriptionId: `pr-sub-${workspaceId}`,
  }));
  let nextSession = 0;
  vi.mocked(capturePrMonitorSession).mockImplementation(async (workspaceId) => {
    let subscriptionId: string | undefined;
    return {
      origin: { backendId: 'test-host', sessionId: `session-${++nextSession}`, workspaceId },
      support: 'unsupported',
      request: (async (method, params) => {
        if (method === 'events.subscribe') {
          const result = await backendSubscribe(params);
          subscriptionId = result.subscriptionId;
          return result;
        }
        return backendRequest(method, params);
      }) as PrMonitorSession['request'],
      onNotification: (handler) => onBackendNotification(handler),
      onRetired: () => () => {},
      release: async () => {
        if (subscriptionId) await backendUnsubscribe(subscriptionId, workspaceId);
      },
    };
  });
  stopSaga = appStore.runSaga(prMonitorSaga);
});
afterEach(() => {
  cleanup();
  stopSaga?.();
  for (const id of [CHIEF_WORKSPACE_ID, OTHER_WORKSPACE]) {
    appStore.dispatch(closeWorkspaceTab(id));
    appStore.dispatch(removeWorkspaceEntity(id));
  }
  resetAgentSubscriptionsViewStateForTests();
});

describe('Chief PR-monitor subscription ownership', () => {
  it('renders mixed same-number rows from the actual producer through the real service and Redux selectors', async () => {
    const mr = { ...producer, workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT };
    const gh = {
      ...monitor(),
      repo: producer.repo,
      prNumber: producer.prNumber,
      monitorId: 'github-same-number',
    };
    vi.mocked(backendRequest).mockResolvedValue({ monitors: [gh, mr] });
    render(EventSubscriptionsCard, { workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT });
    await waitFor(() => expect(screen.getAllByTestId('monitored-pr-summary')).toHaveLength(2));
    const labels = screen.getAllByTestId('monitored-pr-summary').map((node) => node.textContent);
    expect(labels.some((label) => label?.includes('!4'))).toBe(true);
    expect(labels.some((label) => label?.includes('#4'))).toBe(true);
    expect(backendRequest).toHaveBeenCalledWith('prMonitor.list', {
      workspaceId: CHIEF_WORKSPACE_ID,
    });
  });
  it.each([null, OTHER_WORKSPACE])(
    'requests Chief without changing selected tab %s and never shows an empty footer while loading',
    async (selected) => {
      let resolveList!: (value: { monitors: PrMonitorRow[] }) => void;
      const pending = new Promise<{ monitors: PrMonitorRow[] }>((resolve) => {
        resolveList = resolve;
      });
      vi.mocked(backendRequest).mockImplementation(async (_method, params) =>
        params?.workspaceId === CHIEF_WORKSPACE_ID ? pending : { monitors: [] },
      );
      if (selected) appStore.dispatch(openWorkspaceTab(selected));
      render(EventSubscriptionsCard, { workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT });
      await tick();

      expect(backendRequest).toHaveBeenCalledWith('prMonitor.list', {
        workspaceId: CHIEF_WORKSPACE_ID,
      });
      expect(backendSubscribe).toHaveBeenCalledWith({
        eventTypes: ['prMonitor:*'],
        workspaceId: CHIEF_WORKSPACE_ID,
      });
      // A pending first read is not evidence of anything to show: the footer stays
      // hidden instead of flashing "Subscribed to events · Loading" and vanishing.
      expect(screen.queryByTestId('pr-monitors-snapshot-status')).toBeNull();
      expect(screen.getByTestId('subscription-utility-area').dataset.hasSubscriptions).toBe(
        'false',
      );
      resolveList({ monitors: [] });
      await waitFor(() => {
        expect(screen.queryByTestId('pr-monitors-snapshot-status')).toBeNull();
        expect(screen.getByTestId('subscription-utility-area').dataset.hasSubscriptions).toBe(
          'false',
        );
      });
      expect(appStore.state.tabState.currentTabId).toBe(selected);
    },
  );

  it('preserves real errors rather than treating a failed read as an empty snapshot', async () => {
    vi.mocked(backendRequest).mockRejectedValue(new Error('list unavailable'));
    // The service retries with backoff and reports only a run of failures.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      render(EventSubscriptionsCard, { workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT });
      await vi.advanceTimersByTimeAsync(10_000);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => {
      expect(screen.getByTestId('pr-monitors-snapshot-status').getAttribute('role')).toBe('alert');
      expect(screen.getByTestId('subscription-utility-area').dataset.hasSubscriptions).toBe('true');
    });
    expect(appStore.state.prMonitor.byWorkspaceId[CHIEF_WORKSPACE_ID].snapshotStatus).toBe(
      'failed',
    );
  });

  it('scopes active monitors to each Chief thread and releases the old workspace on view change', async () => {
    const secondAgent = 'chief-thread-two';
    vi.mocked(backendRequest).mockResolvedValue({ monitors: [monitor(), monitor(secondAgent)] });
    const view = render(EventSubscriptionsCard, {
      workspaceId: CHIEF_WORKSPACE_ID,
      agentId: AGENT,
    });
    await waitFor(() =>
      expect(screen.getByTestId('monitored-pr-summary').textContent).toContain(AGENT),
    );
    expect(screen.getAllByTestId('monitored-pr-chip')).toHaveLength(1);
    await view.rerender({ workspaceId: CHIEF_WORKSPACE_ID, agentId: secondAgent });
    await waitFor(() =>
      expect(screen.getByTestId('monitored-pr-summary').textContent).toContain(secondAgent),
    );
    expect(backendSubscribe).toHaveBeenCalledTimes(1);
    expect(backendUnsubscribe).not.toHaveBeenCalled();

    vi.mocked(backendRequest).mockResolvedValue({ monitors: [] });
    await view.rerender({ workspaceId: OTHER_WORKSPACE, agentId: AGENT });
    await waitFor(() => expect(screen.queryByTestId('monitored-pr-chip')).toBeNull());
    expect(backendUnsubscribe).toHaveBeenCalledWith(
      `pr-sub-${CHIEF_WORKSPACE_ID}`,
      CHIEF_WORKSPACE_ID,
    );
    expect(backendSubscribe).toHaveBeenLastCalledWith({
      eventTypes: ['prMonitor:*'],
      workspaceId: OTHER_WORKSPACE,
    });
    view.unmount();
    expect(backendUnsubscribe).toHaveBeenCalledWith(`pr-sub-${OTHER_WORKSPACE}`, OTHER_WORKSPACE);
  });

  it('keeps one live subscription while collapsed and shares it across mounted cards', async () => {
    const monitors = [monitor(), { ...monitor(), monitorId: 'monitor-second', prNumber: 43 }];
    vi.mocked(backendRequest).mockResolvedValue({ monitors });
    const first = render(EventSubscriptionsCard, {
      workspaceId: CHIEF_WORKSPACE_ID,
      agentId: AGENT,
    });
    await waitFor(() => expect(screen.getAllByTestId('monitored-pr-chip')).toHaveLength(2));
    const second = render(EventSubscriptionsCard, {
      workspaceId: CHIEF_WORKSPACE_ID,
      agentId: 'chief-thread-two',
    });
    await tick();
    expect(backendSubscribe).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByTestId('event-subscriptions-summary'));
    await waitFor(() => expect(screen.getAllByTestId('event-subscriptions-body')).toHaveLength(1));
    expect(backendUnsubscribe).not.toHaveBeenCalled();
    const notification = vi.mocked(onBackendNotification).mock.calls[0][0];
    for (const row of monitors)
      notification({
        method: 'events.event',
        params: {
          subscriptionId: `pr-sub-${CHIEF_WORKSPACE_ID}`,
          event: {
            type: 'prMonitor:cancelled',
            workspaceId: CHIEF_WORKSPACE_ID,
            data: { monitorId: row.monitorId },
          },
        },
      });
    await waitFor(() =>
      expect(appStore.state.prMonitor.byWorkspaceId[CHIEF_WORKSPACE_ID].monitors.ids).toEqual([]),
    );
    await waitFor(() => {
      expect(screen.queryByTestId('pr-monitors-snapshot-status')).toBeNull();
      expect(screen.queryByTestId('monitored-pr-chip')).toBeNull();
      expect(screen.queryByTestId('event-subscriptions-summary')).toBeNull();
    });
    expect(backendSubscribe).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(backendUnsubscribe).not.toHaveBeenCalled();
    second.unmount();
    expect(backendUnsubscribe).toHaveBeenCalledExactlyOnceWith(
      `pr-sub-${CHIEF_WORKSPACE_ID}`,
      CHIEF_WORKSPACE_ID,
    );
  });

  it.each([false, true])(
    'releases and reloads a Chief card with suppressTopGap=%s',
    async (suppressTopGap) => {
      vi.mocked(backendRequest).mockResolvedValue({ monitors: [monitor()] });
      const view = render(EventSubscriptionsCard, {
        workspaceId: CHIEF_WORKSPACE_ID,
        agentId: AGENT,
        isActive: true,
        suppressTopGap,
      });
      await waitFor(() => expect(screen.getByTestId('monitored-pr-chip')).toBeTruthy());
      // The initial seed and post-subscribe-ack reconciliation each read the snapshot.
      await waitFor(() => expect(backendRequest).toHaveBeenCalledTimes(2));
      await view.rerender({ suppressTopGap: !suppressTopGap });
      expect(backendRequest).toHaveBeenCalledTimes(2);
      expect(backendSubscribe).toHaveBeenCalledTimes(1);
      expect(backendUnsubscribe).not.toHaveBeenCalled();
      await view.rerender({ workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT, isActive: false });
      expect(backendUnsubscribe).toHaveBeenCalledExactlyOnceWith(
        `pr-sub-${CHIEF_WORKSPACE_ID}`,
        CHIEF_WORKSPACE_ID,
      );

      vi.mocked(backendRequest).mockClear().mockResolvedValue({ monitors: [] });
      await view.rerender({ workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT, isActive: true });
      await waitFor(() => expect(screen.queryByTestId('monitored-pr-chip')).toBeNull());
      expect(backendRequest).toHaveBeenLastCalledWith('prMonitor.list', {
        workspaceId: CHIEF_WORKSPACE_ID,
      });
      expect(backendSubscribe).toHaveBeenCalledTimes(2);
      expect(backendSubscribe).toHaveBeenLastCalledWith({
        eventTypes: ['prMonitor:*'],
        workspaceId: CHIEF_WORKSPACE_ID,
      });
      view.unmount();
      expect(backendUnsubscribe).toHaveBeenCalledTimes(2);
      expect(appStore.state.tabState.currentTabId).toBeNull();
    },
  );

  it('keeps the selected-tab lease but disposes a retained inactive card after switching away', async () => {
    appStore.dispatch(openWorkspaceTab(OTHER_WORKSPACE));
    const view = render(EventSubscriptionsCard, {
      workspaceId: OTHER_WORKSPACE,
      agentId: AGENT,
      isActive: true,
    });
    await waitFor(() => expect(backendSubscribe).toHaveBeenCalledTimes(1));
    await view.rerender({ workspaceId: OTHER_WORKSPACE, agentId: AGENT, isActive: false });
    expect(backendUnsubscribe).not.toHaveBeenCalled();

    appStore.dispatch(closeWorkspaceTab(OTHER_WORKSPACE));
    await waitFor(() =>
      expect(backendUnsubscribe).toHaveBeenCalledExactlyOnceWith(
        `pr-sub-${OTHER_WORKSPACE}`,
        OTHER_WORKSPACE,
      ),
    );
    view.unmount();
    expect(backendUnsubscribe).toHaveBeenCalledTimes(1);
  });

  it('renders a prMonitor.list row carrying pausedUntil as paused through the real saga', async () => {
    const paused: PrMonitorRow = {
      ...monitor(),
      lastPolledAt: new Date(Date.now() - 12 * 60_000).toISOString(),
      pausedUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
      lastError: 'forge rate limit hit; polling paused',
    };
    vi.mocked(backendRequest).mockResolvedValue({ monitors: [paused] });
    render(EventSubscriptionsCard, { workspaceId: CHIEF_WORKSPACE_ID, agentId: AGENT });
    const summary = await waitFor(() => screen.getByTestId('monitored-pr-summary'));
    expect(summary.closest('[data-monitor-state]')?.getAttribute('data-monitor-paused')).toBe(
      'true',
    );
    await fireEvent.click(summary);
    expect(screen.getByTestId('monitored-pr-readiness').textContent).toMatch(
      /^Monitoring paused until .* \(GitHub rate limit\); last checked 12 minutes ago\.$/,
    );
  });

  it('does not acquire subscriptions for isolated catalog previews', async () => {
    const view = render(EventSubscriptionsCard, {
      workspaceId: CHIEF_WORKSPACE_ID,
      agentId: AGENT,
      isolatedPreview: { count: 1 },
    });
    await tick();
    view.unmount();
    expect(backendRequest).not.toHaveBeenCalled();
    expect(backendSubscribe).not.toHaveBeenCalled();
    expect(backendUnsubscribe).not.toHaveBeenCalled();
  });
});
