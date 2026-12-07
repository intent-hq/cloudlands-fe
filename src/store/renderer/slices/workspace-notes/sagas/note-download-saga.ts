import { call, takeEvery, type SagaGenerator } from 'typed-redux-saga';

import {
  buildNoteMarkdownFileName,
  triggerBrowserMarkdownDownload,
} from '$features/notes/utils/note-markdown-download';
import { appClient } from '$lib/client';
import { notify } from '$lib/components/patterns/notify';
import { invoke } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import type { FileIpc, IpcResponse } from '$shared/ipc';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { m } from '$shared/paraglide/messages.js';
import type { Note } from '$shared/types';
import { isNoteContentStale } from '$shared/utils/note-content';

import { selectNoteById, selectWorkspaceNotesState } from '../workspace-notes-selectors';
import { downloadNoteMarkdownRequested } from '../workspace-notes-slice';

const logger = createLogger('NoteDownloadSaga');

type SaveMarkdownResult = IpcResponse<FileIpc.SaveMarkdownResponse> & {
  canceled?: boolean;
  unsupported?: boolean;
};

function* handleDownloadNoteMarkdown(
  inFlightDownloads: Set<string>,
  action: ReturnType<typeof downloadNoteMarkdownRequested>,
): SagaGenerator<void> {
  const [workspaceId, noteId] = action.payload;
  if (!workspaceId || !noteId) return;

  const key = `${workspaceId}:${noteId}`;
  if (inFlightDownloads.has(key)) return;
  inFlightDownloads.add(key);

  try {
    const wsState = yield* selectWorkspaceNotesState.effect(workspaceId);
    const cachedNote = yield* selectNoteById.effect(workspaceId, noteId);
    const needsFetch =
      !cachedNote ||
      isNoteContentStale(cachedNote) ||
      cachedNote.contentTruncated === true ||
      Boolean(wsState.staleContentByNoteId[noteId]);

    let note: Note | null = cachedNote ?? null;
    if (needsFetch) {
      note = yield* call([appClient.notes, appClient.notes.get], noteId, workspaceId);
    }

    if (!note || note.contentTruncated === true) {
      notify.error(m.workspace_notes_downloadFailed_error());
      return;
    }

    const fileName = buildNoteMarkdownFileName(note);
    const content = note.content ?? '';

    if (!isElectronPlatform()) {
      triggerBrowserMarkdownDownload(content, fileName);
      notify.success(m.workspace_notes_downloaded_toast({ fileName }));
      return;
    }

    const result = (yield* call(invoke, IPC_CHANNELS.FILE.SAVE_MARKDOWN, {
      content,
      fileName,
    })) as SaveMarkdownResult;

    if (result?.unsupported) {
      triggerBrowserMarkdownDownload(content, fileName);
      notify.success(m.workspace_notes_downloaded_toast({ fileName }));
      return;
    }

    if (result?.success && result.data?.filePath) {
      notify.success(m.fileExplorer_tree_downloadSuccess_toast({ filePath: result.data.filePath }));
      return;
    }

    if (!result?.canceled) {
      notify.error(result?.error?.message || m.workspace_notes_downloadFailed_error());
    }
  } catch (error) {
    logger.error('Failed to download note as Markdown', error as Error, { workspaceId, noteId });
    notify.error(m.workspace_notes_downloadFailed_error());
  } finally {
    inFlightDownloads.delete(key);
  }
}

export function* noteDownloadSaga(): SagaGenerator<void> {
  const inFlightDownloads = new Set<string>();
  yield* takeEvery(downloadNoteMarkdownRequested, handleDownloadNoteMarkdown, inFlightDownloads);
}
