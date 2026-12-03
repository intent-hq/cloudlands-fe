import type { SettingsForm } from '$store/renderer/slices/settings-events/settings-events-types';
import { settingsEventsReducer } from '$store/renderer/slices/settings-events/settings-events-slice';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { principalReducer } from '$store/renderer/slices/principal/principal-slice';
import { createAdmittedLegacyPrincipal } from './fixtures/admitted-legacy-principal';
import {
  userPreferencesReducer,
  initialState as userPreferences,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { runSaga, stdChannel } from 'redux-saga';
import {
  guestSessionsReducer,
  initialState as guestSessions,
} from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import { connectionsReducer } from '$store/renderer/slices/connections/connections-slice';
import {
  workspaceReducer,
  initialState as workspace,
} from '$store/renderer/slices/workspace/workspace-slice';

type SharedStore = { dispatch: (action: any) => unknown; emitState: () => void };

/**
 * Production reducers and root-owned workflow sagas for a test's shared app store mock:
 *
 *   const parts = createGuestWorkflowStoreParts();
 *   const store = createAppStoreMock(parts);
 *   return { store: Object.assign(store, parts.members(store)) };
 */
export function createGuestWorkflowStoreParts() {
  const freshState = () => ({
    guestSessions,
    settingsEvents: { forms: createCollection<SettingsForm, 'formId'>('formId') },
    ...createAdmittedLegacyPrincipal(),
    workspace,
    userPreferences: { ...userPreferences, labsMultiplayerEnabled: true },
  });
  let state = freshState();
  const channel = stdChannel();
  const sagaListeners = new Set<() => void>();
  let emitState = () => {};
  const notify = () => {
    emitState();
    sagaListeners.forEach((listener) => listener());
  };
  return {
    state: () => state,
    dispatch(action: { type: string }) {
      state = {
        ...state,
        settingsEvents: settingsEventsReducer(state.settingsEvents, action as never),
        principal: principalReducer(state.principal, action as never),
        userPreferences: userPreferencesReducer(state.userPreferences, action as never),
        guestSessions: guestSessionsReducer(state.guestSessions, action as never),
        connections: connectionsReducer(state.connections, action as never),
        workspace: workspaceReducer(state.workspace, action as never),
      };
      channel.put(action);
      notify();
      return action;
    },
    members(store: SharedStore) {
      emitState = store.emitState;
      return {
        init() {
          state = freshState();
          notify();
        },
        runSaga(saga: () => Generator) {
          const reduxStore = {
            getState: () => state,
            subscribe(listener: () => void) {
              sagaListeners.add(listener);
              return () => sagaListeners.delete(listener);
            },
          };
          const task = runSaga(
            {
              channel,
              dispatch: store.dispatch,
              getState: reduxStore.getState,
              context: { reduxStore },
            },
            saga,
          );
          return () => task.cancel();
        },
      };
    },
  };
}
