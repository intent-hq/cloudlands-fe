import flatstr from 'flatstr';
import type { ContentBlock } from '$shared/types';
import {
  parseAgentMessage,
  parseSuggestedPrompts,
  groupParsedBlocks,
  filterWorkspaceCardsCoveredByIds,
  type RenderBlock,
  type ContentBlockGroup,
  type RenderContentBlock,
} from '$lib/utils/messageParser';
import { AuggieTextParser } from '$lib/utils/auggie-text-parser';
import { renderedBlockText } from './prepare-message-blocks';

export type ParsedTextResult = {
  blocks: RenderBlock[];
  setupScript: { name: string; description: string; content: string } | null;
};

const STREAMING_PARSE_THROTTLE_MS = 120;
const MAX_CACHE_SIZE = 100;

/**
 * Per-component parsed-text helper for `StreamingMessageContent`.
 * Caches finalized (`isStreaming === false`) text blocks and intentionally
 * skips caching intermediate streaming prefixes.
 */
export function createStreamingTextParser() {
  const parsedTextCache = new Map<string, ParsedTextResult>();

  function parseTextBlock(
    text: string,
    workspaceId: string | undefined,
    streaming: boolean,
  ): ParsedTextResult {
    if (streaming) {
      const setupScript = AuggieTextParser.extractSetupScript(text);
      const { cleanedContent: contentWithoutSuggestions } = parseSuggestedPrompts(text);
      const parsed = parseAgentMessage(contentWithoutSuggestions, workspaceId, {
        isStreaming: true,
      });
      return { blocks: groupParsedBlocks(parsed), setupScript };
    }

    const cacheKey = JSON.stringify([workspaceId ?? null, false, flatstr(text)]);
    const cached = parsedTextCache.get(cacheKey);
    if (cached) return cached;

    const setupScript = AuggieTextParser.extractSetupScript(text);
    const { cleanedContent: contentWithoutSuggestions } = parseSuggestedPrompts(text);
    const parsed = parseAgentMessage(contentWithoutSuggestions, workspaceId, {
      isStreaming: false,
    });
    const result: ParsedTextResult = { blocks: groupParsedBlocks(parsed), setupScript };

    parsedTextCache.set(cacheKey, result);
    if (parsedTextCache.size > MAX_CACHE_SIZE) {
      const firstKey = parsedTextCache.keys().next().value;
      if (firstKey !== undefined) parsedTextCache.delete(firstKey);
    }
    return result;
  }

  function parseGroupedBlocks(
    nextGroupedBlocks: readonly RenderContentBlock[],
    workspaceId: string | undefined,
    streaming: boolean,
    bulkIds: ReadonlySet<string>,
  ): Map<string, ParsedTextResult> {
    const results = new Map<string, ParsedTextResult>();
    nextGroupedBlocks.forEach((block, index) => {
      if (block.type === 'text') {
        const textContent = renderedBlockText(block as ContentBlock);
        if (textContent) {
          const parsed = parseTextBlock(textContent, workspaceId, streaming);
          results.set(String(index), {
            ...parsed,
            blocks: filterWorkspaceCardsCoveredByIds(parsed.blocks, bulkIds),
          });
        }
      } else if (block.type === 'content_group') {
        const group = block as ContentBlockGroup;
        group.children.forEach((child, childIndex) => {
          if (child.type === 'text') {
            const textContent = child.text || (child as any).content || '';
            if (textContent) {
              const parsed = parseTextBlock(textContent, workspaceId, streaming);
              results.set(`${index}-${childIndex}`, {
                ...parsed,
                blocks: filterWorkspaceCardsCoveredByIds(parsed.blocks, bulkIds),
              });
            }
          }
        });
      }
    });
    return results;
  }

  return {
    parseGroupedBlocks,
    clear: () => parsedTextCache.clear(),
  };
}

export interface StreamingTextParseScheduleInput {
  groupedBlocks: readonly RenderContentBlock[];
  workspaceId: string | undefined;
  bulkProposalWorkspaceIds: ReadonlySet<string>;
}

