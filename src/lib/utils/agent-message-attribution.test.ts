import { describe, expect, it } from 'vitest';
import { workspaceUrl } from '$shared/constants/intent-links';
import {
  confirmLineageAttribution,
  getAgentMessageAttribution,
  getLineageMessageLinks,
  resolveLineageWorkspaceTitle,
  stripAgentMessageHeader,
} from './agent-message-attribution';

describe('getAgentMessageAttribution', () => {
  it('preserves ordinary agent attribution', () => {
    expect(
      getAgentMessageAttribution({
        type: 'agent_message',
        fromAgentId: 'agent-builder',
        fromAgentName: 'Builder',
      }),
    ).toEqual({
      kind: 'agent',
      fromAgentId: 'agent-builder',
      displayName: 'Builder',
      rawName: 'Builder',
    });
  });

  it('keeps the full sender name without changing raw header identity', () => {
    const name = 'Onboarding provider cards and workspace configuration';
    expect(
      getAgentMessageAttribution({
        type: 'agent_message',
        fromAgentId: 'agent-builder',
        fromAgentName: ` ${name} `,
      }),
    ).toMatchObject({ displayName: name, rawName: ` ${name} ` });
  });

  it('extracts complete Chief attribution and its canonical source link', () => {
    const sourceUrl = 'intent://local/__chief__/agent/agent-chief/message/msg-source';

    expect(
      getAgentMessageAttribution({
        type: 'chief_message',
        fromAgentId: 'agent-chief',
        fromAgentName: 'Chief of Staff',
        fromWorkspaceId: '__chief__',
        sourceMessageId: 'msg-source',
        sourceUrl,
      }),
    ).toEqual({
      kind: 'chief',
      fromAgentId: 'agent-chief',
      rawName: 'Chief of Staff',
      sourceUrl,
    });
  });

  it.each([
    { fromWorkspaceId: '__chief__', sourceMessageId: 'msg-source' },
    { fromWorkspaceId: '__chief__', sourceMessageId: 'msg-source', sourceUrl: 'not-a-link' },
    {
      fromWorkspaceId: 'wrong-workspace',
      sourceMessageId: 'msg-source',
      sourceUrl: 'intent://local/wrong-workspace/agent/agent-chief/message/msg-source',
    },
  ])('keeps the Chief label but omits unsafe source navigation for %o', (sourceMetadata) => {
    expect(
      getAgentMessageAttribution({
        type: 'chief_message',
        fromAgentId: 'agent-chief',
        ...sourceMetadata,
      }),
    ).toEqual({ kind: 'chief', fromAgentId: 'agent-chief', rawName: '' });
  });

  it('falls back to a plain message when Chief sender identity is missing', () => {
    expect(
      getAgentMessageAttribution({ type: 'chief_message', sourceMessageId: 'msg-source' }),
    ).toBe(null);
  });
});

const SENDER = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';

function lineageMetadata(overrides: Record<string, unknown> = {}) {
  return {
    type: 'lineage_message',
    fromAgentId: SENDER,
    fromAgentName: 'Builder, workspace amber-falcon "Fix login"',
    fromWorkspaceId: 'amber-falcon',
    senderVerified: true,
    ...overrides,
  };
}

describe('getAgentMessageAttribution for messages from another workspace', () => {
  it('splits the daemon-composed sender into agent name, workspace id and stamped title', () => {
    expect(getAgentMessageAttribution(lineageMetadata())).toEqual({
      kind: 'lineage',
      fromAgentId: SENDER,
      displayName: 'Builder',
      rawName: 'Builder, workspace amber-falcon "Fix login"',
      fromWorkspaceId: 'amber-falcon',
      stampedWorkspaceTitle: 'Fix login',
      senderVerified: true,
    });
  });

  it('splits on the first workspace marker, so titles may contain the marker text', () => {
    expect(
      getAgentMessageAttribution(
        lineageMetadata({
          fromAgentName: 'Ops, workspace amber-falcon "Ship "v2", workspace amber-falcon "x"',
        }),
      ),
    ).toMatchObject({
      kind: 'lineage',
      displayName: 'Ops',
      stampedWorkspaceTitle: 'Ship "v2", workspace amber-falcon "x',
    });
  });

  it.each([
    'Builder, workspace other-space "Fix login"',
    'Builder',
    'Builder, workspace amber-falcon "Fix login',
  ])('falls back to a plain agent sender when the name lacks the workspace marker: %s', (name) => {
    expect(getAgentMessageAttribution(lineageMetadata({ fromAgentName: name }))).toEqual({
      kind: 'agent',
      fromAgentId: SENDER,
      displayName: name,
      rawName: name,
    });
  });

  it('treats an unnamed sender as a plain agent named "Agent"', () => {
    expect(getAgentMessageAttribution(lineageMetadata({ fromAgentName: undefined }))).toMatchObject(
      { kind: 'agent', displayName: 'Agent', rawName: '' },
    );
  });

  it.each([
    { fromAgentId: undefined },
    { fromAgentId: '  ' },
    { fromWorkspaceId: undefined },
    { fromWorkspaceId: '' },
    { fromWorkspaceId: 42 },
    { fromWorkspaceId: 'not a workspace' },
    { fromWorkspaceId: '../amber-falcon' },
    { fromWorkspaceId: '__chief__' },
    { fromWorkspaceId: '__root__' },
  ])('returns null for missing or malformed ids %o', (overrides) => {
    expect(getAgentMessageAttribution(lineageMetadata(overrides))).toBe(null);
  });

  it('strips the daemon header built from the composed sender name', () => {
    const attribution = getAgentMessageAttribution(lineageMetadata());
    const text = `[MESSAGE FROM AGENT Builder, workspace amber-falcon "Fix login" (${SENDER})]\n\nPlease rebase.`;
    expect(stripAgentMessageHeader(text, attribution)).toBe('Please rebase.');
  });
});

