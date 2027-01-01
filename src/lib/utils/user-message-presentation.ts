import { captureMessagePresentation } from './capture-message-presentation';
import type { AgentMessage, ContentBlock } from '$shared/types';
import { extractAllContent } from '$shared/types';
import { getAgentMessageAttribution, stripAgentMessageHeader } from './agent-message-attribution';
import {
  getCollaboratorSenderAttribution,
  stripCollaboratorSenderPreamble,
} from './collaborator-sender-attribution';
import { getQueueInfo } from './queue-info';
import { desktopView } from '$shared/desktop-views';

const ISO_TIMESTAMP = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})`;
const WAIT_DURATION = String.raw`(?:\d+s|\d+m \d+s|\d+h \d+m)`;
const DEQUEUE_WAIT_NOTE = String.raw`\[SYSTEM NOTE\] This message was queued at ${ISO_TIMESTAMP} and waited ${WAIT_DURATION} before delivery\.`;
const STALE_REDRIVE_NOTE = String.raw`\[SYSTEM NOTE\] This message was queued before you completed; your completion report was already delivered to your parent at ${ISO_TIMESTAMP}\. Only call reportToParent again if this message materially changes the outcome — do not re-send the same report\.`;
// Appended by the daemon to a non-user delivery that cut the recipient's turn
// (intent-hq/intent#9430); model-facing only, like the queue notes.
const PREEMPTION_NOTE_STEM = '[SYSTEM NOTE] This message interrupted your previous turn.';
const PREEMPTION_ATTRIBUTION_NOTE = String.raw`\[SYSTEM NOTE\] This message interrupted your previous turn\. Any "interrupted by user" text, or tool-use rejection telling you to stop and wait for the user, just before this message was caused by this message's delivery, not by the user\. Do not wait for the user because of it: act on this message, and re-run an interrupted tool call if it is still needed\.`;