function collectTextBlockStrings(blocks: readonly RenderContentBlock[]): string[] {
  const texts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      texts.push(renderedBlockText(block as ContentBlock));
    } else if (block.type === 'content_group') {
      for (const child of (block as ContentBlockGroup).children) {
        if (child.type === 'text') {
          texts.push(child.text || (child as any).content || '');
        }
      }
    }
  }
  return texts;
}

function isAppendOnlyTextDelta(previous: readonly string[], next: readonly string[]): boolean {
  if (previous.length === 0 || previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) {
    if (!next[i].startsWith(previous[i])) return false;
  }
  return true;
}

/**
 * Throttles append-only text-block parsing while streaming (~120ms), flushing
 * immediately on structural changes (block count, workspaceId, or non-append
 * text corrections), and resets cleanly when streaming stops.
 */
export function createStreamingTextParseScheduler(
  parser: ReturnType<typeof createStreamingTextParser>,
  onUpdate: (next: Map<string, ParsedTextResult>) => void,
) {
  let lastParseTime = -Infinity;
  let lastBlockCount = -1;
  let lastTexts: string[] = [];
  let lastGroupedRef: readonly RenderContentBlock[] | null = null;
  let lastWorkspaceId: string | undefined = undefined;
  let initialParsed: Map<string, ParsedTextResult> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: (() => void) | null = null;

  function cancel() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
    lastParseTime = -Infinity;
    lastBlockCount = -1;
    lastTexts = [];
    lastGroupedRef = null;
    lastWorkspaceId = undefined;
    initialParsed = null;
  }

  function executePending() {
    if (!pending) return;
    const run = pending;
    pending = null;
    lastParseTime = performance.now();
    run();
  }

  function flush() {
    if (!pending) return;
    const remaining = STREAMING_PARSE_THROTTLE_MS - (performance.now() - lastParseTime);
    if (remaining > 0) {
      timer = setTimeout(() => {
        timer = null;
        executePending();
      }, remaining);
      return;
    }
    executePending();
  }

  return {
    cancel,
    seedInitial(input: StreamingTextParseScheduleInput): Map<string, ParsedTextResult> {
      lastGroupedRef = input.groupedBlocks;
      lastWorkspaceId = input.workspaceId;
      lastBlockCount = input.groupedBlocks.length;
      lastTexts = collectTextBlockStrings(input.groupedBlocks);
      lastParseTime = performance.now();
      initialParsed = parser.parseGroupedBlocks(
        input.groupedBlocks,
        input.workspaceId,
        true,
        input.bulkProposalWorkspaceIds,
      );
      return initialParsed;
    },
    schedule(input: StreamingTextParseScheduleInput, ready: boolean) {
      if (input.groupedBlocks === lastGroupedRef && input.workspaceId === lastWorkspaceId) {
        if (!ready && initialParsed) {
          const seeded = initialParsed;
          initialParsed = null;
          onUpdate(seeded);
        }
        return;
      }
      const nextTexts = collectTextBlockStrings(input.groupedBlocks);
      const workspaceChanged = lastGroupedRef !== null && input.workspaceId !== lastWorkspaceId;
      const blockCountChanged =
        lastBlockCount >= 0 && input.groupedBlocks.length !== lastBlockCount;
      const isCorrection = lastTexts.length > 0 && !isAppendOnlyTextDelta(lastTexts, nextTexts);

      pending = () => {
        lastGroupedRef = input.groupedBlocks;
        lastWorkspaceId = input.workspaceId;
        lastBlockCount = input.groupedBlocks.length;
        lastTexts = nextTexts;
        initialParsed = null;
        onUpdate(
          parser.parseGroupedBlocks(
            input.groupedBlocks,
            input.workspaceId,
            true,
            input.bulkProposalWorkspaceIds,
          ),
        );
      };

      if (blockCountChanged || workspaceChanged || isCorrection) {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        lastParseTime = -Infinity;
        executePending();
      } else if (timer === null) {
        flush();
      }
    },
  };
}
