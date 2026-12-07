import { runSaga, stdChannel } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(),
  invoke: vi.fn(),
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  isElectronPlatform: vi.fn(() => true),
}));

vi.mock('$lib/client', () => ({
  appClient: {
    notes: {
      get: mocks.getNote,
    },
  },
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: mocks.invoke,
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    success: mocks.notifySuccess,
    error: mocks.notifyError,
  },
}));

vi.mock('$lib/utils/platform-capabilities', () => ({
  isElectronPlatform: mocks.isElectronPlatform,
}));

vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { buildNoteMarkdownFileName } from '$features/notes/utils/note-markdown-download';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { ContentType, NoteVisibility, type Note } from '$shared/types';
import { NoteId, WorkspaceId } from '$shared/types/branded-ids';

import {
  downloadNoteMarkdownRequested,
  loadWorkspaceNotesSucceeded,
  noteContentInvalidated,
  workspaceNotesReducer,
} from '../workspace-notes-slice';
import { noteDownloadSaga } from './note-download-saga';

const WS = 'ws-download';

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: NoteId('note-1'),
    workspaceId: WorkspaceId(WS),
    title: 'Design Doc',
    content: '# Design Doc\n\nBody text',
    contentType: ContentType.Markdown,
    tags: [],
    isPinned: false,
    isArchived: false,
    visibility: NoteVisibility.Workspace,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createHarness(seed: Note[] = []) {
  const channel = stdChannel();
  let workspaceNotes = workspaceNotesReducer(
    undefined,
    loadWorkspaceNotesSucceeded([WS], { [WS]: seed }),
  );
  const dispatch = (action: { type: string }) => {
    workspaceNotes = workspaceNotesReducer(workspaceNotes, action as never);
    channel.put(action);
  };
  const task = runSaga(
    {
      channel,
      dispatch: (action) => dispatch(action as { type: string }),
      getState: () => ({ workspaceNotes }),
    },
    noteDownloadSaga,
  );
  return {
    dispatch,
    stop: () => task.cancel(),
  };
}

describe('buildNoteMarkdownFileName', () => {
  it('derives readable .md filenames for specs, renamed specs, and notes', () => {
    expect(buildNoteMarkdownFileName({ id: NoteId('spec'), title: '' })).toBe('Spec.md');
    expect(buildNoteMarkdownFileName({ id: NoteId('spec'), title: 'Spec' })).toBe('Spec.md');
    expect(buildNoteMarkdownFileName({ id: NoteId('spec'), title: 'Architecture Plan' })).toBe(
      'Architecture Plan.md',
    );
    expect(buildNoteMarkdownFileName({ id: NoteId('n1'), title: 'API / Auth: v2?.md' })).toBe(
      'API - Auth- v2.md',
    );
    expect(buildNoteMarkdownFileName({ id: NoteId('n2'), title: 'CON' })).toBe('CON-note.md');
    expect(buildNoteMarkdownFileName({ id: NoteId('note-abc'), title: '///' })).toBe('note-abc.md');
    expect(buildNoteMarkdownFileName({ id: NoteId('spec'), title: '   ' })).toBe('Spec.md');
  });
});

