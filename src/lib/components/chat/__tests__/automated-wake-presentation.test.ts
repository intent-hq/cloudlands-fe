import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  collapseAgentEventsForTitle,
  getAgentEventWakeSummary,
  getEventWakeSummary,
} from '../event-wake-summary';
import {
  formatScriptMonitorWakeSummary,
  getAutomatedWakePresentation,
  getScriptMonitorWakeSummary,
} from '../automated-wake-presentation';

function message(text: string, metadata?: Record<string, unknown>): AgentMessage {
  return {
    id: 'wake-1',
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: new Date('2026-08-14T00:00:00.000Z'),
    ...(metadata ? { metadata } : {}),
  };
}

describe('delivered event descriptions', () => {
  it('keeps a delivered completion distinct from a report or a later failure', () => {
    const original = message('The report mentions a failed check.', {
      type: 'event_notification',
      events: [{ type: 'agent:idle', data: { agentName: 'Review conversation' } }],
    });
    expect(getEventWakeSummary(original)).toBe('Review conversation finished');
    expect(
      getEventWakeSummary(
        message('The checks are complete.', {
          type: 'event_notification',
          events: [{ type: 'agent:reportToParent', data: { agentName: 'Review conversation' } }],
        }),
      ),
    ).toBe('Review conversation sent a message');
    expect(
      getEventWakeSummary(
        message('The agent has recovered now.', {
          type: 'event_notification',
          events: [{ type: 'agent:failed', data: { agentName: 'Review conversation' } }],
        }),
      ),
    ).toBe('Review conversation failed');
    expect(getEventWakeSummary(original)).toBe('Review conversation finished');
  });

  it('uses persisted block metadata and hides machine identities', () => {
    const restored = message('An agent update.');
    restored.contentBlocks = [
      {
        type: 'text',
        text: 'An agent update.',
        messageMetadata: {
          type: 'event_notification',
          events: [
            {
              type: 'agent:failed',
              data: { agentName: 'agent-838bf4fd-584d-43a9-9fcc-89e136744b35' },
            },
          ],
        },
      },
    ];
    expect(getEventWakeSummary(restored)).toBe('Agent failed');
    expect(
      getEventWakeSummary({ ...restored, metadata: { fromPrincipalId: 'human' } }),
    ).toBeUndefined();
    expect(getEventWakeSummary({ ...restored, role: 'assistant' })).toBeUndefined();
  });

  it('retains legacy completion/report actions without copying the report body', () => {
    const prefix =
      '[WORKSPACE EVENTS] Child agent Review conversation (agent-838bf4fd-584d-43a9-9fcc-89e136744b35)';
    expect(getEventWakeSummary(message(`${prefix} completed. Report: The build failed.`))).toBe(
      'Review conversation completed',
    );
    expect(getEventWakeSummary(message(`${prefix} reported. Report: The build passed.`))).toBe(
      'Review conversation sent a message',
    );
  });

  it('describes direct messages and safely falls back for unfamiliar events', () => {
    expect(
      getEventWakeSummary(
        message('The report body.', { type: 'agent_message', fromAgentName: 'Build reviewer' }),
      ),
    ).toBe('Build reviewer sent a message');
    expect(
      getEventWakeSummary(
        message('New event.', {
          type: 'event_notification',
          events: [{ type: 'future:event', data: {} }],
        }),
      ),
    ).toBe('Subscription update');
    expect(
      getEventWakeSummary(
        message('New agent event.', {
          type: 'event_notification',
          events: [{ type: 'agent:future', data: { agentName: 'Build reviewer' } }],
        }),
      ),
    ).toBe('Subscription update');
    expect(
      getEventWakeSummary(
        message('Event restored without its data.', {
          type: 'event_notification',
          eventTypes: ['agent:failed'],
          events: [],
        }),
      ),
    ).toBe('Agent failed');
  });
});

