import type { AgentMessage } from '$shared/types';
import type {
  CondensedFailureRun,
  CondensedOmittedRange,
  CondensedUpdateHeader,
  CondensedUpdatesItem,
  CondensedWorkSummary,
} from '$shared/types/condensed-timeline';

export interface CondensedGroupHeadersView {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  sections: CondensedUpdateHeader[];
  totalSections: number;
  nextToken: string | null;
  includeBookkeeping: boolean;
  error?: string;
}

export interface CondensedGroupMessagesView {
  status: 'idle' | 'loading' | 'loaded' | 'error';
  messages: AgentMessage[];
  nextToken: string | null;
  truncated: boolean;
  error?: string;
}
import { getAutomaticMessageKind } from './event-wake-summary';
import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
import { getAnswerBoundary, selectTurnAnswer } from './answer-selection';
import { prepareMessageBlocks, suggestedPromptsFromBlocks } from './prepare-message-blocks';
import { groupMessageBlocks } from './operational-run-collapse';
import { getProviderSwitchNotice } from './provider-failover-notice';
import type { RenderContentBlock } from '$lib/utils/messageParser';

export interface LiveRequestUpdateSection {
  id: string;
  input: AgentMessage;
  messages: AgentMessage[];
  /** The reply renders below the updates row; this section keeps only its trigger. */
  replySurfaced?: true;
}

interface LiveRequestDaemonUpdatesGroup {
  item: CondensedUpdatesItem;
  headers?: CondensedGroupHeadersView;
  sectionMessagesByKey: Record<string, CondensedGroupMessagesView>;
  autoExpandSectionId?: string;
}

export type LiveRequestTimelineEntry =
  | {
      kind: 'request';
      id: string;
      message: AgentMessage;
      /** Sent by the viewed agent's parent; rendered like a human request. */
      fromAgent?: true;
    }
  | {
      kind: 'reply';
      id: string;
      /** Immediately preceding human input, when present in this loaded run. */
      input: AgentMessage | null;
      messages: AgentMessage[];
      isStreaming?: boolean;
      /** Update section whose settled reply was lifted out of the updates row. */
      surfacedFrom?: string;
      workSummary?: CondensedWorkSummary;
      omittedActivity?: CondensedOmittedRange;
      omittedActivityState?: CondensedGroupMessagesView;
      omittedMessages?: CondensedOmittedRange;
      omittedMessagesState?: CondensedGroupMessagesView;
      surfacedTrigger?: CondensedUpdateHeader;
    }
  | {
      kind: 'updates';
      id: string;
      sections: LiveRequestUpdateSection[];
      pendingInput?: AgentMessage;
      /** Daemon-backed collapsed updates stub metadata & lazy expansion state. */
      daemonGroup?: LiveRequestDaemonUpdatesGroup;
    }
  | {
      kind: 'notice';
      id: string;
      message: AgentMessage;
      failureRun?: CondensedFailureRun;
    };

export interface LiveRequestLayoutSection {
  id: string;
  entries: LiveRequestTimelineEntry[];
}

export interface LiveRequestReplyMountHistory {
  byEntryId: ReadonlyMap<string, string>;
  pendingByInputId: ReadonlyMap<string, string>;
}

/**
 * Assign a unique mount key to every entry across layout sections while
 * keeping mounted replies stable across streaming hand-offs. A pending
 * placeholder key only hands off from an actual synthetic pending reply and
 * never collides with another reply sharing the same human input.
 */
