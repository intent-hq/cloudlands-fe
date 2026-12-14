import { expect, it } from 'vitest';
import { AgentStatus, WorkspaceStatus } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { validVoiceTarget } from './bench-voice-target';

const context = {
  connectionId: 'mac',
  workspaceId: WorkspaceId('workspace'),
  panelId: 'panel',
  tabId: 'chat',
  agentId: 'agent',
  label: 'Chat',
};
const agent = { workspaceId: WorkspaceId('workspace'), status: AgentStatus.Active };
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
  const check = (session?: Parameters<typeof validVoiceTarget>[2], currentTabs = tabs) =>
    validVoiceTarget(context, WorkspaceStatus.Active, session, currentTabs);
  expect(check(agent)).toBe(true);
  expect(check()).toBe(false);
  expect(check({ ...agent, retiredAt: '2026-12-12' })).toBe(false);
  expect(check({ ...agent, pendingDeleteAt: '2026-12-12' })).toBe(false);
  expect(check({ ...agent, status: AgentStatus.Deleted })).toBe(false);
  expect(check({ ...agent, workspaceId: WorkspaceId('other') })).toBe(false);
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