describe('one title per agent in a wake', () => {
  type Event = { type: string; data: Record<string, unknown> };
  const wake = (...events: Event[]) =>
    getEventWakeSummary(message('Agent update.', { type: 'event_notification', events }));
  const designer = { agentId: 'agent-designer', agentName: 'Visual redesign' };
  const reviewer = { agentId: 'agent-reviewer', agentName: 'Review' };
  const report = (data: Record<string, unknown>) => ({
    type: 'agent:reportToParent',
    data: { ...data, report: 'Done.' },
  });
  const idle = (data: Record<string, unknown>) => ({
    type: 'agent:idle',
    data: { ...data, completionReport: 'Done.' },
  });

  it('names a report and its idle bookkeeping once, as the report', () => {
    expect(wake(report(designer), idle(designer))).toBe(wake(report(designer)));
    expect(wake(idle(designer), report(designer))).toBe(wake(report(designer)));
  });

  it('lets a failure outrank the report from the same agent', () => {
    const failed = { type: 'agent:failed', data: designer };
    expect(wake(report(designer), failed, idle(designer))).toBe(wake(failed));
  });

  it('matches agents by name when the payload has no id', () => {
    const named = { agentName: 'Visual redesign' };
    expect(wake(report(named), idle(named))).toBe(wake(report(named)));
  });

  it('keeps each agent and unrelated events in delivery order', () => {
    const both = wake(report(designer), idle(designer), report(reviewer), idle(reviewer));
    expect(both).not.toBe(wake(report(designer)));
    expect(both).toContain(wake(report(designer))!);
    expect(both).toContain(wake(report(reviewer))!);
    expect(both!.indexOf(wake(report(designer))!)).toBeLessThan(
      both!.indexOf(wake(report(reviewer))!),
    );
    const task = { type: 'task:status-changed', data: { noteTitle: 'Ship the redesign' } };
    const mixed = wake(task, report(designer), idle(designer));
    expect(mixed).toContain(wake(task)!);
    expect(mixed).toContain(wake(report(designer))!);
    expect(mixed).not.toContain(wake(idle(designer))!);
  });

  it('does not merge agents it cannot identify', () => {
    const anonymous = [report({}), idle({})];
    expect(collapseAgentEventsForTitle(anonymous)).toEqual(anonymous);
    const idShaped = { agentName: 'agent-838bf4fd-584d-43a9-9fcc-89e136744b35' };
    const unnamed = [report(idShaped), idle(idShaped)];
    expect(collapseAgentEventsForTitle(unnamed)).toEqual(unnamed);
  });
});

describe('localized script summary parts', () => {
  // Failure emphasis must target the reported outcome, never a matching word
  // or placeholder-like character in a human-chosen script name.
  it('preserves names containing the outcome label and interpolation markers', () => {
    const summary = { scriptName: 'Failed build \uFFFC \uFFFC\uFFFC', status: 'failed' as const };
    const formatted = formatScriptMonitorWakeSummary(
      summary,
      'Failed',
      ({ name, status }) => `${name} · ${status}`,
    );
    expect(formatted).toEqual({
      text: 'Failed build \uFFFC \uFFFC\uFFFC · Failed',
      parts: ['Failed build \uFFFC \uFFFC\uFFFC · ', ''],
      label: 'Failed',
      status: 'failed',
    });
    expect(summary).toEqual({ scriptName: 'Failed build \uFFFC \uFFFC\uFFFC', status: 'failed' });
  });

  it('keeps translated outcome placement and punctuation', () => {
    expect(
      formatScriptMonitorWakeSummary(
        { scriptName: 'Verify build', status: 'failed' },
        'Échec',
        ({ name, status }) => `${status} : ${name}.`,
      ),
    ).toEqual({
      text: 'Échec : Verify build.',
      parts: ['', ' : Verify build.'],
      label: 'Échec',
      status: 'failed',
    });
  });

  it('retains every localized outcome occurrence without marking name text', () => {
    expect(
      formatScriptMonitorWakeSummary(
        { scriptName: 'Failed output', status: 'failed' },
        'Failed',
        ({ name, status }) => `${status} — ${name} (${status})`,
      ),
    ).toMatchObject({
      text: 'Failed — Failed output (Failed)',
      parts: ['', ' — Failed output (', ')'],
    });
  });

  it('shows only the outcome when the source name is blank', () => {
    expect(
      formatScriptMonitorWakeSummary({ scriptName: ' \t ', status: 'failed' }, 'Failed', () => {
        throw new Error('A blank source name must not add a name separator.');
      }),
    ).toMatchObject({ text: 'Failed', parts: ['', ''], label: 'Failed', status: 'failed' });
  });

  it('keeps neutral status distinct from failure-like text in the source name', () => {
    expect(
      formatScriptMonitorWakeSummary(
        { scriptName: 'Failed attempt audit', status: 'finished' },
        'Finished',
        ({ name, status }) => `${name} · ${status}`,
      ),
    ).toMatchObject({
      text: 'Failed attempt audit · Finished',
      parts: ['Failed attempt audit · ', ''],
      status: 'finished',
    });
  });
});

