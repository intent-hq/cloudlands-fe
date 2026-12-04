import type { AgentMessage } from '$shared/types';
import { getAutomaticMessageKind } from './event-wake-summary';
import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
import { getAnswerBoundary } from './answer-selection';
import { prepareMessageBlocks } from './prepare-message-blocks';
import { groupMessageBlocks } from './operational-run-collapse';

export interface LiveRequestUpdateSection {
  id: string;
  input: AgentMessage;
  messages: AgentMessage[];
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
    }
  | {
      kind: 'updates';
      id: string;
      sections: LiveRequestUpdateSection[];
      pendingInput?: AgentMessage;
    }
  | { kind: 'notice'; id: string; message: AgentMessage };

export interface LiveRequestLayoutSection {
  id: string;
  entries: LiveRequestTimelineEntry[];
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
  /** Do not combine output across this unloaded-history boundary. */
  historyGapBeforeMessageId?: string | null;
  /** Source message id -> previous top-level entry id, for resident content. */
  previousEntryKeys?: ReadonlyMap<string, string>;
  /** The viewed sub-agent's parent: its messages are requests, not updates. */
  parentAgentId?: string | null;
}

function entrySources(entry: LiveRequestTimelineEntry): AgentMessage[] {
  if (entry.kind === 'request' || entry.kind === 'notice') return [entry.message];
  if (entry.kind === 'reply') return entry.messages;
  return entry.sections.flatMap((section) => [section.input, ...section.messages]);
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

  for (const message of messages) {
    const promoted = options.promotedMessageIds?.has(message.id) === true;
    const automaticKind = getAutomaticMessageKind(message);
    // A sub-agent works for its parent: the parent's brief and follow-ups are its requests.
    const fromParent =
      !!options.parentAgentId &&
      (automaticKind === 'agent' || automaticKind === 'chief') &&
      getAgentMessageAttribution(message.metadata)?.fromAgentId === options.parentAgentId;
    const automatic = automaticKind !== null && !fromParent;
    if (promoted || message.id === options.historyGapBeforeMessageId) {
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
        ...(fromParent ? { fromAgent: true as const } : {}),
      });
    } else if (message.role === 'assistant' || message.role === 'tool') {
      // Interrupting automatic deliveries do not answer the human. Keep their
      // first authored response visible, even when the provider restarts after
      // the delivery and supplies no response-start clock.
      if (unansweredHuman && section) {
        section = null;
        updates = null;
        input = unansweredHuman;
      }
      if (
        unansweredHuman &&
        message.role === 'assistant' &&
        getAnswerBoundary(
          groupMessageBlocks(
            prepareMessageBlocks(message.contentBlocks ?? [], {
              role: message.role,
              isStreaming: !!message.isStreaming,
            }),
            !!message.isStreaming,
            false,
          ),
        ).lastAnswerBlock
      )
        unansweredHuman = null;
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
