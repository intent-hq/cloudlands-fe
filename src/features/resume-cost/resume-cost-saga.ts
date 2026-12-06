/**
 * Resume cost flows (PROTOCOL `methods/agents.md` "Resume cost"): the
 * hand-off (`agent.handOff`, then open the successor's tab), the hand-off
 * kickoff built from stored data, and the HUD dock's resume prompt answers.
 */
import { call, put, takeEvery, takeLatest, type SagaGenerator } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import type { UserMessageIndexItem } from '$lib/client/app-client';
import { isUserAuthoredMetadata } from '$lib/utils/message-authorship';
import type { AgentSession } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import {
  closeDockConversationRequested,
  selectDockConversationAgentRequested,
  sendDockConversationRequested,
} from '$store/renderer/slices/dock-conversation/dock-conversation-slice';
import {
  agentHandOffRequested,
  dockResumePromptClosed,
  dockResumePromptResolved,
  handOffKickoffRequested,
} from './resume-cost-slice';
import {
  selectDockResumePrompt,
  selectResumeCostStoredSession,
  selectResumeCostStoredSessions,
} from './resume-cost-selectors';
import { buildHandOffKickoff, handOffNotice } from './utils/hand-off';

/** Rows per `agent.listUserMessages` page (the daemon maximum). */
const USER_MESSAGE_PAGE_LIMIT = 500;
/** Pages read before giving up on the oldest rows (the first request is then unknown). */
const USER_MESSAGE_MAX_PAGES = 10;
/** Preview length per row: enough for the original request. */
const USER_MESSAGE_PREVIEW_CHARS = 2_000;

/** User-typed messages, oldest first; automated wakes and agent messages are left out. */
function* readUserMessages(workspaceId: string, agentId: string): SagaGenerator<string[]> {
  const pages: UserMessageIndexItem[][] = [];
  let nextToken: string | undefined;
  for (let page = 0; page < USER_MESSAGE_MAX_PAGES; page++) {
    const result = yield* call(
      [appClient.agents, appClient.agents.listUserMessages],
      agentId,
      USER_MESSAGE_PREVIEW_CHARS,
      workspaceId,
      nextToken === undefined
        ? { limit: USER_MESSAGE_PAGE_LIMIT }
        : { limit: USER_MESSAGE_PAGE_LIMIT, nextToken },
    );
    if (!result.ok) break;
    pages.unshift(result.items);
    if (typeof result.nextToken !== 'string' || result.nextToken === nextToken) break;
    nextToken = result.nextToken;
  }
  return pages
    .flat()
    .filter((item) => isUserAuthoredMetadata(item.metadata))
    .map((item) => item.preview);
}

function* buildKickoff(action: ReturnType<typeof handOffKickoffRequested>): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  const stored = (yield* selectResumeCostStoredSession.effect(agentId)) as AgentSession | undefined;
  let session: AgentSession | null | undefined = stored;
  try {
    session =
      (yield* call([appClient.agents, appClient.agents.get], agentId, workspaceId)) ?? stored;
  } catch {
    session = stored;
  }
  let userMessages: string[] = [];
  try {
    userMessages = yield* call(readUserMessages, workspaceId, agentId);
  } catch {
    userMessages = [];
  }
  const names = yield* selectResumeCostStoredSessions.effect();
  const taskNoteId = session?.metadata?.taskNoteId ?? session?.agentMetadata?.taskNoteId;
  const kickoff = buildHandOffKickoff({
    agentId,
    agentName: session?.name || agentId,
    userMessages,
    lastResponse: session?.lastAgentResponse,
    taskNoteId: typeof taskNoteId === 'string' ? taskNoteId : null,
    prMonitors: session?.waitingOnPrMonitors,
    watchedAgents: (session?.waitingForAgentIds ?? []).map((id) => ({
      id,
      name: names[id]?.name,
    })),
    hooks: session?.waitingOnHooks,
  });
  yield* put(action.success(kickoff));
}

function* handOff(action: ReturnType<typeof agentHandOffRequested>): SagaGenerator<void> {
  const [request, open] = action.payload;
  let outcome: Awaited<ReturnType<typeof appClient.agents.handOff>>;
  try {
    outcome = yield* call([appClient.agents, appClient.agents.handOff], request);
  } catch {
    outcome = { ok: false, error: m.resumeCost_handOff_failed_error() };
  }
  if (outcome.ok) {
    yield* put(
      openAgentTabRequested(request.workspaceId, {
        agentId: outcome.result.agentId,
        ...(open?.sourcePanelId ? { sourcePanelId: open.sourcePanelId } : {}),
      }),
    );
    // Both agents stay usable after a partial hand-off; say which step did not happen.
    const notice = handOffNotice(outcome.result);
    if (notice) yield* call(showHandOffNotice, notice);
  }
  yield* put(action.success(outcome));
}

async function showHandOffNotice(message: string): Promise<void> {
  const { notify } = await import('$lib/components/patterns/notify');
  notify.warning(message);
}

/** Resend the held dock prompt with the user's choice; Cancel keeps the draft untouched. */
function* resolveDockPrompt(
  action: ReturnType<typeof dockResumePromptResolved>,
): SagaGenerator<void> {
  const [choice] = action.payload;
  const held = yield* selectDockResumePrompt.effect();
  yield* put(dockResumePromptClosed());
  if (!held || choice === 'cancel') return;
  yield* put(sendDockConversationRequested({ ...held.prompt, resumeChoice: choice }));
}

export function* resumeCostSaga(): SagaGenerator<void> {
  yield* takeLatest(handOffKickoffRequested, buildKickoff);
  yield* takeEvery(agentHandOffRequested, handOff);
  yield* takeEvery(dockResumePromptResolved, resolveDockPrompt);
  // A held dock send belongs to its pair: leaving the pair drops it (the draft stays).
  yield* takeEvery(
    [selectDockConversationAgentRequested, closeDockConversationRequested],
    function* () {
      if (yield* selectDockResumePrompt.effect()) yield* put(dockResumePromptClosed());
    },
  );
}
