import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  firstReadableLine,
  formatUpdateSenders,
  getEventWakeSummary,
  getUpdateRowPresentation,
  unwrapQuotes,
} from '../event-wake-summary';

function message(metadata: AgentMessage['metadata'], text: string): AgentMessage {
  return {
    id: 'input',
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: '2026-12-03T18:47:00Z',
    metadata,
  };
}

describe('firstReadableLine', () => {
  it.each([
    ['## Summary\n\nDashboard copy is merged.', 'Dashboard copy is merged.'],
    ['# M2.2 done: pairing works\n\nDetails follow.', 'M2.2 done: pairing works'],
    ['## Summary', 'Summary'],
    ['![Shot](a.png)\n\n- **Removed:** the date', 'Removed: the date'],
    ['> See [the PR](https://x.test) now', 'See the PR now'],
    ['Report: Release notes are ready.', 'Release notes are ready.'],
    ['“Recovery screens”', 'Recovery screens'],
  ])('reads %j as %j', (text, line) => {
    expect(firstReadableLine(text)).toBe(line);
  });

  it('has no line for blank or image-only text', () => {
    expect(firstReadableLine('  \n')).toBeUndefined();
    expect(firstReadableLine('![Only](a.png)')).toBeUndefined();
  });
});

describe('unwrapQuotes', () => {
  it('drops quotes that wrap the whole label, never inner ones', () => {
    expect(unwrapQuotes('“Recovery screens CT capture”')).toBe('Recovery screens CT capture');
    expect(unwrapQuotes('"Deploy"')).toBe('Deploy');
    expect(unwrapQuotes('Updated "Plan"')).toBe('Updated "Plan"');
    expect(unwrapQuotes('"A" and "B"')).toBe('"A" and "B"');
  });
});

describe('formatUpdateSenders', () => {
  it('names up to two senders and counts the rest', () => {
    expect(formatUpdateSenders(['L1'])).toBe('L1');
    expect(formatUpdateSenders(['L1', 'M2.2', 'L1'])).toBe('L1, M2.2');
    expect(formatUpdateSenders(['L1', 'M2.2', 'PR', 'Hook'])).toBe('L1, M2.2 +2');
    expect(formatUpdateSenders(['', ' '])).toBe('');
  });
});

