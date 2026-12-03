import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  handleLink: vi.fn(),
  agents: vi.fn(),
  error: vi.fn(),
}));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: mocks.dispatch,
  }),
);
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAllWorkspaceAgents: { select: mocks.agents },
  }),
);
vi.mock('$features/navigation/link-handler', () => ({ handleLink: mocks.handleLink }));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: mocks.error } }));
vi.mock('$shared/paraglide/messages.js', () => ({
  m: new Proxy({}, { get: (_, key) => () => String(key) }),
}));
import { openDiscussionReference } from './discussion-reference-navigation';
import { AgentStatus } from '$shared/types';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agents.mockReturnValue([{ id: 'agent-1' }]);
});
describe('discussion reference navigation', () => {
  it.each(['intent://local/ws/agent/agent-1', 'intent://local/agent/agent-1'])(
    'opens the actual workspace agent next to the discussion (%s)',
    async (url) => {
      await openDiscussionReference({ kind: 'agent', label: 'Astra', url }, 'ws', 'panel-1');
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'appLayout/openAgentTabRequested',
          payload: [
            'ws',
            { agentId: 'agent-1', sourcePanelId: 'panel-1', openInAdjacentPanel: true },
          ],
        }),
      );
    },
  );
  it.each([
    { state: 'missing', agents: [] },
    { state: 'retired', agents: [{ id: 'agent-1', retiredAt: '2026-01-01' }] },
    { state: 'deleted', agents: [{ id: 'agent-1', status: AgentStatus.Deleted }] },
  ])('reports a $state agent without opening a phantom tab', async ({ agents }) => {
    mocks.agents.mockReturnValue(agents);
    await openDiscussionReference(
      { kind: 'agent', label: 'Astra', url: 'intent://local/ws/agent/agent-1' },
      'ws',
    );
    expect(mocks.agents).toHaveBeenCalledWith({}, 'ws');
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalled();
  });
  it.each([
    'intent://local/ws/agent/agent-1/message/msg-1',
    'intent://local/agent/agent-1/message/msg-1',
  ])('delegates same-workspace message link %s to handleLink for active agents', async (url) => {
    const event = new MouseEvent('click');
    await openDiscussionReference(
      { kind: 'message', label: 'Reply', url, agentId: 'agent-1', messageId: 'msg-1' },
      'ws',
      'panel-1',
      event,
    );
    expect(mocks.agents).toHaveBeenCalledWith({}, 'ws');
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.handleLink).toHaveBeenCalledExactlyOnceWith(url, {
      workspaceId: 'ws',
      sourcePanelId: 'panel-1',
      openInAdjacentPanel: true,
      event,
    });
  });
  it.each([
    { state: 'missing', agents: [] },
    { state: 'retired', agents: [{ id: 'agent-1', retiredAt: '2026-01-01' }] },
    { state: 'deleted', agents: [{ id: 'agent-1', status: AgentStatus.Deleted }] },
  ])(
    'reports a $state agent for message links without calling handleLink or opening a tab',
    async ({ agents }) => {
      mocks.agents.mockReturnValue(agents);
      await openDiscussionReference(
        {
          kind: 'message',
          label: 'Reply',
          url: 'intent://local/ws/agent/agent-1/message/msg-1',
          agentId: 'agent-1',
          messageId: 'msg-1',
        },
        'ws',
        'panel-1',
      );
      expect(mocks.agents).toHaveBeenCalledWith({}, 'ws');
      expect(mocks.dispatch).not.toHaveBeenCalled();
      expect(mocks.handleLink).not.toHaveBeenCalled();
      expect(mocks.error).toHaveBeenCalled();
    },
  );
  it.each(['intent://local/file/src/a.ts', 'https://github.com/intent-hq/intent/pull/84'])(
    'uses the existing navigation handler for %s',
    async (url) => {
      const event = new MouseEvent('click');
      await openDiscussionReference(
        { kind: 'file', label: 'Reference', url },
        'ws',
        'panel-1',
        event,
      );
      expect(mocks.handleLink).toHaveBeenCalledWith(url, {
        workspaceId: 'ws',
        sourcePanelId: 'panel-1',
        openInAdjacentPanel: true,
        event,
      });
    },
  );
  it.each([
    { kind: 'pr' as const, label: 'PR', url: 'javascript:alert(1)' },
    {
      kind: 'message' as const,
      label: 'Other',
      url: 'intent://local/other/agent/agent-1/message/msg-1',
    },
    {
      kind: 'message' as const,
      label: 'Assistant',
      url: 'intent://local/__chief__/agent/agent-1/message/msg-1',
    },
  ])('revalidates incoming references before navigation ($url)', async (reference) => {
    await openDiscussionReference(reference, 'ws');
    expect(mocks.agents).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.handleLink).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