export function resolveLiveRequestEntryMountKeys(
  sections: readonly LiveRequestLayoutSection[],
  previous?: LiveRequestReplyMountHistory,
): Map<LiveRequestTimelineEntry, string> {
  const allEntries = sections.flatMap((section) => section.entries);
  const keys = new Map<LiveRequestTimelineEntry, string>();
  const claimed = new Set<string>();
  const assignUnique = (entry: LiveRequestTimelineEntry, base: string) => {
    let key = base;
    let suffix = 1;
    while (claimed.has(key)) key = `${base}:dup-${suffix++}`;
    keys.set(entry, key);
    claimed.add(key);
  };

  for (const entry of allEntries) {
    if (entry.kind === 'reply') continue;
    assignUnique(entry, entry.id);
  }

  if (previous) {
    for (const entry of [...allEntries].reverse()) {
      if (entry.kind !== 'reply') continue;
      const key = previous.byEntryId.get(entry.id);
      if (key === undefined || claimed.has(key)) continue;
      keys.set(entry, key);
      claimed.add(key);
    }
    for (const entry of [...allEntries].reverse()) {
      if (entry.kind !== 'reply' || keys.has(entry) || !entry.input || entry.surfacedFrom) continue;
      const key = previous.pendingByInputId.get(entry.input.id);
      if (key === undefined || claimed.has(key)) continue;
      keys.set(entry, key);
      claimed.add(key);
    }
  }

  for (const entry of allEntries) {
    if (keys.has(entry)) continue;
    assignUnique(entry, entry.id);
  }

  return keys;
}

/**
 * Bound sticky prompts at the next human input without folding any entries.
 * This is chronological layout containment, not causal ownership or lifecycle.
 * On history joins/splits, the latest resident entries retain their section key.
 */
export function groupLiveRequestSections(
  entries: readonly LiveRequestTimelineEntry[],
  previousSectionKeys: ReadonlyMap<string, string> = new Map(),
): LiveRequestLayoutSection[] {
  const sections: LiveRequestLayoutSection[] = [];
  for (const entry of entries) {
    if (entry.kind === 'request' || sections.length === 0)
      sections.push({ id: `section-${entry.id}`, entries: [] });
    sections[sections.length - 1].entries.push(entry);
  }
  const claimed = new Set<string>();
  for (const section of [...sections].reverse()) {
    const residentKey = [...section.entries]
      .reverse()
      .map((entry) => previousSectionKeys.get(entry.id))
      .find((key) => key !== undefined && !claimed.has(key));
    if (residentKey !== undefined) section.id = residentKey;
    const base = section.id;
    let suffix = 1;
    while (claimed.has(section.id)) section.id = `${base}:split-${suffix++}`;
    claimed.add(section.id);
  }
  return sections;
}

export interface LiveRequestTimelineOptions {
  /** Explicit pending-action source ids supplied by authoritative lifecycle state. */
  promotedMessageIds?: ReadonlySet<string>;
  /** Source message id -> previous top-level entry id, for resident content. */
  previousEntryKeys?: ReadonlyMap<string, string>;
  /** The viewed sub-agent's parent: its messages are requests, not updates. */
  parentAgentId?: string | null;
  /** True when older unloaded history precedes `messages[0]`. */
  hasOlder?: boolean;
}

function entrySources(entry: LiveRequestTimelineEntry): AgentMessage[] {
  if (entry.kind === 'request' || entry.kind === 'notice') return [entry.message];
  if (entry.kind === 'reply') return entry.messages;
  return entry.sections.flatMap((section) => [section.input, ...section.messages]);
}

function classifyRequestBoundary(
  message: AgentMessage,
  options: Pick<LiveRequestTimelineOptions, 'promotedMessageIds' | 'parentAgentId'> & {
    isInitialMessage?: boolean;
  } = {},
) {
  const promoted = options.promotedMessageIds?.has(message.id) === true;
  const automaticKind = getAutomaticMessageKind(message);
  const attribution = getAgentMessageAttribution(message.metadata);
  // A sub-agent works for its parent: the parent's brief and follow-ups are its requests.
  const fromParent =
    !!options.parentAgentId &&
    (automaticKind === 'agent' || automaticKind === 'chief') &&
    attribution?.fromAgentId === options.parentAgentId;
  // A conversation's initial message from another agent (e.g. a sponsor spawning
  // an independent top-level peer) stays visible as its request brief.
  const isInitial = options.isInitialMessage ?? message.seq === 0;
  const fromInitialAgent =
    isInitial &&
    (automaticKind === 'agent' || automaticKind === 'chief' || automaticKind === 'lineage') &&
    attribution !== null;
  const fromAgent = fromParent || fromInitialAgent;
  const automatic = automaticKind !== null && !fromAgent;
  return { promoted, fromAgent, automatic };
}

