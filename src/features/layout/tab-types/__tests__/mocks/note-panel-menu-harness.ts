import { store } from '$store/renderer/store';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import { noteDownloadSaga } from '$store/renderer/slices/workspace-notes/sagas/note-download-saga';

export function startNotePanelMenuLifecycle(): () => void {
  return startRootStoreLifecycle(store, {
    startSagas: (runStore) => [runStore.runSaga(noteDownloadSaga)],
  });
}
