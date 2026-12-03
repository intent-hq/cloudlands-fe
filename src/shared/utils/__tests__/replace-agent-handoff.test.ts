import { describe, expect, it } from 'vitest';

import type { AgentSession } from '$shared/types/agent-session';
import {
  applyReplaceAgentModel,
  buildReplaceAgentHandoffMessage,
  replaceAgentPlacement,
} from '../replace-agent-handoff';

describe('buildReplaceAgentHandoffMessage', () => {
  it('interpolates the exact agent name and specialist into the create call', () => {
    const message = buildReplaceAgentHandoffMessage({
      agentName: 'Release Coordinator',
      specialist: 'implementor',
    });

    expect(message).toContain(
      'ws.agent.create("Release Coordinator", kickoffMessage, { topLevel: true, specialist: "implementor" })',
    );
    expect(message).toContain('EXACT current name ("Release Coordinator")');
    expect(message).toContain('keep the same specialist ("implementor")');
  });

  it('omits the specialist option but still asks for specialist parity when unknown', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'Solo Agent' });

    expect(message).toContain('ws.agent.create("Solo Agent", kickoffMessage, { topLevel: true })');
    expect(message).not.toContain('specialist:');
    expect(message).toContain('pass that exact same `specialist` value');
  });

  it('directs a gradual hand-off dialog answered via ws.agent.send', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'A' });

    expect(message).toContain('ws.agent.send');
    expect(message).toContain('gradually instead of all at once');
    expect(message).toContain('invite the replacement to ask questions');
  });

  it('keeps children monitored by the old agent and never transfers them', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'A' });

    expect(message).toContain('Keep monitoring your own in-flight child agents');
    expect(message).toContain('child agents are NOT transferred');
  });

  it('directs re-arming hooks, PR monitors, subscriptions, and watches on the replacement', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'A' });

    expect(message).toContain('ws.hook.*');
    expect(message).toContain('ws.pr.monitor');
    expect(message).toContain('event subscriptions');
    expect(message).toContain('agent watches');
    expect(message).toContain('cancel your own');
  });

  it('requires mutual agreement before retiring via ws.agent.retire', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'A' });

    expect(message).toContain('MUTUALLY agree');
    expect(message).toContain('ws.agent.retire(reason)');
  });

  it('never references the removed spawnPeer API', () => {
    const withSpecialist = buildReplaceAgentHandoffMessage({
      agentName: 'A',
      specialist: 'verifier',
    });
    const withoutSpecialist = buildReplaceAgentHandoffMessage({ agentName: 'A' });

    expect(withSpecialist).not.toContain('spawnPeer');
    expect(withoutSpecialist).not.toContain('spawnPeer');
  });

  it('escapes quotes in agent names so the call shape stays valid', () => {
    const message = buildReplaceAgentHandoffMessage({ agentName: 'The "Fixer"' });

    expect(message).toContain(
      'ws.agent.create("The \\"Fixer\\"", kickoffMessage, { topLevel: true })',
    );
  });
});

