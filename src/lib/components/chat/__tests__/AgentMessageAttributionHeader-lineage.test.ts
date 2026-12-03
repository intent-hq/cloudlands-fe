/**
 * @vitest-environment jsdom
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { store } from '$store/renderer/store';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
import AgentMessageAttributionHeader from '../AgentMessageAttributionHeader.svelte';

const { handleLinkMock } = vi.hoisted(() => ({ handleLinkMock: vi.fn() }));
vi.mock('$features/navigation/link-handler', () => ({ handleLink: handleLinkMock }));

const SENDER = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';
const timestamp = '2026-12-03T12:00:00.000Z';
let counter = 0;

/** A lineage attribution from a fresh workspace id, optionally known to the store. */
function lineage({ liveTitle }: { liveTitle?: string } = {}) {
  counter += 1;
  const workspaceId = `amber-falcon-${counter}`;
  if (liveTitle) {
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(workspaceId),
        title: liveTitle,
        branch: 'main',
        status: WorkspaceStatus.Active,
        changesets: [],
        timeline: [],
        conversationInfo: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        lastActivity: timestamp,
      } as unknown as Workspace),
    );
  }
  const attribution = getAgentMessageAttribution({
    type: 'lineage_message',
    fromAgentId: SENDER,
    fromAgentName: `Builder, workspace ${workspaceId} "Fix login"`,
    fromWorkspaceId: workspaceId,
  });
  if (!attribution) throw new Error('fixture must parse');
  return { attribution, workspaceId };
}

let dispose: (() => void) | undefined;
beforeAll(() => {
  dispose = store.init();
});
afterAll(() => dispose?.());

afterEach(() => {
  cleanup();
  handleLinkMock.mockReset();
});

describe('AgentMessageAttributionHeader for a sender in another workspace', () => {
  it('opens the sender conversation and its workspace when the viewer can see the workspace', async () => {
    const { attribution, workspaceId } = lineage({ liveTitle: 'Fix login redirect loop' });
    const ontoggle = vi.fn();
    render(AgentMessageAttributionHeader, {
      attribution,
      expanded: false,
      controlsId: 'body',
      ontoggle,
    });

    await fireEvent.click(screen.getByRole('button', { name: /Builder/ }));
    expect(handleLinkMock).toHaveBeenLastCalledWith(
      `intent://local/${workspaceId}/agent/${SENDER}`,
      expect.anything(),
    );

    await fireEvent.click(screen.getByRole('button', { name: /Fix login redirect loop/ }));
    expect(handleLinkMock).toHaveBeenLastCalledWith(
      `intent://local/workspace/${workspaceId}`,
      expect.anything(),
    );
    expect(ontoggle).not.toHaveBeenCalled();
  });

  it('shows the stamped title without navigation when the workspace is unknown to the viewer', async () => {
    const { attribution } = lineage();
    render(AgentMessageAttributionHeader, {
      attribution,
      expanded: false,
      controlsId: 'body',
      ontoggle: vi.fn(),
    });

    expect(screen.getByRole('img', { name: /Fix login/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Builder/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Fix login/ })).toBeNull();
    await fireEvent.click(screen.getByText('Builder'));
    expect(handleLinkMock).not.toHaveBeenCalled();
  });

  it('omits navigation in a read-only transcript', () => {
    const { attribution } = lineage({ liveTitle: 'Fix login redirect loop' });
    render(AgentMessageAttributionHeader, {
      attribution,
      expanded: false,
      controlsId: 'body',
      ontoggle: vi.fn(),
      readOnly: true,
    });

    expect(screen.queryByRole('button', { name: /Builder/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Fix login redirect loop/ })).toBeNull();
  });

  it('returns to the source row from the pinned header instead of navigating', async () => {
    const { attribution } = lineage({ liveTitle: 'Fix login redirect loop' });
    const onPinnedActivate = vi.fn();
    render(AgentMessageAttributionHeader, {
      attribution,
      expanded: false,
      controlsId: '',
      ontoggle: vi.fn(),
      onPinnedActivate,
    });

    await fireEvent.click(screen.getByRole('button', { name: /Fix login redirect loop/ }));
    expect(onPinnedActivate).toHaveBeenCalled();
    expect(handleLinkMock).not.toHaveBeenCalled();
  });
});
