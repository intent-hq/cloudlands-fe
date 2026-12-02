import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { HostExecutionContext } from '$shared/types/host-execution';

export interface HostExecutionState {
  connection: string | null;
  generation: number;
  context: HostExecutionContext | null;
  /**
   * The host's last valid `enabledProviderIds` on this connection. Unlike
   * `context` it survives an invalidation, so provider choices do not blink
   * off while the refreshed context loads; a connection change clears it.
   */
  enabledProviderIds?: string[] | null;
}

export const hostExecutionConnectionChanged = createAction<[connection: string | null]>(
  'hostExecution/connectionChanged',
);
export const hostExecutionInvalidated = createAction('hostExecution/invalidated');
export const hostExecutionReceived =
  createAction<[connection: string, generation: number, context: HostExecutionContext]>(
    'hostExecution/received',
  );
/** The current connection's accepted `enabledProviderIds`, after `hostExecutionReceived` applied them. */
export const hostEnablementAccepted = createAction<[enabledProviderIds: string[]]>(
  'hostExecution/enablementAccepted',
);
export const hostExecutionReducer = createReducer<HostExecutionState>({
  connection: null,
  generation: 0,
  context: null,
  enabledProviderIds: null,
});
hostExecutionReducer.with(hostExecutionConnectionChanged, (state, { payload: [connection] }) => ({
  connection,
  generation: state.generation + 1,
  context: null,
  enabledProviderIds: null,
}));
hostExecutionReducer.with(hostExecutionInvalidated, (state) => ({
  ...state,
  generation: state.generation + 1,
  context: null,
}));
hostExecutionReducer.with(
  hostExecutionReceived,
  (state, { payload: [connection, generation, context] }) =>
    state.connection === connection && state.generation === generation
      ? { ...state, context, enabledProviderIds: context.enabledProviderIds ?? null }
      : state,
);
