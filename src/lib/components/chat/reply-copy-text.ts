import type { AgentMessage } from '$shared/types';
import { parseSuggestedPromptsFromContentBlocks } from '$lib/utils/messageParser';
import { renderedBlockText } from './prepare-message-blocks';
import { deriveTurnFold } from './turn-fold';

/**
 * The text Copy puts on the clipboard for an agent reply: the final reply's
 * text blocks as markdown, one paragraph per block. The final reply is what
 * the "Worked for" fold leaves visible, so thinking, tool calls, tool results,
 * the prose between them and the suggested-prompts comment stay out. When the
 * turn has no folded work, every text block is the reply. Returns null when
 * the reply has no text, so the caller can fall back.
 */
export function replyCopyText(
  message: Pick<AgentMessage, 'contentBlocks' | 'metadata'>,
): string | null {
  const { contentBlocks } = parseSuggestedPromptsFromContentBlocks(message.contentBlocks ?? []);
  const fold = deriveTurnFold(contentBlocks, {
    enabled: true,
    isStreaming: false,
    metadata: message.metadata,
  });
  const text = contentBlocks
    .filter((block, index) => block.type === 'text' && !fold?.hidden.has(index))
    .map((block) => renderedBlockText(block).trim())
    .filter(Boolean)
    .join('\n\n');
  return text || null;
}