describe('automated wake presentation', () => {
  it('separates agent reports from lifecycle bookkeeping without changing original sources', () => {
    const agentId = 'agent-838bf4fd-584d-43a9-9fcc-89e136744b35';
    const raw = `[WORKSPACE EVENTS] Child agent Review conversation (${agentId}) completed. Report: Search and scrolling are verified. NOTE: this wake consumed your one-shot watch on this agent.`;
    const report = message(raw, {
      type: 'event_notification',
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          data: {
            agentId,
            agentName: 'Review conversation',
            completionReport: 'Search and scrolling are verified.',
          },
        },
      ],
    });
    expect(getAgentEventWakeSummary(report)).toEqual({
      agentName: 'Review conversation',
      agentId,
      bookkeeping: false,
    });
    expect(getAgentEventWakeSummary(message(raw))).toEqual({
      agentName: 'Review conversation',
      agentId,
      bookkeeping: false,
    });
    expect(
      getAgentEventWakeSummary(
        message(raw, { type: 'event_notification', eventTypes: ['agent:completed'] }),
      ),
    ).toEqual({ agentName: 'Review conversation', agentId, bookkeeping: false });
    const bookkeepingText = `[WORKSPACE EVENTS] Child agent Review conversation (${agentId}) completed. NOTE: this wake consumed your one-shot watch on this agent — the watch is now retired.`;
    const bookkeeping = message(bookkeepingText);
    bookkeeping.contentBlocks = [
      {
        type: 'text',
        text: bookkeepingText,
        messageMetadata: {
          type: 'event_notification',
          eventTypes: ['agent:idle'],
          events: [{ type: 'agent:idle', data: { agentId, agentName: 'Review conversation' } }],
        },
      },
    ];
    expect(getAgentEventWakeSummary(bookkeeping)).toEqual({
      agentName: 'Review conversation',
      agentId,
      bookkeeping: true,
    });
    expect(getAgentEventWakeSummary(message(bookkeepingText))).toEqual({
      agentName: 'Review conversation',
      agentId,
      bookkeeping: true,
    });
    expect(getAgentEventWakeSummary({ ...report, role: 'assistant' })).toBeNull();
    expect(
      getAgentEventWakeSummary({
        ...report,
        metadata: { ...report.metadata, fromPrincipalId: 'human' },
      }),
    ).toBeNull();
    expect(
      getAgentEventWakeSummary(
        message(raw, { type: 'event_notification', eventTypes: ['agent:idle', 'file:changed'] }),
      ),
    ).toBeNull();
    expect(
      getAgentEventWakeSummary(
        message(raw, {
          type: 'event_notification',
          eventTypes: ['agent:failed'],
          events: [
            {
              type: 'agent:failed',
              data: { agentName: 'Review conversation', error: 'Run failed' },
            },
          ],
        }),
      ),
    ).toEqual({ agentName: 'Review conversation', agentId, bookkeeping: false });
    expect(report.contentBlocks).toEqual([{ type: 'text', text: raw }]);
    expect(bookkeeping.contentBlocks?.[0].text).toBe(bookkeepingText);
  });

  it('renders a remote agent machine-run wake as a script card', () => {
    const presentation = getAutomatedWakePresentation(
      message('Script "ios-tests" (machine run on Mac Studio) exited with code 65', {
        type: 'script_monitor_wake',
        source: 'system',
        monitorId: 'monitor-remote',
        workspaceId: 'ws-1',
        agentId: 'agent-remote',
        scriptId: 'ios-tests',
        runId: 'run-remote',
        scriptName: 'ios-tests',
        mode: 'command',
        reason: 'finished',
        result: { outcome: 'failed', exitCode: 65 },
        remoteAgentId: 'agent-remote',
        nodeId: 'node-mac',
      }),
    );
    expect(presentation).toMatchObject({
      kind: 'script',
      attribution: { scriptName: 'ios-tests', reason: 'finished', monitorId: 'monitor-remote' },
    });
    expect(presentation?.bodyText).toContain('machine run on Mac Studio');
  });

  const scriptMetadata = {
    type: 'script_monitor_wake',
    source: 'system',
    scriptName: 'Verify build',
    scriptId: 'script-uuid',
    runId: 'run-uuid',
    monitorId: 'monitor-uuid',
    workspaceId: 'workspace-uuid',
    reason: 'finished',
  };
  const rawScriptText =
    'Script Verify build (script-uuid) run run-uuid: finished. Monitoring ended. Read available output with ws.script.output("script-uuid").';

  // Only the collapsed summary uses structured status. The raw source remains
  // exact, and prose that resembles a notification must never be rewritten.
  it.each(['succeeded', 'failed', 'cancelled', 'interrupted'] as const)(
    'summarizes attributed %s results separately from the untouched raw body',
    (outcome) => {
      const wake = message(rawScriptText, {
        ...scriptMetadata,
        result: { outcome, stoppedAt: '2026-11-10T00:00:00Z' },
      });
      expect(getScriptMonitorWakeSummary(wake)).toEqual({
        scriptName: 'Verify build',
        status: outcome,
      });
      expect(getAutomatedWakePresentation(wake)?.bodyText).toBe(rawScriptText);
      expect(wake.contentBlocks).toEqual([{ type: 'text', text: rawScriptText }]);
    },
  );

  it.each(['finished', 'ttl-expired', 'output-match', 'line-count'] as const)(
    'uses neutral reason %s when there is no valid outcome',
    (reason) => {
      expect(
        getScriptMonitorWakeSummary(message(rawScriptText, { ...scriptMetadata, reason })),
      ).toEqual({ scriptName: 'Verify build', status: reason });
    },
  );

  it('rejects a mismatched run result and supports restored block metadata', () => {
    const wake = message(rawScriptText);
    wake.contentBlocks = [
      {
        type: 'text',
        text: rawScriptText,
        messageMetadata: {
          ...scriptMetadata,
          result: { outcome: 'succeeded', runId: 'other-run', stoppedAt: '2026-11-10T00:00:00Z' },
        },
      },
    ];
    expect(getScriptMonitorWakeSummary(wake)).toEqual({
      scriptName: 'Verify build',
      status: 'finished',
    });
    expect(getAutomatedWakePresentation(wake)?.bodyText).toBe(rawScriptText);
    wake.contentBlocks[0].messageMetadata = {
      ...scriptMetadata,
      result: { outcome: 'failed', stoppedAt: '2026-11-10T00:00:00Z' },
    };
    expect(getScriptMonitorWakeSummary(wake)).toEqual({
      scriptName: 'Verify build',
      status: 'failed',
    });
  });

  it('leaves script-like human and assistant prose unclassified and preserves names literally', () => {
    expect(getScriptMonitorWakeSummary(message(rawScriptText))).toBeNull();
    expect(
      getScriptMonitorWakeSummary({ ...message(rawScriptText, scriptMetadata), role: 'assistant' }),
    ).toBeNull();
    expect(
      getScriptMonitorWakeSummary(message(rawScriptText, { ...scriptMetadata, source: 'user' })),
    ).toBeNull();
    expect(
      getScriptMonitorWakeSummary(
        message('Tests passed', {
          ...scriptMetadata,
          scriptName: 'A human-chosen name with uuid-123',
        }),
      ),
    ).toEqual({ scriptName: 'A human-chosen name with uuid-123', status: 'finished' });
    expect(getScriptMonitorWakeSummary(message('[Background hook "build"] done'))).toBeNull();
  });
  it('prefers hook metadata and suppresses raw hook and queue state notes', () => {
    const presentation = getAutomatedWakePresentation(
      message(
        '[Background hook "build"] Build failed\n\n' +
          '[This hook is now retired and will not run again.]\n\n' +
          '[SYSTEM NOTE] This message was queued at 2026-08-14T00:00:00.000Z and waited 3s before delivery.',
        {
          type: 'hook_wake',
          hookId: 'hook-1',
          hookName: 'build',
          reason: 'dispatched',
          hookStillActive: false,
          queueInfo: { queuedAt: '2026-08-14T00:00:00.000Z', waitedMs: 3000 },
        },
      ),
    );

    expect(presentation).toMatchObject({
      kind: 'hook',
      state: 'retired',
      bodyText: 'Build failed',
      queueInfo: { waitedMs: 3000 },
    });
  });

  it.each([
    ['[Background hook "tests"] Tests passed', 'hook', 'Tests passed'],
    ['[PR monitor intent-hq/monorepo#42] Checks passed', 'pr', 'Checks passed'],
  ] as const)('uses the legacy %s prefix fallback', (text, kind, bodyText) => {
    expect(getAutomatedWakePresentation(message(text))).toMatchObject({ kind, bodyText });
  });

  it('reads PR metadata from a persisted text block before legacy content', () => {
    const wake = message('[PR monitor wrong/repo#9] Review requested');
    wake.contentBlocks = [
      {
        type: 'text',
        text: '[PR monitor wrong/repo#9] Review requested',
        messageMetadata: {
          type: 'pr_monitor_wake',
          monitorId: 'monitor-1',
          repo: 'intent-hq/intentd',
          prNumber: 1170,
          reason: 'review_requested',
        },
      },
    ];

    const presentation = getAutomatedWakePresentation(wake);
    expect(presentation).toMatchObject({
      kind: 'pr',
      attribution: { repo: 'intent-hq/intentd', prNumber: 1170 },
    });
  });

  it('leaves ordinary and assistant messages unclassified', () => {
    expect(getAutomatedWakePresentation(message('Human message'))).toBeNull();
    expect(
      getAutomatedWakePresentation({ ...message('[Background hook "x"] body'), role: 'assistant' }),
    ).toBeNull();
  });
});

