import { store } from '../../store';
import {
  selectHostRole,
  selectPrincipalConnectionContext,
  selectPrincipalSnapshot,
} from '../principal/principal-selectors';

export const selectHostExecutionReadContext = store.createSelector((state) => {
  const role = selectHostRole.select(state);
  const connection = selectPrincipalConnectionContext.select(state);
  if (state.hostExecution?.connection !== connection) return null;
  return (role === 'owner' || role === 'member') &&
    selectPrincipalSnapshot.select(state)?.capabilities.hostMembership
    ? selectPrincipalConnectionContext.select(state)
    : null;
});

export const selectHostExecutionContext = store.createSelector((state) =>
  state.hostExecution?.connection === selectHostExecutionReadContext.select(state)
    ? (state.hostExecution?.context ?? null)
    : null,
);

/**
 * The connected host's effective enabled providers (PROTOCOL §5.12
 * "Effective provider enablement"), for owners and members alike, or null
 * while unknown: not read yet, or a host that does not report them.
 */
export const selectHostEnabledProviderIds = store.createSelector((state): string[] | null => {
  const connection = selectHostExecutionReadContext.select(state);
  return connection !== null && state.hostExecution?.connection === connection
    ? (state.hostExecution.enabledProviderIds ?? null)
    : null;
});

export const selectIsHostMember = store.createSelector(
  (state) => selectHostRole.select(state) === 'member',
);

export const selectHostExecutionGeneration = store.createSelector(
  (state) => state.hostExecution.generation,
);
