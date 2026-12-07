import { store } from '$store/renderer/store';
import { sidebarNavSaga } from '$store/renderer/slices/sidebar-nav/sagas/sidebar-nav-saga';
import { noteDownloadSaga } from '$store/renderer/slices/workspace-notes/sagas/note-download-saga';
import { workspaceMounted } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';

export function setupContextRowsPreview(workspaceId: string) {
  const stopNav = store.runSaga(sidebarNavSaga);
  const stopDownload = store.runSaga(noteDownloadSaga);
  let disposed = false;
  queueMicrotask(() => {
    if (!disposed) store.dispatch(workspaceMounted(workspaceId));
  });
  return () => {
    disposed = true;
    stopNav();
    stopDownload();
  };
}
