import type { ContentBlock } from '$shared/types';
import type { RenderContentBlock } from '$lib/utils/messageParser';
import { selectTurnAnswer } from './answer-selection';
import { isFailureEchoBlock } from './failure-transcript';
import { groupMessageBlocks } from './operational-run-collapse';
import { prepareMessageBlocks, renderedBlockText } from './prepare-message-blocks';

const leafTexts = (blocks: readonly RenderContentBlock[]): string[] =>
  blocks.flatMap((block) =>
    block.type === 'content_group'
      ? leafTexts(block.children)
      : block.type === 'text' && !isFailureEchoBlock(block)
        ? [renderedBlockText(block).trim()]
        : [],
  );

/**
 * The text Copy puts on the clipboard for an agent reply: the answer's text
 * blocks as markdown, one paragraph per block. Pass the content and the
 * reasoning-as-text choice the renderer uses. The blocks go through its
 * preparation and grouping, so authored `<group:…>` sections and inline
 * thinking become blocks, suggested prompts are removed, and reasoning the
 * chat shows as prose counts as reply text. The answer
 * is the selection the chat shows outside "Worked for": thinking, tool calls,
 * tool results and the prose before the last tool call stay out. Returns null
 * when the answer has no text, so the caller can fall back.
 */
export function replyCopyText(
  content: readonly ContentBlock[],
  { reasoningAsText = false }: { reasoningAsText?: boolean } = {},
): string | null {
  const blocks = groupMessageBlocks(
    prepareMessageBlocks(content, { role: 'assistant', isStreaming: false, reasoningAsText }),
    false,
    true,
  );
  const text = leafTexts(selectTurnAnswer(blocks).answer).filter(Boolean).join('\n\n');
  return text || null;
}
