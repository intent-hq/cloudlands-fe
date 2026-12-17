import { call, put, race, take, takeEvery } from 'typed-redux-saga';
import { readPdf, PdfReadError } from '$features/file/services/read-pdf';
import { openWorkspaceFileInDefaultApp } from '$features/file/services/open-in-default-app';
import { notify } from '$lib/components/patterns/notify';
import { createLogger } from '$lib/utils/client-logger';
import { m } from '$shared/paraglide/messages.js';
import { workspaceUnmounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import {
  pdfPreviewRequested,
  pdfPreviewReleased,
  pdfPreviewReady,
  pdfPreviewFailed,
  pdfOpenInDefaultAppRequested,
  pdfOpenInDefaultAppFinished,
} from '../pdf-preview-slice';

const logger = createLogger('PdfPreviewSaga');

function* readPreview(action: ReturnType<typeof pdfPreviewRequested>) {
  const [viewId, requestId, workspaceId, path, options] = action.payload;
  const abort = new AbortController();
  let url: string | undefined;
  const isReleased = (next: { type: string; payload?: unknown }) =>
    (next.type === pdfPreviewReleased.type &&
      Array.isArray(next.payload) &&
      next.payload[0] === viewId &&
      next.payload[1] === requestId) ||
    (next.type === pdfPreviewRequested.type &&
      Array.isArray(next.payload) &&
      next.payload[0] === viewId) ||
    (next.type === workspaceUnmounted.type &&
      Array.isArray(next.payload) &&
      next.payload[0] === workspaceId);
  try {
    const result = yield* race({
      bytes: options?.assetId
        ? call(readPdf, workspaceId, path, abort.signal, options.gitRootId, options.assetId)
        : call(readPdf, workspaceId, path, abort.signal, options?.gitRootId),
      released: take(isReleased),
    });
    if (!result.bytes) return;
    // Redux holds only the revocable URL/status; binary bytes stay in the browser's Blob store.
    url = URL.createObjectURL(
      new Blob([result.bytes], { type: options?.mimeType ?? 'application/pdf' }),
    );
    yield* put(pdfPreviewReady(viewId, requestId, url));
    yield* take(isReleased);
  } catch (error) {
    const reason = error instanceof PdfReadError ? error.reason : 'load';
    logger.warn('Failed to read PDF binary preview', {
      workspaceId,
      path,
      assetId: options?.assetId,
      gitRootId: options?.gitRootId,
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
    yield* put(pdfPreviewFailed(viewId, requestId, reason));
  } finally {
    abort.abort();
    if (url) URL.revokeObjectURL(url);
  }
}

function* openInDefaultApp(action: ReturnType<typeof pdfOpenInDefaultAppRequested>) {
  const [viewId, workspaceId, path, options] = action.payload;
  try {
    const result = yield* call(openWorkspaceFileInDefaultApp, {
      workspaceId,
      path: options?.assetId ? undefined : path,
      assetId: options?.assetId,
      gitRootId: options?.gitRootId,
      fileName: options?.fileName || path,
    });
    if (!result?.success) {
      logger.error('Failed to open PDF in default app', undefined, {
        workspaceId,
        filePath: path,
        assetId: options?.assetId,
        gitRootId: options?.gitRootId,
        error: result?.error,
      });
      notify.error(result?.error?.message || m.file_pdf_openDefaultAppFailed_error());
    }
  } catch (cause) {
    logger.error('Failed to open PDF in default app', cause, {
      workspaceId,
      filePath: path,
      assetId: options?.assetId,
      gitRootId: options?.gitRootId,
    });
    notify.error(m.file_pdf_openDefaultAppFailed_error());
  } finally {
    yield* put(pdfOpenInDefaultAppFinished(viewId));
  }
}

export function* pdfPreviewSaga() {
  yield* takeEvery(pdfPreviewRequested, readPreview);
  yield* takeEvery(pdfOpenInDefaultAppRequested, openInDefaultApp);
}
