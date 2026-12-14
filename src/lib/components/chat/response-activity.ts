import type { AgentMessage, ContentBlock } from '$shared/types';
import type { RenderContentBlock } from '$lib/utils/messageParser';
import { getAnswerBoundary, selectTurnAnswer } from './answer-selection';
import { isFailureEchoBlock } from './failure-transcript';
import { groupMessageBlocks } from './operational-run-collapse';
import { prepareMessageBlocks } from './prepare-message-blocks';
import { classifyToolResults } from './tool-result-pairing';
import { resolveFinishReasonNotice, shouldShowStoppedIndicator } from './message-display-utils';
import { isAutomaticMessage } from './event-wake-summary';

interface ResponseActivitySegment {
  wakeMessage: AgentMessage | null;
  messages: AgentMessage[];
  activityBlocks: ContentBlock[];
}

export function getResponseActivityKey(responseKey: string, wakeId?: string): string {
  return wakeId ? `${responseKey}:wake:${wakeId}` : responseKey;
}

export interface ResponseActivity {
  answerMessageId: string | null;
  latestToolMessageId: string | null;
  activityBlocks: ContentBlock[];
  segments: ResponseActivitySegment[];
  /** Short projections of folded public replies, keyed by the original wake. */
  wakeReplyPreviews: ReadonlyMap<string, string>;
  /** Original wrappers that retain visible output or a status/error notice. */
  visibleMessageIds: ReadonlySet<string>;
}

function leaves(blocks: readonly RenderContentBlock[]): ContentBlock[] {
  return blocks.flatMap((block) =>
    block.type === 'content_group' ? leaves(block.children) : [block],
  );
}

function publicProse(blocks: readonly RenderContentBlock[]): ContentBlock[] {
  return blocks.flatMap((block) => {
    if (block.type === 'content_group')
      return block.isReasoningPhase ? [] : publicProse(block.children);
    return block.type === 'text' && (block.text ?? block.content ?? '').trim() ? [block] : [];
  });
}

/** Output that remains visible even when its message is an older response update. */
function persistentOutput(blocks: readonly RenderContentBlock[]): Set<ContentBlock> {
  const { standaloneResults } = classifyToolResults(blocks);
  return new Set(
    leaves(blocks).filter((block) => {
      if (block.bodyOmitted === true) return false;
      if (block.type === 'tool_result') return standaloneResults.has(block);
      return !['text', 'thinking', 'tool_use', 'plan'].includes(block.type);
    }),
  );
}

/**
 * Select leaves by identity against the raw normalized renderer blocks. Callers
 * retain every original message and block path; only leaf visibility changes.
 */
/** Whether a block, or any child of a group, is among a collapsed response's visible leaves. */
export function isVisibleResponseBlock(
  block: RenderContentBlock,
  visible: ReadonlySet<ContentBlock> | undefined,
): boolean {
  if (block.type !== 'content_group' && isFailureEchoBlock(block)) return false;
  if (!visible) return true;
  return block.type === 'content_group'
    ? block.children.some((child) => isVisibleResponseBlock(child, visible))
    : visible.has(block);
}

export function getResponseVisibleLeaves(
  blocks: readonly RenderContentBlock[],
  isAnswerMessage: boolean,
  previewLatestTool = false,
): ReadonlySet<ContentBlock> {
  const flat = leaves(blocks);
  const visible = persistentOutput(blocks);
  if (isAnswerMessage) {
    for (const block of leaves(selectTurnAnswer(blocks).answer)) visible.add(block);
  }
  if (previewLatestTool) {
    const latestTool = flat.findLast((block) => block.type === 'tool_use');
    if (latestTool) visible.add(latestTool);
  }
  return new Set(flat.filter((block) => visible.has(block)));
}

function activityLeaves(
  blocks: readonly RenderContentBlock[],
  visible: ReadonlySet<ContentBlock>,
): ContentBlock[] {
  return blocks.flatMap((block): ContentBlock[] => {
    if (block.type !== 'content_group') return visible.has(block) ? [] : [block];
    const children = activityLeaves(block.children, visible);
    if (children.length === 0) return [];
    const heading: ContentBlock[] = block.name.trim()
      ? [
          {
            type: 'text',
            text: `**${block.name.trim()}**`,
            metadata: { turnActivityHeading: true },
          },
        ]
      : [];
    return [...heading, ...children];
  });
}

function hasVisibleNotice(message: AgentMessage): boolean {
  return (
    message.role === 'system' ||
    Boolean(message.error) ||
    shouldShowStoppedIndicator({ message, isStreaming: !!message.isStreaming }) ||
    (!message.isStreaming && resolveFinishReasonNotice(message) !== undefined)
  );
}

/**
 * Summarize an entire human response without joining or rewriting its messages.
 * Wake headers retain their original positions; older replies stay in activity.
 * The latest meaningful output remains visible across subsequent tool activity.
 * Older rich/action output stays exposed independently of answer selection.
 */