it('retains qualified MR identity in persisted and queued wake metadata', () => {
  const metadata = {
    type: 'pr_monitor_wake',
    monitorId: 'mr',
    repo: 'Team/Sub/Repo',
    prNumber: 42,
    resource: {
      repository: {
        provider: 'gitlab',
        instanceBaseUrl: 'https://forge.test/install',
        projectPath: 'Team/Sub/Repo',
      },
      kind: 'merge-request',
      number: 42,
    },
  };
  for (const retained of [false, true]) {
    const wake = message('Pipeline passed', retained ? undefined : metadata);
    if (retained)
      wake.contentBlocks = [{ type: 'text', text: 'Pipeline passed', messageMetadata: metadata }];
    expect(getAutomatedWakePresentation(wake)).toMatchObject({
      kind: 'pr',
      attribution: { resource: metadata.resource },
      bodyText: 'Pipeline passed',
    });
  }
});

it('does not reinterpret rejected qualified wake metadata through the legacy prefix', () => {
  expect(
    getAutomatedWakePresentation(
      message('[PR monitor Team/Sub/Repo#42] wake', {
        type: 'pr_monitor_wake',
        repo: 'Team/Sub/Repo',
        prNumber: 42,
        resource: {
          repository: {
            provider: 'gitlab',
            instanceBaseUrl: 'https://forge.test/install',
            projectPath: 'Team/Sub/Repo',
          },
          kind: 'merge-request',
          number: 43,
        },
      }),
    ),
  ).toBeNull();
});

it('uses qualified persisted metadata instead of a same-number legacy row attribution', () => {
  const wake = message('Pipeline passed', {
    type: 'pr_monitor_wake',
    repo: 'Team/Sub/Repo',
    prNumber: 42,
  });
  wake.contentBlocks = [
    {
      type: 'text',
      text: 'Pipeline passed',
      messageMetadata: {
        type: 'pr_monitor_wake',
        repo: 'Team/Sub/Repo',
        prNumber: 42,
        resource: {
          repository: {
            provider: 'gitlab',
            instanceBaseUrl: 'https://forge.test/install',
            projectPath: 'Team/Sub/Repo',
          },
          kind: 'merge-request',
          number: 42,
        },
      },
    },
  ];
  expect(getAutomatedWakePresentation(wake)).toMatchObject({
    kind: 'pr',
    attribution: { resource: { repository: { provider: 'gitlab' } } },
  });
});
