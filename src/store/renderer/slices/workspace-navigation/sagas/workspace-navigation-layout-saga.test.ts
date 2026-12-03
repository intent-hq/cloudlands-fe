import { runSaga, stdChannel } from 'redux-saga';
import { describe, expect, it, vi } from 'vitest';

import { ContentType, NoteVisibility } from '$shared/types';
import { NoteId, WorkspaceId } from '$shared/types/branded-ids';
import { openAgentTabRequested } from '../../app-layout/app-layout-slice';
import {
  loadWorkspaceNotesSucceeded,
  workspaceNotesReducer,
} from '../../workspace-notes/workspace-notes-slice';
import { hydrateWorkspaceNavigation } from '../workspace-navigation-slice';
import { workspaceNavigationLayoutSaga } from './workspace-navigation-layout-saga';

const NOW = '2026-01-01T00:00:00.000Z';
function notesState(specTitle?: string) {
  const notes =
    specTitle === undefined
      ? []
      : [
          {
            id: NoteId('spec'),
            workspaceId: WorkspaceId('ws-1'),
            title: specTitle,
            content: '',
            contentType: ContentType.Markdown,
            tags: [],
            isPinned: false,
            isArchived: false,
            visibility: NoteVisibility.Workspace,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ];
  const workspaceNotes = workspaceNotesReducer(
    undefined,
    loadWorkspaceNotesSucceeded(['ws-1'], { 'ws-1': notes }),
  );
  return () => ({ workspaceNotes });
}

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('workspaceNavigationLayoutSaga', () => {
  it('rehydrates the note before the adjacent agent request', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga(
      { channel, dispatch, getState: notesState() },
      workspaceNavigationLayoutSaga,
    );
    channel.put(
      hydrateWorkspaceNavigation('ws-1', {
        mainPanel: { type: 'notes', selectedNoteId: 'spec' },
        drawer: { open: true, type: 'agent', itemId: 'agent-1' },
      }),
    );
    await settle();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      type: 'panelLayout/openTabInRightmostColumnRequested',
      payload: {
        wsId: 'ws-1',
        tab: {
          type: 'note',
          title: 'Spec',
          noteId: 'spec',
          workspaceId: 'ws-1',
          closable: true,
        },
      },
    });
    expect(dispatch).toHaveBeenNthCalledWith(
      2,
      openAgentTabRequested('ws-1', { agentId: 'agent-1', openInAdjacentPanel: true }),
    );
    task.cancel();
    await task.toPromise();
  });

  it('titles a rehydrated spec tab with the stored spec title', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga(
      { channel, dispatch, getState: notesState('Plan') },
      workspaceNavigationLayoutSaga,
    );
    channel.put(
      hydrateWorkspaceNavigation('ws-1', {
        mainPanel: { type: 'notes', selectedNoteId: 'spec' },
      } as unknown as Parameters<typeof hydrateWorkspaceNavigation>[1]),
    );
    await settle();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      payload: { tab: { type: 'note', title: 'Plan', noteId: 'spec' } },
    });
    task.cancel();
    await task.toPromise();
  });

  it('opens an agent-only drawer without forcing adjacency', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch }, workspaceNavigationLayoutSaga);
    channel.put(
      hydrateWorkspaceNavigation('ws-1', {
        mainPanel: { type: 'empty' },
        drawer: { open: true, type: 'agent', itemId: 'agent-1' },
      }),
    );
    await settle();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      openAgentTabRequested('ws-1', { agentId: 'agent-1', openInAdjacentPanel: false }),
    );
    task.cancel();
    await task.toPromise();
  });

  it('hydrates a note without reopening a closed drawer and ignores empty layouts', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch }, workspaceNavigationLayoutSaga);
    channel.put(
      hydrateWorkspaceNavigation('ws-1', {
        mainPanel: { type: 'notes', selectedNoteId: 'note-1' },
        drawer: { open: false, type: 'agent', itemId: 'agent-1' },
      }),
    );
    await settle();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      type: 'panelLayout/openTabInRightmostColumnRequested',
      payload: {
        wsId: 'ws-1',
        tab: { type: 'note', title: 'note-1', noteId: 'note-1', workspaceId: 'ws-1' },
      },
    });

    dispatch.mockClear();
    channel.put(
      hydrateWorkspaceNavigation('ws-1', {
        mainPanel: { type: 'empty' },
        drawer: { open: false, type: null, itemId: null },
      }),
    );
    await settle();
    expect(dispatch).not.toHaveBeenCalled();
    task.cancel();
    await task.toPromise();
  });
});
