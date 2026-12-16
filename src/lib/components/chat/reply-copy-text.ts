import type { AgentMessage } from '$shared/types';
import type { RenderContentBlock } from '$lib/utils/messageParser';
import { selectTurnAnswer } from './answer-selection';
import { groupMessageBlocks } from './operational-run-collapse';
import { prepareMessageBlocks, renderedBlockText } from './prepare-message-blocks';

const leafTexts = (blocks: readonly RenderContentBlock[]): string[] =>
  blocks.flatMap((block) =>
    block.type === 'content_group'
      ? leafTexts(block.children)
      : block.type === 'text'
        ? [renderedBlockText(block).trim()]
        : [],
  );

/**
 * The text Copy puts on the clipboard for an agent reply: the answer's text
 * blocks as markdown, one paragraph per block. The blocks go through the
 * renderer's preparation and grouping, so authored `<group:…>` sections and
 * inline thinking become blocks and suggested prompts are removed. The answer
 * is the selection the chat shows outside "Worked for": thinking, tool calls,
 * tool results and the prose before the last tool call stay out. Returns null
 * when the answer has no text, so the caller can fall back.
 */
export function replyCopyText(message: Pick<AgentMessage, 'contentBlocks'>): string | null {
  const blocks = groupMessageBlocks(
    prepareMessageBlocks(message.contentBlocks ?? [], { role: 'assistant', isStreaming: false }),
    false,
    true,
  );
  const text = leafTexts(selectTurnAnswer(blocks).answer).filter(Boolean).join('\n\n');
  return text || null;
}