export function getResponseActivity(
  messages: readonly AgentMessage[],
  {
    workspaceId,
    isStreaming = false,
    reasoningAsText = false,
    previewLatestTool = true,
    foldProgressText = false,
    truncatedAtEnd = false,
  }: {
    workspaceId?: string;
    isStreaming?: boolean;
    reasoningAsText?: boolean;
    previewLatestTool?: boolean;
    /** Condensed replies keep active or interrupted prose with the work that produced it. */
    foldProgressText?: boolean;
    /** Newer assistant/tool rows of this reply were pruned below the detached window. */
    truncatedAtEnd?: boolean;
  } = {},
): ResponseActivity {
  let segment = 0;
  const segments: ResponseActivitySegment[] = [
    { wakeMessage: null, messages: [], activityBlocks: [] },
  ];
  const wakeIds = new Map<number, string>();
  const normalized = messages.flatMap((message) => {
    if (isAutomaticMessage(message)) {
      segment += 1;
      wakeIds.set(segment, message.id);
      segments.push({ wakeMessage: message, messages: [], activityBlocks: [] });
      return [];
    }
    segments[segment].messages.push(message);
    if (message.role !== 'assistant') return [];
    return [
      {
        message,
        segment,
        blocks: groupMessageBlocks(
          prepareMessageBlocks(message.contentBlocks ?? [], {
            role: message.role,
            workspaceId,
            isStreaming: !!message.isStreaming,
            reasoningAsText,
          }),
          !!message.isStreaming,
          false,
        ),
      },
    ];
  });

  const allBlocks = normalized.flatMap(({ blocks }) => blocks);
  const persistent = persistentOutput(allBlocks);
  const interrupted = normalized.at(-1)?.message.metadata?.interrupted === true;
  const showAnswer = !foldProgressText || (!isStreaming && !interrupted && !truncatedAtEnd);
  const selected = new Set(showAnswer ? leaves(selectTurnAnswer(allBlocks).answer) : []);
  const owners = new Map<ContentBlock, string>();
  for (const { message, blocks } of normalized) {
    for (const block of leaves(blocks)) owners.set(block, message.id);
  }
  const { lastAnswerBlock: lastResponseAnswer } = getAnswerBoundary(allBlocks);
  const answerMessageId =
    showAnswer && lastResponseAnswer ? (owners.get(lastResponseAnswer) ?? null) : null;
  const repliesByWake = new Map<string, RenderContentBlock[]>();
  for (const entry of normalized) {
    const wakeId = wakeIds.get(entry.segment);
    if (!wakeId) continue;
    const blocks = repliesByWake.get(wakeId) ?? [];
    blocks.push(...entry.blocks);
    repliesByWake.set(wakeId, blocks);
  }
  // An unanswered wake must not revive a tool from an earlier completed run.
  const liveBlocks = normalized
    .filter((entry) => entry.segment === segment)
    .flatMap(({ blocks }) => blocks);
  const { lastAnswerBlock } = getAnswerBoundary(liveBlocks);
  const flat = leaves(liveBlocks);
  const lastOutputIndex = flat.findLastIndex(
    (block) => block === lastAnswerBlock || persistent.has(block),
  );
  const lastToolIndex = isStreaming ? flat.findLastIndex((block) => block.type === 'tool_use') : -1;
  const latestTool = lastToolIndex > lastOutputIndex ? flat[lastToolIndex] : null;
  const latestToolMessageId = latestTool ? (owners.get(latestTool) ?? null) : null;
  const visibleLeavesByMessageId = new Map(
    normalized.map(({ message, blocks }) => [
      message.id,
      new Set(
        leaves(blocks).filter(
          (block) =>
            (previewLatestTool && block === latestTool) ||
            persistent.has(block) ||
            (message.id === answerMessageId && selected.has(block)),
        ),
      ),
    ]),
  );
  const wakeReplyPreviews = new Map<string, string>();
  const isFolded = (block: ContentBlock) =>
    !visibleLeavesByMessageId.get(owners.get(block) ?? '')?.has(block);
  for (const [wakeId, blocks] of repliesByWake) {
    const selectedProse = publicProse(selectTurnAnswer(blocks).answer).filter(isFolded);
    const prose = selectedProse.length ? selectedProse : publicProse(blocks).filter(isFolded);
    const lastProse = prose.at(-1);
    const sourceId = lastProse ? owners.get(lastProse) : undefined;
    if (!sourceId) continue;
    const preview = prose
      .filter((block) => owners.get(block) === sourceId)
      .map((block) => block.text ?? block.content ?? '')
      .join('\n\n')
      .trim();
    if (preview) wakeReplyPreviews.set(wakeId, preview);
  }
  const visibleMessageIds = new Set(
    messages
      .filter(
        (message) =>
          isAutomaticMessage(message) ||
          (visibleLeavesByMessageId.get(message.id)?.size ?? 0) > 0 ||
          hasVisibleNotice(message),
      )
      .map((message) => message.id),
  );
  for (const { message, blocks, segment } of normalized) {
    segments[segment].activityBlocks.push(
      ...activityLeaves(blocks, visibleLeavesByMessageId.get(message.id)!),
    );
  }
  const activityBlocks = segments.flatMap(({ activityBlocks }) => activityBlocks);
  return {
    answerMessageId,
    latestToolMessageId,
    activityBlocks,
    segments,
    wakeReplyPreviews,
    visibleMessageIds,
  };
}
