import type { AgentMessage } from '$shared/types';

const at = (minute: number, second = 0) =>
  new Date(Date.UTC(2026, 11, 4, 12, minute, second)).toISOString();

const OAUTH =
  'Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh. This is usually transient; retry in a minute, and if it persists close other Claude Code processes or sign in again';

const REFUSAL =
  "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations. Claude Code can't respond to this message with Opus 5.5.\n\nTry rephrasing the request in a new session or change your model.\n\nLearn more: https://support.claude.com/en/articles/8106465\n\nDetails: `[reasoning_extraction]`\n\nRequest ID: req_011ChdPXJjhQjq4Kcdu2vXmU\n\nMessage ID: msg_011ChdPXK43Z3oNNhyBNAZ8rThis request was blocked as it seems to violate Anthropic's Terms of Service restrictions on reverse engineering or duplicating model outputs. To learn more, visit https://www.anthropic.com/legal/commercial-terms.";

const INTERRUPTED =
  'The previous turn was interrupted because the harness shut down. Continuing below.';

function tool(id: string, command: string) {
  return [
    {
      type: 'tool_use' as const,
      id,
      name: 'Bash',
      input: { command, description: command },
    },
    { type: 'tool_result' as const, tool_use_id: id, content: 'ok' },
  ];
}

const echo = (seq: number, minute: number): AgentMessage => ({
  id: `oauth-echo-${seq}`,
  seq,
  role: 'assistant',
  timestamp: at(minute),
  contentBlocks: [{ type: 'text', text: OAUTH }],
});
const failure = (seq: number, minute: number): AgentMessage => ({
  id: `oauth-failure-${seq}`,
  seq,
  role: 'system',
  timestamp: at(minute, 1),
  contentBlocks: [
    {
      type: 'text',
      text: `internal error: session/prompt failed: JSON-RPC error -32603: Internal error: ${OAUTH}: {"errorKind":"server_error"}`,
      meta: { kind: 'turn-failure' },
    },
  ],
});
const interruption = (seq: number, minute: number): AgentMessage => ({
  id: `interrupted-${seq}`,
  seq,
  role: 'system',
  timestamp: at(minute),
  contentBlocks: [{ type: 'text', text: INTERRUPTED, meta: { kind: 'interruption' } }],
});
const resume = (seq: number, minute: number): AgentMessage => ({
  id: `resume-${seq}`,
  seq,
  role: 'user',
  timestamp: at(minute, 2),
  metadata: { type: 'resume_continuation', source: 'system' },
  contentBlocks: [
    {
      type: 'text',
      text: 'You were interrupted for about 8 seconds due to a harness shutdown and restart. Continue where you left off.',
    },
  ],
});

/** Real failure and system-notice shapes from the chat audit, in one transcript. */
export function createFailureNoticeHistory(): AgentMessage[] {
  return [
    {
      id: 'refusal-request',
      seq: 1,
      role: 'user',
      timestamp: at(0),
      contentBlocks: [{ type: 'text', text: 'go on' }],
    },
    {
      id: 'refusal-reply',
      seq: 2,
      role: 'assistant',
      timestamp: at(1),
      metadata: {
        turnStartedAt: at(0, 1),
        turnEndedAt: at(0, 20),
        finishReason: 'refusal',
      },
      contentBlocks: [
        ...tool('refusal-tool', 'pnpm exec playwright test condensed'),
        { type: 'text', text: REFUSAL },
      ],
    },
    {
      id: 'not-found-request',
      seq: 3,
      role: 'user',
      timestamp: at(2),
      contentBlocks: [{ type: 'text', text: 'Should agents be able to link to agents in chat?' }],
    },
    {
      id: 'not-found-reply',
      seq: 4,
      role: 'assistant',
      timestamp: at(3),
      metadata: { turnStartedAt: at(2, 1), turnEndedAt: at(2, 21) },
      contentBlocks: [
        ...tool('not-found-tool', 'rg -n "intent://local/" packages'),
        { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
      ],
    },
    {
      id: 'browser-error-request',
      seq: 5,
      role: 'user',
      timestamp: at(4),
      contentBlocks: [
        { type: 'text', text: 'Cannot connect to localhost:54952. The server may not be running.' },
      ],
    },
    echo(6, 5),
    failure(7, 5),
    echo(8, 6),
    failure(9, 6),
    echo(10, 7),
    failure(11, 7),
    {
      id: 'retried-work',
      seq: 12,
      role: 'assistant',
      timestamp: at(18),
      contentBlocks: [
        { type: 'text', text: "The app tab can't reach the sandbox. Checking whether it stopped." },
        ...tool('retry-tool-1', 'make sandbox-status'),
        ...tool('retry-tool-2', 'curl -s http://127.0.0.1:7888/__sandbox/health'),
        ...tool('retry-tool-3', 'make dev-sandbox-app'),
        {
          type: 'text',
          text: "Your app tab couldn't connect because the sandbox server had stopped. It's running again.",
        },
      ],
    },
    {
      id: 'switch-request',
      seq: 13,
      role: 'user',
      timestamp: at(20),
      contentBlocks: [{ type: 'text', text: 'Keep going with Opus.' }],
    },
    {
      id: 'model-switch',
      seq: 14,
      role: 'system',
      timestamp: at(20, 1),
      metadata: {
        type: 'model_changed',
        from: 'gpt-6.1-sol',
        to: 'opus',
        fromProvider: 'codex',
        toProvider: 'claude-code',
      },
      contentBlocks: [{ type: 'text', text: 'Model changed' }],
    },
    interruption(15, 21),
    resume(16, 21),
    {
      id: 'resumed-work',
      seq: 17,
      role: 'assistant',
      timestamp: at(30),
      contentBlocks: [
        ...tool('resume-tool-1', 'git status --short'),
        ...tool('resume-tool-2', 'pnpm run check'),
        {
          type: 'text',
          text: 'The checks pass on the switched model, and the branch is clean.',
        },
      ],
    },
  ];
}
