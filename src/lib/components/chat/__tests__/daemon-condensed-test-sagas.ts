import { store } from '$store/renderer/store';
import { condensedTimelineSaga } from '$store/renderer/slices/condensed-timeline/sagas/condensed-timeline-saga';

export function startDaemonCondensedTestSaga(): () => void {
  return store.runSaga(condensedTimelineSaga);
}
