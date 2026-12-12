import { expect, it } from 'vitest';
import { WorkspaceStatus } from '$shared/types';
import { validVoiceTarget } from './bench-voice-target';

const context = {
  connectionId: 'mac',
  workspaceId: 'workspace',
  panelId: 'panel',
  tabId: 'chat',
  agentId: 'agent',
  label: 'Chat',
};
const agent = { workspaceId: 'workspace' };
const tabs = [{ id: 'chat', agentId: 'agent' }];

it.each([
  WorkspaceStatus.Archived,
  WorkspaceStatus.Retired,
  WorkspaceStatus.Deleted,
  WorkspaceStatus.Inactive,
  undefined,
])('rejects a workspace with status %s', (status) => {
  expect(validVoiceTarget(context, status, agent, tabs)).toBe(false);
});

it('requires the original live agent in the original workspace and tab', () => {
  const check = (session?: { workspaceId: string; retiredAt?: string }, currentTabs = tabs) =>
    validVoiceTarget(context, WorkspaceStatus.Active, session, currentTabs);
  expect(check(agent)).toBe(true);
  expect(check()).toBe(false);
  expect(check({ ...agent, retiredAt: '2026-12-12' })).toBe(false);
  expect(check({ workspaceId: 'other' })).toBe(false);
  expect(check(agent, [])).toBe(false);
  expect(check(agent, [{ id: 'chat', agentId: 'replacement' }])).toBe(false);
});

it('allows a browser without an agent and a workspace without a tab', () => {
  expect(
    validVoiceTarget({ ...context, agentId: undefined }, WorkspaceStatus.Active, undefined, [
      { id: 'chat' },
    ]),
  ).toBe(true);
  expect(
    validVoiceTarget(
      { ...context, agentId: undefined, tabId: undefined },
      WorkspaceStatus.Active,
      undefined,
      undefined,
    ),
  ).toBe(true);
});