describe('resolveLineageWorkspaceTitle', () => {
  const attribution = getAgentMessageAttribution(lineageMetadata());
  if (attribution?.kind !== 'lineage') throw new Error('fixture must parse');

  it('prefers the live workspace title', () => {
    expect(resolveLineageWorkspaceTitle(attribution, 'Fix login redirect loop', 'Untitled*')).toBe(
      'Fix login redirect loop',
    );
  });

  it('falls back to the title stamped at send time when the workspace is unknown or untitled', () => {
    expect(resolveLineageWorkspaceTitle(attribution, undefined, 'Untitled*')).toBe('Fix login');
    expect(resolveLineageWorkspaceTitle(attribution, '   ', 'Untitled*')).toBe('Fix login');
  });

  it("localizes the daemon's Untitled placeholder when no live title is known", () => {
    const untitled = getAgentMessageAttribution(
      lineageMetadata({ fromAgentName: 'Builder, workspace amber-falcon "Untitled"' }),
    );
    if (untitled?.kind !== 'lineage') throw new Error('fixture must parse');
    expect(resolveLineageWorkspaceTitle(untitled, undefined, 'Sans titre')).toBe('Sans titre');
    expect(resolveLineageWorkspaceTitle(untitled, 'Renamed', 'Sans titre')).toBe('Renamed');
  });

  it('falls back to the workspace id when no title was stamped', () => {
    const { stampedWorkspaceTitle: _omit, ...unstamped } = attribution;
    expect(resolveLineageWorkspaceTitle(unstamped, undefined, 'Untitled*')).toBe('amber-falcon');
  });
});

describe('getLineageMessageLinks', () => {
  const attribution = getAgentMessageAttribution(lineageMetadata());
  if (attribution?.kind !== 'lineage') throw new Error('fixture must parse');

  it('links the agent conversation and the workspace when the viewer can see the workspace', () => {
    expect(getLineageMessageLinks(attribution, { workspaceKnown: true, readOnly: false })).toEqual({
      agentUrl: `intent://local/amber-falcon/agent/${SENDER}`,
      workspaceUrl: 'intent://local/workspace/amber-falcon',
    });
  });

  it('encodes the workspace id in the workspace link', () => {
    expect(workspaceUrl('a b/c')).toBe('intent://local/workspace/a%20b%2Fc');
  });

  it.each([
    { workspaceKnown: false, readOnly: false },
    { workspaceKnown: true, readOnly: true },
    { workspaceKnown: false, readOnly: true },
  ])('omits both links for %o', (access) => {
    expect(getLineageMessageLinks(attribution, access)).toBe(null);
  });
});

describe('confirmLineageAttribution', () => {
  const genuine = getAgentMessageAttribution(lineageMetadata());
  if (genuine?.kind !== 'lineage') throw new Error('fixture must parse');
  const plain = {
    kind: 'agent',
    fromAgentId: SENDER,
    displayName: 'Builder, workspace amber-falcon "Fix login"',
    rawName: 'Builder, workspace amber-falcon "Fix login"',
  };

  it('keeps a genuine message from another workspace', () => {
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'quiet-otter',
        senderAgentWorkspaceId: undefined,
      }),
    ).toBe(genuine);
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'quiet-otter',
        senderAgentWorkspaceId: 'amber-falcon',
      }),
    ).toBe(genuine);
  });

  it('treats a same-workspace message claiming lineage as a plain agent message', () => {
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'amber-falcon',
        senderAgentWorkspaceId: undefined,
      }),
    ).toEqual(plain);
  });

  it('treats a known sender from a different workspace than claimed as a plain agent message', () => {
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: true,
        conversationWorkspaceId: 'quiet-otter',
        senderAgentWorkspaceId: 'quiet-otter',
      }),
    ).toEqual(plain);
  });

  it.each([
    { senderVerified: undefined },
    { senderVerified: false },
    { senderVerified: 'true' },
    { senderVerified: 1 },
  ])(
    'treats a message without the daemon sender marker as plain (%o), even with the capability',
    (marker) => {
      const unmarked = getAgentMessageAttribution(lineageMetadata(marker));
      if (unmarked?.kind !== 'lineage') throw new Error('fixture must parse');
      expect(unmarked.senderVerified).toBe(false);
      expect(
        confirmLineageAttribution(unmarked, {
          lineageSenderVerified: true,
          conversationWorkspaceId: 'quiet-otter',
          senderAgentWorkspaceId: 'amber-falcon',
        }),
      ).toEqual(plain);
    },
  );

  it('treats a genuine message as plain without the daemon verifying lineage senders', () => {
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: false,
        conversationWorkspaceId: 'quiet-otter',
        senderAgentWorkspaceId: 'amber-falcon',
      }),
    ).toEqual(plain);
  });

  it('cannot confirm lineage without the conversation workspace', () => {
    expect(
      confirmLineageAttribution(genuine, {
        lineageSenderVerified: true,
        conversationWorkspaceId: undefined,
        senderAgentWorkspaceId: undefined,
      }),
    ).toEqual(plain);
  });

  it('leaves other attribution kinds unchanged', () => {
    const agent = getAgentMessageAttribution({
      type: 'agent_message',
      fromAgentId: SENDER,
      fromAgentName: 'Builder',
    });
    if (!agent) throw new Error('fixture must parse');
    expect(
      confirmLineageAttribution(agent, {
        lineageSenderVerified: true,
        conversationWorkspaceId: undefined,
        senderAgentWorkspaceId: undefined,
      }),
    ).toBe(agent);
  });
});
