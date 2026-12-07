/**
 * Resume cost flows (PROTOCOL `methods/agents.md` "Resume cost"): the
 * hand-off (`agent.handOff`, then open the successor's tab), the hand-off
 * kickoff built from stored data, and the HUD dock's resume prompt answers.
 */
import { call, put, takeEvery, takeLatest, type SagaGenerator } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import {
  toImageReferenceBlocks,
  type WireImageBlock,
} from '$lib/components/chat/input/image-attachment-placement';
import type { UserMessageIndexItem } from '$lib/client/app-client';
import { isUserAuthoredMetadata } from '$lib/utils/message-authorship';
import type { AgentSession } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { sendDockConversationRequested } from '$store/renderer/slices/dock-conversation/dock-conversation-slice';
import {
  agentCompactRequested,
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
/** Pages walked back before giving up on the start of the history. */
const USER_MESSAGE_MAX_PAGES = 40;
/** The newest page feeds the later messages, which the kickoff trims to 500 chars. */
const NEWEST_PREVIEW_CHARS = 500;
/** The walk back only needs ids and authorship. */
const WALK_PREVIEW_CHARS = 1;
/** The earliest message is quoted at up to 2,000 chars. */
const EARLIEST_PREVIEW_CHARS = 2_000;
/** Reads of the earliest page when its full-length previews hit the byte budget. */
const EARLIEST_MAX_READS = 5;

interface UserMessageHistory {
  /** The earliest user message read, then the latest later ones (newest page). */
  messages: string[];
  /** The walk reached the start, so the earliest message is the original request. */
  complete: boolean;
  /** User messages after the earliest one, across every page walked. */
  laterTotal: number;
}

interface WalkedPage {
  /** The cursor this page was read with (`undefined` for the newest page). */
  token?: string;
  items: UserMessageIndexItem[];
}

function* listUserMessagePage(
  workspaceId: string,
  agentId: string,
  previewChars: number,
  limit: number,
  nextToken?: string,
) {
  return yield* call(
    [appClient.agents, appClient.agents.listUserMessages],
    agentId,
    previewChars,
    workspaceId,
    nextToken === undefined ? { limit } : { limit, nextToken },
  );
}

const authored = (items: UserMessageIndexItem[]) =>
  items.filter((item) => isUserAuthoredMetadata(item.metadata));

/** Read one row of a walked page again at full preview length. */
function* readFullPreview(
  workspaceId: string,
  agentId: string,
  page: WalkedPage,
  id: string,
): SagaGenerator<string | null> {
  // The same cursor and limit return the same rows; a byte cut keeps the
  // newest of them, so follow the cursor to the older rest.
  let token = page.token;
  for (let read = 0; read < EARLIEST_MAX_READS; read++) {
    const result = yield* call(
      listUserMessagePage,
      workspaceId,
      agentId,
      EARLIEST_PREVIEW_CHARS,
      page.items.length,
      token,
    );
    if (!result.ok) return null;
    const row = result.items.find((item) => item.id === id);
    if (row) return row.preview;
    if (typeof result.nextToken !== 'string' || result.nextToken === token) return null;
    token = result.nextToken;
  }
  return null;
}

/**
 * The old agent's user-typed messages for the kickoff; automated wakes and
 * agent messages are left out. Pages come newest first: the newest one is
 * read at the later-message length, the walk back with minimal previews,
 * and only the earliest message again at full length.
 */
function* readUserMessages(
  workspaceId: string,
  agentId: string,
): SagaGenerator<UserMessageHistory> {
  const newest = yield* call(
    listUserMessagePage,
    workspaceId,
    agentId,
    NEWEST_PREVIEW_CHARS,
    USER_MESSAGE_PAGE_LIMIT,
  );
  if (!newest.ok) return { messages: [], complete: false, laterTotal: 0 };
  const pages: WalkedPage[] = [{ items: newest.items }];
  let token = newest.nextToken;
  // An absent cursor is a daemon that served everything at once.
  let complete = typeof token !== 'string';
  while (typeof token === 'string' && pages.length < USER_MESSAGE_MAX_PAGES) {
    const page = yield* call(
      listUserMessagePage,
      workspaceId,
      agentId,
      WALK_PREVIEW_CHARS,
      USER_MESSAGE_PAGE_LIMIT,
      token,
    );
    if (!page.ok) break;
    pages.push({ token, items: page.items });
    if (typeof page.nextToken !== 'string' || page.nextToken === token) {
      complete = true;
      break;
    }
    token = page.nextToken;
  }

  const earliestPage = [...pages].reverse().find((page) => authored(page.items).length > 0);
  if (!earliestPage) return { messages: [], complete, laterTotal: 0 };
  const earliestRow = authored(earliestPage.items)[0];
  const earliest =
    (yield* call(readFullPreview, workspaceId, agentId, earliestPage, earliestRow.id)) ??
    // Only the newest page has a usable preview without the full read.
    (earliestPage === pages[0] ? earliestRow.preview : null);
  const later = authored(newest.items)
    .filter((item) => item.id !== earliestRow.id)
    .map((item) => item.preview);
  const laterTotal = pages.reduce((sum, page) => sum + authored(page.items).length, 0) - 1;
  return earliest === null
    ? { messages: later, complete: false, laterTotal }
    : { messages: [earliest, ...later], complete, laterTotal };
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
  let history: UserMessageHistory = { messages: [], complete: false, laterTotal: 0 };
  try {
    history = yield* call(readUserMessages, workspaceId, agentId);
  } catch {
    // The kickoff still points at the old conversation.
  }
  const names = yield* selectResumeCostStoredSessions.effect();
  const taskNoteId = session?.metadata?.taskNoteId ?? session?.agentMetadata?.taskNoteId;
  const kickoff = buildHandOffKickoff({
    agentId,
    agentName: session?.name || agentId,
    userMessages: history.messages,
    historyComplete: history.complete,
    laterTotal: history.laterTotal,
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
  const [draftRequest, open] = action.payload;
  let request = draftRequest;
  // Inline images go as attachment references, as on an ordinary send; a
  // placement failure stops the hand-off before anything is created.
  if (request.imageBlocks?.some((block) => !block.attachmentId)) {
    try {
      request = {
        ...request,
        imageBlocks: yield* call(
          toImageReferenceBlocks,
          request.workspaceId,
          request.imageBlocks as WireImageBlock[],
        ),
      };
    } catch (error) {
      yield* put(
        action.success({
          ok: false,
          error: error instanceof Error ? error.message : m.resumeCost_handOff_failed_error(),
        }),
      );
      return;
    }
  }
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
    if (notice) yield* call(showResumeCostWarning, notice);
  }
  yield* put(action.success(outcome));
}

async function showResumeCostWarning(message: string): Promise<void> {
  const { notify } = await import('$lib/components/patterns/notify');
  notify.warning(message);
}

function* compactAgent(action: ReturnType<typeof agentCompactRequested>): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  let outcome: Awaited<ReturnType<typeof appClient.agents.compact>>;
  try {
    outcome = yield* call([appClient.agents, appClient.agents.compact], agentId, workspaceId);
  } catch {
    outcome = { ok: false, error: m.resumeCost_compact_failed_error() };
  }
  if (!outcome.ok) {
    yield* call(showResumeCostWarning, outcome.error || m.resumeCost_compact_failed_error());
  }
  yield* put(action.success(outcome));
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
  yield* takeEvery(agentCompactRequested, compactAgent);
  yield* takeEvery(dockResumePromptResolved, resolveDockPrompt);
}
