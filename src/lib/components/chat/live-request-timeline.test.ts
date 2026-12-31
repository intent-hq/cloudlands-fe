import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  classifyUpdateReply,
  groupLiveRequestSections,
  hasLiveRequestTimelineWorkingIndicator,
  isMessageRenderedInlineInLiveTimeline,
  isTimelineRequestMessage,
  projectLiveRequestTimeline,
  resolveLivePeekTail,
  surfaceUpdateReplies,
  type LiveRequestTimelineEntry,
} from './live-request-timeline';

// Failure cases: automatic input mistaken for a human; authored output lost or
// reassigned; notices swallowed; live appends remounting content; pagination joins
// or splits stealing identities; unloaded history crossed; source objects mutated;
// prose or source failures incorrectly becoming semantic request lifecycle state.
const message = (
  id: string,
  role: AgentMessage['role'] = 'assistant',
  metadata?: AgentMessage['metadata'],
): AgentMessage => ({
  id,
  role,
  timestamp: '2026-11-06T00:00:00Z',
  contentBlocks: [{ type: 'text', text: id }],
  ...(metadata ? { metadata } : {}),
});
const human = (id: string) => message(id, 'user');
const wake = (id: string) => message(id, 'user', { type: 'hook_wake', hookId: id });

function sources(entry: LiveRequestTimelineEntry): AgentMessage[] {
  if (entry.kind === 'request' || entry.kind === 'notice') return [entry.message];
  if (entry.kind === 'reply') return entry.messages;
  return entry.sections.flatMap((section) => [section.input, ...section.messages]);
}

function previousKeys(entries: LiveRequestTimelineEntry[]): Map<string, string> {
  return new Map(entries.flatMap((entry) => sources(entry).map((row) => [row.id, entry.id])));
}

describe('live request layout sections', () => {
  function sectionKeys(sections: ReturnType<typeof groupLiveRequestSections>) {
    return new Map(
      sections.flatMap((section) => section.entries.map((entry) => [entry.id, section.id])),
    );
  }

  it('bounds each human prompt without folding or reordering its chronological entries', () => {
    const input = [
      message('leading', 'system'),
      human('u1'),
      message('a1'),
      wake('w1'),
      message('update'),
      human('u2'),
      message('a2'),
    ];
    const entries = projectLiveRequestTimeline(input);
    const sections = groupLiveRequestSections(entries);
    expect(sections.map((section) => section.entries.map((entry) => entry.kind))).toEqual([
      ['notice'],
      ['request', 'reply', 'updates'],
      ['request', 'reply'],
    ]);
    expect(sections.flatMap((section) => section.entries)).toEqual(entries);
    expect(sections.flatMap((section) => section.entries).flatMap(sources)).toEqual(input);
  });

  it('keeps an earlier section mounted when another human request arrives', () => {
    const initialEntries = projectLiveRequestTimeline([human('u1'), message('a1')]);
    const initial = groupLiveRequestSections(initialEntries);
    const nextEntries = [
      ...initialEntries,
      ...projectLiveRequestTimeline([human('u2'), message('a2')]),
    ];
    const next = groupLiveRequestSections(nextEntries, sectionKeys(initial));
    expect(next).toHaveLength(2);
    expect(next[0].id).toBe(initial[0].id);
    expect(next[0].entries[1]).toBe(initialEntries[1]);
    expect(next[1].id).not.toBe(initial[0].id);
  });

  it('retains a resident leading reply when paging discovers its earlier human prompt', () => {
    const resident = message('resident-answer');
    const initialEntries = projectLiveRequestTimeline([resident]);
    const initial = groupLiveRequestSections(initialEntries);
    const input = [human('older-human'), message('older-work'), resident];
    const joinedEntries = projectLiveRequestTimeline(input, {
      previousEntryKeys: previousKeys(initialEntries),
    });
    const joined = groupLiveRequestSections(joinedEntries, sectionKeys(initial));
    expect(joined).toHaveLength(1);
    expect(joined[0].id).toBe(initial[0].id);
    expect(joined[0].entries.flatMap(sources)).toEqual(input);
    expect(joined[0].entries.at(-1)?.id).toBe(initialEntries[0].id);
  });

  it('preserves both resident sections when older requests are prepended repeatedly', () => {
    const initialEntries = projectLiveRequestTimeline([
      message('resident-leading'),
      human('resident-human'),
      message('resident-result'),
    ]);
    const initial = groupLiveRequestSections(initialEntries);
    const joinedEntries = [
      ...projectLiveRequestTimeline([human('older-human'), message('older-result')]),
      ...initialEntries,
    ];
    const joined = groupLiveRequestSections(joinedEntries, sectionKeys(initial));
    expect(joined.map((section) => section.id)).toEqual(initial.map((section) => section.id));
    const prepended = groupLiveRequestSections(
      [
        ...projectLiveRequestTimeline([human('oldest'), message('oldest-result')]),
        ...joinedEntries,
      ],
      sectionKeys(joined),
    );
    expect(prepended.slice(1).map((section) => section.id)).toEqual(
      initial.map((section) => section.id),
    );
    expect(new Set(prepended.map((section) => section.id)).size).toBe(prepended.length);
  });

  it('keeps the latest resident section key when a discovered human splits an assistant run', () => {
    const before = message('before');
    const tail = message('tail');
    const initialEntries = projectLiveRequestTimeline([before, tail]);
    const initial = groupLiveRequestSections(initialEntries);
    const input = [before, human('discovered-human'), tail];
    const splitEntries = projectLiveRequestTimeline(input, {
      previousEntryKeys: previousKeys(initialEntries),
    });
    const split = groupLiveRequestSections(splitEntries, sectionKeys(initial));
    expect(split).toHaveLength(2);
    expect(split.at(-1)?.id).toBe(initial[0].id);
    expect(new Set(split.map((section) => section.id)).size).toBe(2);
    expect(split.flatMap((section) => section.entries).flatMap(sources)).toEqual(input);
  });
});