describe('noteDownloadSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isElectronPlatform.mockReturnValue(true);
    mocks.invoke.mockResolvedValue({ success: true, data: { filePath: '/dest/Design Doc.md' } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('saves a fresh cached note directly without refetching from the daemon', async () => {
    const run = createHarness([makeNote()]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.getNote).not.toHaveBeenCalled();
      expect(mocks.invoke).toHaveBeenCalledWith(IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
        content: '# Design Doc\n\nBody text',
        fileName: 'Design Doc.md',
      });
      expect(mocks.notifySuccess).toHaveBeenCalledWith(
        expect.stringContaining('/dest/Design Doc.md'),
      );
      expect(mocks.notifyError).not.toHaveBeenCalled();
    } finally {
      run.stop();
    }
  });

  it('fetches full content from the daemon for unopened slim notes', async () => {
    const slimNote = makeNote({ content: '', contentLength: 42 });
    const fullNote = makeNote({ content: '# Full content from daemon' });
    mocks.getNote.mockResolvedValue(fullNote);

    const run = createHarness([slimNote]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.getNote).toHaveBeenCalledWith('note-1', WS);
      expect(mocks.invoke).toHaveBeenCalledWith(IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
        content: '# Full content from daemon',
        fileName: 'Design Doc.md',
      });
    } finally {
      run.stop();
    }
  });

  it('refetches from the daemon when cached content was invalidated while closed', async () => {
    mocks.getNote.mockResolvedValue(makeNote({ content: '# Updated content' }));

    const run = createHarness([makeNote()]);
    try {
      run.dispatch(noteContentInvalidated(WS, 'note-1'));
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.getNote).toHaveBeenCalledWith('note-1', WS);
      expect(mocks.invoke).toHaveBeenCalledWith(IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
        content: '# Updated content',
        fileName: 'Design Doc.md',
      });
    } finally {
      run.stop();
    }
  });

  it('fetches the complete body for a truncated note and refuses to save if still truncated', async () => {
    const truncated = makeNote({
      id: NoteId('spec'),
      title: 'Spec',
      content: 'prefix only',
      contentTruncated: true,
      contentBytes: 900_000,
    });
    mocks.getNote.mockResolvedValueOnce(
      makeNote({ id: NoteId('spec'), title: 'Spec', content: 'full multi-page spec' }),
    );

    const run = createHarness([truncated]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'spec'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.getNote).toHaveBeenCalledWith('spec', WS);
      expect(mocks.invoke).toHaveBeenCalledWith(IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
        content: 'full multi-page spec',
        fileName: 'Spec.md',
      });

      mocks.invoke.mockClear();
      mocks.getNote.mockResolvedValueOnce(truncated);
      run.dispatch(downloadNoteMarkdownRequested(WS, 'spec'));
      await vi.waitFor(() => expect(mocks.notifyError).toHaveBeenCalledTimes(1));
      expect(mocks.invoke).not.toHaveBeenCalled();
    } finally {
      run.stop();
    }
  });

  it('saves an empty note without fetching or failing', async () => {
    const run = createHarness([makeNote({ content: '', contentLength: 0 })]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.getNote).not.toHaveBeenCalled();
      expect(mocks.invoke).toHaveBeenCalledWith(IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
        content: '',
        fileName: 'Design Doc.md',
      });
    } finally {
      run.stop();
    }
  });

  it('stays quiet when the user cancels the save dialog', async () => {
    mocks.invoke.mockResolvedValue({ success: false, canceled: true });
    const run = createHarness([makeNote()]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      expect(mocks.notifySuccess).not.toHaveBeenCalled();
      expect(mocks.notifyError).not.toHaveBeenCalled();
    } finally {
      run.stop();
    }
  });

  it('falls back to a browser Blob download on web builds', async () => {
    mocks.isElectronPlatform.mockReturnValue(false);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-md');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const run = createHarness([makeNote()]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));

      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-md');
      expect(mocks.notifySuccess).toHaveBeenCalledWith(expect.stringContaining('Design Doc.md'));
    } finally {
      run.stop();
    }
  });

  it('ignores duplicate requests while the same note download is already in flight', async () => {
    let resolveSave!: (value: unknown) => void;
    mocks.invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    const run = createHarness([makeNote()]);
    try {
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      run.dispatch(downloadNoteMarkdownRequested(WS, 'note-1'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

      resolveSave({ success: true, data: { filePath: '/dest/Design Doc.md' } });
      await vi.waitFor(() => expect(mocks.notifySuccess).toHaveBeenCalledTimes(1));
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
    } finally {
      run.stop();
    }
  });
});
