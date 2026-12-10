/**
 * @vitest-environment jsdom
 *
 * The composer gate reads the capability and the two settings from the store.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentSession, Workspace } from '$shared/types';
import { store } from '$store/renderer/store';
import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
import {
  setWorkspaceEntity,
  setWorkspaceHasLoaded,
} from '$store/renderer/slices/workspace/workspace-slice';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { resumePromptForSend } from './resume-cost-gate';
import { resumePromptEnabledHydrated, resumePromptThresholdHydrated } from './resume-cost-slice';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const session = {
  id: 'agent-1',
  name: 'Backend Dev',
  workspaceId: 'ws-1',
  compactable: true,
  contextUsage: {
    used: 250_000,
    size: 1_000_000,
    updatedAt: '2026-12-06T10:00:00Z',
    cacheExpiresAt: '2026-12-06T11:00:00Z',
  },
} as AgentSession;

function admit(
  role: 'owner' | 'guest',
  capabilities: Parameters<typeof admitLegacyPrincipal>[1],
): void {
  admitLegacyPrincipal(role, capabilities);
  store.dispatch(
    setWorkspaceEntity({
      id: 'ws-1' as Workspace['id'],
      title: 'Workspace',
      status: 'active' as Workspace['status'],
      myRole: role === 'owner' ? 'owner' : 'collaborator',
      canManage: role === 'owner',
    } as Workspace),
  );
  store.dispatch(
    Reflect.apply(setWorkspaceHasLoaded, null, [
      true,
      'local',
      selectPrincipalActionContext.select(store.state),
    ]),
  );
}

const gate = () => resumePromptForSend(store.state, 'agent-1', { session, now: NOW });

describe('resumePromptForSend', () => {
  let cleanupStore: (() => void) | undefined;

  beforeEach(() => {
    cleanupStore = store.init();
  });

  afterEach(() => {
    cleanupStore?.();
  });

  it('is off by default even on a daemon with agentCompact', () => {
    admit('owner', { agentCompact: 1, agentHandOff: 1 });
    expect(gate()).toBeNull();
  });

  it('asks on a daemon with agentCompact when enabled', () => {
    admit('owner', { agentCompact: 1, agentHandOff: 1 });
    store.dispatch(resumePromptEnabledHydrated(true));
    expect(gate()).toMatchObject({ canCompact: true, canHandOff: true, usedTokens: 250_000 });
  });

  it('never asks on an older daemon', () => {
    admit('owner', {});
    store.dispatch(resumePromptEnabledHydrated(true));
    expect(gate()).toBeNull();
  });

  it('offers no hand-off without agentHandOff', () => {
    admit('owner', { agentCompact: 1 });
    store.dispatch(resumePromptEnabledHydrated(true));
    expect(gate()?.canHandOff).toBe(false);
  });

  it('offers compact but no hand-off to a guest who cannot create agents', () => {
    admit('guest', { agentCompact: 1, agentHandOff: 1 });
    store.dispatch(resumePromptEnabledHydrated(true));
    expect(gate()).toMatchObject({ canCompact: true, canHandOff: false });
  });

  it('follows the prompt settings', () => {
    admit('owner', { agentCompact: 1, agentHandOff: 1 });
    expect(gate()).toBeNull();
    store.dispatch(resumePromptEnabledHydrated(true));
    expect(gate()).not.toBeNull();
    store.dispatch(resumePromptThresholdHydrated(300_000));
    expect(gate()).toBeNull();
    store.dispatch(resumePromptThresholdHydrated(null));
    expect(gate()).not.toBeNull();
    store.dispatch(resumePromptEnabledHydrated(false));
    expect(gate()).toBeNull();
    store.dispatch(resumePromptEnabledHydrated(null));
    expect(gate()).toBeNull();
  });
});
