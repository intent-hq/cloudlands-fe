import type { ContentBlock } from '$shared/types';
import type { ContentBlockGroup, RenderContentBlock } from '$lib/utils/messageParser';
import { classifyToolResults } from './tool-result-pairing';

export interface TurnAnswerSelection {
  activity: RenderContentBlock[];
  answer: RenderContentBlock[];
}

/** Rich output and action requests must remain visible, even before a later tool call. */
function isVisibleOutput(block: RenderContentBlock, standalone: ReadonlySet<unknown>): boolean {
  if (block.type === 'content_group') return false;
  if (block.type === 'tool_result') return standalone.has(block);
  return !['text', 'thinking', 'tool_use', 'plan'].includes(block.type);
}

function usefulAnswer(block: ContentBlock): boolean {
  if (block.type === 'text' || block.type === 'code') {
    return Boolean((block.text ?? block.content ?? '').trim());
  }
  if (block.type === 'image') return Boolean(block.data || block.dataTruncated);
  if (block.type === 'audio') return Boolean(block.data || block.transcript);
  if (block.type === 'video') return Boolean(block.source || block.data);
  if (block.type === 'file') return Boolean(block.data || block.attachmentId || block.fileName);
  return block.type === 'nav-link';
}

/** Later housekeeping must not hide the latest meaningful written response. */
export function getAnswerBoundary(blocks: readonly RenderContentBlock[]): {
  lastToolIndex: number;
  lastAnswerBlock: ContentBlock | null;
} {
  let latestToolIndex = -1;
  let lastToolIndex = -1;
  let lastAnswerBlock: ContentBlock | null = null;
  let leafIndex = 0;
  function visit(items: readonly RenderContentBlock[], reasoningPhase = false) {
    for (const block of items) {
      if (block.type === 'content_group') {
        visit(block.children, reasoningPhase || block.isReasoningPhase === true);
      } else {
        if (block.type === 'tool_use') latestToolIndex = leafIndex;
        else if (!reasoningPhase && usefulAnswer(block)) {
          lastAnswerBlock = block;
          lastToolIndex = latestToolIndex;
        }
        leafIndex += 1;
      }
    }
  }
  visit(blocks);
  return { lastToolIndex: lastAnswerBlock ? lastToolIndex : latestToolIndex, lastAnswerBlock };
}

/**
 * Select the latest written response, including prose inside authored groups.
 * Keep it visible while subsequent tools run, until newer output replaces it.
 * ACP thinking, rich output and late tool results can split a response into
 * several blocks; none is a new answer boundary.
 *
 * Reasoning-phase prose stays activity. Rich/action output remains visible
 * regardless of position. Groups with selected answer leaves are split without
 * changing source leaf identity or order; unchanged groups keep their identity.
 * The canonical transcript carries no reliable provider final-answer marker.
 */
export function selectTurnAnswer(blocks: readonly RenderContentBlock[]): TurnAnswerSelection {
  const { standaloneResults } = classifyToolResults(blocks);
  const { lastToolIndex } = getAnswerBoundary(blocks);
  let leafIndex = 0;

  function partition(
    items: readonly RenderContentBlock[],
    reasoningPhase = false,
  ): TurnAnswerSelection {
    const activity: RenderContentBlock[] = [];
    const answer: RenderContentBlock[] = [];
    for (const block of items) {
      if (block.type === 'content_group') {
        const selected = partition(
          block.children,
          reasoningPhase || block.isReasoningPhase === true,
        );
        if (selected.answer.length === 0) {
          activity.push(block);
          continue;
        }
        if (
          selected.activity.length === 0 &&
          !selected.answer.some((child) => isVisibleOutput(child, standaloneResults))
        ) {
          answer.push(block);
          continue;
        }
        if (selected.activity.length > 0) {
          activity.push({
            ...block,
            children: selected.activity as ContentBlockGroup['children'],
          });
        }
        answer.push(...selected.answer);
        continue;
      }

      const index = leafIndex++;
      if (
        isVisibleOutput(block, standaloneResults) ||
        (!reasoningPhase &&
          index > lastToolIndex &&
          block.type !== 'tool_use' &&
          block.type !== 'tool_result' &&
          block.type !== 'thinking' &&
          block.type !== 'plan')
      ) {
        answer.push(block);
      } else {
        activity.push(block);
      }
    }
    return { activity, answer };
  }

  return partition(blocks);
}
