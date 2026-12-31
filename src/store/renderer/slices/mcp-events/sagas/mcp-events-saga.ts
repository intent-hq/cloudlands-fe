import { END, buffers, channel as createChannel, type Channel } from 'redux-saga';
import { call, delay, put, take, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import { takeLatestFromSelector, type SelectorChannelPayload } from '@themislib/themis/saga';

import {
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
  type BackendNotification,
} from '$lib/client/live/backend-transport';
import { createLogger } from '$lib/utils/client-logger';
import {
  cancelMcpEventSubscription,
  foldMcpElicitationRequested,
  foldMcpElicitationResolved,
  foldMcpEventSubscriptionChanged,
  listMcpElicitations,
  listMcpEventSubscriptions,
  respondToMcpElicitation,
  type McpElicitationRequest,
  type McpElicitationRequestedData,
  type McpElicitationResolvedData,
  type McpEventChangedData,
  type McpEventSubscription,
} from '$features/mcp-events/mcp-events-service';
import {
  cancelMcpEventSubscriptionRequested,
  mcpEventsMarkedStale,
  mcpEventsRefetchRequested,
  mcpEventsSnapshotFailed,
  mcpEventsSubscribeRequested,
  mcpEventsUnsubscribeRequested,
  mcpEventsUpdated,
  respondMcpElicitationFailed,
  respondMcpElicitationRequested,
} from '../mcp-events-slice';
import { takeSingleFlightInContext } from '../../../utils/context-saga-effects';
import { selectCurrentWorkspaceTabId } from '../../tab-state/tab-state-selectors';
import {
  selectMcpEventSubscriptions,
  selectWorkspaceMcpElicitations,
} from '../mcp-events-selectors';

const logger = createLogger('McpEventsSaga');

const SUBSCRIBED_EVENT_TYPES = [
  'mcp.events:subscription-changed',
  'mcp.elicitation:requested',
  'mcp.elicitation:resolved',
];

type TransportMessage =
  { kind: 'notification'; notification: BackendNotification } | { kind: 'reconnected' };

type RefetchMessage =
  | { kind: 'refetch'; action: ReturnType<typeof mcpEventsRefetchRequested> }
  | { kind: 'cancel'; workspaceId: string };

interface McpEventNotification {
  subscriptionId?: string;
  event?: { type?: string; workspaceId?: string; data?: unknown };
}

interface SubscriptionLease {
  subscriptionId?: string;
  cancelled: boolean;
}

interface BufferedLiveEvent {
  type: string;
  data: unknown;
}

interface ActiveWorkspace {
  count: number;
  generation: number;
  lease?: SubscriptionLease;
  subscriptions: McpEventSubscription[];
  elicitations: McpElicitationRequest[];
  refetchInFlight: boolean;
  pendingEvents: BufferedLiveEvent[];
}

function applyLiveEvent(
  target: { subscriptions: McpEventSubscription[]; elicitations: McpElicitationRequest[] },
  eventType: string,
  data: unknown,
): void {
  if (eventType === 'mcp.events:subscription-changed') {
    target.subscriptions = foldMcpEventSubscriptionChanged(
      target.subscriptions,
      (data ?? {}) as McpEventChangedData,
    );
  } else if (eventType === 'mcp.elicitation:requested') {
    target.elicitations = foldMcpElicitationRequested(
      target.elicitations,
      (data ?? {}) as McpElicitationRequestedData,
    );
  } else if (eventType === 'mcp.elicitation:resolved') {
    target.elicitations = foldMcpElicitationResolved(
      target.elicitations,
      (data ?? {}) as McpElicitationResolvedData,
    );
  }
}

interface TransportRuntime {
  unsubscribe?: () => void;
}

function openTransport(
  runtime: TransportRuntime,
  events: Channel<TransportMessage>,
  active: Map<string, ActiveWorkspace>,
): void {
  if (runtime.unsubscribe) return;
  const offNotification = onBackendNotification((notification) => {
    events.put({ kind: 'notification', notification });
  });
  const offReconnect = onBackendReconnected(() => {
    for (const entry of active.values()) {
      entry.generation += 1;
      if (entry.lease) {
        entry.lease.cancelled = true;
        entry.lease.subscriptionId = undefined;
      }
    }
    events.put({ kind: 'reconnected' });
  });
  runtime.unsubscribe = () => {
    offNotification();
    offReconnect();
    runtime.unsubscribe = undefined;
  };
}

function closeTransport(runtime: TransportRuntime): void {
  runtime.unsubscribe?.();
}

async function releaseSubscription(workspaceId: string, subscriptionId: string): Promise<void> {
  try {
    await backendUnsubscribe(subscriptionId, workspaceId);
  } catch (error) {
    logger.warn('events.unsubscribe (mcp.events/elicitation) failed', { workspaceId, error });
  }
}

async function subscribeWorkspace(workspaceId: string, lease: SubscriptionLease): Promise<boolean> {
  let subscriptionId: string | undefined;
  try {
    const result = await backendSubscribe<{ subscriptionId?: string }>({
      eventTypes: SUBSCRIBED_EVENT_TYPES,
      workspaceId,
    });
    subscriptionId =
      typeof result?.subscriptionId === 'string' && result.subscriptionId.length > 0
        ? result.subscriptionId
        : undefined;
  } catch (error) {
    if (!lease.cancelled) {
      logger.warn('events.subscribe (mcp.events/elicitation) failed', { workspaceId, error });
    }
    return !lease.cancelled;
  }

  if (lease.cancelled) {
    if (subscriptionId) await releaseSubscription(workspaceId, subscriptionId);
    return false;
  }
  lease.subscriptionId = subscriptionId;
  return true;
}

async function unsubscribeWorkspace(workspaceId: string, lease: SubscriptionLease): Promise<void> {
  lease.cancelled = true;
  const subscriptionId = lease.subscriptionId;
  lease.subscriptionId = undefined;
  if (subscriptionId) await releaseSubscription(workspaceId, subscriptionId);
}

function* subscribeActiveWorkspace(
  active: Map<string, ActiveWorkspace>,
  workspaceId: string,
  entry: ActiveWorkspace,
): SagaGenerator<void> {
  const generation = ++entry.generation;
  const lease: SubscriptionLease = { cancelled: false };
  entry.lease = lease;
  yield* put(mcpEventsRefetchRequested(workspaceId));
  if (yield* call(subscribeWorkspace, workspaceId, lease)) {
    if (
      active.get(workspaceId) === entry &&
      entry.generation === generation &&
      entry.lease === lease
    ) {
      yield* put(mcpEventsRefetchRequested(workspaceId));
    }
  }
}

async function fetchWorkspaceSnapshot(
  workspaceId: string,
): Promise<{ subscriptions: McpEventSubscription[]; elicitations: McpElicitationRequest[] }> {
  const [subscriptions, elicitations] = await Promise.all([
    listMcpEventSubscriptions(workspaceId),
    listMcpElicitations(workspaceId),
  ]);
  return { subscriptions, elicitations };
}

function* refetchWorkspace(
  active: Map<string, ActiveWorkspace>,
  message: RefetchMessage,
): SagaGenerator<void> {
  if (message.kind !== 'refetch') return;
  const [workspaceId] = message.action.payload;
  const entry = active.get(workspaceId);
  if (!entry) return;
  const generation = entry.generation;
  entry.pendingEvents = [];
  entry.refetchInFlight = true;
  try {
    const snapshot = yield* call(fetchWorkspaceSnapshot, workspaceId);
    if (active.get(workspaceId) === entry && entry.generation === generation) {
      const merged = {
        subscriptions: snapshot.subscriptions,
        elicitations: snapshot.elicitations,
      };
      for (const buffered of entry.pendingEvents) {
        applyLiveEvent(merged, buffered.type, buffered.data);
      }
      entry.subscriptions = merged.subscriptions;
      entry.elicitations = merged.elicitations;
      yield* put(mcpEventsUpdated(workspaceId, entry.subscriptions, entry.elicitations));
    }
  } catch (error) {
    logger.warn('mcp.events/elicitation list failed', { workspaceId, error });
    if (active.get(workspaceId) === entry && entry.generation === generation) {
      yield* put(mcpEventsUpdated(workspaceId, entry.subscriptions, entry.elicitations, true));
      yield* put(mcpEventsSnapshotFailed(workspaceId));
    }
  } finally {
    if (entry.generation === generation) {
      entry.refetchInFlight = false;
      entry.pendingEvents = [];
    }
  }
}

function refetchContext(message: RefetchMessage) {
  return message.kind === 'cancel'
    ? ({ context: message.workspaceId, cancel: true } as const)
    : message.action.payload[0];
}

function* queueRefetch(
  refetchEvents: Channel<RefetchMessage>,
  action: ReturnType<typeof mcpEventsRefetchRequested>,
): SagaGenerator<void> {
  yield* put(refetchEvents, { kind: 'refetch', action });
}

function* closeWorkspace(
  active: Map<string, ActiveWorkspace>,
  transport: TransportRuntime,
  refetchEvents: Channel<RefetchMessage>,
  workspaceId: string,
): SagaGenerator<void> {
  const entry = active.get(workspaceId);
  if (!entry) return;
  active.delete(workspaceId);
  entry.generation += 1;
  if (entry.lease) entry.lease.cancelled = true;
  yield* put(refetchEvents, { kind: 'cancel', workspaceId });
  yield* put(mcpEventsMarkedStale(workspaceId));
  if (active.size === 0) yield* call(closeTransport, transport);
  if (entry.lease) yield* call(unsubscribeWorkspace, workspaceId, entry.lease);
}

function* handleSubscribe(
  active: Map<string, ActiveWorkspace>,
  transport: TransportRuntime,
  events: Channel<TransportMessage>,
  action: ReturnType<typeof mcpEventsSubscribeRequested>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  const current = active.get(workspaceId);
  if (current) {
    current.count += 1;
    return;
  }
  yield* call(openTransport, transport, events, active);
  const retainedSubs = yield* selectMcpEventSubscriptions.effect(workspaceId);
  const retainedElicitations = yield* selectWorkspaceMcpElicitations.effect(workspaceId);
  const entry: ActiveWorkspace = {
    count: 1,
    generation: 0,
    subscriptions: retainedSubs,
    elicitations: retainedElicitations,
    refetchInFlight: false,
    pendingEvents: [],
  };
  active.set(workspaceId, entry);
  yield* call(subscribeActiveWorkspace, active, workspaceId, entry);
}

function* handleUnsubscribe(
  active: Map<string, ActiveWorkspace>,
  transport: TransportRuntime,
  refetchEvents: Channel<RefetchMessage>,
  action: ReturnType<typeof mcpEventsUnsubscribeRequested>,
): SagaGenerator<void> {
  const [workspaceId, holdMs] = action.payload;
  if (holdMs) yield* delay(holdMs);
  const entry = active.get(workspaceId);
  if (entry && --entry.count <= 0) {
    yield* closeWorkspace(active, transport, refetchEvents, workspaceId);
  }
}

function* handleNotification(
  active: Map<string, ActiveWorkspace>,
  notification: BackendNotification,
): SagaGenerator<void> {
  if (notification.method !== 'events.event') return;
  const params = notification.params as McpEventNotification | undefined;
  const event = params?.event;
  if (!event?.type || !event.workspaceId) return;
  if (!SUBSCRIBED_EVENT_TYPES.includes(event.type)) return;
  const entry = active.get(event.workspaceId);
  if (!entry) return;
  const subscriptionId = entry.lease?.subscriptionId;
  if (subscriptionId && params?.subscriptionId && params.subscriptionId !== subscriptionId) return;

  applyLiveEvent(entry, event.type, event.data);
  if (entry.refetchInFlight) {
    entry.pendingEvents.push({ type: event.type, data: event.data });
  }
  yield* put(mcpEventsUpdated(event.workspaceId, entry.subscriptions, entry.elicitations, true));
}

function* cancelSubscriptionWorker(
  action: ReturnType<typeof cancelMcpEventSubscriptionRequested>,
): SagaGenerator<void> {
  const [workspaceId, subscriptionId] = action.payload;
  try {
    yield* call(cancelMcpEventSubscription, workspaceId, subscriptionId);
  } catch (error) {
    logger.error('mcp.events.cancel failed', { workspaceId, subscriptionId, error });
  }
}

function* respondElicitationWorker(
  action: ReturnType<typeof respondMcpElicitationRequested>,
): SagaGenerator<void> {
  const [workspaceId, requestId, elicitationAction, content] = action.payload;
  try {
    yield* call(respondToMcpElicitation, workspaceId, requestId, elicitationAction, content);
  } catch (error) {
    logger.error('mcp.elicitation.respond failed', { workspaceId, requestId, error });
    const message = error instanceof Error && error.message ? error.message : undefined;
    yield* put(respondMcpElicitationFailed(workspaceId, requestId, message));
  }
}

const SUBSCRIPTION_RECONCILIATION_DELAY_MS = 100;

function* watchActiveWorkspaceLease(): SagaGenerator<void> {
  let leasedWorkspaceId: string | null = null;
  let lastChangeAt = 0;
  yield* takeLatestFromSelector(
    selectCurrentWorkspaceTabId,
    function* ({ payload }: SelectorChannelPayload<string | null>): SagaGenerator<void> {
      if (payload === leasedWorkspaceId) return;
      const sinceLastChange = Date.now() - lastChangeAt;
      lastChangeAt = Date.now();
      if (sinceLastChange < SUBSCRIPTION_RECONCILIATION_DELAY_MS) {
        yield* delay(SUBSCRIPTION_RECONCILIATION_DELAY_MS);
      }
      const previous = leasedWorkspaceId;
      leasedWorkspaceId = payload;
      if (payload) yield* put(mcpEventsSubscribeRequested(payload));
      if (previous) yield* put(mcpEventsUnsubscribeRequested(previous));
    },
  );
}

export function* mcpEventsSaga(): SagaGenerator<void> {
  const active = new Map<string, ActiveWorkspace>();
  const transport: TransportRuntime = {};
  const transportEvents = createChannel(buffers.expanding<TransportMessage>());
  const refetchEvents = createChannel(buffers.expanding<RefetchMessage>());
  yield* takeEvery(
    mcpEventsSubscribeRequested,
    handleSubscribe,
    active,
    transport,
    transportEvents,
  );
  yield* takeEvery(
    mcpEventsUnsubscribeRequested,
    handleUnsubscribe,
    active,
    transport,
    refetchEvents,
  );
  yield* takeEvery(mcpEventsRefetchRequested, queueRefetch, refetchEvents);
  yield* takeSingleFlightInContext(refetchEvents, refetchContext, refetchWorkspace, active);
  yield* takeEvery(cancelMcpEventSubscriptionRequested, cancelSubscriptionWorker);
  yield* takeEvery(respondMcpElicitationRequested, respondElicitationWorker);
  yield* watchActiveWorkspaceLease();
  try {
    while (true) {
      const message: TransportMessage = yield* take(transportEvents);
      if (message === (END as unknown as TransportMessage)) return;
      if (message.kind === 'reconnected') {
        for (const [workspaceId, entry] of active) {
          yield* call(subscribeActiveWorkspace, active, workspaceId, entry);
        }
      } else {
        yield* handleNotification(active, message.notification);
      }
    }
  } finally {
    transportEvents.close();
    for (const workspaceId of [...active.keys()]) {
      yield* closeWorkspace(active, transport, refetchEvents, workspaceId);
    }
    refetchEvents.close();
    closeTransport(transport);
    active.clear();
  }
}
