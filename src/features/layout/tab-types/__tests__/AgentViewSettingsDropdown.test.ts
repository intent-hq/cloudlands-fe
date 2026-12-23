import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  dispatch: vi.fn(),
  desktop: undefined as unknown,
  session: undefined as unknown,
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    dispatch: mockState.dispatch,
    state: () => ({
      desktopControl: { byKey: { [JSON.stringify(['workspace', 'agent'])]: mockState.desktop } },
      agentSessions: {
        byAgentId: mockState.session ? { agent: mockState.session } : {},
      },
    }),
  });
});

import AgentViewSettingsDropdown from '../AgentViewSettingsDropdown.svelte';
import { desktopPermissionRequested } from '$store/renderer/slices/desktop-control/desktop-control-slice';
import {
  setAgentAutoApproveProposedWorkspacesRequested,
  setAgentPermissionPolicyRequested,
} from '$store/renderer/slices/workspace-agents/workspace-agents-slice';

describe('AgentViewSettingsDropdown', () => {
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.desktop = undefined;
    mockState.session = undefined;
  });
  afterEach(cleanup);

  it('omits global appearance settings from the agent settings menu', async () => {
    mockState.session = {
      id: 'agent',
      workspaceId: 'workspace',
      name: 'Agent',
      messages: [],
      permissionPolicy: null,
      effectivePermissionPolicy: 'allow',
    };
    render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });

    await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
    expect(screen.queryByRole('menuitem', { name: /^Font/ })).toBeNull();
    expect(screen.queryByRole('menuitemradio', { name: /Sans-serif|Mono/ })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Full width' })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Chat aurora' })).toBeNull();
    expect(screen.getByRole('menuitemcheckbox', { name: 'Ask before using tools' })).toBeTruthy();
  });
});

describe('desktop permission in the agent menu', () => {
  it.each([true, false])(
    'shows remembered permission %s for the current primary and changes only future starts',
    async (allowed) => {
      mockState.desktop = {
        permission: { computerId: 'computer', computerName: 'Windows workstation', allowed },
        state: { status: 'active', sessionId: 'session' },
        saving: false,
        loading: false,
      };
      render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
      await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
      const checkbox = screen.getByRole('menuitemcheckbox', { name: 'Desktop control' });
      expect(checkbox.getAttribute('aria-checked')).toBe(String(allowed));
      expect(screen.queryByText(/Windows workstation/)).toBeNull();
      expect(screen.queryByText(/use Stop to end current control/)).toBeNull();
      await fireEvent.click(checkbox);
      expect(mockState.dispatch).toHaveBeenCalledWith(
        desktopPermissionRequested('workspace', 'agent', 'computer', !allowed),
      );
    },
  );
  it('hides the setting when the primary is unsupported, unavailable or unauthorized', async () => {
    mockState.desktop = undefined;
    render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
    await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Desktop control' })).toBeNull();
  });
});

describe('ask before using tools in the agent menu', () => {
  const ASK = 'Ask before using tools';
  function agentSession(fields: Record<string, unknown>) {
    return { id: 'agent', workspaceId: 'workspace', name: 'Agent', messages: [], ...fields };
  }
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.desktop = undefined;
    mockState.session = undefined;
  });
  afterEach(cleanup);

  it.each([
    ['interactive', true, 'allow'],
    ['allow', false, 'interactive'],
    ['auto', false, 'interactive'],
    ['deny', false, 'interactive'],
  ])(
    'checks the switch from effective policy %s and sends the opposite policy',
    async (effective, checked, sent) => {
      mockState.session = agentSession({
        permissionPolicy: null,
        effectivePermissionPolicy: effective,
      });
      render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
      await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
      const toggle = screen.getByRole('menuitemcheckbox', { name: ASK });
      expect(toggle.getAttribute('aria-checked')).toBe(String(checked));
      await fireEvent.click(toggle);
      expect(mockState.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: setAgentPermissionPolicyRequested.type,
          payload: ['workspace', 'agent', sent],
        }),
      );
    },
  );

  it.each([
    ['an older daemon omits permissionPolicy', { effectivePermissionPolicy: 'allow' }],
    ['a remote agent omits effectivePermissionPolicy', { permissionPolicy: null }],
  ])('hides the toggle when %s', async (_label, fields) => {
    mockState.session = agentSession(fields);
    render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
    await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: ASK })).toBeNull();
  });

  it('hides the toggle without an agent', async () => {
    render(AgentViewSettingsDropdown);
    await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: ASK })).toBeNull();
  });
});

describe('auto-approve workspaces in the agent menu', () => {
  const AUTO_APPROVE = 'Auto-approve workspaces';
  function agentSession(fields: Record<string, unknown>) {
    return { id: 'agent', workspaceId: 'workspace', name: 'Agent', messages: [], ...fields };
  }
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.desktop = undefined;
    mockState.session = undefined;
  });
  afterEach(cleanup);

  it.each([false, true])(
    'shows auto-approve switch (%s) for foreground top-level agents and toggles it',
    async (enabled) => {
      mockState.session = agentSession({ autoApproveProposedWorkspaces: enabled });
      render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
      await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
      const toggle = screen.getByRole('menuitemcheckbox', { name: AUTO_APPROVE });
      expect(toggle.getAttribute('aria-checked')).toBe(String(enabled));
      await fireEvent.click(toggle);
      expect(mockState.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: setAgentAutoApproveProposedWorkspacesRequested.type,
          payload: ['workspace', 'agent', !enabled],
        }),
      );
    },
  );

  it.each([
    ['an older daemon omits autoApproveProposedWorkspaces', {}],
    [
      'a delegated sub-agent has parentAgentId',
      { autoApproveProposedWorkspaces: false, parentAgentId: 'parent-1' },
    ],
    [
      'a delegated sub-agent has createdByAgentId',
      { autoApproveProposedWorkspaces: false, metadata: { createdByAgentId: 'parent-1' } },
    ],
    [
      'a background agent has isBackground',
      { autoApproveProposedWorkspaces: false, isBackground: true },
    ],
  ])('hides the switch when %s', async (_label, fields) => {
    mockState.session = agentSession(fields);
    render(AgentViewSettingsDropdown, { workspaceId: 'workspace', agentId: 'agent' });
    await fireEvent.click(screen.getByRole('button', { name: 'View settings' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: AUTO_APPROVE })).toBeNull();
  });

  it('hides the trigger when hideWhenEmpty is set and no settings are visible', () => {
    mockState.session = agentSession({});
    render(AgentViewSettingsDropdown, {
      workspaceId: 'workspace',
      agentId: 'agent',
      hideWhenEmpty: true,
    });
    expect(screen.queryByTestId('agent-view-settings-trigger')).toBeNull();
  });
});
