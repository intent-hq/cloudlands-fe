import { all, call, put, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { createLogger } from '$lib/utils/client-logger';
import { isAgentDeletionPending } from '$features/agent/utils/pending-agent-deletions';
import type {
  CondensedGroupHeadersPage,
  CondensedGroupMessagesPage,
  CondensedTimelinePage,
} from '$shared/types/condensed-timeline';
import {
  condensedGroupHeadersFetchStarted,
  condensedGroupHeadersRequested,
  condensedGroupHeadersSettled,
  condensedGroupMessagesFetchStarted,
  condensedGroupMessagesRequested,
  condensedGroupMessagesSettled,
  condensedTimelineNewerFetchStarted,
  condensedTimelineNewerPageRequested,
  condensedTimelineNewerPageSettled,
  condensedTimelineOlderFetchStarted,
  condensedTimelineOlderPageRequested,
  condensedTimelineOlderPageSettled,
  condensedTimelineReturnToTailRequested,
  condensedTimelineSeekSettled,
  condensedTimelineSeekStarted,
} from '../condensed-timeline-slice';
import { selectCondensedTimelineAgentState } from '../condensed-timeline-selectors';
import { condensedRangeKey } from '../condensed-timeline-types';

const logger = createLogger('CondensedTimelineSaga');
const DEFAULT_TIMELINE_PAGE_LIMIT = 20;
const DEFAULT_GROUP_HEADERS_LIMIT = 50;

function* olderPageWorker(
  action: ReturnType<typeof condensedTimelineOlderPageRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const current = yield* selectCondensedTimelineAgentState.effect(agentId);
  if (
    !current.active ||
    !current.hasOlder ||
    !current.nextToken ||
    current.fetchingOlder ||
    current.fetchingNewer ||
    current.fetchingSeek
  ) {
    return;
  }
  const requestToken = current.nextToken;
  const requestEpoch = current.discardEpoch;
  yield* put(condensedTimelineOlderFetchStarted(agentId));
  try {
    const page: CondensedTimelinePage = yield* call(
      [appClient.agents, appClient.agents.getCondensedTimeline],
      agentId,
      { workspaceId, limit: DEFAULT_TIMELINE_PAGE_LIMIT, nextToken: requestToken },
    );
    if (yield* call(isAgentDeletionPending, agentId)) {
      yield* put(
        condensedTimelineOlderPageSettled(agentId, null, requestToken, requestEpoch, false),
      );
      return;
    }
    const blocked = page.nextToken !== null && page.nextToken === requestToken;
    yield* put(
      condensedTimelineOlderPageSettled(agentId, page, requestToken, requestEpoch, blocked),
    );
  } catch (error) {
    logger.error('Failed to fetch older condensed timeline page', error);
    yield* put(condensedTimelineOlderPageSettled(agentId, null, requestToken, requestEpoch, true));
  }
}

function* newerPageWorker(
  action: ReturnType<typeof condensedTimelineNewerPageRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const current = yield* selectCondensedTimelineAgentState.effect(agentId);
  if (
    !current.active ||
    !current.prevToken ||
    current.fetchingNewer ||
    current.fetchingOlder ||
    current.fetchingSeek
  ) {
    return;
  }
  const requestToken = current.prevToken;
  const requestEpoch = current.discardEpoch;
  yield* put(condensedTimelineNewerFetchStarted(agentId));
  try {
    const page: CondensedTimelinePage = yield* call(
      [appClient.agents, appClient.agents.getCondensedTimeline],
      agentId,
      {
        workspaceId,
        limit: DEFAULT_TIMELINE_PAGE_LIMIT,
        nextToken: requestToken,
        includeInProgress: true,
      },
    );
    if (yield* call(isAgentDeletionPending, agentId)) {
      yield* put(
        condensedTimelineNewerPageSettled(agentId, null, requestToken, requestEpoch, false),
      );
      return;
    }
    const blocked = page.prevToken !== null && page.prevToken === requestToken;
    yield* put(
      condensedTimelineNewerPageSettled(agentId, page, requestToken, requestEpoch, blocked),
    );
  } catch (error) {
    logger.error('Failed to fetch newer condensed timeline page', error);
    yield* put(condensedTimelineNewerPageSettled(agentId, null, requestToken, requestEpoch, true));
  }
}

function* returnToTailWorker(
  action: ReturnType<typeof condensedTimelineReturnToTailRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const current = yield* selectCondensedTimelineAgentState.effect(agentId);
  if (current.fetchingSeek && current.activeSeekId?.startsWith('tail:')) return;
  const requestEpoch = current.discardEpoch;
  const requestId = `tail:${crypto.randomUUID()}`;
  yield* put(condensedTimelineSeekStarted(agentId, requestId));
  try {
    const page: CondensedTimelinePage = yield* call(
      [appClient.agents, appClient.agents.getCondensedTimeline],
      agentId,
      { workspaceId, limit: DEFAULT_TIMELINE_PAGE_LIMIT, includeInProgress: true },
    );
    const latest = yield* selectCondensedTimelineAgentState.effect(agentId);
    if (latest.activeSeekId !== requestId) return;
    if (yield* call(isAgentDeletionPending, agentId)) {
      yield* put(condensedTimelineSeekSettled(agentId, null, requestEpoch, requestId));
      return;
    }
    yield* put(condensedTimelineSeekSettled(agentId, page, requestEpoch, requestId));
  } catch (error) {
    logger.error('Failed to return condensed timeline to live tail', error);
    yield* put(condensedTimelineSeekSettled(agentId, null, requestEpoch, requestId));
  }
}

function* groupHeadersWorker(
  action: ReturnType<typeof condensedGroupHeadersRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId, startSeq, endSeq, options] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const rangeKey = condensedRangeKey(startSeq, endSeq);
  const current = yield* selectCondensedTimelineAgentState.effect(agentId);
  const requestEpoch = current.discardEpoch;
  const prior = current.groupsByKey[rangeKey];
  const includeBookkeeping = options?.includeBookkeeping ?? prior?.includeBookkeeping ?? false;
  const loadMore = options?.loadMore === true;
  if (prior?.status === 'loading') return;
  const reset =
    !loadMore &&
    (options?.aroundMessageId !== undefined ||
      prior === undefined ||
      prior.includeBookkeeping !== includeBookkeeping);
  if (!reset && !loadMore && prior?.status === 'loaded') return;
  if (loadMore && !prior?.nextToken) return;

  yield* put(condensedGroupHeadersFetchStarted(agentId, rangeKey, includeBookkeeping, reset));
  try {
    const page: CondensedGroupHeadersPage = yield* call(
      [appClient.agents, appClient.agents.getCondensedGroupHeaders],
      agentId,
      startSeq,
      endSeq,
      {
        workspaceId,
        limit: DEFAULT_GROUP_HEADERS_LIMIT,
        ...(loadMore && prior?.nextToken ? { nextToken: prior.nextToken } : {}),
        ...(!loadMore && options?.aroundMessageId !== undefined
          ? { aroundMessageId: options.aroundMessageId }
          : {}),
        ...(includeBookkeeping ? { includeBookkeeping: true } : {}),
      },
    );
    if (yield* call(isAgentDeletionPending, agentId)) {
      yield* put(
        condensedGroupHeadersSettled(
          agentId,
          rangeKey,
          null,
          loadMore,
          includeBookkeeping,
          undefined,
          requestEpoch,
        ),
      );
      return;
    }
    yield* put(
      condensedGroupHeadersSettled(
        agentId,
        rangeKey,
        page,
        loadMore,
        includeBookkeeping,
        undefined,
        requestEpoch,
      ),
    );
  } catch (error) {
    logger.error('Failed to fetch condensed group headers', error);
    yield* put(
      condensedGroupHeadersSettled(
        agentId,
        rangeKey,
        null,
        loadMore,
        includeBookkeeping,
        error instanceof Error ? error.message : String(error),
        requestEpoch,
      ),
    );
  }
}