/** Whether a message begins a new human or agent-brief request scope. */
export function isTimelineRequestMessage(
  message: AgentMessage,
  options: Pick<LiveRequestTimelineOptions, 'promotedMessageIds' | 'parentAgentId'> & {
    isInitialMessage?: boolean;
  } = {},
): boolean {
  const { promoted, automatic } = classifyRequestBoundary(message, options);
  return !promoted && message.role === 'user' && !automatic;
}

const assistantHasAnswerCache = new WeakMap<
  AgentMessage,
  { contentBlocks: unknown; isStreaming: boolean; result: boolean }
>();

function hasAssistantAnswer(message: AgentMessage): boolean {
  if (message.role !== 'assistant') return false;
  const isStreaming = !!message.isStreaming;
  const cached = assistantHasAnswerCache.get(message);
  if (
    cached &&
    cached.contentBlocks === message.contentBlocks &&
    cached.isStreaming === isStreaming
  ) {
    return cached.result;
  }
  const result = Boolean(
    getAnswerBoundary(
      groupMessageBlocks(
        prepareMessageBlocks(message.contentBlocks ?? [], {
          role: message.role,
          isStreaming,
        }),
        isStreaming,
        false,
      ),
    ).lastAnswerBlock,
  );
  assistantHasAnswerCache.set(message, {
    contentBlocks: message.contentBlocks,
    isStreaming,
    result,
  });
  return result;
}

/**
 * Presentation-only chronological siblings for transcripts without request
 * provenance. An update group has no inferred request owner or semantic state.
 * Source objects and every authored body remain available to the renderer.
 */
export function projectLiveRequestTimeline(
  messages: readonly AgentMessage[],
  options: LiveRequestTimelineOptions = {},
): LiveRequestTimelineEntry[] {
  const entries: LiveRequestTimelineEntry[] = [];
  let reply: Extract<LiveRequestTimelineEntry, { kind: 'reply' }> | null = null;
  let updates: Extract<LiveRequestTimelineEntry, { kind: 'updates' }> | null = null;
  let section: LiveRequestUpdateSection | null = null;
  let input: AgentMessage | null = null;
  let unansweredHuman: AgentMessage | null = null;

  for (const [index, message] of messages.entries()) {
    const isInitialMessage =
      message.seq !== undefined ? message.seq === 0 : options.hasOlder !== true && index === 0;
    const { promoted, fromAgent, automatic } = classifyRequestBoundary(message, {
      ...options,
      isInitialMessage,
    });
    if (promoted) {
      reply = null;
      updates = null;
      section = null;
      input = null;
      unansweredHuman = null;
    }

    if (automatic && !promoted) {
      reply = null;
      input = unansweredHuman;
      if (!updates) {
        updates = {
          kind: 'updates',
          id: `updates-${message.id}`,
          sections: [],
          ...(unansweredHuman ? { pendingInput: unansweredHuman } : {}),
        };
        entries.push(updates);
      }
      section = { id: `update-${message.id}`, input: message, messages: [] };
      updates.sections.push(section);
    } else if (message.role === 'user' && !automatic) {
      reply = null;
      updates = null;
      section = null;
      input = message;
      unansweredHuman = message;
      entries.push({
        kind: 'request',
        id: `request-${message.id}`,
        message,
        ...(fromAgent ? { fromAgent: true as const } : {}),
      });
    } else if (message.role === 'assistant' || message.role === 'tool') {
      const hasAnswer = hasAssistantAnswer(message);
      // Interrupting automatic deliveries do not answer the human. Keep their
      // first authored response visible without splitting tool-only wakes out
      // of the updates group.
      if (unansweredHuman && section && hasAnswer) {
        section = null;
        updates = null;
        input = unansweredHuman;
      }
      if (unansweredHuman && hasAnswer) unansweredHuman = null;
      if (section) section.messages.push(message);
      else {
        if (!reply) {
          reply = { kind: 'reply', id: `reply-${message.id}`, input, messages: [] };
          entries.push(reply);
          input = null;
        }
        reply.messages.push(message);
        if (message.isStreaming) reply.isStreaming = true;
      }
    } else if (
      !promoted &&
      message.role === 'system' &&
      getProviderSwitchNotice(message) !== null &&
      (section || reply || input)
    ) {
      // Turn-internal automatic provider switches stay with the trigger and reply they belong to.
      if (section) section.messages.push(message);
      else if (reply) reply.messages.push(message);
      else {
        reply = { kind: 'reply', id: `reply-${message.id}`, input, messages: [message] };
        entries.push(reply);
        input = null;
      }
    } else {
      reply = null;
      updates = null;
      section = null;
      input = null;
      unansweredHuman = null;
      entries.push({ kind: 'notice', id: `notice-${message.id}`, message });
    }
  }

  if (options.previousEntryKeys) {
    const claimed = new Set(
      entries
        .filter((entry) => entry.kind === 'request' || entry.kind === 'notice')
        .map((entry) => entry.id),
    );
    const reused = new Set<LiveRequestTimelineEntry>();
    // On history joins or splits, the latest resident content keeps its mounted
    // identity. Older pieces receive distinct keys even if their natural key was
    // claimed by the resident piece.
    for (const entry of [...entries].reverse()) {
      if (entry.kind !== 'reply' && entry.kind !== 'updates') continue;
      for (const source of [...entrySources(entry)].reverse()) {
        const key = options.previousEntryKeys.get(source.id);
        if (!key || claimed.has(key)) continue;
        entry.id = key;
        claimed.add(key);
        reused.add(entry);
        break;
      }
    }
    for (const entry of entries) {
      if (entry.kind !== 'reply' && entry.kind !== 'updates') continue;
      if (reused.has(entry)) continue;
      const natural = entry.id;
      let suffix = 1;
      while (claimed.has(entry.id)) entry.id = `${natural}:split-${suffix++}`;
      claimed.add(entry.id);
    }
  }

  return entries;
}