/** Model-facing references that earlier versions added to a spoken request. Previews can cut them. */
const TRAILING_VOICE_CONTEXT = /(?:\r?\n){2,}Intent context: \{"connectionId":[^\r\n]*(?:\r?\n)?$/u;

function trailingNotePattern(note: string): RegExp {
  return new RegExp(String.raw`(?:^|(?:\r?\n){2,})${note}[\t ]*(?:\r?\n)?$`, 'u');
}

const TRAILING_DEQUEUE_WAIT_NOTE = trailingNotePattern(DEQUEUE_WAIT_NOTE);
const TRAILING_STALE_REDRIVE_NOTE = trailingNotePattern(STALE_REDRIVE_NOTE);
const TRAILING_PREEMPTION_ATTRIBUTION_NOTE = trailingNotePattern(PREEMPTION_ATTRIBUTION_NOTE);

/**
 * Remove delivery annotations from a presentation copy.
 * The canonical AgentMessage and its content blocks stay byte-identical.
 *
 * Current rows carry structured queue/sender metadata. Restored legacy rows
 * can lack it, so the fallback accepts only the daemon's exact trailing note
 * signatures. Arbitrary `[SYSTEM NOTE]` prose, quotes, and fenced code remain.
 */
export function stripInternalDeliveryNotes(text: string, metadata?: unknown): string {
  let presented = text;
  const patterns = getQueueInfo(metadata)
    ? [
        TRAILING_DEQUEUE_WAIT_NOTE,
        TRAILING_STALE_REDRIVE_NOTE,
        TRAILING_PREEMPTION_ATTRIBUTION_NOTE,
      ]
    : [
        TRAILING_STALE_REDRIVE_NOTE,
        TRAILING_DEQUEUE_WAIT_NOTE,
        TRAILING_PREEMPTION_ATTRIBUTION_NOTE,
      ];
  let previous: string;
  do {
    previous = presented;
    for (const pattern of [...patterns, TRAILING_VOICE_CONTEXT])
      presented = presented.replace(pattern, '');
  } while (presented !== previous);
  if (metadata && typeof metadata === 'object') {
    const id =
      'desktopViewNote' in metadata && typeof metadata.desktopViewNote === 'string'
        ? metadata.desktopViewNote
        : 'benchViewNote' in metadata && metadata.benchViewNote === true
          ? 'bench'
          : undefined;
    const note = desktopView(id).assistantContext;
    if (note && presented.endsWith(note))
      return presented.slice(0, -note.length).replace(TRAILING_VOICE_CONTEXT, '');
  }
  return presented;
}

const QUEUE_NOTE_STEM = '[SYSTEM NOTE] This message was queued';

/**
 * Best-effort removal of a trailing delivery note chopped mid-note by
 * server-side preview truncation (`agent.listUserMessages` previews, §5.5).
 * A queue-note fragment is dropped only when `metadata.queueInfo` proves the
 * daemon appended one, and when it is a prefix of — or extends — the shared
 * queue-note stem. A preemption-note fragment carries no metadata, so it is
 * dropped only once its full first sentence survived the cut. Complete notes
 * left in front of the dropped fragment are then stripped as usual. Full texts
 * use `stripInternalDeliveryNotes`.
 */
export function stripTruncatedTrailingDeliveryNote(text: string, metadata?: unknown): string {
  if (TRAILING_VOICE_CONTEXT.test(text)) return stripInternalDeliveryNotes(text, metadata);
  const match = /(?:\r?\n){2,}(\[[^\n]*)$/u.exec(text);
  if (!match) return text;
  const fragment = match[1];
  const queueFragment =
    !!getQueueInfo(metadata) &&
    (fragment.startsWith(QUEUE_NOTE_STEM) || QUEUE_NOTE_STEM.startsWith(fragment));
  if (!queueFragment && !fragment.startsWith(PREEMPTION_NOTE_STEM)) return text;
  return stripInternalDeliveryNotes(text.slice(0, match.index), metadata);
}

/**
 * Mirror of the daemon's serve-time `degrade_inline_file_blocks` pass
 * (PROTOCOL §5.5). A user-row file block with no non-empty `attachmentId`
 * is the shape older daemons persisted for inline file data; a daemon with
 * that pass serves it, in place, as
 * `{ type: 'text', text: 'Attached file: <fileName>' }` (`'Attached file'`
 * when the name is missing or blank), carrying over only the block `id`, with
 * the bytes dropped. Applied to transcripts still served by an older daemon so
 * the projection is identical and the bytes are never read or rendered. Block
 * order is preserved; reference file blocks and every other block pass through.
 */
export function degradeLegacyFileBlocks(
  blocks: readonly ContentBlock[] | undefined,
): ContentBlock[] {
  return (blocks ?? []).map((block) => {
    if (block.type !== 'file') return block;
    if (typeof block.attachmentId === 'string' && block.attachmentId.trim()) return block;
    const name = typeof block.fileName === 'string' ? block.fileName.trim() : '';
    // i18n-ignore (mirrors the daemon's degrade_inline_file_blocks text projection)
    const text = name ? `Attached file: ${name}` : 'Attached file';
    return block.id ? { id: block.id, type: 'text', text } : { type: 'text', text };
  });
}

/**
 * Return immutable user-authored text for rendering and other UI surfaces.
 * `ownerPrincipalId` (`workspace.ownerPrincipalId`) gates the collaborator
 * preamble strip: it keeps an owner-authored row byte-identical even when its
 * first line is the exact preamble, and without it (no workspace at hand) no
 * preamble is stripped at all — every surface with the workspace must pass it.
 */
export function getPresentedUserMessageText(
  message: AgentMessage,
  ownerPrincipalId?: string | null,
): string {
  // Rows sent by another agent carry the daemon-stamped sender header in
  // content, and rows sent by a workspace collaborator carry the daemon's
  // sender preamble; the attribution chip conveys the sender, so presentation
  // copies (render, preview, copy, edit) drop the leading header line. The
  // two never coexist on one row (agent vs human caller); each strip is an
  // exact match against the text the daemon built.
  const attribution = getAgentMessageAttribution(message.metadata);
  const collaboratorSender = attribution
    ? null
    : getCollaboratorSenderAttribution(message, ownerPrincipalId);
  const presentLeadingHeader = attribution
    ? (text: string) => stripAgentMessageHeader(text, attribution)
    : collaboratorSender
      ? (text: string) => stripCollaboratorSenderPreamble(text, collaboratorSender)
      : (text: string) => text;

  const textParts = degradeLegacyFileBlocks(message.contentBlocks)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '');
  if (!textParts?.length)
    return presentLeadingHeader(
      stripInternalDeliveryNotes(extractAllContent(message), message.metadata),
    );

  for (let index = textParts.length - 1; index >= 0; index -= 1) {
    const stripped = stripInternalDeliveryNotes(textParts[index], message.metadata);
    textParts[index] = stripped;
    if (stripped.trim()) break;
  }
  return presentLeadingHeader(stripInternalDeliveryNotes(textParts.join(''), message.metadata));
}

/** Human-readable summaries/search only; raw editing and resend use getPresentedUserMessageText. */
export function getUserMessagePreviewText(
  message: AgentMessage,
  ownerPrincipalId?: string | null,
): string {
  const text = getPresentedUserMessageText(message, ownerPrincipalId);
  return message.role === 'user' ? captureMessagePresentation(text, message.metadata).text : text;
}
