import type { AgentMessage, ContentBlock } from '$shared/types';
import { RICH_CONTENT_IMAGE } from './rich-content-width.preview-fixtures';

export type ClosingAnswerCase =
  'closing' | 'no-change' | 'image' | 'question' | 'bookkeeping' | 'streaming';

const base = Date.parse('2026-12-04T15:00:00Z');
const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();

const pr = { type: 'pr_monitor_wake', repo: 'intent-hq/cloudlands-fe', prNumber: 4212 };
const hook = { type: 'hook_wake', hookId: 'shipped', hookName: 'Wait for shipped alpha' };
const script = (outcome: 'succeeded' | 'failed', run: string) => ({
  type: 'script_monitor_wake',
  source: 'system',
  scriptId: 'fe-verify',
  scriptName: 'Verify changed frontend files',
  workspaceId: 'chat-panel-operational-geometry',
  runId: run,
  monitorId: 'monitor-' + run,
  reason: 'finished',
  result: { outcome, exitCode: outcome === 'failed' ? 1 : 0, stoppedAt: at(0) },
});
const designer = {
  type: 'agent_message',
  fromAgentId: 'feed-designer',
  fromAgentName: 'Home feed designer',
};

function update(id: string, minutes: number, metadata: object, text: string): AgentMessage {
  return {
    id,
    role: 'user',
    timestamp: at(minutes),
    metadata: metadata as AgentMessage['metadata'],
    contentBlocks: [{ type: 'text', text }],
  };
}

function reply(
  id: string,
  minutes: number,
  text: string,
  options: { tools?: number; extra?: ContentBlock[]; streaming?: boolean } = {},
): AgentMessage {
  const blocks: ContentBlock[] = [];
  for (let index = 0; index < (options.tools ?? 0); index += 1) {
    const toolId = `${id}-tool-${index}`;
    blocks.push(
      { type: 'tool_use', id: toolId, name: 'bash', input: { command: 'gh pr checks 4212' } },
      { type: 'tool_result', id: toolId + '-result', tool_use_id: toolId, output: 'Completed.' },
    );
  }
  if (text) blocks.push({ type: 'text', text });
  blocks.push(...(options.extra ?? []));
  return {
    id,
    role: 'assistant',
    timestamp: at(minutes),
    contentBlocks: blocks,
    ...(options.streaming ? { isStreaming: true } : {}),
  };
}

const request = (text: string): AgentMessage => ({
  id: 'closing-request',
  role: 'user',
  timestamp: at(0),
  contentBlocks: [{ type: 'text', text }],
});

/** One request that receives updates, ending on each closing-answer case. */
export function createClosingAnswerHistory(kind: ClosingAnswerCase): AgentMessage[] {
  const opening = [
    request('Fix the empty state on the home feed and ship it.'),
    reply('closing-direct', 1, 'The fix is in PR #4212. I will watch its checks.', { tools: 3 }),
    update('closing-script', 6, script('succeeded', 'run-1'), 'Script finished.'),
    reply('closing-script-reply', 7, 'Checks are still running.', { tools: 1 }),
  ];
  const result = [
    update('closing-pr', 14, pr, '[PR monitor intent-hq/cloudlands-fe#4212] All checks passed.'),
    reply(
      'closing-pr-reply',
      15,
      'PR #4212 is green and ready for review. The empty state now shows your pinned workspaces instead of a blank panel.\n\n<!-- suggested-prompts\nMerge it|Merge PR #4212 now\n-->',
      { tools: 2 },
    ),
  ];
  switch (kind) {
    case 'closing':
      return [...opening, ...result];
    case 'no-change':
      return [
        ...opening,
        ...result,
        update(
          'closing-pr-again',
          22,
          pr,
          '[PR monitor intent-hq/cloudlands-fe#4212] Review requested.',
        ),
        reply(
          'closing-pr-again-reply',
          22,
          'No change; the PR is still green. Monitoring continues.',
        ),
      ];
    case 'image':
      return [
        ...opening,
        update(
          'closing-designer',
          10,
          designer,
          '[MESSAGE FROM AGENT Home feed designer (feed-designer)]\n\nBefore/after screenshots are attached.',
        ),
        reply('closing-designer-reply', 11, 'Here is the empty state before and after the fix.', {
          tools: 1,
          extra: [{ type: 'image', mimeType: 'image/png', data: RICH_CONTENT_IMAGE }],
        }),
        update('closing-script-2', 18, script('succeeded', 'run-2'), 'Script finished.'),
        reply('closing-script-2-reply', 18, 'Still running the remaining checks.'),
        ...result,
      ];
    case 'question':
      return [
        ...opening,
        update('closing-script-3', 9, script('failed', 'run-3'), 'Script failed.'),
        reply(
          'closing-script-3-reply',
          10,
          'The visual check fails only on the dark theme because the placeholder uses a hard-coded gray. Should I switch it to the muted token, or keep the gray and update the snapshot?',
          { tools: 2 },
        ),
        update('closing-hook', 16, hook, '[Background hook "Wait for shipped alpha"] Not yet.'),
        reply('closing-hook-reply', 16, 'Still waiting on the alpha build.'),
      ];
    case 'bookkeeping':
      return [
        request('Watch PR #4212 and tell me when it ships.'),
        reply('closing-direct', 1, 'Watching PR #4212. I will tell you when it ships.'),
        update('closing-script', 6, script('succeeded', 'run-1'), 'Script finished.'),
        reply('closing-script-reply', 6, 'Noted.'),
        update('closing-pr', 9, pr, '[PR monitor intent-hq/cloudlands-fe#4212] Checks running.'),
        reply('closing-pr-reply', 9, '', { tools: 1 }),
        update('closing-hook', 12, hook, '[Background hook "Wait for shipped alpha"] Not yet.'),
        reply('closing-hook-reply', 12, 'Still waiting on the alpha build.'),
      ];
    case 'streaming':
      return [
        ...opening,
        ...result,
        update('closing-hook', 30, hook, '[Background hook "Wait for shipped alpha"] Shipped.'),
        reply('closing-hook-reply', 30, 'Checking which alpha carries the fix', {
          tools: 1,
          streaming: true,
        }),
      ];
  }
}