/** @internal */
export interface UpdateReplyClass {
  /** Has a written answer or rich output, not only tool calls. */
  written: boolean;
  /** A short "no change / still waiting / already handled" note. */
  noChange: boolean;
  /** Images, files or a direct question: shown even mid-request. */
  standout: boolean;
}

interface MessageAnswerFacts {
  text: string;
  rich: boolean;
  chips: boolean;
}

const RICH_ANSWER_TYPES = new Set(['image', 'video', 'audio', 'file', 'nav-link']);
const MARKDOWN_MEDIA = /!\[[^\]]*\]\([^)\s]+\)|\]\(intent:\/\/local\/file\//;
const ADDRESSES_USER =
  /\b(you|your|should i|shall i|want me|prefer|which|okay to|ok to|approve|permission)\b/i;
const NO_CHANGE =
  /(no change|nothing changed|still (running|waiting|in progress|pending|active|green|open)|already (covered|handled|verified|restored|included|published|fixed|done|recorded|merged|in place)|delayed (notice|update|notification)|earlier (run|notice|result|failure|check)|monitor(ing)? (continues|remains|is still)|(remains?|stays?) (green|active|open|mergeable|running)|nothing (needs|for you|to do|new)|no (further|new|action)|superseded|predates|duplicate|stale (notice|wake|event)|waiting (on|for))/i;
const BOOKKEEPING_OPENER =
  /^(waiting|still waiting|noted|ok|okay|got it|acknowledged|watching|no action|nothing to do|continuing|standing by)\b/i;
const NO_CHANGE_MAX_LENGTH = 300;

const answerFactsCache = [
  new WeakMap<AgentMessage, MessageAnswerFacts>(),
  new WeakMap<AgentMessage, MessageAnswerFacts>(),
];

function answerFacts(message: AgentMessage, reasoningAsText: boolean): MessageAnswerFacts {
  const cache = answerFactsCache[reasoningAsText ? 1 : 0];
  const cached = cache.get(message);
  if (cached && !message.isStreaming) return cached;
  const content = message.contentBlocks ?? [];
  const blocks = groupMessageBlocks(
    prepareMessageBlocks(content, { role: message.role, isStreaming: false, reasoningAsText }),
    false,
    false,
  );
  const texts: string[] = [];
  let rich = false;
  const visit = (items: readonly RenderContentBlock[]) => {
    for (const block of items) {
      if (block.type === 'content_group') {
        if (!block.isReasoningPhase) visit(block.children);
      } else if (block.type === 'text') texts.push(block.text ?? block.content ?? '');
      else if (RICH_ANSWER_TYPES.has(block.type)) rich = true;
    }
  };
  visit(selectTurnAnswer(blocks).answer);
  const text = texts.join('\n\n').trim();
  const facts = {
    text,
    rich: rich || MARKDOWN_MEDIA.test(text),
    chips: suggestedPromptsFromBlocks(content, reasoningAsText).length > 0,
  };
  cache.set(message, facts);
  return facts;
}

function asksUser(text: string): boolean {
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return prose.split('\n').some((line) => {
    const trimmed = line.replace(/[*_)\]]+$/, '').trim();
    return trimmed.endsWith('?') && ADDRESSES_USER.test(trimmed);
  });
}

