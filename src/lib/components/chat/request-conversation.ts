import type { AgentMessage } from '$shared/types';
import { isAutomaticMessage } from './event-wake-summary';

/** Rendering inputs, not a daemon wire schema or a classifier for message prose. */
export type RequestStatus = 'in-progress' | 'waiting-on-you' | 'done';

interface RequestPresentation {
  id: string;
  prompt: AgentMessage;
  status: RequestStatus;
  statusDetail?: string;
  unreadUpdates?: number;
}

interface RequestReplyPresentation {
  kind: 'reply';
  id: string;
  requestId: string;
  messages: readonly AgentMessage[];
  isStreaming?: boolean;
}

interface RequestChoice {
  id: string;
  label: string;
}

interface WakeSource {
  kind: 'wake';
  id: string;
  requestId: string;
  message: AgentMessage;
  source: string;
  timestamp: string;
  summary: string;
}

export type RequestWakePresentation = WakeSource &
  (
    | { state: 'status' }
    | { state: 'absorbed'; replyId: string }
    | {
        state: 'needs-input';
        replyMessages: readonly AgentMessage[];
        choices: readonly RequestChoice[];
      }
    | { state: 'resolves'; replyMessages: readonly AgentMessage[] }
  );

type RequestConversationItem = RequestReplyPresentation | RequestWakePresentation;

interface RequestWatchPresentation {
  id: string;
  requestId: string;
  kind: 'timer' | 'hook' | 'subscription';
  label: string;
  detail?: string;
  state: 'pending' | 'fired' | 'cancelled';
}

export interface RequestConversationPresentation {
  activeRequestId: string;
  requests: readonly RequestPresentation[];
  /** Arrival order; every item names its owning human request explicitly. */
  items: readonly RequestConversationItem[];
  watching?: readonly RequestWatchPresentation[];
}

export interface RequestChoiceSelection {
  requestId: string;
  wakeId: string;
  choiceId: string;
}

type RequestConversationRow =
  | RequestReplyPresentation
  | {
      kind: 'background';
      id: string;
      wakes: Array<Extract<RequestWakePresentation, { state: 'status' }>>;
      latestStatus: string;
    }
  | {
      kind: 'breakout';
      id: string;
      wake: Extract<RequestWakePresentation, { state: 'needs-input' | 'resolves' }>;
    };

export interface PresentedRequest extends RequestPresentation {
  rows: RequestConversationRow[];
  workWakesByReply: Map<string, Array<Extract<RequestWakePresentation, { state: 'absorbed' }>>>;
}

/** First-match placement from the spec; origin and importance are always supplied. */
export function projectRequestConversation(presentation: RequestConversationPresentation) {
  const turns: PresentedRequest[] = presentation.requests
    .filter((request) => request.prompt.role === 'user' && !isAutomaticMessage(request.prompt))
    .map((request) => ({ ...request, rows: [], workWakesByReply: new Map() }));
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const replies = new Map(
    presentation.items.filter((item) => item.kind === 'reply').map((reply) => [reply.id, reply]),
  );
  const unassignedItems: RequestConversationItem[] = [];

  for (const item of presentation.items) {
    const turn = byId.get(item.requestId);
    if (!turn) {
      unassignedItems.push(item);
      continue;
    }
    if (item.kind === 'reply') {
      turn.rows.push(item);
    } else if (item.state === 'absorbed') {
      // Never borrow an adjacent reply when the original is outside loaded history.
      if (replies.get(item.replyId)?.requestId !== item.requestId) {
        unassignedItems.push(item);
        continue;
      }
      const wakes = turn.workWakesByReply.get(item.replyId) ?? [];
      wakes.push(item);
      turn.workWakesByReply.set(item.replyId, wakes);
    } else if (item.state === 'status') {
      const previous = turn.rows.at(-1);
      if (previous?.kind === 'background') {
        previous.wakes.push(item);
        previous.latestStatus = item.summary;
      } else {
        turn.rows.push({
          kind: 'background',
          id: item.id,
          wakes: [item],
          latestStatus: item.summary,
        });
      }
    } else {
      turn.rows.push({ kind: 'breakout', id: item.id, wake: item });
    }
  }

  return {
    turns,
    jumpRequests: turns.filter(
      (turn) => turn.id !== presentation.activeRequestId && turn.status === 'waiting-on-you',
    ),
    watching: (presentation.watching ?? []).filter((watch) => watch.state === 'pending'),
    unassignedItems,
  };
}
