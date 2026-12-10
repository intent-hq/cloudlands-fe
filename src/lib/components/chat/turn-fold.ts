import type { ContentBlock, MessageMetadata } from '$shared/types';
import { getProposalFromBlock } from '$shared/types/proposal-resource';
import { parseSuggestedPrompts, type RenderContentBlock } from '$lib/utils/messageParser';
import { renderedBlockText } from './prepare-message-blocks';
import { classifyToolResults, isStandaloneToolResult } from './tool-result-pairing';

/** Chat search disclosure id of the "Worked for" row (one per message). */
export const TURN_FOLD_DISCLOSURE_ID = 'turn-fold';

/** Operational-panel key of the state a message's fold row retains across remounts. */
export const turnFoldStateKey = (messageId: string) => `${messageId}:turn-fold`;

/**
 * The retained-state key chat search records for a disclosure it opened, so it
 * can restore the disclosure after its row unmounts. The fold row is not a
 * windowed row, so it is keyed by its own retained state.
 */
export function searchDisclosureStateKey(
  messageId: string,
  disclosureId: string,
  resolveTarget: (messageId: string, path: string) => string | undefined,
): string | undefined {
  return disclosureId === TURN_FOLD_DISCLOSURE_ID
    ? turnFoldStateKey(messageId)
    : resolveTarget(messageId, disclosureId.replace(/^(?:group|thinking):/, ''));
}

export interface TurnFold {
  /** Top-level block indexes hidden while the fold is closed. */
  hidden: ReadonlySet<number>;
  /** Turn length from the daemon's turn window; absent on older rows. */
  durationMs: number | undefined;
}

type TurnWindow = Pick<MessageMetadata, 'turnStartedAt' | 'turnEndedAt' | 'interrupted'>;

export interface TurnFoldInput {
  enabled: boolean;
  isStreaming: boolean;
  metadata: TurnWindow | null | undefined;
}

/** Turn length from the daemon's turn window (PROTOCOL §7.4); absent on older rows. */
export function turnWindowDurationMs(metadata: TurnWindow | null | undefined): number | undefined {
  const start = Date.parse(metadata?.turnStartedAt ?? '');
  const end = Date.parse(metadata?.turnEndedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : undefined;
}

/**
 * Fold a finished turn's work (tool calls, thinking, groups and the prose
 * between them) behind one row, leaving its final reply: the trailing run of
 * blocks after the last work block. Folds only when that reply has text, so
 * a turn that ends on work stays itemized. Proposals stay visible because
 * they wait on the user. Chat search and the renderer share this result, so
 * search knows which matches sit behind the fold.
 */
export function deriveTurnFold(
  blocks: readonly RenderContentBlock[],
  { enabled, isStreaming, metadata }: TurnFoldInput,
): TurnFold | null {
  if (!enabled || isStreaming || metadata?.interrupted) return null;
  const classification = classifyToolResults(blocks);
  const isWork = (block: RenderContentBlock) =>
    block.type === 'content_group' ||
    block.type === 'tool_use' ||
    block.type === 'thinking' ||
    (block.type === 'tool_result' && isStandaloneToolResult(classification, block));
  const isBlank = (block: RenderContentBlock) =>
    (block.type === 'tool_result' && !isStandaloneToolResult(classification, block)) ||
    (block.type === 'text' && !hasText(block));

  let replyStart = blocks.length;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (isBlank(block)) continue;
    if (isWork(block)) break;
    replyStart = index;
  }
  if (replyStart === 0) return null;
  if (!blocks.slice(replyStart).some((block) => block.type === 'text' && hasText(block))) {
    return null;
  }

  const hidden = new Set<number>();
  for (let index = 0; index < replyStart; index++) {
    if (!getProposalFromBlock(blocks[index])) hidden.add(index);
  }
  return { hidden, durationMs: turnWindowDurationMs(metadata) };
}

function hasText(block: ContentBlock): boolean {
  return parseSuggestedPrompts(renderedBlockText(block)).cleanedContent.trim().length > 0;
}
