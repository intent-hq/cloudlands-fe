import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import {
  openPanel,
  setChiefActiveAgentId,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { setActiveAgentId } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import {
  openWorkspaceFile,
  openWorkspaceNote,
} from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { AgentStatus } from '$shared/types';
import { notify } from '$lib/components/patterns/notify';

const mocks = vi.hoisted(() => ({
  backendRequest: vi.fn(),
  dispatch: vi.fn(),
  navigateToRoute: vi.fn(),
  show: vi.fn(),
  openMessage: vi.fn(),
  getWorkspace: vi.fn(),
  getAgent: vi.fn(),
}));

vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: vi.fn() } }));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => ({}), dispatch: mocks.dispatch });
});
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectCurrentWorkspace: { select: () => ({ id: 'globally-active-workspace' }) },
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.backendRequest,
  }),
);
vi.mock('./navigation.client', () => ({ navigateToRoute: mocks.navigateToRoute }));
vi.mock('./show-workspace', () => ({ openAndShowWorkspace: mocks.show }));
vi.mock('./open-message', () => ({ openMessage: mocks.openMessage }));
vi.mock('$lib/client', () => ({
  appClient: { workspaces: { get: mocks.getWorkspace }, agents: { get: mocks.getAgent } },
}));

import { handleIntentLink } from './workspaces-link-handler';

