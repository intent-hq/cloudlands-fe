import {
  deriveFailureSummary,
  type FailureSummaryInput,
} from '$features/agent/utils/failure-summary';
import type { ContentBlock } from '$shared/types';
import type { ComposedTranscript } from './chat-scrollback-composition';

const FAILURE_ECHO_KIND = 'failure-echo';

/** A reply text block that only repeats the turn's failure notice: kept in the message, not rendered. */
export function isFailureEchoBlock(block: { meta?: Record<string, unknown> }): boolean {
  return block.meta?.['kind'] === FAILURE_ECHO_KIND;
}

/** Render copy of a failed turn's blocks with its repeated failure text marked hidden. */
export function hideFailureEcho(
  content: ContentBlock[],
  echoText: string | undefined,
): ContentBlock[] {
  if (!echoText) return content;
  const index = content.findLastIndex(
    (block) => block.type === 'text' && (block.text ?? '').trim() === echoText,
  );
  if (index === -1) return content;
  return content.map((block, at) =>
    at === index ? { ...block, meta: { ...block.meta, kind: FAILURE_ECHO_KIND } } : block,
  );
}

/** One render projection over canonical, deduplicated scrollback. Queue-only readers do no history work. */
export function projectFailureTranscript(
  transcript: ComposedTranscript,
  input: Omit<FailureSummaryInput, 'messages' | 'breakBeforeMessageIds'>,
) {
  // A detached window leaves the live tail out of the rendered groups, but
  // the current failure state belongs to the tail: summarize both, with a
  // hard break where the unloaded rows sit between them.
  const boundary = transcript.hiddenTail[0]?.id;
  const summary = deriveFailureSummary({
    ...input,
    messages: [...transcript.groups.flatMap((group) => group.messages), ...transcript.hiddenTail],
    breakBeforeMessageIds: new Set(boundary ? [boundary] : []),
  });
  // The recovery card already shows the notice proven to be the current failure.
  const current = summary.current.noticeId;
  const runs = summary.history
    .map((run) => ({ ...run, records: run.records.filter((r) => r.messageId !== current) }))
    .filter((run) => run.records.length > 0);
  const anchors = new Set(runs.map((run) => run.records[0].messageId));
  return {
    ...summary,
    runsByAnchor: new Map(runs.map((run) => [run.records[0].messageId, run])),
    echoTextByMessageId: new Map(
      summary.history.flatMap((run) =>
        run.records.flatMap((record) =>
          record.echoBlock ? [[record.echoBlock.messageId, record.echoBlock.text] as const] : [],
        ),
      ),
    ),
    collapsedMessageIds: new Set([
      ...summary.orphanEchoMessageIds,
      ...summary.history.flatMap((run) =>
        run.records.flatMap((record) => [
          ...(anchors.has(record.messageId) ? [] : [record.messageId]),
          // A provider's copy of the failure reads as a reply; the notice already says it.
          ...(record.echoMessageId ? [record.echoMessageId] : []),
        ]),
      ),
    ]),
  };
}
