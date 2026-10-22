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

/**
 * Select every output leaf after the last tool leaf, including answer prose
 * inside authored groups. ACP thinking, rich output and late tool results can
 * split an answer into several blocks; none is a new answer boundary.
 *
 * Reasoning-phase prose stays activity. Rich/action output remains visible
 * regardless of position. Groups with selected answer leaves are split without
 * changing source leaf identity or order; unchanged groups keep their identity.
 * The canonical transcript carries no reliable provider final-answer marker.
 */
export function selectTurnAnswer(blocks: readonly RenderContentBlock[]): TurnAnswerSelection {
  const { standaloneResults } = classifyToolResults(blocks);
  let lastToolIndex = -1;
  let leafIndex = 0;
  function findLastTool(items: readonly RenderContentBlock[]) {
    for (const block of items) {
      if (block.type === 'content_group') {
        findLastTool(block.children);
      } else {
        if (block.type === 'tool_use') lastToolIndex = leafIndex;
        leafIndex += 1;
      }
    }
  }
  findLastTool(blocks);
  leafIndex = 0;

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