describe('handleIntentLink panel navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/');
    mocks.show.mockResolvedValue(true);
    mocks.backendRequest.mockResolvedValue({ note: { id: 'spec', title: 'Spec' } });
    mocks.getAgent.mockImplementation(async (agentId: string, workspaceId?: string) => ({
      id: agentId,
      workspaceId: workspaceId ?? CHIEF_WORKSPACE_ID,
      status: AgentStatus.Idle,
    }));
  });

  it('checks and opens a short note link in the owning chat workspace', async () => {
    await handleIntentLink('intent://local/note/spec', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
    });

    expect(mocks.backendRequest).toHaveBeenCalledWith('note.get', {
      workspaceId: 'owning-workspace',
      noteId: 'spec',
    });
    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceNote('owning-workspace', 'spec', {
        openInAdjacentPanel: false,
        openInNewAdjacentPanel: false,
        sourcePanelId: 'panel-chat',
      }),
    );
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it('preserves the request for a fresh adjacent panel', async () => {
    await handleIntentLink('intent://local/note/spec', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-note',
      openInAdjacentPanel: true,
      openInNewAdjacentPanel: true,
    });

    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceNote('owning-workspace', 'spec', {
        openInAdjacentPanel: true,
        openInNewAdjacentPanel: true,
        sourcePanelId: 'panel-note',
      }),
    );
  });

  it('opens an encoded PDF app link in the owning workspace', async () => {
    await handleIntentLink('intent://local/file/docs/r%C3%A9sum%C3%A9%20%231%25.pdf', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
    });
    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceFile('owning-workspace', 'docs/résumé #1%.pdf', {
        filePathIsLiteral: true,
        openInAdjacentPanel: false,
        sourcePanelId: 'panel-chat',
        preferDiffIfChanged: true,
      }),
    );
    expect(mocks.backendRequest).not.toHaveBeenCalled();
  });

  it('opens a short file link at its line fragment in the owning chat workspace', async () => {
    await handleIntentLink('intent://local/file/src/lib/utils/foo.ts#L10', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
    });

    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceFile('owning-workspace', 'src/lib/utils/foo.ts', {
        filePathIsLiteral: true,
        line: 10,
        openInAdjacentPanel: false,
        sourcePanelId: 'panel-chat',
        preferDiffIfChanged: true,
      }),
    );
    expect(mocks.backendRequest).not.toHaveBeenCalled();
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  // intent-hq/intent#8644: an Assistant chat short link targets __chief__,
  // never the globally active workspace.
  it('opens a short file link from Assistant chat in the __chief__ workspace', async () => {
    await handleIntentLink('intent://local/file/notes/plan.md', {
      workspaceId: '__chief__',
      sourcePanelId: 'panel-chat',
    });

    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceFile('__chief__', 'notes/plan.md', {
        filePathIsLiteral: true,
        openInAdjacentPanel: false,
        sourcePanelId: 'panel-chat',
        preferDiffIfChanged: true,
      }),
    );
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it('opens a same-workspace long file link at the start of its line range', async () => {
    await handleIntentLink('intent://local/owning-workspace/file/README.md#L10-20', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
      openInAdjacentPanel: true,
    });

    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceFile('owning-workspace', 'README.md', {
        filePathIsLiteral: true,
        line: 10,
        openInAdjacentPanel: true,
        sourcePanelId: 'panel-chat',
        preferDiffIfChanged: true,
      }),
    );
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it('navigates to the target workspace for a cross-workspace file link', async () => {
    await handleIntentLink('intent://local/other-workspace/file/docs/guide.md', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
      openInAdjacentPanel: true,
    });

    expect(mocks.show).toHaveBeenCalledWith('other-workspace');
    expect(mocks.dispatch).toHaveBeenCalledWith(
      openWorkspaceFile('other-workspace', 'docs/guide.md', {
        filePathIsLiteral: true,
        openInAdjacentPanel: false,
        sourcePanelId: undefined,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('opens no file when the helper skips the cross-workspace navigation (HUD window)', async () => {
    mocks.show.mockResolvedValueOnce(false);
    await handleIntentLink('intent://local/other-workspace/file/docs/guide.md', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.show).toHaveBeenCalledWith('other-workspace');
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('shows the target workspace with a note deep link for a cross-workspace note link', async () => {
    await handleIntentLink('intent://local/other-workspace/note/spec', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.show).toHaveBeenCalledWith('other-workspace', { query: { note: 'spec' } });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('opens a canonical conversation message link at the exact message', async () => {
    await handleIntentLink('intent://local/__chief__/agent/agent-chief-1/message/msg-source-1', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.openMessage).toHaveBeenCalledWith({
      workspaceId: '__chief__',
      agentId: 'agent-chief-1',
      messageId: 'msg-source-1',
    });
    expect(mocks.backendRequest).not.toHaveBeenCalled();
  });

  it('opens a completed relay link at the exact target message', async () => {
    await handleIntentLink(
      'intent://local/target-workspace/agent/agent-target-1/message/msg-final-assistant',
      { workspaceId: '__chief__' },
    );

    expect(mocks.openMessage).toHaveBeenCalledWith({
      workspaceId: 'target-workspace',
      agentId: 'agent-target-1',
      messageId: 'msg-final-assistant',
    });
  });

  it.each(['.', '..', '%2e', '%2e%2e', '%2F', '%5C'])(
    'fails closed for unsafe message workspace segment %s',
    async (workspaceSegment) => {
      await handleIntentLink(
        `intent://local/${workspaceSegment}/agent/agent-target-1/message/msg-final-assistant`,
        { workspaceId: 'owning-workspace' },
      );

      expect(mocks.openMessage).not.toHaveBeenCalled();
      expect(mocks.navigateToRoute).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['agent', '%2e%2e'],
    ['agent', '%2F'],
    ['agent', 'agent\\other'],
    ['message', '%2e%2e'],
    ['message', '%5C'],
    ['message', 'msg/other'],
  ])('fails closed for unsafe %s segment %s', async (segmentType, unsafeSegment) => {
    const agentSegment = segmentType === 'agent' ? unsafeSegment : 'agent-target-1';
    const messageSegment = segmentType === 'message' ? unsafeSegment : 'msg-final-assistant';

    await handleIntentLink(
      `intent://local/target-workspace/agent/${agentSegment}/message/${messageSegment}`,
      { workspaceId: 'owning-workspace' },
    );

    expect(mocks.openMessage).not.toHaveBeenCalled();
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('opens the linked workspace from a workspace chat', async () => {
    mocks.getWorkspace.mockResolvedValue({ id: 'cold-heron', title: 'Fix login' });
    await handleIntentLink('intent://local/workspace/cold-heron', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
    });

    expect(notify.error).not.toHaveBeenCalled();
    expect(mocks.getWorkspace).toHaveBeenCalledWith('cold-heron');
    // The shared helper navigates and opens the workspace tab.
    expect(mocks.show).toHaveBeenCalledWith('cold-heron');
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it('passes the decoded workspace id to the helper, which encodes it once', async () => {
    mocks.getWorkspace.mockResolvedValue({ id: 'a b', title: 'Spaced' });
    await handleIntentLink('intent://local/workspace/a%20b');

    expect(mocks.getWorkspace).toHaveBeenCalledWith('a b');
    expect(mocks.show).toHaveBeenCalledWith('a b');
  });

  it.each([null, 'reject'])(
    'reports a missing workspace instead of navigating (%s)',
    async (outcome) => {
      if (outcome === 'reject') mocks.getWorkspace.mockRejectedValue(new Error('gone'));
      else mocks.getWorkspace.mockResolvedValue(null);
      await handleIntentLink('intent://local/workspace/deleted-ws', {
        workspaceId: 'owning-workspace',
      });

      expect(notify.error).toHaveBeenCalledTimes(1);
      expect(mocks.show).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    },
  );

  it('opens a same-workspace short-form agent link in the owning workspace', async () => {
    await handleIntentLink('intent://local/agent/agent-1', {
      workspaceId: 'owning-workspace',
      sourcePanelId: 'panel-chat',
      openInAdjacentPanel: true,
    });

    expect(mocks.getAgent).toHaveBeenCalledWith('agent-1', 'owning-workspace');
    expect(mocks.dispatch).toHaveBeenCalledWith(
      openAgentTabRequested('owning-workspace', {
        agentId: 'agent-1',
        openInAdjacentPanel: true,
        sourcePanelId: 'panel-chat',
      }),
    );
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it('navigates cross-workspace via ?agent= deep link for another workspace agent', async () => {
    await handleIntentLink('intent://local/other-workspace/agent/agent-2', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.getAgent).toHaveBeenCalledWith('agent-2', 'other-workspace');
    expect(mocks.show).toHaveBeenCalledWith('other-workspace', { query: { agent: 'agent-2' } });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('focuses the Assistant thread for a __chief__ agent link and navigates to / when elsewhere', async () => {
    window.history.replaceState({}, '', '/workspace/owning-workspace');
    await handleIntentLink('intent://local/__chief__/agent/agent-chief-1', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.getAgent).toHaveBeenCalledWith('agent-chief-1', undefined);
    expect(mocks.dispatch).toHaveBeenCalledWith(setChiefActiveAgentId('agent-chief-1'));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      setActiveAgentId(CHIEF_WORKSPACE_ID, 'agent-chief-1'),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(openPanel('chief'));
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/');
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it('does not re-navigate to / when already on / for a __chief__ agent link', async () => {
    window.history.replaceState({}, '', '/');
    await handleIntentLink('intent://local/__chief__/agent/agent-chief-1', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.dispatch).toHaveBeenCalledWith(setChiefActiveAgentId('agent-chief-1'));
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'completed', agent: { id: 'a1', workspaceId: 'ws-1', status: AgentStatus.Completed } },
    {
      label: 'retired',
      agent: { id: 'a1', workspaceId: 'ws-1', status: AgentStatus.Idle, retiredAt: '2026-01-01' },
    },
  ])('allows $label agents to open so their transcripts remain inspectable', async ({ agent }) => {
    mocks.getAgent.mockResolvedValueOnce(agent);
    await handleIntentLink('intent://local/ws-1/agent/a1', { workspaceId: 'ws-1' });

    expect(notify.error).not.toHaveBeenCalled();
    expect(mocks.dispatch).toHaveBeenCalledWith(
      openAgentTabRequested('ws-1', {
        agentId: 'a1',
        openInAdjacentPanel: false,
        sourcePanelId: undefined,
      }),
    );
  });

  it.each([
    { reason: 'missing', outcome: null },
    { reason: 'rejected', outcome: 'reject' as const },
    {
      reason: 'deleted',
      outcome: { id: 'a1', workspaceId: 'ws-1', status: AgentStatus.Deleted },
    },
    {
      reason: 'wrong-workspace',
      outcome: { id: 'a1', workspaceId: 'other-ws', status: AgentStatus.Idle },
    },
  ])('shows Agent not found for a $reason agent link without navigating', async ({ outcome }) => {
    if (outcome === 'reject') mocks.getAgent.mockRejectedValueOnce(new Error('not found'));
    else mocks.getAgent.mockResolvedValueOnce(outcome);

    await handleIntentLink('intent://local/ws-1/agent/a1', { workspaceId: 'ws-1' });

    expect(notify.error).toHaveBeenCalledWith('Not Found', { description: 'Agent not found' });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it('shows not-found for short-form agent or message links with no open workspace', async () => {
    await handleIntentLink('intent://local/agent/a1');
    await handleIntentLink('intent://local/agent/a1/message/m1');

    expect(mocks.getAgent).not.toHaveBeenCalled();
    expect(mocks.openMessage).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledTimes(2);
  });

  it('resolves short-form message links against the current workspace after verifying the agent', async () => {
    await handleIntentLink('intent://local/agent/agent-1/message/msg-1', {
      workspaceId: 'owning-workspace',
    });

    expect(mocks.getAgent).toHaveBeenCalledWith('agent-1', 'owning-workspace');
    expect(mocks.openMessage).toHaveBeenCalledWith({
      workspaceId: 'owning-workspace',
      agentId: 'agent-1',
      messageId: 'msg-1',
    });
  });

  it('rejects a message link when the target agent is deleted or missing', async () => {
    mocks.getAgent.mockResolvedValueOnce({
      id: 'agent-1',
      workspaceId: 'owning-workspace',
      status: AgentStatus.Deleted,
    });
    await handleIntentLink('intent://local/owning-workspace/agent/agent-1/message/msg-1', {
      workspaceId: 'owning-workspace',
    });

    expect(notify.error).toHaveBeenCalledWith('Not Found', { description: 'Agent not found' });
    expect(mocks.openMessage).not.toHaveBeenCalled();
  });
});