describe('replacement model', () => {
  const model = { providerId: 'codex', modelId: 'gpt-5.5' };

  it('adds the picked provider and bare model id to the create options', () => {
    const message = buildReplaceAgentHandoffMessage({
      agentName: 'Release Coordinator',
      specialist: 'implementor',
      model,
    });

    expect(message).toContain(
      'ws.agent.create("Release Coordinator", kickoffMessage, { topLevel: true, specialist: "implementor", provider: "codex", model: "gpt-5.5" })',
    );
  });

  it('rebuilds unedited text for a new pick', () => {
    const params = { agentName: 'A', specialist: null };
    const text = buildReplaceAgentHandoffMessage(params);

    expect(applyReplaceAgentModel(text, params, null, model)).toBe(
      buildReplaceAgentHandoffMessage({ ...params, model }),
    );
  });

  it('keeps user edits and swaps only the create options', () => {
    const params = { agentName: 'A', specialist: 'implementor' };
    const edited = `${buildReplaceAgentHandoffMessage({ ...params, model })}\n\nAlso finish the docs.`;
    const next = { providerId: 'claude-code', modelId: 'opus' };

    const result = applyReplaceAgentModel(edited, params, model, next);

    expect(result).toContain('Also finish the docs.');
    expect(result).toContain(
      '{ topLevel: true, specialist: "implementor", provider: "claude-code", model: "opus" }',
    );
    expect(result).not.toContain('gpt-5.5');
  });

  it('drops the model options when the pick returns to the current model', () => {
    const params = { agentName: 'A' };
    const edited = `${buildReplaceAgentHandoffMessage({ ...params, model })} Extra.`;

    const result = applyReplaceAgentModel(edited, params, model, null);

    expect(result).toContain('ws.agent.create("A", kickoffMessage, { topLevel: true })');
    expect(result).not.toContain('provider:');
  });

  it('appends a model line when the user rewrote the create call', () => {
    const params = { agentName: 'A' };
    const edited = 'Hand off to a new agent with ws.agent.create("A", msg, {topLevel:true}).';

    const result = applyReplaceAgentModel(edited, params, null, model);

    expect(result.startsWith(edited)).toBe(true);
    expect(result).toContain('provider: "codex"');
    expect(result).toContain('model: "gpt-5.5"');
  });

  it('swaps or drops that appended model line on the next pick', () => {
    const params = { agentName: 'A' };
    const edited = 'Hand off with your own create call.';
    const withCodex = applyReplaceAgentModel(edited, params, null, model);
    const next = { providerId: 'claude-code', modelId: 'opus' };

    const swapped = applyReplaceAgentModel(withCodex, params, model, next);
    expect(swapped).toContain('model: "opus"');
    expect(swapped).not.toContain('gpt-5.5');

    expect(applyReplaceAgentModel(swapped, params, next, null)).toBe(edited);
  });
});

describe('replacement placement', () => {
  const model = { providerId: 'codex', modelId: 'gpt-5.5' };
  const agent = (fields: Partial<AgentSession>) => fields as AgentSession;

  it('keeps an agent on another machine on that machine', () => {
    expect(
      replaceAgentPlacement(
        agent({ nodeId: 'node-1', placement: { target: 'remote', checkout: 'isolated' } }),
      ),
    ).toEqual({ target: 'remote', nodeId: 'node-1' });
  });

  it('starts a cloud agent in a new sandbox from the same entry', () => {
    expect(
      replaceAgentPlacement(
        agent({
          nodeId: 'sandbox-1',
          placement: { target: 'e2b', checkout: 'isolated', cloudMachineId: 'e2b' },
        }),
      ),
    ).toEqual({ target: 'cloud', cloudMachineId: 'e2b' });
  });

  it('names no placement for a local agent or an unbound remote one', () => {
    expect(
      replaceAgentPlacement(agent({ placement: { target: 'local', checkout: 'shared' } })),
    ).toBeNull();
    expect(replaceAgentPlacement(agent({}))).toBeNull();
    expect(
      replaceAgentPlacement(agent({ placement: { target: 'remote', checkout: 'isolated' } })),
    ).toBeNull();
  });

  it('adds the placement to the create options and keeps it across model picks', () => {
    const params = { agentName: 'A', placement: { target: 'remote' as const, nodeId: 'node-1' } };
    const text = buildReplaceAgentHandoffMessage({ ...params, model });

    expect(text).toContain(
      '{ topLevel: true, provider: "codex", model: "gpt-5.5", placement: { target: "remote", nodeId: "node-1" } }',
    );
    const next = applyReplaceAgentModel(`${text} Extra.`, params, model, {
      providerId: 'codex',
      modelId: 'gpt-5.5-mini',
    });
    expect(next).toContain(
      'model: "gpt-5.5-mini", placement: { target: "remote", nodeId: "node-1" } }',
    );
  });
});