/**
 * @internal
 * Presentation heuristic for one reply: is it worth showing outside the
 * updates row? English prose markers only; any rich output, question or
 * suggested-prompt chips always count as substantive.
 */
export function classifyUpdateReply(
  messages: readonly AgentMessage[],
  options: { reasoningAsText?: boolean } = {},
): UpdateReplyClass {
  let text = '';
  let rich = false;
  let chips = false;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const facts = answerFacts(message, !!options.reasoningAsText);
    rich ||= facts.rich;
    if (facts.text || facts.rich) {
      text = facts.text;
      chips = facts.chips;
    }
  }
  const written = rich || text.length > 0;
  const question = written && asksUser(text);
  return {
    written,
    noChange:
      written &&
      !rich &&
      !question &&
      !chips &&
      text.length < NO_CHANGE_MAX_LENGTH &&
      (NO_CHANGE.test(text) || BOOKKEEPING_OPENER.test(text)),
    standout: rich || question,
  };
}

export interface SurfaceUpdateRepliesOptions {
  /** The agent is producing output; the tail update's reply has not settled. */
  streaming?: boolean;
  reasoningAsText?: boolean;
  /** Newer messages exist below the loaded window in the trailing scope; do not lift a closing answer at the open edge. */
  hasNewerRows?: boolean;
}

type ReplyCandidate = { cls: UpdateReplyClass; section?: LiveRequestUpdateSection };

/**
 * Condensed view: lift each request's closing answer, and any reply with
 * images, files or a question to the user, out of the updates fold. The
 * closing answer is the last written reply, or the last substantive one when
 * the request ends on a no-change note. Replies still streaming stay in the
 * row's live peek. The trigger stays in the row; entries are never mutated.
 */
