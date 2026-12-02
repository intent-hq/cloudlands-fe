import { describe, expect, it } from 'vitest';
import { AgentStatus } from '$shared/types';
import { withLegacyPrincipal } from '../../test/fixtures/principal-state';
import { selectAgentCanSteer, selectForceSendSteersAgent } from './agent-steer-selectors';

const AGENT = 'agent-steer-1';

function state({
  capability = true,
  status = AgentStatus.Processing,
  steerable = true as boolean | 'omit',
  setting = true,
} = {}) {
  const base = withLegacyPrincipal({
    agentSessions: {
      byAgentId: {
        [AGENT]: {
          id: AGENT,
          workspaceId: 'ws-1',
          status,
          messages: [],
          ...(steerable === 'omit' ? {} : { steerable }),
        },
      },
    },
    userPreferences: { forceSendSteers: setting },
  } as never);
  const snapshot = base.principal.snapshot!;
  return capability
    ? {
        ...base,
        principal: {
          ...base.principal,
          snapshot: { ...snapshot, capabilities: { ...snapshot.capabilities, agentSteer: 1 } },
        },
      }
    : base;
}

describe('agent steer selectors', () => {
  it('shows Steer only for a busy steerable agent on a daemon with agentSteer: 1', () => {
    expect(selectAgentCanSteer.select(state() as never, AGENT)).toBe(true);
    expect(selectAgentCanSteer.select(state({ status: AgentStatus.Idle }) as never, AGENT)).toBe(
      false,
    );
    expect(selectAgentCanSteer.select(state({ steerable: false }) as never, AGENT)).toBe(false);
    expect(selectAgentCanSteer.select(state({ steerable: 'omit' }) as never, AGENT)).toBe(false);
    expect(selectAgentCanSteer.select(state({ capability: false }) as never, AGENT)).toBe(false);
    expect(selectAgentCanSteer.select(state() as never, 'unknown-agent')).toBe(false);
  });

  it('⌘Enter steers only with the setting on and a steerable busy agent', () => {
    expect(selectForceSendSteersAgent.select(state() as never, AGENT)).toBe(true);
    expect(selectForceSendSteersAgent.select(state({ setting: false }) as never, AGENT)).toBe(
      false,
    );
    expect(selectForceSendSteersAgent.select(state({ steerable: false }) as never, AGENT)).toBe(
      false,
    );
  });
});
