import { m } from '$shared/paraglide/messages.js';

/**
 * Hand off to a fresh agent (`agent.handOff`, PROTOCOL `methods/agents.md`
 * "Resume cost"). The kickoff is built from stored data only (no model call)
 * and is agent-facing, so it is English-only by design; the modal around it
 * is localized.
 *
 * Dependency-light: pure functions and types.
 */

/** Where the successor starts; absent lets the daemon reuse the source's placement. */
type HandOffPlacement = { target: 'remote'; nodeId: string };

export interface HandOffRequest {
  workspaceId: string;
  fromAgentId: string;
  /** The single first message of the new agent: kickoff plus the user's draft. */
  message: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  placement?: HandOffPlacement;
  /**
   * Replay key: the daemon records the result under (caller, `fromAgentId`,
   * key), so a retry after a lost response returns the same successor
   * instead of starting a second one. One per dialog submit, reused on retry.
   */
  idempotencyKey?: string;
  /** The draft's images; inline ones are placed as attachment references before the call. */
  imageBlocks?: HandOffImageBlock[];
  /** The draft's placed file attachments (references, no bytes). */
  fileBlocks?: HandOffFileBlock[];
  /** Notes checked in the composer, delivered by reference as on `agent.sendMessage`. */
  noteIds?: string[];
}

type HandOffImageBlock = {
  type: 'image';
  data?: string;
  mimeType?: string;
  attachmentId?: string;
  placementFileName?: string;
};
type HandOffFileBlock = {
  type: 'file';
  attachmentId: string;
  fileName: string;
  mimeType?: string;
  size?: number;
};

/**
 * What a hand-off carries from the composer draft to the successor's first
 * message: its attachments and notes as blocks, and its context (chips,
 * checked panels and selections, the text an ordinary send passes as
 * `stdinContext`) appended to the message, since `agent.handOff` has no
 * slot for it.
 */
export interface HandOffCarry {
  imageBlocks?: HandOffImageBlock[];
  fileBlocks?: HandOffFileBlock[];
  noteIds?: string[];
  contextText?: string;
}

/** Result of preparing async draft carry (screen evidence) before `agent.handOff`. */
export type HandOffPrepareOutcome =
  { ok: true; carry: HandOffCarry } | { ok: false; error: string };

/** `agent.handOff` result (wire shape). */
export interface HandOffResult {
  agentId: string;
  agentName: string;
  retired: boolean;
  retireSkippedReason?: 'active_children' | 'transfer_failed';
  transferred: { prMonitors: number; watches: number; taskNoteId?: string };
  failedStep?: 'transfer_pr_monitors' | 'transfer_watches' | 'transfer_task' | 'retire';
}

export type HandOffOutcome = { ok: true; result: HandOffResult } | { ok: false; error: string };

export interface HandOffKickoffInput {
  agentId: string;
  agentName: string;
  /**
   * User-authored messages, oldest first (from `agent.listUserMessages`): the
   * earliest one read, then the latest later ones.
   */
  userMessages: string[];
  /**
   * The read reached the start of the history, so the first message is the
   * original request. Defaults to true.
   */
  historyComplete?: boolean;
  /** Later messages in the whole history, when more exist than were read. */
  laterTotal?: number;
  lastResponse?: string | null;
  taskNoteId?: string | null;
  prMonitors?: Array<{ repo: string; prNumber: number; title?: string }>;
  /** Agents the old agent waits on through completion watches. */
  watchedAgents?: Array<{ id: string; name?: string }>;
  hooks?: Array<{ name: string; nextRunAt?: string; expiresAt?: string }>;
}

const FIRST_MESSAGE_LIMIT = 2_000;
const LATER_MESSAGE_LIMIT = 500;
const LATER_MESSAGE_COUNT = 20;
const LAST_RESPONSE_LIMIT = 2_000;