function* groupMessagesWorker(
  action: ReturnType<typeof condensedGroupMessagesRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId, startSeq, endSeq, options] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const rangeKey = condensedRangeKey(startSeq, endSeq);
  const current = yield* selectCondensedTimelineAgentState.effect(agentId);
  const requestEpoch = current.discardEpoch;
  const prior = current.messagesByRangeKey[rangeKey];
  const loadMore = options?.loadMore === true;
  if (prior?.status === 'loading') return;
  if (!loadMore && prior?.status === 'loaded') return;
  if (loadMore && !prior?.nextToken) return;

  yield* put(condensedGroupMessagesFetchStarted(agentId, rangeKey, !loadMore));
  try {
    const page: CondensedGroupMessagesPage = yield* call(
      [appClient.agents, appClient.agents.getCondensedGroupMessages],
      agentId,
      startSeq,
      endSeq,
      {
        workspaceId,
        ...(loadMore && prior?.nextToken ? { nextToken: prior.nextToken } : {}),
      },
    );
    if (yield* call(isAgentDeletionPending, agentId)) {
      yield* put(
        condensedGroupMessagesSettled(agentId, rangeKey, null, loadMore, undefined, requestEpoch),
      );
      return;
    }
    yield* put(
      condensedGroupMessagesSettled(agentId, rangeKey, page, loadMore, undefined, requestEpoch),
    );
  } catch (error) {
    logger.error('Failed to fetch condensed group messages', error);
    yield* put(
      condensedGroupMessagesSettled(
        agentId,
        rangeKey,
        null,
        loadMore,
        error instanceof Error ? error.message : String(error),
        requestEpoch,
      ),
    );
  }
}

export function* condensedTimelineSaga(): SagaGenerator<void> {
  yield* all([
    takeEvery(condensedTimelineOlderPageRequested, olderPageWorker),
    takeEvery(condensedTimelineNewerPageRequested, newerPageWorker),
    takeEvery(condensedTimelineReturnToTailRequested, returnToTailWorker),
    takeEvery(condensedGroupHeadersRequested, groupHeadersWorker),
    takeEvery(condensedGroupMessagesRequested, groupMessagesWorker),
  ]);
}