export function surfaceUpdateReplies(
  entries: readonly LiveRequestTimelineEntry[],
  options: SurfaceUpdateRepliesOptions = {},
): LiveRequestTimelineEntry[] {
  const tail = entries.at(-1);
  const liveSectionId =
    options.streaming && tail?.kind === 'updates' && !tail.pendingInput
      ? tail.sections.at(-1)?.id
      : undefined;
  const surfaced = new Set<string>();
  let scope: ReplyCandidate[] = [];
  const closeScope = () => {
    const written = scope.filter((candidate) => candidate.cls.written);
    let closing = written.at(-1);
    if (closing?.cls.noChange) closing = written.findLast((candidate) => !candidate.cls.noChange);
    if (closing?.section) surfaced.add(closing.section.id);
    scope = [];
  };
  const classify = (messages: readonly AgentMessage[]) =>
    classifyUpdateReply(messages, { reasoningAsText: options.reasoningAsText });

  for (const entry of entries) {
    if (entry.kind === 'request') closeScope();
    else if (entry.kind === 'reply') {
      if (!entry.isStreaming && entry.messages.length > 0)
        scope.push({ cls: classify(entry.messages) });
    } else if (entry.kind === 'updates') {
      for (const section of entry.sections) {
        if (
          section.id === liveSectionId ||
          section.messages.length === 0 ||
          section.messages.some((message) => message.isStreaming)
        )
          continue;
        const cls = classify(section.messages);
        if (cls.standout) surfaced.add(section.id);
        scope.push({ cls, section });
      }
    }
  }
  if (!options.hasNewerRows) closeScope();
  if (surfaced.size === 0) return [...entries];

  return entries.flatMap((entry): LiveRequestTimelineEntry[] => {
    if (entry.kind !== 'updates' || !entry.sections.some((s) => surfaced.has(s.id))) return [entry];
    const lifted = entry.sections.filter((section) => surfaced.has(section.id));
    return [
      {
        ...entry,
        sections: entry.sections.map((section) =>
          surfaced.has(section.id)
            ? { ...section, messages: [], replySurfaced: true as const }
            : section,
        ),
      },
      ...lifted.map((section): LiveRequestTimelineEntry => ({
        kind: 'reply',
        id: `surfaced-${section.id}`,
        input: section.input,
        messages: section.messages,
        surfacedFrom: section.id,
      })),
    ];
  });
}

export type LiveRequestPeekTail =
  | {
      kind: 'client';
      rowId: string;
      afterEntry: LiveRequestTimelineEntry;
      section: LiveRequestUpdateSection;
    }
  | {
      kind: 'daemon';
      rowId: string;
      afterEntry: LiveRequestTimelineEntry;
      sectionId: string;
      replyId: string;
      messages: AgentMessage[];
      senderLabel?: string;
    };

function trailingSurfacedRepliesForDaemonUpdates(
  entries: readonly LiveRequestTimelineEntry[],
  updatesIndex: number,
  surfacedSectionIds?: readonly string[],
): { after?: LiveRequestTimelineEntry; count: number } {
  const ids = surfacedSectionIds?.length ? new Set(surfacedSectionIds) : null;
  let after: LiveRequestTimelineEntry | undefined;
  let count = 0;
  for (const candidate of entries.slice(updatesIndex + 1)) {
    if (candidate.kind !== 'reply' || !candidate.surfacedFrom) break;
    if (ids && !ids.has(candidate.surfacedFrom)) break;
    after = candidate;
    count += 1;
  }
  return { after, count };
}

/**
 * When a streaming update belongs to an `updates` row that has earlier surfaced
 * answers rendered below it, lift the live peek after the last surfaced answer
 * so the New messages divider and chronological order stay intact.
 */
export function resolveLivePeekTail(
  entries: readonly LiveRequestTimelineEntry[],
  options: {
    isStreaming: boolean;
    liveTail?: LiveRequestTimelineEntry;
    streamingUpdateId?: string;
  },
): LiveRequestPeekTail | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.kind !== 'updates' || !entry.daemonGroup?.item.liveSection) continue;
    const { item } = entry.daemonGroup;
    const liveSection = item.liveSection!;
    const { after } = trailingSurfacedRepliesForDaemonUpdates(entries, i, item.surfacedSectionIds);
    if (!after) return null;
    return {
      kind: 'daemon',
      rowId: entry.id,
      afterEntry: after,
      sectionId: liveSection.id,
      replyId: `surfaced-${liveSection.id}`,
      messages: [liveSection.message],
      senderLabel: liveSection.sender.label,
    };
  }

  const tail = options.liveTail;
  if (options.isStreaming && tail?.kind === 'updates' && tail.daemonGroup && !tail.pendingInput) {
    const index = entries.indexOf(tail);
    if (index >= 0) {
      const { item } = tail.daemonGroup;
      const { after, count } = trailingSurfacedRepliesForDaemonUpdates(
        entries,
        index,
        item.surfacedSectionIds,
      );
      if (after && item.totalSectionCount > count) {
        return {
          kind: 'daemon',
          rowId: tail.id,
          afterEntry: after,
          sectionId: `pending-${tail.id}-${item.totalSectionCount}`,
          replyId: `pending-update-${tail.id}-${item.totalSectionCount}`,
          messages: [],
          senderLabel: item.recentSenders[0]?.label ?? item.singleSection?.sender.label,
        };
      }
    }
  }

  if (!options.streamingUpdateId) return null;
  const index = entries.findIndex(
    (entry) =>
      entry.kind === 'updates' &&
      entry.sections.some((section) => section.id === options.streamingUpdateId),
  );
  const updates = entries[index];
  if (updates?.kind !== 'updates') return null;
  const ids = new Set(updates.sections.map((section) => section.id));
  let after: LiveRequestTimelineEntry | undefined;
  for (const candidate of entries.slice(index + 1)) {
    if (candidate.kind !== 'reply' || !candidate.surfacedFrom || !ids.has(candidate.surfacedFrom))
      break;
    after = candidate;
  }
  const section = updates.sections.find((candidate) => candidate.id === options.streamingUpdateId);
  if (!after || !section) return null;
  return {
    kind: 'client',
    rowId: updates.id,
    afterEntry: after,
    section,
  };
}