function trim(text: string, limit: number): string {
  const clean = text.trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1).trimEnd()}…`;
}

const quote = (text: string) =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

/**
 * The kickoff for the successor (M6): who it replaces and how to read that
 * agent's conversation, the original and later user requests, the last
 * response, the task note, what moves to it, the hooks to re-arm, and
 * "resume the work where it stopped".
 */
export function buildHandOffKickoff(input: HandOffKickoffInput): string {
  const { agentId, agentName } = input;
  const sections: string[] = [
    `You are taking over from the agent ${JSON.stringify(agentName)} (id \`${agentId}\`). Its prompt cache expired, so the user handed its work to you to avoid re-sending its large context. That agent is retired and no longer runs.`,
    `Its full conversation stays readable: call \`ws.agent.readConversation(${JSON.stringify(agentId)})\` (and \`ws.agent.getMessageBlock\` for long blocks) whenever you need detail. Read only what you need.`,
  ];
  const [first, ...later] = input.userMessages.map((text) => text.trim()).filter(Boolean);
  if (first)
    sections.push(
      `${input.historyComplete === false ? 'Earliest message read (older ones were not read)' : 'Original request'}:\n${quote(trim(first, FIRST_MESSAGE_LIMIT))}`,
    );
  const recent = later.slice(-LATER_MESSAGE_COUNT);
  if (recent.length > 0) {
    const total = Math.max(later.length, input.laterTotal ?? 0);
    sections.push(
      [
        `Later messages from the user${total > recent.length ? ` (latest ${recent.length} of ${total})` : ''}, oldest first:`,
        ...recent.map((text) => `- ${trim(text, LATER_MESSAGE_LIMIT).replace(/\n+/g, ' ')}`),
      ].join('\n'),
    );
  }
  if (input.lastResponse?.trim())
    sections.push(`Its last response:\n${quote(trim(input.lastResponse, LAST_RESPONSE_LIMIT))}`);
  if (input.taskNoteId)
    sections.push(
      `Its task note (\`${input.taskNoteId}\`) is now assigned to you. Read it with \`ws.note.read(${JSON.stringify(input.taskNoteId)})\` and keep it up to date.`,
    );
  const monitors = input.prMonitors ?? [];
  const watched = input.watchedAgents ?? [];
  if (monitors.length > 0 || watched.length > 0) {
    const lines = ['These now belong to you, with no gap in monitoring:'];
    for (const monitor of monitors)
      lines.push(
        `- PR monitor for ${monitor.repo}#${monitor.prNumber}${monitor.title ? ` (${monitor.title})` : ''}`,
      );
    for (const agent of watched)
      lines.push(
        `- Completion watch on ${agent.name ? `${JSON.stringify(agent.name)} (\`${agent.id}\`)` : `\`${agent.id}\``}`,
      );
    sections.push(lines.join('\n'));
  }
  const hooks = input.hooks ?? [];
  if (hooks.length > 0)
    sections.push(
      [
        'Its background hooks were cancelled when it retired. Re-arm the ones still needed with `ws.hook.schedule` (`ws.hook.list({ includeRetired: true })` shows their code and cadence):',
        ...hooks.map(
          (hook) =>
            `- ${JSON.stringify(hook.name)}${hook.nextRunAt ? `, next run was ${hook.nextRunAt}` : ''}${hook.expiresAt ? `, expires ${hook.expiresAt}` : ''}`,
        ),
      ].join('\n'),
    );
  sections.push('Resume the work where it stopped.');
  return sections.join('\n\n');
}

/** The new agent's single first message: the kickoff, the user's draft, then its context. */
export function composeHandOffMessage(kickoff: string, draft: string, contextText = ''): string {
  const message = draft.trim();
  const context = contextText.trim();
  return [
    kickoff.trimEnd(),
    ...(message ? [`The user's new message:\n\n${message}`] : []),
    ...(context ? [`Context attached to the user's message:\n\n${context}`] : []),
  ].join('\n\n');
}

/** Append extra agent-directed context (such as prepared screen evidence) to a hand-off message. */
export function appendHandOffContext(message: string, contextText = ''): string {
  const extra = contextText.trim();
  if (!extra) return message;
  const base = message.trimEnd();
  return base ? `${base}\n\n${extra}` : extra;
}

/**
 * The warning to show after a hand-off that did not finish every step, or
 * `null` when the old agent was retired and everything moved.
 */
export function handOffNotice(result: HandOffResult): string | null {
  switch (result.failedStep) {
    case 'transfer_pr_monitors':
      return m.resumeCost_handOff_partialPrMonitors_warning();
    case 'transfer_watches':
      return m.resumeCost_handOff_partialWatches_warning();
    case 'transfer_task':
      return m.resumeCost_handOff_partialTask_warning();
    case 'retire':
    case undefined:
      break;
    default:
      // A step a newer daemon added: say only that the hand-off did not finish.
      return m.resumeCost_handOff_partial_warning();
  }
  if (result.retired) return null;
  return result.retireSkippedReason === 'active_children'
    ? m.resumeCost_handOff_retireSkippedChildren_warning()
    : m.resumeCost_handOff_retireFailed_warning();
}
