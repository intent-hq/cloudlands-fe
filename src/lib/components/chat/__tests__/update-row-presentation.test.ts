import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  firstReadableLine,
  formatUpdateSenders,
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
});
