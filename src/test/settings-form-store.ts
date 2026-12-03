import { runSaga, stdChannel } from 'redux-saga';
import { settingsEventsReducer } from '$store/renderer/slices/settings-events/settings-events-slice';

type SharedStore = { dispatch: (action: any) => unknown; emitState: () => void };

/**
 * Production form reducer and workflow saga for a test's shared app store mock:
 *
 *   const parts = createSettingsFormStoreParts();
 *   const store = createAppStoreMock(parts);
 *   return { store: Object.assign(store, parts.members(store)) };
 */
export function createSettingsFormStoreParts() {
  const initial = () => ({ settingsEvents: settingsEventsReducer(undefined, { type: '@@init' }) });
  let state = initial();
  const channel = stdChannel();
  const actions: { type: string }[] = [];
  let emitState = () => {};
  return {
    state: () => state,
    dispatch(action: { type: string }) {
      actions.push(action);
      state = { settingsEvents: settingsEventsReducer(state.settingsEvents, action as never) };
      channel.put(action);
      emitState();
      return action;
    },
    members(store: SharedStore) {
      emitState = store.emitState;
      return {
        actions,
        init() {
          state = initial();
          actions.length = 0;
          emitState();
        },
        runSaga(saga: () => Generator) {
          const task = runSaga({ channel, dispatch: store.dispatch, getState: () => state }, saga);
          return () => task.cancel();
        },
      };
    },
  };
}
