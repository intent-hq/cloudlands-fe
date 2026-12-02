import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openWorkspaceFile,
  openWorkspaceNote,
} from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { notify } from '$lib/components/patterns/notify';

const mocks = vi.hoisted(() => ({
  backendRequest: vi.fn(),
  dispatch: vi.fn(),
  navigateToRoute: vi.fn(),
  show: vi.fn(),
  openMessage: vi.fn(),
  getWorkspace: vi.fn(),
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
vi.mock('$lib/client', () => ({ appClient: { workspaces: { get: mocks.getWorkspace } } }));

import { handleIntentLink } from './workspaces-link-handler';

describe('handleIntentLink panel navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.show.mockResolvedValue(true);
    mocks.backendRequest.mockResolvedValue({ note: { id: 'spec', title: 'Spec' } });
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
});