/**
 * True when `LiveRequestConversation` is already rendering a live Working
 * indicator for the active turn, so `ChatPanel` should suppress its separate
 * end-of-list `StreamingStatus` thinking row to avoid duplicates.
 *
 * Mirrors `LiveRequestConversation.svelte`'s exact `liveTail`, synthetic
 * `pending-reply`, `streamingUpdateId`, `livePeekTail`, and `liveReplyId`
 * conditions: when the timeline ends at a settled surfaced update reply (or
 * another tail that renders no working row), this returns `false` so
 * `StreamingStatus` remains visible instead of leaving blank space.
 */
export function hasLiveRequestTimelineWorkingIndicator(
  entries: readonly LiveRequestTimelineEntry[],
  options: {
    isStreaming: boolean;
    liveMessageId?: string;
  },
): boolean {
  if (!options.isStreaming || entries.length === 0) return false;

  const liveTail = entries.findLast((entry) => entry.kind !== 'reply' || !entry.surfacedFrom);
  if (
    liveTail?.kind === 'request' ||
    (liveTail?.kind === 'updates' && liveTail.pendingInput !== undefined)
  ) {
    return true;
  }

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.kind === 'updates' && entry.daemonGroup?.item.liveSection) {
      return true;
    }
  }

  if (liveTail?.kind === 'updates' && !liveTail.pendingInput && liveTail.sections.length > 0) {
    return true;
  }

  if (resolveLivePeekTail(entries, { isStreaming: true, liveTail }) !== null) {
    return true;
  }

  const last = entries.findLast(
    (entry) => entry.kind !== 'notice' && (entry.kind !== 'reply' || !entry.surfacedFrom),
  );
  if (last?.kind === 'reply') {
    return Boolean(
      last.isStreaming ||
      last.messages.some((message) => message.id === options.liveMessageId) ||
      last.messages.every((message) => message.role !== 'assistant'),
    );
  }

  return false;
}

/**
 * True when `LiveRequestConversation` mounts `messageId` as a top-level inline
 * message slot (not folded behind a collapsed updates disclosure and not
 * replaced by a failure notice). Gates inline rendering of pending questions so
 * the composer fallback stays available whenever the inline card cannot mount.
 */
export function isMessageRenderedInlineInLiveTimeline(
  entries: readonly LiveRequestTimelineEntry[],
  messageId: string,
  failureAnchorIds?: ReadonlySet<string>,
): boolean {
  if (failureAnchorIds?.has(messageId)) return false;
  return entries.some((entry) => {
    if (entry.kind === 'reply') {
      return entry.messages.some((message) => message.id === messageId && message.role !== 'tool');
    }
    if (entry.kind === 'request' || entry.kind === 'notice') {
      return entry.message.id === messageId && entry.message.role !== 'tool';
    }
    return false;
  });
}
