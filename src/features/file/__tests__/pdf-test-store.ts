import { runSaga, stdChannel } from 'redux-saga';
import {
  pdfPreviewReducer,
  initialState,
} from '$store/renderer/slices/pdf-preview/pdf-preview-slice';

type SharedStore = { dispatch: (action: any) => unknown; emitState: () => void };

/**
 * Production PDF reducer and saga for a lifecycle test's shared app store mock:
 *
 *   const parts = createPdfStoreParts();
 *   const store = createAppStoreMock(parts);
 *   return { store: Object.assign(store, parts.members(store)) };
 */
export function createPdfStoreParts() {
  let state = { pdfPreview: initialState };
  const channel = stdChannel();
  let emitState = () => {};
  return {
    state: () => state,
    dedupeEmits: true,
    dispatch(action: { type: string }) {
      state = { pdfPreview: pdfPreviewReducer(state.pdfPreview, action as never) };
      channel.put(action);
      emitState();
      return action;
    },
    members(store: SharedStore) {
      emitState = store.emitState;
      return {
        init() {
          state = { pdfPreview: initialState };
        },
        runSaga(saga: () => Generator) {
          const task = runSaga({ channel, dispatch: store.dispatch, getState: () => state }, saga);
          return () => task.cancel();
        },
      };
    },
  };
}
