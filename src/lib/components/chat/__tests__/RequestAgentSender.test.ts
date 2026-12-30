/**
 * @vitest-environment jsdom
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { store } from '$store/renderer/store';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
import RequestAgentSender from '../RequestAgentSender.svelte';

const { handleLinkMock } = vi.hoisted(() => ({ handleLinkMock: vi.fn() }));
vi.mock('$features/navigation/link-handler', () => ({ handleLink: handleLinkMock }));

const SENDER = 'agent-0f3c9a52-7d1e-4b8a-9c61-2e5d4f7a8b90';
const VIEWING = 'quiet-otter';
const timestamp = '2026-12-03T12:00:00.000Z';
let counter = 0;

function makeLineage({
  liveTitle,
  senderVerified = true,
}: { liveTitle?: string; senderVerified?: boolean } = {}) {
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
    ...(senderVerified ? { senderVerified: true } : {}),
  });
  if (attribution?.kind !== 'lineage') throw new Error('fixture must parse');
  return { attribution, workspaceId };
}

let dispose: (() => void) | undefined;
beforeAll(() => {
  dispose = store.init();
});

beforeEach(() => {
  admitLegacyPrincipal('owner', { lineageSenderVerified: 1 });
});

afterAll(() => dispose?.());

afterEach(() => {
  cleanup();
  handleLinkMock.mockReset();
});

describe('RequestAgentSender', () => {
  it('routes confirmed lineage sender and workspace links via handleLink to the sender workspace', async () => {
    const { attribution, workspaceId } = makeLineage({ liveTitle: 'Fix login redirect loop' });
    render(RequestAgentSender, {
      attribution,
      conversationWorkspaceId: VIEWING,
    });

    await fireEvent.click(screen.getByTestId('request-agent-sender-link'));
    expect(handleLinkMock).toHaveBeenLastCalledWith(
      `intent://local/${workspaceId}/agent/${SENDER}`,
      expect.anything(),
    );

    await fireEvent.click(screen.getByTestId('request-agent-sender-workspace'));
    expect(handleLinkMock).toHaveBeenLastCalledWith(
      `intent://local/workspace/${workspaceId}`,
      expect.anything(),
    );
  });

  it('degrades unverified lineage attribution to plain agent attribution with no workspace chip', () => {
    const { attribution } = makeLineage({
      liveTitle: 'Fix login redirect loop',
      senderVerified: false,
    });
    render(RequestAgentSender, {
      attribution,
      conversationWorkspaceId: VIEWING,
    });

    expect(screen.queryByTestId('request-agent-sender-workspace')).toBeNull();
    expect(screen.getByTestId('request-agent-sender-link')).toBeTruthy();
  });

  it('renders plain non-navigable text when readOnly is true', () => {
    const { attribution } = makeLineage({ liveTitle: 'Fix login redirect loop' });
    render(RequestAgentSender, {
      attribution,
      conversationWorkspaceId: VIEWING,
      readOnly: true,
    });

    expect(screen.queryByTestId('request-agent-sender-link')).toBeNull();
    expect(screen.getByTestId('request-agent-sender-workspace').tagName).toBe('SPAN');
  });
});
