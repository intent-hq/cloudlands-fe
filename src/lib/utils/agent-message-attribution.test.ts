import { describe, expect, it } from 'vitest';
import {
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
    });
  });

  it('keeps agent names and titles that contain the separator text or quotes', () => {
    expect(
      getAgentMessageAttribution(
        lineageMetadata({
          fromAgentName: 'Ops, workspace notes, workspace amber-falcon "Ship "v2", workspace x"',
        }),
      ),
    ).toMatchObject({
      displayName: 'Ops, workspace notes',
      stampedWorkspaceTitle: 'Ship "v2", workspace x',
    });
  });

  it('keeps the whole sender name and omits the stamped title when the suffix does not match', () => {
    expect(
      getAgentMessageAttribution(
        lineageMetadata({ fromAgentName: 'Builder, workspace other-space "Fix login"' }),
      ),
    ).toEqual({
      kind: 'lineage',
      fromAgentId: SENDER,
      displayName: 'Builder, workspace other-space "Fix login"',
      rawName: 'Builder, workspace other-space "Fix login"',
      fromWorkspaceId: 'amber-falcon',
    });
  });

  it('names an unnamed sender "Agent"', () => {
    expect(getAgentMessageAttribution(lineageMetadata({ fromAgentName: undefined }))).toMatchObject(
      { displayName: 'Agent', rawName: '' },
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
    expect(resolveLineageWorkspaceTitle(attribution, 'Fix login redirect loop')).toBe(
      'Fix login redirect loop',
    );
  });

  it('falls back to the title stamped at send time when the workspace is unknown or untitled', () => {
    expect(resolveLineageWorkspaceTitle(attribution, undefined)).toBe('Fix login');
    expect(resolveLineageWorkspaceTitle(attribution, '   ')).toBe('Fix login');
  });

  it('falls back to the workspace id when no title was stamped', () => {
    const { stampedWorkspaceTitle: _omit, ...unstamped } = attribution;
    expect(resolveLineageWorkspaceTitle(unstamped, undefined)).toBe('amber-falcon');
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

  it.each([
    { workspaceKnown: false, readOnly: false },
    { workspaceKnown: true, readOnly: true },
    { workspaceKnown: false, readOnly: true },
  ])('omits both links for %o', (access) => {
    expect(getLineageMessageLinks(attribution, access)).toBe(null);
  });
});