describe('getUpdateRowPresentation', () => {
  it('reads an agent message past its sender header', () => {
    const header = '[MESSAGE FROM AGENT L1 Coordination (daily-coordinator)]\n\n';
    expect(
      getUpdateRowPresentation(
        message(
          {
            type: 'agent_message',
            fromAgentId: 'daily-coordinator',
            fromAgentName: 'L1 Coordination',
          },
          header + '## Summary\n\nDashboard copy is merged.',
        ),
      ),
    ).toEqual({ sender: 'L1 Coordination', preview: 'Dashboard copy is merged.' });
  });

  it('never names an agent by its id', () => {
    expect(
      getUpdateRowPresentation(
        message(
          {
            type: 'agent_message',
            fromAgentId: 'agent-0a1b2c3d-1111-2222-3333-444455556666',
            fromAgentName: 'agent-0a1b2c3d-1111-2222-3333-444455556666',
          },
          'Done.',
        ),
      ).sender,
    ).toBeUndefined();
  });

  it('unquotes a hook name and previews its body', () => {
    expect(
      getUpdateRowPresentation(
        message(
          { type: 'hook_wake', hookId: 'capture', hookName: '“Recovery capture”' },
          'Capture finished: 14 of 14 match.',
        ),
      ),
    ).toEqual({ sender: 'Recovery capture', preview: 'Capture finished: 14 of 14 match.' });
  });

  it('names a PR by its title, or by repo and number with its first line', () => {
    const pr = {
      type: 'pr_monitor_wake',
      monitorId: 'm',
      repo: 'intent-hq/intent',
      prNumber: 5378,
    };
    const titled = getUpdateRowPresentation(
      message(
        pr,
        '[PR monitor intent-hq/intent#5378] 1 change detected on "fix: keep the cursor" (https://x.test):\n- all checks passed (3)\n\nWhere the PR stands now:\n- ok',
      ),
    );
    expect(titled.sender).toBe('fix: keep the cursor');
    expect(titled.preview).toContain('#5378');
    expect(
      getUpdateRowPresentation(message(pr, '[PR monitor intent-hq/intent#5378] The PR changed.')),
    ).toEqual({ sender: 'intent-hq/intent #5378', preview: 'The PR changed.' });
  });

  it('previews a script by its outcome', () => {
    expect(
      getUpdateRowPresentation(
        message(
          {
            type: 'script_monitor_wake',
            source: 'system',
            scriptId: 'build',
            scriptName: 'Build',
            workspaceId: 'w',
            runId: 'r',
            monitorId: 'm',
            reason: 'finished',
            result: { outcome: 'failed', exitCode: 1, stoppedAt: '2026-12-03T18:47:00Z' },
          },
          'Build failed.',
        ),
      ),
    ).toEqual({ sender: 'Build', preview: 'Failed' });
  });

  it("previews an agent's report, not its event label", () => {
    const data = { agentId: 'notes', agentName: 'Release notes', report: '## Notes\n\nReady.' };
    expect(
      getUpdateRowPresentation(
        message(
          {
            type: 'event_notification',
            eventTypes: ['agent:reportToParent', 'agent:idle'],
            events: [
              { type: 'agent:reportToParent', data },
              { type: 'agent:idle', data: { agentId: 'notes', agentName: 'Release notes' } },
            ],
          },
          '[WORKSPACE EVENTS] Child agent reported.',
        ),
      ),
    ).toEqual({ sender: 'Release notes', preview: 'Ready.' });
  });

  it('summarizes an event burst by category instead of a bare count', () => {
    const events = Array.from({ length: 6 }, (_, index) => ({
      type: index % 2 ? 'file:changed' : 'task:updated',
      data: {},
    }));
    expect(
      getUpdateRowPresentation(
        message(
          { type: 'event_notification', eventTypes: events.map((e) => e.type), events },
          '[WORKSPACE EVENTS] 6 events.',
        ),
      ),
    ).toEqual({ sender: 'Events', preview: 'File changes & task updates' });
  });

  it('leaves human input alone', () => {
    expect(getUpdateRowPresentation(message(undefined, 'Hello'))).toEqual({});
  });

  it('names a verified lineage message by sender and workspace title and strips its header', () => {
    const fromAgentId = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';
    const fromAgentName = 'Builder, workspace amber-falcon "Fix login"';
    const lineage = message(
      {
        type: 'lineage_message',
        fromAgentId,
        fromAgentName,
        fromWorkspaceId: 'amber-falcon',
        senderVerified: true,
      },
      `[MESSAGE FROM AGENT ${fromAgentName} (${fromAgentId})]\n\nPlease kill the runner PID 471388.`,
    );
    expect(
      getUpdateRowPresentation(lineage, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'calm-meadow',
        workspaceTitle: (id) => (id === 'amber-falcon' ? 'Fix login redirect loop' : undefined),
      }),
    ).toEqual({
      sender: 'Builder (Fix login redirect loop)',
      preview: 'Please kill the runner PID 471388.',
    });
    expect(
      getEventWakeSummary(lineage, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'calm-meadow',
        workspaceTitle: (id) => (id === 'amber-falcon' ? 'Fix login redirect loop' : undefined),
      }),
    ).toBe('Builder (Fix login redirect loop) sent a message');

    // Falls back to the stamped workspace title when the workspace is not in the live list.
    expect(
      getUpdateRowPresentation(lineage, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'calm-meadow',
      }),
    ).toEqual({
      sender: 'Builder (Fix login)',
      preview: 'Please kill the runner PID 471388.',
    });

    // Pure call without store confirmation still parses the agent name cleanly without leaking workspace syntax.
    expect(getUpdateRowPresentation(lineage)).toEqual({
      sender: 'Builder',
      preview: 'Please kill the runner PID 471388.',
    });
  });

  it('withholds the workspace title for unconfirmed lineage messages', () => {
    const fromAgentId = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';
    const fromAgentName = 'Builder, workspace amber-falcon "Fix login"';
    const base = {
      type: 'lineage_message',
      fromAgentId,
      fromAgentName,
      fromWorkspaceId: 'amber-falcon',
      senderVerified: true,
    };
    const body = `[MESSAGE FROM AGENT ${fromAgentName} (${fromAgentId})]\n\nCheck this run.`;

    // Missing daemon capability.
    expect(
      getUpdateRowPresentation(message(base, body), {
        lineageSenderVerified: false,
        conversationWorkspaceId: 'calm-meadow',
        workspaceTitle: () => 'Fix login redirect loop',
      }),
    ).toEqual({ sender: fromAgentName, preview: 'Check this run.' });

    // Missing per-message senderVerified marker (stored before the daemon fix).
    expect(
      getUpdateRowPresentation(message({ ...base, senderVerified: undefined }, body), {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'calm-meadow',
        workspaceTitle: () => 'Fix login redirect loop',
      }),
    ).toEqual({ sender: fromAgentName, preview: 'Check this run.' });

    // Same workspace cannot claim cross-workspace lineage.
    expect(
      getUpdateRowPresentation(message(base, body), {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'amber-falcon',
        workspaceTitle: () => 'Fix login redirect loop',
      }),
    ).toEqual({ sender: fromAgentName, preview: 'Check this run.' });
  });

  it('normalizes chief_message senders to the Assistant title and strips the sender header', () => {
    const chiefId = 'agent-chief-1';
    const chief = message(
      {
        type: 'chief_message',
        fromAgentId: chiefId,
        fromAgentName: 'Chief of Staff',
        fromWorkspaceId: '__chief__',
        sourceMessageId: 'msg-1',
        sourceUrl: `intent://local/__chief__/agent/${chiefId}/message/msg-1`,
      },
      `[MESSAGE FROM AGENT Chief of Staff (${chiefId})]\n\nPlease summarize the latest PR checks.`,
    );
    expect(getUpdateRowPresentation(chief)).toEqual({
      sender: 'Assistant',
      preview: 'Please summarize the latest PR checks.',
    });
    expect(getEventWakeSummary(chief)).toBe('Assistant sent a message');
    expect(
      getUpdateRowPresentation(
        message({ type: 'chief_message', fromAgentId: chiefId }, 'Follow up on the release.'),
      ),
    ).toEqual({
      sender: 'Assistant',
      preview: 'Follow up on the release.',
    });
  });
});