describe('live request timeline', () => {
  // Failure cases: automatic interruptions before an answer; thinking/tool output
  // mistaken for an answer; normal wake replies stolen; resident identities lost.
  it('keeps the first authored answer with the human after automatic interruptions', () => {
    const input = [human('request'), wake('first'), wake('second'), message('answer')];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual(['request', 'updates', 'reply']);
    expect(entries[1]).toMatchObject({ sections: [{ messages: [] }, { messages: [] }] });
    expect(entries[2]).toMatchObject({ input: input[0], messages: [input[3]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('keeps a later wake response grouped after the human already has an answer', () => {
    const input = [human('request'), message('answer'), wake('update'), message('wake-answer')];
    const entries = projectLiveRequestTimeline(input);
    expect(entries[1]).toMatchObject({ kind: 'reply', input: input[0], messages: [input[1]] });
    expect(entries[2]).toMatchObject({ kind: 'updates', sections: [{ messages: [input[3]] }] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('does not count thinking and tool activity as the human answer', () => {
    const thinking = {
      ...message('thinking'),
      contentBlocks: [{ type: 'thinking' as const, text: 'Working' }],
    };
    const input = [
      human('request'),
      thinking,
      message('tool', 'tool'),
      wake('update'),
      message('answer'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.at(-1)).toMatchObject({ kind: 'reply', input: input[0], messages: [input[4]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('keeps tool-only wakes grouped under an unanswered human prompt until an authored answer arrives', () => {
    const toolOnly = (id: string): AgentMessage => ({
      ...message(id),
      contentBlocks: [{ type: 'tool_use', id: `${id}-tool`, name: 'Bash', input: {} }],
    });
    const input = [
      human('request'),
      wake('w1'),
      toolOnly('t1'),
      wake('w2'),
      toolOnly('t2'),
      wake('w3'),
      message('answer'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual(['request', 'updates', 'reply']);
    expect(entries[1]).toMatchObject({
      sections: [
        { input: input[1], messages: [input[2]] },
        { input: input[3], messages: [input[4]] },
        { input: input[5], messages: [] },
      ],
    });
    expect(entries[2]).toMatchObject({ input: input[0], messages: [input[6]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('identifies human and parent requests without misclassifying automatic wakes or promoted rows', () => {
    const fromParent = message('brief', 'user', {
      type: 'agent_message',
      fromAgentId: 'parent',
    });
    expect(isTimelineRequestMessage(human('u'))).toBe(true);
    expect(isTimelineRequestMessage(wake('w'))).toBe(false);
    expect(isTimelineRequestMessage(fromParent, { parentAgentId: 'parent' })).toBe(true);
    expect(isTimelineRequestMessage(fromParent)).toBe(false);
    expect(isTimelineRequestMessage({ ...fromParent, seq: 0 })).toBe(true);
    expect(isTimelineRequestMessage({ ...fromParent, seq: 2 })).toBe(false);
    expect(isTimelineRequestMessage(fromParent, { isInitialMessage: true })).toBe(true);
    expect(isTimelineRequestMessage(human('u'), { promotedMessageIds: new Set(['u']) })).toBe(
      false,
    );
  });

  it("makes every parent message a request in a sub-agent's chat, and nothing else", () => {
    const from = (id: string, fromAgentId: string, type = 'agent_message') =>
      message(id, 'user', { type, fromAgentId, fromAgentName: fromAgentId });
    const history = [
      from('brief', 'parent'),
      message('a1'),
      wake('hook'),
      message('a2'),
      from('follow-up', 'parent'),
      message('a3'),
      from('peer', 'sibling'),
      message('a4'),
      from('child', 'child'),
      from('chief', 'parent', 'chief_message'),
      message('a5'),
    ];
    const entries = projectLiveRequestTimeline(history, { parentAgentId: 'parent' });
    expect(entries.map((entry) => [entry.kind, ...sources(entry).map((row) => row.id)])).toEqual([
      ['request', 'brief'],
      ['reply', 'a1'],
      ['updates', 'hook', 'a2'],
      ['request', 'follow-up'],
      ['reply', 'a3'],
      ['updates', 'peer', 'a4', 'child'],
      ['request', 'chief'],
      ['reply', 'a5'],
    ]);
    expect(entries.filter((entry) => entry.kind === 'request')).toEqual(
      entries.filter((entry) => entry.kind === 'request' && entry.fromAgent),
    );
    expect(entries[1]).toMatchObject({ input: { id: 'brief' } });
    // Without a parent (a top-level agent) the initial agent message stays a request,
    // while every later peer/agent message collapses into updates.
    const topLevelEntries = projectLiveRequestTimeline(history);
    expect(topLevelEntries.map((entry) => entry.kind)).toEqual(['request', 'reply', 'updates']);
    expect(topLevelEntries[0]).toMatchObject({ kind: 'request', fromAgent: true });
    expect(topLevelEntries[1]).toMatchObject({ kind: 'reply', input: { id: 'brief' } });
    // In a paginated mid-conversation window (older history exists), the leading agent message
    // is not the conversation's initial message and stays an update.
    expect(
      projectLiveRequestTimeline(history, { hasOlder: true }).map((entry) => entry.kind),
    ).toEqual(['updates']);
    // Explicit seq > 0 is never promoted as an initial agent request.
    expect(
      projectLiveRequestTimeline(history.map((row, index) => ({ ...row, seq: index + 5 }))).map(
        (entry) => entry.kind,
      ),
    ).toEqual(['updates']);
    // A human request carries no agent flag.
    expect(
      projectLiveRequestTimeline([human('u')], { parentAgentId: 'parent' })[0],
    ).not.toHaveProperty('fromAgent');
  });

  it('shows initial chief and lineage agent messages as requests, but not anonymous or non-agent wakes', () => {
    for (const metadata of [
      { type: 'agent_message', fromAgentId: 'agent-sponsor', fromAgentName: 'Spec PM' },
      { type: 'chief_message', fromAgentId: 'agent-chief', fromAgentName: 'Assistant' },
      {
        type: 'lineage_message',
        fromAgentId: 'agent-peer',
        fromAgentName: 'Builder',
        fromWorkspaceId: 'ws-parent',
      },
    ]) {
      const initial = { ...message('init', 'user', metadata), seq: 0 };
      const entries = projectLiveRequestTimeline([initial, { ...message('a1'), seq: 1 }]);
      expect(entries.map((entry) => entry.kind)).toEqual(['request', 'reply']);
      expect(entries[0]).toMatchObject({ kind: 'request', fromAgent: true });
    }
    const initialHook = { ...wake('hook-0'), seq: 0 };
    expect(projectLiveRequestTimeline([initialHook]).map((entry) => entry.kind)).toEqual([
      'updates',
    ]);
  });

  it('projects empty history without inventing a request', () => {
    expect(projectLiveRequestTimeline([])).toEqual([]);
  });

  it('keeps human anchors and direct assistant runs as chronological siblings', () => {
    const input = [human('u1'), message('a1'), message('a2'), human('u2'), message('a3')];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual(['request', 'reply', 'request', 'reply']);
    expect(entries[1]).toMatchObject({ input: input[0], messages: input.slice(1, 3) });
    expect(entries[3]).toMatchObject({ input: input[3], messages: [input[4]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('keeps an unanswered human request visible across consecutive automatic inputs', () => {
    const input = [
      human('old'),
      message('answer'),
      human('current'),
      wake('w1'),
      message('late'),
      wake('w2'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual([
      'request',
      'reply',
      'request',
      'updates',
      'reply',
      'updates',
    ]);
    expect(entries[3]).toMatchObject({
      sections: [{ input: input[3], messages: [] }],
    });
    expect(entries[3]).not.toHaveProperty('requestId');
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it.each([
    'event_notification',
    'agent_message',
    'chief_message',
    'lineage_message',
    'hook_wake',
    'pr_monitor_wake',
    'script_monitor_wake',
    'workspace_archive_wake',
  ])('uses canonical structured recognition for %s', (type) => {
    const input = message('automatic', 'user', { type });
    expect(projectLiveRequestTimeline([input])[0]).toMatchObject({
      kind: 'updates',
      sections: [{ input }],
    });
  });

  it('recognizes block metadata, system provenance and supported legacy source prefixes', () => {
    const block = human('block');
    block.contentBlocks = [
      { type: 'text', text: 'event', messageMetadata: { type: 'event_notification' } },
    ];
    const legacy = human('legacy');
    legacy.contentBlocks = [{ type: 'text', text: '[WORKSPACE EVENTS] changed' }];
    const input = [block, message('system-source', 'user', { source: 'system' }), legacy];
    const [entry] = projectLiveRequestTimeline(input);
    expect(entry.kind).toBe('updates');
    expect(sources(entry)).toEqual(input);
  });

  it('honors explicit human provenance over retained automatic block metadata', () => {
    const input = human('typed');
    input.metadata = { fromPrincipalId: 'person' };
    input.contentBlocks = [{ type: 'text', text: 'typed', messageMetadata: { type: 'hook_wake' } }];
    expect(projectLiveRequestTimeline([input])[0]).toMatchObject({
      kind: 'request',
      message: input,
    });
  });

  it('keeps every system and error notice in place, breaking update and reply runs', () => {
    const input = [
      wake('w1'),
      message('a1'),
      message('attention', 'system'),
      message('a2'),
      message('rehome', 'system', { type: 'provider_rehomed' }),
      wake('w2'),
      message('error', 'error'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual([
      'updates',
      'notice',
      'reply',
      'notice',
      'updates',
      'notice',
    ]);
    expect(entries[2]).toMatchObject({ input: null, messages: [input[3]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it.each(['provider_returned', 'provider_failover', 'provider_auto_selected'] as const)(
    'keeps turn-internal %s notices attached to the active update section and reply',
    (switchType) => {
      const lineage = message('lineage-in', 'user', {
        type: 'lineage_message',
        fromAgentId: 'agent-remote',
        fromAgentName: 'Builder, workspace other-ws "Other"',
        fromWorkspaceId: 'other-ws',
        senderVerified: true,
      });
      const switchNotice = message('switch', 'system', { type: switchType });
      const answer = { ...message('a2'), isStreaming: true };
      const input = [
        human('u1'),
        message('a0'),
        wake('w1'),
        message('a1'),
        lineage,
        switchNotice,
        answer,
      ];
      const entries = projectLiveRequestTimeline(input);
      expect(entries.map((entry) => entry.kind)).toEqual(['request', 'reply', 'updates']);
      expect(entries[2]).toMatchObject({
        kind: 'updates',
        sections: [
          { input: wake('w1'), messages: [message('a1')] },
          { input: lineage, messages: [switchNotice, answer] },
        ],
      });
      expect(entries.flatMap(sources)).toEqual(input);
    },
  );

  it('keeps provider switch notices attached to human requests and mid-reply failovers, leaving orphan notices standalone', () => {
    const returned = message('returned', 'system', { type: 'provider_returned' });
    const failover = message('failover', 'system', { type: 'provider_failover' });
    const orphan = message('orphan', 'system', { type: 'provider_returned' });
    const input = [orphan, human('u1'), returned, message('a1'), failover, message('a2')];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual(['notice', 'request', 'reply']);
    expect(entries[0]).toMatchObject({ kind: 'notice', message: orphan });
    expect(entries[2]).toMatchObject({
      kind: 'reply',
      input: input[1],
      messages: [returned, input[3], failover, input[5]],
    });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('retains orphan output and tool rows exactly once in order', () => {
    const input = [
      message('tool', 'tool'),
      message('orphan'),
      human('u'),
      message('a'),
      message('result', 'tool'),
      wake('w'),
      message('wake-result', 'tool'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries[0]).toMatchObject({ kind: 'reply', input: null, messages: input.slice(0, 2) });
    expect(entries.flatMap(sources)).toEqual(input);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
  });

  it('keeps live reply and update identities stable as content appends and settles', () => {
    const streaming = { ...message('a'), isStreaming: true };
    const first = projectLiveRequestTimeline([human('u'), streaming]);
    expect(first[1]).toMatchObject({ kind: 'reply', isStreaming: true });
    const second = projectLiveRequestTimeline([
      human('u'),
      message('a'),
      message('more'),
      wake('w'),
    ]);
    expect(second[1].id).toBe(first[1].id);
    expect(second[1]).not.toHaveProperty('isStreaming', true);
    const third = projectLiveRequestTimeline([
      human('u'),
      message('a'),
      message('more'),
      wake('w'),
      message('wa'),
      wake('next'),
    ]);
    expect(third[2].id).toBe(second[2].id);
    expect(sources(third[2]).map((row) => row.id)).toEqual(['w', 'wa', 'next']);
  });

  it('does not absorb a mid-reply wake or infer lifecycle from failure fields or prose', () => {
    const input = [
      human('u'),
      message('partial'),
      message('failed', 'user', { type: 'hook_wake', reason: 'failed', exitCode: 1 }),
      message('Done. Waiting on you. Everything resolved.'),
    ];
    const entries = projectLiveRequestTimeline(input);
    expect(entries.map((entry) => entry.kind)).toEqual(['request', 'reply', 'updates']);
    expect(entries.flatMap(sources)).toEqual(input);
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('status');
      expect(entry).not.toHaveProperty('disposition');
      expect(entry).not.toHaveProperty('requestId');
    }
  });

  it('keeps the resident reply identity when earlier history extends the same run', () => {
    const resident = projectLiveRequestTimeline([message('a2')]);
    const joined = projectLiveRequestTimeline([human('u'), message('a1'), message('a2')], {
      previousEntryKeys: previousKeys(resident),
    });
    expect(joined[1].id).toBe(resident[0].id);
    expect(sources(joined[1]).map((row) => row.id)).toEqual(['a1', 'a2']);
  });

  it('keeps the latest resident update group identity when separate runs join', () => {
    const input = [wake('w1'), message('a1'), wake('w2'), message('a2')];
    const split = [
      ...projectLiveRequestTimeline(input.slice(0, 2)),
      ...projectLiveRequestTimeline(input.slice(2)),
    ];
    const joined = projectLiveRequestTimeline(input, { previousEntryKeys: previousKeys(split) });
    expect(joined).toHaveLength(1);
    expect(joined[0].id).toBe(split[1].id);
    expect(sources(joined[0])).toEqual(input);
  });

  it('gives only the latest piece the resident key when a boundary splits a run', () => {
    const input = [message('a1'), message('a2')];
    const resident = projectLiveRequestTimeline(input);
    const split = projectLiveRequestTimeline([input[0], human('newly-loaded'), input[1]], {
      previousEntryKeys: previousKeys(resident),
    });
    expect(split[2].id).toBe(resident[0].id);
    expect(new Set(split.map((entry) => entry.id)).size).toBe(split.length);
    expect(split[0].id).not.toBe(split[2].id);
  });

  it('never mutates source messages, frozen input arrays or previous key maps', () => {
    const row = Object.freeze(message('a'));
    const input = Object.freeze([Object.freeze(human('u')), row]);
    const keys = new Map([['a', 'resident']]);
    const result = projectLiveRequestTimeline(input, { previousEntryKeys: keys });
    expect(result[1].id).toBe('resident');
    expect(sources(result[1])[0]).toBe(row);
    expect([...keys]).toEqual([['a', 'resident']]);
  });

  it('promotes an explicit assistant action out of updates and keeps its continuation together', () => {
    const input = [
      message('u', 'system'),
      wake('w1'),
      message('quiet'),
      message('question'),
      message('continued'),
      message('result', 'tool'),
      wake('w2'),
      message('later'),
    ];
    const entries = projectLiveRequestTimeline(input, {
      promotedMessageIds: new Set(['question']),
    });
    expect(entries.map((entry) => entry.kind)).toEqual(['notice', 'updates', 'reply', 'updates']);
    expect(entries[1]).toMatchObject({ sections: [{ input: input[1], messages: [input[2]] }] });
    expect(entries[2]).toMatchObject({ input: null, messages: input.slice(3, 6) });
    expect(entries[3]).toMatchObject({ sections: [{ input: input[6], messages: [input[7]] }] });
    expect(entries.flatMap(sources)).toEqual(input);
    expect(entries[2]).not.toHaveProperty('requestId');
    expect(entries[2]).not.toHaveProperty('status');
  });

  it('promotes automatic source rows to notices without styling them as human requests', () => {
    const input = [wake('w1'), message('quiet'), wake('action'), message('answer'), wake('w2')];
    const entries = projectLiveRequestTimeline(input, { promotedMessageIds: new Set(['action']) });
    expect(entries.map((entry) => entry.kind)).toEqual(['updates', 'notice', 'reply', 'updates']);
    expect(entries[1]).toMatchObject({ message: input[2] });
    expect(entries[2]).toMatchObject({ input: null, messages: [input[3]] });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('keeps separate explicit actions visible even inside an existing assistant run', () => {
    const input = [
      human('u'),
      message('a'),
      message('proposal'),
      message('question'),
      message('continued'),
    ];
    const entries = projectLiveRequestTimeline(input, {
      promotedMessageIds: new Set(['proposal', 'question']),
    });
    expect(entries.map((entry) => entry.kind)).toEqual(['request', 'reply', 'reply', 'reply']);
    expect(entries[1]).toMatchObject({ messages: [input[1]] });
    expect(entries[2]).toMatchObject({ input: null, messages: [input[2]] });
    expect(entries[3]).toMatchObject({ input: null, messages: input.slice(3) });
    expect(entries.flatMap(sources)).toEqual(input);
  });

  it('requires an exact explicit promotion id and does not change ordinary requests or notices', () => {
    const input = [
      human('u'),
      message('attention', 'system'),
      wake('w'),
      message('Please decide. Done.'),
    ];
    const plain = projectLiveRequestTimeline(input);
    const promotedMessageIds = new Set(['u', 'attention', 'unknown']);
    expect(projectLiveRequestTimeline(input, { promotedMessageIds })).toEqual(plain);
    expect([...promotedMessageIds]).toEqual(['u', 'attention', 'unknown']);
    expect(projectLiveRequestTimeline(input, { promotedMessageIds: new Set() })).toEqual(plain);
  });

  it('retains every source with distinct resident keys as explicit promotions split and rejoin updates', () => {
    const input = [
      wake('w1'),
      message('quiet'),
      message('question'),
      message('continued'),
      wake('w2'),
    ];
    const quiet = projectLiveRequestTimeline(input);
    const promoted = projectLiveRequestTimeline(input, {
      promotedMessageIds: new Set(['question']),
      previousEntryKeys: previousKeys(quiet),
    });
    expect(promoted.map((entry) => entry.kind)).toEqual(['updates', 'reply', 'updates']);
    expect(new Set(promoted.map((entry) => entry.id)).size).toBe(promoted.length);
    expect(promoted.at(-1)?.id).toBe(quiet[0].id);
    expect(promoted.flatMap(sources)).toEqual(input);
    const joined = projectLiveRequestTimeline(input, { previousEntryKeys: previousKeys(promoted) });
    expect(joined).toHaveLength(1);
    expect(joined[0].id).toBe(promoted.at(-1)?.id);
    expect(joined.flatMap(sources)).toEqual(input);
  });
});

// Failure cases: the closing answer stays folded; a no-change note is surfaced over
// the real result; bookkeeping-only requests surface anything; a streaming reply is
// lifted mid-stream; a new update folds the previous answer before it settles; a
// request borrows another request's answer; the trigger leaves its row; a reply
// is shown twice; source entries are mutated.
describe('surfacing update replies', () => {
  const say = (id: string, text: string, extra: Partial<AgentMessage> = {}): AgentMessage => ({
    ...message(id),
    contentBlocks: [{ type: 'text', text }],
    ...extra,
  });
  const toolOnly = (id: string): AgentMessage => ({
    ...message(id),
    contentBlocks: [{ type: 'tool_use', id: `${id}-tool`, name: 'Bash', input: {} }],
  });
  const chips = '\n\n<!-- suggested-prompts\nShip it|Merge the PR now\n-->';

  function shape(entries: LiveRequestTimelineEntry[]) {
    return entries.map((entry) => {
      if (entry.kind === 'reply')
        return `${entry.surfacedFrom ? 'surfaced' : 'reply'}:${entry.messages.map((m) => m.id).join(',')}`;
      if (entry.kind === 'updates')
        return `updates:${entry.sections
          .map(
            (s) =>
              `${s.input.id}${s.replySurfaced ? '^' : `(${s.messages.map((m) => m.id).join(',')})`}`,
          )
          .join(',')}`;
      return `${entry.kind}:${entry.message.id}`;
    });
  }
  const surface = (input: AgentMessage[], streaming = false) =>
    shape(surfaceUpdateReplies(projectLiveRequestTimeline(input), { streaming }));

  it('classifies written, no-change and standout replies', () => {
    expect(classifyUpdateReply([toolOnly('t')])).toEqual({
      written: false,
      noChange: false,
      standout: false,
    });
    expect(classifyUpdateReply([say('a', 'No change; monitoring continues.')])).toMatchObject({
      written: true,
      noChange: true,
    });
    expect(classifyUpdateReply([say('a', 'Noted.')]).noChange).toBe(true);
    expect(classifyUpdateReply([say('a', 'Merged #1206.')]).noChange).toBe(false);
    expect(classifyUpdateReply([say('a', 'Should I merge it now?')]).standout).toBe(true);
    expect(classifyUpdateReply([say('a', '## What changed?')]).standout).toBe(false);
    expect(classifyUpdateReply([say('a', '```\nwant you?\n```')]).standout).toBe(false);
    expect(
      classifyUpdateReply([say('a', 'Before:\n![before](intent://local/file/a.png)')]),
    ).toMatchObject({ standout: true, noChange: false });
    expect(
      classifyUpdateReply([
        { ...message('a'), contentBlocks: [{ type: 'image', data: 'x', mimeType: 'image/png' }] },
      ]),
    ).toMatchObject({ written: true, standout: true });
    // Chips hand back to the user, so the reply is never a no-change note.
    expect(classifyUpdateReply([say('a', `No further action needed.${chips}`)]).noChange).toBe(
      false,
    );
    // A long write-up that mentions "no change" is not bookkeeping.
    expect(
      classifyUpdateReply([say('a', `${'The rollout finished. '.repeat(20)}No change to the API.`)])
        .noChange,
    ).toBe(false);
  });

  it('lifts the closing answer below its updates row and keeps the trigger listed', () => {
    const input = [
      human('u'),
      say('a', 'Started the build.'),
      wake('w1'),
      say('r1', 'Build is green and PR #12 is ready.'),
    ];
    expect(surface(input)).toEqual(['request:u', 'reply:a', 'updates:w1^', 'surfaced:r1']);
  });

  it('keeps a trailing no-change note folded and surfaces the earlier result', () => {
    const input = [
      human('u'),
      say('a', 'Watching CI.'),
      wake('w1'),
      say('r1', 'CI passed; the PR is ready for review.'),
      wake('w2'),
      say('r2', 'Still green, no change.'),
    ];
    expect(surface(input)).toEqual(['request:u', 'reply:a', 'updates:w1^,w2(r2)', 'surfaced:r1']);
  });

  it('surfaces image and question replies mid-request, in order', () => {
    const input = [
      human('u'),
      say('a', 'On it.'),
      wake('w1'),
      say('r1', 'Before/after:\n![after](intent://local/file/after.png)'),
      wake('w2'),
      say('r2', 'Want me to open the PR?'),
      wake('w3'),
      say('r3', 'Status update on the rollout so far.'),
      wake('w4'),
      say('r4', 'The PR is open and all checks pass.'),
    ];
    expect(surface(input)).toEqual([
      'request:u',
      'reply:a',
      'updates:w1^,w2^,w3(r3),w4^',
      'surfaced:r1',
      'surfaced:r2',
      'surfaced:r4',
    ]);
  });

  it('keeps bookkeeping-only and tool-only update replies folded', () => {
    const input = [
      human('u'),
      say('a', 'Started.'),
      wake('w1'),
      say('r1', 'Noted.'),
      wake('w2'),
      toolOnly('r2'),
      wake('w3'),
      say('r3', 'Still running.'),
    ];
    expect(surface(input)).toEqual(['request:u', 'reply:a', 'updates:w1(r1),w2(r2),w3(r3)']);
  });

  it('leaves everything folded when the direct reply is the closing answer', () => {
    const input = [
      human('u'),
      say('a', 'The migration is done and verified on staging.'),
      wake('w1'),
      say('r1', 'No change; monitoring continues.'),
      wake('w2'),
      toolOnly('r2'),
    ];
    expect(surface(input)).toEqual(['request:u', 'reply:a', 'updates:w1(r1),w2(r2)']);
  });

  it('keeps a tool-only follow-up from folding the closing answer', () => {
    const input = [
      human('u'),
      say('a', 'Deploying.'),
      wake('w1'),
      say('r1', 'Deployed the billing fix to production.'),
      wake('w2'),
      toolOnly('r2'),
    ];
    expect(surface(input)).toEqual(['request:u', 'reply:a', 'updates:w1^,w2(r2)', 'surfaced:r1']);
  });

  it('chooses one closing answer per request', () => {
    const input = [
      human('u1'),
      say('a1', 'Started the report.'),
      wake('w1'),
      say('r1', 'First request finished: the report is attached.'),
      human('u2'),
      say('a2', 'Second request answered directly.'),
      wake('w2'),
      say('r2', 'Earlier result already handled.'),
    ];
    expect(surface(input)).toEqual([
      'request:u1',
      'reply:a1',
      'updates:w1^',
      'surfaced:r1',
      'request:u2',
      'reply:a2',
      'updates:w2(r2)',
    ]);
  });

  it('holds a streaming reply in the row and keeps the previous answer until it settles', () => {
    const settled = [
      human('u'),
      say('a', 'Watching.'),
      wake('w1'),
      say('r1', 'The PR is ready for review.'),
    ];
    const live = [...settled, wake('w2'), say('r2', 'Checking the new CI run')];
    expect(surface(live, true)).toEqual([
      'request:u',
      'reply:a',
      'updates:w1^,w2(r2)',
      'surfaced:r1',
    ]);
    const flagged = [...settled, wake('w2'), say('r2', 'Merged.', { isStreaming: true })];
    expect(surface(flagged)).toEqual(['request:u', 'reply:a', 'updates:w1^,w2(r2)', 'surfaced:r1']);
    // Settled and substantive: the newer reply becomes the closing answer.
    expect(surface([...settled, wake('w2'), say('r2', 'Merged #12 as approved.')])).toEqual([
      'request:u',
      'reply:a',
      'updates:w1(r1),w2^',
      'surfaced:r2',
    ]);
  });

  it('never mutates source entries and keeps lifted keys distinct', () => {
    const entries = projectLiveRequestTimeline([
      human('u'),
      say('a', 'Shipping.'),
      wake('w1'),
      say('r1', 'Shipped in the latest release.'),
    ]);
    const before = structuredClone(entries);
    const surfaced = surfaceUpdateReplies(entries);
    expect(entries).toEqual(before);
    expect(new Set(surfaced.map((entry) => entry.id)).size).toBe(surfaced.length);
    const updates = surfaced.find((entry) => entry.kind === 'updates');
    expect(updates?.id).toBe(entries[2].id);
  });

  it('does not decollapse a trailing update when newer rows exist below a detached window', () => {
    const input = [
      human('u1'),
      say('a1', 'Started first request.'),
      wake('w1'),
      say('r1', 'First request finished.'),
      human('u2'),
      say('a2', 'Started second request.'),
      wake('w2'),
      say('r2', 'Should I merge PR #42?'),
      wake('w3'),
      say('r3', 'Superseded intermediate status update.'),
    ];
    const detached = shape(
      surfaceUpdateReplies(projectLiveRequestTimeline(input), { hasNewerRows: true }),
    );
    expect(detached).toEqual([
      'request:u1',
      'reply:a1',
      'updates:w1^',
      'surfaced:r1',
      'request:u2',
      'reply:a2',
      'updates:w2^,w3(r3)',
      'surfaced:r2',
    ]);
  });

  it('keeps a streaming lineage update with provider_returned in the live tail, then surfaces both once settled', () => {
    const lineage = message('lineage-1', 'user', {
      type: 'lineage_message',
      fromAgentId: 'agent-remote',
      fromAgentName: 'Builder, workspace other-ws "Other"',
      fromWorkspaceId: 'other-ws',
      senderVerified: true,
    });
    const returned = message('returned', 'system', { type: 'provider_returned' });
    const base = [
      human('u'),
      say('a', 'Watching.'),
      wake('w1'),
      say('r1', 'Prior answer with links.'),
    ];
    const streaming = [
      ...base,
      lineage,
      returned,
      say('r2', 'Retrying with exact PID.', { isStreaming: true }),
    ];
    expect(surface(streaming, true)).toEqual([
      'request:u',
      'reply:a',
      'updates:w1^,lineage-1(returned,r2)',
      'surfaced:r1',
    ]);
    const settled = [...base, lineage, returned, say('r2', 'Killed runner PID 471388 cleanly.')];
    expect(surface(settled, false)).toEqual([
      'request:u',
      'reply:a',
      'updates:w1(r1),lineage-1^',
      'surfaced:returned,r2',
    ]);
  });
});

describe('resolveLivePeekTail', () => {
  const daemonUpdatesEntry = (
    overrides: Partial<
      NonNullable<Extract<LiveRequestTimelineEntry, { kind: 'updates' }>['daemonGroup']>['item']
    > = {},
  ): Extract<LiveRequestTimelineEntry, { kind: 'updates' }> => ({
    kind: 'updates',
    id: 'updates-daemon-1',
    sections: [],
    daemonGroup: {
      item: {
        kind: 'updates',
        id: 'updates-daemon-1',
        startSeq: 3,
        endSeq: 6,
        totalSectionCount: 2,
        visibleUpdateCount: 2,
        failureCount: 0,
        recentSenders: [
          { kind: 'agent', label: 'iOS app core', count: 1 },
          { kind: 'pr', label: 'panghy/lull #166', count: 1 },
        ],
        otherSenderCount: 0,
        firstTimestamp: '2026-12-15T07:00:00Z',
        lastTimestamp: '2026-12-15T07:02:00Z',
        surfacedSectionIds: ['update-pr166'],
        ...overrides,
      },
      sectionMessagesByKey: {},
    },
  });

  const surfacedReplyEntry = (
    id: string,
    surfacedFrom: string,
    msgId: string,
  ): Extract<LiveRequestTimelineEntry, { kind: 'reply' }> => ({
    kind: 'reply',
    id,
    input: null,
    messages: [message(msgId, 'assistant')],
    surfacedFrom,
  });

  it('moves a daemon liveSection below following surfaced replies of the same updates group', () => {
    const liveMsg = { ...message('live-duo', 'assistant'), isStreaming: true };
    const updates = daemonUpdatesEntry({
      liveSection: {
        id: 'update-duo',
        inputMessageId: 'u-duo',
        startSeq: 5,
        endSeq: 6,
        sender: { kind: 'agent', label: 'iOS app core' },
        message: liveMsg,
      },
    });
    const surfaced = surfacedReplyEntry('surfaced-update-pr166', 'update-pr166', 'm-pr166');
    const entries: LiveRequestTimelineEntry[] = [updates, surfaced];

    const tail = resolveLivePeekTail(entries, { isStreaming: true, liveTail: updates });
    expect(tail).toEqual({
      kind: 'daemon',
      rowId: 'updates-daemon-1',
      afterEntry: surfaced,
      sectionId: 'update-duo',
      replyId: 'surfaced-update-duo',
      messages: [liveMsg],
      senderLabel: 'iOS app core',
    });
  });

  it('keeps a daemon liveSection inside its updates row when no surfaced reply follows it', () => {
    const liveMsg = { ...message('live-duo', 'assistant'), isStreaming: true };
    const updates = daemonUpdatesEntry({
      surfacedSectionIds: [],
      liveSection: {
        id: 'update-duo',
        inputMessageId: 'u-duo',
        startSeq: 5,
        endSeq: 6,
        sender: { kind: 'agent', label: 'iOS app core' },
        message: liveMsg,
      },
    });
    expect(resolveLivePeekTail([updates], { isStreaming: true, liveTail: updates })).toBeNull();
  });

  it('shows a pending daemon live tail after surfaced replies before the first streaming chunk arrives', () => {
    const updates = daemonUpdatesEntry({
      totalSectionCount: 2,
      surfacedSectionIds: ['update-pr166'],
    });
    const surfaced = surfacedReplyEntry('surfaced-update-pr166', 'update-pr166', 'm-pr166');
    const tail = resolveLivePeekTail([updates, surfaced], {
      isStreaming: true,
      liveTail: updates,
    });
    expect(tail).toMatchObject({
      kind: 'daemon',
      rowId: 'updates-daemon-1',
      afterEntry: surfaced,
      messages: [],
      senderLabel: 'iOS app core',
    });

    // Once a provisional direct reply is already appended after surfaced replies, liveTail is that
    // reply rather than the updates row, so no duplicate tail is created.
    const provisional: Extract<LiveRequestTimelineEntry, { kind: 'reply' }> = {
      kind: 'reply',
      id: 'reply-live',
      input: null,
      messages: [{ ...message('live-duo', 'assistant'), isStreaming: true }],
      isStreaming: true,
    };
    expect(
      resolveLivePeekTail([updates, surfaced, provisional], {
        isStreaming: true,
        liveTail: provisional,
      }),
    ).toBeNull();
  });

  it('places a client-projected streaming update after its group surfaced reply', () => {
    const entries = surfaceUpdateReplies(
      projectLiveRequestTimeline([
        human('u1'),
        message('a1', 'assistant'),
        wake('w1'),
        {
          ...message('r1', 'assistant'),
          contentBlocks: [{ type: 'text', text: 'Merged #166.' }],
        },
        wake('w2'),
        {
          ...message('r2', 'assistant'),
          isStreaming: true,
          contentBlocks: [{ type: 'text', text: 'Checking Duo layout...' }],
        },
      ]),
      { streaming: true },
    );
    const updates = entries.find((e) => e.kind === 'updates')!;
    const surfaced = entries.find((e) => e.kind === 'reply' && e.surfacedFrom)!;
    const tail = resolveLivePeekTail(entries, {
      isStreaming: true,
      liveTail: updates,
      streamingUpdateId: 'update-w2',
    });
    expect(tail).toMatchObject({
      kind: 'client',
      rowId: updates.id,
      afterEntry: surfaced,
    });
    if (tail?.kind === 'client') {
      expect(tail.section.id).toBe('update-w2');
    }
  });
});

describe('hasLiveRequestTimelineWorkingIndicator', () => {
  it('returns false when streaming is off', () => {
    const req: LiveRequestTimelineEntry = {
      kind: 'request',
      id: 'req-1',
      message: human('u1'),
    };
    expect(hasLiveRequestTimelineWorkingIndicator([req], { isStreaming: false })).toBe(false);
  });

  it('returns false for a daemon-condensed surfaced update reply tail with no live section', () => {
    const updates: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-1',
      sections: [],
      daemonGroup: {
        item: {
          kind: 'updates',
          id: 'updates-1',
          startSeq: 2,
          endSeq: 3,
          totalSectionCount: 1,
          visibleUpdateCount: 1,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Monetization Developer', count: 1 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-11-06T00:00:02Z',
          lastTimestamp: '2026-11-06T00:00:03Z',
          surfacedSectionIds: ['sec-1'],
        },
        sectionMessagesByKey: {},
      },
    };
    const surfaced: LiveRequestTimelineEntry = {
      kind: 'reply',
      id: 'surfaced-sec-1',
      input: null,
      messages: [message('a-surfaced', 'assistant')],
      surfacedFrom: 'sec-1',
    };
    expect(
      hasLiveRequestTimelineWorkingIndicator([updates, surfaced], {
        isStreaming: true,
        liveMessageId: 'a-surfaced',
      }),
    ).toBe(false);
  });

  it('returns true when a request or pendingInput updates row owns a pending reply', () => {
    const req: LiveRequestTimelineEntry = {
      kind: 'request',
      id: 'req-new',
      message: human('u-new'),
    };
    expect(hasLiveRequestTimelineWorkingIndicator([req], { isStreaming: true })).toBe(true);

    const updatesWithPending: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-pending',
      sections: [],
      pendingInput: human('u-pending'),
      daemonGroup: {
        item: {
          kind: 'updates',
          id: 'updates-pending',
          startSeq: 2,
          endSeq: 3,
          totalSectionCount: 1,
          visibleUpdateCount: 1,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Builder', count: 1 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-11-06T00:00:02Z',
          lastTimestamp: '2026-11-06T00:00:03Z',
          pendingInputMessageId: 'u-pending',
        },
        sectionMessagesByKey: {},
      },
    };
    expect(
      hasLiveRequestTimelineWorkingIndicator([updatesWithPending], { isStreaming: true }),
    ).toBe(true);
  });

  it('returns true when a daemon updates row carries liveSection or pending unsurfaced section', () => {
    const updatesWithLive: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-live',
      sections: [],
      daemonGroup: {
        item: {
          kind: 'updates',
          id: 'updates-live',
          startSeq: 2,
          endSeq: 4,
          totalSectionCount: 2,
          visibleUpdateCount: 2,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Builder', count: 2 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-11-06T00:00:02Z',
          lastTimestamp: '2026-11-06T00:00:04Z',
          surfacedSectionIds: ['sec-1'],
          liveSection: {
            id: 'sec-2',
            inputMessageId: 'w-2',
            startSeq: 4,
            endSeq: 4,
            sender: { kind: 'agent', label: 'Builder' },
            message: { ...message('a-live', 'assistant'), isStreaming: true },
          },
        },
        sectionMessagesByKey: {},
      },
    };
    expect(hasLiveRequestTimelineWorkingIndicator([updatesWithLive], { isStreaming: true })).toBe(
      true,
    );

    const updatesWithUnshownSection: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-pending-peek',
      sections: [],
      daemonGroup: {
        item: {
          kind: 'updates',
          id: 'updates-pending-peek',
          startSeq: 2,
          endSeq: 4,
          totalSectionCount: 2,
          visibleUpdateCount: 2,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Builder', count: 2 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-11-06T00:00:02Z',
          lastTimestamp: '2026-11-06T00:00:04Z',
          surfacedSectionIds: ['sec-1'],
        },
        sectionMessagesByKey: {},
      },
    };
    const surfaced: LiveRequestTimelineEntry = {
      kind: 'reply',
      id: 'surfaced-sec-1',
      input: null,
      messages: [message('a-surfaced', 'assistant')],
      surfacedFrom: 'sec-1',
    };
    expect(
      hasLiveRequestTimelineWorkingIndicator([updatesWithUnshownSection, surfaced], {
        isStreaming: true,
      }),
    ).toBe(true);
  });

  it('tracks live direct reply streaming and rejects settled unrelated replies or bare notices', () => {
    const settledReply: LiveRequestTimelineEntry = {
      kind: 'reply',
      id: 'reply-old',
      input: human('u1'),
      messages: [message('a-old', 'assistant')],
    };
    expect(
      hasLiveRequestTimelineWorkingIndicator([settledReply], {
        isStreaming: true,
        liveMessageId: 'a-other',
      }),
    ).toBe(false);
    expect(
      hasLiveRequestTimelineWorkingIndicator([settledReply], {
        isStreaming: true,
        liveMessageId: 'a-old',
      }),
    ).toBe(true);

    const streamingReply: LiveRequestTimelineEntry = {
      kind: 'reply',
      id: 'reply-live',
      input: human('u2'),
      messages: [{ ...message('a-live', 'assistant'), isStreaming: true }],
      isStreaming: true,
    };
    expect(hasLiveRequestTimelineWorkingIndicator([streamingReply], { isStreaming: true })).toBe(
      true,
    );

    const notice: LiveRequestTimelineEntry = {
      kind: 'notice',
      id: 'notice-1',
      message: message('n1', 'system'),
    };
    expect(hasLiveRequestTimelineWorkingIndicator([notice], { isStreaming: true })).toBe(false);
  });
});

describe('isMessageRenderedInlineInLiveTimeline', () => {
  it('returns true only when the message mounts directly in a non-tool top-level entry', () => {
    const entries: LiveRequestTimelineEntry[] = [
      { kind: 'request', id: 'req-u1', message: human('u1') },
      {
        kind: 'reply',
        id: 'reply-a1',
        input: human('u1'),
        messages: [message('tool-1', 'tool'), message('a1', 'assistant')],
      },
      {
        kind: 'reply',
        id: 'surfaced-sec-1',
        input: wake('w1'),
        messages: [message('a-surfaced', 'assistant')],
        surfacedFrom: 'sec-1',
      },
      { kind: 'notice', id: 'notice-1', message: message('n1', 'system') },
    ];

    expect(isMessageRenderedInlineInLiveTimeline(entries, 'a1')).toBe(true);
    expect(isMessageRenderedInlineInLiveTimeline(entries, 'a-surfaced')).toBe(true);
    expect(isMessageRenderedInlineInLiveTimeline(entries, 'n1')).toBe(true);
    expect(isMessageRenderedInlineInLiveTimeline(entries, 'tool-1')).toBe(false);
    expect(isMessageRenderedInlineInLiveTimeline(entries, 'missing-id')).toBe(false);
    expect(isMessageRenderedInlineInLiveTimeline(entries, 'a1', new Set(['a1']))).toBe(false);
  });

  it('returns false for messages folded into client or daemon updates groups', () => {
    const clientUpdates: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-1',
      sections: [{ id: 'update-w1', input: wake('w1'), messages: [message('a-folded')] }],
    };
    const daemonUpdates: LiveRequestTimelineEntry = {
      kind: 'updates',
      id: 'updates-2',
      sections: [],
      daemonGroup: {
        item: {
          kind: 'updates',
          id: 'updates-2',
          startSeq: 1,
          endSeq: 2,
          totalSectionCount: 1,
          visibleUpdateCount: 1,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Builder', count: 1 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-11-06T00:00:01Z',
          lastTimestamp: '2026-11-06T00:00:02Z',
          liveSection: {
            id: 'update-live',
            inputMessageId: 'w2',
            startSeq: 1,
            endSeq: 2,
            sender: { kind: 'agent', label: 'Builder' },
            message: message('a-live-update'),
          },
        },
        sectionMessagesByKey: {},
      },
    };

    expect(isMessageRenderedInlineInLiveTimeline([clientUpdates, daemonUpdates], 'a-folded')).toBe(
      false,
    );
    expect(
      isMessageRenderedInlineInLiveTimeline([clientUpdates, daemonUpdates], 'a-live-update'),
    ).toBe(false);
  });
});
